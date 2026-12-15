import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { HTTP_IDS, assertAction, createHttpFixture } from '../api/support/http.ts';
import { prepareHttpAuctionFixture } from '../api/support/http-auction-fixtures.ts';
import { createHttpMatchResultFixture } from '../api/support/http-match-fixtures.ts';
import { appErrors, createBrowserFixture, sessionContext } from './support/browser.ts';

const home = '/g/' + HTTP_IDS.guild;
const rail = 'nav[aria-label="서버 메뉴"]';

test('모바일 메뉴를 열자마자 선택한 링크는 첫 프레임 뒤에도 포커스를 유지한다', async (t) => {
    const { page, url, errors } = await createBrowserFixture(t, { width: 390 });
    await page.goto(url + home, { waitUntil: 'networkidle' });
    const selector = rail + ' a[href$="/matches"]';
    await page.getByRole('button', { name: '메뉴', exact: true }).evaluate(async (button, target) => {
        (button as HTMLButtonElement).click();
        // 메뉴가 구성된 직후, 초기 포커스 이동이 예약된 프레임보다 먼저 선택한다.
        await Promise.resolve();
        document.querySelector<HTMLAnchorElement>(target)!.focus();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }, selector);
    assert.equal(await page.locator(selector).evaluate((a) => document.activeElement === a), true);
    await page.keyboard.press('Enter');
    await page.locator('#done-matches').waitFor();
    assert.deepEqual(errors, []);
});

test('서버 선택 목록을 기다리는 동안 경기 기록을 표시하고 열린 메뉴도 갱신한다', async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const f = await createHttpFixture(t, [
        {
            method: 'GET',
            url: 'https://discord.com/api/v10/users/@me/guilds?limit=200',
            body: [HTTP_IDS.guild, HTTP_IDS.otherGuild].map((id) => ({
                id,
                name: 'HTTP 검증 서버',
                icon: null
            })),
            delayMs: 1600
        }
    ]);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await sessionContext(context, f, (await f.session(HTTP_IDS.member)).cookie);
    // 다른 탭에서 로그인한 경우처럼 첫 공개 방문 뒤에 세션을 연결한다.
    const cookies = await context.cookies();
    await context.clearCookies();
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = appErrors(page);
    await page.goto(f.url + home, { waitUntil: 'networkidle' });
    await context.addCookies(cookies);
    await page.locator(rail + ' a[href$="/matches"]').press('Enter');
    await page.locator('#done-matches').waitFor();
    await page.getByRole('button', { name: '서버 선택', exact: true }).click();
    const menu = page.getByRole('menu', { name: '서버 선택' });
    await menu.getByText('서버 목록을 불러오는 중…').waitFor();
    await menu.locator('button:enabled').waitFor();
    assert.equal(await menu.getByRole('menuitem').count(), 2);
    assert.deepEqual(errors, []);
});

test('호버 직후 클릭할 때 같은 데이터를 다시 요청하거나 본문을 캡처하지 않는다', async (t) => {
    const { page, url, errors } = await createBrowserFixture(t, { width: 1440 });
    await page.addInitScript(() => {
        document.startViewTransition = () => {
            throw new Error('메뉴 이동에서 화면을 캡처했습니다.');
        };
    });
    await page.goto(url + home, { waitUntil: 'networkidle' });
    const target = page.locator(rail + ' a[href="' + home + '/matches"]');
    const requests: string[] = [];
    page.on('request', (r) => {
        if (new URL(r.url()).pathname === home + '/matches/__data.json') requests.push(r.url());
    });
    const data = page.waitForResponse((r) => r.url().includes('/matches/__data.json'));
    await target.hover();
    // 첫 프레임으로 충분한 응답은 라우터가 스트림을 취소할 수 있다. 실제 반영은 아래 본문으로 확인한다.
    assert.equal((await data).status(), 200);
    // 클릭 좌표를 다시 맞추는 순간 mousemove가 한 번 더 발생한다.
    await target.click();
    await page.locator('#done-matches').waitFor();
    assert.equal(requests.length, 1);
    assert.deepEqual(errors, []);
});

