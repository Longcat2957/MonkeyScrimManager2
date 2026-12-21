import stadiumUrl from '../../assets/auction/stadium.webp';
import gatesUrl from '../../assets/auction/gates.webp';
import craterUrl from '../../assets/auction/crater.webp';
import meteorUrl from '../../assets/auction/meteor.webp';
import { openAuctionScreen } from './auction-effects.ts';
import { gildedWings } from './auction-wings.ts';
import { meteorStorm } from './auction-storm.ts';
import type { AuctionTier } from './auction-motion.ts';

type ArenaTier = Extract<AuctionTier, { id: 'legendary' | 'ultra' }>;
type Surface = { ctx: CanvasRenderingContext2D; width: number; height: number };
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const tau = Math.PI * 2;

function texture(url: string) {
    const image = new Image();
    image.src = url;
    return image;
}

// 가느다란 빛줄기와 넓은 잔광은 같은 광원을 다른 비율로 투영한다.
function light(ctx: CanvasRenderingContext2D, color: string) {
    const sprite = document.createElement('canvas');
    sprite.width = sprite.height = 192;
    const source = sprite.getContext('2d')!;
    const gradient = source.createRadialGradient(96, 96, 0, 96, 96, 96);
    gradient.addColorStop(0, 'white');
    gradient.addColorStop(0.14, '#fff1c1');
    gradient.addColorStop(0.42, color + 'a0');
    gradient.addColorStop(1, color + '00');
    source.fillStyle = gradient;
    source.fillRect(0, 0, 192, 192);
    return (x: number, y: number, rx: number, ry: number, alpha: number) => {
        if (alpha <= 0) return;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = clamp(alpha);
        ctx.drawImage(sprite, x - rx, y - ry, rx * 2, ry * 2);
        ctx.restore();
    };
}

