<script lang="ts">
    import { onMount } from 'svelte';
    import type { createPinballAudio } from '#lib/features/scrims/pinball3d/audio.ts';
    import type { Renderer } from '#lib/features/scrims/pinball3d/broadcast.ts';
    import type { Replay } from '#lib/features/scrims/pinball3d/replay.ts';

    let {
        names,
        slots,
        follow,
        fast,
        audio,
        onready,
        onrace,
        onerror
    }: {
        names: string[];
        slots: number;
        follow: number;
        fast: boolean;
        audio: ReturnType<typeof createPinballAudio>;
        onready: () => void;
        onrace: (order: number[], arrived: number, done: boolean) => void;
        onerror: () => void;
    } = $props();

    let stage: HTMLCanvasElement;
    let overlay: HTMLCanvasElement;
    let loading = $state(true);
    let flat = $state(false);

    onMount(() => {
        let closed = false;
        let frame = 0;
        let worker: Worker | undefined;
        let renderer: Renderer | undefined;
        // 워커가 물리를 계산하는 동안 중계 모듈을 준비한다.
        const graphics = fast ? null : import('#lib/features/scrims/pinball3d/renderer.ts').catch(() => null);
        const timeout = window.setTimeout(failed, 30000);
        function fallback() {
            if (closed) return;
            flat = true;
            const previous = renderer;
            renderer = undefined;
            previous?.dispose();
        }
        function failed() {
            if (!closed) onerror();
        }
        async function play(replay: Replay) {
            if (closed) return;
            worker?.terminate();
            worker = undefined;
            if (fast) return onrace(replay.order, names.length, true);
            const [{ broadcast }, { snapshot, playback }, gpu] = await Promise.all([
                import('#lib/features/scrims/pinball3d/broadcast.ts'),
                import('#lib/features/scrims/pinball3d/replay.ts'),
                graphics
            ]);
            if (closed) return;
            clearTimeout(timeout);
            if (fast) return onrace(replay.order, names.length, true);
            const paint = broadcast(overlay, replay, slots, names);
            const clock = playback(replay, slots);
            try {
                renderer = gpu?.createRenderer(stage, replay);
                if (!renderer) fallback();
            } catch {
                fallback();
            }
            function draw(time: number, slow: boolean) {
                const state = snapshot(replay, time);
                let screen;
                try {
                    screen = paint(state, follow, renderer, slow);
                } catch (error) {
                    if (!renderer) throw error;
                    fallback();
                    screen = paint(state, follow, undefined, slow);
                }
                return { state, screen };
            }
            draw(0, false);
            loading = false;
            onready();
            const start = performance.now() + 950;
            audio?.start(start);
            function animate(now: number) {
                if (closed) return;
                const elapsed = (now - start) / 1000;
                const { time, slow, done } = clock(Math.max(0, elapsed));
                if (fast || done) return onrace(replay.order, names.length, true);
                try {
                    if (elapsed >= 0) {
                        const { state, screen } = draw(time, slow);
                        audio?.advance(replay, elapsed, time, slow, screen);
                        onrace(state.order, names.length - state.active.length, false);
                    }
                    frame = requestAnimationFrame(animate);
                } catch {
                    failed();
                }
            }
            frame = requestAnimationFrame(animate);
        }
        stage.addEventListener('webglcontextlost', fallback);
        try {
            worker = new Worker(new URL('../../features/scrims/pinball3d/race.worker.ts', import.meta.url), {
                type: 'module'
            });
            worker.onerror = failed;
            worker.onmessageerror = failed;
            worker.onmessage = ({ data }: MessageEvent<Replay | null>) =>
                data ? void play(data).catch(failed) : failed();
            worker.postMessage({ count: names.length, seed: crypto.getRandomValues(new Uint32Array(1))[0] });
        } catch {
            failed();
        }
        return () => {
            closed = true;
            clearTimeout(timeout);
            cancelAnimationFrame(frame);
            worker?.terminate();
            stage.removeEventListener('webglcontextlost', fallback);
            renderer?.dispose();
        };
    });
</script>

<div class="stage" class:twoRows={slots > 2} aria-busy={loading}>
    <canvas bind:this={stage} class="scene" aria-hidden="true" hidden={flat}></canvas>
    <div
        class="contents"
        role="img"
        aria-label={flat ? '핀볼 평면 중계와 코스 미니맵' : '3D 핀볼 경기장과 코스 미니맵'}
    >
        <canvas bind:this={overlay}></canvas>
    </div>
    {#if loading}
        <p role="status" class="text-ui">
            {fast ? '도착 순서를 계산하고 있어요.' : '경기장을 준비하고 있어요.'}
        </p>
    {/if}
</div>

<style>
    .stage {
        position: relative;
        display: grid;
        place-items: center;
        height: clamp(16rem, calc(90dvh - 13.5rem), 49rem);
        background: #07101e;
        color: var(--color-white);
    }
    canvas {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
    }
    .scene {
        top: 34px;
        height: calc(100% - 34px);
    }
    @media (max-width: 48rem) {
        .stage {
            height: clamp(14rem, min(100dvh - 30rem, 90vw), 24rem);
        }
        .stage.twoRows {
            height: clamp(14rem, min(100dvh - 33rem, 90vw), 24rem);
        }
    }
</style>
