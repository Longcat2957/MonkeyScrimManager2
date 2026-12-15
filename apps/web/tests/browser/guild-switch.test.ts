import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq } from 'drizzle-orm';
import { guildMembers, guilds } from '../../src/lib/server/db/schema.ts';
import { HTTP_IDS } from '../api/support/http.ts';
import { assertNoOverflow, createBrowserFixture } from './support/browser.ts';

const home = '/g/' + HTTP_IDS.guild;
const other = '/g/' + HTTP_IDS.otherGuild;
const recent = '__Host-monkeybot_last_guild';
const rail = 'nav[aria-label="서버 메뉴"]';

for (const width of [1440, 390]) {
    test(`서버 선택과 이력 이동 시 세션·권한과 서버별 본문을 새로 구성한다 (${width}px)`, async (t) => {
        const { page, context, url, db, errors } = await createBrowserFixture(t, {
            width,
            userId: HTTP_IDS.manager
        });
        await page.goto(url + home, { waitUntil: 'networkidle' });
        const epoch = await page.evaluate(() => performance.timeOrigin);
        const pick = page.getByRole('button', { name: '서버 선택', exact: true });
        const item = page.locator('[role="menuitem"]:enabled');
        const cookie = async () => (await context.cookies()).find((entry) => entry.name === recent)?.value;
        const activity = page.locator('[aria-label="보기 선택"] button');
        await activity.first().click();
        assert.equal(await activity.first().getAttribute('aria-pressed'), 'true');

        await db.update(guilds).set({ name: '다른 서버' }).where(eq(guilds.id, HTTP_IDS.otherGuild));
        await db
            .update(guildMembers)
            .set({ manageGuild: false, isAdmin: false })
            .where(
                and(eq(guildMembers.userId, HTTP_IDS.manager), eq(guildMembers.guildId, HTTP_IDS.otherGuild))
            );
        const requests: string[] = [];
        page.on('request', (r) => {
            if (new URL(r.url()).pathname.startsWith(other)) requests.push(r.url());
        });
        await pick.click();
        await item.hover();
        await page.waitForTimeout(300);
        assert.deepEqual(requests, []);
        assert.equal(await cookie(), HTTP_IDS.guild);
        const navigate = async (path: string, run: () => Promise<unknown>) => {
            const stored = page.waitForResponse((r) => r.url() === url + path + '?/remember');
            await run();
            const response = await stored;
            await response.finished();
            assert.equal(response.status(), 200);
            await page.waitForURL(url + path);
            await page
                .getByRole('heading', {
                    level: 1,
                    name: path === other ? '다른 서버' : 'HTTP 검증 서버',
                    exact: true
                })
                .waitFor();
            assert.equal(await cookie(), path.split('/').at(-1));
            assert.equal(await page.evaluate(() => performance.timeOrigin), epoch);
            assert.equal(await activity.last().getAttribute('aria-pressed'), 'true');
            if (width === 390) await page.getByRole('button', { name: '메뉴', exact: true }).click();
            assert.equal(await page.locator(rail + ' a[href$="/admin"]').count(), path === home ? 1 : 0);
            assert.equal(await page.locator(rail + ' a:not([href^="' + path + '"])').count(), 0);
            if (width === 390) await page.keyboard.press('Escape');
            await assertNoOverflow(page, '서버 선택');
        };
        await navigate(other, () => (width === 1440 ? item.click() : item.press('Enter')));
        await page.waitForTimeout(100);
        assert.deepEqual(
            requests
                .filter((request) => new URL(request).pathname.endsWith('/__data.json'))
                .map((request) => new URL(request).pathname),
            [other + '/__data.json']
        );
        if (width === 1440) {
            const preload = page.waitForResponse(
                (r) => new URL(r.url()).pathname === other + '/matches/__data.json'
            );
            await page.locator(rail + ' a[href$="/matches"]').hover();
            assert.equal((await preload).status(), 200);
        }
        await navigate(home, () => page.goBack());
        await navigate(other, () => page.goForward());

        // 다른 탭에서 세션이 종료됐다면 공개 화면만 남겨야 한다.
        await pick.click();
        await context.clearCookies();
        await item.click();
        await page.waitForURL(url + home);
        await page.getByRole('link', { name: '로그인' }).waitFor();
        assert.equal(await pick.count(), 0);
        assert.equal(await cookie(), undefined);
        assert.deepEqual(errors, []);
    });
}

test('다른 서버 응답이 늦어 이동을 취소해도 마지막 방문은 바뀌지 않는다', async (t) => {
    const { page, context, url, errors } = await createBrowserFixture(t, {
        width: 1440,
        userId: HTTP_IDS.member
    });
    await page.goto(url + home, { waitUntil: 'networkidle' });
    const release = Promise.withResolvers<void>();
    const requestPath = other + '/__data.json';
    const requested = page.waitForRequest((r) => new URL(r.url()).pathname === requestPath);
    await page.route('**' + other + '/__data.json*', async (route) => {
        await release.promise;
        await route.fallback();
    });
    await page.getByRole('button', { name: '서버 선택', exact: true }).click();
    await page.locator('[role="menuitem"]:enabled').click();
    await requested;
    const late = page.waitForResponse((r) => new URL(r.url()).pathname === requestPath);
    try {
        await page.locator(rail + ' a[href$="/matches"]').press('Enter');
        await page.locator('#done-matches').waitFor();
    } finally {
        release.resolve();
    }
    // 라우터가 사용하지 않는 스트림을 취소해도 쿠키 헤더는 확인할 수 있다.
    assert.equal(await (await late).headerValue('set-cookie'), null);
    await page.waitForLoadState('networkidle');
    assert.equal(page.url(), url + home + '/matches');
    assert.equal((await context.cookies()).find((entry) => entry.name === recent)?.value, HTTP_IDS.guild);
    assert.deepEqual(errors, []);
});
