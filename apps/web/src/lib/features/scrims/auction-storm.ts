const tau = 2 * Math.PI;
const clamp = (n: number) => Math.max(0, Math.min(1, n));

// 낙뢰의 중심과 갈래를 한 번만 만든다. 매 프레임 다른 모양이 번쩍이지 않도록 유지한다.
function lightning() {
    const path = new Path2D();
    let offset = 0;
    path.moveTo(0, 0);
    for (let i = 1; i <= 64; i++) {
        const u = i / 64;
        offset = offset * 0.91 + (Math.random() - 0.5) * 0.067;
        const y = offset * Math.sin(u * Math.PI);
        path.lineTo(u, y);
        if (i % 10 === 0) {
            let branch = y;
            const sign = Math.random() < 0.5 ? -1 : 1;
            for (let j = 1; j < 11; j++) {
                branch += (Math.random() - 0.19) * sign * 0.033;
                path.lineTo(u + j * 0.009, branch);
            }
            path.moveTo(u, y);
        }
    }
    return path;
}

// 두 개의 비틀린 단면과 위아래 꼭짓점을 잇고, 회전하면서 관객 쪽을 향하는 면만 그린다.
function basalt(crater: HTMLImageElement) {
    const strip = Math.random() * 0.83;
    const vertices = [
        { x: 0.1, y: -1, z: 0 },
        { x: -0.2, y: 0.97, z: 0.1 }
    ];
    const faces: [number, number, number][] = [];
    for (let i = 0; i < 12; i++) {
        const a = ((i + (i < 6 ? 0 : 0.5)) * tau) / 6;
        const r = 0.7 + Math.random() * 0.42;
        vertices.push({
            x: Math.cos(a) * r,
            z: Math.sin(a) * r,
            y: (i < 6 ? -0.45 : 0.45) + (Math.random() - 0.5) * 0.42
        });
        if (i >= 6) continue;
        const j = i + 2;
        const k = ((i + 1) % 6) + 2;
        faces.push([0, j, k], [j, j + 6, k], [k, j + 6, k + 6], [1, k + 6, j + 6]);
    }
    const points = vertices.map(() => ({ x: 0, y: 0, z: 0 }));
    return (ctx: CanvasRenderingContext2D, angle: number, hot: number) => {
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        for (const [index, v] of vertices.entries()) {
            const point = points[index]!;
            point.x = v.x * c + v.z * s;
            point.y = v.y;
            point.z = v.z * c - v.x * s;
        }
        const shape = new Path2D();
        for (const [i, j, k] of faces) {
            const a = points[i]!,
                b = points[j]!,
                d = points[k]!;
            const nx = (b.y - a.y) * (d.z - a.z) - (b.z - a.z) * (d.y - a.y);
            const ny = (b.z - a.z) * (d.x - a.x) - (b.x - a.x) * (d.z - a.z);
            const nz = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x);
            if (nz <= 0) continue;
            const heat = clamp((ny - nx * 0.5) / Math.hypot(nx, ny, nz)) * hot;
            ctx.fillStyle =
                heat > 0.85 ? '#ff7420' : heat > 0.55 ? '#ab2a12' : ny > 0 ? '#461716' : '#120910';
            const facet = new Path2D();
            facet.moveTo(a.x, a.y);
            facet.lineTo(b.x, b.y);
            facet.lineTo(d.x, d.y);
            facet.closePath();
            ctx.fill(facet);
            ctx.strokeStyle = ctx.fillStyle;
            ctx.stroke(facet);
            shape.addPath(facet);
        }
        if (crater.naturalWidth) {
            ctx.clip(shape);
            ctx.globalAlpha *= 0.68;
            const { naturalWidth: w, naturalHeight: h } = crater;
            ctx.drawImage(crater, w * strip, h * 0.75, w * 0.15, h * 0.25, -1.2, -1.2, 2.4, 2.4);
        }
    };
}

