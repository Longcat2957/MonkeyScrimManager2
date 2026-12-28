<script lang="ts">
    import { onMount } from 'svelte';
    import PositionIcon from '#lib/components/common/PositionIcon.svelte';
    import { formatMmr, type auctionPosition } from '#lib/features/scrims/formation.ts';
    import type { AuctionCardMotion } from '#lib/features/scrims/auction-motion.ts';
    import { revealCandidate } from '#lib/features/scrims/auction-reveal.ts';

    let {
        tier,
        position,
        onfinish
    }: {
        tier: AuctionCardMotion;
        position: ReturnType<typeof auctionPosition>;
        onfinish: () => void;
    } = $props();

    let stage: HTMLDivElement;
    onMount(() => revealCandidate(stage, tier, onfinish));
</script>

<!-- 매물 안의 무대와 화면 전체에 퍼지는 효과를 분리한다. -->
<div
    class="stage"
    class:mirror={tier.id === 's-class'}
    class:gate={tier.id === 'legendary'}
    class:impact={tier.id === 'ultra'}
    bind:this={stage}
    aria-hidden="true"
>
    {#if tier.id === 'legendary' || tier.id === 'ultra' || tier.id === 's-class'}
        <canvas popover="manual" aria-hidden="true"></canvas>
    {/if}
    {#if tier.id === 's-class'}
        <div popover="manual" class="mirror-title">{tier.label}</div>
    {/if}
    <div class="stand">
        <div class="boards">
            <div class="display left">
                {#if position.lane}<PositionIcon position={position.lane} size="lg" />{/if}
                <span>{position.label}</span>
            </div>
            <div class="display right">
                <strong>{formatMmr(position.mmr)}</strong>
                <span>MMR</span>
            </div>
        </div>
        <canvas></canvas>
        <div class="pass">
            <div class="back"><img src="/brand/favicon.png" alt="" /></div>
            <div class="front">
                <div class="stock">
                    <div class="window"></div>
                    <div class="ribbon"></div>
                    <div class="glint"></div>
                </div>
            </div>
        </div>
    </div>
</div>

<style>
    .stage {
        position: absolute;
        z-index: 1;
        inset: 0 -0.75rem -0.5rem;
        container-type: size;
        overflow: hidden;
        pointer-events: none;
        color: white;
        --bright: color-mix(in srgb, var(--accent) 54%, white);
        --deep: color-mix(in srgb, var(--accent) 32%, #040510);
        background:
            radial-gradient(ellipse at 50% 78%, var(--accent), transparent 60%),
            url('../../assets/auction/stadium.webp') center / 100% 100%,
            var(--deep);
        background-blend-mode: screen, luminosity;
    }
    @media (width >= 80rem) {
        .stage {
            inset: 0 -1rem -1rem;
        }
    }
    .stand {
        position: absolute;
        inset: 0;
        perspective: 640px;
        --height: min(76cqh, 64cqw);
        --width: calc(var(--height) * 0.75);
    }
    .boards {
        position: absolute;
        width: min(90%, 163cqh);
        height: 41%;
        top: 34%;
        left: 50%;
        translate: -50%;
        perspective: 440px;
        display: flex;
        justify-content: space-between;
    }
    .display {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 0.2em;
        width: calc((100% - var(--width)) / 2 + 8px);
        font-size: clamp(10px, 3.6cqw, 15px);
        font-weight: 700;
        background:
            radial-gradient(#0006 0.5px, transparent 1px) 0 0 / 3px 3px,
            linear-gradient(150deg, var(--accent), var(--deep) 50%, var(--deep) 80%, var(--accent));
        border-block: 2px solid var(--bright);
        box-shadow: 0 3px 8px #03020999;
        text-shadow: 0 1px 4px #000;
        text-align: center;
        word-break: keep-all;
        transform-origin: right;
        transform: rotateY(20deg);
    }
    .display :global([aria-hidden]) {
        background-color: white;
        width: min(9cqw, 15cqh);
        height: min(9cqw, 15cqh);
    }
    .display strong {
        font-size: 1.46em;
        letter-spacing: -0.04em;
        line-height: 1;
    }
    .right {
        transform-origin: left;
        transform: rotateY(-20deg);
    }
    /* 양쪽 어깨와 하단에 각각 두 번 꺾이는 금속 테두리를 두른다. */
    .pass {
        --cut: polygon(
            0 10%,
            8% 10%,
            13% 5%,
            50% 0,
            87% 5%,
            92% 10%,
            100% 10%,
            100% 83%,
            91% 90%,
            50% 100%,
            9% 90%,
            0 83%
        );
        position: absolute;
        left: calc((100% - var(--width)) / 2);
        top: calc(50% - var(--height) / 2);
        height: var(--height);
        width: var(--width);
        transform-style: preserve-3d;
    }
    .front,
    .back,
    .stock {
        position: absolute;
        inset: 0;
        clip-path: var(--cut);
    }
    .front,
    .back {
        backface-visibility: hidden;
        background: linear-gradient(
            135deg,
            #fff,
            var(--bright) 14%,
            #fff 24%,
            var(--accent) 45%,
            #fff 68%,
            var(--accent) 81%,
            white
        );
    }
    .back {
        display: grid;
        place-items: center;
        transform: rotateY(180deg);
    }
    .back::before,
    .stock {
        content: '';
        position: absolute;
        inset: 3px;
        clip-path: var(--cut);
        background:
            url('../../assets/auction/foil.webp') center/cover,
            var(--accent);
        background-blend-mode: luminosity;
    }
    .back img {
        position: relative;
        width: 48%;
        border-radius: 100%;
        box-shadow: 0 0 0 2px var(--bright);
    }
    .window {
        position: absolute;
        top: 12%;
        left: 12.5%;
        width: 75%;
        aspect-ratio: 1;
        border-radius: 50%;
        box-shadow:
            0 0 0 2px var(--bright),
            0 0 0 5px #07081088;
        background: #080d17;
    }
    .ribbon {
        position: absolute;
        top: 71%;
        width: 100%;
        height: 19%;
        background: linear-gradient(120deg, var(--deep), #090917 40%, var(--deep));
        border-block: 1px solid var(--bright);
    }
    .glint {
        position: absolute;
        inset: 0;
        background: linear-gradient(113deg, transparent 25%, #fff9 44%, #fffc 46%, transparent 52%);
    }
    /* 전체 화면과 카드가 한 장면을 공유하므로 전광판도 배경 위에 배치한다. */
    :is(.gate, .impact) {
        background: var(--deep);
    }
    :is(.gate, .impact) .stand canvas {
        z-index: -1;
    }
    .gate .stock {
        background:
            linear-gradient(120deg, #30110099, transparent 48%, #30110099),
            url('../../assets/auction/gates.webp') center / cover;
    }
    .gate .ribbon {
        background: linear-gradient(110deg, var(--deep), #170d04 50%, var(--deep));
    }
    .impact .stock {
        background: url('../../assets/auction/crater.webp') center bottom / auto 100%;
    }
    .impact .display,
    .impact .ribbon {
        background: linear-gradient(120deg, var(--deep), #140507 45%, #140507 70%, var(--deep));
    }
    .mirror {
        --deep: #080d25;
        --bright: #e5f8ff;
        background: var(--deep) url('../../assets/auction/moonlake.webp') center bottom / 100% 178%;
    }
    .mirror .display {
        background: linear-gradient(125deg, #131733cc, #090d25fa 55%, #524679bf);
        border-image: linear-gradient(90deg, transparent, var(--bright), #dab6f6) 1;
    }
    .mirror .right {
        border-image: linear-gradient(90deg, #dab6f6, var(--bright), transparent) 1;
    }
    .mirror .front,
    .mirror .back {
        background: linear-gradient(
            133deg,
            #e7ffff,
            #789cdd 22%,
            white 34%,
            #9ea7ea 55%,
            white 66%,
            #cda4e5 86%,
            white
        );
    }
    .mirror .stock {
        background:
            linear-gradient(145deg, #6674cf26, transparent 55%, #efc7ff36),
            url('../../assets/auction/moonlake.webp') left center / auto 100%;
    }
    .mirror .back::before {
        background:
            url('../../assets/auction/foil.webp') center / cover,
            #8b9cd5;
    }
    .mirror .ribbon {
        background: linear-gradient(110deg, #26395a, #080d25 40%, #13142f 65%, #614878);
    }
    canvas {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
    }
    [popover] {
        position: fixed;
        pointer-events: none;
        border: 0;
        padding: 0;
        background: transparent;
    }
    canvas[popover] {
        margin: 0;
    }
    .mirror-title {
        inset: 0;
        margin: auto;
        padding-bottom: 0.12em;
        overflow: visible;
        user-select: none;
        color: #f3fcff;
        font-size: clamp(4rem, 18vmin, 9rem);
        font-weight: 700;
        letter-spacing: -0.04em;
        line-height: 1;
        white-space: nowrap;
        text-shadow:
            0 0.025em 0 #94bced,
            0 0.05em 0 #534981,
            0 0.08em 0.14em #080d25,
            0 0.1em 0.55em #151434;
    }
    .mirror-title::first-letter {
        font-size: 1.18em;
    }
    .mirror-title::before {
        content: '';
        position: absolute;
        z-index: -1;
        inset: -0.65em -1em;
        background: radial-gradient(ellipse, #080d25ed 15%, #080d2599 42%, transparent 71%);
    }
</style>
