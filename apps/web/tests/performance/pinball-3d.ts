import { createHash } from 'node:crypto';
import { FINISH } from '../../src/lib/features/scrims/pinball3d/course.ts';
import { initPhysics, simulate } from '../../src/lib/features/scrims/pinball3d/physics.ts';
import { playback, STRIDE, type Replay } from '../../src/lib/features/scrims/pinball3d/replay.ts';

// 선발자끼리 순서만 바뀐 경우를 제외한다. 기준선의 최초 통과 시각은 두 기록 사이에서 보간한다.
function selectionChanged(race: Replay, slots: number, ratio: number) {
    const n = race.order.length;
    const line = FINISH * ratio;
    const crossings = Array.from({ length: n }, (_, id) => {
        for (let frame = 1; frame < race.tilts.length; frame++) {
            const i = (frame * n + id) * STRIDE + 7;
            const after = race.frames[i]!;
            if (after < line) continue;
            const before = race.frames[i - n * STRIDE]!;
            return { id, time: frame - 1 + (line - before) / (after - before) };
        }
        throw new Error(`기준선 미통과 · 시드 ${race.seed} · 구슬 ${id}`);
    });
    const selected = race.order.slice(-slots);
    return crossings
        .sort((a, b) => a.time - b.time)
        .slice(-slots)
        .some(({ id }) => !selected.includes(id));
}

function percentile(values: number[], q: number) {
    return +values.sort((a, b) => a - b)[Math.floor(values.length * q)]!.toFixed(3);
}

const samples = Number(process.argv[2] ?? 100);
const prefix = process.argv[3] ?? 'pinball';
if (!Number.isSafeInteger(samples) || samples < 1) throw new Error('경기 수는 양의 정수로 설정하세요.');
await initPhysics();
const cases = process.argv.includes('--partial')
    ? ([
          [9, 1],
          [18, 3]
      ] as const)
    : ([
          [10, 2],
          [20, 4]
      ] as const);
for (const [count, slots] of cases) {
    const first: number[] = [],
        last: number[] = [],
        durations: number[] = [],
        gap: number[] = [];
    const skills = { flash: 0, ghost: 0, teleport: 0 };
    const traps = { sinkhole: 0, brake: 0, blast: 0, blocked: 0 };
    let change85 = 0,
        change90 = 0;
    for (let i = 1; i <= samples; i++) {
        const seed = createHash('sha256').update(`${prefix}:${i}`).digest().readUInt32BE(0);
        const race = simulate(count, seed);
        if (!Number.isFinite(race.skill.time)) throw new Error(`스킬 미발동 · 시드 ${seed}`);
        skills[race.skill.kind]++;
        for (const hit of race.trapHits) traps[hit.blocked ? 'blocked' : hit.trap.kind]++;
        // 실제 중계 시계에서 스킬·접전 감속과 통과 후 연출을 포함한 재생 길이를 잰다.
        const clock = playback(race, slots);
        let ms = 0;
        while (!clock(ms / 1000).done) ms++;
        durations.push(ms / 1000);
        first.push(Math.min(...race.finishes));
        last.push(Math.max(...race.finishes));
        gap.push(race.finishes[race.order.at(-slots)!]! - race.finishes[race.order.at(-slots - 1)!]!);
        if (selectionChanged(race, slots, 0.85)) change85++;
        if (selectionChanged(race, slots, 0.9)) change90++;
    }
    console.log({
        prefix,
        count,
        slots,
        samples,
        skills,
        traps,
        playbackMedian: percentile(durations, 0.5),
        playbackP95: percentile(durations, 0.95),
        change85: change85 / samples,
        change90: change90 / samples,
        gapMedian: percentile(gap, 0.5),
        firstMedian: percentile(first, 0.5),
        lastMedian: percentile(last, 0.5),
        lastP95: percentile(last, 0.95),
        max: Math.max(...last)
    });
}
