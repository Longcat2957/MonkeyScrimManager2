import { directory } from './directory.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFile, rename } from 'node:fs/promises';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium, type Locator } from 'playwright';
import { createHttpMatchResultFixture } from '../api/support/http-match-fixtures.ts';
import { fixtureUpstreams, HTTP_IDS, HTTP_COOKIE, assertAction } from '../api/support/http.ts';
import { appErrors } from '../browser/support/browser.ts';
import { bytes, type Profile, type Run, type Scenario } from './model.ts';
import { instrument } from './probe.ts';

const mode = process.env.PERF_MODE;

const allowed = ['click', 'hover', 'mobile', 'keyboard', 'slow', 'cold'] as const;
const options = process.argv.slice(2);
const motion = options.find((a) => a.startsWith('--motion='))?.slice(9) ?? 'normal';
assert.ok(motion === 'normal' || motion === 'arrival' || motion === 'off');
assert.ok(motion === 'normal' || process.env.PERF_GROUP, '전환 실험에는 별도 PERF_GROUP이 필요합니다.');
const rounds = Number(options.find((a) => a.startsWith('--rounds='))?.slice(9) ?? 20);
const selected = options.find((a) => a.startsWith('--profiles='))?.slice(11) ?? 'click,hover';
const profiles = selected === 'all' ? [...allowed] : (selected.split(',') as Profile[]);
assert.ok(
    profiles.length &&
        profiles.every((p) => allowed.includes(p)) &&
        new Set(profiles).size === profiles.length
);
assert.ok(Number.isInteger(rounds) && rounds > 0 && rounds <= 200);
assert.ok(options.every((a) => /^--(profiles|rounds|motion)=/.test(a)));
assert.ok(mode === 'baseline' || mode === 'candidate');

