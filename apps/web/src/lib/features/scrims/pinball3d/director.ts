import { axis, BALL, BOWL, clamp, FINISH, SPRINT_END, hub, point, type Point } from './course.ts';
import {
    FPS,
    SKILL_DURATION,
    SKILL_LEAD,
    STRIDE,
    type Marble,
    type Replay,
    type Snapshot
} from './replay.ts';

export function contenders(frame: Snapshot, slots: number, follow: number) {
    const active = frame.active;
    const boundary = Math.max(0, active.length - slots - 1);
    const selected = active.find((b) => b.id === follow);
    const focus = selected ?? active[boundary] ?? frame.balls[frame.order.at(-1)!]!;
    const rival = selected ? undefined : active[boundary + 1];
    return { focus, rival, tracking: !!selected };
}

function smooth(x: number) {
    const t = clamp(x);
    return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number) {
    return a + (b - a) * t;
}

export type View = {
    eye: Point;
    aim: Point;
    center: number;
    span: number;
    lower: boolean;
    shot: string;
    spotlight: boolean;
    cut: boolean;
};

export function director(replay: Replay) {
    let last: View | undefined;
    let previous = -1;
    let following = -1;
    function ahead(ball: Marble, time: number) {
        const i = Math.min(replay.tilts.length - 1, Math.round((time + 0.75) * FPS));
        return replay.frames[(i * replay.order.length + ball.id) * STRIDE + 7]!;
    }

    return (frame: Snapshot, slots: number, follow: number, aspect: number): View => {
        const contest = contenders(frame, slots, follow);
        const { tracking } = contest;
        const { elapsed, id, kind, targetId } = frame.skill;
        const spotlight =
            !tracking &&
            elapsed >= -SKILL_LEAD &&
            elapsed < SKILL_DURATION + 0.2 &&
            !frame.balls[id]!.finished;
        const focus = spotlight ? frame.balls[id]! : contest.focus;
        const rival = spotlight ? undefined : contest.rival;
        const s = focus.progress;
        const lower = focus.deck === 'lower';
        const gap = rival && rival.deck === focus.deck ? clamp(s - rival.progress, 0, 10) : 0;
        const approach = ahead(focus, frame.time);
        const crossing = rival && gap > 0 && approach < ahead(rival, frame.time);
        const lead = clamp((approach - s) * 0.23, -1, 3.2);
        let center = s - gap * 0.42 + lead;
        let lane = focus.lane * (tracking ? 0.62 : 0.17);
        let side = 0;
        let back = 11;
        let height = 10;
        let shot = '선발권 추적';
        const start = smooth((frame.time - 0.3) / 2.1);
        const finish = tracking || !lower ? 0 : smooth((s - (FINISH - 17)) / 11);
        if (tracking) {
            side = 4.8;
            back = 8.6;
            height = 6.8;
            shot = '개별 추적';
        } else if (s < 26) {
            side = 3.5 * start;
            height = mix(11.5, 9, start);
            back = mix(5, 10, start);
            center = mix(0, center, start);
            lane *= start;
            shot = frame.time < 1.8 ? '출발 대열' : '회전문';
        } else if (s < 94) {
            const sweep = smooth((s - 26) / 10) - smooth((s - 42) / 14);
            const jump = smooth((s - 55) / 14) - smooth((s - 78) / 16);
            side = 3.5 + 10 * sweep + 12 * jump;
            back = 10 - 6 * sweep - 10 * jump;
            height = 9 + 3 * sweep - 3 * jump;
            shot = s < 53 ? '시소 분기교' : '고가 점프대';
        } else if (lower && s < 155) {
            const reverse = smooth((s - 108) / 27);
            side = Math.sin(reverse * Math.PI) * 13;
            back = 10 - reverse * 24;
            height = 10 - reverse * 5.8;
            shot = '배출문';
        } else if (lower && s < SPRINT_END) {
            const charge = smooth((s - 155) / 12) - smooth((s - (SPRINT_END - 14)) / 14);
            side = 2 - 3 * charge;
            back = 10 - 1.5 * charge;
            height = 7.2 - 2.3 * charge;
            shot = '가속 직선';
        } else if (lower && s < FINISH - 6) {
            const turn = smooth((s - (SPRINT_END + 4)) / 13);
            side = 2 + 13 * turn;
            back = 10 - 10 * turn;
            height = 7.2 + 2 * turn;
            shot = crossing ? '추월' : '마지막 반동';
        }
        let aim = point(center, lane, 1, lower);
        if (!lower && (s >= 94 || focus.deck === 'bowl')) {
            const t = focus.deck === 'bowl' ? 1 : smooth((s - 94) / 9);
            const angle = (frame.time - 10) * 0.54;
            center = mix(center, BOWL, t);
            // 접시 외벽을 타는 구슬을 추적할 때는 중심과 구슬 사이를 바라본다.
            const weight = tracking ? 0.63 : 0.15;
            aim = {
                x: mix(aim.x, mix(hub.x, focus.x, weight), t),
                y: mix(aim.y, mix(hub.y + 4, focus.y, weight), t),
                z: mix(aim.z, mix(hub.z, focus.z, weight), t)
            };
            side = mix(side, Math.sin(angle) * 10, t);
            back = mix(back, Math.cos(angle) * 10, t);
            height = mix(height, tracking ? 16 : 23, t);
            if (!tracking) shot = '소용돌이 접시';
        } else {
            aim.y += clamp(focus.y - aim.y, 0, 4) * 0.45;
            if (!tracking) height += gap * 0.36;
            if (finish > 0) {
                center = mix(center, FINISH - 3, finish);
                const line = point(FINISH - 3, 0, 0.8);
                for (const key of ['x', 'y', 'z'] as const) aim[key] = mix(aim[key], line[key], finish);
                side = mix(side, 15.8, finish);
                back = mix(back, 2.5, finish);
                height = mix(height, 12.2, finish);
                if (finish > 0.68) shot = '결승선';
            }
        }
        if (spotlight) {
            // 발동 직전에는 실제 구슬 옆으로 다가갔다가 발동과 함께 후방으로 빠진다.
            const charge = smooth((elapsed + SKILL_LEAD) / SKILL_LEAD);
            const release = smooth(elapsed / 0.68);
            const { cos, sin } = axis(s);
            const offset = Math.min(1, aspect * 0.45) * (1 - release);
            // 스킬 연출 중 싱크홀에 빠지면 지하로 따라가지 않고 출구를 비춘다.
            const targetY = Number.isFinite(focus.fallAge) ? point(s).y + BALL : focus.y;
            center = s;
            aim = {
                x: focus.x - cos * offset,
                y: targetY + (aspect < 1.5 ? 0.42 : 0.08) * (1 - release),
                z: focus.z + sin * offset
            };
            side = mix(mix(4.7, 2.55, charge), 5.8, release);
            back = mix(-1.1 * (1 - charge), 9, release);
            height = mix(1.45, 7.6, release);
            if (kind === 'flash') {
                // 출발점과 도착점을 한 화면에 담아 점멸 거리를 보여 준다.
                const lead = (elapsed < 0 ? 2.5 : -2.5) * (1 - release);
                aim = point(s + lead, focus.lane, targetY - point(s).y + 0.2);
                side = mix(6, 5.8, release);
                back = mix(3, 9, release);
                height = mix(4, 7.6, release);
            } else if (targetId !== null) {
                // 가까운 두 구슬은 중점을 바라봐 교환 순간에도 양쪽 자리가 그대로 보이게 한다.
                const other = frame.balls[targetId]!;
                const gap = Math.hypot(focus.x - other.x, focus.y - other.y, focus.z - other.z);
                const pair = (1 - smooth((gap - 9) / 6)) * (1 - release);
                for (const key of ['x', 'y', 'z'] as const)
                    aim[key] = mix(aim[key], (focus[key] + other[key]) / 2, pair);
                side = mix(side, 4 + gap * 0.55, pair);
                back = mix(back, 3, pair);
                height = mix(height, 3 + gap * 0.55, pair);
            }
            shot = '스킬 발동';
        }
        const { sin, cos } = axis(center);
        const distance = Math.max(1, 1.48 / aspect);
        const eye = {
            x: aim.x + (sin * side - cos * back) * distance,
            y: aim.y + height * distance,
            z: aim.z + (cos * side + sin * back) * distance
        };
        // 층 이동과 추적 대상 변경은 컷으로 연결한다. 같은 층에서는 시선이 카메라보다 빨리 따라간다.
        const dt = frame.time - previous;
        const cut =
            !last ||
            dt < 0 ||
            dt >= 0.45 ||
            follow !== following ||
            last.spotlight !== spotlight ||
            last.lower !== lower ||
            (kind !== 'ghost' &&
                previous < replay.skill.time &&
                elapsed >= 0 &&
                (focus.id === id || focus.id === targetId)) ||
            Math.abs(last.center - center) > 12 ||
            (last.shot === '배출문') !== (shot === '배출문');
        if (last && !cut && !spotlight && finish < 1) {
            for (const axis of ['x', 'y', 'z'] as const) {
                eye[axis] = mix(last.eye[axis], eye[axis], 1 - (1 - finish) * Math.exp(-dt * 6));
                aim[axis] = mix(last.aim[axis], aim[axis], 1 - (1 - finish) * Math.exp(-dt * 10));
            }
        }
        previous = frame.time;
        following = follow;
        last = {
            eye,
            aim,
            lower,
            spotlight,
            cut,
            center,
            span: focus.deck === 'bowl' ? 22 : Math.max(13, Math.abs(back) + 8),
            shot
        };
        return last;
    };
}
