<script lang="ts">
    import { onMount } from 'svelte';
    import PlayerFace from '#lib/components/common/PlayerFace.svelte';
    import PositionIcon from '#lib/components/common/PositionIcon.svelte';
    import { auctionPosition, formatMmr, type AuctionPlayer } from '#lib/features/scrims/formation.ts';
    import type { AuctionMotion } from '#lib/features/scrims/auction-motion-catalog.ts';
    import { hotSpring, BURST_MS } from '#lib/features/scrims/auction-spring.ts';
    import monkeyEntrance from '../../assets/auction/monkey-king/entrance.mp4';
    import circlet from '../../assets/auction/monkey-king/circlet.webp';
    import diamondEntrance from '../../assets/auction/diamond-king/entrance.mp4';
    import diamondWings from '../../assets/auction/diamond-king/diamond-wings.webp';
    import woodyEntrance from '../../assets/auction/woody/entrance.mp4';
    import sheriff from '../../assets/auction/woody/sheriff.webp';
    import mejendEntrance from '../../assets/auction/mejend/entrance.mp4';
    import meso from '../../assets/auction/mejend/meso.webp';
    import bath from '../../assets/auction/capybara/bath.webp';
    import bather from '../../assets/auction/capybara/bather.webp';
    import citrus from '../../assets/auction/capybara/citrus.webp';
    import spray from '../../assets/auction/capybara/spray.webp';
    import maple from '../../assets/auction/capybara/maple.webp';
    import lacquer from '../../assets/auction/capybara/card.webp';

    type Spotlight = Extract<AuctionMotion, { renderer: 'spotlight' }>;
    const scenes = {
        'monkey-king': {
            video: monkeyEntrance,
            startFocus: '50% 50%',
            endFocus: '12% 50%',
            settle: 3200,
            reveal: 3200,
            fade: 560,
            vow: '하늘도 나를 막을 수 없다.',
            frame: circlet
        },
        'diamond-king': {
            video: diamondEntrance,
            startFocus: '24% 50%',
            endFocus: '22% 50%',
            settle: 2400,
            reveal: 3200,
            fade: 285,
            vow: '추락이 아니다. 강림이다.',
            frame: diamondWings
        },
        woody: {
            video: woodyEntrance,
            startFocus: '58% 50%',
            endFocus: '14% 50%',
            settle: 2200,
            reveal: 3200,
            fade: 320,
            vow: '흔들릴 뿐, 물러서진 않는다.',
            frame: sheriff
        },
        mejend: {
            video: mejendEntrance,
            startFocus: '52% 50%',
            endFocus: '0% 50%',
            settle: 5550,
            reveal: 6420,
            fade: 290,
            vow: '메소로 주문좀 하겠습니다',
            frame: meso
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
    const film = $derived('video' in scene ? scene : null);
    const diamond = $derived(motion.id === 'diamond-king');
    const woody = $derived(motion.id === 'woody');
    const mejend = $derived(motion.id === 'mejend');
    const position = $derived(auctionPosition(player));
    let screen: HTMLDivElement;
    let backdrop = $state<HTMLCanvasElement>();
    let foreground = $state<HTMLCanvasElement>();
    let video = $state<HTMLVideoElement>();
    let shade = $state<HTMLDivElement>();
    let card: HTMLDivElement;
    let mark: HTMLDivElement;
    let avatar: HTMLDivElement;
    let caption: HTMLDivElement;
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
        const duration = motion.duration;
        const land = duration - 650;
        let frame: number;
        let closed = false;

        function play(node: Element, frames: Keyframe[], length: number = duration, delay = 0) {
            const animation = node.animate(frames, { duration: length, delay, fill: 'both' });
            animations.push(animation);
            return animation;
        }

        // 배경을 받는 동안 이름이 먼저 드러나지 않게 한다. 이미지 오류나 지연 시 일반 카드로 복귀한다.
        play(face, [{ opacity: 0 }, { opacity: 0 }], 1);
        let timeout = setTimeout(onfinish, 1500);
        const images = Array.from(screen.querySelectorAll<HTMLImageElement>('[data-art]'));
        const movie = video;
        Promise.all(images.map((image) => image.decode()))
            .then(async () => {
                if (closed) return;
                if (movie) {
                    // 영상이 실제로 시작된 뒤에만 카드 시계를 돌린다. 재생이 끊기면 입찰을 지연하지 않는다.
                    await movie.play();
                    if (closed) return;
                    movie.onerror = onfinish;
                    // 짧은 디코딩 대기에도 waiting이 발생하므로 재생이 멈춘 경우만 건너뛴다.
                    movie.onwaiting = () => {
                        timeout = setTimeout(onfinish, 250);
                    };
                    movie.onplaying = () => clearTimeout(timeout);
                }
                clearTimeout(timeout);
                screen.showPopover();
                const draw = 'draw' in scene ? scene.draw(backdrop!, foreground!, images) : null;
                if (!draw && !movie) {
                    onfinish();
                    return;
                }
                const box = card.getBoundingClientRect();
                const x = target.left + target.width / 2 - box.left - box.width / 2;
                const y = target.top + target.height / 2 - box.top - box.height / 2;
                const nameWidth = box.width * 0.85;
                // 긴 이름은 칭호 아래 두 줄로 나누고 한 글자 폭의 여유를 둔다.
                const naturalWidth = name.offsetWidth;
                if (film && naturalWidth > nameWidth * 2) {
                    name.style.width = `max(10em, ${naturalWidth / 2}px + 1em)`;
                }
                name.style.scale = String(Math.min(1, nameWidth / name.offsetWidth));
                const clock = play(screen, [
                    { opacity: 0 },
                    { offset: film ? 0.045 : 0.085, opacity: 1 },
                    { offset: land / duration, opacity: 1 },
                    { offset: 0.96, opacity: 0.95 },
                    { opacity: 0 }
                ]);
                play(face, [{ opacity: 0 }, { opacity: 1 }], 240, duration - 240);
                play(movie?.parentElement ?? backdrop!, [{ opacity: 1 }, { opacity: 0 }], 510, land);
                if (movie && film) {
                    // 장면마다 착지하거나 흔들목마가 드러날 때 세로 화면 아래에 카드 자리를 낸다.
                    const portrait = screen.clientWidth < screen.clientHeight;
                    // 공중전은 양쪽이 보이도록 확대하지 않고 착지할 때 위로 옮긴다.
                    const opening = mejend ? 'translateY(calc(50dvh - 50%))' : 'scale(1.8)';
                    play(
                        movie,
                        [
                            {
                                objectPosition: film.startFocus,
                                transform: portrait ? opening : 'none',
                                easing: 'ease-in-out'
                            },
                            { objectPosition: film.endFocus, transform: 'none' }
                        ],
                        1250,
                        film.settle - 1250
                    );
                    if (!portrait)
                        play(shade!, [{ opacity: 0 }, { opacity: 1 }], mejend ? 380 : 560, scene.reveal);
                    if (diamond) {
                        play(
                            mark,
                            [{ scale: 0.78, easing: 'ease-out' }, { scale: 1.05 }, { scale: 1 }],
                            490,
                            scene.reveal
                        );
                    } else if (mejend) {
                        play(
                            mark,
                            [
                                { scale: 0.52, easing: 'ease-out' },
                                { offset: 0.63, scale: 1.07 },
                                { scale: 1 }
                            ],
                            460,
                            scene.reveal
                        );
                    } else if (woody) {
                        // 배지가 정면을 향한 뒤 초상과 이름을 차례로 공개한다.
                        play(
                            mark,
                            [
                                { rotate: '-117deg', scale: 0.58, easing: 'ease-in-out' },
                                { offset: 0.65, rotate: '0deg', scale: 1.07 },
                                { rotate: '0deg', scale: 1 }
                            ],
                            490,
                            scene.reveal
                        );
                        play(avatar, [{ opacity: 0 }, { opacity: 1 }], 190, scene.reveal + 300);
                    }
                    if (woody || mejend) {
                        play(
                            caption,
                            [
                                { opacity: 0, transform: 'translateY(4%)' },
                                { opacity: 1, transform: 'none' }
                            ],
                            220,
                            scene.reveal + (mejend ? 200 : 500)
                        );
                    }
                }
                // 영상은 장면별 공개 시점에, 온천 카드는 물보라와 함께 등장한다.
                const entrance: Keyframe[] = film
                    ? [
                          {
                              offset: scene.reveal / duration,
                              opacity: 0,
                              transform: 'translateY(5%)',
                              easing: 'ease-out'
                          },
                          {
                              offset: (scene.reveal + film.fade) / duration,
                              opacity: 1,
                              transform: 'none'
                          }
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
                        transform: film ? 'none' : 'translateY(-1%) rotateY(2deg)',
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
                clock.onfinish = onfinish;
                if (draw) {
                    const render = () => {
                        draw(Number(clock.currentTime) / 1000);
                        frame = requestAnimationFrame(render);
                    };
                    render();
                }
            })
            .catch(() => {
                if (!closed) onfinish();
            });
        return () => {
            closed = true;
            clearTimeout(timeout);
            if (movie) {
                movie.onerror = movie.onwaiting = movie.onplaying = null;
                movie.pause();
            } else cancelAnimationFrame(frame);
            for (const animation of animations) animation.cancel();
        };
    });
</script>

<div popover="manual" class:diamond class:woody class:mejend bind:this={screen} aria-hidden="true">
    {#if 'video' in scene}
        <div class="film">
            <video bind:this={video} src={scene.video} muted playsinline preload="auto"></video>
            <div class="shade" bind:this={shade}></div>
        </div>
    {:else}
        {#each scene.art as src (src)}
            <img {src} alt="" hidden data-art />
        {/each}
        <canvas bind:this={backdrop}></canvas>
    {/if}
    <div
        class:featured={!!film}
        class:monkey={motion.id === 'monkey-king'}
        class:lacquer={!film}
        bind:this={card}
    >
        {#if !film}<img src={lacquer} alt="" class="frame" data-art />{/if}
        <div class="mark" bind:this={mark}>
            <div class="portrait" bind:this={avatar}>
                <PlayerFace name={player.displayName} imageUrl={player.iconUrl} size="lg" />
            </div>
            {#if film}<img src={film.frame} alt="" class="crest" data-art />{/if}
        </div>
        <div class="caption" bind:this={caption}>
            <strong bind:this={name}>{player.displayName}</strong>
            {#if film}
                <span class="title">{motion.label}</span>
                <span class="vow">{film.vow}</span>
            {/if}
        </div>
        {#if !film}
            <div class="lane">
                {#if position.lane}<PositionIcon position={position.lane} size="sm" />{/if}
                {position.label}
                {#if position.mmr !== null}<span>{formatMmr(position.mmr)} MMR</span>{/if}
            </div>
            <div class="sheen" bind:this={sheen}></div>
        {/if}
    </div>
    {#if 'draw' in scene}<canvas bind:this={foreground}></canvas>{/if}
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
    .film,
    video,
    .shade,
    .frame,
    .sheen {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
    }
    .film {
        background: #0c0806;
    }
    video {
        object-fit: cover;
        transform-origin: top center;
    }
    .shade {
        background: linear-gradient(to right, #10090700 37%, #170e09db 65.5%, #0c0806fa 83%);
    }
    .diamond .film {
        background: #060d18;
    }
    .diamond .shade {
        background: linear-gradient(to right, transparent 45%, #060d185c 72%);
    }
    .woody .film {
        background: #06152f;
    }
    .woody .shade {
        background: linear-gradient(to right, transparent 48%, #06152f84 76%);
    }
    .mejend .film {
        background: #1d123d;
    }
    .mejend .shade {
        background: linear-gradient(to right, transparent 53%, #1d123da0 73%);
    }
    @media (aspect-ratio > 16/9) {
        .diamond video,
        .woody video,
        .mejend video {
            width: 177.78dvh;
            mask-image: linear-gradient(to right, black 60%, transparent);
        }
    }
    .lacquer,
    .featured {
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
    .caption {
        position: absolute;
        inset: 0;
    }
    .featured {
        left: 75%;
        top: 55%;
        width: min(54dvh, 43vw);
        aspect-ratio: 1.1;
        text-align: center;
        color: #d3ecff;
        text-shadow: 0 2px 8px #030912;
    }
    /* 다이아 날개 중앙의 원형 투명 영역에 초상과 확대 중심을 맞춘다. */
    .diamond .mark {
        position: absolute;
        inset: 0;
        transform-origin: 50% 4cqw;
    }
    .crest {
        position: absolute;
        left: 2%;
        top: -71cqw;
        width: 96%;
    }
    .diamond .crest {
        filter: drop-shadow(0 0 4cqw #389fff59);
    }
    .diamond .portrait {
        left: 33%;
        top: -13cqw;
        width: 34%;
    }
    .featured .portrait > :global(:first-child) {
        font-size: 16cqw;
    }
    .featured strong {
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
        color: #dcecff;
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
    .woody .mark,
    .mejend .mark {
        position: absolute;
        top: -41.5cqw;
        left: 6%;
        width: 88%;
        aspect-ratio: 1;
        filter: drop-shadow(0 2cqw 2.5cqw #11132699);
    }
    .woody .crest,
    .mejend .crest {
        inset: 0;
        width: 100%;
    }
    .woody .portrait {
        left: 32%;
        top: 32%;
        width: 36%;
    }
    .woody .portrait > :global(span) {
        background: #123347;
        color: #fff3d6;
    }
    .woody .title {
        color: #ffdb87;
        font-size: 8cqw;
    }
    .woody strong {
        color: #fff8e8;
        font-size: 18cqw;
    }
    .woody .vow {
        color: #ffedcf;
        font-size: 5.9cqw;
        letter-spacing: normal;
    }
    .mejend .mark {
        top: -38cqw;
        left: 10%;
        width: 80%;
        filter: drop-shadow(0 1cqw #31162c);
    }
    .mejend .crest {
        image-rendering: pixelated;
    }
    /* 96칸 메소 도트의 구멍 중심은 (48, 46)이다. */
    .mejend .portrait {
        left: 23%;
        top: 21%;
        width: 55%;
    }
    .mejend .portrait > :global(span) {
        background: #30245c;
        color: #fff6dc;
    }
    .mejend .caption {
        text-shadow:
            0 0.7cqw #250d37,
            0 0 0.8cqw #231430;
    }
    .mejend .title {
        top: 47%;
        color: #ffdf70;
        font-size: 8.6cqw;
    }
    .mejend strong {
        top: 73%;
        color: #fffcf0;
        font-size: 19cqw;
    }
    .mejend .vow {
        top: 93%;
        font-size: 7cqw;
        font-weight: 700;
        color: #ffeece;
        letter-spacing: normal;
    }
    .monkey {
        top: 45%;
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
    /* 가로 폭이 좁아져도 흔들목마 받침과 선수 문구가 겹치지 않게 한다. */
    @media (1 <= aspect-ratio < 8/5) {
        .woody video {
            height: 62.5vw;
            margin-block: auto;
            mask-image: linear-gradient(transparent, black 6%, black 93%, transparent);
        }
        .woody .featured {
            left: 77%;
            width: 34vw;
        }
    }
    @media (1 <= aspect-ratio < 16/9) {
        .mejend video {
            height: 56.25vw;
            margin-block: auto;
            mask-image: linear-gradient(transparent, black 5%, black 95%, transparent);
        }
        .mejend .featured {
            width: min(54dvh, 32vw);
        }
    }
    @media (aspect-ratio < 1) {
        video {
            height: 56%;
            mask-image: linear-gradient(black 74%, transparent);
        }
        .shade {
            display: none;
        }
        .diamond video {
            height: 51%;
            mask-image: linear-gradient(black 88%, transparent);
        }
        .woody video {
            height: min(51dvh, 108vw);
            mask-image: linear-gradient(black 93%, transparent);
        }
        .woody .mark {
            top: -33cqw;
            left: 10%;
            width: 80%;
        }
        .mejend video {
            height: min(51dvh, 94vw);
            mask-image: linear-gradient(transparent, black 5%, black 95%, transparent);
        }
        .mejend .mark {
            top: -32cqw;
            left: 14%;
            width: 72%;
        }
        .featured {
            left: 50%;
            top: 76%;
            width: min(36dvh, 88vw);
        }
        .monkey {
            top: 72%;
            width: min(40dvh, 88vw);
        }
    }
</style>
