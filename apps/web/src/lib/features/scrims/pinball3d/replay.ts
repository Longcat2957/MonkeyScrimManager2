import { clamp, type Deck, type Point, type Trap } from './course.ts';

export const FPS = 40;
export const RUNOUT = 0.4;
export const SKILL_LEAD = 0.3;
export const SKILL_DURATION = 0.8;
export const SKILLS = ['flash', 'ghost', 'teleport'] as const;
// 반동과 함정으로 늘어난 완주 시간을 포함해 기존 1.25배속 중계보다 약 20% 길게 재생한다.
export const PACE = 1.075;
export const RESPAWN = 0.35;
// 매 프레임마다 참가자 순으로 위치 3개, 회전 4개, 진행도, 횡방향 위치, 층을 기록한다.
export const STRIDE = 10;

export type Replay = {
    seed: number;
    frames: Float32Array;
    tilts: Float32Array;
    skill: { id: number; kind: (typeof SKILLS)[number]; time: number; targetId: number | null };
    traps: Trap[];
    trapHits: { id: number; trap: Trap; time: number; blocked: boolean }[];
    finishes: number[];
    order: number[];
    hits: { id: number; time: number; strength: number }[];
};
export type Marble = Point & {
    id: number;
    rotation: Point & { w: number };
    progress: number;
    lane: number;
    deck: Deck;
    finished: boolean;
    opacity: number;
    fallAge: number;
};

export function snapshot(replay: Replay, time: number) {
    const { frames, skill, tilts, finishes } = replay;
    const frame = clamp(time * FPS, 0, tilts.length - 1);
    const i = Math.min(Math.floor(frame), tilts.length - 2);
    const k = frame - i;
    const width = STRIDE * finishes.length;
    // 순간이동 직전 프레임에서 서로의 위치를 향해 코스를 가로지르지 않도록 한다.
    const relocating = skill.kind !== 'ghost' && i + 1 === Math.round(skill.time * FPS);
    const balls: Marble[] = finishes.map((end, id) => {
        const at = i * width + id * STRIDE;
        const jumps = relocating && (id === skill.id || id === skill.targetId);
        const t = jumps ? Number(time >= skill.time) : k;
        function mix(offset: number, sign = 1) {
            return frames[at + offset]! * (1 - t) + frames[at + width + offset]! * t * sign;
        }
        // 사원수의 두 표현 중 가까운 쪽으로 회전한다.
        let dot = 0;
        for (let j = 3; j <= 6; j++) dot += frames[at + j]! * frames[at + j + width]!;
        const sign = dot < 0 ? -1 : 1;
        const level = Math.round(mix(9));
        return {
            id,
            x: mix(0),
            y: mix(1),
            z: mix(2),
            rotation: { x: mix(3, sign), y: mix(4, sign), z: mix(5, sign), w: mix(6, sign) },
            progress: mix(7),
            lane: mix(8),
            deck: level === 0 ? 'upper' : level === 1 ? 'bowl' : 'lower',
            finished: time >= end,
            opacity: clamp((end + RUNOUT - time) / 0.2),
            fallAge: Infinity
        };
    });
    let blocked = false;
    for (const hit of replay.trapHits) {
        const age = time - hit.time;
        if (age < 0) break;
        if (hit.blocked) {
            blocked = true;
            continue;
        }
        if (hit.trap.kind !== 'sinkhole' || age > RESPAWN + 1) continue;
        const ball = balls[hit.id]!;
        ball.fallAge = age;
        // 지하와 상공을 잇는 기록 사이에는 구슬을 그리지 않는다.
        ball.opacity *= clamp((0.22 - age) / 0.12) + clamp((age - RESPAWN - 1 / FPS) / 0.12);
    }
    // 배출구 바로 아래는 접시 입구와 중심선 좌표가 겹친다. 먼저 내려간 구슬이 앞선다.
    const decks = { upper: 0, bowl: 1, lower: 2 };
    const active = balls
        .filter((b) => !b.finished)
        .sort((a, b) => decks[b.deck] - decks[a.deck] || b.progress - a.progress);
    return {
        balls,
        active,
        skill: {
            id: skill.id,
            kind: skill.kind,
            targetId: skill.targetId,
            elapsed: time - skill.time,
            blocked
        },
        time,
        tilt: tilts[i]! * (1 - k) + tilts[i + 1]! * k,
        order: [...replay.order.slice(0, balls.length - active.length), ...active.map((b) => b.id)]
    };
}
export type Snapshot = ReturnType<typeof snapshot>;

export function playback(replay: Replay, slots: number) {
    const { order, finishes } = replay;
    const before = order.length - slots - 1;
    const crossing = before >= 0 ? finishes[order[before]!]! : Infinity;
    const gap = finishes[order[before + 1]!]! - crossing;
    const slowAt = before >= 0 && gap <= 0.35 ? crossing - (0.6 - gap) / 2 : Infinity;
    const end = finishes[order.at(-1)!]! + RUNOUT;
    // 발동 전후 0.4초와 선발 경계의 접전만 감속한다. 두 구간이 겹쳐도 시간을 두 번 늘리지 않는다.
    const cue = replay.skill.time - SKILL_LEAD;
    const segments = [{ start: cue, end: cue + 0.4 }];
    if (Number.isFinite(slowAt)) {
        segments.push({ start: slowAt, end: slowAt + 0.6 });
        segments.sort((a, b) => a.start - b.start);
        const first = segments[0]!,
            second = segments[1]!;
        if (second.start < first.end) {
            first.end = Math.max(first.end, second.end);
            segments.pop();
        }
    }
    return (elapsed: number) => {
        let time = elapsed * PACE;
        for (const segment of segments) {
            if (time <= segment.start) break;
            time -=
                Math.min((time - segment.start) / PACE, (segment.end - segment.start) / 0.4) * (PACE - 0.4);
        }
        return {
            time: Math.min(end, time),
            slow: time > slowAt && time < slowAt + 0.6,
            done: time >= end
        };
    };
}
