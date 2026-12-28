<script lang="ts">
    import { onMount } from 'svelte';
    import PlayerFace from '#lib/components/common/PlayerFace.svelte';
    import PositionIcon from '#lib/components/common/PositionIcon.svelte';
    import { auctionPosition, formatMmr, type AuctionPlayer } from '#lib/features/scrims/formation.ts';
    import type { AuctionMotion } from '#lib/features/scrims/auction-motion-catalog.ts';
    import { hotSpring, BURST_MS } from '#lib/features/scrims/auction-spring.ts';
    import { gatekeeper, REVEAL_MS } from '#lib/features/scrims/auction-gatekeeper.ts';
    import { stoneMonkey, MONKEY_REVEAL_MS } from '#lib/features/scrims/auction-monkey.ts';
    import valley from '../../assets/auction/monkey-king/valley.webp';
    import monolith from '../../assets/auction/monkey-king/monolith.webp';
    import awakening from '../../assets/auction/monkey-king/awakening.webp';
    import vault from '../../assets/auction/monkey-king/vault.webp';
    import sage from '../../assets/auction/monkey-king/sage.webp';
    import circlet from '../../assets/auction/monkey-king/circlet.webp';
    import threshold from '../../assets/auction/diamond-king/threshold.webp';
    import portcullis from '../../assets/auction/diamond-king/portcullis.webp';
    import arsenal from '../../assets/auction/diamond-king/arsenal.webp';
    import diamond from '../../assets/auction/diamond-king/diamond.webp';
    import master from '../../assets/auction/diamond-king/master.webp';
    import diamondWings from '../../assets/auction/diamond-king/diamond-wings.webp';
    import bath from '../../assets/auction/capybara/bath.webp';
    import bather from '../../assets/auction/capybara/bather.webp';
    import citrus from '../../assets/auction/capybara/citrus.webp';
    import spray from '../../assets/auction/capybara/spray.webp';
    import maple from '../../assets/auction/capybara/maple.webp';
    import lacquer from '../../assets/auction/capybara/card.webp';

    type Spotlight = Extract<AuctionMotion, { renderer: 'spotlight' }>;
    const scenes = {
        'monkey-king': {
            art: [valley, monolith, vault, sage, awakening],
            draw: stoneMonkey,
            reveal: MONKEY_REVEAL_MS,
            vow: '하늘도 나를 막을 수 없다.',
            frame: circlet
        },
        'diamond-king': {
            art: [threshold, portcullis, arsenal, diamond, master],
            draw: gatekeeper,
            reveal: REVEAL_MS,
            vow: '이 위로는 갈 수 없다.',
            frame: diamondWings
        },
        capybara: { art: [bath, bather, citrus, spray, maple], draw: hotSpring, reveal: BURST_MS }
    };
    let {
        player,
        motion,
        onfinish
    }: {
        player: AuctionPlayer;
        motion: Spotlight;
        onfinish: () => void;
    } = $props();
    const scene = $derived(scenes[motion.id]);
    const king = $derived('vow' in scene ? scene : null);
    const position = $derived(auctionPosition(player));
    let screen: HTMLDivElement;
    let backdrop: HTMLCanvasElement;
    let foreground: HTMLCanvasElement;
    let card: HTMLDivElement;
    let name: HTMLElement;
    let sheen = $state<HTMLDivElement>();

    onMount(() => {
        if (!screen.showPopover) {
            onfinish();
            return;
        }
        const face = screen.parentElement!;
        const target = face.querySelector('[data-token]')!.getBoundingClientRect();
        const animations: Animation[] = [];
        const duration = 5000;
        const land = duration - 650;
        let frame: number;
        let closed = false;

        function play(node: Element, frames: Keyframe[], length = duration, delay = 0) {
            const animation = node.animate(frames, { duration: length, delay, fill: 'both' });
            animations.push(animation);
            return animation;
        }

        // 배경을 받는 동안 이름이 먼저 드러나지 않게 한다. 이미지 오류나 지연 시 일반 카드로 복귀한다.
        play(face, [{ opacity: 0 }, { opacity: 0 }], 1);
        const timeout = setTimeout(onfinish, 1500);
        const images = Array.from(screen.querySelectorAll<HTMLImageElement>('[data-art]'));
        Promise.all(images.map((image) => image.decode()))
            .then(() => {
                if (closed) return;
                clearTimeout(timeout);
                screen.showPopover();
                const draw = scene.draw(backdrop, foreground, images);
                if (!draw) {
                    onfinish();
                    return;
                }
                const box = card.getBoundingClientRect();
                const x = target.left + target.width / 2 - box.left - box.width / 2;
                const y = target.top + target.height / 2 - box.top - box.height / 2;
                const nameWidth = box.width * 0.85;
                // 긴 이름은 칭호 아래 두 줄로 나누고 한 글자 폭의 여유를 둔다.
                const naturalWidth = name.offsetWidth;
                if (king && naturalWidth > nameWidth * 2) {
                    name.style.width = `max(10em, ${naturalWidth / 2}px + 1em)`;
                }
                name.style.scale = String(Math.min(1, nameWidth / name.offsetWidth));
                const clock = play(screen, [
                    { opacity: 0 },
                    { offset: king ? 0.045 : 0.085, opacity: 1 },
                    { offset: land / duration, opacity: 1 },
                    { offset: 0.96, opacity: 0.95 },
                    { opacity: 0 }
                ]);
                play(face, [{ opacity: 0 }, { opacity: 1 }], 240, duration - 240);
                play(backdrop, [{ opacity: 1 }, { opacity: 0 }], 510, land);
                // 두 왕의 칭호는 각 장면의 충격이 가라앉을 때, 온천 카드는 물보라와 함께 등장한다.
                const entrance: Keyframe[] = king
                    ? [
                          {
                              offset: scene.reveal / duration,
                              opacity: 0,
                              transform: 'translateY(5%)',
                              easing: 'ease-out'
                          },
                          { offset: (scene.reveal + 560) / duration, opacity: 1, transform: 'none' }
                      ]
                    : [
                          {
                              offset: scene.reveal / duration,
                              opacity: 0,
                              transform: 'translateY(55%) rotateY(-82deg) rotateX(24deg) scale(0.3)',
                              easing: 'ease-in'
                          },
                          {
                              offset: (scene.reveal + 160) / duration,
                              opacity: 1,
                              transform: 'translateY(12%) rotateY(-58deg) rotateX(9deg) scale(0.7)',
                              easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
                          },
                          {
                              offset: (scene.reveal + 560) / duration,
                              transform: 'translateY(-3%) rotateY(6deg) rotateX(-4deg) scale(1.035)',
                              easing: 'ease-out'
                          },
                          { offset: 0.72, transform: 'translateY(0) rotateY(-2deg)' }
                      ];
                play(card, [
                    { offset: 0, opacity: 0 },
                    ...entrance,
                    {
                        offset: land / duration,
                        transform: king ? 'none' : 'translateY(-1%) rotateY(2deg)',
                        easing: 'cubic-bezier(0.54, 0, 0.16, 1)'
                    },
                    { opacity: 1, transform: `translate(${x}px, ${y}px) scale(${target.width / box.width})` }
                ]);
                if (sheen)
                    play(
                        sheen,
                        [{ transform: 'translateX(-100%)' }, { transform: 'translateX(100%)' }],
                        810,
                        scene.reveal + 340
                    );
                const render = () => {
                    draw(Number(clock.currentTime) / 1000);
                    frame = requestAnimationFrame(render);
                };
                clock.onfinish = onfinish;
                render();
            })
            .catch(() => {
                if (!closed) onfinish();
            });
        return () => {
            closed = true;
            clearTimeout(timeout);
            cancelAnimationFrame(frame);
            for (const animation of animations) animation.cancel();
        };
    });
