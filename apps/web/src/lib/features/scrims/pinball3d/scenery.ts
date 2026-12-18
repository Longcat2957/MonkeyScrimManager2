import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
    BOWL,
    BRIDGE,
    DRAIN,
    FINISH,
    TRAP_RADIUS,
    RADIUS,
    SPRINT_END,
    TURN,
    UPPER_RELEASE,
    WIDTH,
    axis,
    RELEASE,
    RIM,
    bank,
    gateHeight,
    hub,
    orientation,
    point,
    rotorAngle,
    type Course,
    type Point,
    type Surface
} from './course.ts';

const cyan = 0x48f6ff;
const gold = 0xffb636;
const ink = 0x101e30;
const steel = 0x456278;
const up = new T.Vector3(0, 1, 0);

// 레일 전구를 한 번에 그린다. 광원마다 별도 후처리 패스를 만들지 않는다.
function glow(points: Point[], color: number, diameter: number, opacity: number) {
    const dots = new T.BufferGeometry().setFromPoints(points.map((p) => new T.Vector3().copy(p)));
    return new T.Points(
        dots,
        new T.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            blending: T.AdditiveBlending,
            uniforms: {
                tint: { value: new T.Color(color) },
                diameter: { value: diameter },
                alpha: { value: opacity }
            },
            vertexShader: `
            uniform float diameter;
            void main() {
                vec4 v = modelViewMatrix * vec4(position,1.);
                gl_Position = projectionMatrix*v;
                gl_PointSize = min(150.,diameter/max(1.,-v.z));
            }
        `,
            fragmentShader: `
            uniform vec3 tint;
            uniform float alpha;
            void main() {
                float d = max(0.,1.-length(2.*gl_PointCoord-1.));
                gl_FragColor = vec4(tint,alpha*d*d*d);
            }
        `
        })
    );
}

function roadTexture(style: 'lane' | 'bowl' | 'ramp', repeat: number) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1024;
    const ctx = canvas.getContext('2d')!;
    const base = ctx.createLinearGradient(0, 0, 1024, 0);
    base.addColorStop(0, '#162339');
    base.addColorStop(0.18, '#355064');
    base.addColorStop(0.52, '#243951');
    base.addColorStop(0.85, '#374e61');
    base.addColorStop(1, '#162339');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 1024, 1024);
    for (let y = 0; y < 1024; y += 4) {
        ctx.fillStyle = y % 16 === 0 ? '#95c9df11' : '#0007140c';
        ctx.fillRect(0, y, 1024, 1);
    }
    for (let x = 0; x <= 1024; x += 256) {
        ctx.fillStyle = '#06112590';
        ctx.fillRect(x - 2, 0, 4, 1024);
        ctx.fillRect(0, x - 2, 1024, 4);
        ctx.fillStyle = '#8ebfca60';
        ctx.fillRect(x + 2, 0, 2, 1024);
        ctx.fillRect(0, x + 2, 1024, 2);
        for (let y = 0; y < 1024; y += 256) {
            ctx.fillRect(x + 9, y + 9, 5, 5);
            ctx.fillRect(x - 14, y - 14, 5, 5);
        }
    }
    for (const side of [0, 1]) {
        ctx.save();
        if (side) {
            ctx.translate(1024, 0);
            ctx.scale(-1, 1);
        }
        ctx.fillStyle = '#091831';
        ctx.fillRect(0, 0, 75, 1024);
        ctx.fillStyle = style === 'ramp' ? '#ffb636' : '#51edff';
        ctx.fillRect(68, 0, 5, 1024);
        for (let y = 0; y < 1024; y += 64) {
            ctx.beginPath();
            ctx.moveTo(10, y);
            ctx.lineTo(50, y - 25);
            ctx.lineTo(50, y - 9);
            ctx.lineTo(10, y + 16);
            ctx.fill();
        }
        if (style !== 'ramp') {
            ctx.fillStyle = '#b7f1ff80';
            for (let y = 0; y < 1024; y += 128) ctx.fillRect(195, y, 4, 52);
        }
        ctx.restore();
    }
    for (let y = 140; y <= 900; y += style === 'ramp' ? 230 : 620) {
        const size = style === 'ramp' ? 325 : 64;
        ctx.lineWidth = style === 'ramp' ? 55 : 14;
        ctx.strokeStyle = style === 'ramp' ? '#ffcf53' : '#82dcfb78';
        ctx.beginPath();
        ctx.moveTo(512 - size, y + size * 0.46);
        ctx.lineTo(512, y);
        ctx.lineTo(512 + size, y + size * 0.46);
        ctx.stroke();
    }
    const map = new T.CanvasTexture(canvas);
    map.colorSpace = T.SRGBColorSpace;
    map.wrapT = map.wrapS = T.RepeatWrapping;
    map.anisotropy = 4;
    if (style === 'bowl') map.repeat.x = repeat;
    else map.repeat.y = repeat;
    return map;
}

