import { clamp } from './course.ts';

export type Projection = { x: number; y: number; radius: number; opacity?: number };
type Label = Projection & { id: number; left: number; top: number; width: number; name: string };
type Plate = Label & { alpha: number; active: boolean };
type Text = (id: number, available: number) => { name: string; width: number };

export function nameplates() {
    let last = new Map<number, Plate>();
    let previousTime = 0;
    return (
        visible: Map<number, Projection>,
        priority: number[],
        measure: Text,
        count: number,
        width: number,
        height: number,
        line: number,
        time: number,
        cut: boolean
    ) => {
        const dt = clamp(time - previousTime, 0, 0.1);
        previousTime = time;
        if (cut) last.clear();
        const small = width < 530;
        const goals = new Map<number, Label>();
        const balls = [...visible.values()];
        const margin = 4;
        const ready = time === 0;
        if (ready) {
            // 출발 대열은 앞줄과 뒷줄을 위아래로 펼쳐 전원 표시한다.
            const byRow = [...visible.entries()].sort((a, b) => a[1].y - b[1].y);
            const rowSize = count > 10 ? Math.ceil(count / 2) : count;
            for (const [row, entries] of [byRow.slice(0, rowSize), byRow.slice(rowSize)].entries()) {
                if (!entries.length) continue;
                entries.sort((a, b) => a[1].x - b[1].x);
                const columns = Math.max(1, Math.floor((width - 6) / (small ? 62 : 98)));
                const lines = Math.ceil(entries.length / columns);
                const span = Math.min(width - 4, Math.ceil(entries.length / lines) * 105);
                const step = span / Math.ceil(entries.length / lines);
                const edge =
                    row === 0
                        ? Math.min(...entries.map(([, p]) => p.y - p.radius)) - 7
                        : Math.max(...entries.map(([, p]) => p.y + p.radius)) + 7;
                for (const [i, [id, p]] of entries.entries()) {
                    const at = (width - span) / 2 + (Math.floor(i / lines) + 0.5) * step;
                    const top =
                        row === 0 ? edge - (i % lines) * (line + 3) - line : edge + (i % lines) * (line + 3);
                    const text = measure(id, step);
                    goals.set(id, { id, ...p, ...text, left: at - text.width / 2, top });
                }
            }
        } else {
            // 추적 대상과 선발권을 먼저 배정하되 순위 교환만으로 기존 이름표의 자리를 바꾸지 않는다.
            const staying = [...last.values()].filter((p) => p.active && visible.has(p.id)).map((p) => p.id);
            const pool = [...new Set([...priority, ...staying, ...visible.keys()])].filter((id) =>
                visible.has(id)
            );
            const chosen = pool.slice(0, small ? 5 : 9);
            const placed: Label[] = [];
            for (const id of new Set([...staying.filter((id) => chosen.includes(id)), ...chosen])) {
                const p = visible.get(id)!;
                const old = last.get(id);
                const text = measure(id, small ? 84 : 112);
                const w = text.width;
                const dx = old ? old.left + old.width / 2 - old.x : 0;
                const dy = old ? old.top + line / 2 - old.y : 0;
                let best: Label | undefined;
                let cost = Infinity;
                // 가까운 빈칸부터 찾고 반대편으로 넘어가는 배치에는 큰 이동 비용을 준다.
                for (let row = 0; row < height / line; row++) {
                    const gap = Math.max(7, p.radius) + 6 + row * (line + 3);
                    if (gap > cost) break;
                    for (const sign of [-1, 1]) {
                        const offset = sign * (gap + line / 2);
                        const top = p.y + offset - line / 2;
                        if (top < margin || top > height - line - margin) continue;
                        for (const shift of [0, -w * 0.55, w * 0.55]) {
                            const left = clamp(p.x - w / 2 + shift, margin, width - w - margin);
                            const x = left + w / 2 - p.x;
                            const score =
                                gap +
                                Math.abs(x) * 0.65 +
                                Math.abs(offset - dy) * 0.8 +
                                Math.abs(x - dx) * 0.55;
                            if (score >= cost) continue;
                            if (
                                placed.some(
                                    (a) =>
                                        Math.abs(a.top - top) < line + 2 &&
                                        left < a.left + a.width + 3 &&
                                        left + w + 3 > a.left
                                )
                            )
                                continue;
                            if (
                                balls.some(
                                    (a) =>
                                        a.x >= left - a.radius &&
                                        a.x <= left + w + a.radius &&
                                        a.y >= top - a.radius &&
                                        a.y <= top + line + a.radius
                                )
                            )
                                continue;
                            best = { id, ...p, ...text, left, top };
                            cost = score;
                        }
                    }
                }
                if (best) {
                    goals.set(id, best);
                    placed.push(best);
                }
            }
        }

        const current = new Map<number, Plate>();
        for (const [id, ball] of visible) {
            const old = last.get(id);
            const goal = goals.get(id);
            if (!old && !goal) continue;
            const plate = goal ?? old!;
            let alpha = old?.alpha ?? (ready ? 1 : 0);
            let left = plate.left,
                top = plate.top;
            let movingAcross = false;
            if (old && !ready) {
                // 구슬 이동은 그대로 따라가고, 구슬에 대한 이름표의 상대 위치만 부드럽게 보간한다.
                const x = ball.x + old.left - old.x + (old.width - plate.width) / 2;
                const y = ball.y + old.top - old.y;
                const distance = Math.hypot(left - x, top - y);
                movingAcross = !!goal && (top + line / 2 - ball.y) * (y + line / 2 - ball.y) < 0 && alpha > 0;
                const weight =
                    !goal || movingAcross
                        ? 0
                        : alpha === 0
                          ? 1
                          : Math.min(1 - Math.exp(-dt * 15), (dt * 280) / Math.max(1, distance));
                left = clamp(x + (left - x) * weight, margin, width - plate.width - margin);
                top = clamp(y + (top - y) * weight, margin, height - line - margin);
            }
            alpha = clamp(alpha + (goal && !movingAcross ? 1 : -1) * dt * 7);
            if (goal || alpha > 0) current.set(id, { ...plate, ...ball, left, top, alpha, active: !!goal });
        }
        last = current;
        return [...current.values()];
    };
}