function goldenGates({ ctx, width: w, height: h }: Surface) {
    const gates = texture(gatesUrl);
    const stadium = texture(stadiumUrl);
    const shine = light(ctx, '#ff970c');
    const wings = gildedWings(ctx, w, h);
    const span = Math.min(w, h);
    const foil = Array.from({ length: 135 }, () => ({
        side: Math.random() < 0.5 ? -1 : 1,
        speed: 0.6 + Math.random() * 0.72,
        drift: Math.random(),
        spin: Math.random() * tau,
        size: (0.006 + Math.random() * 0.009) * span
    }));
    return (t: number, x: number, y: number) => {
        const open = 1 - (1 - clamp(t / 0.49)) ** 3;
        const close = clamp((t + 1.42) / 0.52);
        const charge = clamp((t + 0.9) / 0.84);
        const recoil = Math.sin(clamp((t + 0.9) / 0.14) * Math.PI) * 0.014;
        const gap = w * (0.5 * (1 - close ** 2) + 0.56 * open + recoil);
        const center = w / 2;
        ctx.fillStyle = '#0f0702';
        ctx.fillRect(0, 0, w, h);
        if (stadium.naturalWidth && gap > 0) {
            ctx.globalAlpha = Math.max(clamp((-t - 0.83) * 2.4), open);
            ctx.drawImage(stadium, 0, 0, w, h);
            ctx.globalCompositeOperation = 'multiply';
            ctx.fillStyle = '#ffae4e';
            ctx.fillRect(0, 0, w, h);
            ctx.globalCompositeOperation = 'source-over';
        }
        // 조명은 바깥쪽부터 차례로 꺼지고 문틈의 광량만 커진다.
        for (let i = 0; i < 8; i++) {
            const intensity = clamp((-t - 0.84) * 5 - (i % 4) * 0.76);
            shine((i < 4 ? 0.045 : 0.955) * w, ((i % 4) + 1) * h * 0.1, span * 0.26, span * 0.18, intensity);
        }
        const panelWidth = Math.max(w / 2, h * 0.54);
        if (gates.naturalWidth && close > 0 && gap < w / 2) {
            const half = gates.naturalWidth / 2;
            ctx.globalAlpha = 0.95 - open * 0.35;
            ctx.drawImage(
                gates,
                0,
                0,
                half,
                gates.naturalHeight,
                center - gap - panelWidth,
                0,
                panelWidth,
                h
            );
            ctx.drawImage(gates, half, 0, half, gates.naturalHeight, center + gap, 0, panelWidth, h);
        }
        ctx.globalAlpha = 1;
        // 두 문이 닿을 때 금빛 불티가 튀고 나선형 궤적이 문 한가운데로 수렴한다.
        const latch = t + 0.9;
        if (latch >= 0 && t < 0.18) {
            const focus = 1 - clamp(charge ** 2);
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            for (const p of foil) {
                const r = (0.05 + p.drift * 0.48) * focus;
                const a = p.spin + latch * 8;
                const arc = Math.cos(a) * r;
                const dy = Math.sin(a) * r * 0.68 + (p.speed - 0.96) * focus;
                ctx.globalAlpha = clamp(latch * 9) * (0.5 + 0.48 * Math.sin(a));
                ctx.strokeStyle = p.side > 0 ? '#ffaf15' : '#fff4b8';
                ctx.lineWidth = Math.max(1, p.size * 0.19);
                ctx.beginPath();
                ctx.moveTo(center + arc * w, h * (0.46 + dy));
                ctx.lineTo(center + (arc + Math.sin(a) * r * 0.1) * w, h * (0.46 + dy - arc * 0.06));
                ctx.stroke();
            }
            // 두 갈래의 빛이 문양을 감싸며 위아래에서 한 점으로 모인다.
            for (const side of [-1, 1]) {
                for (let i = 0; i < 46; i++) {
                    const u = clamp((latch - i * 0.009) / 0.84);
                    if (!u) continue;
                    const r = 1 - u;
                    const px = center + side * w * Math.sin(8.2 * u) * 0.54 * r;
                    const py = h * (0.46 + side * r * 0.63);
                    const brightness = (1 - i / 46) * clamp(-t * 8);
                    shine(px, py, span * 0.086, span * 0.086, brightness * 0.25);
                    if (i === 0) {
                        shine(px, py, span * 0.32, span * 0.045, brightness);
                        ctx.beginPath();
                    }
                    ctx.lineTo(px, py);
                    ctx.lineWidth = span * 0.006 * brightness;
                    ctx.globalAlpha = brightness;
                    ctx.strokeStyle = '#ffe190';
                    ctx.stroke();
                    ctx.beginPath();
                    ctx.moveTo(px, py);
                }
            }
            ctx.restore();
            shine(center, h * 0.46, w * 0.78, h * 0.125, 1 - latch * 3.5);
        }
        const flare = clamp(1 - Math.abs(t - 0.08) * 2.3);
        shine(center, h * 0.46, span * (0.028 + charge ** 4 * 0.21 + open), h, charge * (1 - open));
        shine(center, h * 0.46, w, h * 0.05, flare);
        shine(x, y, span * (0.28 + flare), h * 0.82, clamp(t * 12) * (0.48 + flare * 0.6));
        if (t <= 0) return;
        wings(t, x, y);
        // 두 불기둥은 입구 양옆에서 분사한다. 금박은 공기 저항으로 감속한 뒤 낙하한다.
        for (const side of [-1, 1]) {
            const heat = clamp((t - 0.35) * 7) * clamp((1.32 - t) * 1.8);
            if (heat === 0) break;
            const base = w * (0.5 + side * 0.405);
            shine(base, h * 0.86, span * 0.36, h * 0.45, heat);
            shine(base, h * 0.86, span * 0.055, h * 0.62 * heat, heat);
            ctx.save();
            ctx.translate(base, h * 0.89);
            ctx.globalCompositeOperation = 'lighter';
            for (const p of foil) {
                const age = (t * p.speed * 2 + p.spin) % 1;
                const dx = (p.drift - 0.5) * span * 0.19;
                const dy = -h * (0.4 + p.speed * 0.27) * heat;
                const length = age * (1 - age * 0.27);
                ctx.lineWidth = Math.max(0.8, p.size * 0.18);
                ctx.strokeStyle = p.side === side ? '#ffae13' : '#fff6c4';
                ctx.globalAlpha = (1 - age ** 2) * heat;
                ctx.beginPath();
                ctx.moveTo(dx * age, dy * length);
                ctx.lineTo(dx * (age - 0.04), dy * (length - 0.085 * (1 - age)));
                ctx.stroke();
            }
            ctx.restore();
        }
        for (const p of foil) {
            const age = Math.max(0, t - 0.24) * p.speed;
            const drift = (1 - Math.exp(-age * 3)) * p.drift;
            const px = w * (0.5 + p.side * (0.44 - drift * 0.57));
            const py = h * (0.92 - age * (1.2 + p.speed) + 1.46 * age ** 2);
            const spin = p.spin + age * 11;
            ctx.globalAlpha = clamp(age * 12);
            ctx.strokeStyle = Math.cos(spin) > 0 ? '#fff6bc' : '#ffac1f';
            ctx.lineWidth = p.size * (0.08 + Math.abs(Math.cos(spin)) * 0.47);
            ctx.beginPath();
            ctx.moveTo(px, py);
            ctx.lineTo(px + p.size * Math.cos(spin), py + p.size * Math.sin(spin));
            ctx.stroke();
        }
    };
}

