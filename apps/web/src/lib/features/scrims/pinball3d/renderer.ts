import * as T from 'three';
import {
    BALL,
    BOWL,
    BRIDGE,
    FINISH,
    GRADE,
    axis,
    bank,
    clamp,
    bowlHeight,
    createCourse,
    hub,
    point,
    type Course
} from './course.ts';
import { buildScenery } from './scenery.ts';
import { skillStyles } from './skill.ts';
import { marbleColor } from './palette.ts';
import { FPS, RESPAWN, SKILL_DURATION, STRIDE, type Marble, type Replay, type Snapshot } from './replay.ts';
import type { View } from './director.ts';

function marbleMaterial(id: number) {
    return new T.ShaderMaterial({
        uniforms: { enamel: { value: new T.Color(marbleColor(id)) }, fade: { value: 1 } },
        transparent: true,
        vertexShader: `
            varying vec3 viewNormal;
            varying vec3 eye;
            varying float belt;
            void main() {
                vec4 p = modelViewMatrix * vec4(position,1.);
                viewNormal = normalMatrix * normal;
                eye = -p.xyz;
                belt = normal.y;
                gl_Position = projectionMatrix * p;
            }
        `,
        fragmentShader: `
            uniform vec3 enamel;
            uniform float fade;
            varying vec3 viewNormal;
            varying vec3 eye;
            varying float belt;
            void main() {
                vec3 n = normalize(viewNormal);
                vec3 v = normalize(eye);
                vec3 r = reflect(-v,n);
                float edge = pow(1.-max(0.,dot(n,v)),2.2);
                float band = 1.-smoothstep(.05,.1,abs(abs(belt)-.48));
                float top = smoothstep(-.5,.9,n.y);
                vec3 col = enamel * (.43+.62*top) * (1.-.7*band);
                col += .85*pow(max(0.,dot(r,normalize(vec3(-.45,.7,.6)))),12.);
                col += vec3(.45,.85,1.)*smoothstep(.91,.98,r.y);
                col += vec3(.3,.6,.85)*smoothstep(.94,.995,abs(r.x));
                col += vec3(.05,.24,.36)*smoothstep(.6,1.,-r.y);
                col += edge * (enamel + vec3(.48,.7,.95));
                gl_FragColor = vec4(col,fade);
                #include <colorspace_fragment>
            }
        `
    });
}

function ground(ball: Marble, course: Course, tilt: number) {
    const s = ball.progress;
    if (ball.deck === 'bowl') {
        const r = Math.hypot(ball.x - hub.x, ball.z - hub.z);
        return {
            y: bowlHeight(r),
            normal: new T.Vector3((hub.x - ball.x) * 0.62, r, (hub.z - ball.z) * 0.62).normalize()
        };
    }
    let lift = bank(s, ball.lane);
    const base = point(s, 0, 0, ball.deck === 'lower').y;
    for (const r of course.ramps) {
        if (s < r.start || s > r.end || Math.abs(ball.lane - r.lane) > r.width / 2) continue;
        const h = r.lift((s - r.start) / (r.end - r.start));
        if (ball.y > base + lift + h) lift += h;
    }
    if (Math.abs(s - BRIDGE) < 4 && Math.abs(ball.lane) < 3.4) lift = 0.45 + ball.lane * tilt;
    const { sin, cos } = axis(s);
    const slope = (bank(s, ball.lane + 0.1) - bank(s, ball.lane - 0.1)) * 5;
    return {
        y: base + lift,
        normal: new T.Vector3(cos * GRADE - sin * slope, 1, -sin * GRADE - cos * slope).normalize()
    };
}

