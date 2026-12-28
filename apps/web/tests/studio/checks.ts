import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { assertNoOverflow } from '../browser/support/browser.ts';
import { HTTP_IDS } from '../api/support/http.ts';
import { auctionMotions } from '../../src/lib/features/scrims/auction-motion-catalog.ts';
import {
    adminStatus,
    callCandidate,
    motionPicker,
    pinballDialog,
    visit,
    waitForMotion,
    type Visit
} from './browser.ts';
import { admin, guild, type Scenario } from './scenes.ts';
import { roles, type Options, type View } from './options.ts';
import type { Report } from './report.ts';

export async function permissions(browser: Browser, scenario: Scenario, options: Options) {
    const { f } = scenario;
    for (const role of roles) {
        const headers: HeadersInit =
            role === 'visitor' ? {} : { cookie: (await f.session(HTTP_IDS[role])).cookie };
        const response = await f.request(admin, { headers });
        await response.body?.cancel();
        assert.equal(response.status, adminStatus[role], role + ' 관리 화면 접근');
        const home = await visit(
            browser,
            scenario,
            options,
            { device: 'desktop', width: 1440, height: 900, theme: 'light' },
            role
        );
        try {
            await home.go(guild);
            const nav = home.page.getByRole('navigation', { name: '서버 메뉴', exact: true });
            await nav.waitFor();
            assert.equal(
                await nav.getByRole('link', { name: '관리', exact: true }).count(),
                role === 'manager' ? 1 : 0,
                role + ' 관리 메뉴'
            );
            assert.deepEqual(home.errors, []);
        } finally {
            await home.context.close();
        }
    }
}

