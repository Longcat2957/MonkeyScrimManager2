import { sceneLayer } from './auction-effects.ts';

const hit = 1.65;
const shut = 2.22;
export const REVEAL_MS = 2500;
const floor = 847;
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const ease = (v: number) => clamp(v) ** 2 * (3 - 2 * clamp(v));
type Context = CanvasRenderingContext2D;

function light(ctx: Context, x: number, y: number, width: number, height: number, color: string) {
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

// 검이 박힌 지점에서 돌바닥의 원근을 따라 균열이 퍼진다.
function fractures() {
    const path = new Path2D();
    for (let i = 0; i < 13; i++) {
        const angle = ((i + Math.random() * 0.65) * Math.PI * 2) / 13;
        const length = 120 + Math.random() * 450;
        path.moveTo(0, 0);
        for (let step = 1; step <= 10; step++) {
            const r = (length * step) / 10;
            const a = angle + (Math.random() - 0.5) * 0.17;
            path.lineTo(Math.cos(a) * r, Math.sin(a) * r * 0.21);
        }
    }
    return path;
}

export function gatekeeper(
    backdrop: HTMLCanvasElement,
    foreground: HTMLCanvasElement,
    art: HTMLImageElement[]
) {
    const { width, height } = backdrop.getBoundingClientRect();
    if (!width || !height) return;
    const back = sceneLayer(backdrop, width, height);
    const front = sceneLayer(foreground, width, height);
    if (!back || !front) return;
    // 화면 높이를 1000으로 잡고, 검이 꽂히는 정중앙을 가로 원점으로 둔다.
    const scale = height / 1000;
    const w = width / scale;
    const span = Math.min(w, 1000);
    const outerLane = Math.min(span * 0.74, w * 0.52);
    for (const ctx of [back, front]) {
        ctx.translate(width / 2, 0);
        ctx.scale(scale, scale);
    }
    const sky = art[0]!;
    const door = art[1]!;
    const sheet = art[2]!;
    const diamond = art[3]!;
    const master = art[4]!;
    const shade = back.createRadialGradient(0, 410, 260, 0, 430, Math.max(w * 0.6, 750));
    shade.addColorStop(0, '#03081500');
    shade.addColorStop(1, '#020916a6');
    const cracks = fractures();
    const rain = Array.from({ length: Math.round(w / 5) }, () => ({
        x: Math.random() * (w + 380),
        y: Math.random() * 1100,
        speed: Math.random() * 1.5 + 0.45
    }));
    const chips = Array.from({ length: 92 }, () => ({
        vx: (Math.random() - 0.5) * 1750,
        vy: -160 - Math.random() * 670,
        vz: Math.random() - 0.4,
        radius: 1.4 + Math.random() ** 3 * 10
    }));

    // 문장들은 서로 다른 거리에서 소실점으로 모이고, 대검이 닿으면 앞쪽으로 튕겨 나온다.
    function approach(ctx: Context, time: number) {
        const age = Math.max(0, time - hit);
        const run = Math.min(time, hit);
        for (let i = 0; i < 4; i++) {
            const side = i % 2 === 0 ? -1 : 1;
            const start = run - i * 0.21 - 0.18;
            if (start <= 0) continue;
            const depth = 1 / (1 + start * 1.5);
            const lane = i < 2 ? span * 0.44 : outerLane;
            const x = side * (lane * depth + span * age * (0.94 + i * 0.1));
            const y = 373 + 550 * depth + i * 36 + 1080 * age ** 2 - (i % 3) * 310 * age;
            const size = span * (0.073 + depth * 0.34) * (1 + age * 1.8);
            ctx.save();
            ctx.globalAlpha = ease(start / 0.3) * (1 - ease(age / 0.45));
            ctx.translate(x, y);
            ctx.rotate(side * (0.24 * depth + age * (3 + i)));
            if (age === 0) {
                const length = size * 1.5;
                const trail = ctx.createLinearGradient(0, 0, side * length, length);
                trail.addColorStop(0, '#c1ebffe6');
                trail.addColorStop(0.5, '#74afff4d');
                trail.addColorStop(1, '#7483ff00');
                ctx.strokeStyle = trail;
                for (const offset of [-0.24, 0, 0.24]) {
                    ctx.beginPath();
                    ctx.moveTo(size * offset, 0);
                    ctx.quadraticCurveTo(
                        side * length * 0.58 + size * offset,
                        length * 0.36,
                        side * length,
                        length
                    );
                    ctx.lineWidth = offset ? 1 : 2.5;
                    ctx.stroke();
                }
            }
            light(ctx, 0, 0, size * 0.73, size * 0.49, '#5ec2fb77');
            ctx.drawImage(diamond, -size / 2, -size / 2, size, size);
            ctx.restore();
        }
    }

    return (time: number) => {
        const age = time - hit;
        const close = clamp((time - 1.77) / (shut - 1.77)) ** 2;
        const reveal = ease((time - 2.29) / 0.78);
        const travel = w < 1000 ? 0 : Math.min(0.17 * w, 250);
        const pan = travel * reveal;
        const shake = age < 0 ? 0 : 17 * Math.exp(-age * 8) * Math.sin(age * 66);
        const after = Math.max(0, time - shut);
        const recoil = after > 0 ? Math.sin(after * 59) * Math.exp(-after * 14) : 0;
        back.save();
        back.translate(-pan, shake + 8 * recoil);
        const view = Math.max(w + 2 * travel + 60, 1850) * (1 + ease(time / hit) * 0.052);
        const bh = (view * sky.naturalHeight) / sky.naturalWidth;
        back.drawImage(sky, -view / 2, 706 - 0.705 * bh, view, bh);
        back.fillStyle = `rgba(4, 9, 21, ${0.18 + close * 0.45})`;
        back.fillRect(-view / 2, -30, view, 1060);

        if (age < 0) {
            const retreat = ease((time - 1.32) / 0.32);
            const size = Math.min(350, w * 0.56) * (0.88 + 0.12 * ease(time / 1.45) - 0.88 * retreat);
            const y = 264 - 12 * ease(time / hit) + 182 * retreat;
            back.save();
            back.globalAlpha = 1 - retreat;
            // 마스터 문장의 보랏빛을 젖은 돌바닥에도 남긴다.
            light(back, 0, 784, 135, 122, '#cba4ff40');
            light(back, 0, y, 365, 335, '#9a72e59e');
            back.drawImage(master, -size / 2, y - size / 2, size, size);
            back.globalAlpha = 1 - ease((time - 1.17) / 0.17);
            back.fillStyle = '#f6eeff';
            back.textAlign = 'center';
            back.shadowColor = '#09051c';
            back.shadowBlur = 8;
            back.font = '600 31px "Noto Sans KR", sans-serif';
            back.letterSpacing = '6px';
            back.fillText('마스터', 3, y + size * 0.38 + 53);
            back.restore();
        }

        // 양쪽 문짝이 땅에 닿은 채 미끄러져 닫히고, 맞닿은 뒤 한 번만 반동한다.
        const gap = (1 - close) * Math.min(w * 0.44, 800) + 14 * Math.max(0, recoil);
        const panel = Math.max(w * 0.5 + travel + 20, 520);
        const half = door.naturalWidth / 2;
        for (const side of [-1, 1]) {
            const x = side * gap;
            back.drawImage(
                door,
                side < 0 ? 0 : half,
                0,
                half,
                door.naturalHeight,
                side < 0 ? x - panel : x,
                -34,
                panel,
                780
            );
            back.fillStyle = '#0a111a';
            back.fillRect(side < 0 ? x - panel : x, 742, panel, 9);
            back.fillStyle = '#bfcbdb77';
            back.fillRect(x, -25, side * 2, 763);
            light(back, x, 747, 265, 44, '#020610e0');
        }
        if (age < 0.49) approach(back, time);
        if (age >= 0) {
            back.save();
            back.translate(0, floor);
            const shock = 1 - Math.exp(-age * 6);
            back.lineWidth = 3;
            back.strokeStyle = '#020511';
            back.stroke(cracks);
            back.lineWidth = 1.5;
            back.strokeStyle = `rgba(152, 219, 255, ${1 - shock})`;
            back.stroke(cracks);
            light(back, 0, 0, 260, 48, '#030916ff');
            if (age < 0.6) {
                back.globalAlpha = 1 - ease(age / 0.6);
                const r = 18 + shock * 885;
                light(back, 0, 0, r, 95, '#b6e7ff');
                back.lineWidth = 3;
                back.strokeStyle = '#e1f5ff';
                back.beginPath();
                back.ellipse(0, 0, r, r * 0.18, 0, 0, Math.PI * 2);
                back.stroke();
            }
            back.restore();
        }
        if (time >= 1.33) {
            const fall = clamp((time - 1.33) / (hit - 1.33)) ** 2;
            const tip = floor * fall + ease(age / 0.075) * 106;
            back.save();
            back.beginPath();
            back.rect(-240, -35, 480, floor + 35);
            back.clip();
            light(back, 0, tip - 340, 240, 650, '#67bbde45');
            // 원화에서 대검만 잘라 칼끝이 바닥에 꽂히도록 배치한다.
            back.drawImage(sheet, 223, 0, 324, 1024, -142.5, tip - 900, 285, 900);
            if (age > 0 && age < 0.7) {
                const glint = 830 - age * 840;
                light(back, 0, glint, 14, 182, '#8cdcffc2');
                light(back, 0, glint, 97, 3, '#dfecffae');
            }
            back.restore();
            if (age >= 0) {
                light(back, 0, floor + 31, 54, 149, '#85cbff40');
                light(back, 0, floor, 390, 8, '#8fd7fd8c');
                light(back, 0, floor, 135, 39, '#a7e3ff8c');
            }
        }
        back.restore();

        back.fillStyle = shade;
        back.fillRect(-w / 2, 0, w, 1000);
        if (reveal > 0) {
            back.save();
            back.globalAlpha = reveal;
            const narrow = w < 1000;
            light(back, narrow ? 0 : Math.min(w * 0.15, 230), narrow ? 592 : 499, 550, 460, '#030910ff');
            if (narrow) light(back, 0, 686, 450, 246, '#020812ed');
            back.restore();
        }
        front.clearRect(-w / 2, 0, w, 1000);
        if (age > 0 && age < 1.1) {
            for (const p of chips) {
                const depth = 1 / (1 - p.vz * age);
                const x = p.vx * age * depth - pan;
                const y = floor + (p.vy * age + age ** 2 * 890) * depth;
                if (y > floor + 165 * p.vz) continue;
                front.save();
                front.translate(x, y);
                front.rotate(age * p.vx * 0.017);
                const r = p.radius * depth;
                front.fillStyle = r < 3.6 ? '#bbecff' : '#101c2a';
                front.fillRect(-r, -r / 2, r * 2, r);
                front.fillStyle = '#8ca6b9';
                front.fillRect(-r, -r / 2, r * 2, 1.2);
                front.restore();
            }
        }
        // 문과 검 앞을 스치는 빗줄기는 화면의 흔들림과 독립적으로 움직인다.
        front.strokeStyle = '#c2e3ff45';
        front.lineWidth = 1;
        front.beginPath();
        for (const p of rain) {
            const y = ((p.y + p.speed * time * 810) % 1100) - 60;
            const x = p.x - w / 2 - y * 0.33;
            front.moveTo(x, y);
            front.lineTo(x - 6 * p.speed, y + 18 * p.speed);
        }
        front.stroke();
    };
}