function effects(scene: T.Scene, replay: Replay) {
    const capacity = 2048;
    const positions = new T.BufferAttribute(new Float32Array(capacity * 3), 3);
    const colors = new T.BufferAttribute(new Float32Array(capacity * 3), 3);
    const points = new T.BufferGeometry();
    points.setAttribute('position', positions);
    points.setAttribute('color', colors);
    const sparks = new T.Points(
        points,
        new T.ShaderMaterial({
            vertexColors: true,
            vertexShader: `
                varying vec3 tint;
                void main() {
                    vec4 v = modelViewMatrix * vec4(position,1.);
                    gl_Position = projectionMatrix * v;
                    gl_PointSize = clamp(98. / -v.z, 2., 38.);
                    tint = color;
                }
            `,
            fragmentShader: `
                varying vec3 tint;
                void main() {
                    float d = length(gl_PointCoord * 2. - 1.);
                    gl_FragColor = vec4(tint, 1. - smoothstep(.02,1.,d));
                    #include <colorspace_fragment>
                }
            `,
            transparent: true,
            blending: T.AdditiveBlending,
            depthWrite: false
        })
    );
    sparks.frustumCulled = false;
    scene.add(sparks);
    const palette = replay.order.map((_, i) => new T.Color(marbleColor(i)));
    const trail = new T.Color(skillStyles[replay.skill.kind].accent);
    const core = new T.Color(0xfffee1);
    const recovery = new T.Color(0xd391ff);
    let count = 0;
    function add(x: number, y: number, z: number, color: T.Color, power: number) {
        if (count >= capacity) return;
        positions.setXYZ(count, x, y, z);
        colors.setXYZ(count++, color.r * power, color.g * power, color.b * power);
    }
    function offset(time: number, id: number) {
        return (Math.floor(time * FPS) * replay.order.length + id) * STRIDE;
    }
    return ({ time, active, balls, skill }: Snapshot, view: View) => {
        count = 0;
        const data = replay.frames;
        const age = skill.elapsed;
        const ball = balls[skill.id]!;
        if (
            view.lower &&
            skill.kind !== 'teleport' &&
            age >= 0 &&
            age < SKILL_DURATION + 0.2 &&
            ball.fallAge === Infinity
        ) {
            // 점멸은 도착 지점부터 짧은 금빛 잔상을 남기고 유체화는 양쪽으로 휘어지는 궤적을 그린다.
            const flash = skill.kind === 'flash';
            const { sin, cos } = axis(ball.progress);
            const fade = clamp((SKILL_DURATION + 0.2 - age) / 0.32);
            const length = Math.min(flash ? 0.16 : 0.38, age);
            const samples = Math.ceil(length * 265);
            for (let j = 0; j < samples; j++) {
                const t = j / samples;
                const sample = time - length * t;
                const i = offset(sample, ball.id);
                const next = i + replay.order.length * STRIDE;
                const k = (sample * FPS) % 1;
                const x = data[i]! * (1 - k) + data[next]! * k;
                const y = data[i + 1]! * (1 - k) + data[next + 1]! * k;
                const z = data[i + 2]! * (1 - k) + data[next + 2]! * k;
                for (const side of [-1, 1]) {
                    const spread = side * (flash ? 0.32 * (1 - t) : 0.33 + Math.sin(t * Math.PI) * 0.56);
                    const lift = flash ? 0 : t * 0.32;
                    add(x + sin * spread, y + lift, z + cos * spread, trail, (1 - t) * fade * 2);
                    add(x + sin * spread, y + lift + 0.08, z + cos * spread, trail, fade * (1 - t) * 0.55);
                }
                if (flash) add(x, y, z, core, fade * (1 - t) ** 2 * 0.8);
            }
        }
        if (view.lower) {
            for (const b of active) {
                const dt = b.fallAge - RESPAWN;
                if (dt < 0 || dt > 1) continue;
                const power = clamp(dt * 8) * clamp((1 - dt) * 4);
                const radius = 0.58 + 0.6 * (1 - dt);
                // 보랏빛 고리가 구슬 아래의 실제 착지면을 가리킨다.
                for (let j = 0; j < 50; j++) {
                    const angle = dt * 4 + (j * Math.PI) / 25;
                    const s = b.progress + Math.sin(angle) * radius;
                    const lane = b.lane + Math.cos(angle) * radius;
                    const p = point(s, lane, bank(s, lane) + 0.08);
                    add(p.x, p.y, p.z, recovery, power * 0.95);
                    if (j % 10 === 0) {
                        for (let k = 0; k < 9; k++) {
                            add(
                                b.x + 0.38 * Math.sin(angle),
                                b.y + k * 0.15,
                                b.z + 0.38 * Math.cos(angle),
                                core,
                                power * (1 - k / 9)
                            );
                        }
                    }
                }
            }
        }
        for (const hit of replay.hits) {
            const dt = time - hit.time;
            if (dt < 0) break;
            if (dt > 0.28 || hit.strength < 0.45 || view.center > FINISH - 6) continue;
            const i = offset(hit.time, hit.id);
            if ((data[i + 9] === 2) !== view.lower) continue;
            const s = data[i + 7]!;
            if (hit.strength > 0.75 && Math.abs(s - BOWL) > 8) {
                const side = Math.sign(data[i + 8]!);
                for (let k = 0; k < 10; k++) {
                    const u = s + dt * 30 - k * 0.32;
                    const p = point(u, 5.84 * side, bank(u, 6 * side) + 0.54);
                    add(p.x, p.y, p.z, palette[hit.id]!, 4 * (1 - dt / 0.28));
                }
            }
            for (let k = 1; k < 13; k++) {
                const d = dt * hit.strength * 8;
                add(
                    data[i]! + Math.sin(k * 5) * d,
                    data[i + 1]! - 0.22 + (d * (k % 4)) / 3 - dt * dt * 11,
                    data[i + 2]! + Math.cos(k * 5) * d,
                    palette[hit.id]!,
                    3 * (1 - dt / 0.28)
                );
            }
        }
        replay.finishes.forEach((finish, id) => {
            const dt = time - finish;
            if (dt < 0 || dt > 0.32 || !view.lower) return;
            const i = offset(finish, id);
            for (let j = 0; j < 30; j++) {
                const p = point(FINISH, data[i + 8]! + Math.sin(j * 2) * dt * 6, dt * ((j % 7) + 3));
                add(p.x, p.y, p.z, palette[id]!, 4 - dt * 12);
            }
        });
        points.setDrawRange(0, count);
        positions.needsUpdate = colors.needsUpdate = true;
    };
}