function orbitalStrike({ ctx, width: w, height: h }: Surface) {
    const crater = texture(craterUrl);
    const meteor = texture(meteorUrl);
    const glow = light(ctx, '#fc1a0b');
    const storm = meteorStorm(ctx, w, h, crater);
    const start = w * 0.56;
    const skyY = h * 0.17;
    const span = Math.min(w, h);
    const cinders = Array.from({ length: 180 }, () => ({
        x: Math.random(),
        y: Math.random(),
        angle: Math.random() * tau,
        velocity: 0.25 + Math.random() * 0.85,
        size: (0.002 + Math.random() * 0.006) * span
    }));
    const dust = cinders.slice(0, 32);
    const smoke = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    smoke.addColorStop(0, '#271418');
    smoke.addColorStop(0.54, '#672122aa');
    smoke.addColorStop(1, '#c9351300');
    const shock = ctx.createRadialGradient(0, 0, 0.78, 0, 0, 1.06);
    shock.addColorStop(0, '#fb220000');
    shock.addColorStop(0.64, '#ff351957');
    shock.addColorStop(0.75, '#ff826a9f');
    shock.addColorStop(0.78, '#ffdcba');
    shock.addColorStop(0.82, '#ff3b1399');
    shock.addColorStop(1, '#ff1f0000');

    return (t: number, x: number, y: number) => {
        const fall = clamp(1 + t * 2);
        const age = Math.max(0, t);
        const width = Math.max(w, h * 1.02, x * 2, (w - x) * 2);
        const wave = Math.max(w, h * 0.96) * (1 - Math.exp(-age * 3.8));
        ctx.fillStyle = '#090406';
        ctx.fillRect(0, 0, w, h);
        const jolt = age > 0 ? 16 * Math.exp(-age * 8) : 0;
        ctx.translate(Math.sin(age * 96) * jolt, Math.sin(age * 135) * jolt);
        // 착탄점은 카드 하단이다. 용암은 충격파가 지난 지면에만 드러난다.
        if (crater.naturalWidth) {
            const horizon = Math.round(crater.naturalHeight * 0.7);
            const ground = () =>
                ctx.drawImage(
                    crater,
                    0,
                    horizon,
                    crater.naturalWidth,
                    crater.naturalHeight - horizon,
                    x - width / 2,
                    y,
                    width,
                    h - y + 6
                );
            ctx.globalAlpha = 0.08 + 0.92 * clamp((t + 2.29) * 0.6);
            ctx.drawImage(crater, 0, 0, crater.naturalWidth, horizon, x - width / 2, -6, width, y + 7);
            if (t < 0) {
                const shade = ctx.createLinearGradient(0, y * 0.72, 0, y);
                shade.addColorStop(0, '#09040600');
                shade.addColorStop(1, '#090406');
                ctx.fillStyle = shade;
                ctx.globalAlpha = 0.98;
                ctx.fillRect(0, y * 0.72, w, y * 0.28 + 2);
            }
            ctx.globalAlpha = 0.1;
            ground();
            if (wave > 0) {
                ctx.save();
                ctx.globalAlpha = 1;
                ctx.beginPath();
                ctx.ellipse(x, y, wave, wave * 0.48, 0, 0, tau);
                ctx.clip();
                ground();
                ctx.restore();
            }
        }
        // 충돌 전에는 불씨가 역류하고, 충돌 후에는 파편이 포물선을 그린다.
        const flight = 1 - Math.exp(-age * 2.4);
        for (const p of cinders) {
            const speed = p.velocity;
            const airborne = t < 0 || p.x < 0.26;
            const px = airborne
                ? ((p.x * 5) % 1) * w + Math.sin(t * 2 + p.angle) * 24
                : x + Math.cos(p.angle) * speed * w * flight;
            const py = airborne
                ? h * (1 - ((p.y + clamp((t + 1.7) / 1.7) ** 2 * speed + age * speed * 0.32) % 1))
                : y - h * (Math.abs(Math.sin(p.angle)) * speed * flight - age ** 2 * 0.5);
            ctx.globalAlpha = airborne ? clamp(t + 2.1) * speed * 0.9 : clamp(1.4 - age);
            ctx.strokeStyle = p.x > 0.7 ? '#ffdd9c' : '#ff3b15';
            ctx.lineWidth = Math.max(1, p.size * 0.4);
            ctx.beginPath();
            ctx.moveTo(px, py);
            ctx.lineTo(
                px + Math.cos(p.angle) * p.size * (airborne ? 0.44 : 2),
                py + p.size * (airborne ? 0.6 + fall * speed * 1.6 : age * 4 - 2)
            );
            ctx.stroke();
        }
        if (t < 0) {
            const travel = fall * (0.42 + 0.58 * fall);
            const px = start + (x - start) * travel;
            const py = skyY + (y - skyY) * travel;
            const diameter = span * (0.12 + fall * 0.41);
            const intensity = clamp(t + 2.08) * (1 - fall);
            glow(start, skyY, span * 0.52, span * 0.42, intensity);
            glow(start, skyY, w * 0.81, span * 0.038, intensity);
            storm(t, x, y, start, skyY);
            if (fall === 0) return;
            ctx.translate(px, py);
            ctx.rotate(Math.atan2(start - x, y - skyY));
            glow(0, -diameter * 0.36, diameter, diameter * 1.28, 0.19);
            ctx.globalCompositeOperation = 'screen';
            ctx.globalAlpha = 1;
            if (meteor.naturalWidth)
                ctx.drawImage(meteor, -diameter / 2, -diameter * 1.71, diameter, diameter * 2);
            glow(0, 0, diameter * 0.48, diameter * 0.08, 0.85);
            return;
        }
        ctx.save();
        ctx.translate(x, y);
        // 충격파가 먼저 퍼지고 연기는 뒤늦게 피어올라 사라진다.
        for (const p of dust) {
            const radius = span * (0.04 + age * p.velocity * 0.3);
            ctx.save();
            ctx.translate(Math.cos(p.angle) * wave * 0.39, -age * h * p.y * 0.24);
            ctx.scale(radius, radius * 0.75);
            ctx.globalAlpha = clamp((1.28 - age) * 0.78);
            ctx.fillStyle = smoke;
            ctx.fillRect(-1, -1, 2, 2);
            ctx.restore();
        }
        if (age > 0 && age < 0.74) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = clamp(1 - age * 1.36);
            ctx.scale(wave, wave * 0.48);
            ctx.fillStyle = shock;
            ctx.fillRect(-1.1, -1.1, 2.2, 2.2);
            ctx.restore();
        }
        glow(0, 0, span * 0.85, span * 0.78, 0.19 + clamp(1 - t * 2.4));
        glow(0, 0, w * 1.8, h * 0.18, clamp(1 - t * 3.7));
        ctx.restore();
        storm(t, x, y, start, skyY);
    };
}