</script>

<div popover="manual" bind:this={screen} aria-hidden="true">
    {#each scene.art as src (src)}
        <img {src} alt="" hidden data-art />
    {/each}
    <canvas bind:this={backdrop}></canvas>
    <div
        class:royal={!!king}
        class:sentry={motion.id === 'diamond-king'}
        class:monkey={motion.id === 'monkey-king'}
        class:lacquer={!king}
        bind:this={card}
    >
        {#if !king}<img src={lacquer} alt="" class="frame" data-art />{/if}
        <div class="portrait">
            <PlayerFace name={player.displayName} imageUrl={player.iconUrl} size="lg" />
        </div>
        <strong bind:this={name}>{player.displayName}</strong>
        {#if king}
            <img src={king.frame} alt="" class="crest" data-art />
            <span class="title">{motion.label}</span>
            <span class="vow">{king.vow}</span>
        {:else}
            <div class="lane">
                {#if position.lane}<PositionIcon position={position.lane} size="sm" />{/if}
                {position.label}
                {#if position.mmr !== null}<span>{formatMmr(position.mmr)} MMR</span>{/if}
            </div>
            <div class="sheen" bind:this={sheen}></div>
        {/if}
    </div>
    <canvas bind:this={foreground}></canvas>
</div>

<style>
    [popover] {
        position: fixed;
        inset: 0;
        width: 100%;
        height: 100%;
        margin: 0;
        padding: 0;
        border: 0;
        background: transparent;
        overflow: hidden;
        pointer-events: none;
        perspective: 90rem;
    }
    canvas,
    .frame,
    .sheen {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
    }
    .lacquer,
    .royal {
        position: absolute;
        left: 50%;
        translate: -50% -50%;
        container-type: inline-size;
    }
    .lacquer {
        top: 49%;
        width: min(68vw, 44dvh, 24rem);
        aspect-ratio: 2 / 3;
        color: #ffefbf;
        clip-path: polygon(4% 0, 96% 0, 100% 3%, 100% 97%, 96% 100%, 4% 100%, 0 97%, 0 3%);
    }
    .portrait {
        position: absolute;
        left: 13.35%;
        top: 10.2%;
        width: 71.4%;
        aspect-ratio: 1;
        border-radius: 50%;
        overflow: hidden;
    }
    .portrait > :global(:first-child) {
        width: 100%;
        height: 100%;
        border: 0;
        border-radius: 0;
        font-size: 28cqw;
    }
    strong,
    .lane {
        position: absolute;
        left: 50%;
        translate: -50% -50%;
        white-space: nowrap;
        line-height: 1.25;
    }
    strong {
        top: 67%;
        font-size: 12cqw;
        font-weight: 700;
        color: #fffaea;
    }
    .lane {
        top: 77%;
        display: flex;
        align-items: center;
        gap: 1.5cqw;
        font-size: 4.9cqw;
        font-weight: 600;
    }
    .lane :global([aria-hidden]) {
        width: 5cqw;
        height: 5cqw;
        background: currentColor;
    }
    .lane span {
        margin-left: 2cqw;
        border-left: 1px solid #ffefbf66;
        padding-left: 3.5cqw;
    }
    .sheen {
        background: linear-gradient(115deg, transparent 27%, #ffe0a729 44%, #fff7d975 49%, transparent 64%);
        mix-blend-mode: screen;
    }
    /* 대검 옆에 이름을 놓되 폭이 좁으면 검날 위에 겹쳐 놓는다. */
    .royal {
        left: calc(50% + min(15vw, 23dvh));
        top: 48%;
        width: min(50dvh, 85vw);
        aspect-ratio: 1.1;
        text-align: center;
        color: #c4d4e9;
        text-shadow: 0 2px 8px #030912;
    }
    .sentry::before {
        content: '';
        position: absolute;
        left: 0;
        top: -54cqw;
        width: 100%;
        aspect-ratio: 360 / 620;
        background: url('../../assets/auction/diamond-king/banner.svg') center / contain no-repeat;
    }
    /* 다이아 날개 중앙의 원형 투명 영역에 초상을 맞춘다. */
    .crest {
        position: absolute;
        left: 6%;
        top: -60cqw;
        width: 88%;
    }
    .sentry .portrait {
        left: 34.5%;
        top: -7.5cqw;
        width: 31%;
    }
    .royal .portrait > :global(:first-child) {
        font-size: 16cqw;
    }
    .royal strong {
        top: 79%;
        width: max-content;
        white-space: normal;
        word-break: break-all;
        text-wrap: balance;
        font-size: 15.5cqw;
        letter-spacing: -0.025em;
        color: #f2f7ff;
    }
    .title,
    .vow {
        position: absolute;
        width: 100%;
        left: 0;
        white-space: nowrap;
    }
    .title {
        top: 55%;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 3cqw;
        color: #e4c48b;
        font-size: 6.6cqw;
        font-weight: 600;
        letter-spacing: 0.15em;
    }
    .title::before,
    .title::after {
        content: '';
        height: 2cqw;
        width: 18%;
        background: linear-gradient(to right, transparent, currentColor);
        clip-path: polygon(0 50%, 88% 40%, 94% 0, 100% 50%, 94% 100%, 88% 60%);
    }
    .title::after {
        rotate: 180deg;
    }
    .vow {
        top: 97%;
        font-size: 5.2cqw;
        letter-spacing: 0.07em;
    }
    .monkey {
        left: 75%;
        top: 45%;
        width: min(54dvh, 43vw);
        color: #efdbbe;
        text-shadow: 0 2px 8px #130a05;
    }
    .monkey .crest {
        left: 20%;
        top: -12.5cqw;
        width: 60%;
    }
    .monkey .portrait {
        left: 27.5%;
        top: -5.5cqw;
        width: 44%;
    }
    .monkey strong {
        color: #fffaea;
    }
    .monkey .title {
        color: #ffca78;
    }
    @media (aspect-ratio < 1) {
        .royal {
            left: 50%;
            top: 58%;
        }
        .monkey {
            top: 72%;
            width: min(40dvh, 88vw);
        }
    }
</style>
