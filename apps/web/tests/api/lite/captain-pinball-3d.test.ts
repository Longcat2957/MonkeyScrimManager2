import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera, Vector3 } from 'three';
import {
    BALL,
    BOWL,
    FINISH,
    PIT_RADIUS,
    SINKHOLES,
    TURN,
    WIDTH,
    axis,
    bank,
    point
} from '../../../src/lib/features/scrims/pinball3d/course.ts';
import { contenders, director } from '../../../src/lib/features/scrims/pinball3d/director.ts';
import { nameplates } from '../../../src/lib/features/scrims/pinball3d/labels.ts';
import { initPhysics, simulate } from '../../../src/lib/features/scrims/pinball3d/physics.ts';
import {
    FPS,
    STRIDE,
    RUNOUT,
    RESPAWN,
    SKILL_DURATION,
    SKILL_LEAD,
    playback,
    snapshot,
    type Replay
} from '../../../src/lib/features/scrims/pinball3d/replay.ts';

await initPhysics();

test('3D 추첨은 1~20명 전원이 두 층을 내려와 실제 판정면을 지나야 끝난다', () => {
    for (const count of [0, 21, 2.5, NaN]) assert.throws(() => simulate(count, 42), RangeError);
    const line = point(FINISH);
    const { cos, sin } = axis(FINISH);
    for (let count = 1; count <= 20; count++) {
        const race = simulate(count, 0x82a1f1 + count);
        assert.deepEqual(
            [...race.order].sort((a, b) => a - b),
            Array.from({ length: count }, (_, i) => i)
        );
        const times = race.order.map((id) => race.finishes[id]!);
        assert.deepEqual(
            times,
            [...times].sort((a, b) => a - b)
        );
        assert.ok(times.at(-1)! < 48);
        const { skill } = race;
        assert.ok(race.order.includes(skill.id));
        assert.ok(Number.isFinite(skill.time) && skill.time + SKILL_DURATION < race.finishes[skill.id]!);
        const start = snapshot(race, skill.time).balls[skill.id]!;
        assert.ok(start.progress >= TURN + 2 && start.progress < TURN + 13);
        assert.equal(start.deck, 'lower');
        for (const id of race.order) {
            const before = snapshot(race, race.finishes[id]! - 1 / FPS).balls[id]!;
            const after = snapshot(race, race.finishes[id]!).balls[id]!;
            assert.equal(before.finished, false);
            assert.equal(after.finished, true);
            const coast = snapshot(race, race.finishes[id]! + 0.15).balls[id]!;
            assert.ok(coast.progress > FINISH);
            assert.equal(coast.opacity, 1);
            assert.equal(snapshot(race, race.finishes[id]! + RUNOUT).balls[id]!.opacity, 0);
            assert.ok((before.x - line.x) * cos - (before.z - line.z) * sin < 0);
            const end = race.frames.length - count * STRIDE + id * STRIDE;
            assert.ok(
                (race.frames[end]! - line.x) * cos - (race.frames[end + 2]! - line.z) * sin >= -0.00001
            );
            assert.equal(after.deck, 'lower');
            assert.ok(Math.abs(after.lane) < WIDTH / 2 - BALL + 0.1);
        }
        for (let slots = 1; slots <= Math.min(count, 4); slots++) {
            const end = playback(race, slots)(70);
            assert.ok(end.done);
            assert.deepEqual(snapshot(race, end.time).order.slice(-slots), race.order.slice(-slots));
        }
    }
});

test('3D 물리는 시드와 인원만으로 재현되고 시소·충돌·낙하가 실제로 기록된다', () => {
    const a = simulate(10, 780196997);
    const b = simulate(10, 780196997);
    assert.deepEqual(a, b);
    assert.ok(a.hits.length);
    assert.ok(a.tilts.some((t) => Math.abs(t) > 0.01));
    assert.notDeepEqual(a.order, simulate(10, 780196998).order);
    const { balls } = snapshot(a, 0);
    assert.equal(new Set(balls.map((ball) => ball.x + ',' + ball.z)).size, 10);
    for (let id = 0; id < 10; id++) {
        let previous = 0;
        for (let i = 0; i < a.tilts.length; i++) {
            const index = (i * 10 + id) * STRIDE;
            const level = a.frames[index + 9]!;
            assert.ok(level >= previous);
            if (level === 1) assert.ok(Math.abs(a.frames[index + 7]! - BOWL) < 8);
            previous = level;
        }
        assert.equal(previous, 2);
    }
});

