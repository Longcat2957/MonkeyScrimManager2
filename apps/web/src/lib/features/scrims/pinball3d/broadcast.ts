import {
    BALL,
    BOWL,
    DRAIN,
    RIM,
    FINISH,
    RELEASE,
    TRAP_RADIUS,
    SPRINT_END,
    UPPER_RELEASE,
    WIDTH,
    bank,
    clamp,
    hub,
    point,
    createCourse,
    rotorAngle,
    gateHeight,
    type Course
} from './course.ts';
import { contenders, director, type View } from './director.ts';
import { nameplates, type Projection } from './labels.ts';
import { marbleColor } from './palette.ts';
import { skillCutIn, skillStyles } from './skill.ts';
import { RESPAWN, SKILL_DURATION, SKILL_LEAD, type Marble, type Snapshot, type Replay } from './replay.ts';
import type { createRenderer } from './renderer.ts';

export type Renderer = ReturnType<typeof createRenderer>;

const mapHeight = 34;
const background = '#07101e';
const font = '"Noto Sans KR", sans-serif';
const trapColor = { sinkhole: '#d478ff', brake: '#6cbaff', blast: '#ff654a' };

function minimap(
    ctx: CanvasRenderingContext2D,
    frame: Snapshot,
    traps: Replay['traps'],
    from: number,
    to: number,
    focus: Marble,
    width: number
) {
    const at = (s: number) => 16 + clamp(s / FINISH) * (width - 32);
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, mapHeight);
    ctx.fillStyle = '#192d43';
    ctx.fillRect(15, 9, width - 30, 16);
    ctx.fillStyle = '#67ddff25';
    ctx.strokeStyle = '#68eaff';
    const a = at(from),
        b = at(to);
    ctx.fillRect(a, 5, b - a, 24);
    ctx.strokeRect(a, 5, b - a, 24);
    ctx.strokeStyle = '#5b7f98';
    ctx.beginPath();
    for (const s of [16, 40, 68, BOWL, 142, SPRINT_END + 7, FINISH - 14]) {
        ctx.moveTo(at(s), 11);
        ctx.lineTo(at(s), 23);
    }
    ctx.stroke();
    for (const trap of traps) {
        ctx.fillStyle = trapColor[trap.kind];
        ctx.fillRect(at(trap.s) - 1, 10, 2, 14);
    }
    ctx.fillStyle = '#ffdc80';
    ctx.fillRect(width - 16, 6, 2, 22);
    const { id, targetId, elapsed } = frame.skill;
    const swapping = targetId !== null && elapsed >= -SKILL_LEAD && elapsed < SKILL_DURATION;
    if (swapping) {
        const a = at(frame.balls[id]!.progress);
        const b = at(frame.balls[targetId]!.progress);
        ctx.fillStyle = skillStyles.teleport.accent;
        ctx.fillRect(Math.min(a, b), 4, Math.abs(a - b), 2);
    }
    for (const ball of [...frame.active.filter((ball) => ball !== focus), focus]) {
        const x = at(ball.progress);
        const y = 17 + clamp(ball.lane / 6, -1, 1) * 6;
        ctx.beginPath();
        if (swapping && (ball.id === id || ball.id === targetId)) {
            ctx.arc(x, y, 6, 0, Math.PI * 2);
            ctx.strokeStyle = skillStyles.teleport.light;
            ctx.stroke();
            ctx.beginPath();
        }
        ctx.arc(x, y, ball === focus ? 4.2 : 2.7, 0, Math.PI * 2);
        ctx.fillStyle = marbleColor(ball.id);
        ctx.fill();
        ctx.strokeStyle = ball === focus ? '#fff' : background;
        ctx.stroke();
    }
}