export function createRenderer(canvas: HTMLCanvasElement, replay: Replay) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!gl) throw new Error('WebGL 2 초기화 실패');
    const renderer = new T.WebGLRenderer({ canvas, context: gl, antialias: true, alpha: false });
    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera(48, 1, 0.14, 185);
    const course = createCourse(replay.seed);
    scene.background = new T.Color(0x061326);
    scene.fog = new T.FogExp2(0x061326, 0.022);
    scene.add(new T.HemisphereLight(0xeafaff, 0x447cb9, 1.62));
    const key = new T.DirectionalLight(0xfff4e9, 2.25);
    const rim = new T.DirectionalLight(0x61dfff, 2.1);
    key.position.set(8, 19, 10);
    rim.position.set(-13, 6, -16);
    scene.add(key, rim);
    const update = buildScenery(scene, course);
    if (canvas.clientWidth > 600) {
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = T.PCFShadowMap;
        key.castShadow = true;
        key.shadow.mapSize.set(1024, 1024);
        Object.assign(key.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: 0.5, far: 58 });
        key.shadow.camera.updateProjectionMatrix();
        key.shadow.normalBias = 0.045;
        scene.add(key.target);
        scene.traverse((object) => {
            if (!(object instanceof T.Mesh)) return;
            object.receiveShadow = true;
            object.castShadow = object.material instanceof T.MeshPhongMaterial && !object.material.map;
        });
    }
    const drawEffects = effects(scene, replay);
    const sphere = new T.SphereGeometry(BALL, 28, 18);
    const circle = new T.CircleGeometry(BALL, 24);
    const pieces = replay.order.map((_, i) => {
        const marble = new T.Mesh(sphere, marbleMaterial(i));
        const shadow = new T.Mesh(
            circle,
            new T.MeshBasicMaterial({
                color: 0x020714,
                transparent: true,
                opacity: 0.6,
                depthWrite: false,
                side: T.DoubleSide
            })
        );
        scene.add(marble, shadow);
        return { marble, shadow };
    });
    const forward = new T.Vector3(0, 0, 1);
    const screen = new T.Vector3();
    // 화면에 들어오는 현재 층의 코스 폭을 검사해 미니맵의 중계 구간을 구한다.
    const path = Array.from({ length: FINISH + 1 }, (_, s) =>
        [-4, 0, 4].map((lane) => new T.Vector3().copy(point(s, lane, bank(s, lane) + BALL)))
    );
    const frustum = new T.Frustum();
    const projection = new T.Matrix4();
    function bounds(view: View) {
        frustum.setFromProjectionMatrix(
            projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        );
        let from = FINISH,
            to = 0;
        for (let s = view.lower ? BOWL : 0; s <= (view.lower ? FINISH : BOWL); s++) {
            if (!path[s]!.some((p) => frustum.containsPoint(p))) continue;
            from = Math.min(from, s);
            to = s;
        }
        return { from, to };
    }
    let size = 0;
    let lastDraw = 0;
    let ratio = Math.min(1.5, window.devicePixelRatio);
    let slowFrames = 0;
    const lightOffset = new T.Vector3(8, 19, 10);
    function draw(frame: Snapshot, view: View, width: number, height: number) {
        if (gl!.isContextLost()) throw new Error('WebGL 연결 끊김');
        if (size !== width * 10000 + height) {
            size = width * 10000 + height;
            renderer.setPixelRatio(ratio);
            renderer.setSize(width, height, false);
            camera.aspect = width / height;
            camera.updateProjectionMatrix();
        }
        const now = performance.now();
        const delta = now - lastDraw;
        // 출발 대기나 탭 복귀로 생긴 긴 공백을 GPU 부하로 계산하지 않는다.
        slowFrames = delta > 40 && delta < 500 ? slowFrames + 1 : Math.max(0, slowFrames - 1);
        if (ratio > 0.75 && slowFrames >= 10) {
            ratio = Math.max(0.75, ratio * 0.75);
            size = slowFrames = 0;
        }
        lastDraw = now;
        key.target.position.copy(view.aim);
        key.position.copy(key.target.position).add(lightOffset);
        camera.position.copy(view.eye);
        camera.lookAt(view.aim.x, view.aim.y, view.aim.z);
        update(frame.time, frame.tilt, !view.lower);
        for (const ball of frame.balls) {
            const { marble, shadow } = pieces[ball.id]!;
            marble.visible = shadow.visible = ball.opacity > 0 && (ball.deck === 'lower') === view.lower;
            if (!marble.visible) continue;
            marble.position.copy(ball);
            const fade =
                view.spotlight && ball.id !== frame.skill.id && ball.id !== frame.skill.targetId
                    ? clamp((frame.skill.elapsed - 0.05) * 3, 0.08)
                    : 1;
            marble.material.uniforms.fade!.value = ball.opacity * fade;
            marble.quaternion.copy(ball.rotation).normalize();
            const { y, normal } = ground(ball, course, frame.tilt);
            const distance = Math.max(0, ball.y - y - BALL);
            shadow.position.set(ball.x, y + 0.06, ball.z);
            shadow.quaternion.setFromUnitVectors(forward, normal);
            shadow.scale.setScalar(1.06 + distance * 0.15);
            shadow.material.opacity = (0.68 * ball.opacity * fade) / (1 + distance * 0.65);
        }
        drawEffects(frame, view);
        renderer.render(scene, camera);
        const project = (ball: Marble) => {
            screen.copy(ball).applyMatrix4(camera.matrixWorldInverse);
            if (screen.z >= -1) return;
            const radius = (BALL * height * camera.projectionMatrix.elements[5]!) / (-2 * screen.z);
            screen.applyMatrix4(camera.projectionMatrix);
            if (radius < 2.7) return;
            return { x: ((screen.x + 1) * width) / 2, y: ((1 - screen.y) * height) / 2, radius };
        };
        return { project, ...bounds(view) };
    }

    function dispose() {
        const materials = new Set<T.Material>();
        scene.traverse((object) => {
            if (object instanceof T.Mesh || object instanceof T.Points) {
                object.geometry.dispose();
                materials.add(object.material);
            }
        });
        for (const material of materials) {
            if (material instanceof T.MeshPhongMaterial) material.map?.dispose();
            material.dispose();
        }
        key.shadow.dispose();
        renderer.dispose();
        if (!gl!.isContextLost()) renderer.forceContextLoss();
    }
    return { draw, dispose };
}
