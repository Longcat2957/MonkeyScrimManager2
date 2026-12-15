<script lang="ts">
    import { asset } from '$app/paths';
    import { onDestroy } from 'svelte';
    import DrawControls from './DrawControls.svelte';
    import MetalDisc from './MetalDisc.svelte';
    import { animateDraw, drawIndex } from './spin.ts';

    let coin: HTMLDivElement;
    let motion = $state<Animation>();
    let result = $state<'앞면' | '뒷면' | null>(null);
    let count = $state(0);
    let angle = $state(0);
    const sides = ['앞면', '뒷면'] as const;
    const scores = $state([0, 0]);

    onDestroy(() => motion?.cancel());

    function toss() {
        if (motion) return;
        const index = drawIndex(2);
        const side = sides[index];
        const from = angle;
        angle = side === '앞면' ? 0 : 180;
        const travel = 1080 + ((angle - from + 360) % 360);
        count += 1;
        result = null;
        motion = animateDraw(
            coin,
            [
                { transform: `translateY(0) rotateX(${from}deg)`, easing: 'ease-out' },
                { offset: 0.42, transform: `translateY(-2.9rem) rotateX(${from + travel * 0.52}deg)` },
                {
                    offset: 0.65,
                    transform: `translateY(-2.2rem) rotateX(${from + travel * 0.77}deg)`,
                    easing: 'ease-in'
                },
                {
                    offset: 0.9,
                    transform: `translateY(0.15rem) rotateX(${from + travel - 12}deg)`,
                    easing: 'ease-out'
                },
                { transform: `translateY(0) rotateX(${from + travel}deg)` }
            ],
            920,
            () => {
                scores[index]++;
                result = side;
                motion = undefined;
            }
        );
    }
</script>

