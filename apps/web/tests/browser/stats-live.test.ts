import assert from 'node:assert/strict';
import test from 'node:test';
import { stringify, unflatten } from 'devalue';
import { chromium, type Page } from 'playwright';
import type { StatsSnapshot } from '../../src/lib/features/stats/types.ts';
import { groupSeasonTitles } from '../../src/lib/features/players/achievements.ts';
import * as schema from '../../src/lib/server/db/schema.ts';
import { assertAction } from '../api/support/http.ts';
import { createHttpRecordSeasonsFixture } from '../api/support/http-record-seasons-fixtures.ts';
import { appErrors, assertNoOverflow, sessionContext } from './support/browser.ts';

type Fixture = Awaited<ReturnType<typeof createHttpRecordSeasonsFixture>>;
const fetchError = '통계를 새로 불러오지 못했어요. 다시 시도해 주세요.';
const timeoutError = '통계를 불러오는 시간이 길어지고 있어요. 다시 시도해 주세요.';

async function ready(page: Page) {
    await page.getByRole('heading', { name: '통계', level: 1, exact: true }).waitFor();
    await page.getByRole('button', { name: '자동 갱신', exact: true }).waitFor();
    await page.getByRole('button', { name: '최소 게임 늘리기', exact: true }).waitFor();
    await page.clock.runFor(40);
}

function games(page: Page) {
    return page.getByText('총 게임', { exact: true }).locator('xpath=../..').locator(':scope > p');
}

/** 계산 정확도가 아니라 기존 UI의 쪽·열린 항목 수명만 검증하는 명시적 화면 표본이다. */
function uiSnapshot(snapshot: StatsSnapshot, version: number): StatsSnapshot {
    assert.equal(snapshot.empty, false);
    if (snapshot.empty) throw new Error('UI 보존 표본은 실제 기록이 있는 응답을 사용한다.');
    if (version === 4) {
        const { guildId, requestKey, seasons, selectedSeasonId, position, minGames } = snapshot;
        return {
            guildId,
            requestKey,
            seasons,
            selectedSeasonId,
            position,
            minGames,
            empty: true
        };
    }
    const base = snapshot.leaderboard[0]!;
    const row = (index: number) => ({
        ...base,
        userId: String(980000000000000000n + BigInt(index)),
        identityKey: '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'),
        displayName: 'UI 주입 사용자 ' + (index + 1),
        iconUrl: null,
        games: 10,
        wins: 5,
        mmr: 1700 - index,
        kda: 3 + index / 10,
        badges: index === 15 ? [{ id: 'season-cs', title: '20대 사망원인 1위 한라인만 더', tied: false }] : []
    });
    const entries = Array.from({ length: 11 }, (_, index) => ({
        userId: row(index).userId,
        displayName: row(index).displayName,
        iconUrl: null,
        position: null,
        score: version,
        sample: 10 + index,
        rank: 1,
        tied: true
    }));
    return {
        ...snapshot,
        achievements: groupSeasonTitles([
            { ...entries[0]!, titleId: 'season-kills', tied: false },
            ...entries.map((entry) => ({ ...entry, titleId: 'season-cs' as const })),
            { ...entries[0]!, titleId: 'season-efficiency', position: 'mid' },
            { ...entries[0]!, titleId: 'season-efficiency', position: 'support' },
            { ...entries[0]!, titleId: 'season-one-trick' }
        ]),
        leaderboard: version === 3 ? [] : Array.from({ length: 30 }, (_, index) => row(index)),
        playerCount: 30,
        champions: Array.from({ length: version === 3 ? 0 : 20 }, (_, index) => ({
            champion: { id: 'ui-fixture-' + index, name: 'UI 주입 챔피언 ' + (index + 1), iconUrl: null },
            games: 10 + version,
            wins: 5,
            kda: 3
        }))
    };
}

