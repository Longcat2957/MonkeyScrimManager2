import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { createHttpFixture, HTTP_IDS } from '../api/support/http.ts';
import { prepareHttpAuctionFixture } from '../api/support/http-auction-fixtures.ts';
import { appErrors, sessionContext } from '../browser/support/browser.ts';

// 실제 빌드와 물리 워커를 사용한다. 가상 시계 재생 검사와 분리해 화면에 그린 간격을 잰다.
test('20인 핀볼 중계 프레임 측정', { timeout: 180_000 }, async (t) => {
    const browser = await chromium.launch({
        channel: 'chromium',
        headless: true,
        args:
            process.platform === 'linux'
                ? ['--enable-gpu', '--use-angle=gl', '--ozone-platform=x11']
                : ['--enable-gpu']
    });
    t.after(() => browser.close());
    const fixture = await createHttpFixture(t);
    const auction = await prepareHttpAuctionFixture(fixture, 4);
    const { cookie } = await fixture.session(HTTP_IDS.manager);
    for (const [width, height, deviceScaleFactor] of [
        [1280, 720, 1],
        [390, 844, 3]
    ] as const) {
        const context = await browser.newContext({
            viewport: { width, height },
            deviceScaleFactor,
            reducedMotion: 'no-preference'
        });
        await sessionContext(context, fixture, cookie);
        const page = await context.newPage();
        const errors = appErrors(page);
        await page.goto(fixture.url + auction.path, { waitUntil: 'networkidle' });
        await page.getByRole('button', { name: '핀볼 추첨', exact: true }).press('Enter');
        const dialog = page.getByRole('dialog', { name: '팀장 핀볼 추첨' });
        const start = dialog.getByRole('button', { name: '추첨 시작' });
        await start.waitFor();
        // WebGL 그림과 함께 갱신하는 이름표 캔버스를 센다. 출발 신호 대기는 첫 간격에서 뺀다.
        const stats = page.evaluate(() => {
            const original = crypto.getRandomValues.bind(crypto);
            crypto.getRandomValues = (array) => {
                if (array instanceof Uint32Array && array.length === 1) {
                    array[0] = 780196997;
                    return array;
                }
                return original(array);
            };
            const times: number[] = [];
            const clear = CanvasRenderingContext2D.prototype.clearRect;
            const begin = performance.now();
            return new Promise<{
                warmupMs: number;
                gpu: string;
                frames: number;
                fps: number;
                p95Ms: number;
                over50ms: number;
            }>((resolve) => {
                let gpu = '';
                CanvasRenderingContext2D.prototype.clearRect = function (x, y, w, h) {
                    if (this.canvas.closest('dialog[open]')) {
                        times.push(performance.now());
                        if (times.length === 1) {
                            const gl = document
                                .querySelector<HTMLCanvasElement>('dialog[open] canvas')
                                ?.getContext('webgl2');
                            const info = gl?.getExtension('WEBGL_debug_renderer_info');
                            gpu = gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
                        }
                    }
                    clear.call(this, x, y, w, h);
                };
                const observe = new MutationObserver(() => {
                    if (!times.length || document.querySelector('dialog[open] canvas')) return;
                    observe.disconnect();
                    const warmupMs = Math.round(times.shift()! - begin);
                    const gaps = times
                        .slice(1)
                        .map((v, i) => v - times[i]!)
                        .sort((a, b) => a - b);
                    resolve({
                        gpu,
                        warmupMs,
                        frames: times.length,
                        fps: +((gaps.length * 1000) / (times.at(-1)! - times[0]!)).toFixed(2),
                        p95Ms: +gaps[Math.floor(gaps.length * 0.95)]!.toFixed(2),
                        over50ms: gaps.filter((g) => g > 50).length
                    });
                });
                observe.observe(document.body, { childList: true, subtree: true });
            });
        });
        await start.press('Enter');
        await dialog.getByText('레이스 중', { exact: true }).waitFor();
        await dialog.getByRole('img', { name: /3D 핀볼/ }).waitFor();
        await dialog.getByRole('button', { name: '팀장 배정' }).waitFor({ timeout: 75_000 });
        const result = await stats;
        console.log({ width, height, deviceScaleFactor, ...result });
        assert.ok(
            result.gpu && !/swiftshader|llvmpipe/i.test(result.gpu),
            '하드웨어 WebGL 2를 사용할 수 없습니다.'
        );
        assert.ok(result.frames > 1 && Number.isFinite(result.fps));
        assert.deepEqual(errors, []);
        await context.close();
    }
});