test('관리·경매 링크에 머물러도 실시간 데이터 조회나 최근 서버 변경을 일으키지 않는다', async (t) => {
    const f = await createBrowserFixture(t, { width: 1440, userId: HTTP_IDS.manager });
    const auction = await prepareHttpAuctionFixture(f);
    const page = f.page;
    await page.goto(f.url + auction.path.replace(/\/auction$/, ''), { waitUntil: 'networkidle' });
    const before = await f.context.cookies();
    const calls: string[] = [];
    page.on('request', (r) => {
        if (r.url().includes('__data.json') || r.url().includes('/auction/live')) calls.push(r.url());
    });
    await page.locator(rail + ' a[href$="/admin"]').hover();
    await page.waitForTimeout(300);
    const link = page.locator('main a[href$="/auction"]').first();
    await link.hover();
    await page.waitForTimeout(300);
    assert.deepEqual(calls, []);
    assert.deepEqual(await f.context.cookies(), before);
    // 세션이 사라진 시점에는 과거 관리 버튼과 계정 정보를 재사용하지 않는다.
    await f.context.clearCookies();
    await link.click();
    await page.waitForURL(f.url + auction.path);
    await page.locator('main [data-scrim-stage="1"]').waitFor();
    assert.equal(await page.locator(rail + ' a[href$="/admin"]').count(), 0);
    assert.equal(await page.getByRole('button', { name: '계정 메뉴' }).count(), 0);
    assert.deepEqual(f.errors, []);
});

test('대진에서 경기 링크를 가리킨 동안 등록된 세트를 진입 즉시 표시한다', async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const f = await createHttpMatchResultFixture(t);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await sessionContext(context, f, f.manager.cookie);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = appErrors(page);
    await page.goto(f.url + home + '/scrims/' + f.scrim.id + '/bracket', { waitUntil: 'networkidle' });
    const link = page.locator('main a[href="' + f.path + '"]:visible').first();
    await link.hover();
    await page.waitForTimeout(300);
    assertAction(await f.record(), 200);
    await link.click();
    await page.waitForURL(f.url + f.path);
    await page.locator('main a[href*="/players/"]').first().waitFor();
    assert.deepEqual(errors, []);
});

test('실패한 사전 요청과 중간에 취소한 탐색 뒤 마지막 선택만 표시한다', async (t) => {
    const { page, url, errors } = await createBrowserFixture(t, { width: 1440 });
    await page.goto(url + home, { waitUntil: 'networkidle' });
    const unhandled: string[] = [];
    page.on('pageerror', (error) => unhandled.push(error.message));
    const list = page.locator(rail + ' a[href$="/scrims"]');
    const failure = page.waitForEvent('requestfailed', (r) => r.url().includes('/scrims/__data.json'));
    await page.route('**/scrims/__data.json*', (r) => r.abort(), { times: 1 });
    await list.hover();
    await failure;
    await page.mouse.move(700, 500);
    const matches = page.locator(rail + ' a[href$="/matches"]');
    const release = Promise.withResolvers<void>();
    await page.route(
        '**/matches/__data.json*',
        async (route) => {
            await release.promise;
            await route.abort();
        },
        { times: 1 }
    );
    const request = page.waitForRequest((r) => r.url().includes('/matches/__data.json'));
    try {
        await matches.press('Enter');
        await request;
        // 서버 응답이 멈춘 동안에도 다시 화면을 그리고 다른 링크로 이동할 수 있다.
        await page.locator('#next-scrim').waitFor();
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
        await list.press('Enter');
        await page.waitForURL(url + home + '/scrims');
    } finally {
        release.resolve();
    }
    await page.getByRole('heading', { name: '내전', level: 1, exact: true }).waitFor();
    await page.waitForLoadState('networkidle');
    assert.equal(page.url(), url + home + '/scrims');
    assert.deepEqual(unhandled, []);
    // 의도적으로 끊은 두 fetch의 콘솔 진단만 허용한다.
    assert.ok(errors.length <= 2);
    assert.deepEqual(
        errors.filter((message) => !message.startsWith('TypeError: Failed to fetch')),
        []
    );
});

