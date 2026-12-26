import type { AuctionTier } from './auction-motion.ts';

const clamp = (n: number) => Math.min(1, Math.max(0, n));

// 전체 화면 연출은 고밀도 화면에서도 한 레이어당 약 200만 화소까지만 그린다.
export function sceneLayer(canvas: HTMLCanvasElement, width: number, height: number) {
    const scale = Math.min(devicePixelRatio, 2, Math.sqrt(2_000_000 / (width * height)));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    ctx?.scale(scale, scale);
    return ctx;
}

export function sceneLight(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    color: string
) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(width, height);
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, color);
    gradient.addColorStop(1, color.slice(0, 7) + '00');
    ctx.fillStyle = gradient;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
}

// 불꽃 한 발의 파편은 처음에만 정한다. 공기 저항으로 감속하고 중력으로 휘는 궤적을 시간으로 계산한다.
function firework(color: string, count: number) {
    // 같은 광원을 중심의 잔광과 파편 끝에 크기만 바꾸어 찍는다.
    const light = document.createElement('canvas');
    light.width = light.height = 64;
    const source = light.getContext('2d')!;
    const glow = source.createRadialGradient(32, 32, 0, 32, 32, 32);
    glow.addColorStop(0, 'white');
    glow.addColorStop(0.12, color);
    glow.addColorStop(1, color + '00');
    source.fillStyle = glow;
    source.fillRect(0, 0, 64, 64);
    const stars = Array.from({ length: count }, (_, i) => {
        const angle = ((i + Math.random() * 0.6) * Math.PI * 2) / count;
        const speed = 0.13 + Math.random() * 0.95;
        return {
            x: Math.cos(angle) * speed,
            y: Math.sin(angle) * speed,
            life: 0.56 + Math.random() * 0.5,
            color: i % 3 ? color : '#fff9dd'
        };
    });
    return (ctx: CanvasRenderingContext2D, x: number, y: number, size: number, age: number) => {
        if (age <= 0 || age >= 1.1) return;
        const distance = (t: number) => size * (1 - Math.exp(-4 * t));
        const past = Math.max(0, age - 0.1);
        const head = distance(age);
        const tail = distance(past);
        ctx.save();
        ctx.translate(x, y);
        ctx.globalAlpha = clamp(1 - age * 1.8);
        ctx.drawImage(light, -size, -size, size * 2, size * 2);
        ctx.drawImage(light, -size, -size * 0.055, size * 2, size * 0.11);
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(0.85, size / 215);
        const tip = Math.max(2, size * 0.04);
        for (const star of stars) {
            if (age > star.life) continue;
            ctx.globalAlpha = clamp((star.life - age) * 1.6);
            ctx.strokeStyle = star.color;
            const px = head * star.x;
            const py = head * star.y + size * 0.48 * age ** 2;
            ctx.beginPath();
            ctx.moveTo(tail * star.x, tail * star.y + size * 0.48 * past ** 2);
            ctx.lineTo(px, py);
            ctx.stroke();
            ctx.drawImage(light, px - tip, py - tip, tip * 2, tip * 2);
            ctx.fillStyle = 'white';
            ctx.fillRect(px - 1, py - 1, 2, 2);
        }
        ctx.restore();
    };
}

