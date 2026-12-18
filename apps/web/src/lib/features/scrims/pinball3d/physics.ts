import R from '@dimforge/rapier3d-compat';
import {
    BALL,
    BOWL,
    BRIDGE,
    TRAP_RADIUS,
    SPRINT_END,
    TURN,
    FINISH,
    RELEASE,
    UPPER_RELEASE,
    axis,
    bank,
    clamp,
    createCourse,
    gateHeight,
    hub,
    locate,
    orientation,
    point,
    rotorAngle,
    type Surface,
    type Trap
} from './course.ts';
import { FPS, RESPAWN, RUNOUT, SKILL_DURATION, SKILLS, STRIDE, type Replay } from './replay.ts';

const HZ = 120;
const LIMIT = 66;
// 통과 전에는 구슬끼리도 충돌한다. 통과 후에는 정적 코스 위에서만 관성으로 굴러간다.
const RACING = 0x00010001;
const FINISHED = 0x00020001;
let engine: Promise<void> | undefined;
export function initPhysics() {
    return (engine ??= R.init());
}

export function simulate(count: number, seed: number): Replay {
    if (!Number.isInteger(count) || count < 1 || count > 20) throw new RangeError('잘못된 출전 인원');
    const world = new R.World({ x: 0, y: -59, z: 0 });
    try {
        world.timestep = 1 / HZ;
        return run(world, count, seed);
    } finally {
        world.free();
    }
}

