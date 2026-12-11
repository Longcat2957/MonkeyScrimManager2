import type { Attachment } from 'svelte/attachments';

/**
 * 직계 `.ambient-clip`의 시안광을 마우스에 반응시킨다.
 * 주 광원은 마우스 방향으로 넓게 옮겨 가며 길어지고 기울며, 보조 광원은 반대쪽으로 밀려나고, 작은 광원이 포인터를 따라간다.
 * 터치·펜 입력에는 반응하지 않으며, 동작 줄이기에서는 CSS가 변형과 포인터 광원을 적용하지 않는다.
 */
export const ambientGlow: Attachment<HTMLElement> = (node) => {
    const clip = node.querySelector<HTMLElement>(':scope > .ambient-clip');
    const glow = clip?.querySelector<HTMLElement>(':scope > .ambient-glow');
    const echo = clip?.querySelector<HTMLElement>(':scope > .ambient-echo');
    if (!clip || !glow) return;

    function move(event: PointerEvent) {
        if (event.pointerType !== 'mouse') return;
        const bounds = node.getBoundingClientRect();
        const left = 1 - (event.clientX - bounds.left) / bounds.width;
        const down = event.clientY / innerHeight;
        const sweep = `translate(${-60 * left}cqw, ${30 * down}svh)`;
        const beam = `rotate(${12 - down * 80}deg) scale(${1 + left}, ${1 - left * 0.35})`;
        glow!.style.setProperty('--glow-shape', `${sweep} ${beam}`);
        echo?.style.setProperty(
            '--echo-shape',
            `translate(${(1 - left) * 22}cqw, ${-18 * down}svh) scale(${1 + (1 - down) * 0.3})`
        );
        clip!.style.setProperty('--spot-x', `${event.clientX - bounds.left}px`);
        clip!.style.setProperty('--spot-y', `${event.clientY - bounds.top}px`);
        clip!.classList.add('pointing');
    }
    function leave() {
        glow!.style.removeProperty('--glow-shape');
        echo?.style.removeProperty('--echo-shape');
        clip!.classList.remove('pointing');
    }

    node.addEventListener('pointermove', move);
    node.addEventListener('pointerleave', leave);
    return () => {
        node.removeEventListener('pointermove', move);
        node.removeEventListener('pointerleave', leave);
    };
};
