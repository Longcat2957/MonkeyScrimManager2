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
        <div class="rain" data-rain>
            <!-- 위치와 주기, 시작 시점을 서로 다르게 분산해 한 줄로 움직이지 않게 한다. -->
            {#each { length: 22 } as _, i (i)}
                {@const duration = 2400 + ((i * 587) % 1700)}
                {@const phase = ((i * 38) % 100) / 100}
                <span
                    class="falling-light"
                    class:shard={i === 1 || i === 4 || i === 7 || i === 16}
                    style:--seed={((i * 23 + 13) % 100) / 100}
                    style:animation-duration={`${duration}ms`}
                    style:animation-delay={`${-duration * phase}ms`}
                    onanimationiteration={scatter}
                ></span>
            {/each}
        </div>
    </div>
</div>

<style>
    @property --rain-highlight {
        syntax: '<number>';
        inherits: false;
        initial-value: 0;
    }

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

    .rain {
        display: none;
    }

    @media (prefers-reduced-motion: no-preference) {
        .rain {
            position: absolute;
            inset: 0;
            display: block;
            opacity: 0.68;
        }

        /* 마지막 포인터 위치에서 강조만 줄여 낙하 중인 빛의 기본 밝기를 유지한다. */
        @media (any-hover: hover) {
            .rain {
                opacity: 1;
                mask-image: radial-gradient(
                    circle var(--reflection, 1px at -1px -1px),
                    rgb(0 0 0 / calc(0.68 + 0.32 * var(--rain-highlight))) 10%,
                    rgb(0 0 0 / 68%)
                );
                background: radial-gradient(
                    circle var(--reflection),
                    color-mix(in srgb, var(--color-ambient) calc(9% * var(--rain-highlight)), transparent),
                    transparent
                );
                transition: --rain-highlight 180ms ease-out;
            }

            .rain:global([data-lit]) {
                --rain-highlight: 1;
                transition-duration: 0s;
            }
        }

        .falling-light {
            /* 제목이 시작되는 왼쪽에서 본문 뒤의 빛을 낮춘다. */
            --intensity: clamp(0.2, var(--seed), 0.6);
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

        /* 수정과 잔광은 한 덩어리로 내려가고, 지나간 자리에는 아무것도 남기지 않는다. */
        .shard {
            background: transparent;
        }

        .shard::after {
            content: '';
            position: absolute;
            inset: -2px;
            clip-path: polygon(50% 0, 100% 42%, 50% 100%, 0 42%);
            background: conic-gradient(
                from 0deg at 50% 42%,
                var(--color-nexus) 0 25%,
                var(--color-ambient) 25% 50%,
                color-mix(in srgb, var(--color-reflection) 60%, var(--color-nexus)) 50% 75%,
                var(--color-reflection) 75%
            );
        }

        .shard::before {
            inset-inline: -3px;
            background:
                linear-gradient(to top, var(--color-reflection), transparent) center bottom / 2px 90%,
                linear-gradient(to top, var(--color-nexus), transparent) left bottom 12px / 1px 40%,
                linear-gradient(to top, var(--color-nexus), transparent) right bottom 24px / 1px 53%;
            background-repeat: no-repeat;
        }

        .falling-light:nth-child(3n) {
            top: calc(var(--seed) * 70%);
            width: 2px;
        }

        /* 패널이 본문을 가득 채워도 좌우 여백에 몇 줄이 남는다. */
        .falling-light:nth-child(-n + 6) {
            --intensity: 1;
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
            .falling-light:nth-child(-n + 6):not(.shard) {
                --intensity: 0.8;
            }

            .falling-light:nth-child(n + 7) {
                --intensity: 0.26;
            }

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
