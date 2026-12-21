import type { AuctionCardMotion } from './auction-motion.ts';
import { stadiumLights } from './auction-effects.ts';
import { arenaEntrance } from './auction-arena.ts';
import { moonlitMirror } from './auction-mirror.ts';

// 무대 위 선수 사진과 이름은 매물 카드의 실제 요소다. 공개한 뒤 각각 원래 자리로 착지한다.
export function revealCandidate(stage: HTMLElement, tier: AuctionCardMotion, onfinish: () => void) {
    const mirror = tier.id === 's-class';
    const { duration, reveal } = mirror ? { duration: 4400, reveal: 1670 } : tier;
    const pace = mirror || tier.id === 'ultra' ? 1.6 : tier.id === 'legendary' ? 1.3 : 1;
    const gate = tier.id === 'legendary';
    const impact = tier.id === 'ultra';
    const show = gate ? reveal + 170 : reveal;
    const faceUp = show + (gate ? 420 : 190 * pace);
    const crest = (show + (gate ? 240 : 175)) / duration;
    const zoom = gate ? 1.14 : 1.09;
    const depart = duration - 390 * pace;
    const face = stage.parentElement!;
    const turn = stage.querySelector<HTMLElement>('.pass')!;
    const frame = turn.getBoundingClientRect();
    const portrait = face.querySelector<HTMLElement>('[data-token]')!;
    const name = face.querySelector<HTMLElement>('[data-player-name]')!;
    const windowBox = stage.querySelector('.window')!.getBoundingClientRect();
    const ribbon = stage.querySelector('.ribbon')!.getBoundingClientRect();
    const ease = 'cubic-bezier(0.16, 1, 0.3, 1)';
    const animations: Animation[] = [];
    function animate(node: Element, frames: Keyframe[], length: number = duration, delay = 0) {
        const animation = node.animate(frames, { duration: length, delay, fill: 'both' });
        animations.push(animation);
        return animation;
    }
    function present(node: HTMLElement, slot: DOMRect, isPortrait: boolean) {
        const box = node.getBoundingClientRect();
        const x = slot.left + slot.width / 2 - box.left - box.width / 2;
        const y = slot.top + slot.height / 2 - box.top - box.height / 2;
        const scale = isPortrait
            ? slot.width / box.width
            : Math.min(1.05, (slot.width - 12) / box.width, (slot.height - 4) / box.height);
        // 초상과 이름은 카드 중앙을 기준으로 테두리와 함께 확대한다.
        const fromCenter = gate || impact ? slot.top + slot.height / 2 - frame.top - frame.height / 2 : 0;
        const pose = (factor: number) =>
            `translate(${x}px,${y + fromCenter * (factor - 1)}px) scale(${scale * factor})`;
        const style = isPortrait ? { clipPath: 'circle(50%)' } : { color: 'white', textAlign: 'center' };
        animate(node, [
            { offset: 0, opacity: 0, transform: pose(gate ? 0.4 : 0.7), ...style },
            {
                offset: show / duration,
                opacity: 0,
                transform: pose(gate ? 0.4 : 0.7),
                ...style,
                easing: ease
            },
            ...(gate || impact
                ? [{ offset: crest, opacity: 1, transform: pose(zoom), ...style, easing: 'ease-out' }]
                : []),
            { offset: faceUp / duration, opacity: 1, transform: pose(1), ...style },
            {
                offset: depart / duration,
                opacity: 1,
                transform: pose(1),
                ...style,
                easing: isPortrait ? ease : 'cubic-bezier(0.28, 0.62, 0.2, 1)'
            },
            { offset: 1, opacity: 1, transform: 'none', ...(isPortrait ? { clipPath: 'circle(74%)' } : {}) }
        ]);
    }
    present(portrait, windowBox, true);
    present(name, ribbon, false);
    const clock = animate(stage, [
        { offset: 0, opacity: 1 },
        { offset: (depart + 120 * pace) / duration, opacity: 1 },
        { offset: (depart + 280 * pace) / duration, opacity: 0 },
        { offset: 1, opacity: 0 }
    ]);
    animate(stage.querySelector('.stand')!, [{ opacity: 1 }, { opacity: 0 }], 105 * pace, depart);
    // 문 너머에서 다가오는 카드와 수직으로 꽂히는 카드는 회전을 생략한다.
    function entrance(): Keyframe[] {
        if (gate)
            return [
                { offset: 0, opacity: 0, transform: 'scale(0.16)' },
                { offset: show / duration, opacity: 0, transform: 'scale(0.16)', easing: ease },
                { offset: crest, opacity: 1, transform: `scale(${zoom})`, easing: 'ease-out' },
                { offset: faceUp / duration, opacity: 1, transform: 'scale(1)' }
            ];
        if (impact)
            return [
                { offset: 0, opacity: 0, transform: 'translateY(-135%) scale(0.6)' },
                {
                    offset: (reveal - 140) / duration,
                    opacity: 0,
                    transform: 'translateY(-135%) scale(0.6)',
                    easing: 'ease-in'
                },
                {
                    offset: reveal / duration,
                    opacity: 0.7,
                    transform: 'translateY(5%) scaleY(0.94)',
                    easing: ease
                },
                { offset: crest, opacity: 1, transform: `scale(${zoom})`, easing: 'ease-out' },
                { offset: faceUp / duration, opacity: 1, transform: 'scale(1)' }
            ];
        return [
            { offset: 0, transform: 'translateZ(-560px) rotateY(-225deg)' },
            { offset: (reveal * 0.65) / duration, transform: 'translateZ(-42px) rotateY(-175deg)' },
            { offset: reveal / duration, transform: 'rotateY(-88deg)', easing: ease },
            { offset: faceUp / duration, transform: 'rotateY(0)' }
        ];
    }
    animate(turn, [
        ...entrance(),
        { offset: depart / duration, transform: 'rotateY(0)' },
        { offset: 1, transform: 'translateZ(-440px)' }
    ]);
    animate(
        stage.querySelector('.boards')!,
        [
            { opacity: 0, transform: 'scaleX(0.4)', easing: ease },
            { opacity: 1, transform: 'scaleX(1)' }
        ],
        gate || impact ? 310 : reveal * 0.7,
        gate || impact ? show : reveal * 0.2
    );
    animate(
        stage.querySelector('.glint')!,
        [{ transform: 'translateX(-100%)' }, { transform: 'translateX(100%)' }],
        470 * pace,
        show + 40 * pace
    );

    const canvas = stage.querySelector<HTMLCanvasElement>('.stand canvas')!;
    const screen = stage.querySelector<HTMLCanvasElement>('canvas[popover]');
    const board = stage.closest('.auction-live-grid');
    const color = getComputedStyle(stage).getPropertyValue('--accent').trim();
    const draw = mirror
        ? moonlitMirror(canvas, screen, board, reveal, duration)
        : gate || impact
          ? arenaEntrance(canvas, screen, board, tier)
          : stadiumLights(canvas, tier, color);
    // 거울에 금이 가기 전에 중앙으로 다가오고, 거울이 깨질 때 시야 밖으로 빠져나간다.
    const title = stage.querySelector<HTMLElement>('.mirror-title');
    if (title) {
        title.showPopover?.();
        const zoomIn = animate(
            title,
            [
                { offset: 0, opacity: 0, transform: 'scale(0.08)' },
                {
                    offset: 0.18,
                    opacity: 0,
                    transform: 'scale(0.08)',
                    easing: 'cubic-bezier(0.22, 0.78, 0.34, 1)'
                },
                { offset: 0.53, opacity: 1, transform: 'scale(0.94)' },
                { offset: 0.85, opacity: 1, transform: 'scale(1.06)', easing: 'ease-in' },
                { offset: 1, opacity: 0, transform: 'scale(2.4)' }
            ],
            reveal
        );
        zoomIn.onfinish = () => title.hidePopover?.();
    }
    let frameId: number;
    function render() {
        const time = Number(clock.currentTime);
        const elapsed = (time - reveal) / (1000 * pace);
        draw(time, elapsed);
        frameId = requestAnimationFrame(render);
    }
    clock.onfinish = onfinish;
    render();
    return () => {
        cancelAnimationFrame(frameId);
        for (const animation of animations) animation.cancel();
    };
}
