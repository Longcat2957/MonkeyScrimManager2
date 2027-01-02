import assert from 'node:assert/strict';
import type { Browser, Page } from 'playwright';
import { HTTP_IDS } from '../api/support/http.ts';
import { appErrors, sessionContext } from '../browser/support/browser.ts';
import type { Options, Role, View } from './options.ts';
import type { Scenario } from './scenes.ts';

export const adminStatus = { manager: 200, member: 403, visitor: 401, outsider: 404, serviceAdmin: 403 };

export async function visit(
    browser: Browser,
    scenario: Scenario,
    options: Options,
    view: View,
    role: Role = options.role
) {
    const { f } = scenario;
    const context = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        hasTouch: view.width <= 768,
        locale: 'ko-KR',
        timezoneId: 'Asia/Seoul',
        reducedMotion: 'no-preference',
        serviceWorkers: 'block'
    });
    await sessionContext(
        context,
        f,
        role === 'visitor' ? undefined : (await f.session(HTTP_IDS[role])).cookie
    );
    // 외부 CDN으로 전송하지 않고 가상 사용자마다 구분되는 아바타를 제공한다.
    await context.route('https://cdn.discordapp.com/embed/avatars/*.png', (route) => {
        const index = Number(new URL(route.request().url()).pathname.match(/(\d+)\.png$/)?.[1] ?? 0);
        const color = ['#137373', '#7354ac', '#4467ae', '#9e446b', '#7e652a', '#3f707d'][index];
        return route.fulfill({
            contentType: 'image/svg+xml',
            body:
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="' +
                color +
                '"/><circle cx="20" cy="15" r="7" fill="white"/><circle cx="20" cy="38" r="14" fill="white"/></svg>'
        });
    });
    // 외부 리소스를 요청하지 않고 챔피언·아이템 아이콘 자리에 식별 문자를 표시한다.
    await context.route('https://ddragon.leagueoflegends.com/cdn/**', (route) => {
        const name = new URL(route.request().url()).pathname.split('/').at(-1) ?? '';
        const initial = name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2);
        return route.fulfill({
            contentType: 'image/svg+xml',
            body:
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#244461"/><text x="20" y="26" text-anchor="middle" fill="white" font-family="sans-serif">' +
                initial +
                '</text></svg>'
        });
    });
    await context.addInitScript(
        ({ theme, seed }) => {
            localStorage.setItem('theme-mode', theme === 'light' ? 'primary' : 'dark');
            // 핀볼 물리 워커에 전달할 시드만 바꾼다.
            if (seed !== null) {
                const original = Worker.prototype.postMessage;
                Worker.prototype.postMessage = new Proxy(original, {
                    apply(fn, receiver, args) {
                        const [data] = args;
                        if (typeof data?.seed === 'number' && typeof data.count === 'number')
                            args[0] = { ...data, seed };
                        return Reflect.apply(fn, receiver, args);
                    }
                });
            }
        },
        { theme: view.theme, seed: options.pinball ? options.seed : null }
    );
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = appErrors(page);
    async function go(path: string, expected = 200) {
        const target = new URL(path, f.url);
        assert.equal(target.origin, f.url);
        const response = await page.goto(target.href, { waitUntil: 'networkidle' });
        assert.equal(response?.status(), expected, '예상과 다른 화면 응답');
        assert.equal(new URL(page.url()).pathname, target.pathname, '예상하지 않은 페이지 이동');
        if (expected === 200) await page.getByRole('main').waitFor();
        await page.evaluate(async () => {
            await document.fonts.ready;
            await Promise.all(
                [...document.images].filter((img) => img.complete).map((img) => img.decode().catch(() => {}))
            );
        });
    }
    return { page, context, go, errors, role };
}
export type Visit = Awaited<ReturnType<typeof visit>>;

export function pinballDialog(page: Page) {
    return page.getByRole('dialog', { name: '팀장 핀볼 추첨' });
}

export async function openPinball(page: Page) {
    await page.getByRole('button', { name: '핀볼 추첨', exact: true }).press('Enter');
    await pinballDialog(page).getByRole('button', { name: '추첨 시작' }).waitFor();
}

