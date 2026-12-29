import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Locator, Page } from 'playwright';
import { enter, visit } from './browser.ts';
import { output, scoped } from './environment.ts';
import { parseOptions, type Scene } from './options.ts';
import { prepare, type Scenario } from './scenes.ts';

type Rect = { x: number; y: number; width: number; height: number };

async function bounds(locator: Locator) {
    await locator.waitFor();
    const rect = await locator.boundingBox();
    assert.ok(rect, '촬영 영역이 화면에 없습니다.');
    return rect;
}

// 실제 버튼 위치로 포인터를 옮기고, 선택 직전과 결과를 충분히 읽을 수 있게 프레임마다 시간을 지정한다.
function recorder(page: Page, dir: string, name: string, clip: Rect) {
    const folder = join(dir, name);
    mkdirSync(folder);
    const frames: string[] = [];
    let last = { x: clip.x + clip.width * 0.7, y: clip.y + clip.height * 0.6 };
    async function frame(ms: number, poster = false) {
        const file = frames.length + '.png';
        const image = await page.screenshot({ clip, path: join(folder, file) });
        if (poster) writeFileSync(join(dir, name + '.png'), image);
        frames.push('file ' + file + '\nduration ' + ms / 1000);
    }
    async function click(target: Locator) {
        const box = await bounds(target);
        const x = Math.round(box.x + box.width / 2);
        const y = Math.round(box.y + box.height / 2);
        assert.ok(
            x >= clip.x && x <= clip.x + clip.width && y >= clip.y && y <= clip.y + clip.height,
            '조작 대상이 촬영 영역을 벗어났습니다. ' + (await target.innerText())
        );
        const pointer = await page.evaluateHandle(() => {
            const marker = document.createElement('div');
            marker.style.cssText =
                'position:fixed;z-index:2147483647;pointer-events:none;width:18px;height:18px;border-radius:50%;border:2px solid white;background:#ffb236;box-shadow:0 0 0 2px #180e04bf,0 2px 8px #0009;transform:translate(-50%,-50%)';
            (document.querySelector('dialog[open]') ?? document.body).append(marker);
            return marker;
        });
        for (let i = 1; i <= 6; i++) {
            const t = (1 - Math.cos((Math.PI * i) / 6)) / 2;
            await pointer.evaluate(
                (el, pos) => {
                    el.style.left = pos.x + 'px';
                    el.style.top = pos.y + 'px';
                },
                { x: last.x + (x - last.x) * t, y: last.y + (y - last.y) * t }
            );
            await frame(i === 6 ? 240 : 40);
        }
        await pointer.evaluate((el) => {
            el.style.boxShadow = '0 0 0 9px #ffb23655,0 0 0 11px #ffcf77';
        });
        await frame(160);
        await pointer.evaluate((el) => el.remove());
        await pointer.dispose();
        last = { x, y };
        await target.click();
    }
    async function finish() {
        await frame(2000);
        writeFileSync(
            join(folder, 'frames.txt'),
            [...frames, 'file ' + (frames.length - 1) + '.png'].join('\n')
        );
        execFileSync(
            'ffmpeg',
            [
                '-hide_banner',
                '-loglevel',
                'error',
                '-f',
                'concat',
                '-i',
                'frames.txt',
                '-filter_complex',
                'split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
                '-fps_mode',
                'vfr',
                '-loop',
                '0',
                join(dir, name + '.gif')
            ],
            { cwd: folder }
        );
        console.log(name, clip.width, clip.height);
    }
    return { frame, click, finish };
}

async function recruit(page: Page, dir: string) {
    const mine = page.getByRole('region', { name: '내 신청' });
    const nav = await bounds(page.getByRole('navigation', { name: '내전 단계' }));
    const shot = recorder(page, dir, 'recruit', { ...nav, height: 536 });
    await shot.frame(1000);
    await shot.click(mine.getByRole('button', { name: '신청하기' }));
    const edit = mine.getByRole('button', { name: '수정', exact: true });
    await edit.waitFor();
    await shot.frame(1240);
    await shot.click(edit);
    const dialog = page.getByRole('dialog', { name: '신청 수정' });
    await dialog.waitFor();
    await shot.frame(680);
    for (const name of ['정글', '원딜', '서폿']) {
        await shot.click(dialog.getByRole('checkbox', { name, exact: true }));
        await shot.frame(320);
    }
    await shot.frame(800);
    const primary = dialog.getByRole('combobox', { name: '주 포지션' });
    await primary.press('End');
    assert.equal(await primary.inputValue(), 'mid');
    await shot.frame(1200, true);
    await shot.click(dialog.getByRole('button', { name: '저장' }));
    await dialog.waitFor({ state: 'hidden' });
    await mine.getByTitle('주 포지션: 미드').waitFor();
    await shot.finish();
}

