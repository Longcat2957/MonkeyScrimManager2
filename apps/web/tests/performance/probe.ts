import type { Page } from 'playwright';
import type { Transfer } from './model.ts';

type Times = { start: number; visible: number; ready: number; settled: number; longTasks: number };
declare global {
    interface Window {
        perfTarget?: string;
        perfResult?: Times;
        startMeasurement: (target: string) => void;
    }
}

// 브라우저 안에서 입력 시각과 첫 표시 프레임을 측정한다. 서버 교체로 문서가 바뀌어도 같은 시계를 쓴다.
function installProbe() {
    const clock = () => performance.timeOrigin + performance.now();
    const tasks: PerformanceEntry[] = [];
    new PerformanceObserver((list) => tasks.push(...list.getEntries())).observe({ type: 'longtask' });
    function watch(path: string, start: number) {
        // history.go는 화면 교체보다 먼저 주소만 바뀔 수 있다.
        const previous = document.querySelector('main [data-scrim-board], main h1');
        let visible = 0,
            ready = 0;
        function frame() {
            const main = document.querySelector<HTMLElement>('main .route-content');
            const content = main?.querySelector<HTMLElement>('[data-scrim-board]') ?? main;
            const painted = (el: HTMLElement) => {
                const box = el.getBoundingClientRect();
                return (
                    box.bottom > 0 &&
                    box.top < innerHeight &&
                    box.right > 0 &&
                    box.left < innerWidth &&
                    el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
                );
            };
            if (
                !previous?.isConnected &&
                location.pathname === path &&
                main &&
                content &&
                content.textContent?.trim() &&
                painted(content) &&
                !document.querySelector('dialog[open]') &&
                document.readyState === 'complete'
            ) {
                const now = clock();
                if (!visible) visible = now;
                if (!ready) {
                    const action = Array.from(
                        main.querySelectorAll<HTMLElement>(
                            'a[href],button:enabled,select:enabled,input:enabled'
                        )
                    ).find((el) => {
                        if (!painted(el) || el.closest('[inert]')) return false;
                        const box = el.getBoundingClientRect();
                        return el.contains(
                            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
                        );
                    });
                    if (action) ready = now;
                }
                const moving = [main, content].some((el) =>
                    el
                        .getAnimations()
                        .some(
                            (a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity
                        )
                );
                // 한 프레임 뒤에도 조작 가능해야 하며 종료되지 않는 배경 효과는 제외한다.
                if (ready && now > ready && !moving) {
                    sessionStorage.removeItem('measurement');
                    window.perfResult = {
                        start,
                        visible: visible - start,
                        ready: ready - start,
                        settled: now - start,
                        longTasks: tasks.filter((e) => performance.timeOrigin + e.startTime >= start).length
                    };
                    return;
                }
            }
            requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
    }
    window.startMeasurement = (path) => {
        const start = clock();
        sessionStorage.setItem('measurement', JSON.stringify({ path, start }));
        watch(path, start);
    };
    document.addEventListener(
        'click',
        () => {
            if (window.perfTarget) {
                window.startMeasurement(window.perfTarget);
                delete window.perfTarget;
            }
        },
        true
    );
    if (location.protocol === 'http:') {
        const saved = sessionStorage.getItem('measurement');
        if (saved) {
            const { path, start } = JSON.parse(saved);
            if (path === location.pathname) watch(path, start);
        }
    }
}

export async function instrument(page: Page, slow: boolean) {
    await page.addInitScript(installProbe);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setBlockedURLs', { urls: ['https://*'] });
    await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: slow ? 140 : 35,
        downloadThroughput: slow ? 200_000 : 2_500_000,
        uploadThroughput: 500_000
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: slow ? 4 : 1 });
    const timeline: Transfer[] = [];
    const pending = new Map<string, { request: Transfer; at: number }>();
    cdp.on('Network.requestWillBeSent', (e) => {
        const url = new URL(e.request.url);
        if (url.hostname !== '127.0.0.1') return;
        const request = {
            name: url.pathname.replace(/[a-f0-9-]{16,}/g, ':id'),
            start: e.wallTime * 1000,
            ms: 0,
            bytes: 0,
            data: url.pathname.endsWith('/__data.json')
        };
        pending.set(e.requestId, { request, at: e.timestamp });
        timeline.push(request);
    });
    // SvelteKit은 첫 데이터 프레임으로 처리가 끝나면 나머지 스트림을 취소할 수 있다.
    // loadingFinished가 오지 않아도 이미 전송한 바이트와 마지막 응답 시각을 보존한다.
    cdp.on('Network.responseReceived', (e) => {
        const entry = pending.get(e.requestId);
        if (!entry) return;
        entry.request.bytes = Math.max(0, e.response.encodedDataLength);
        entry.request.ms = Math.round((e.timestamp - entry.at) * 1000);
    });
    cdp.on('Network.dataReceived', (e) => {
        const entry = pending.get(e.requestId);
        if (!entry) return;
        entry.request.bytes += e.encodedDataLength;
        entry.request.ms = Math.round((e.timestamp - entry.at) * 1000);
    });
    cdp.on('Network.loadingFinished', (e) => {
        const entry = pending.get(e.requestId);
        if (!entry) return;
        entry.request.ms = Math.round((e.timestamp - entry.at) * 1000);
        entry.request.bytes = e.encodedDataLength;
        pending.delete(e.requestId);
    });
    cdp.on('Network.loadingFailed', (e) => pending.delete(e.requestId));
    return {
        timeline,
        async memory() {
            const { usedSize } = await cdp.send('Runtime.getHeapUsage');
            const { nodes } = await cdp.send('Memory.getDOMCounters');
            return { heap: usedSize, nodes };
        }
    };
}