function geometry(surface: Surface) {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(surface.positions, 3));
    g.setAttribute('uv', new T.BufferAttribute(surface.uv, 2));
    g.setIndex(new T.BufferAttribute(surface.indices, 1));
    g.computeVertexNormals();
    return g;
}

function lit(color: number) {
    return new T.MeshPhongMaterial({ color, specular: 0x587586, shininess: 42 });
}

function luminous(color: number) {
    return new T.MeshBasicMaterial({ color });
}

// 고정 부품은 재질별로 합쳐 레일·리벳 수와 관계없이 한 번씩 그린다.
class Assembly {
    group = new T.Group();
    private parts = new Map<T.Material, T.BufferGeometry[]>();

    add(g: T.BufferGeometry, material: T.Material, at: Point, q?: ReturnType<typeof orientation>) {
        if (q) g.applyQuaternion(new T.Quaternion().copy(q));
        g.translate(at.x, at.y, at.z);
        if (!this.parts.has(material)) this.parts.set(material, []);
        this.parts.get(material)!.push(g);
    }
    beam(a: Point, b: Point, w: number, h: number, mat: T.Material) {
        const from = new T.Vector3().copy(a);
        const to = new T.Vector3().copy(b);
        const rotation = new T.Quaternion().setFromUnitVectors(
            new T.Vector3(0, 0, 1),
            to.clone().sub(from).normalize()
        );
        this.add(new T.BoxGeometry(w, h, from.distanceTo(to) + 0.025), mat, from.lerp(to, 0.5), rotation);
    }
    finish() {
        for (const [material, geometries] of this.parts) {
            this.group.add(new T.Mesh(mergeGeometries(geometries), material));
            geometries.forEach((g) => g.dispose());
        }
        this.parts.clear();
        return this.group;
    }
}

function road(surface: Surface, style: 'lane' | 'bowl' | 'ramp', repeat: number) {
    return new T.Mesh(
        geometry(surface),
        new T.MeshPhongMaterial({
            map: roadTexture(style, repeat),
            shininess: 50,
            specular: 0x3b4757,
            side: T.DoubleSide
        })
    );
}

function hoop(radius: number, width: number) {
    return new T.TorusGeometry(radius, width, 6, 80).rotateX(Math.PI / 2);
}