// 전체 화면을 그린 뒤 매물 칸에 해당하는 부분만 카드 안에 복사한다. 그다음 타이머와 조작부를 비운다.
export function arenaEntrance(
    canvas: HTMLCanvasElement,
    overlay: HTMLCanvasElement | null,
    board: Element | null,
    tier: ArenaTier
) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return () => {};
    const { width, height } = canvas.getBoundingClientRect();
    const ratio = Math.min(devicePixelRatio, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.scale(ratio, ratio);
    const screen = overlay && board && openAuctionScreen(overlay, board);
    const surface = screen || { ctx, width, height };
    const gate = tier.id === 'legendary';
    const paint = gate ? goldenGates(surface) : orbitalStrike(surface);
    return (time: number) => {
        const rect = canvas.getBoundingClientRect();
        const x = (screen ? rect.left : 0) + width * 0.5;
        const y = (screen ? rect.top : 0) + height * (gate ? 0.5 : 0.87);
        const t = (time - tier.reveal) / 1000;
        surface.ctx.save();
        paint(t, x, y);
        surface.ctx.restore();
        if (screen && overlay) {
            const scale = screen.ratio;
            ctx.drawImage(
                overlay,
                rect.left * scale,
                rect.top * scale,
                width * scale,
                height * scale,
                0,
                0,
                width,
                height
            );
            const fade = clamp(time / (gate ? 660 : 980)) * clamp((tier.duration - 190 - time) / 510);
            screen.finish(fade * (0.97 - 0.32 * clamp(t * 1.8)), 0.76);
        }
    };
}