export async function pinballStill(page: Page, options: Options) {
    const { stage, seed } = options;
    if (stage === 'select') return;
    const dialog = pinballDialog(page);
    await page.clock.install({ time: new Date('2030-01-02T12:00:00Z') });
    await page.clock.pauseAt(new Date('2030-01-02T12:00:01Z'));
    await dialog.getByRole('button', { name: '추첨 시작' }).press('Enter');
    await dialog.getByText('출발선', { exact: true }).waitFor({ timeout: 32000 });
    await dialog.getByRole('img', { name: /3D 핀볼/ }).waitFor();
    if (stage === 'ready') return;
    const { initPhysics, simulate } = await import('../../src/lib/features/scrims/pinball3d/physics.ts');
    const { playback } = await import('../../src/lib/features/scrims/pinball3d/replay.ts');
    await initPhysics();
    const count = options.scene === 'pinball-10' ? 10 : 20;
    const race = simulate(count, seed);
    const clock = playback(race, count / 5);
    const target = stage === 'skill' ? race.skill.time + 0.2 : race.finishes[race.order.at(-1)!]! - 0.1;
    let ms = 0;
    while (ms < 70000 && (stage === 'result' ? !clock(ms / 1000).done : clock(ms / 1000).time < target))
        ms += 10;
    await page.clock.fastForward(ms + 950);
    await dialog.getByText(stage === 'result' ? '팀장 배정' : '레이스 중', { exact: true }).waitFor();
}

export function motionPicker(page: Page, scenario: Scenario) {
    const label = scenario.member.username + ' (' + scenario.member.id + ') 경매 연출';
    const trigger = (current: string) =>
        page.getByRole('button', { name: label + ' 바꾸기, 현재 ' + current, exact: true });
    const menu = page.getByRole('menu', { name: label, exact: true });
    async function open(current = '자동') {
        await trigger(current).press('Enter');
        await menu.waitFor();
    }
    async function select(next: string) {
        await menu.getByRole('menuitem', { name: new RegExp('^' + next) }).press('Enter');
        await trigger(next).waitFor();
    }
    return { open, select, trigger, menu };
}

export async function waitForMotion(page: Page, options: Options) {
    const card = page.locator('[data-tier="' + options.motion.id + '"]');
    const scene = options.motion.renderer === 'spotlight' ? card.locator('[popover]:popover-open') : card;
    await scene.waitFor();
    if (options.command === 'video' || options.command === 'open') return;
    if (options.motion.renderer === 'spotlight') {
        // 장면과 이름표가 동시에 보이는 순간을 고정한다. 캔버스도 이 애니메이션 시계를 읽는다.
        const time = options.motion.duration - 1100;
        // 탐색 직후 이전 프레임이 찍히지 않도록 실제 재생이 공개 시점에 도달할 때까지 기다린다.
        await page.waitForFunction(
            ({ el, time }) => {
                const video = el.querySelector('video');
                return !video || video.currentTime * 1000 >= time;
            },
            { el: await scene.elementHandle(), time }
        );
        await scene.evaluate(async (el, time) => {
            el.querySelector('video')?.pause();
            for (const animation of el.getAnimations({ subtree: true })) {
                animation.pause();
                animation.currentTime = time;
            }
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }, time);
    } else await card.getByText('S급', { exact: true }).first().waitFor();
}

export async function callCandidate(page: Page, options: Options) {
    await page.getByRole('button', { name: '다음 후보', exact: true }).click();
    await waitForMotion(page, options);
}

export async function enter(scenario: Scenario, visit: Visit, options: Options) {
    const { scene, role } = options;
    const { page, go } = visit;
    await go(scenario.path, scene.startsWith('admin-') ? adminStatus[role] : 200);
    if (scene === 'admin-motion-menu') await motionPicker(page, scenario).open();
    if (options.pinball) {
        await openPinball(page);
        await pinballStill(page, options);
    }
    if (scene === 'auction-motion' && options.command !== 'video') await callCandidate(page, options);
    if (scene === 'auction-sold') {
        await page.getByRole('button', { name: '다음 후보', exact: true }).click();
        await page.getByRole('button', { name: '되돌리기', exact: true }).waitFor();
        await page.getByRole('textbox', { name: '1팀 입찰가', exact: true }).fill('15');
        await page.getByRole('button', { name: '낙찰 1팀', exact: true }).click();
        await page.locator('[data-latest="auction"]').getByText('15P', { exact: true }).waitFor();
    }
}