// 트랙과 같은 정점에 싱크홀의 소용돌이, 감속장의 역방향 화살표, 지뢰의 폭발 무늬를 그린다.
function trapSurface(
    deck: Course['decks'][number],
    floor: T.BufferGeometry,
    traps: Course['traps'],
    time: T.Uniform<number>
) {
    const code = { sinkhole: 0, brake: 1, blast: 2 };
    const pads = traps.map((trap) => new T.Vector3(trap.lane, trap.s, code[trap.kind]));
    return new T.Mesh(
        floor,
        new T.ShaderMaterial({
            uniforms: {
                time,
                pads: { value: pads },
                size: { value: new T.Vector2(WIDTH, deck.end - deck.start) },
                origin: { value: new T.Vector2(-WIDTH / 2, deck.start) },
                radius: { value: TRAP_RADIUS }
            },
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
            side: T.DoubleSide,
            vertexShader: `
            uniform vec2 origin, size;
            varying vec2 track;
            void main() {
                track = origin + uv * size;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
            }
        `,
            fragmentShader: `
            uniform float time, radius;
            uniform vec3 pads[2];
            varying vec2 track;
            void main() {
                vec3 pad = abs(track.y-pads[0].y) < radius ? pads[0] : pads[1];
                vec2 xy = (track - pad.xy) / radius;
                float r = length(xy);
                if (r > 1.) discard;
                float theta = atan(xy.y,xy.x);
                float rim = exp(-65.*abs(.96-r));
                vec3 color;
                if (pad.z < .5) {
                    float spiral = .5 + .5 * sin(3.*theta + 17.*r + time*10.);
                    color = mix(vec3(.004,.001,.016), vec3(.38,.028,1.), pow(spiral,3.) * smoothstep(.24,.87,r));
                    color += vec3(1.,.25,.88) * (.5 + .5*spiral) * exp(-50.*abs(.62-r));
                    color += vec3(.83,.29,1.) * smoothstep(.82,.92,r) * step(.1,sin(theta*10.-time*2.));
                    color += vec3(.9,.32,1.) * rim;
                } else if (pad.z < 1.5) {
                    float stripe = cos((xy.y - abs(xy.x)*.65)*15. + time*6.);
                    float arrows = smoothstep(.28,.66,stripe) * (1.-smoothstep(.65,.76,r));
                    color = vec3(.003,.036,.22) + vec3(.16,.65,1.) * (arrows + rim);
                    color += vec3(.08,.23,.95) * step(.8,r) * step(.0,cos(16.*theta));
                } else {
                    float star = .25 + .42*pow(.5+.5*cos(theta*8.),3.);
                    float pulse = .5+.5*sin(9.*time);
                    color = vec3(.26,.004,.014) + vec3(1.,.15,.05) * (rim + exp(-45.*abs(.76-r)));
                    color += vec3(1.,.46,.11) * (1.-smoothstep(star,star+.045,r)) * (.65+pulse);
                }
                gl_FragColor = vec4(color,1.);
                #include <colorspace_fragment>
            }
        `
        })
    );
}