async function formation(page: Page, dir: string) {
    const region = page.getByRole('region', { name: '수동 편성' });
    const board = await bounds(region);
    // 미배정 명단과 양 팀의 다섯 자리까지 담고 아래쪽 확정 도구는 제외한다.
    const footer = await bounds(region.locator('footer'));
    const shot = recorder(page, dir, 'formation', { ...board, height: Math.ceil(footer.y - board.y) });
    const top = page.getByRole('group', { name: '1팀 탑 자리', exact: true });
    const name = '달빛소나타';
    await shot.frame(1000);
    await shot.click(page.getByRole('button').filter({ has: page.getByText(name, { exact: true }) }));
    const place = top.getByRole('button', { name: /여기에 배치/ });
    await place.waitFor();
    await shot.frame(1440, true);
    await shot.click(place);
    await top.getByText(name, { exact: true }).waitFor();
    await page.locator('section[aria-busy=true]').first().waitFor({ state: 'hidden' });
    await shot.finish();
}

async function auction(page: Page, dir: string) {
    const board = await bounds(page.getByRole('region', { name: '경매', exact: true }));
    const shot = recorder(page, dir, 'auction', { ...board, height: 530 });
    await shot.frame(1000);
    await shot.click(page.getByRole('button', { name: '다음 후보' }));
    await page.getByRole('button', { name: '되돌리기', exact: true }).waitFor();
    await page.getByText('Ari', { exact: true }).first().waitFor();
    await shot.frame(360);
    // 호명 연출을 보여 준 뒤 숫자가 회전하는 도중에 입찰가와 잔여 포인트가 찍히지 않도록 한다.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('[data-lot-card][data-staging]').waitFor({ state: 'hidden' });
    await shot.frame(880);
    const add = page.getByRole('button', { name: /1팀 입찰가 10포인트 올리기/ });
    await shot.click(add);
    await shot.frame(480);
    await shot.click(add);
    assert.equal(await page.getByRole('textbox', { name: '1팀 입찰가' }).inputValue(), '20');
    await shot.frame(1000, true);
    await shot.click(page.getByRole('button', { name: '낙찰 1팀', exact: true }));
    await page.locator('[data-latest="auction"]').getByText('20P', { exact: true }).waitFor();
    await page.getByRole('button', { name: '다음 후보', disabled: false }).waitFor();
    await shot.finish();
}

async function match(page: Page, dir: string, scenario: Scenario) {
    assert.ok(scenario.replay);
    const game = page.getByRole('link', { name: /결승 경기 상세/ });
    const nav = await bounds(page.getByRole('navigation', { name: '내전 단계' }));
    const card = await bounds(game);
    await page.screenshot({
        path: join(dir, 'bracket.png'),
        clip: { ...nav, height: card.y + card.height - nav.y }
    });
    await game.click();
    const upload = page.getByRole('button', { name: 'ROFL 업로드', exact: true });
    await upload.waitFor();
    const shot = recorder(page, dir, 'rofl', { ...nav, y: 64, height: 752 });
    await shot.frame(1120);
    await shot.click(upload);
    const dialog = page.getByRole('dialog', { name: 'ROFL 업로드', exact: true });
    await dialog.getByRole('button', { name: 'ROFL 선택' }).waitFor();
    await shot.frame(1120);
    const picker = page.waitForEvent('filechooser');
    await shot.click(dialog.getByRole('button', { name: 'ROFL 선택' }));
    const file = scenario.replay();
    const chooser = await picker;
    await chooser.setFiles({
        name: 'KR-1234567890.rofl',
        mimeType: file.type,
        buffer: Buffer.from(await file.arrayBuffer())
    });
    await dialog.getByRole('button', { name: 'KR-1234567890.rofl 선택 해제' }).waitFor();
    await shot.frame(840);
    await shot.click(dialog.getByRole('checkbox'));
    await shot.frame(1200, true);
    await shot.click(dialog.getByRole('button', { name: '미리보기', exact: true }));
    await dialog.getByRole('heading', { name: '등록값 미리보기' }).waitFor();
    await shot.frame(1840);
    await shot.click(dialog.getByRole('button', { name: '이대로 등록' }));
    await dialog.getByText(/1세트로 기록했어요$/).waitFor();
    await shot.finish();
    await dialog.getByRole('button', { name: '닫기', exact: true }).click();
    await page.getByRole('button', { name: '마지막 세트 취소', exact: true }).click();
    await page
        .getByRole('dialog', { name: '마지막 세트 취소' })
        .screenshot({ path: join(dir, 'cancel.png') });
}

export async function captureGuide(browser: Browser, handler: URL) {
    const dir = mkdtempSync(join(output, 'guide-'));
    console.log(dir);
    async function capture(
        scene: Scene,
        run: (page: Page, dir: string, scenario: Scenario) => Promise<void>
    ) {
        await scoped(async (scope) => {
            const role = scene === 'scrim-recruiting' ? 'member' : 'manager';
            const options = parseOptions(['shot', scene, '--device', '1280x880', '--role', role]);
            const scenario = await prepare(scope, handler, options, 2);
            const current = await visit(browser, scenario, options, options.views[0]!);
            scope.after(() => current.context.close());
            const { page } = current;
            if (scene !== 'auction-live') await page.emulateMedia({ reducedMotion: 'reduce' });
            await enter(scenario, current, options);
            try {
                await run(page, dir, scenario);
                assert.deepEqual(current.errors, []);
            } catch (error) {
                await page.screenshot({ path: join(dir, scene + '-error.png') });
                throw error;
            }
        });
    }
    await capture('scrim-recruiting', recruit);
    await capture('manual-formation', formation);
    await capture('auction-live', auction);
    await capture('bracket', match);
}