test('운영 빌드에서 BO3 진행·완료 시점별 화면 전환 측정', async (t) => {
    const browser = await chromium.launch({
        args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
    });
    t.after(() => browser.close());
    const result: Run = {
        date: new Date().toISOString(),
        revision: process.env.PERF_REVISION!,
        environment: {
            version: 4,
            motion,
            browser: browser.version(),
            node: process.version,
            platform: process.platform + '-' + process.arch,
            cpu: cpus()[0]!.model,
            rounds,
            profiles
        },
        initial: [],
        samples: [],
        sweep: { requests: 0, bytes: 0 }
    };
    const overrides = fixtureUpstreams()
        .filter((r) => r.url.startsWith('https://discord.com/'))
        .map((r) => ({ ...r, delayMs: 60 }));
    const f = await createHttpMatchResultFixture(t, overrides, { handler: new URL(process.env.PERF_BUILD!) });
    assertAction(await f.record(), 200);
    const home = '/g/' + HTTP_IDS.guild;
    const list = home + '/scrims';
    const scrim = list + '/' + f.scrim.id;
    const stats = home + '/stats';
    const other = '/g/' + HTTP_IDS.otherGuild;
    const player = home + '/players/' + HTTP_IDS.member;
    const menu = 'nav[aria-label="서버 메뉴"]';
    const session = f.manager.cookie.split('=')[1]!;
    for (const completed of [false, true]) {
        if (completed) assertAction(await f.record(2, f.file(1_900_125)), 200);
        for (const profile of profiles) {
            const mobile = profile === 'mobile';
            const context = await browser.newContext({
                viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
                hasTouch: mobile,
                isMobile: mobile,
                extraHTTPHeaders: { 'x-forwarded-proto': 'https' }
            });
            await context.addCookies([
                {
                    name: HTTP_COOKIE,
                    value: session,
                    domain: '127.0.0.1',
                    path: '/',
                    secure: true,
                    httpOnly: true,
                    sameSite: 'Lax'
                }
            ]);
            const page = await context.newPage();
            page.setDefaultTimeout(12_000);
            const errors = appErrors(page);
            const probe = await instrument(page, profile === 'slow', motion);
            const openMenu = async () => {
                if (mobile) await page.getByRole('button', { name: '메뉴', exact: true }).tap();
            };
            async function move(id: Scenario, path: string, link?: Locator, direction?: number) {
                const start = probe.timeline.length;
                const upstream = f.upstreamCalls.length;
                // 문서 이동 또는 실제 전환 뒤의 최근 방문 저장까지 전송량에 포함한다.
                const remember =
                    id === 'P10'
                        ? page.waitForResponse(
                              (r) => r.url() === f.url + path || r.url() === f.url + path + '?/remember'
                          )
                        : null;
                await page.evaluate(
                    (target) => {
                        delete window.perfResult;
                        window.perfTarget = target;
                    },
                    { path, id }
                );
                if (direction) {
                    await page.evaluate((delta) => {
                        window.startMeasurement(window.perfTarget!);
                        delete window.perfTarget;
                        history.go(delta);
                    }, direction);
                } else {
                    const target = link ?? page.locator('main a[href="' + path + '"]:visible').first();
                    if (profile === 'hover') {
                        await target.hover();
                        await page.waitForTimeout(300);
                        await page.mouse.down();
                        await page.waitForTimeout(45);
                        await page.mouse.up();
                    } else if (profile === 'keyboard') await target.press('Enter');
                    else if (mobile) await target.tap();
                    else await target.click();
                }
                await page.waitForURL((u) => u.pathname === path);
                const times = await (await page.waitForFunction(() => window.perfResult)).jsonValue();
                assert.ok(times);
                await page.waitForLoadState('load');
                if (remember) {
                    const saved = await remember;
                    await saved.finished();
                    assert.equal(saved.status(), 200);
                    assert.equal(
                        (await context.cookies()).find((e) => e.name === '__Host-monkeybot_last_guild')
                            ?.value,
                        HTTP_IDS.otherGuild
                    );
                }
                const requests = probe.timeline.slice(start).map((r) => ({
                    ...r,
                    start: Math.round(r.start - times.start),
                    ...(r.data && probe.paths.get(r) === path + '/__data.json' ? { destination: true } : {})
                }));
                const data = requests.filter((r) => r.data);
                const { visible, ready, settled, longTasks } = times;
                result.samples.push({
                    id,
                    profile,
                    visible,
                    ready,
                    settled,
                    longTasks,
                    phases: times.phases,
                    ...(await probe.memory()),
                    requests,
                    discord: f.upstreamCalls
                        .slice(upstream)
                        .filter((p) => p.startsWith('https://discord.com/')).length,
                    preload: data.some((r) => r.start < 0 && r.ms > 0 && r.start + r.ms <= 0),
                    duplicate: data.length - new Set(data.map((r) => r.name)).size
                });
                assert.deepEqual(errors, []);
            }
            async function rail(id: Scenario, target: string) {
                await openMenu();
                await move(id, target, page.locator(menu + ' a[href="' + target + '"]:visible'));
            }
            const cdp = await context.newCDPSession(page);
            try {
                for (let i = 0; i < rounds; i++) {
                    await context.tracing.start({ snapshots: false, screenshots: true });
                    if (profile === 'cold') await cdp.send('Network.clearBrowserCache');
                    await page.mouse.move(0, 0);
                    const offset = probe.timeline.length;
                    await page.goto(f.url + (completed ? home + '/matches' : home));
                    await page.locator('main h1').first().waitFor();
                    await page.waitForTimeout(180);
                    const { ms, firstByte } = await page.evaluate(() => ({
                        ms: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
                        firstByte: (
                            performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
                        ).responseStart
                    }));
                    assert.ok(ms > 0);
                    result.initial.push({
                        profile,
                        ms,
                        firstByte,
                        cold: !i || profile === 'cold',
                        bytes: bytes(probe.timeline.slice(offset))
                    });
                    if (!completed) {
                        await rail('P01', list);
                        await move('P02', scrim);
                        await move('P03', scrim + '/manual');
                        await move('P04', scrim + '/bracket');
                        await move('P05', f.path);
                    } else {
                        await move('P06', f.path);
                        await move('P07', player);
                        await rail('P08', stats);
                        await rail('P09', home);
                        await move('P11', stats, undefined, -1);
                        await move('P12', home, undefined, 1);
                        await page.getByRole('button', { name: '서버 선택', exact: true }).click();
                        await move(
                            'P10',
                            other,
                            page.getByRole('menuitem').and(page.locator(':enabled')).first()
                        );
                    }
                    await context.tracing.stop();
                    if ((i + 1) % 5 === 0 || i === rounds - 1)
                        console.log(profile, completed ? '경기 종료' : '경기 진행', i + 1, '/', rounds);
                }
                if (completed && profile === 'hover') {
                    const offset = probe.timeline.length;
                    for (const a of await page.locator(menu + ' a:visible').all()) {
                        await a.hover();
                        await page.waitForTimeout(70);
                    }
                    await page.mouse.move(0, 0);
                    await page.waitForTimeout(500);
                    const requests = probe.timeline.slice(offset);
                    result.sweep = { requests: requests.length, bytes: bytes(requests) };
                }
            } catch (e) {
                console.error(
                    '마지막 성공 단계',
                    result.samples.at(-1)?.id,
                    profile,
                    '현재 경로',
                    new URL(page.url()).pathname,
                    '오류',
                    errors
                );
                await context.tracing
                    .stop({ path: fileURLToPath(new URL(mode + '-failure.zip', directory)) })
                    .catch(() => {});
                throw e;
            } finally {
                await context.close();
            }
        }
    }
    const path = new URL(mode + '.json', directory);
    const output = JSON.stringify(result, null, 2) + '\n';
    if (mode === 'baseline') await writeFile(path, output, { flag: 'wx' });
    else {
        await writeFile(new URL('candidate.tmp', directory), output);
        await rename(new URL('candidate.tmp', directory), path);
    }
    console.log(result.samples.length, '회 측정', fileURLToPath(path));
});
