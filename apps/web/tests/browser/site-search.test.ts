import assert from 'node:assert/strict';
import test from 'node:test';
import { SERVICE_NAME, SERVICE_URL } from '../../src/lib/branding.ts';
import { createBrowserFixture } from './support/browser.ts';

test('공개 안내 세 페이지의 사이트맵과 첫 HTML의 대표 주소가 일치한다', async (t) => {
    const { page, url, request } = await createBrowserFixture(t, { width: 1280 });
    const paths = ['/', '/docs', '/discord'];
    const robots = await request('/robots.txt');
    assert.equal(robots.status, 200);
    assert.ok((await robots.text()).split('\n').includes('Sitemap: ' + SERVICE_URL + '/sitemap.xml'));
    const sitemap = await request('/sitemap.xml');
    assert.equal(sitemap.status, 200);
    assert.match(sitemap.headers.get('content-type') ?? '', /xml/);
    const locations = await page.evaluate(
        (source) => {
            const xml = new DOMParser().parseFromString(source, 'application/xml');
            return [...xml.querySelectorAll('urlset > url > loc')].map((loc) => loc.textContent);
        },
        await sitemap.text()
    );
    assert.deepEqual(
        locations,
        paths.map((path) => SERVICE_URL + path)
    );

    const titles = new Set<string>();
    const descriptions = new Set<string>();
    for (const path of paths) {
        const response = await request(path + '?utm_source=test');
        assert.equal(response.status, 200);
        const head = await page.evaluate(
            (source) => {
                const doc = new DOMParser().parseFromString(source, 'text/html');
                const intro = doc.querySelector('h1');
                return {
                    title: doc.title,
                    description: doc.querySelector<HTMLMetaElement>('meta[name="description"]')?.content,
                    canonical: [...doc.querySelectorAll('link[rel="canonical"]')].map((link) =>
                        link.getAttribute('href')
                    ),
                    shareUrl: doc.querySelector<HTMLMetaElement>('meta[property="og:url"]')?.content,
                    siteName: doc.querySelector<HTMLMetaElement>(
                        '[itemtype="https://schema.org/WebSite"] [itemprop="name"]'
                    )?.content,
                    intro: intro?.textContent.trim(),
                    demoOnly:
                        Boolean(doc.querySelector('#recruit-post')?.closest('[data-nosnippet]')) &&
                        !intro?.closest('[data-nosnippet]') &&
                        !doc.querySelector('#try-title')?.closest('[data-nosnippet]')
                };
            },
            await response.text()
        );
        assert.deepEqual(head.canonical, [SERVICE_URL + path]);
        assert.equal(head.shareUrl, SERVICE_URL + path);
        assert.ok(head.title.includes(SERVICE_NAME));
        assert.ok(head.description);
        assert.equal(head.siteName, path === '/' ? SERVICE_NAME : undefined);
        if (path === '/') {
            assert.equal(head.intro, '우리 디스코드 서버의 롤 내전 상황판');
            assert.ok(head.demoOnly);
        }
        titles.add(head.title);
        descriptions.add(head.description);
    }
    assert.equal(titles.size, paths.length);
    assert.equal(descriptions.size, paths.length);

    await page.goto(url + '/docs');
    await page.locator('a[href="/discord"]:visible').click();
    await page.waitForURL('**/discord');
    assert.equal(
        await page.locator('head link[rel="canonical"]').getAttribute('href'),
        SERVICE_URL + '/discord'
    );
});
