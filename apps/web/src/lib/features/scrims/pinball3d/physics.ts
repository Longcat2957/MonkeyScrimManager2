import R from '@dimforge/rapier3d-compat';
import {
    BALL,
    BOWL,
    BRIDGE,
    PIT_RADIUS,
    SINKHOLES,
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
    type Surface
} from './course.ts';
import { FPS, RESPAWN, RUNOUT, SKILL_DURATION, STRIDE, type Replay } from './replay.ts';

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
    function terrain({ positions, indices }: Surface) {
        world.createCollider(
            R.ColliderDesc.trimesh(positions, indices, R.TriMeshFlags.FIX_INTERNAL_EDGES_TWO_SIDED)
                .setFriction(0.46)
                .setRestitution(0.12)
        );
    }
    for (const deck of course.decks) {
        terrain(deck.floor);
        deck.walls.forEach(terrain);
    }
    terrain(course.bowl);
    terrain(course.rim);
    terrain(course.chute);
    course.ramps.forEach((r) => terrain(r.floor));

    function moving(s: number, lane: number, height: number, shape: R.ColliderDesc) {
        const p = point(s, lane, height);
        const body = world.createRigidBody(
            R.RigidBodyDesc.kinematicPositionBased().setTranslation(p.x, p.y, p.z).setRotation(orientation(s))
        );
        world.createCollider(shape.setFriction(0.26).setRestitution(0.3), body);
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
                .setRestitution(0.42)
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
    const skill: Replay['skill'] = {
        id: ids[Math.floor(random() * count)]!,
        kind: random() < 0.5 ? 'ignition' : 'sidestep',
        time: Infinity
    };
    const trigger = TURN + 3 + random() * 9;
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
            R.ColliderDesc.ball(BALL).setFriction(0.55).setRestitution(0.36).setCollisionGroups(RACING),
            body
        );
        return {
            id,
            slot,
            s,
            lane,
            body,
            collider,
            level: 0,
            passedHoles: 0,
            fall: null as { tick: number; hole: number } | null,
            lastHit: -1,
            vx: 4,
            vy: -1,
            vz: 0
        };
    });
    const frames = new Float32Array(((LIMIT + RUNOUT) * FPS + 1) * count * STRIDE);
    const tilts: number[] = [];
    const falls: Replay['falls'] = [];
    let stepDirection = 0;
    const finishes: number[] = ids.map(() => Infinity);
    const hits: Replay['hits'] = [];
    let tilt = 0;
    let tiltSpeed = 0;
    let remaining = count;
    let lastCrossing = 0;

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
                    const hole = SINKHOLES[b.fall.hole]!;
                    const s = hole.s + PIT_RADIUS * 0.65;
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
            // 중앙까지 들어온 구슬만 바닥을 통과시킨다. 공중으로 뛰어넘은 구슬과 재진입은 제외한다.
            if (b.level === 2) {
                for (const [i, hole] of SINKHOLES.entries()) {
                    if (b.passedHoles & (1 << i) || Math.abs(b.s - hole.s) > PIT_RADIUS) continue;
                    if (Math.hypot(b.s - hole.s, b.lane - hole.lane) > PIT_RADIUS * 0.54) continue;
                    if (p.y - point(b.s, b.lane, bank(b.s, b.lane)).y > BALL + 0.48) continue;
                    const target = point(hole.s, hole.lane);
                    b.passedHoles |= 1 << i;
                    b.fall = { tick, hole: i };
                    falls.push({ id, time, hole: i });
                    b.collider.setCollisionGroups(0);
                    body.setLinvel({ x: (target.x - p.x) * 5, y: -5, z: (target.z - p.z) * 5 }, true);
                    break;
                }
                if (b.fall) continue;
            }
            const velocity = body.linvel();
            if (id === skill.id && skill.time === Infinity && b.s >= trigger) {
                skill.time = time;
                stepDirection = b.lane > 0 ? -1 : 1;
            }
            const elapsed = time - skill.time;
            const usingSkill = id === skill.id && elapsed >= 0 && elapsed < SKILL_DURATION;
            const sprint = b.s >= TURN && b.s < SPRINT_END;
            const ramp = course.ramps.find(
                (r) => b.s >= r.start - 0.5 && b.s <= r.end && Math.abs(b.lane - r.lane) < r.width / 2 + 0.5
            );
            const { sin, cos } = axis(b.s);
            const speed = velocity.x * cos - velocity.z * sin;
            // 점프대와 직선 가속로는 모든 구슬에 같은 목표 속도를 적용한다.
            let push = ramp ? (clamp((13 - speed) / 5) * 24) / HZ : 0;
            if (sprint) push += (clamp((20 - speed) / 5) * 12) / HZ;
            let slide = 0;
            if (usingSkill) {
                if (skill.kind === 'ignition') {
                    push += clamp((26 - speed) / 6) * (elapsed === 0 ? 8 : 17 / HZ);
                } else {
                    // 옆 차선으로 치고 나간 후 횡속도를 줄인다. 구슬과 벽의 충돌은 유지한다.
                    const lateral = velocity.x * sin + velocity.z * cos;
                    const target = stepDirection * 10 * Math.sin(Math.PI * clamp(elapsed / 0.48));
                    slide = ((target - lateral) * 18) / HZ;
                    push += (clamp((22 - speed) / 5) * 19) / HZ;
                }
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
        if (tick % (HZ / FPS) === 0) {
            record();
            if (remaining ? time >= LIMIT : time >= lastCrossing + RUNOUT) break;
        }
    }

    if (remaining) throw new Error(`완주 시간 초과 · 시드 ${seed} · 미도착 ${remaining}명`);
    const order = marbles
        .sort((a, b) => finishes[a.id]! - finishes[b.id]! || a.slot - b.slot)
        .map((b) => b.id);
    return {
        seed,
        frames: frames.slice(0, tilts.length * count * STRIDE),
        tilts: new Float32Array(tilts),
        skill,
        falls,
        finishes,
        order,
        hits
    };
}
