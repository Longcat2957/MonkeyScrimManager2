// 길이는 수평 중심선을 따라 잰다. 위층과 아래층은 접시 밑에서 겹친다.
export const FINISH = 240;
export const WIDTH = 12;
export const BALL = 0.48;
export const GRADE = 0.32;
export const DROP = 12;
export const BRIDGE = 40;
export const BOWL = 109;
export const DRAIN = 3.2;
export const RIM = 12;
export const TURN = 158;
export const RADIUS = 30;
export const UPPER_RELEASE = 11;
export const RELEASE = 34;
export const SPRINT_END = FINISH - 42;
export const TRAP_SITES = [
    { s: 151, lane: 2 },
    { s: 193, lane: -1.5 }
];
export const TRAP_RADIUS = 2;
const trapKinds = ['sinkhole', 'brake', 'blast'] as const;
export type Trap = { s: number; lane: number; kind: (typeof trapKinds)[number] };

export type Point = { x: number; y: number; z: number };
export type Surface = { positions: Float32Array; indices: Uint32Array; uv: Float32Array };
export type Deck = 'upper' | 'bowl' | 'lower';
export type Course = ReturnType<typeof createCourse>;

export function clamp(n: number, lo = 0, hi = 1) {
    return Math.max(lo, Math.min(hi, n));
}

export function axis(s: number) {
    const angle = Math.min(s, TURN) / RADIUS;
    return { sin: Math.sin(angle), cos: Math.cos(angle), angle };
}

export function point(s: number, lane = 0, height = 0, lower = s >= BOWL): Point {
    const { sin, cos } = axis(s);
    const d = Math.max(0, s - TURN);
    return {
        x: sin * (RADIUS + lane) + cos * d,
        y: -s * GRADE + height - (lower ? DROP : 0),
        z: cos * (RADIUS + lane) - sin * d
    };
}

export const hub = point(BOWL, 0, -6.5, false);
const straight = point(TURN);
const tangent = axis(TURN);

export function locate(p: Point, previous: number) {
    const angle = Math.atan2(p.x, p.z);
    let s = (angle + (previous > 90 && angle < 0 ? Math.PI * 2 : 0)) * RADIUS;
    if (previous > 145) {
        const d = (p.x - straight.x) * tangent.cos - (p.z - straight.z) * tangent.sin;
        if (d >= 0) s = TURN + d;
    }
    const { sin, cos } = axis(s);
    return { s, lane: p.x * sin + p.z * cos - RADIUS };
}

export function bank(s: number, lane: number) {
    const curve = Math.max(
        clamp(Math.min(s - 4, 32 - s, 8) / 8),
        clamp(Math.min(s - 45, 99 - s, 8) / 8),
        clamp(Math.min(s - 116, TURN - s, 8) / 8)
    );
    const shoulder = Math.max(0, Math.abs(lane) - 4);
    let height =
        lane * curve * 0.16 + shoulder ** 2 * 0.24 * clamp((s - 4) / 9) * clamp((FINISH - 6 - s) / 10);
    for (const site of TRAP_SITES) {
        if (Math.abs(s - site.s) >= TRAP_RADIUS) continue;
        const r2 = (s - site.s) ** 2 + (lane - site.lane) ** 2;
        height -= 0.46 * clamp(1 - r2 / TRAP_RADIUS ** 2) ** 2;
    }
    return height;
}

export function bowlHeight(r: number) {
    return hub.y + 0.62 * r + 0.13 * Math.max(0, r - 8) ** 2;
}

// 같은 삼각형과 표면 좌표를 충돌체와 렌더러에 사용한다.
function surface(rows: number, columns: number, sample: (u: number, v: number) => Point): Surface {
    const positions: number[] = [];
    const indices: number[] = [];
    const uv: number[] = [];
    for (let i = 0; i <= rows; i++) {
        for (let j = 0; j <= columns; j++) {
            const u = j / columns;
            const v = i / rows;
            const { x, y, z } = sample(u, v);
            const a = i * (columns + 1) + j;
            positions.push(x, y, z);
            uv.push(u, v);
            if (i < rows && j < columns) {
                const b = a + columns + 1;
                indices.push(a, a + 1, b, b, a + 1, b + 1);
            }
        }
    }
    return {
        positions: new Float32Array(positions),
        indices: new Uint32Array(indices),
        uv: new Float32Array(uv)
    };
}

function deck(start: number, end: number, lower: boolean) {
    const floor = surface((end - start) * (lower ? 2 : 1), lower ? 24 : 16, (u, v) => {
        const s = start + (end - start) * v;
        const lane = (u - 0.5) * WIDTH;
        return point(s, lane, bank(s, lane), lower);
    });
    const walls = [-1, 1].map((side) =>
        surface(end - start, 1, (u, v) => {
            const s = start + (end - start) * v;
            return point(
                s,
                (WIDTH / 2) * side,
                (side === 1 ? u : 1 - u) * (lower && s < 124 ? 6 : 16) - 2,
                lower
            );
        })
    );
    return { floor, walls, start, end, lower };
}