<div class="grid min-w-0 gap-4">
    <div class="coin-stage" class:flying={!!motion} class:reverse={angle === 180}>
        {#each sides as side, index (side)}
            <div class="score" class:landed={result === side}>
                <span class="text-ui font-semibold">{side}</span>
                <strong class="font-brand text-title tabular-nums"
                    >{scores[index]}<span class="sr-only">회</span></strong
                >
            </div>
        {/each}
        <div class="mint" class:settled={result !== null} aria-hidden="true">
            <div class="cast-shadow"></div>
            <div bind:this={coin} class="coin" style:transform={`rotateX(${angle}deg)`}>
                {#if motion}
                    {#each Array(24) as _, edge (edge)}
                        <span class="edge inverse-surface" style:--angle={`${edge * 15}deg`}></span>
                    {/each}
                {/if}
                {#each sides as side, i (side)}
                    <div class="face" class:tails={i === 1}>
                        <MetalDisc gold={i === 1}>
                            <div class="enamel">
                                {#if i === 0}
                                    <div
                                        class="stamp"
                                        style:--logo={`url("${asset('brand/logo.png')}")`}
                                    ></div>
                                {:else}
                                    <svg class="crest" viewBox="0 0 100 100">
                                        <path
                                            d="M50 6 77 42 50 94 23 42Z"
                                            fill="var(--shade)"
                                            stroke="var(--alloy)"
                                        />
                                        <path d="M50 13 71 42 50 86 29 42Z" fill="var(--light)" />
                                        <path
                                            d="M50 13 40 40 29 42Z M40 40 50 86 60 40Z"
                                            fill="var(--shine)"
                                        />
                                        <path
                                            d="M29 42 40 40 50 86Z M50 13 60 40 71 42Z"
                                            fill="var(--color-role-gold)"
                                        />
                                        <path d="M50 13 60 40 40 40Z" fill="white" />
                                        <path d="M71 42 60 40 50 86Z" fill="var(--shade)" opacity=".65" />
                                        {#each [1, -1] as scale (scale)}
                                            <path
                                                transform={`translate(50 0) scale(${scale} 1)`}
                                                d="M26 34 42 29 33 49 30 44 36 35 29 38Z M29 49 34 57 17 73Z"
                                                fill="var(--alloy)"
                                            />
                                        {/each}
                                    </svg>
                                {/if}
                                <span class="mark">{i === 0 ? 'H' : 'T'}</span>
                            </div>
                        </MetalDisc>
                    </div>
                {/each}
            </div>
        </div>
    </div>
    <DrawControls action="던지기" {count} {result} busy={!!motion} ondraw={toss} />
</div>

<style>
    .coin-stage {
        --metal: var(--color-nexus);
        isolation: isolate;
        container-type: inline-size;
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
        align-items: center;
        border-radius: var(--radius-form);
        background:
            radial-gradient(
                ellipse at 50% 68%,
                color-mix(in oklab, var(--metal) 12%, transparent),
                transparent 68%
            ),
            var(--color-surface-2);
    }
    .reverse:not(.flying) {
        --metal: var(--color-medal-gold);
    }
    .score {
        display: grid;
        gap: 0.25rem;
        text-align: center;
        color: var(--color-muted);
    }
    .score strong {
        color: var(--color-ink-2);
    }
    .landed,
    .landed strong {
        color: var(--metal);
    }
    .mint {
        position: relative;
        display: grid;
        grid-area: 1 / 2;
        place-items: center;
        width: clamp(8.25rem, 48cqi, 14rem);
        height: clamp(13rem, 33dvh, 17rem);
        padding-top: 1rem;
        perspective: 36rem;
    }
    .mint::before {
        content: '';
        position: absolute;
        bottom: 6%;
        width: 100%;
        height: 14%;
        border-radius: 50%;
        background:
            radial-gradient(
                ellipse closest-side,
                transparent 66%,
                var(--metal) 68%,
                transparent 71% 90%,
                var(--metal) 93%,
                transparent 96%
            ),
            conic-gradient(
                from 80deg,
                var(--metal),
                transparent 10% 40%,
                var(--metal) 50%,
                transparent 60% 90%,
                var(--metal)
            );
        mask-image: radial-gradient(ellipse closest-side, transparent 50%, black 85%);
        opacity: 0.48;
    }
    .cast-shadow {
        position: absolute;
        bottom: 10%;
        width: 63%;
        height: 6%;
        border-radius: 50%;
        background: var(--color-rail);
        box-shadow: 0 2px 9px var(--metal);
        filter: blur(4px);
    }
    .coin {
        --diameter: clamp(6.25rem, 38cqi, min(9.5rem, 20dvh));
        width: var(--diameter);
        aspect-ratio: 1;
        position: relative;
        transform-style: preserve-3d;
    }
    /* 회전할 때만 두 면 사이를 15도 간격으로 잇는다. 정면에서는 각인이 픽셀에 맞게 놓인다. */
    .flying .coin {
        --depth: calc(var(--diameter) * 0.025);
    }
    .edge {
        position: absolute;
        top: 47.5%;
        left: 43.4%;
        width: 13.2%;
        height: 5%;
        pointer-events: none;
        backface-visibility: hidden;
        transform: rotateZ(var(--angle)) translateY(-990%) rotateX(90deg);
        background:
            repeating-linear-gradient(
                90deg,
                transparent 0 13%,
                color-mix(in srgb, var(--color-rail) 45%, transparent) 13% 20%
            ),
            linear-gradient(var(--color-medal-gold), var(--color-line-strong) 48%, var(--color-medal-silver));
    }
    .face {
        position: absolute;
        inset: 0;
        backface-visibility: hidden;
        transform: translateZ(var(--depth, 0px));
    }
    .tails {
        transform: rotateX(180deg) translateZ(var(--depth, 0px));
    }
    .enamel {
        position: absolute;
        inset: 7%;
        overflow: hidden;
        border-radius: 50%;
        background: var(--polished);
    }
    .enamel::before {
        content: '';
        position: absolute;
        inset: 2.3%;
        border-radius: inherit;
        background:
            radial-gradient(
                circle closest-side,
                transparent 78%,
                var(--shade) 79%,
                transparent 80% 92%,
                var(--color-rail) 93%
            ),
            radial-gradient(
                ellipse at 50% 106%,
                color-mix(in srgb, var(--light) 45%, transparent),
                transparent 52%
            ),
            linear-gradient(145deg, var(--shade), var(--color-rail) 60%);
        box-shadow: inset 0 4px 8px var(--color-rail);
    }
    .stamp {
        position: absolute;
        inset: 10% 12% 14%;
        clip-path: circle(48%);
        background:
            linear-gradient(150deg, var(--alloy) 15%, white 47%, var(--color-muted) 63%, var(--shine) 82%),
            var(--logo) center / contain no-repeat;
        background-blend-mode: multiply;
        mix-blend-mode: lighten;
    }
    .crest {
        position: absolute;
        width: 74%;
        top: 9%;
        left: 13%;
        filter: drop-shadow(0 2px 2px var(--color-rail));
    }
    .mark {
        position: absolute;
        inset: auto 0 6%;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 5%;
        font: 700 clamp(0.5625rem, 3cqi, 0.75rem)/1 var(--font-brand);
        color: var(--shine);
    }
    .mark::before,
    .mark::after {
        content: '';
        width: 4%;
        aspect-ratio: 1;
        background: var(--light);
        transform: rotate(45deg);
    }
    .enamel::after {
        content: '';
        position: absolute;
        inset: 0;
        background: linear-gradient(115deg, transparent 35%, var(--shine), transparent 65%);
        opacity: 0;
    }
    @media (prefers-reduced-motion: no-preference) {
        .flying .cast-shadow {
            animation: shadow-flight 920ms ease-out;
        }
        .settled .enamel::after {
            animation: gleam var(--duration-enter) var(--ease-arrive);
        }
        @keyframes gleam {
            from {
                transform: translateX(-85%);
            }
            35% {
                opacity: 0.38;
            }
            to {
                transform: translateX(85%);
            }
        }
        .score,
        .score strong {
            transition: color var(--duration-state);
        }
        @keyframes shadow-flight {
            42%,
            65% {
                transform: scaleX(0.55);
                opacity: 0.08;
            }
            90% {
                transform: scaleX(1.08);
            }
        }
    }
</style>
