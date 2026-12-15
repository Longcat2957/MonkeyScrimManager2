import assert from 'node:assert/strict';
import test from 'node:test';
import { scrims } from '../../src/lib/server/db/schema.ts';
import { HTTP_IDS } from '../api/support/http.ts';
import { prepareHttpAuctionFixture } from '../api/support/http-auction-fixtures.ts';
import { assertNoOverflow, createBrowserFixture } from './support/browser.ts';

test('마우스에 따라 주변 빛과 패널 경계가 밝아져도 낙하는 멈추지 않는다', async (t) => {
    const { page, url, errors } = await createBrowserFixture(t, { width: 1440 });
    await page.goto(`${url}/g/${HTTP_IDS.guild}`, { waitUntil: 'networkidle' });
    const rain = page.locator('[data-rain]');
    const light = page.locator('.falling-light').first();
    assert.equal(await rain.locator('.shard:visible').count(), 4);
    const highlight = () =>
        rain.evaluate((element) => getComputedStyle(element).getPropertyValue('--rain-highlight'));
    assert.equal(await highlight(), '0');
    const started = await light.evaluate((element) => {
        const animation = element.getAnimations()[0];
        return animation?.playState === 'running' ? animation.startTime : null;
    });
    assert.equal(typeof started, 'number');

    const panels = page.locator('[aria-labelledby="next-scrim"], [aria-labelledby="achievements"]');
    const upper = await panels.first().boundingBox();
    const lower = await panels.last().boundingBox();
    assert.ok(upper && lower);
    await page.mouse.move(upper.x + upper.width / 2, (upper.y + upper.height + lower.y) / 2);
    await page.waitForFunction(() => {
        const panels = document.querySelectorAll(
            '[aria-labelledby="next-scrim"], [aria-labelledby="achievements"]'
        );
        return (
            panels.length === 2 &&
            [...panels].every((panel) => Number(getComputedStyle(panel, '::after').opacity) > 0)
        );
    });
    assert.deepEqual(
        await panels.evaluateAll((elements) =>
            elements.map((element) => getComputedStyle(element, '::after').pointerEvents)
        ),
        ['none', 'none']
    );
    assert.equal(await page.locator('[data-rail-collapsed][data-lit]').count(), 0);
    const mask = await rain.evaluate((element) => getComputedStyle(element).maskImage);
    assert.match(mask, /radial-gradient/);
    assert.equal(await highlight(), '1');
    await page.mouse.move(upper.x + 20, upper.y);
    await page.waitForFunction((previous) => {
        const background = document.querySelector('[data-rain][data-lit]');
        return background && getComputedStyle(background).maskImage !== previous;
    }, mask);

    await page.mouse.move(1450, 1100);
    await page.locator('[data-lit]').first().waitFor({ state: 'detached' });
    const duration = await rain.evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished));
        return getComputedStyle(element).transitionDuration;
    });
    assert.equal(duration, '0.18s');
    assert.equal(await highlight(), '0');
    const iteration = await light.evaluate(
        (element) => element.getAnimations()[0]?.effect?.getComputedTiming().currentIteration
    );
    assert.ok(iteration != null);
    await page.waitForFunction((previous) => {
        const light = document.querySelector('.falling-light');
        const timing = light?.getAnimations()[0]?.effect?.getComputedTiming();
        return (timing?.currentIteration ?? 0) > previous;
    }, iteration);
    assert.equal(await light.evaluate((element) => element.getAnimations()[0]?.startTime), started);

    // 실제 화면의 프레임 속도와 무관하게 낙하 중간에 멈추는 구간이 있는지 확인한다.
    const positions = await light.evaluate((element) => {
        const [animation] = element.getAnimations();
        const duration = Number(animation.effect?.getComputedTiming().duration);
        animation.pause();
        return Array.from({ length: 21 }, (_, i) => {
            animation.currentTime = (duration * i) / 40;
            return element.getBoundingClientRect().top;
        });
    });
    assert.ok(positions.every((y, i) => i === 0 || y > positions[i - 1]));

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.mouse.move(upper.x, upper.y + upper.height);
    assert.equal(await page.locator('[data-lit]').count(), 0);
    assert.equal(await light.evaluate((element) => element.getAnimations().length), 0);
    assert.equal(await rain.isVisible(), false);
    await assertNoOverflow(page, '서버 홈 반사광');
    assert.deepEqual(errors, []);
});

