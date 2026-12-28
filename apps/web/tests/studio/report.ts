import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { scenes, type Options, type View } from './options.ts';
import { output } from './environment.ts';

type Evidence = { file: string; step: string; review: string[] };
export type Result = {
    revision: string;
    view: View;
    steps: string[];
    evidence: Evidence[];
    error?: string;
};

function escapeHtml(text: string) {
    return text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
}

// 실제 화면에서 의심 지점만 수집한다. 내부 스크롤이나 같은 이름을 가진 다른 대상까지 오류로 간주하지 않는다.
async function inspect(page: Page) {
    return page.evaluate(() => {
        const menu = [...document.querySelectorAll('[role=menu]')].find((el) => el.checkVisibility());
        const root =
            menu ??
            document.querySelector(':popover-open') ??
            document.querySelector('dialog[open]') ??
            document;
        const notes = new Set<string>();
        const links = new Map<string, string>();
        if (document.documentElement.scrollWidth > innerWidth) notes.add('문서 가로 넘침');
        for (const img of root.querySelectorAll('img')) {
            if (img.complete && !img.naturalWidth && img.getClientRects().length)
                notes.add('이미지 누락 · ' + (img.alt || '장식 이미지'));
        }
        for (const el of root.querySelectorAll<HTMLElement>(
            'button,a[href],input,textarea,select,[role=button],[role=menuitem]'
        )) {
            if (!el.checkVisibility() || el.closest('[hidden],[inert],[aria-hidden=true]')) continue;
            const box = el.getBoundingClientRect();
            const x = box.left + box.width / 2,
                y = box.top + box.height / 2;
            if (!box.width || !box.height || x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) continue;
            const name =
                el.getAttribute('aria-label') || el.innerText?.trim().replace(/\s+/g, ' ') || el.title;
            if (el instanceof HTMLAnchorElement && name && !el.hasAttribute('download')) {
                if (links.has(el.href)) notes.add('같은 목적지 확인 · ' + links.get(el.href) + ' / ' + name);
                else links.set(el.href, name);
            }
            if (
                el.matches('button,a,[role=menuitem]') &&
                el.scrollWidth > el.clientWidth + 1 &&
                getComputedStyle(el).overflowX === 'hidden'
            )
                notes.add('잘린 문구 확인 · ' + name.slice(0, 42));
            if (
                !name &&
                !el.hasAttribute('aria-labelledby') &&
                !el.querySelector('img[alt]') &&
                !(
                    (el instanceof HTMLInputElement ||
                        el instanceof HTMLTextAreaElement ||
                        el instanceof HTMLSelectElement) &&
                    el.labels?.length
                ) &&
                !el.closest('label')
            )
                notes.add('접근 가능한 이름 확인 · ' + el.tagName.toLowerCase());
            if (el.matches(':disabled,[aria-disabled=true]') || getComputedStyle(el).pointerEvents === 'none')
                continue;
            const top = document.elementFromPoint(x, y);
            if (top && !el.contains(top) && !top.contains(el) && !el.closest('label')?.contains(top))
                notes.add('중앙을 가리는 요소 확인 · ' + (name || el.tagName).slice(0, 42));
        }
        return [...notes];
    });
}