// 조명은 상단 트러스에서 시작한다. 불꽃은 무대 양 끝에서 솟구쳤다가 중력에 따라 떨어진다.
export function stadiumLights(
    canvas: HTMLCanvasElement,
    tier: Exclude<AuctionTier, { id: 'legendary' | 'ultra' }>,
    color: string
) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return () => {};
    const { width, height } = canvas.getBoundingClientRect();
    const ratio = Math.min(devicePixelRatio, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.scale(ratio, ratio);
    const lasers = tier.id === 'epic';
    const burst = lasers && firework(color, 38);
    const sparkCount = { common: 0, uncommon: 0, rare: 18, epic: 48 };
    const sparks = Array.from({ length: sparkCount[tier.id] }, () => ({
        delay: Math.random() * 0.28,
        x: Math.random() - 0.5,
        speed: 0.72 + Math.random() * 1.7,
        size: 0.6 + Math.random() * 1.8
    }));
    const flash = ctx.createRadialGradient(
        width / 2,
        height * 0.46,
        0,
        width / 2,
        height * 0.46,
        Math.min(width * 0.48, height * 0.64)
    );
    flash.addColorStop(0, 'white');
    flash.addColorStop(0.45, color);
    flash.addColorStop(1, 'transparent');
    const beam = ctx.createLinearGradient(0, 0, 0, height * 0.45);
    beam.addColorStop(0, color);
    beam.addColorStop(1, 'transparent');

    return (time: number, dt: number) => {
        ctx.clearRect(0, 0, width, height);
        ctx.globalCompositeOperation = 'lighter';
        for (const side of [-1, 1]) {
            ctx.save();
            if (side === -1) {
                ctx.translate(width, 0);
                ctx.scale(-1, 1);
            }
            const count = lasers ? 4 : tier.id === 'common' ? 1 : 2;
            for (let i = 0; i < count; i++) {
                const x = width * (0.05 + i * 0.063);
                const target =
                    width *
                    (lasers
                        ? 0.34 + 0.5 * Math.sin(time / 310 + i * 0.7)
                        : 0.12 + 0.18 * Math.sin(time / 475 + i * 0.56));
                ctx.globalAlpha = 0.25 + 0.32 * clamp(time / tier.reveal);
                ctx.fillStyle = beam;
                ctx.beginPath();
                ctx.moveTo(x, 0);
                ctx.lineTo(target - 2, height);
                ctx.lineTo(target + (lasers ? 5 : 26), height);
                ctx.lineTo(x + (lasers ? 2 : 5), 0);
                ctx.fill();
            }
            if (burst) {
                const size = Math.min(width * 0.26, height * 0.32);
                burst(ctx, width * 0.18, height * 0.16, size, dt + 0.06);
                burst(ctx, width * 0.09, height * 0.32, size * 0.7, dt - 0.19);
            }
            ctx.translate(width * 0.05, height * 0.88);
            ctx.lineWidth = 1;
            for (const p of sparks) {
                const age = dt - p.delay;
                if (age < 0 || age > 0.82) continue;
                const x = (0.18 + p.x * side) * width * age;
                const y = height * (1.68 * age ** 2 - p.speed * age);
                ctx.globalAlpha = 1 - age;
                ctx.strokeStyle = p.size > 1 ? '#f9faff' : color;
                ctx.beginPath();
                ctx.moveTo(x, y);
                ctx.lineTo(x + p.x * 2, y + p.size * (p.speed - 3.36 * age) * 3);
                ctx.stroke();
            }
            ctx.restore();
        }
        ctx.globalAlpha = clamp(1 - Math.abs(dt) * 6) * 0.85;
        ctx.fillStyle = flash;
        ctx.fillRect(0, 0, width, height);
    };
}

// 카드의 잘림 영역 밖에서 그리되 타이머와 입찰 조작부는 계속 보이게 남긴다.
export function openAuctionScreen(canvas: HTMLCanvasElement, board: Element) {
    const ctx = canvas.getContext('2d');
    if (!ctx || !canvas.showPopover) return;
    canvas.showPopover();
    const { width, height } = canvas.getBoundingClientRect();
    // 전체 화면은 고해상도 기기에서도 약 200만 픽셀 안에서 그린다.
    const ratio = Math.min(1, Math.sqrt(2_000_000 / (width * height)));
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.scale(ratio, ratio);
    const keepClear = board.querySelectorAll('[data-lot-card], input, button');
    function finish(fade: number, controlOpacity: number) {
        if (!ctx) return;
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = 'black';
        // 호명 응답 직후 상태 문구가 사라지면 모바일 작업판의 위치도 바뀐다.
        for (const node of keepClear) {
            const rect = node.getBoundingClientRect();
            if (rect.top > height || rect.bottom < 0) continue;
            ctx.globalAlpha = node.hasAttribute('data-lot-card') ? 1 : controlOpacity;
            ctx.beginPath();
            ctx.roundRect(rect.x, rect.y, rect.width, rect.height, 6);
            ctx.fill();
        }
        ctx.restore();
        canvas.style.opacity = String(fade);
    }
    return { ctx, width, height, ratio, finish };
}
