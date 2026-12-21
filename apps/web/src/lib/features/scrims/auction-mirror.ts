import lakeUrl from '../../assets/auction/moonlake.webp';
import { openAuctionScreen } from './auction-effects.ts';

const clamp = (t: number) => Math.min(1, Math.max(t, 0));
const tau = Math.PI * 2;
type Point = { x: number; y: number };

// 같은 꼭짓점을 공유하는 파편으로 유리 한 장을 구성한다. 금이 간 모양 그대로 조각이 떨어져 나간다.
function fracture(width: number, height: number, origin: Point, count: number) {
    const angles = Array.from({ length: count }, (_, i) => (tau * (i + Math.random() * 0.65)) / count);
    const rings = [0.074, 0.21, 0.46, 0.86, 1.7].map((radius) =>
        angles.map((angle) => {
            const a = angle + (Math.random() - 0.5) * 0.19;
            const r = radius * (0.78 + Math.random() * 0.42);
            return { x: origin.x + Math.cos(a) * width * r, y: origin.y + Math.sin(a) * height * r };
        })
    );
    function shard(vertices: Point[], ring: number) {
        const path = new Path2D();
        path.moveTo(vertices.at(-1)!.x, vertices.at(-1)!.y);
        let x = 0;
        let y = 0;
        const crack = new Path2D();
        for (const [index, point] of vertices.entries()) {
            const prev = vertices.at(index - 1)!;
            // 같은 변은 어느 쪽에서 그리든 동일하게 꺾인다.
            const dx = point.x - prev.x;
            const dy = point.y - prev.y;
            const wobble = Math.min(Math.hypot(dx, dy) * 0.045, 6);
            const edge = new Path2D();
            edge.moveTo(prev.x, prev.y);
            for (let step = 1; step < 6; step++) {
                const u = prev.x + (dx * step) / 6;
                const v = prev.y + (dy * step) / 6;
                const bend = wobble * Math.sin(u * 0.3 + v * 1.7);
                edge.lineTo(u + bend, v - bend);
                path.lineTo(u + bend, v - bend);
            }
            edge.lineTo(point.x, point.y);
            if (index === 1 || Math.random() < 0.2) crack.addPath(edge);
            path.lineTo(point.x, point.y);
            x += point.x / vertices.length;
            y += point.y / vertices.length;
        }
        path.closePath();
        const angle = Math.atan2(y - origin.y, x - origin.x) + (Math.random() - 0.5) * 0.42;
        const speed = Math.min(width, height) * (0.44 + Math.random() * 0.8);
        return {
            path,
            crack,
            x,
            y,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            spin: (Math.random() - 0.5) * 6,
            flip: (Math.random() * 4 + 2) * (ring === 0 ? 1.7 : 1),
            delay: ring * 82 + Math.random() * 105,
            depth: 0.3 + Math.random() * 1.1
        };
    }
    return rings.flatMap((ring, i) =>
        ring.flatMap((point, j) => {
            const k = (j + 1) % count;
            const next = ring[k]!;
            const inner = rings[i - 1];
            if (!inner) return [shard([origin, point, next], i)];
            const a = inner[j]!;
            const b = inner[k]!;
            if (i === 1 || Math.random() < 0.55) return [shard([a, point, b], i), shard([b, point, next], i)];
            return [shard([a, point, next, b], i)];
        })
    );
}