async function injectedState(
    browser: Awaited<ReturnType<typeof chromium.launch>>,
    f: Fixture,
    width: number,
    theme: string
) {
    const context = await browser.newContext({
        viewport: { width, height: width === 390 ? 844 : 1000 },
        reducedMotion: 'reduce'
    });
    try {
        await sessionContext(context, f);
        await context.addInitScript((mode) => localStorage.setItem('theme-mode', mode), theme);
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        await page.clock.install();
        const errors = appErrors(page);
        let liveVersion = 2;
        await context.route('**/*', async (route) => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.origin !== new URL(f.url).origin) return route.fallback();
            if (url.pathname !== f.paths.stats + '/__data.json' && url.pathname !== f.paths.stats + '/live')
                return route.fallback();
            const response = await route.fetch({
                headers: { ...request.headers(), 'x-forwarded-proto': 'https' },
                maxRedirects: 0
            });
            if (url.pathname.endsWith('/live')) {
                const snapshot = (await response.json()) as StatsSnapshot;
                await route.fulfill({ response, json: uiSnapshot(snapshot, liveVersion) });
            } else {
                const payload = (await response.json()) as {
                    nodes: ({ type: string; data?: unknown[] } | null)[];
                };
                for (const node of payload.nodes) {
                    if (node?.type !== 'data' || !node.data) continue;
                    const snapshot = unflatten(node.data) as StatsSnapshot;
                    if (
                        snapshot &&
                        typeof snapshot === 'object' &&
                        'requestKey' in snapshot &&
                        'kpis' in snapshot
                    )
                        node.data = JSON.parse(stringify(uiSnapshot(snapshot, 1)));
                }
                await route.fulfill({ response, json: payload });
            }
        });
        await page.goto(f.url + f.paths.stats + '?season=' + f.previousSeason.id + '&min=1&position=top');
        await ready(page);
        await page.getByRole('heading', { name: '챔피언 탑', exact: true }).waitFor();
        await page
            .getByRole('group', { name: '포지션 필터', exact: true })
            .getByRole('button', { name: '전체', exact: true })
            .press('Enter');
        await page.waitForURL((url) => !url.searchParams.has('position'));
        const leaderboard = page.getByRole('region', { name: '사용자별 지표', exact: true });
        await leaderboard.locator('tbody tr').nth(19).waitFor();
        await page.getByRole('heading', { name: '챔피언', exact: true }).waitFor();
        const badge = leaderboard.getByText('20대 사망원인 1위 한라인만 더', { exact: true });
        const nameBox = await leaderboard.getByText('UI 주입 사용자 16', { exact: true }).boundingBox();
        const badgeBox = await badge.boundingBox();
        assert.ok(nameBox && badgeBox && Math.abs(nameBox.x - badgeBox.x) < 1);
        assert.ok(badgeBox.y >= nameBox.y + nameBox.height);
        const firstRow = leaderboard.locator('tbody tr').first();
        const rowColors = () =>
            firstRow.evaluate((row) => [
                getComputedStyle(row).backgroundColor,
                getComputedStyle(row.querySelector('th')!).backgroundColor
            ]);
        const [base, nameBase] = await rowColors();
        assert.equal(nameBase, base);
        await firstRow.getByRole('link').focus();
        const [focused, nameFocused] = await rowColors();
        assert.notEqual(focused, base);
        assert.equal(nameFocused, focused);
        await firstRow.getByRole('link').blur();
        if (await page.evaluate(() => matchMedia('(hover: hover)').matches)) {
            await firstRow.getByRole('rowheader').hover();
            assert.deepEqual(await rowColors(), [focused, focused]);
        }
        const rating = leaderboard.getByRole('columnheader', { name: '최고 MMR', exact: true });
        assert.equal(await rating.getAttribute('aria-sort'), 'descending');
        assert.equal(await leaderboard.locator('thead button').count(), 0);
        const points = firstRow.getByRole('cell', { name: '1,700', exact: true });
        const box = await points.boundingBox();
        const region = await leaderboard.boundingBox();
        assert.ok(box && region && box.x >= region.x && box.x + box.width <= region.x + region.width);
        if (width === 390) {
            // 12위의 오른쪽 지표를 읽을 때 선수 이름과 열 제목을 함께 볼 수 있어야 한다.
            const twelfth = leaderboard.locator('tbody tr').nth(11);
            await twelfth
                .getByRole('cell')
                .last()
                .evaluate((cell) => {
                    cell.scrollIntoView({ block: 'center', inline: 'end' });
                });
            const viewport = await leaderboard.boundingBox();
            const vision = await leaderboard.getByRole('columnheader', { name: '시야' }).boundingBox();
            const name = await twelfth.getByRole('rowheader').boundingBox();
            assert.ok(viewport && vision && name);
            assert.ok(Math.abs(vision.y - viewport.y) < 1 && Math.abs(name.x - viewport.x) < 1);
            assert.ok(vision.x + vision.width <= viewport.x + viewport.width + 1);
            assert.ok(name.y > vision.y && name.y + name.height <= viewport.y + viewport.height);
        }
        await page
            .getByRole('navigation', { name: '리더보드 쪽 이동', exact: true })
            .getByRole('button', { name: '2', exact: true })
            .press('Enter');
        assert.equal(await firstRow.getByRole('link').getAttribute('aria-label'), 'UI 주입 사용자 21');
        assert.equal(await leaderboard.evaluate((node) => node.scrollTop), 0);
        await page
            .getByRole('navigation', { name: '챔피언 쪽 이동', exact: true })
            .getByRole('button', { name: '2', exact: true })
            .press('Enter');
        const deck = page.getByRole('group', { name: '시즌 칭호', exact: true });
        const cards = deck.locator('article');
        const next = deck.getByRole('button', { name: '다음 칭호' });
        const dots = deck.getByRole('group', { name: '칭호 바로 선택' }).getByRole('button');
        await next.focus();
        if (width === 390) {
            assert.equal(await dots.count(), 0);
        } else {
            for (const [key, index] of [
                ['Tab', 0],
                ['ArrowLeft', 4],
                ['ArrowRight', 0],
                ['End', 4],
                ['Home', 0]
            ] as const) {
                await page.keyboard.press(key);
                assert.equal(await dots.nth(index).evaluate((node) => node === document.activeElement), true);
                assert.equal(await dots.nth(index).getAttribute('aria-current'), 'true');
            }
        }
        await page.keyboard.press('Tab');
        assert.equal(await deck.evaluate((node) => node.contains(document.activeElement)), false);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        // 양끝을 지나고 바로 반대로 움직여도 칭호와 포지션마다 자기 배경 한 장만 보인다.
        for (const [direction, number] of [
            ['이전', 5],
            ['다음', 1],
            ['다음', 2],
            ['이전', 1]
        ] as const) {
            await deck.getByRole('button', { name: direction + ' 칭호' }).dispatchEvent('click');
            const sources = await cards
                .locator('img.splash')
                .evaluateAll((images) => images.map((image) => image.getAttribute('src')));
            assert.equal(new Set(sources).size, 5);
            await page.clock.runFor(32);
            assert.equal(
                await deck.locator('[data-active="true"]').evaluate((card) => getComputedStyle(card).opacity),
                '1'
            );
            if (width === 390) await deck.getByText(`${number} / 5`, { exact: true }).waitFor();
            assert.equal(
                await deck.locator('[data-active="true"] h3').innerText(),
                await deck.locator('button[aria-current="true"]').getAttribute('aria-label')
            );
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.getByRole('button', { name: '칭호별 순위', exact: true }).press('Enter');
        const dialog = page.getByRole('dialog', { name: '칭호별 순위', exact: true });
        const selected = dialog.getByRole('button', { name: '20대 사망원인 1위 한라인만 더', exact: true });
        await selected.press('Enter');
        await dialog.getByText('정글 외 포지션의 분당 CS · 10세트 이상', { exact: true }).waitFor();
        assert.equal(await dialog.getByText('공동 1위', { exact: true }).count(), 11);
        await assertNoOverflow(page, 'injected-open-achievement');
        await page.keyboard.press('Escape');
        const holders = page.getByRole('list', { name: '시즌 칭호 보유자', exact: true });
        assert.equal(await holders.getByRole('listitem').count(), 11);
        await page.getByRole('button', { name: '이전 칭호', exact: true }).press('Enter');
        assert.equal(await holders.getByRole('listitem').count(), 1);
        await page.getByRole('button', { name: '다음 칭호', exact: true }).press('Enter');
        await page.getByRole('button', { name: '칭호별 순위', exact: true }).press('Enter');
        const live = page.waitForResponse(
            (response) => new URL(response.url()).pathname === f.paths.stats + '/live'
        );
        await page.clock.fastForward(30_100);
        assert.equal((await live).status(), 200);
        await dialog.getByText('2CS/분', { exact: true }).first().waitFor();
        assert.equal(await selected.getAttribute('aria-pressed'), 'true');
        for (const label of ['리더보드 쪽 이동', '챔피언 쪽 이동'])
            assert.equal(
                await page.locator(`nav[aria-label="${label}"] button[aria-current="page"]`).innerText(),
                '2'
            );
        await assertNoOverflow(page, 'injected-preserved-after-refresh');
        const nextVersion = async (version: number) => {
            liveVersion = version;
            const response = page.waitForResponse(
                (reply) => new URL(reply.url()).pathname === f.paths.stats + '/live'
            );
            await page.clock.fastForward(30_100);
            assert.equal((await response).status(), 200);
            await page.clock.runFor(40);
        };
        // 같은 조건의 표본이 사라졌다 돌아오면 쪽은 안전한 첫 쪽으로 줄인다.
        await nextVersion(3);
        await dialog.getByText('3CS/분', { exact: true }).first().waitFor();
        await page.getByText('이 조건에는 챔피언 기록이 없어요', { exact: true }).waitFor();
        await nextVersion(4);
        await selected.waitFor({ state: 'hidden' });
        await page.getByText('이 시즌에는 기록된 게임이 없어요', { exact: true }).waitFor();
        await nextVersion(5);
        await leaderboard.locator('tbody tr').nth(19).waitFor();
        assert.equal(await firstRow.getByRole('link').getAttribute('aria-label'), 'UI 주입 사용자 1');
        for (const label of ['리더보드 쪽 이동', '챔피언 쪽 이동'])
            assert.equal(
                await page.locator(`nav[aria-label="${label}"] button[aria-current="page"]`).innerText(),
                '1'
            );
        assert.equal(await page.getByRole('dialog', { name: '칭호별 순위', exact: true }).count(), 0);
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
    }
}

