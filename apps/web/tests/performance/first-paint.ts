import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';
import { createHttpMatchResultFixture } from '../api/support/http-match-fixtures.ts';
import { assertAction, fixtureUpstreams, HTTP_COOKIE, HTTP_IDS } from '../api/support/http.ts';
import { directory } from './directory.ts';
import { percentile } from './model.ts';
import { instrument } from './probe.ts';

test('같은 경로에서 빌드 순서를 바꿔가며 첫 방문과 반복 방문을 비교한다', async (t) => {
    const browser = await chromium.launch({
        args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
    });
    t.after(() => browser.close());
    const overrides = fixtureUpstreams()
        .filter((r) => r.url.startsWith('https://discord.com/'))
        .map((r) => ({ ...r, delayMs: 60 }));
    const setup = async (entry: string) => {
        const fixture = await createHttpMatchResultFixture(t, overrides, { handler: new URL(entry) });
        assertAction(await fixture.record(), 200);
        return fixture;
    };
    const builds = [
        { name: 'baseline', app: await setup(process.env.PERF_BASE_BUILD!) },
        { name: 'candidate', app: await setup(process.env.PERF_BUILD!) }
    ];
    const samples = [];
    for (const path of ['', '/matches']) {
        if (path) {
            for (const { app } of builds) assertAction(await app.record(2, app.file(1_900_125)), 200);
        }
        for (let round = 1; round <= 20; round++) {
            for (const { name, app } of round % 2 ? builds : builds.toReversed()) {
                const context = await browser.newContext({
                    viewport: { width: 1440, height: 900 },
                    extraHTTPHeaders: { 'x-forwarded-proto': 'https' }
                });
                await context.addCookies([
                    {
                        name: HTTP_COOKIE,
                        value: app.manager.cookie.split('=')[1]!,
                        domain: '127.0.0.1',
                        path: '/',
                        secure: true,
                        httpOnly: true,
                        sameSite: 'Lax'
                    }
                ]);
                const page = await context.newPage();
                await instrument(page, false);
                for (const cache of ['cold', 'warm']) {
                    const before = app.upstreamCalls.length;
                    const response = await page.goto(app.url + '/g/' + HTTP_IDS.guild + path);
                    assert.equal(response?.status(), 200);
                    await page.locator(path ? '#done-matches' : '#next-scrim').waitFor();
                    await page.waitForTimeout(180);
                    const paint = await page.evaluate(() => ({
                        ms: performance.getEntriesByName('first-contentful-paint')[0]!.startTime,
                        firstByte: (
                            performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
                        ).responseStart
                    }));
                    const discord = app.upstreamCalls
                        .slice(before)
                        .filter((s) => s.startsWith('https://discord.com/')).length;
                    samples.push({ name, cache, path: path || '/home', round, ...paint, discord });
                }
                await context.close();
            }
        }
    }
    const groups = Object.groupBy(samples, (s) => s.name + '-' + s.cache);
    const summary = Object.fromEntries(
        Object.entries(groups).map(([key, rows]) => {
            assert.ok(rows?.length === 40);
            const values = rows.map((s) => s.ms);
            return [
                key,
                {
                    n: rows.length,
                    p50: percentile(values, 0.5),
                    p95: percentile(values, 0.95),
                    discord: rows.filter((s) => s.discord).length
                }
            ];
        })
    );
    console.table(summary);
    const report = {
        baseline: process.env.PERF_BASE_REVISION,
        candidate: process.env.PERF_REVISION,
        browser: browser.version(),
        summary,
        samples
    };
    await writeFile(new URL('first-paint.json', directory), JSON.stringify(report, null, 2) + '\n');
});
