<script lang="ts">
    import { onMount } from 'svelte';
    import PlayerFace from '#lib/components/common/PlayerFace.svelte';
    import PositionIcon from '#lib/components/common/PositionIcon.svelte';
    import { auctionPosition, formatMmr, type AuctionPlayer } from '#lib/features/scrims/formation.ts';
    import { hotSpring, BURST_MS } from '#lib/features/scrims/auction-spring.ts';
    import bath from '../../assets/auction/capybara/bath.webp';
    import bather from '../../assets/auction/capybara/bather.webp';
    import citrus from '../../assets/auction/capybara/citrus.webp';
    import spray from '../../assets/auction/capybara/spray.webp';
    import maple from '../../assets/auction/capybara/maple.webp';
    import lacquer from '../../assets/auction/capybara/card.webp';

    let { player, onfinish }: { player: AuctionPlayer; onfinish: () => void } = $props();
    const position = $derived(auctionPosition(player));
    let screen: HTMLDivElement;
    let water: HTMLCanvasElement;
    let drops: HTMLCanvasElement;
    let card: HTMLDivElement;
    let name: HTMLElement;
    let sheen: HTMLDivElement;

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
                const draw = hotSpring(water, drops, images);
                if (!draw) {
                    onfinish();
                    return;
                }
                const box = card.getBoundingClientRect();
                const x = target.left + target.width / 2 - box.left - box.width / 2;
                const y = target.top + target.height / 2 - box.top - box.height / 2;
                name.style.scale = String(Math.min(1, (box.width * 0.85) / name.offsetWidth));
                const clock = play(screen, [
                    { opacity: 0 },
                    { offset: 0.085, opacity: 1 },
                    { offset: land / duration, opacity: 1 },
                    { offset: 0.96, opacity: 0.95 },
                    { opacity: 0 }
                ]);
                play(face, [{ opacity: 0 }, { opacity: 1 }], 240, duration - 240);
                play(water, [{ opacity: 1 }, { opacity: 0 }], 510, land);
                // 물기둥 속에서 모서리가 먼저 나오고, 정면에서 선수 정보를 읽을 시간을 준 뒤 실제 초상에 착지한다.
                play(card, [
                    { offset: 0, opacity: 0 },
                    {
                        offset: BURST_MS / duration,
                        opacity: 0,
                        transform: 'translateY(55%) rotateY(-82deg) rotateX(24deg) scale(0.3)',
                        easing: 'ease-in'
                    },
                    {
                        offset: (BURST_MS + 160) / duration,
                        opacity: 1,
                        transform: 'translateY(12%) rotateY(-58deg) rotateX(9deg) scale(0.7)',
                        easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
                    },
                    {
                        offset: (BURST_MS + 560) / duration,
                        transform: 'translateY(-3%) rotateY(6deg) rotateX(-4deg) scale(1.035)',
                        easing: 'ease-out'
                    },
                    { offset: 0.72, transform: 'translateY(0) rotateY(-2deg)' },
                    {
                        offset: land / duration,
                        transform: 'translateY(-1%) rotateY(2deg)',
                        easing: 'cubic-bezier(0.54, 0, 0.16, 1)'
                    },
                    { opacity: 1, transform: `translate(${x}px, ${y}px) scale(${target.width / box.width})` }
                ]);
                play(
                    sheen,
                    [{ transform: 'translateX(-100%)' }, { transform: 'translateX(100%)' }],
                    810,
                    BURST_MS + 340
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
    {#each [bath, bather, citrus, spray, maple] as src (src)}
        <img {src} alt="" hidden data-art />
    {/each}
    <canvas bind:this={water}></canvas>
    <div class="lacquer" bind:this={card}>
        <img src={lacquer} alt="" class="frame" data-art />
        <div class="portrait">
            <PlayerFace name={player.displayName} imageUrl={player.iconUrl} size="lg" />
        </div>
        <strong bind:this={name}>{player.displayName}</strong>
        <div class="lane">
            {#if position.lane}<PositionIcon position={position.lane} size="sm" />{/if}
            {position.label}
            {#if position.mmr !== null}<span>{formatMmr(position.mmr)} MMR</span>{/if}
        </div>
        <div class="sheen" bind:this={sheen}></div>
    </div>
    <canvas bind:this={drops}></canvas>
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
    .lacquer {
        position: absolute;
        left: 50%;
        top: 49%;
        translate: -50% -50%;
        width: min(68vw, 44dvh, 24rem);
        aspect-ratio: 2 / 3;
        container-type: inline-size;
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
</style>