function run(world: R.World, count: number, seed: number): Replay {
    const course = createCourse(seed);
    function terrain({ positions, indices }: Surface, restitution = 0.12) {
        world.createCollider(
            R.ColliderDesc.trimesh(positions, indices, R.TriMeshFlags.FIX_INTERNAL_EDGES_TWO_SIDED)
                .setFriction(0.46)
                .setRestitution(restitution)
        );
    }
    for (const deck of course.decks) {
        terrain(deck.floor);
        deck.walls.forEach((wall) => terrain(wall, 0.38));
    }
    terrain(course.bowl);
    terrain(course.rim);
    terrain(course.chute);
    for (const ramp of course.ramps) {
        if (!ramp.walls.length) {
            terrain(ramp.floor);
            continue;
        }
        const vertices = ramp.walls.flatMap((wall) => Array.from(wall.positions));
        world.createCollider(
            R.ColliderDesc.convexHull(new Float32Array(vertices))!.setFriction(0.46).setRestitution(0.12)
        );
    }

    function moving(s: number, lane: number, height: number, shape: R.ColliderDesc) {
        const p = point(s, lane, height);
        const body = world.createRigidBody(
            R.RigidBodyDesc.kinematicPositionBased().setTranslation(p.x, p.y, p.z).setRotation(orientation(s))
        );
        world.createCollider(shape.setFriction(0.26).setRestitution(0.4), body);
        return body;
    }
    const bridge = moving(BRIDGE, 0, 0.36, R.ColliderDesc.cuboid(3.4, 0.085, 4.05));
    const rotors = course.rotors.map((r) =>
        moving(r.s, r.lane, 0.64 + bank(r.s, r.lane), R.ColliderDesc.roundCuboid(r.radius, 0.59, 0.18, 0.1))
    );
    const gates = course.gates.map((g) => moving(g.s, g.lane, 0, R.ColliderDesc.cuboid(1.9, 1.5, 0.24)));
    const pins = course.pins.map((pin) => {
        const p = point(pin.s, pin.lane, bank(pin.s, pin.lane) + 0.52);
        return world.createCollider(
            R.ColliderDesc.cylinder(0.86, pin.radius)
                .setTranslation(p.x, p.y, p.z)
                .setRotation(orientation(pin.s))
                .setRestitution(0.6)
                .setFriction(0.25)
        );
    });

    // 출발 칸과 이름만 섞는다. 물체 생성과 장치 구동은 참가자 정보와 독립적이다.
    let state = seed;
    function random() {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 2 ** 32;
    }
    const ids = Array.from({ length: count }, (_, i) => i);
    for (let i = count - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    }
    // 선발 인원·순위와 무관하게 출발 칸 하나와 스킬 하나만 뽑는다.
    const skill = {
        id: ids[Math.floor(random() * count)]!,
        kind: SKILLS[Math.floor(random() * SKILLS.length)]!
    };
    // 두 번째 함정에 앞서 직선에서 발동한다.
    const trigger = course.traps[1]!.s - (8 + random() * 4);
    let skillTick = Infinity;
    const columns = Math.ceil(count / Math.ceil(count / 10));
    const marbles = ids.map((id, slot) => {
        const row = Math.floor(slot / columns);
        const lane = ((slot % columns) - (Math.min(count - row * columns, columns) - 1) / 2) * 1.08;
        const s = 1 - row * 1.85;
        const p = point(s, lane, BALL + 0.08);
        const body = world.createRigidBody(
            R.RigidBodyDesc.dynamic()
                .setTranslation(p.x, p.y, p.z)
                .setLinvel(4 + random() * 1.2, -1, random() - 0.5)
                .setLinearDamping(0.3)
                .setAngularDamping(0.26)
                .setCcdEnabled(true)
                .setCanSleep(false)
        );
        const collider = world.createCollider(
            R.ColliderDesc.ball(BALL).setFriction(0.55).setRestitution(0.6).setCollisionGroups(RACING),
            body
        );
        return {
            id,
            s,
            lane,
            body,
            collider,
            level: 0,
            fall: null as { tick: number; trap: Trap } | null,
            lastHit: -1,
            vx: 4,
            vy: -1,
            vz: 0
        };
    });
    const frames = new Float32Array(((LIMIT + RUNOUT) * FPS + 1) * count * STRIDE);
    const tilts: number[] = [];
    const trapHits: Replay['trapHits'] = [];
    const passedTraps = new Uint8Array(count);
    let targetId: number | null = null;
    let dashDirection = 0;
    const finishes: number[] = ids.map(() => Infinity);
    const hits: Replay['hits'] = [];
    let tilt = 0;
    let tiltSpeed = 0;
    let remaining = count;
    let lastCrossing = 0;

    function relocate() {
        const caster = marbles.find((b) => b.id === skill.id)!;
        if (skill.kind === 'teleport') {
            const candidates = marbles.filter((b) => b !== caster && !b.fall && finishes[b.id] === Infinity);
            if (candidates.length) {
                const target = candidates[Math.floor(random() * candidates.length)]!;
                // 두 자리의 속도와 접촉 상태는 그대로 두고 구슬을 맞바꾼다. 함정 이력은 구슬을 따라간다.
                targetId = target.id;
                target.id = caster.id;
                caster.id = targetId;
                return;
            }
            skill.kind = 'flash';
        }
        // 점멸은 같은 차선에서 짧게 전진한다. 도착지가 붐비면 구슬이 겹치지 않는 지점까지 줄인다.
        const { lane, body, s } = caster;
        const height = body.translation().y - point(s).y;
        for (let distance = 5; distance > 0; distance -= 0.25) {
            const to = point(s + distance, lane, height);
            const occupied = marbles.some((b) => {
                if (b === caster || Math.abs(b.s - s - distance) > BALL * 2) return false;
                const p = b.body.translation();
                return Math.hypot(p.x - to.x, p.y - to.y, p.z - to.z) < BALL * 2;
            });
            if (occupied) continue;
            body.setTranslation(to, true);
            caster.s += distance;
            break;
        }
    }

    function record() {
        for (const b of marbles) {
            const p = b.body.translation(),
                q = b.body.rotation();
            frames.set(
                [p.x, p.y, p.z, q.x, q.y, q.z, q.w, b.s, b.lane, b.level],
                (tilts.length * count + b.id) * STRIDE
            );
        }
        tilts.push(tilt);
    }

    record();
    for (let tick = 1; tick <= (LIMIT + RUNOUT) * HZ; tick++) {
        const time = tick / HZ;
        const recording = tick % (HZ / FPS) === 0;
        // 각 층의 장치는 정해진 시각에 함께 내려간다. 출발 구간에서 막혀도 끝까지 굴러갈 시간이 남는다.
        if (tick === UPPER_RELEASE * HZ || tick === RELEASE * HZ) {
            const upper = tick === UPPER_RELEASE * HZ;
            if (upper) bridge.setEnabled(false);
            else for (const gate of gates) gate.setEnabled(false);
            course.rotors.forEach((r, i) => {
                if (r.s < BOWL === upper) rotors[i]!.setEnabled(false);
            });
            course.pins.forEach((p, i) => {
                if (p.s < BOWL === upper) pins[i]!.setEnabled(false);
            });
        }
        let torque = 0;
        for (const b of marbles) {
            if (Math.abs(b.s - BRIDGE) > 4.2 || Math.abs(b.lane) > 4) continue;
            const dy = b.body.translation().y - point(b.s).y - tilt * b.lane;
            if (dy > 0.84 && dy < 1.15) torque -= b.lane * 3.2;
        }
        tiltSpeed += (torque - 60 * tilt - 7 * tiltSpeed) / HZ;
        tilt = clamp(tilt + tiltSpeed / HZ, -0.095, 0.095);
        bridge.setNextKinematicRotation(orientation(BRIDGE, 0, tilt));
        course.rotors.forEach((r, i) =>
            rotors[i]!.setNextKinematicRotation(orientation(r.s, rotorAngle(r, time)))
        );
        course.gates.forEach((g, i) =>
            gates[i]!.setNextKinematicTranslation(
                point(g.s, g.lane, bank(g.s, g.lane) - 1.5 + gateHeight(g, time))
            )
        );

        world.step();
        for (const b of marbles) {
            const { id, body } = b;
            if (time > finishes[id]! + RUNOUT) {
                if (body.isEnabled()) body.setEnabled(false);
                continue;
            }
            const p = body.translation();
            const pos = locate(p, b.s);
            const previous = b.s;
            b.s = pos.s;
            b.lane = pos.lane;
            if (finishes[id] !== Infinity) continue;
            if (b.level === 0 && pos.s > 103) {
                b.level = 1;
                body.setLinearDamping(1.05);
            }
            if (b.level === 1) {
                const r = Math.hypot(p.x - hub.x, p.z - hub.z);
                b.lane = r;
                b.s = BOWL - r / 2;
                if (p.y < hub.y - 0.2) {
                    b.level = 2;
                    body.setLinearDamping(0.3);
                }
            }
            if (b.level === 2 && b.s >= FINISH) {
                finishes[id] = (tick - 1 + (FINISH - previous) / (b.s - previous)) / HZ;
                remaining--;
                lastCrossing = Math.max(lastCrossing, finishes[id]!);
                b.collider.setCollisionGroups(FINISHED);
                continue;
            }
            if (b.fall) {
                const age = tick - b.fall.tick;
                if (age < RESPAWN * HZ) continue;
                if (age === RESPAWN * HZ) {
                    // 탈락시키지 않고 같은 구멍의 출구 위에서 약한 중력으로 낙하시킨다.
                    const hole = b.fall.trap;
                    const s = hole.s + TRAP_RADIUS * 0.65;
                    const { sin, cos } = axis(s);
                    body.setTranslation(point(s, hole.lane, 4 + bank(s, hole.lane)), true);
                    body.setLinvel({ x: 5 * cos, y: -2.2, z: -5 * sin }, true);
                    body.setGravityScale(0.24, true);
                    b.collider.setCollisionGroups(RACING);
                    b.s = s;
                    b.lane = hole.lane;
                    continue;
                }
                if (age < (RESPAWN + 1) * HZ && p.y - point(b.s, b.lane, bank(b.s, b.lane)).y > BALL + 0.18)
                    continue;
                body.setGravityScale(1, true);
                b.fall = null;
            }
            if (
                id === skill.id &&
                skillTick === Infinity &&
                b.s >= trigger &&
                (skill.kind === 'ghost' || recording)
            ) {
                skillTick = tick;
                dashDirection = b.lane > 0 ? -1 : 1;
            }
            const elapsed = (tick - skillTick) / HZ;
            const usingSkill = id === skill.id && elapsed >= 0 && elapsed < SKILL_DURATION;
            const { sin, cos } = axis(b.s);
            // 지면에 닿은 구슬마다 한 번만 판정한다. 막은 함정도 소모해 면역 종료 후 다시 걸리지 않는다.
            if (b.level === 2) {
                for (const [i, trap] of course.traps.entries()) {
                    if (passedTraps[id]! & (1 << i) || Math.abs(b.s - trap.s) > TRAP_RADIUS) continue;
                    if (Math.hypot(b.s - trap.s, b.lane - trap.lane) > TRAP_RADIUS * 0.54) continue;
                    if (p.y - point(b.s, b.lane, bank(b.s, b.lane)).y > BALL + 0.48) continue;
                    passedTraps[id] = passedTraps[id]! | (1 << i);
                    const blocked = usingSkill && skill.kind === 'ghost';
                    trapHits.push({ id, time, trap, blocked });
                    if (blocked) break;
                    if (trap.kind === 'sinkhole') {
                        const target = point(trap.s, trap.lane);
                        b.fall = { tick, trap };
                        b.collider.setCollisionGroups(0);
                        body.setLinvel({ x: (target.x - p.x) * 5, y: -5, z: (target.z - p.z) * 5 }, true);
                    } else if (trap.kind === 'brake') {
                        const v = body.linvel();
                        body.setLinvel({ x: v.x * 0.16, y: v.y * 0.16, z: v.z * 0.16 }, true);
                        body.setAngvel({ x: 0, y: 0, z: 0 }, true);
                    } else {
                        body.setLinvel({ x: -8 * cos, y: 12, z: 8 * sin }, true);
                    }
                    break;
                }
                if (b.fall) continue;
            }
            const velocity = body.linvel();
            const sprint = b.s >= TURN && b.s < SPRINT_END;
            const ramp = course.ramps.find(
                (r) => b.s >= r.start - 0.5 && b.s <= r.end && Math.abs(b.lane - r.lane) < r.width / 2 + 0.5
            );
            const speed = velocity.x * cos - velocity.z * sin;
            // 점프대와 직선 가속로는 모든 구슬에 같은 목표 속도를 적용한다.
            let push = ramp ? (clamp((13 - speed) / 5) * 24) / HZ : 0;
            if (sprint) push += (clamp((20 - speed) / 5) * 12) / HZ;
            let slide = 0;
            if (usingSkill && skill.kind === 'ghost') {
                // 옆 차선으로 치고 나간 후 횡속도를 줄인다. 구슬과 벽의 충돌은 유지한다.
                const lateral = velocity.x * sin + velocity.z * cos;
                const target = dashDirection * 10 * Math.sin(Math.PI * clamp(elapsed / 0.48));
                slide = ((target - lateral) * 18) / HZ;
                push += (clamp((22 - speed) / 5) * 19) / HZ;
            }
            if (push || slide) {
                body.setLinvel(
                    {
                        x: velocity.x + cos * push + sin * slide,
                        y: velocity.y,
                        z: velocity.z - sin * push + cos * slide
                    },
                    true
                );
            }
            const acceleration = Math.hypot(velocity.x - b.vx, velocity.y - b.vy, velocity.z - b.vz);
            if (acceleration > 3 && time - b.lastHit > 0.15) {
                hits.push({ id, time, strength: Math.min(acceleration / 12, 1) });
                b.lastHit = time;
            }
            b.vx = velocity.x;
            b.vy = velocity.y;
            b.vz = velocity.z;
        }
        if (recording) {
            // 모든 구슬의 같은 시각 판정을 마친 뒤 한 프레임 안에서 이동한다.
            if (tick === skillTick && skill.kind !== 'ghost') relocate();
            record();
            if (remaining ? time >= LIMIT : time >= lastCrossing + RUNOUT) break;
        }
    }

    if (remaining) throw new Error(`완주 시간 초과 · 시드 ${seed} · 미도착 ${remaining}명`);
    const order = marbles
        .sort((a, b) => finishes[a.id]! - finishes[b.id]! || ids.indexOf(a.id) - ids.indexOf(b.id))
        .map((b) => b.id);
    return {
        seed,
        frames: frames.slice(0, tilts.length * count * STRIDE),
        tilts: new Float32Array(tilts),
        skill: { ...skill, targetId, time: skillTick / HZ },
        traps: course.traps,
        trapHits,
        finishes,
        order,
        hits
    };
}