test('좁은 소개 화면의 수정은 마우스 없이 낙하하고 동작 줄이기를 따른다', async (t) => {
    const { page, url, errors } = await createBrowserFixture(t, { width: 390 });
    await page.goto(url, { waitUntil: 'networkidle' });
    const rain = page.locator('[data-rain]');
    assert.equal(await rain.locator('.falling-light:visible').count(), 10);
    const edges = await rain.locator('.falling-light:nth-child(-n + 6):visible').evaluateAll((lights) =>
        lights.map((light) => ({
            shard: light.classList.contains('shard'),
            intensity: Number(getComputedStyle(light).getPropertyValue('--intensity'))
        }))
    );
    assert.ok(edges.every(({ shard, intensity }) => intensity === (shard ? 1 : 0.8)));
    const states = await rain
        .locator('.shard:visible')
        .evaluateAll((shards) => shards.map((shard) => shard.getAnimations()[0]?.playState));
    assert.deepEqual(states, ['running', 'running']);
    await page.mouse.move(310, 154);
    await page.locator('[data-rain][data-lit]').waitFor();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await rain.waitFor({ state: 'hidden' });
    await assertNoOverflow(page, '소개 화면 배경');
    assert.deepEqual(errors, []);
});

for (const width of [1440, 390]) {
    test(
        `느린 단계 이동과 뒤로 가기에서 작업판·서버 메뉴를 조작할 수 있다: ${width}px`,
        { timeout: 30_000 },
        async (t) => {
            const { page, context, ...fixture } = await createBrowserFixture(t, {
                width,
                userId: HTTP_IDS.manager
            });
            const { path, scrim } = await prepareHttpAuctionFixture(fixture);
            const overview = path.slice(0, path.lastIndexOf('/'));
            const home = `/g/${HTTP_IDS.guild}`;
            await context.addInitScript(
                (mode) => localStorage.setItem('theme-mode', mode),
                width === 390 ? 'primary' : 'dark'
            );
            await page.addInitScript(() => {
                const animate = Element.prototype.animate;
                Element.prototype.animate = function (frames, options) {
                    if (this.matches('[data-scrim-board], .phase-line, .route-content'))
                        this.setAttribute('data-test-motion', JSON.stringify(frames));
                    return animate.call(this, frames, options);
                };
            });
            await page.goto(fixture.url + overview, { waitUntil: 'networkidle' });
            const phase = page.getByRole('navigation', { name: '내전 단계' });
            const heading = page.getByRole('heading', { name: scrim.title, exact: true });
            const before = await heading.boundingBox();
            const requested = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            await context.route(
                (url) => url.pathname === path + '/__data.json',
                async (route) => {
                    requested.resolve();
                    await release.promise;
                    await route.fallback();
                },
                { times: 1 }
            );
            const loading = phase.getByRole('link', { name: /팀 편성/ }).press('Enter');
            try {
                await requested.promise;
                assert.equal(await phase.locator('[aria-current="page"] strong').innerText(), '모집·참가자');
                assert.equal(
                    await page.getByRole('table', { name: '참가자', exact: true }).isVisible(),
                    true
                );
            } finally {
                release.resolve();
            }
            await loading;
            await page.waitForURL(fixture.url + path);
            await phase.locator('[aria-current="page"]').getByText('팀 편성', { exact: true }).waitFor();
            assert.equal(await phase.locator('[aria-current="page"] strong').innerText(), '팀 편성');
            assert.equal((await heading.boundingBox())?.y, before?.y);
            const board = page.locator('[data-scrim-board]');
            assert.match((await board.getAttribute('data-test-motion')) ?? '', /translateX\(12px\)/);
            assert.equal(await page.locator('.phase-line[data-test-motion]').count(), width === 390 ? 0 : 1);
            await page.goBack();
            await page.waitForURL(fixture.url + overview);
            await phase.locator('[aria-current="page"]').getByText('모집·참가자', { exact: true }).waitFor();
            await page.locator('[data-scrim-board][data-test-motion]').waitFor();
            assert.match((await board.getAttribute('data-test-motion')) ?? '', /translateX\(-12px\)/);
            await assertNoOverflow(page, '이전 단계');

            const navigate = async (label: string) => {
                if (width === 390)
                    await page.getByRole('button', { name: '메뉴', exact: true }).press('Enter');
                await page
                    .getByRole('navigation', { name: '서버 메뉴' })
                    .getByRole('link', { name: label, exact: true })
                    .press('Enter');
            };
            await navigate('서버 홈');
            await page.waitForURL(fixture.url + home);
            const content = page.locator('.route-content');
            await page.locator('.route-content[data-test-motion]').waitFor();
            await content.evaluate((el) => el.removeAttribute('data-test-motion'));
            await page.emulateMedia({ reducedMotion: 'reduce' });
            await navigate('내전');
            await page.waitForURL(fixture.url + home + '/scrims');
            assert.equal(await page.getByRole('dialog', { name: '메뉴' }).count(), 0);
            assert.equal(await content.getAttribute('data-test-motion'), null);
            await page.goBack();
            await page.waitForURL(fixture.url + home);
            await page.getByRole('heading', { level: 1, name: 'HTTP 검증 서버' }).waitFor();
            await page.waitForLoadState('networkidle');
            await assertNoOverflow(page, '서버 메뉴 뒤로 가기');
            assert.deepEqual(fixture.errors, []);
        }
    );
}