// 고정된 호수의 반영을 거울 조각의 질감으로도 사용한다. 화면 비율이 달라도 달은 원형을 유지한다.
function mirrorScene(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    lake: HTMLImageElement,
    full: boolean
) {
    const span = Math.min(width, height);
    const source = document.createElement('canvas');
    source.width = Math.round(width);
    source.height = Math.round(height);
    const texture = source.getContext('2d')!;
    const origin = { x: width * 0.5, y: height * (full ? 0.235 : 0.48) };
    const pieces = fracture(width, height, origin, full ? 15 : 9);
    const petals = Array.from({ length: full ? 95 : 28 }, () => ({
        a: Math.random() * tau,
        r: 0.18 + Math.random() * 0.86,
        spin: Math.random() * 6 + 2,
        size: 0.32 + Math.random() * 0.95
    }));
    const flash = ctx.createRadialGradient(0, 0, 0, 0, 0, span * 0.67);
    flash.addColorStop(0, '#ffffff');
    flash.addColorStop(0.2, '#c5edffec');
    flash.addColorStop(0.6, '#a48eff6b');
    flash.addColorStop(1, '#858bfa00');
    const mist = ctx.createLinearGradient(0, height * 0.21, 0, height * 0.64);
    mist.addColorStop(0, 'transparent');
    mist.addColorStop(1, '#0007');
    let loaded = false;
    function prepare() {
        if (loaded || !lake.naturalWidth) return;
        const scale = Math.max(width / lake.naturalWidth, height / lake.naturalHeight);
        const w = lake.naturalWidth * scale,
            h = lake.naturalHeight * scale;
        texture.drawImage(lake, (width - w) / 2, Math.min(0, height * 0.24 - h * 0.225), w, h);
        loaded = true;
    }

    return (time: number, since: number) => {
        prepare();
        const t = Math.max(0, since / 1000);
        ctx.clearRect(0, 0, width, height);
        ctx.save();
        if (full) {
            ctx.globalAlpha = 0.34;
            ctx.fillStyle = '#04061a';
            ctx.fillRect(0, 0, width, height);
            ctx.globalAlpha = 0.14 + 0.7 * clamp(1 - t * 4);
            ctx.drawImage(source, 0, 0);
            ctx.globalCompositeOperation = 'destination-out';
            ctx.fillStyle = mist;
            ctx.fillRect(0, 0, width, height);
            ctx.globalCompositeOperation = 'source-over';
        }
        // 달빛이 닿는 수면에는 파편보다 한 박자 늦게 잔물결이 번진다.
        const waterline = height * (full ? 0.75 : 0.89);
        for (let i = 0; i < 3; i++) {
            const age = t - i * 0.18;
            if (age <= 0 || age > 1.6) continue;
            const radius = width * (1 - Math.exp(-age * 1.2)) * 0.52;
            ctx.globalAlpha = 0.7 * clamp(1 - age / 1.6);
            ctx.strokeStyle = '#e0faff';
            ctx.beginPath();
            ctx.ellipse(width / 2, waterline, radius, radius * 0.11, 0, 0, tau);
            ctx.stroke();
        }
        // 1차 균열을 따라 작은 금이 퍼진 뒤 같은 경계에서 파편이 튀어나온다.
        if (since > -670 && t < 1.45) {
            for (const p of pieces) {
                const breakTime = Math.max(0, t - p.delay / 6300);
                const amount = clamp((since + 670 - p.delay) / 125);
                if (!amount) continue;
                const travel = 1 - Math.exp(-breakTime * 2.2);
                const scale = 1 + p.depth * breakTime * 1.5;
                const angle = breakTime * p.flip;
                const fade = amount * clamp(1.42 - breakTime * (1.12 + p.depth * 0.36)) * (full ? 1 : 0.65);
                ctx.save();
                ctx.translate(p.x + p.vx * travel, p.y + p.vy * travel + height * 0.63 * breakTime ** 2);
                ctx.rotate(p.spin * breakTime);
                ctx.scale(scale * Math.cos(angle), scale);
                ctx.translate(-p.x, -p.y);
                if (t > 0) {
                    ctx.save();
                    ctx.clip(p.path);
                    ctx.globalAlpha = fade * 0.92;
                    ctx.drawImage(source, 0, 0);
                    ctx.globalAlpha = fade * (0.09 + 0.6 * Math.abs(Math.sin(angle)) ** 8);
                    ctx.fillStyle = '#d2ebff';
                    ctx.fill(p.path);
                    ctx.restore();
                }
                if (!t) {
                    ctx.globalAlpha = fade * 0.6;
                    ctx.strokeStyle = '#1d304f';
                    ctx.lineWidth = 2.2;
                    ctx.stroke(p.crack);
                }
                ctx.globalAlpha = fade * 0.88;
                ctx.strokeStyle = '#dffaff';
                ctx.lineWidth = 0.9;
                ctx.stroke(t > 0 ? p.path : p.crack);
                ctx.restore();
            }
        }
        ctx.translate(origin.x, origin.y);
        // 사선이 수면을 가르는 순간에만 한 번 반짝인다.
        const cut = clamp((since + 255) / 210) * clamp(1 - t * 3.3);
        if (cut) {
            ctx.save();
            ctx.rotate(-0.31);
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = cut;
            ctx.scale((width * 2 * Math.sqrt(cut)) / span, 0.018 + 0.06 * cut);
            ctx.fillStyle = flash;
            ctx.fillRect(-span, -span, span * 2, span * 2);
            ctx.fillStyle = 'white';
            ctx.fillRect(-span, -12, span * 2, 24);
            ctx.restore();
        }
        ctx.globalAlpha = clamp(1 - Math.abs(since) / 265);
        ctx.fillStyle = flash;
        ctx.fillRect(-span, -span, span * 2, span * 2);
        // 흩어지는 꽃잎과 빛가루는 초반에는 바깥쪽으로 빠르게, 이후에는 바람을 타고 천천히 내려온다.
        for (const p of petals) {
            const drift = p.a + time * 0.001;
            const radius = p.r * (1 - Math.exp(-t * 3));
            const x = Math.cos(p.a) * width * radius + Math.sin(drift) * span * 0.08;
            const y = Math.sin(p.a) * height * radius + height * 0.144 * t * t;
            const length = Math.max(2, span / 90) * p.size;
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(drift + p.spin * t);
            ctx.globalAlpha = clamp(t * 6) * clamp((2.8 - t) * 1.5);
            ctx.fillStyle = p.size > 0.9 ? '#f6d6ff' : '#c2f3ff';
            ctx.beginPath();
            ctx.ellipse(0, 0, length, Math.abs(Math.cos(drift * p.spin)) * length * 0.48, 0, 0, tau);
            ctx.fill();
            ctx.restore();
        }
        ctx.restore();
    };
}

export function moonlitMirror(
    canvas: HTMLCanvasElement,
    overlay: HTMLCanvasElement | null,
    board: Element | null,
    reveal: number,
    duration: number
) {
    const lake = new Image();
    lake.src = lakeUrl;
    const ctx = canvas.getContext('2d');
    const { width, height } = canvas.getBoundingClientRect();
    const ratio = Math.min(devicePixelRatio, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx?.scale(ratio, ratio);
    const card = ctx && mirrorScene(ctx, width, height, lake, false);
    const screen = overlay && board && openAuctionScreen(overlay, board);
    const draw = screen && mirrorScene(screen.ctx, screen.width, screen.height, lake, true);
    return (time: number) => {
        card?.(time, time - reveal);
        if (screen && draw) {
            draw(time, time - reveal);
            screen.finish(clamp(time / 460) * clamp((duration - 250 - time) / 650), 0.73);
        }
    };
}