function overhead(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    view: View,
    course: Course,
    focus: Marble,
    time: number
) {
    const span = view.span * 1.35;
    const across = focus.deck === 'bowl';
    const scale = Math.min(width / (across ? RIM * 2 + 1 : WIDTH + 1), height / span);
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#1b3148';
    ctx.strokeStyle = '#42daed';
    ctx.lineWidth = 2;
    if (across) {
        ctx.beginPath();
        ctx.arc(width / 2, height / 2, RIM * scale, 0, Math.PI * 2);
        ctx.arc(width / 2, height / 2, DRAIN * scale, 0, Math.PI * 2, true);
        ctx.fill();
        ctx.stroke();
    } else {
        ctx.fillRect(width / 2 - 6 * scale, 0, 12 * scale, height);
        ctx.strokeRect(width / 2 - 6 * scale, -2, 12 * scale, height + 4);
        ctx.fillStyle = '#eac462';
        ctx.save();
        ctx.translate(width / 2, height / 2);
        ctx.scale(scale, scale);
        ctx.translate(0, -view.center);
        ctx.fillRect(-6, FINISH, WIDTH, 0.15);
        if (view.lower) {
            for (const trap of course.traps) {
                ctx.save();
                ctx.translate(trap.lane, trap.s);
                ctx.beginPath();
                ctx.arc(0, 0, TRAP_RADIUS, 0, Math.PI * 2);
                ctx.fillStyle = '#06021f';
                ctx.fill();
                ctx.lineWidth = 0.14;
                ctx.strokeStyle = trapColor[trap.kind];
                ctx.stroke();
                ctx.beginPath();
                if (trap.kind === 'sinkhole') {
                    ctx.arc(0, 0, 1.2, time * 3, time * 3 + 5);
                } else if (trap.kind === 'brake') {
                    for (const y of [-1, 0, 1]) {
                        ctx.moveTo(-1, y + 0.25);
                        ctx.lineTo(0, y - 0.35);
                        ctx.lineTo(1, y + 0.25);
                    }
                } else {
                    for (let i = 0; i < 8; i++) {
                        ctx.moveTo(0, 0);
                        ctx.lineTo(0, 1.4);
                        ctx.rotate(Math.PI / 4);
                    }
                }
                ctx.stroke();
                ctx.restore();
            }
        }
        ctx.fillStyle = '#eac462';
        if (time < (view.lower ? RELEASE : UPPER_RELEASE)) {
            for (const pin of course.pins) {
                ctx.beginPath();
                ctx.arc(pin.lane, pin.s, pin.radius, 0, 2 * Math.PI);
                ctx.fill();
            }
            for (const rotor of course.rotors) {
                ctx.save();
                ctx.translate(rotor.lane, rotor.s);
                ctx.rotate(rotorAngle(rotor, time));
                ctx.fillRect(-rotor.radius, -0.27, rotor.radius * 2, 0.54);
                ctx.restore();
            }
            for (const gate of course.gates) {
                if (gateHeight(gate, time) > BALL) ctx.fillRect(gate.lane - 1.9, gate.s - 0.24, 3.8, 0.48);
            }
        }
        ctx.fillStyle = '#ffbd4038';
        for (const ramp of course.ramps)
            ctx.fillRect(ramp.lane - ramp.width / 2, ramp.start, ramp.width, ramp.end - ramp.start);
        ctx.restore();
    }
    ctx.lineWidth = 1;
    const project = (ball: Marble) => {
        const x = width / 2 + (across ? ball.x - hub.x : ball.lane) * scale;
        const y = height / 2 + (across ? ball.z - hub.z : ball.progress - view.center) * scale;
        const landing = ball.fallAge - RESPAWN;
        const lift =
            ball.deck === 'lower'
                ? ball.y - point(ball.progress, ball.lane, bank(ball.progress, ball.lane)).y - BALL
                : 0;
        const radius = scale * BALL * (1 + 0.8 * clamp(lift / 4));
        if (landing > 0 && landing < 1) {
            ctx.strokeStyle = '#e6abff';
            ctx.beginPath();
            ctx.arc(x, y, radius + (1 - landing) * 12, 0, Math.PI * 2);
            ctx.stroke();
        }
        ctx.globalAlpha = ball.opacity;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fillStyle = marbleColor(ball.id);
        ctx.fill();
        ctx.strokeStyle = background;
        ctx.stroke();
        ctx.globalAlpha = 1;
        return { x, y, radius };
    };
    const half = height / (scale * 2);
    return { project, from: across ? 103 : view.center - half, to: across ? BOWL : view.center + half };
}

function labels(
    ctx: CanvasRenderingContext2D,
    visible: Map<number, Projection>,
    priority: number[],
    names: string[],
    width: number,
    height: number,
    time: number,
    cut: boolean,
    layout: ReturnType<typeof nameplates>
) {
    const small = width < 530;
    const size = small ? 10 : 12;
    const line = size + 9;
    function fitName(id: number, maxWidth: number) {
        const name = names[id]!;
        if (ctx.measureText(name).width <= maxWidth) return name;
        const letters = Array.from(name);
        while (letters.length > 1 && ctx.measureText(letters.join('') + '…').width > maxWidth) letters.pop();
        return letters.join('') + '…';
    }
    ctx.font = '600 ' + size + 'px ' + font;
    const placed = layout(
        visible,
        priority,
        (id, available) => {
            const name = fitName(id, available - 30);
            return { name, width: Math.ceil(ctx.measureText(name).width) + 27 };
        },
        names.length,
        width,
        height,
        line,
        time,
        cut
    );
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 10px ' + font;
    for (const [id, ball] of visible) {
        if (ball.radius < 9 || placed.some((p) => p.id === id)) continue;
        ctx.fillStyle = background;
        ctx.globalAlpha = ball.opacity ?? 1;
        ctx.fillText(String(id + 1), ball.x, ball.y);
    }
    ctx.textAlign = 'left';
    ctx.font = '600 ' + size + 'px ' + font;
    for (const p of placed) {
        ctx.globalAlpha = p.alpha * (p.opacity ?? 1);
        ctx.strokeStyle = marbleColor(p.id);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y + (p.y < p.top ? 1 : -1) * p.radius);
        ctx.lineTo(p.left + p.width / 2, p.top + line / 2);
        ctx.stroke();
    }
    ctx.textBaseline = 'middle';
    for (const p of placed.reverse()) {
        ctx.globalAlpha = p.alpha * (p.opacity ?? 1);
        const color = marbleColor(p.id);
        ctx.fillStyle = '#050e1ef2';
        ctx.beginPath();
        ctx.roundRect(p.left, p.top, p.width, line, 4);
        ctx.fill();
        ctx.strokeStyle = p.id === priority[0] ? '#fff' : color + '96';
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.fillText(String(p.id + 1).padStart(2, '0'), p.left + 4, p.top + line / 2);
        ctx.fillStyle = '#fff';
        ctx.fillText(p.name, p.left + 22, p.top + line / 2);
    }
    ctx.globalAlpha = 1;
}

