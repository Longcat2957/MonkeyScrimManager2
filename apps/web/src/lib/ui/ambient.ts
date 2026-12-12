import type { Attachment } from 'svelte/attachments';

type Point = { x: number; y: number };

// 패널 사이에서도 양쪽 모서리에 같은 광원이 비친다. 레일은 오른쪽 경계만 사용한다.
const radius = 136;

function nearbyEdges(node: HTMLElement, point: Point) {
    const nearby = new Map<HTMLElement, string>();
    for (const panel of node.querySelectorAll<HTMLElement>('.panel, .metal-edge, [data-rail-collapsed]')) {
        const { left, top, width, height } = panel.getBoundingClientRect();
        const x = point.x - left;
        const y = point.y - top;
        const distance = panel.hasAttribute('data-rail-collapsed')
            ? width - x
            : Math.min(x, width - x, y, height - y);
        if (width && height && Math.abs(distance) < radius) {
            nearby.set(panel, `${radius}px at ${x}px ${y}px`);
        }
    }
    return nearby;
}

export const reflectEdges: Attachment<HTMLElement> = (node) => {
    const motion = matchMedia('(prefers-reduced-motion: no-preference) and (any-hover: hover)');
    let target: Point | undefined;
    let current: Point | undefined;
    let frame = 0;
    let lastTime = 0;
    let lit = new Map<HTMLElement, string>();

    const render = (time: number) => {
        frame = 0;
        if (!target) return;
        // 화면 주사율에 관계없이 약 100ms 안에 포인터를 따라잡고 멈춘다.
        const follow = 1 - Math.exp(-Math.min(time - lastTime, 50) / 30);
        lastTime = time;
        const dx = target.x - (current?.x ?? target.x);
        const dy = target.y - (current?.y ?? target.y);
        const distance = Math.hypot(dx, dy);
        current =
            distance < 0.5 ? target : { x: target.x - dx * (1 - follow), y: target.y - dy * (1 - follow) };

        // 레일 접기와 경매판 내부 스크롤에도 맞도록 모든 위치를 쓰기 전에 읽는다.
        const next = nearbyEdges(node, current);
        for (const panel of lit.keys()) {
            if (!next.has(panel)) panel.removeAttribute('data-lit');
        }
        for (const [panel, center] of next) {
            if (lit.get(panel) !== center) panel.style.setProperty('--reflection', center);
            if (!lit.has(panel)) panel.toggleAttribute('data-lit', true);
        }
        lit = next;
        if (current !== target) schedule();
    };

    function schedule() {
        if (target && !frame) frame = requestAnimationFrame(render);
    }

    function move(event: PointerEvent) {
        if (!motion.matches) return;
        if (
            event.pointerType !== 'mouse' ||
            (event.target instanceof Element && event.target.closest('dialog, [popover]'))
        ) {
            if (target) leave();
            return;
        }
        target = { x: event.clientX, y: event.clientY };
        schedule();
    }

    const leave = () => {
        cancelAnimationFrame(frame);
        frame = 0;
        target = current = undefined;
        for (const panel of lit.keys()) panel.removeAttribute('data-lit');
        lit.clear();
    };

    const resize = new ResizeObserver(schedule);
    resize.observe(node.querySelector('.app-main') ?? node);
    const events = new AbortController();
    const { signal } = events;
    node.addEventListener('pointermove', move, { signal });
    node.addEventListener('pointerleave', leave, { signal });
    window.addEventListener('scroll', schedule, { capture: true, signal });
    window.addEventListener('blur', leave, { signal });
    motion.addEventListener('change', leave, { signal });
    return () => {
        leave();
        resize.disconnect();
        events.abort();
    };
};