export async function check(
    browser: Browser,
    scenario: Scenario,
    current: Visit,
    options: Options,
    view: View,
    run: Report
) {
    const { page } = current;
    const { scene, motion, profile } = options;
    const steps = run.result.steps;
    await assertNoOverflow(page, '첫 화면 가로 넘침');
    const mode = await page.locator('html').getAttribute('data-mode');
    assert.equal(mode, view.theme === 'light' ? 'primary' : 'dark');
    steps.push('테마·문서 폭 확인');
    if (profile === 'full' && !options.pinball && scene !== 'admin-motion-menu') {
        const collapse = page.getByRole('button', { name: '사이드바 접기', exact: true });
        if (view.width === 1280 && (await collapse.isVisible())) {
            await collapse.click();
            await page.getByRole('button', { name: '사이드바 펼치기', exact: true }).waitFor();
            await assertNoOverflow(page, '사이드바 접기');
            await run.shot(page, '사이드바 접기');
            await page.getByRole('button', { name: '사이드바 펼치기', exact: true }).click();
            steps.push('사이드바 접기·펼치기');
        }
        if (view.width === 360) {
            await page.evaluate(() => {
                document.documentElement.style.fontSize = '125%';
            });
            await run.shot(page, '기본 글자 크기 125%');
            await assertNoOverflow(page, '글자 크기 확대');
            await page.evaluate(() => {
                document.documentElement.style.removeProperty('font-size');
            });
            steps.push('글자 확대');
        }
    }
    if (scene === 'admin-motion-menu' || scene === 'admin-motion') {
        const picker = motionPicker(page, scenario);
        if (scene === 'admin-motion') await picker.open();
        assert.deepEqual(await picker.menu.locator('[role=menuitem] > span:first-child').allTextContents(), [
            '자동',
            ...auctionMotions.map((m) => m.label)
        ]);
        if (scene === 'admin-motion') await run.shot(page, '연출 선택');
        await page.keyboard.press('Escape');
        await picker.menu.waitFor({ state: 'hidden' });
        assert.ok(
            await picker.trigger('자동').evaluate((el) => el === document.activeElement),
            '닫은 뒤 포커스 복귀'
        );
        steps.push('메뉴·포커스 복귀');
        await assertNoOverflow(page, '메뉴 닫기');
        if (scene === 'admin-motion-menu') return;
        await picker.open();
        steps.push('메뉴 다시 열기');
        if (profile === 'recovery') {
            // 다른 세션에서 먼저 저장한 뒤 오래된 메뉴로 덮어쓰기를 시도한다.
            const other = await visit(browser, scenario, options, view, 'manager');
            try {
                await other.go(scenario.path);
                const concurrent = motionPicker(other.page, scenario);
                await concurrent.open();
                await concurrent.select(motion.label);
            } finally {
                await other.context.close();
            }
            const conflicting = auctionMotions.find((m) => m.id !== motion.id)!;
            await picker.menu.getByRole('menuitem', { name: conflicting.label }).press('Enter');
            await page
                .getByText(/다른 관리자가 먼저 변경/)
                .first()
                .waitFor();
            await run.shot(page, '저장 충돌 안내');
            steps.push('동시 수정 충돌');
        } else await picker.select(motion.label);
        await page.reload({ waitUntil: 'networkidle' });
        await picker.trigger(motion.label).waitFor();
        await run.shot(page, '새로고침 후 연출 유지');
        const observer = await visit(browser, scenario, options, view, 'member');
        try {
            await observer.go(scenario.auctionPath);
            assert.equal(await observer.page.getByRole('button', { name: '다음 후보' }).count(), 0);
            await current.go(scenario.auctionPath);
            await callCandidate(page, options);
            await run.shot(page, '관리자 호명');
            await waitForMotion(observer.page, options);
            await observer.page.getByText(scenario.member.username, { exact: true }).first().waitFor();
            await run.shot(observer.page, '관전자 갱신');
            assert.deepEqual(observer.errors, []);
        } finally {
            await observer.context.close();
        }
        await current.go(scenario.path);
        await picker.open(motion.label);
        await picker.select('자동');
        await page.getByRole('button', { name: '변경 이력', exact: true }).click();
        const changes = page.getByRole('listitem').filter({ hasText: '경매 연출 변경' });
        await changes.first().waitFor();
        assert.equal(await changes.count(), 2);
        assert.ok((await changes.first().innerText()).includes('자동'));
        steps.push('저장·호명·관전', '자동 복원·변경 이력 2건');
        await run.shot(page, '변경 이력');
    } else if (scene.startsWith('scrim-') && options.role === 'member') {
        const mine = page.getByRole('region', { name: '내 신청' });
        const submit = mine.getByRole('button', { name: '신청하기' });
        const state = scene === 'scrim-full' ? '대기 중' : '선발됨';
        let posts = 0;
        page.on('request', (r) => {
            if (r.method() === 'POST' && new URL(r.url()).search === '?/register') posts++;
        });
        await submit.evaluate((el) => {
            if (!(el instanceof HTMLButtonElement)) throw new Error('신청 버튼을 찾지 못했습니다.');
            el.click();
            el.click();
        });
        await mine.getByText(state, { exact: true }).waitFor();
        assert.equal(posts, 1, '연속 제출 시 등록 요청 수');
        await page.reload({ waitUntil: 'networkidle' });
        await mine.getByText(state, { exact: true }).waitFor();
        await run.shot(page, '신청 후 ' + state);
        await mine.getByRole('button', { name: '신청 철회' }).click();
        await page.getByRole('dialog').getByRole('button', { name: '확인', exact: true }).click();
        await submit.waitFor();
        steps.push('연속 제출 1회 처리', state, '철회 후 재신청 가능');
    } else if (scene === 'manual-formation' && options.role === 'manager') {
        const pool = page.getByRole('region', { name: /미배정 \d+명/ });
        const player = pool
            .getByRole('button')
            .filter({ has: page.getByText(scenario.member.username, { exact: true }) });
        const slot = page.getByRole('group', { name: '1팀 탑 자리', exact: true });
        if (view.width >= 1024) await player.dragTo(slot);
        else {
            await player.press('Enter');
            await slot.getByRole('button', { name: /여기에 배치/ }).press('Enter');
        }
        const placed = slot.getByText(scenario.member.username, { exact: true });
        await placed.waitFor();
        await page.locator('section[aria-busy=true]').first().waitFor({ state: 'hidden' });
        await page.reload({ waitUntil: 'networkidle' });
        await placed.scrollIntoViewIfNeeded();
        await run.shot(page, '1팀 탑 배치 유지');
        steps.push(view.width >= 1024 ? '끌어 놓기' : '키보드 배치', '새로고침 후 배치 유지');
    } else if (options.pinball) {
        const dialog = pinballDialog(page);
        const start = dialog.getByRole('button', { name: '추첨 시작' });
        const skip = dialog.getByRole('button', { name: '결과 바로 보기' });
        const assign = dialog.getByRole('button', { name: '팀장 배정' });
        const again = dialog.getByRole('button', { name: '다시 추첨' });
        const excluded = dialog.getByRole('checkbox').first();
        await excluded.press('Space');
        await dialog.getByRole('switch', { name: 'BGM' }).press('Space');
        if (profile === 'recovery')
            await page.evaluate(() => {
                Object.defineProperty(window, 'AudioContext', { value: undefined });
            });
        await start.press('Enter');
        await dialog.getByText('레이스 중', { exact: true }).waitFor({ timeout: 32000 });
        assert.equal(await dialog.getByRole('switch', { name: 'BGM' }).isChecked(), false);
        await dialog.getByRole('combobox', { name: '중계 카메라' }).selectOption({ index: 1 });
        await assertNoOverflow(page, '핀볼 추적');
        await run.shot(page, '개별 추적');
        await skip.press('Enter');
        await assign.waitFor();
        const order = dialog.getByRole('list', { name: '도착 순서' }).locator('strong');
        const first = await order.allTextContents();
        assert.equal(first.length, scene === 'pinball-10' ? 2 : 4);
        await run.shot(page, '선발 결과');
        await again.press('Enter');
        assert.ok(await excluded.isChecked());
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await start.press('Enter');
        await assign.waitFor();
        assert.deepEqual(await order.allTextContents(), first);
        await assign.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        assert.ok(
            await page
                .getByRole('button', { name: '핀볼 추첨', exact: true })
                .evaluate((el) => el === document.activeElement)
        );
        const team = page.getByRole('region', { name: '1팀', exact: true });
        await team.getByText('팀장 미지정', { exact: true }).waitFor();
        steps.push('제외·음소거·카메라', '건너뛰기와 동작 줄이기 선발 일치', '미배정 종료·포커스 복귀');
    }
    await assertNoOverflow(page, '마지막 화면 가로 넘침');
}