export function report(options: Options, version: string) {
    mkdirSync(output, { recursive: true });
    const directory = mkdtempSync(join(output, options.scene + '-'));
    const results: Result[] = [];
    const reviewPrompt =
        options.command !== 'check'
            ? undefined
            : options.pinball
              ? '추첨 중 카메라를 바꾸거나 건너뛸 때 순위와 조작 버튼을 계속 확인할 수 있는가?'
              : options.scene.startsWith('admin-motion')
                ? '선택한 연출의 대상과 저장 여부를 확인할 수 있는가?'
                : '첫 화면에서 다음 행동을 찾을 수 있고 조작 결과가 분명한가?';
    const command = ['./scripts/studio', ...process.argv.slice(2)]
        .map((x) => (/^[a-z0-9_.,/\-]+$/i.test(x) ? x : "'" + x.replaceAll("'", "'\\''") + "'"))
        .join(' ');
    console.log(directory);
    function save() {
        const title = scenes[options.scene];
        const files = results
            .map((r, i) => {
                const source =
                    options.command === 'compare'
                        ? results[i - 1]?.view === r.view
                            ? '후보 · '
                            : '기준 · '
                        : '';
                const state = r.error
                    ? '실패'
                    : r.evidence.some((e) => e.review.length)
                      ? '검토 필요'
                      : '완료';
                const revision =
                    r.revision === 'reused-build'
                        ? '기존 빌드'
                        : r.revision.replace(/^([a-f0-9]{10})[a-f0-9]{30}/, '$1');
                const body = r.evidence
                    .map(({ file, step, review }) => {
                        const media = file.endsWith('.webm')
                            ? `<video controls preload="metadata" src="${file}"></video>`
                            : `<a href="${file}"><img loading="lazy" src="${file}" alt="${escapeHtml(step)}"></a>`;
                        const notes = review.map((item) => `<li>${escapeHtml(item)}</li>`).join('');
                        return `<figure>${media}<figcaption>${escapeHtml(step)}</figcaption>${notes ? `<ul>${notes}</ul>` : ''}</figure>`;
                    })
                    .join('');
                return `<section>
                <h2>${source}${r.view.width}×${r.view.height} · ${r.view.theme} · ${revision} · ${state}</h2>
                <p>${escapeHtml(r.steps.join(' → '))}</p>
                ${r.error ? `<pre>${escapeHtml(r.error)}</pre>` : ''}
                <div class="${r.view.width <= 480 ? 'mobile' : 'wide'}">${body}</div>
            </section>`;
            })
            .join('');
        writeFileSync(
            join(directory, 'index.html'),
            `<!doctype html>
<html lang="ko">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
    body { font: 16px/1.55 system-ui; background: #101923; color: #eef6ff; max-width: 96rem; margin: auto; padding: 1rem; overflow-wrap: anywhere }
    main { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,32rem),1fr)); gap: 1.25rem; margin-top: 2rem }
    h1 { margin: 0 0 .5rem; font-size: clamp(1.6rem,4vw,2.25rem) }
    h2 { font-size: 1.1rem }
    section { min-width: 0; border-top: 1px solid #49637c }
    code { color: #c1d1e2 }
    section:only-child > div { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,32rem),1fr)); gap: 1.25rem }
    section:only-child > .mobile { grid-template-columns: repeat(auto-fit,minmax(min(100%,19rem),1fr)) }
    figure { min-width: 0; margin: 1rem 0 2rem }
    img, video { display: block; max-width: 100%; max-height: 85vh }
    figcaption { margin-top: .5rem; color: #a1ddff }
    pre { white-space: pre-wrap; color: #ffb4b4 }
    ul { color: #ffda99; margin: .25rem 0; padding-left: 1.5rem }
</style>
<h1>${title}</h1>
<code>${escapeHtml(command)}</code>
${reviewPrompt ? `<p>${reviewPrompt}</p>` : ''}
<main>${files}</main>
</html>`
        );
        writeFileSync(
            join(directory, 'manifest.json'),
            JSON.stringify({ command, options, chromium: version, reviewPrompt, results }, null, 4) + '\n'
        );
    }
    function start(view: View, revision: string) {
        const result: Result = { view, revision, steps: [], evidence: [] };
        const prefix = String(results.push(result)).padStart(2, '0') + '-' + view.device + '-' + view.theme;
        async function shot(page: Page, step: string) {
            const file = prefix + '-' + (result.evidence.length + 1) + '.png';
            // 전체 문서를 찍을 때는 화면 밖의 지연 로딩 이미지도 먼저 불러온다.
            if (options.fullPage && step !== '실패 시점') {
                await page.evaluate(async () => {
                    await Promise.all(
                        [...document.images]
                            .filter((img) => img.loading === 'lazy')
                            .map((img) => {
                                img.loading = 'eager';
                                return img.decode().catch(() => {});
                            })
                    );
                });
            }
            // 무작위로 재배치되는 장식용 빗줄기만 비교 대상에서 제외한다.
            const capture = {
                path: join(directory, file),
                timeout: 10000,
                style:
                    options.command === 'compare'
                        ? '[data-rain] { visibility: hidden !important }'
                        : undefined
            };
            if (options.region && step !== '실패 시점')
                await page.getByRole(options.region).screenshot(capture);
            else await page.screenshot({ ...capture, fullPage: options.fullPage });
            const review = await inspect(page);
            result.evidence.push({ file, step, review });
            save();
            console.log(step, file);
            return file;
        }
        return { result, shot, directory, prefix, save };
    }
    return { start, save };
}
export type Report = ReturnType<ReturnType<typeof report>['start']>;

export async function compare(page: Page, run: Report, before: string, after: string) {
    const bytes = (file: string) => readFileSync(join(run.directory, file)).toString('base64');
    const diff = await page.evaluate(
        async ([a, b]) => {
            async function bitmap(data: string) {
                return createImageBitmap(
                    new Blob([Uint8Array.from(atob(data), (x) => x.charCodeAt(0))], { type: 'image/png' })
                );
            }
            const first = await bitmap(a!),
                second = await bitmap(b!);
            const { width, height } = first;
            if (width !== second.width || height !== second.height) return null;
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
            ctx.drawImage(first, 0, 0);
            const prev = ctx.getImageData(0, 0, width, height).data;
            ctx.drawImage(second, 0, 0);
            const pixels = ctx.getImageData(0, 0, width, height);
            const data = pixels.data;
            let changed = 0;
            for (let i = 0; i < data.length; i += 4) {
                if (
                    Math.max(
                        Math.abs(data[i]! - prev[i]!),
                        Math.abs(data[i + 1]! - prev[i + 1]!),
                        Math.abs(data[i + 2]! - prev[i + 2]!)
                    ) > 16
                ) {
                    changed++;
                    data[i] = 255;
                    data[i + 1] = 79;
                    data[i + 2] = 104;
                } else data[i + 3] = 80;
            }
            ctx.putImageData(pixels, 0, 0);
            return { changed, total: width * height, png: canvas.toDataURL().split(',')[1]! };
        },
        [bytes(before), bytes(after)]
    );
    const latest = run.result.evidence.at(-1)!;
    if (!diff) {
        latest.review.push('이미지 크기가 달라 비교를 생략했습니다.');
        return;
    }
    const file = run.prefix + '-diff.png';
    writeFileSync(join(run.directory, file), Buffer.from(diff.png, 'base64'));
    const step = '변경된 픽셀 ' + ((100 * diff.changed) / diff.total).toFixed(2) + '%';
    run.result.evidence.push({ file, step, review: diff.changed ? ['강조 영역 검토'] : [] });
}