export function meteorStorm(ctx: CanvasRenderingContext2D, w: number, h: number, crater: HTMLImageElement) {
    const span = Math.min(w, h);
    const fragments = Array.from({ length: 46 }, (_, i) => ({
        rock: basalt(crater),
        phase: ((i + Math.random()) / 46) * tau,
        depth: Math.random(),
        size: span * (0.009 + Math.random() ** 2 * 0.055),
        speed: 0.5 + Math.random() * 0.76,
        spin: (Math.random() - 0.5) * 12
    })).sort((a, b) => a.depth - b.depth);
    const bolts = Array.from({ length: 10 }, (_, i) => ({
        path: lightning(),
        edge: i % 2 ? 1 : 0,
        height: Math.random() * 0.77,
        start: i < 6 ? -1.82 + i * 0.2 : 0.06 + (i - 6) * 0.17
    }));

    const tail = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    tail.addColorStop(0, '#ffc56c');
    tail.addColorStop(0.32, '#ff361993');
    tail.addColorStop(1, '#f9280000');
    return (t: number, x: number, y: number, skyX: number, skyY: number) => {
        const pull = clamp((t + 1.1) / 0.66) ** 2;
        const rise = clamp((t + 2.38) / 1.36);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const bolt of bolts) {
            const u = (t - bolt.start) / 0.46;
            if (u < 0 || u > 1) continue;
            const px = t < 0 ? skyX : x;
            const py = t < 0 ? skyY : y;
            const dx = w * bolt.edge - px;
            const dy = h * bolt.height - py;
            const len = Math.hypot(dx, dy);
            ctx.save();
            ctx.translate(px, py);
            ctx.rotate(Math.atan2(dy, dx));
            ctx.scale(len, len);
            const power = clamp(u * 9) * (1 - u);
            for (const size of [16, 5, 1.6]) {
                ctx.globalAlpha = power * Math.min(1, 2.6 / size);
                ctx.strokeStyle = size < 2 ? '#fff6e6' : '#ff2f1b';
                ctx.lineWidth = (size * span) / (len * 760);
                ctx.stroke(bolt.path);
            }
            ctx.restore();
        }
        ctx.restore();

        // 공중에 뜬 암석은 한 점으로 모인다. 충돌할 때는 카메라와의 거리와 중력에 따라 각기 다른 궤도로 튄다.
        const age = Math.max(0, t);
        for (const p of fragments) {
            const orbit = p.phase + rise * 1.52 + pull * 1.94;
            const radius = (0.12 + p.depth * 0.48) * (1 - pull);
            const launch = Math.max(0, age - (1 - p.depth) * 0.12);
            const zoom = 1 / Math.max(0.12, 1 - launch * p.depth * 1.37);
            const distance = zoom * p.speed * (1 - Math.exp(-launch * 2));
            const px = t < 0 ? skyX + Math.cos(orbit) * w * radius : x + Math.cos(p.phase) * w * distance;
            const py =
                t < 0
                    ? skyY +
                      (1 - pull) *
                          h *
                          (0.94 - (0.61 + p.speed * 0.19) * rise + Math.sin(orbit) * radius * 0.61)
                    : y + h * (0.66 * launch ** 2 - (0.18 + Math.abs(Math.sin(p.phase)) * 0.76) * distance);
            const size = p.size * (t < 0 ? (1 - pull) * rise : zoom * clamp(launch * 9));
            if (size < 1 || px < -size || px > w + size || py < -size || py > h + size) continue;
            ctx.save();
            ctx.translate(px, py);
            if (launch > 0 && launch < 0.78) {
                ctx.save();
                ctx.rotate(Math.atan2(y - py - h * launch ** 2, x - px));
                ctx.scale(size * (2.5 + p.speed), size * 0.83);
                ctx.globalCompositeOperation = 'lighter';
                ctx.globalAlpha = clamp(1.36 - launch * 1.84);
                ctx.fillStyle = tail;
                ctx.fillRect(-0.22, -1, 1.22, 2);
                ctx.restore();
            }
            ctx.rotate(p.phase + p.spin * t * 0.47);
            ctx.scale(size, size * (0.75 + p.depth * 0.51));
            ctx.globalAlpha = clamp((1.68 - t) * 2);
            ctx.lineWidth = 0.025;
            p.rock(ctx, t * p.spin, t < 0 ? 0.46 + 0.58 * rise : 1.27 - launch * 0.49);
            ctx.restore();
        }
    };
}