test('취소 포함을 조회 중에 해제하면 마지막 선택으로 첫 페이지를 연다', { timeout: 30_000 }, async (t) => {
    const { page, context, db, url, errors } = await createBrowserFixture(t, { width: 1440 });
    const list = `${url}/g/${HTTP_IDS.guild}/scrims`;
    await db.insert(scrims).values([
        { guildId: HTTP_IDS.guild, title: '모집 중인 내전', status: 'recruit' },
        { guildId: HTTP_IDS.guild, title: '취소한 내전', status: 'cancelled', cancelledFromStatus: 'recruit' }
    ]);
    await page.goto(`${list}?page=2`, { waitUntil: 'networkidle' });
    const checkbox = page.getByRole('checkbox', { name: '취소된 내전 포함', exact: true });
    const cancelled = page.getByRole('link', { name: /취소한 내전/ });
    const release = Promise.withResolvers<void>();
    const includesCancelled = (url: URL) =>
        url.pathname.endsWith('/scrims/__data.json') && url.searchParams.get('includeCancelled') === '1';
    await context.route(
        includesCancelled,
        async (route) => {
            await release.promise;
            await route.fallback();
        },
        { times: 1 }
    );
    const loading = page.waitForRequest((request) => includesCancelled(new URL(request.url())));
    await checkbox.press('Space');
    const stale = await loading;
    try {
        await checkbox.press('Space');
        await page.waitForURL(list);
    } finally {
        release.resolve();
    }
    await (await stale.response())?.finished();
    await page.getByRole('link', { name: /모집 중인 내전/ }).waitFor();
    assert.equal(page.url(), list);
    assert.equal(await checkbox.isChecked(), false);
    assert.equal(await cancelled.count(), 0);

    await checkbox.press('Space');
    await cancelled.waitFor();
    assert.equal(new URL(page.url()).searchParams.get('includeCancelled'), '1');
    assert.equal(await checkbox.isChecked(), true);
    assert.deepEqual(errors, []);
});