export function buildScenery(scene: T.Scene, course: Course) {
    const dark = lit(ink),
        silver = lit(steel),
        ice = luminous(cyan),
        amber = luminous(gold);
    const white = luminous(0xf5ffff),
        blue = luminous(0x1484bc),
        copper = lit(0xc26818);
    const top = new T.Group(),
        bottom = new T.Group(),
        basin = new T.Group();
    scene.add(top, bottom, basin);
    const retract = [new Assembly(), new Assembly()];
    const trapTime = new T.Uniform(0);
    for (const deck of course.decks) {
        const layer = deck.lower ? bottom : top;
        const rails = new Assembly();
        const bulbs: Point[] = [];
        const at = (s: number, x: number, y: number) => point(s, x, bank(s, x) + y, deck.lower);
        const floor = road(deck.floor, 'lane', (deck.end - deck.start) / 12);
        layer.add(floor);
        if (deck.lower) {
            layer.add(trapSurface(deck, floor.geometry, course.traps, trapTime));
            for (let s = TURN + 2; s < SPRINT_END - 6; s += 4) {
                for (const side of [-1, 1]) {
                    const tip = at(s + 1, side * 3.1, 0.04);
                    for (const x of [2.3, 3.9]) rails.beam(at(s, side * x, 0.04), tip, 0.15, 0.04, ice);
                    rails.beam(at(s, side * 5.25, 0.05), at(s + 2.9, side * 5.25, 0.05), 0.12, 0.06, white);
                }
            }
        }
        for (const side of [-1, 1]) {
            const x = side * 6;
            for (let s = deck.start; s < deck.end; s += 2) {
                const end = Math.min(s + 2, deck.end);
                rails.beam(at(s, x, -0.34), at(end, x, -0.34), 0.6, 1.14, dark);
                rails.beam(at(s, x, 0.26), at(end, x, 0.26), 0.36, 0.12, silver);
                rails.beam(at(s, x, 0.42), at(end, x, 0.42), 0.16, 0.13, ice);
                if (s < TURN || side === -1) rails.beam(at(s, x, 0.88), at(end, x, 0.88), 0.19, 0.18, silver);
                bulbs.push(at(s, x - side * 0.15, 0.52));
                rails.beam(at(s, x + side * 0.26, -0.58), at(end, x + side * 0.26, -0.58), 0.08, 0.12, blue);
                if ((s - deck.start) % 4 === 0 && (s < TURN || side === -1)) {
                    rails.add(new T.BoxGeometry(0.55, 1.55, 0.49), dark, at(s, x, 0.32), orientation(s));
                    rails.add(
                        new T.BoxGeometry(0.56, 0.17, 0.5),
                        s > FINISH - 20 ? amber : white,
                        at(s, x, 1.12),
                        orientation(s)
                    );
                }
            }
        }
        for (let s = deck.start; s < deck.end; s += 8) {
            rails.add(
                new T.BoxGeometry(13.5, 0.55, 0.65),
                silver,
                point(s, 0, -1.12, deck.lower),
                orientation(s)
            );
            for (const side of [-1, 1]) {
                const from = point(s, side * 6, -1.35, deck.lower);
                rails.beam(from, point(s, side * 3, -4.5, deck.lower), 0.55, 0.45, dark);
            }
        }
        layer.add(rails.finish(), glow(bulbs, cyan, 1050, 0.54));
    }
    for (const ramp of course.ramps) {
        const layer = ramp.start > BOWL ? bottom : top;
        layer.add(road(ramp.floor, 'ramp', 1));
        const sides = new Assembly();
        for (const wall of ramp.walls) sides.add(geometry(wall), dark, { x: 0, y: 0, z: 0 });
        for (const side of [-1, 1]) {
            const x = ramp.lane + (ramp.width / 2) * side;
            const edge = (v: number) => {
                const s = ramp.start + (ramp.end - ramp.start) * v;
                return point(s, x, bank(s, x) + ramp.lift(v));
            };
            for (let i = 0; i < 14; i++) sides.beam(edge(i / 14), edge((i + 1) / 14), 0.1, 0.12, amber);
            sides.beam(edge(1), point(ramp.end, x, bank(ramp.end, x)), 0.24, 0.2, silver);
        }
        layer.add(sides.finish());
    }
    basin.add(road(course.bowl, 'bowl', 5));
    const rings = new Assembly();
    for (const r of [DRAIN, RIM]) {
        const y = hub.y + 0.62 * r + 0.13 * Math.max(r - 8, 0) ** 2;
        rings.add(hoop(r, 0.27), dark, { ...hub, y });
        rings.add(hoop(r, 0.12), r === RIM ? ice : amber, { ...hub, y: y + 0.25 });
        rings.add(hoop(r, 0.08), blue, { ...hub, y: y - 0.31 });
    }
    for (let i = 0; i < 3; i++)
        rings.add(hoop(DRAIN, 0.09), i === 2 ? amber : silver, { ...hub, y: hub.y - i });
    basin.add(rings.finish());

    for (const pin of course.pins) {
        const assembly = retract[pin.s > BOWL ? 1 : 0]!;
        const center = point(pin.s, pin.lane, bank(pin.s, pin.lane) + 0.52);
        const q = orientation(pin.s);
        const axis = up.clone().applyQuaternion(new T.Quaternion().copy(q));
        function drum(radius: number, y: number, h: number, material: T.Material) {
            assembly.add(
                new T.CylinderGeometry(radius, radius, h, 24),
                material,
                new T.Vector3().copy(center).addScaledVector(axis, y),
                q
            );
        }
        drum(pin.radius, 0, 1.72, dark);
        drum(pin.radius + 0.015, 0.16, 0.4, copper);
        drum(pin.radius + 0.03, 0.4, 0.13, amber);
        drum(pin.radius * 0.93, 0.855, 0.04, amber);
        drum(pin.radius * 0.77, 0.9, 0.07, silver);
        drum(pin.radius * 0.52, 0.96, 0.09, dark);
        drum(pin.radius * 0.31, 1.02, 0.05, white);
    }
    top.add(retract[0]!.finish());
    bottom.add(retract[1]!.finish());
    const rotors = course.rotors.map((r) => {
        const rotor = new Assembly();
        rotor.add(new T.BoxGeometry(2 * r.radius + 0.2, 1.38, 0.56), dark, { x: 0, y: 0, z: 0 });
        rotor.add(new T.BoxGeometry(2 * r.radius, 0.45, 0.59), amber, { x: 0, y: 0, z: 0 });
        rotor.add(new T.BoxGeometry(2 * r.radius, 0.05, 0.27), white, { x: 0, y: 0.7, z: 0 });
        for (const side of [-1, 1])
            rotor.add(new T.BoxGeometry(0.31, 1.43, 0.62), copper, { x: side * r.radius, y: 0, z: 0 });
        rotor.add(new T.CylinderGeometry(0.48, 0.48, 1.8, 12), silver, { x: 0, y: 0.12, z: 0 });
        rotor.add(new T.CylinderGeometry(0.34, 0.34, 0.1, 12), ice, { x: 0, y: 1.04, z: 0 });
        const group = rotor.finish();
        group.position.copy(point(r.s, r.lane, 0.64 + bank(r.s, r.lane)));
        (r.s > BOWL ? bottom : top).add(group);
        return group;
    });
    const bridge = new Assembly();
    bridge.add(new T.BoxGeometry(6.8, 0.17, 8.1), silver, { x: 0, y: 0, z: 0 });
    for (const side of [-1, 1]) {
        bridge.add(new T.BoxGeometry(0.14, 0.2, 8.1), amber, { x: side * 3.32, y: 0, z: 0 });
        for (let i = 0; i < 8; i++)
            bridge.add(new T.BoxGeometry(1.55, 0.2, 0.11), dark, { x: side * 2.42, y: 0, z: i - 3.5 });
    }
    bridge.group.position.copy(point(BRIDGE, 0, 0.36));
    top.add(bridge.finish());
    const doors = course.gates.map((g) => {
        const door = new Assembly();
        door.add(new T.BoxGeometry(3.8, 3, 0.48), dark, { x: 0, y: 0, z: 0 });
        door.add(new T.BoxGeometry(3.75, 0.12, 0.5), amber, { x: 0, y: 1.45, z: 0 });
        for (let i = -2; i <= 2; i++)
            door.add(new T.BoxGeometry(0.31, 0.85, 0.49).rotateZ(-0.4), copper, {
                x: i * 0.68,
                y: 0.8,
                z: 0
            });
        door.group.quaternion.copy(orientation(g.s));
        bottom.add(door.finish());
        return door.group;
    });
    const line = new Assembly();
    for (let col = 0; col < 24; col++) {
        for (let row = 0; row < 3; row++)
            line.add(
                new T.BoxGeometry(0.501, 0.035, 0.51),
                (row + col) % 2 ? white : dark,
                point(FINISH + (row + 0.5) * 0.48, (col - 11.5) * 0.5, 0.02),
                orientation(FINISH)
            );
    }
    line.add(new T.BoxGeometry(12, 0.05, 0.13), amber, point(FINISH, 0, 0.05), orientation(FINISH));
    for (const side of [-1, 1]) {
        line.add(
            new T.BoxGeometry(0.58, side === 1 ? 2.1 : 4.3, 0.6),
            dark,
            point(FINISH, side * 6.16, side === 1 ? 0.2 : 1.5)
        );
        line.add(
            new T.BoxGeometry(0.25, side === 1 ? 1.2 : 3.8, 0.27),
            amber,
            point(FINISH, side * 5.84, side === 1 ? 0.6 : 1.65)
        );
    }
    bottom.add(line.finish());

    // 직선 구간과 결승 중계 카메라 앞에는 배경 건물을 세우지 않는다.
    const { sin, cos } = axis(TURN);
    function blocksTrack(x: number, z: number) {
        return x * cos - z * sin > 0 && Math.abs(x * sin + z * cos - RADIUS) < 22;
    }
    const city = new Assembly();
    const windows: Point[] = [];
    for (let i = 0; i < 80; i++) {
        const angle = i * 2.4;
        const radius = 45 + ((i * 41) % 40);
        const x = Math.sin(angle) * radius;
        const z = Math.cos(angle) * radius;
        if (blocksTrack(x, z)) continue;
        const y = -92 - (i % 11);
        const height = 18 + ((i * 17) % 34);
        city.add(new T.CylinderGeometry(1.5, 3, height, 6), silver, { x, y, z });
        for (let j = 0; j < 5; j++) {
            city.add(new T.CylinderGeometry(1.68 + j * 0.11, 1.68 + j * 0.11, 0.14, 6), blue, {
                x,
                y: y + height / 2 - j * 1.3,
                z
            });
            windows.push({ x, y: y + height / 2 - j * 1.3, z });
        }
    }
    city.add(new T.CylinderGeometry(9, 9, 140, 24), dark, { x: 0, y: -37, z: 0 });
    for (let i = 0; i < 20; i++) {
        const a = (i * Math.PI) / 10;
        const x = Math.cos(a),
            z = Math.sin(a);
        city.add(new T.BoxGeometry(0.65, 121, 0.65), i % 3 ? blue : ice, { x: x * 9, y: -37, z: z * 9 });
        const height = 40 + ((i * 79) % 84);
        const tower = { x: x * (59 + (i % 4) * 8), y: -108 + height / 2, z: z * (59 + (i % 4) * 8) };
        if (blocksTrack(tower.x, tower.z)) continue;
        city.add(new T.BoxGeometry(8, height, 9), dark, tower);
        city.add(new T.BoxGeometry(8.05, 0.45, 9.05), i % 4 ? blue : amber, {
            ...tower,
            y: tower.y + height / 2 - 2
        });
        city.add(new T.BoxGeometry(0.3, height, 0.3), blue, { ...tower, x: tower.x - 3, z: tower.z + 4.5 });
    }
    for (let y = -98; y < 26; y += 8) {
        city.add(hoop(10, 1.3), silver, { x: 0, y, z: 0 });
        city.add(hoop(10.7, 0.16), ice, { x: 0, y: y + 1.13, z: 0 });
        city.add(hoop(12.5, 0.07), blue, { x: 0, y: y - 0.4, z: 0 });
    }
    const dust = Array.from({ length: 2600 }, (_, i) => ({
        x: Math.cos(i * 2.31) * (18 + (i % 60)),
        y: 22 - ((i * 79) % 151),
        z: Math.sin(i * 2.31) * (18 + (i % 60))
    }));
    const air = glow(dust, 0x7de5ff, 165, 0.8);
    scene.add(city.finish(), air, glow(windows, cyan, 1250, 0.44));
    const upperParts = [retract[0]!.group, bridge.group];
    const lowerParts = [retract[1]!.group, ...doors];
    course.rotors.forEach((r, i) => (r.s < BOWL ? upperParts : lowerParts).push(rotors[i]!));
    return (time: number, tilt: number, upper: boolean) => {
        top.visible = upper;
        basin.visible = upper;
        air.rotation.y = time * 0.009;
        trapTime.value = time;
        for (const part of upperParts) part.visible = time < UPPER_RELEASE;
        for (const part of lowerParts) part.visible = time < RELEASE;
        bridge.group.quaternion.copy(orientation(BRIDGE, 0, tilt));
        course.rotors.forEach((r, i) => rotors[i]!.quaternion.copy(orientation(r.s, rotorAngle(r, time))));
        course.gates.forEach((g, i) =>
            doors[i]!.position.copy(point(g.s, g.lane, bank(g.s, g.lane) - 1.5 + gateHeight(g, time)))
        );
    };
}