for (const width of [1440, 390])
    for (const theme of ['primary', 'dark'])
        test(
            `통계 자동 갱신은 실제 결과·실패 복구·필터와 요청 수명을 유지한다: ${width}px ${theme}`,
            { timeout: 120_000 },
            async (t) => {
                let release = () => {};
                t.after(() => release());
                const browser = await chromium.launch({ headless: true });
                t.after(() => browser.close());
                const f = await createHttpRecordSeasonsFixture(t);
                const context = await browser.newContext({
                    viewport: { width, height: width === 390 ? 844 : 1000 },
                    reducedMotion: 'reduce'
                });
                await sessionContext(context, f);
                await context.addInitScript((mode) => localStorage.setItem('theme-mode', mode), theme);
                const page = await context.newPage();
                page.setDefaultTimeout(10_000);
                await page.clock.install();
                const errors = appErrors(page);
                const requests: URL[] = [];
                let posts = 0;
                const isLive = (url: string) => {
                    const target = new URL(url);
                    return (
                        target.origin === new URL(f.url).origin && target.pathname === f.paths.stats + '/live'
                    );
                };
                page.on('request', (request) => {
                    if (request.method() === 'POST') posts++;
                    if (isLive(request.url())) requests.push(new URL(request.url()));
                });
                let fault: 'failure' | 'hold' | null = null;
                let arrived = () => {};
                let held = Promise.resolve();
                const hold = () => {
                    const pending = new Promise<void>((done) => {
                        arrived = done;
                    });
                    held = new Promise<void>((done) => {
                        release = done;
                    });
                    fault = 'hold';
                    return pending;
                };
                await context.route('**/*', async (route) => {
                    if (!isLive(route.request().url())) return route.fallback();
                    if (fault === 'failure') {
                        fault = null;
                        return route.fulfill({
                            status: 503,
                            contentType: 'application/json',
                            json: { message: '격리 통계 조회 실패' }
                        });
                    }
                    if (fault !== 'hold') return route.fallback();
                    fault = null;
                    const response = await route.fetch({
                        headers: { ...route.request().headers(), 'x-forwarded-proto': 'https' },
                        maxRedirects: 0
                    });
                    arrived();
                    await held;
                    await route.fulfill({ response }).catch(() => {});
                });
                const responseAfter = async (run: () => Promise<unknown>, status = 200) => {
                    const pending = page.waitForResponse((response) => isLive(response.url()));
                    await run();
                    const response = await pending;
                    assert.equal(response.status(), status);
                    if (status === 200) assert.match(response.headers()['cache-control'] ?? '', /no-store/);
                    await page.clock.runFor(40);
                    return response;
                };
                await page.goto(f.url + f.paths.stats + '?season=' + f.previousSeason.id + '&min=1&keep=1');
                await ready(page);
                assert.equal(await games(page).innerText(), '1');
                const automatic = page.getByRole('button', { name: '자동 갱신', exact: true });
                const manual = page.getByRole('button', { name: '새로고침', exact: true });
                assert.equal(await automatic.count(), 1);
                assert.equal(await manual.count(), 1);
                assert.equal(await automatic.getAttribute('aria-pressed'), 'true');
                assert.equal(requests.length, 0);
                await page.getByRole('heading', { name: '시즌 칭호', exact: true }).waitFor();
                await page
                    .getByRole('group', { name: '포지션 필터', exact: true })
                    .getByRole('button', { name: '탑', exact: true })
                    .press('Enter');
                await page.waitForURL((url) => url.searchParams.get('position') === 'top');
                await page.getByRole('button', { name: '최소 게임 늘리기', exact: true }).press('Enter');
                await page.waitForURL((url) => url.searchParams.get('min') === '2');
                await page.getByText('2게임 이상 뛴 사람이 없어요', { exact: true }).waitFor();
                assert.equal(requests.length, 0);

                // 활성 시즌이 이미 바뀌어도 기존 출전 라인업의 다음 실제 ROFL은 고정한 시즌에 반영한다.
                assertAction(await f.record(2, f.file(1_900_000)), 200);
                assert.equal((await f.db.select().from(schema.games)).length, 2);
                assert.equal((await f.db.select().from(schema.mmrLedgerEntries)).length, 20);
                assert.ok(
                    (await f.db.select().from(schema.userPositionMmr)).every(
                        (row) => row.seasonId === f.previousSeason.id
                    )
                );
                assert.equal(await games(page).innerText(), '1');
                const refreshed = await responseAfter(() => page.clock.fastForward(30_100));
                const realSnapshot = (await refreshed.json()) as StatsSnapshot;
                assert.ok(!realSnapshot.empty);
                assert.ok(realSnapshot.achievements.some((group) => group.id === 'season-champion-pool'));
                const redTopId = f.identities[5]!.userId;
                const redTop = realSnapshot.leaderboard.find((row) => row.userId === redTopId)!;
                // 두 세트 모두 레드 탑은 5킬 7어시스트, 레드 팀은 합계 35킬이다.
                assert.equal(redTop.killParticipation, 24 / 70);
                await page.waitForFunction(() => {
                    const label = [...document.querySelectorAll('p')].find(
                        (node) => node.textContent?.trim() === '총 게임'
                    );
                    return (
                        label?.parentElement?.parentElement
                            ?.querySelector(':scope > p')
                            ?.textContent?.trim() === '2'
                    );
                });
                assert.equal(await games(page).innerText(), '2');
                await page
                    .getByRole('row')
                    .filter({ has: page.locator(`a[href*="/players/${redTopId}"]`) })
                    .getByRole('cell', { name: '34%', exact: true })
                    .waitFor();
                await page.evaluate(() => {
                    location.hash = 'stats-same-view';
                });
                await page.waitForURL((url) => url.hash === '#stats-same-view');
                await page.clock.runFor(40);
                assert.equal(await games(page).innerText(), '2');
                // 무관 쿼리의 실제 클라이언트 탐색만 재현하고 제품 화면에는 없는 임시 링크를 바로 제거한다.
                const sameView = new URL(page.url());
                sameView.searchParams.set('keep', '2');
                await page.evaluate((href) => {
                    Reflect.set(window, '__statsNavigationProbe', true);
                    const link = document.createElement('a');
                    link.href = href;
                    link.id = 'stats-navigation-probe';
                    link.textContent = 'UI 탐색 표본';
                    document.body.append(link);
                }, sameView.href);
                await page.locator('#stats-navigation-probe').press('Enter');
                await page.waitForURL((url) => url.searchParams.get('keep') === '2');
                await page.clock.runFor(40);
                assert.equal(await page.evaluate(() => Reflect.get(window, '__statsNavigationProbe')), true);
                await page.evaluate(() => {
                    document.getElementById('stats-navigation-probe')?.remove();
                    Reflect.deleteProperty(window, '__statsNavigationProbe');
                });
                assert.equal(await games(page).innerText(), '2');
                const leaderboard = page.getByRole('region', { name: '사용자별 지표', exact: true });
                await leaderboard.locator('tbody tr').nth(1).waitFor();
                assert.equal(await leaderboard.locator('tbody tr').count(), 2);
                const rating = leaderboard.getByRole('columnheader', { name: 'MMR', exact: true });
                assert.equal(await rating.getAttribute('aria-sort'), 'descending');
                const selected = page
                    .getByRole('group', { name: '포지션 필터', exact: true })
                    .getByRole('button', { name: '탑', exact: true });
                assert.equal(await selected.getAttribute('aria-pressed'), 'true');
                assert.equal(new URL(page.url()).searchParams.get('min'), '2');
                assert.equal(new URL(page.url()).searchParams.get('season'), f.previousSeason.id);
                assert.equal(new URL(page.url()).searchParams.get('keep'), '2');
                assert.equal(requests.at(-1)!.searchParams.get('season'), f.previousSeason.id);
                assert.equal(requests.at(-1)!.searchParams.get('position'), 'top');
                assert.equal(requests.at(-1)!.searchParams.get('min'), '2');
                await assertNoOverflow(page, 'auto-refreshed-real-stats');
                const preserved = await leaderboard.innerText();
                fault = 'failure';
                await responseAfter(() => page.clock.fastForward(30_100), 503);
                await page.getByText(fetchError, { exact: true }).waitFor();
                assert.equal(await games(page).innerText(), '2');
                assert.equal(await leaderboard.innerText(), preserved);
                await assertNoOverflow(page, 'refresh-error-retains-stats');
                const failedCount = requests.length;
                await page.clock.fastForward(50_000);
                assert.equal(requests.length, failedCount);
                await responseAfter(() => manual.press('Enter'));
                await page.getByText(fetchError, { exact: true }).waitFor({ state: 'hidden' });
                assert.equal(await rating.getAttribute('aria-sort'), 'descending');

                const timedOut = hold();
                await page.clock.fastForward(30_100);
                await timedOut;
                const pendingCount = requests.length;
                assert.equal(await manual.isDisabled(), true);
                await manual.press('Enter');
                await page.clock.fastForward(10_000);
                assert.equal(requests.length, pendingCount);
                await page.clock.fastForward(5_100);
                await page.getByText(timeoutError, { exact: true }).waitFor();
                assert.equal(await manual.isEnabled(), true);
                release();
                await page.clock.runFor(40);
                assert.equal(await games(page).innerText(), '2');
                await page.getByText(timeoutError, { exact: true }).waitFor();
                await responseAfter(() => manual.press('Enter'));
                await page.getByText(timeoutError, { exact: true }).waitFor({ state: 'hidden' });

                const pausing = hold();
                await page.clock.fastForward(30_100);
                await pausing;
                const beforePause = requests.length;
                assert.equal(await automatic.isEnabled(), true);
                await automatic.press('Space');
                assert.equal(await automatic.getAttribute('aria-pressed'), 'false');
                assert.equal(await manual.isEnabled(), true);
                release();
                await page.clock.fastForward(90_000);
                assert.equal(requests.length, beforePause);
                await responseAfter(() => manual.press('Enter'));
                assert.equal(await automatic.getAttribute('aria-pressed'), 'false');
                const pausedCount = requests.length;
                await page.clock.fastForward(60_000);
                assert.equal(requests.length, pausedCount);
                await responseAfter(() => automatic.press('Space'));
                assert.equal(await automatic.getAttribute('aria-pressed'), 'true');

                await page.evaluate(() => {
                    Object.defineProperty(document, 'visibilityState', {
                        configurable: true,
                        value: 'hidden'
                    });
                    document.dispatchEvent(new Event('visibilitychange'));
                });
                const hiddenCount = requests.length;
                await page.clock.fastForward(60_000);
                assert.equal(requests.length, hiddenCount);
                await responseAfter(() =>
                    page.evaluate(() => {
                        Reflect.deleteProperty(document, 'visibilityState');
                        document.dispatchEvent(new Event('visibilitychange'));
                    })
                );
                await context.setOffline(true);
                const offlineCount = requests.length;
                await page.clock.fastForward(60_000);
                assert.equal(requests.length, offlineCount);
                await responseAfter(() => context.setOffline(false));

                const leaving = hold();
                await page.clock.fastForward(30_100);
                await leaving;
                const beforeLeave = requests.length;
                await page.getByRole('link', { name: '문서', exact: true }).press('Enter');
                await page.waitForURL((url) => url.pathname === '/docs');
                release();
                await page.clock.fastForward(120_000);
                assert.equal(requests.length, beforeLeave);
                assert.equal(new URL(page.url()).pathname, '/docs');
                assert.deepEqual(errors, []);
                assert.equal(posts, 0);
                assert.equal(
                    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
                    false
                );
                // 문서로 이동하며 시작한 시연 이미지 요청이 끝나기 전에 응답을 폐기하지 않는다.
                await context.unrouteAll({ behavior: 'wait' });
                await context.close();
                if ((width === 1440 && theme === 'primary') || (width === 390 && theme === 'dark'))
                    await injectedState(browser, f, width, theme);
            }
        );