const decks = [deck(-8, 103, false), deck(94, FINISH + 12, true)];
function dishPoint(u: number, r: number, lift = 0) {
    const theta = Math.PI * 2 * u;
    return { x: hub.x + Math.sin(theta) * r, y: bowlHeight(r) + lift, z: hub.z + Math.cos(theta) * r };
}
const bowl = surface(14, 80, (u, v) => dishPoint(u, RIM - (RIM - DRAIN) * v));
const chute = surface(1, 80, (u, v) => dishPoint(u, DRAIN, -4 * v));
const rim = surface(1, 80, (u, v) =>
    dishPoint(
        (BOWL / RADIUS - Math.PI / 2 + 0.85 + u * (Math.PI * 2 - 1.7)) / (Math.PI * 2),
        RIM,
        12 * (1 - v) - 1
    )
);

export function createCourse(seed: number) {
    const direction = seed & 1 ? -1 : 1;
    const offset = ((seed >>> 1) % 1000) / 1000;
    // 위치는 유지하고 두 자리에 서로 다른 함정을 배치한다. 출전 인원과 스킬 추첨에 영향을 주지 않는다.
    const first = (seed >>> 0) % trapKinds.length;
    const step = 1 + ((seed >>> 1) & 1);
    const traps: Trap[] = TRAP_SITES.map((site, i) => ({
        ...site,
        kind: trapKinds[(first + i * step) % trapKinds.length]!
    }));
    const rotors = [16, SPRINT_END + 7].flatMap((s, row) =>
        [-1, 1].map((side) => ({
            s: row ? s + side * 1.35 : s,
            lane: side * 2.85,
            radius: row ? 1.87 : 1.58,
            rate: (row ? -1 : 1) * direction * side * (2.05 + offset * 0.78),
            phase: (offset * 4 + side * 0.36 + row) * Math.PI
        }))
    );
    const gates = [-1, 0, 1].map((side) => ({
        s: 142,
        lane: 3.9 * side,
        phase: offset + (direction * side) / 3,
        period: 1.58 + offset * 0.52
    }));
    const pins = [
        [25, -1.9, 0.8],
        [25, 1.9, 0.8],
        [52, 0, 1.15],
        [84, 2, 0.95],
        [86, -2, 0.95],
        [129, 0, 1.1],
        [FINISH - 19, -2.85, 1.02],
        [FINISH - 19, 2.5, 1.12],
        [FINISH - 14, -0.7, 1.28],
        [FINISH - 9, 3.1, 0.93],
        [FINISH - 8, -3.1, 0.93]
    ].map(([s, lane, radius]) => ({ s: s!, lane: lane! * direction, radius: radius! }));
    const ramps = [
        { start: 28, end: 36, lane: 0, width: 10.6, rise: 0.99 },
        { start: 62, end: 72, lane: -direction * 2, width: 4.2, rise: 3.2 },
        { start: FINISH - 28, end: FINISH - 24, lane: direction * 1.7, width: 3.6, rise: 2.35 }
    ].map(({ start, end, lane, width, rise }) => {
        // 마지막 직선 점프대는 범퍼에 맞고 돌아온 구슬이 밑에 끼지 않도록 삼각기둥으로 만든다.
        const solid = start >= TURN;
        const lift = (v: number) => rise * (solid ? v : v ** 1.65);
        function at(u: number, v: number, height = 1) {
            const s = start + (end - start) * v;
            const x = lane + width * (u - 0.5);
            return point(s, x, bank(s, x) + lift(v) * height - 0.04);
        }
        const floor = solid ? surface(1, 1, at) : surface(14, 8, at);
        const walls = solid
            ? [
                  surface(1, 1, (u, v) => at(0, v, u)),
                  surface(1, 1, (u, v) => at(1, v, 1 - u)),
                  surface(1, 1, (u, v) => at(u, 1, 1 - v))
              ]
            : [];
        return { start, end, lane, width, lift, floor, walls };
    });
    return { decks, bowl, chute, rim, pins, rotors, gates, ramps, traps };
}

export function rotorAngle(rotor: Course['rotors'][number], time: number) {
    return rotor.phase + time * rotor.rate;
}

export function gateHeight(gate: Course['gates'][number], time: number) {
    return 1.85 * clamp(0.5 + Math.cos((time / gate.period + gate.phase) * 2 * Math.PI) * 1.5);
}

// 로컬 +X는 바깥쪽, -Z는 진행 방향이다. 순서대로 경사면, 시소, 회전 날개를 적용한다.
export function orientation(s: number, spin = 0, tilt = 0) {
    const yaw = (axis(s).angle - Math.PI / 2) / 2;
    const pitch = -Math.atan(GRADE) / 2;
    const a = Math.sin(pitch),
        b = Math.cos(pitch);
    const c = Math.sin(yaw),
        d = Math.cos(yaw);
    const e = Math.sin(tilt / 2),
        f = Math.cos(tilt / 2);
    const x = d * a * f + c * b * e,
        y = c * b * f - d * a * e;
    const z = d * b * e - c * a * f,
        w = d * b * f + c * a * e;
    const g = Math.sin(spin / 2),
        h = Math.cos(spin / 2);
    return { x: x * h - z * g, y: y * h + w * g, z: z * h + x * g, w: w * h - y * g };
}
