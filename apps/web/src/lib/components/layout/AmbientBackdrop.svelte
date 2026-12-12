<script lang="ts">
    let { landing = false }: { landing?: boolean } = $props();
    let visibilityState = $state<DocumentVisibilityState>();

    // 처음에는 서버와 브라우저가 같은 자리에 배치하고, 빛이 사라진 사이에 다음 위치를 뽑는다.
    function scatter(event: AnimationEvent & { currentTarget: HTMLElement }) {
        event.currentTarget.style.setProperty('--seed', String(Math.random()));
    }
</script>

<svelte:document bind:visibilityState />

<div class="ambient-clip" class:landing aria-hidden="true">
    <div class="sky" class:paused={visibilityState === 'hidden'}>
        <!-- 위치와 주기, 시작 시점을 서로 다르게 분산해 한 줄로 움직이지 않게 한다. -->
        {#each { length: 22 } as _, i (i)}
            {@const duration = 2400 + ((i * 587) % 1700)}
            {@const phase = ((i * 38) % 100) / 100}
            <span
                class="falling-light"
                style:--seed={((i * 23 + 13) % 100) / 100}
                style:animation-duration={`${duration}ms`}
                style:animation-delay={`${-duration * phase}ms`}
                onanimationiteration={scatter}
            ></span>
        {/each}
    </div>
</div>

<style>
    .ambient-clip {
        position: absolute;
        inset: 0;
        z-index: -1;
        overflow: clip;
        pointer-events: none;
    }

    .sky {
        position: sticky;
        top: 0;
        height: 100dvh;
        max-height: 100%;
        overflow: clip;
        background:
            radial-gradient(
                ellipse 56% 24rem at 78% 0%,
                color-mix(in srgb, var(--color-ambient) 16%, transparent),
                transparent
            ),
            radial-gradient(
                ellipse 40% 20rem at 8% 81%,
                color-mix(in srgb, var(--color-ambient) 8%, transparent),
                transparent
            );
    }

    .landing .sky {
        background: radial-gradient(
            ellipse 52% 34rem at 82% 8%,
            color-mix(in srgb, var(--color-nexus) 28%, transparent),
            transparent
        );
    }

    .falling-light {
        display: none;
    }

    @media (prefers-reduced-motion: no-preference) {
        .falling-light {
            --intensity: 0.4;
            position: absolute;
            display: block;
            top: -16px;
            left: calc(var(--seed) * 100%);
            width: 4px;
            height: 12px;
            background: var(--color-reflection);
            box-shadow:
                0 0 10px 2px var(--color-nexus),
                0 0 28px 6px var(--color-ambient);
            opacity: 0;
            animation: fall linear infinite;
        }

        .falling-light::before {
            content: '';
            position: absolute;
            inset: auto 0 18px;
            height: calc(104px + var(--seed) * 96px);
            background: linear-gradient(to top, var(--color-nexus), transparent);
            mask-image: repeating-linear-gradient(
                to top,
                black 0 10px,
                transparent 10px 16px,
                black 16px 20px,
                transparent 20px 32px
            );
        }

        .falling-light:nth-child(3n) {
            top: calc(var(--seed) * 70%);
            width: 2px;
        }

        /* 패널이 본문을 가득 채워도 좌우 여백에 몇 줄이 남는다. */
        .falling-light:nth-child(-n + 6) {
            --intensity: 0.72;
            top: calc(var(--seed) * 78%);
            left: calc(4px + var(--seed) * 7px);
        }

        .falling-light:nth-child(-n + 6):nth-child(even) {
            left: auto;
            right: calc(4px + var(--seed) * 7px);
        }

        .paused .falling-light {
            animation-play-state: paused;
        }

        @media (width < 48rem) {
            .falling-light:nth-child(n + 13),
            .falling-light:nth-child(5),
            .falling-light:nth-child(6) {
                display: none;
            }
        }
    }

    /* 낙하는 등속으로 유지하고 밝기만 중간에 바꾼다. */
    @keyframes fall {
        from {
            transform: translateY(0);
            opacity: 0;
        }
        8%,
        30% {
            opacity: var(--intensity);
        }
        60% {
            opacity: 0;
        }
        to {
            transform: translateY(720px);
            opacity: 0;
        }
    }
</style>
