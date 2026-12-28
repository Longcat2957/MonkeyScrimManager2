import { createInterface } from 'node:readline';
import type { Browser } from 'playwright';
import { visit, type Visit } from './browser.ts';
import type { Options, View } from './options.ts';
import type { Scenario } from './scenes.ts';
import { roles } from './options.ts';
import type { Report } from './report.ts';

// reset으로 앱과 DB를 교체할 때도 파이프로 미리 받은 다음 명령을 잃지 않는다.
export function commands(browser: Browser) {
    const input = createInterface({ input: process.stdin, terminal: false });
    browser.once('disconnected', () => input.close());
    return input[Symbol.asyncIterator]();
}

export async function interact(
    browser: Browser,
    scenario: Scenario,
    options: Options,
    view: View,
    initial: Visit,
    run: Report,
    lines: AsyncIterator<string>
) {
    const tabs = new Map([[initial.role, initial]]);
    let current = initial;
    let ending = false;
    initial.page.once('close', () => {
        if (browser.isConnected() && !ending) void browser.close();
    });
    const help =
        'tree | shot | click [역할] 이름 | fill 라벨 = 값 | select 라벨 = 항목 | key 키 | scroll 픽셀 | go /경로 | role 역할 | back | reset | exit';
    console.log(help);
    console.log('준비 완료', current.role, new URL(current.page.url()).pathname);
    try {
        while (true) {
            const { value: line, done } = await lines.next();
            if (done) return 'exit';
            const [action, ...rest] = line.trim().split(/\s+/);
            const arg = rest.join(' ');
            const { page } = current;
            try {
                if (action === 'exit' || action === 'reset') return action;
                if (action === 'tree') console.log(await page.locator('body').ariaSnapshot());
                else if (action === 'shot') await run.shot(page, current.role + ' 화면');
                else if (action === 'click') {
                    const [kind, ...parts] = rest;
                    if (
                        kind === 'button' ||
                        kind === 'link' ||
                        kind === 'menuitem' ||
                        kind === 'switch' ||
                        kind === 'tab' ||
                        kind === 'checkbox'
                    )
                        await page.getByRole(kind, { name: parts.join(' '), exact: true }).click();
                    else await page.getByText(arg, { exact: true }).click();
                } else if (action === 'key') await page.keyboard.press(arg);
                else if (action === 'scroll' && Number.isFinite(Number(arg))) {
                    await page.mouse.move(view.width / 2, view.height / 2);
                    await page.mouse.wheel(0, Number(arg));
                } else if (action === 'fill' || action === 'select') {
                    const split = arg.indexOf('=');
                    if (split < 1) throw new Error('라벨 = 값으로 입력해 주세요.');
                    const field = page.getByLabel(arg.slice(0, split).trim(), { exact: true });
                    const value = arg.slice(split + 1).trim();
                    if (action === 'fill') await field.fill(value);
                    else await field.selectOption({ label: value });
                } else if (action === 'back') await page.goBack();
                else if (action === 'go' && arg.startsWith('/') && !arg.startsWith('//'))
                    await current.go(arg);
                else if (action === 'role') {
                    const role = roles.find((r) => r === arg);
                    if (!role) throw new Error(roles.join(', '));
                    let tab = tabs.get(role);
                    if (!tab) {
                        tab = await visit(browser, scenario, options, view, role);
                        tabs.set(role, tab);
                        const url = new URL(page.url());
                        await tab.page.goto(scenario.f.url + url.pathname + url.search, {
                            waitUntil: 'networkidle'
                        });
                    }
                    current = tab;
                    await current.page.bringToFront();
                } else {
                    console.log(help);
                    continue;
                }
                if (action !== 'tree')
                    run.result.steps.push(
                        current.role + ' · ' + action + (action === 'click' ? ' ' + arg : '')
                    );
                console.log('준비 완료', current.role, new URL(current.page.url()).pathname);
            } catch (error) {
                console.error(
                    '조작 실패',
                    error instanceof Error ? error.message.split('\n')[0] : '입력을 확인하세요.'
                );
            }
        }
    } finally {
        ending = true;
        for (const tab of tabs.values()) if (tab !== initial) await tab.context.close();
    }
}