export function broadcast(canvas: HTMLCanvasElement, replay: Replay, slots: number, names: string[]) {
    const ctx = canvas.getContext('2d')!;
    const direct = director(replay);
    let flatCourse: Course | undefined;
    const layout = nameplates();
    return (frame: Snapshot, follow: number, renderer: Renderer | undefined, slow: boolean) => {
        const { clientWidth: width, clientHeight: total } = canvas;
        if (!width || total <= mapHeight) return;
        const height = total - mapHeight;
        const ratio = Math.min(2, window.devicePixelRatio || 1);
        const resized =
            canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(total * ratio);
        if (resized) {
            canvas.width = Math.round(width * ratio);
            canvas.height = Math.round(total * ratio);
        }
        const view = direct(frame, slots, follow, width / height);
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, width, total);
        const { focus: target, rival } = contenders(frame, slots, follow);
        const focus = view.spotlight ? frame.balls[frame.skill.id]! : target;
        ctx.save();
        ctx.translate(0, mapHeight);
        ctx.beginPath();
        ctx.rect(0, 0, width, height);
        ctx.clip();
        const screen =
            renderer?.draw(frame, view, width, height) ??
            overhead(ctx, width, height, view, (flatCourse ??= createCourse(replay.seed)), focus, frame.time);
        const visible = new Map<number, Projection>();
        let from = focus.progress,
            to = focus.progress;
        for (const ball of frame.balls) {
            if (ball.opacity <= 0) continue;
            if ((ball.deck === 'lower') !== view.lower) continue;
            const p = screen.project(ball);
            if (!p || p.x < 0 || p.x > width || p.y < 0 || p.y > height) continue;
            const edge = Math.min(p.x, width - p.x, p.y, height - p.y);
            const opacity = ball.opacity * clamp(edge / 22) * clamp((p.radius - 2.7) / 1.8);
            from = Math.min(from, ball.progress);
            to = Math.max(to, ball.progress);
            visible.set(ball.id, { ...p, opacity });
            if (!view.spotlight && !ball.finished && ball === focus && frame.time > 0) {
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.radius + 3, 0, Math.PI * 2);
                ctx.globalAlpha = opacity;
                ctx.lineWidth = 1.2;
                ctx.strokeStyle = '#fff';
                ctx.stroke();
                ctx.globalAlpha = 1;
                ctx.lineWidth = 1;
            }
        }
        const priority = [focus.id, rival?.id ?? -1, ...frame.order.slice(-slots)];
        if (!view.spotlight)
            labels(ctx, visible, priority, names, width, height, frame.time, resized || view.cut, layout);
        const { id, targetId, elapsed } = frame.skill;
        const showingSkill = elapsed >= -SKILL_LEAD && elapsed < SKILL_DURATION;
        if (showingSkill) {
            const label = (i: number) => {
                const letters = Array.from(names[i]!);
                const limit = targetId === null ? 14 : 6;
                const name = letters.length <= limit ? names[i] : letters.slice(0, limit - 1).join('') + '…';
                return String(i + 1).padStart(2, '0') + '  ' + name;
            };
            const name = targetId === null ? label(id) : label(id) + '  ↔  ' + label(targetId);
            skillCutIn(ctx, frame.skill, name, visible, width, height, view.spotlight);
        } else if (frame.time > 0 && !view.spotlight) {
            ctx.fillStyle = '#041020e6';
            ctx.font = '600 12px ' + font;
            const shot = (renderer ? view.shot : '평면 중계') + (slow ? '   ×0.4' : '');
            ctx.fillRect(0, height - 26, ctx.measureText(shot).width + 23, 26);
            ctx.fillStyle = slow ? '#ffdc80' : '#a3edff';
            ctx.fillText(shot, 11, height - 13);
        }
        ctx.restore();
        minimap(
            ctx,
            frame,
            replay.traps,
            Math.min(screen.from, from - 1),
            Math.max(screen.to, to + 1),
            focus,
            width
        );
        return { width, visible, showingSkill };
    };
}
