import assert from 'node:assert/strict';
import test from 'node:test';
import type { Locator } from 'playwright';
import { assertNoOverflow, createBrowserFixture } from './support/browser.ts';

async function center(figure: Locator) {
    await figure.evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
}

async function checkImage(image: Locator) {
    const size = await image.evaluate(async (img: HTMLImageElement) => {
        await img.decode();
        return {
            actual: [img.naturalWidth, img.naturalHeight],
            expected: [Number(img.getAttribute('width')), Number(img.getAttribute('height'))]
        };
    });
    assert.deepEqual(size.actual, size.expected);
}

test('이용 안내는 동작 줄이기와 키보드 재생·정지를 따르고 화면 안의 시연만 불러온다', async (t) => {
    const { page, url, errors } = await createBrowserFixture(t, { width: 390 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const requests: string[] = [];
    page.on('request', (request) => {
        if (new URL(request.url()).pathname.endsWith('.gif')) requests.push(request.url());
    });
    await page.goto(url + '/docs', { waitUntil: 'networkidle' });
    const figures = page.locator('article figure');
    assert.equal(await figures.count(), 6);
    const first = figures.first();
    const gif = 'img[src$=".gif"]';
    const still = 'img[src$=".png"]';
    await center(first);
    await checkImage(first.locator(still));
    assert.deepEqual(requests, []);
    await assertNoOverflow(page, '좁은 이용 안내');

    const play = first.getByRole('button', { name: /시연 재생/ });
    await play.press('Enter');
    await checkImage(first.locator(gif));
    assert.equal(requests.length, 1);
    assert.equal(
        await first.getByRole('link').getAttribute('href'),
        await first.locator(gif).getAttribute('src')
    );
    await page.emulateMedia({ media: 'print' });
    assert.ok(await first.locator(gif).isHidden());
    assert.ok(await first.locator(still).isVisible());
    await page.emulateMedia({ media: 'screen' });
    await first.getByRole('button', { name: /시연 정지/ }).press('Space');
    await first.locator(gif).waitFor({ state: 'detached' });
    assert.ok(await play.evaluate((node) => document.activeElement === node));
    assert.equal(
        await first.getByRole('link').getAttribute('href'),
        await first.locator(still).getAttribute('src')
    );
    const box = await first.locator(still).boundingBox();
    assert.ok(box);
    const popup = page.waitForEvent('popup');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const original = await popup;
    await original.waitForURL('**/*.png');
    await original.close();

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    for (let index = 1; index < 6; index++) {
        const figure = figures.nth(index);
        await center(figure);
        await checkImage(figure.locator(still));
        if (await figure.getByRole('button').count()) await checkImage(figure.locator(gif));
    }
    assert.equal(new Set(requests).size, 4);
    await center(first);
    await page.locator('article ' + gif).waitFor({ state: 'detached' });
    await play.waitFor();
    await assertNoOverflow(page, '넓은 이용 안내');
    assert.deepEqual(errors, []);
});

test('시연 파일을 불러올 수 없으면 정지 화면과 원본 링크가 남는다', async (t) => {
    const { page, url, errors } = await createBrowserFixture(t, { width: 1280 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/*.gif', (route) => route.abort());
    await page.goto(url + '/docs', { waitUntil: 'networkidle' });
    const first = page.locator('article figure').first();
    await first.getByRole('button', { name: /시연 재생/ }).click();
    await first.getByRole('button').waitFor({ state: 'detached' });
    await checkImage(first.locator('img'));
    assert.match((await first.getByRole('link').getAttribute('href'))!, /\.png$/);
    assert.deepEqual(errors, []);
});