function watch(replay: Replay, slots: number, fps: number, follow: number) {
    const clock = playback(replay, slots);
    const direct = director(replay);
    const camera = new PerspectiveCamera(48, 1.82, 0.14, 185);
    let drops = 0;
    let lower = false;
    let slowFrames = 0;
    for (let i = 0; i < fps * 68; i++) {
        const { time, slow, done } = clock(i / fps);
        const frame = snapshot(replay, time);
        if (done) {
            assert.equal(drops, 1);
            assert.deepEqual(frame.order, replay.order);
            return slowFrames / fps;
        }
        const view = direct(frame, slots, follow, camera.aspect);
        if (view.lower !== lower) drops++;
        lower = view.lower;
        const { focus, rival } = contenders(frame, slots, follow);
        if (follow >= 0 && !frame.balls[follow]!.finished) assert.equal(focus.id, follow);
        if (!slow) continue;
        slowFrames++;
        if (follow >= 0) continue;
        camera.position.copy(view.eye);
        camera.lookAt(new Vector3().copy(view.aim));
        camera.updateMatrixWorld();
        for (const ball of [focus, rival]) {
            if (!ball || ball.progress < FINISH - 7) continue;
            const projected = new Vector3().copy(ball).project(camera);
            assert.ok(Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1);
        }
    }
    assert.fail('중계가 끝나지 않았습니다.');
}

test('접전에서만 0.4배속으로 한 번 재생하고 추적과 화면 주사율은 선발에 영향을 주지 않는다', () => {
    const close = simulate(10, 3176576209);
    const spread = simulate(20, 1417491387);
    for (const fps of [30, 60, 120]) {
        assert.ok(Math.abs(watch(close, 2, fps, -1) - 1.5) <= 1 / fps + 1e-6);
    }
    assert.equal(watch(spread, 4, 30, -1), 0);
    assert.equal(watch(spread, 4, 30, spread.order.at(-1)!), 0);
    assert.equal(watch(close, 10, 30, -1), 0);
});

test('개별 추적 시 접시 가장자리에서도 구슬이 화면 안에 남는다', () => {
    const replay = simulate(20, 780196997);
    for (const aspect of [1, 2.25]) {
        const camera = new PerspectiveCamera(48, aspect, 0.14, 185);
        for (const id of replay.order) {
            const direct = director(replay);
            for (let i = 0; i <= replay.finishes[id]! * 30; i++) {
                const frame = snapshot(replay, i / 30);
                const target = frame.balls[id]!;
                if (target.deck === 'lower') break;
                const view = direct(frame, 4, id, aspect);
                if (target.progress < 92) continue;
                camera.position.copy(view.eye);
                camera.lookAt(new Vector3().copy(view.aim));
                camera.updateMatrixWorld();
                const p = new Vector3().copy(target).project(camera);
                assert.ok(
                    Math.max(Math.abs(p.x), Math.abs(p.y)) < 0.94,
                    `구슬 ${id} · ${frame.time}초 · 화면비 ${aspect}`
                );
            }
        }
    }
});