test('100회 왕복 탐색 후 DOM과 힙이 계속 증가하지 않는다', { timeout: 120000 }, async (t) => {
    const { page, context, url, errors } = await createBrowserFixture(t, { width: 1440 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(url + home + '/matches', { waitUntil: 'networkidle' });
    const cdp = await context.newCDPSession(page);
    const snapshots = [];
    for (let i = 1; i <= 100; i++) {
        const path = home + (i % 2 ? '/scrims' : '/matches');
        await page.locator(rail + ' a[href="' + path + '"]').press('Enter');
        await page.locator(rail + ' a[href="' + path + '"][aria-current="page"]').waitFor();
        if (i % 20 === 0) {
            await cdp.send('HeapProfiler.collectGarbage');
            snapshots.push({
                nodes: (await cdp.send('Memory.getDOMCounters')).nodes,
                heap: (await cdp.send('Runtime.getHeapUsage')).usedSize
            });
        }
    }
    t.diagnostic(JSON.stringify(snapshots));
    const first = snapshots[0]!,
        last = snapshots.at(-1)!;
    assert.ok(last.nodes <= first.nodes * 1.2 + 100);
    assert.ok(last.heap <= first.heap * 1.2 + 1024 * 1024);
    assert.deepEqual(errors, []);
});

test('첫 표시 프레임에 경기 세트·자동 갱신·시즌 칭호를 조작하면 선택이 반영된다', async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const f = await createHttpMatchResultFixture(t);
    assertAction(await f.record(), 200);
    assertAction(await f.record(2, f.file(1_900_125)), 200);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await sessionContext(context, f, f.manager.cookie);
    const page = await context.newPage();
    const errors = appErrors(page);
    page.setDefaultTimeout(10_000);
    await page.goto(f.url + home + '/matches', { waitUntil: 'networkidle' });

    async function interact(link: string, control: string, feedback: string) {
        // Playwright의 안정화 대기 없이 목적지 첫 표시 프레임에서 직접 이벤트를 보낸다.
        const elapsed = await page.evaluate(
            async ({ link, control, feedback }) => {
                const start = performance.now();
                const destination = document.querySelector<HTMLAnchorElement>(link)!;
                const previous = document.querySelector('main h1')!;
                destination.click();
                let input = 0;
                while (performance.now() - start < 5000) {
                    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                    if (previous.isConnected || location.pathname !== destination.pathname) continue;
                    const el = document.querySelector<HTMLButtonElement>(control);
                    if (
                        !input &&
                        el &&
                        el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
                    ) {
                        const box = el.getBoundingClientRect();
                        if (
                            !el.contains(
                                document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
                            )
                        )
                            continue;
                        input = performance.now() - start;
                        el.click();
                    } else if (input && document.querySelector(feedback)) {
                        return { input, feedback: performance.now() - start };
                    }
                }
                throw new Error('첫 입력 결과를 확인할 수 없습니다. ' + feedback);
            },
            { link, control, feedback }
        );
        t.diagnostic(control + ' ' + JSON.stringify(elapsed));
    }
    const firstSet = '[aria-label="세트 선택"] button:first-child';
    await interact('main a[href="' + f.path + '"]', firstSet, firstSet + '[aria-pressed="true"]');
    await page.waitForURL((url) => url.searchParams.has('game'));
    const refresh = '[aria-label="통계 갱신"] button:first-child';
    await interact(rail + ' a[href$="/stats"]', refresh, refresh + '[aria-pressed="false"]');
    await interact(
        rail + ' a[href="' + home + '"]',
        'main button[aria-label="다음 칭호"]',
        '[aria-label="칭호 바로 선택"] button:nth-child(2)[aria-current="true"]'
    );
    assert.deepEqual(errors, []);
});