test('한 경기의 단독 스킬은 자동 중계에서 한 번만 강조하고 수동 추적을 가로채지 않는다', () => {
    for (const [seed, kind] of [
        [780196997, 'ignition'],
        [1417491387, 'sidestep']
    ] as const) {
        const race = simulate(20, seed);
        const { id, time } = race.skill;
        assert.equal(race.skill.kind, kind);
        const clock = playback(race, 4);
        const auto = director(race);
        const chosen = director(race);
        let shots = 0,
            duration = 0,
            previous = false;
        const other = race.order.at(-1)!;
        assert.notEqual(other, id);
        for (let i = 0; i < 60 * 45; i++) {
            const tick = clock(i / 60);
            if (tick.done) break;
            const frame = snapshot(race, tick.time);
            const view = auto(frame, 4, -1, 2);
            if (view.spotlight) {
                const star = frame.balls[id]!;
                assert.ok(tick.time >= time - SKILL_LEAD);
                assert.equal(view.center, star.progress);
                assert.equal(chosen(frame, 4, other, 2).shot, '개별 추적');
                if (!previous) shots++;
                duration += 1 / 60;
            }
            previous = view.spotlight;
        }
        assert.equal(shots, 1);
        assert.ok(duration > 1.5 && duration < 2);
        const before = snapshot(race, time).balls[id]!;
        const after = snapshot(race, time + 0.55).balls[id]!;
        if (kind === 'sidestep') assert.ok(before.lane - after.lane > 2);
        else assert.ok(after.progress - before.progress > 9);
    }
});

test('싱크홀은 중앙에 닿은 구슬을 한 번만 삼키고 상공에서 복귀시킨다', () => {
    const race = simulate(20, 780196997);
    assert.equal(SINKHOLES.length, 2);
    assert.equal(new Set(race.falls.map((f) => f.hole)).size, 2);
    assert.equal(new Set(race.falls.map((f) => f.id + '/' + f.hole)).size, race.falls.length);
    for (const { id, time, hole } of race.falls) {
        const at = (elapsed: number) => snapshot(race, time + elapsed).balls[id]!;
        const ground = (elapsed: number) => {
            const b = at(elapsed);
            return b.y - point(b.progress, b.lane, bank(b.progress, b.lane)).y;
        };
        const pit = SINKHOLES[hole]!;
        assert.ok(Math.hypot(at(0).progress - pit.s, at(0).lane - pit.lane) < PIT_RADIUS);
        assert.equal(at(0.27).opacity, 0);
        assert.ok(ground(0.27) < 0);
        assert.equal(at(RESPAWN + 0.2).opacity, 1);
        assert.ok(ground(RESPAWN + 0.2) > 2.5);
        assert.ok(ground(RESPAWN + 0.5) < ground(RESPAWN + 0.2));
        assert.ok(at(RESPAWN + 1).progress > pit.s + PIT_RADIUS);
        assert.equal(at(RESPAWN + 1).finished, false);
    }
});

test('이름표는 순위 교환에 흔들리지 않고 자리를 바꿀 때 상대 이동과 투명도를 제한한다', () => {
    for (const fps of [30, 60, 120]) {
        const layout = nameplates();
        const measure = (id: number) => ({ name: '참가자 ' + id, width: 70 });
        const p = { x: 180, y: 115, radius: 10 };
        const visible = new Map([
            [0, p],
            [1, { ...p, x: 194 }]
        ]);
        const draw = (i: number) =>
            layout(visible, i % 2 ? [1, 0] : [0, 1], measure, 2, 360, 240, 19, 1 + i / fps, i === 0);
        let previous = draw(0)[0]!;
        let faded = false;
        for (let i = 1; i <= fps; i++) {
            if (i === Math.ceil(fps / 3)) visible.get(1)!.x = 300;
            if (i > fps / 2) p.y = Math.max(20, p.y - 380 / fps);
            const plate = draw(i).find((a) => a.id === 0)!;
            assert.ok(plate.left >= 4 && plate.top >= 4 && plate.left + plate.width <= 356);
            assert.ok(Math.abs(plate.alpha - previous.alpha) <= 7 / fps + 1e-6);
            if (i < fps / 3) assert.equal(plate.top, previous.top);
            if (previous.alpha && plate.alpha && p.y > 65) {
                assert.ok(
                    Math.hypot(plate.left - previous.left, plate.top - plate.y - previous.top + previous.y) <=
                        280 / fps + 1e-5
                );
            }
            if (i > fps / 2 && plate.alpha === 0) faded = true;
            previous = plate;
        }
        assert.ok(faded);
        assert.ok(previous.top > p.y);
    }
});
