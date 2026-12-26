import { sceneLayer, sceneLight as light } from './auction-effects.ts';

type Context = CanvasRenderingContext2D;
const burst = 1.72;
const strike = 2.72;
export const MONKEY_REVEAL_MS = 3020;
const clamp = (x: number) => Math.min(1, Math.max(0, x));
function ease(t: number) {
    const x = clamp(t);
    return x * x * (3 - 2 * x);
}

function tremor(time: number, force: number) {
    return time < 0 ? 0 : force * Math.sin(time * 68) * Math.exp(-time * 12);
}

// 1024 × 1536 영석의 실제 틈을 따라 중심에서 바깥으로 긋는다.
// 인접한 두 균열을 이어 만든 조각이 파열 순간 그대로 날아간다.
function fractureStone() {
    const seams = [
        '420 573 405 517 410 481 401 448 434 377 430 324 496 271 568 220 645 197 632 92 601 0',
        '432 573 496 523 625 451 690 403 710 334 816 369 898 345 1024 260',
        '435 651 487 641 527 697 598 714 672 739 753 758 891 800 1024 894',
        '389 709 437 786 507 820 563 921 579 990 598 1131 593 1276 562 1392 529 1536',
        '387 707 356 747 303 793 281 861 217 921 195 1006 132 1097 73 1120 0 1212',
        '393 664 359 694 334 736 250 756 205 777 165 789 118 837 0 883',
        '347 611 294 621 251 611 217 589 166 600 115 592 48 545 0 536'
    ].map((line) => line.split(' ').map(Number));
    const corners = ['1024 0', '', '1024 1536', '0 1536', '', '', '0 0'];
    const cracks = new Path2D();
    const pieces = seams.map((seam, i) => {
        const next = seams[(i + 1) % seams.length]!;
        const reverse = [];
        for (let j = next.length - 2; j >= 0; j -= 2) reverse.push(next[j], next[j + 1]);
        const edge = 'M400 620L' + seam.join(' ');
        // 끝점은 이미지 바깥까지 이어지므로 발광은 바위 표면 안에서 멈춘다.
        cracks.moveTo(400, 620);
        for (let j = 0; j < seam.length - 2; j += 2) {
            const x = seam[j - 2] ?? 400;
            const y = seam[j - 1] ?? 620;
            for (let k = 1; k <= 7; k++) {
                cracks.lineTo(
                    x + ((seam[j]! - x) * k) / 7 + (Math.random() - 0.5) * 9,
                    y + ((seam[j + 1]! - y) * k) / 7 + (Math.random() - 0.5) * 9
                );
            }
        }
        const shape = new Path2D(edge + ' ' + corners[i] + ' ' + reverse.join(' ') + 'Z');
        const dx = (seam.at(-2)! + next.at(-2)!) / 2 - 490;
        const dy = (seam.at(-1)! + next.at(-1)!) / 2 - 700;
        return { shape, dx, dy, spin: (i % 2 ? 1 : -1) * (0.8 + i * 0.3) };
    });
    return { cracks, pieces };
}

// 고운 흙먼지와 잘게 부서진 돌은 매 프레임 새로 그리지 않고 원화에서 한 번만 준비한다.
function debrisTextures(rock: HTMLImageElement) {
    const dust = document.createElement('canvas');
    dust.width = dust.height = 160;
    const cloud = dust.getContext('2d')!;
    for (let i = 0; i < 80; i++) {
        const a = Math.random() * 6.28;
        const r = Math.random() * 49;
        const radius = 4 + Math.random() * 27;
        light(
            cloud,
            80 + Math.cos(a) * r,
            80 + Math.sin(a) * r,
            radius,
            radius,
            i % 3 ? '#d6aa774d' : '#66523e66'
        );
    }
    const chips = Array.from({ length: 7 }, (_, i) => {
        const chip = document.createElement('canvas');
        chip.width = chip.height = 64;
        const c = chip.getContext('2d')!;
        const shape = new Path2D();
        for (let n = 0; n < 7; n++) {
            const angle = (n * Math.PI * 2) / 7;
            const r = 12 + Math.random() * 19;
            shape.lineTo(32 + Math.cos(angle) * r, 32 + Math.sin(angle) * r);
        }
        shape.closePath();
        c.clip(shape);
        c.drawImage(rock, 185 + (i % 4) * 153, 516 + i * 98, 148, 148, 0, 0, 64, 64);
        c.fillStyle = '#ffcb7b4a';
        c.fillRect(0, 0, 64, 64);
        c.translate(1, 3);
        c.clip(shape);
        c.drawImage(rock, 325, 976, 128, 128, 0, 0, 64, 64);
        return chip;
    });
    return { dust, chips };
}

export function stoneMonkey(
    backdrop: HTMLCanvasElement,
    foreground: HTMLCanvasElement,
    art: HTMLImageElement[]
) {
    const { width, height } = backdrop.getBoundingClientRect();
    if (!width || !height) return;
    const back = sceneLayer(backdrop, width, height);
    const front = sceneLayer(foreground, width, height);
    if (!back || !front) return;
    const valley = art[0]!;
    const rock = art[1]!;
    const poses = art[2]!;
    const sage = art[3]!;
    const awakening = art[4]!;
    const w = (width * 1000) / height;
    const narrow = w < 1000;
    const floor = 853;
    const { cracks, pieces } = fractureStone();
    const { dust, chips } = debrisTextures(rock);
    for (const ctx of [back, front]) {
        ctx.translate(width / 2, 0);
        ctx.scale(height / 1000, height / 1000);
    }
    const vignette = back.createRadialGradient(0, 415, 170, 0, 425, Math.max(w * 0.63, 690));
    vignette.addColorStop(0, '#120d0b00');
    vignette.addColorStop(1, '#090709cd');
    const particles = Array.from({ length: 155 }, (_, i) => ({
        vx: (i % 2 ? 1 : -1) * (110 + Math.random() * 1450),
        vy: -270 - Math.random() * 1080,
        vz: Math.random() - 0.35,
        spin: (Math.random() - 0.5) * 21,
        size: 3 + Math.random() ** 4 * 42
    }));

    function stone(ctx: Context, time: number) {
        const age = Math.max(0, time - burst);
        const zoom = ease((time - 1.02) / 0.47);
        const pulse = tremor(time - 0.5, 1) + tremor(time - 1.02, 1.5);
        const scale = Math.min(0.43, w / 1420) * (1 + time * 0.12 + zoom * 1.2 + pulse * 0.06);
        const y = floor - 910 * scale + zoom * (910 * scale - 372);
        ctx.save();
        ctx.translate(0, y);
        ctx.scale(scale, scale);
        ctx.translate(-505, -620);
        if (age > 0) {
            for (const { shape, dx, dy, spin } of pieces) {
                ctx.save();
                ctx.translate(490 + dx * age * 7, 700 + dy * age * 6 + 1640 * age ** 2);
                ctx.rotate(spin * age);
                ctx.translate(-490, -700);
                ctx.clip(shape);
                ctx.drawImage(rock, 0, 0);
                ctx.restore();
            }
        } else {
            ctx.drawImage(rock, 0, 0);
            // 충격마다 빛이 틈을 따라 멀리 번진다.
            const heat = ease((time - 0.45) / 0.15) * 0.42 + ease((time - 1) / 0.22) * 0.55;
            ctx.save();
            ctx.globalAlpha = clamp(heat + pulse);
            ctx.setLineDash([20 + heat * 710, 1600]);
            for (const [size, color] of [
                [21, '#f0471a29'],
                [8, '#ff571b80'],
                [2.3, '#ffdf86']
            ] as const) {
                ctx.lineWidth = size;
                ctx.strokeStyle = color;
                ctx.stroke(cracks);
            }
            ctx.restore();
        }
        ctx.restore();
    }

    // 두 번째 충격에 바위 틈까지 카메라를 당겨 시선이 드러나는 순간 잠깐 멈춘다.
    function glare(ctx: Context, time: number) {
        const approach = ease((time - 1.18) / 0.17);
        const view = Math.min(w * 3.8, Math.max(w, 1780) * (1 + 0.07 * approach));
        ctx.save();
        ctx.globalAlpha = approach;
        ctx.fillStyle = '#100a06';
        ctx.fillRect(-w / 2 - 12, -25, w + 24, 1050);
        ctx.translate(0, 495);
        ctx.scale(view / awakening.naturalWidth, view / awakening.naturalWidth);
        ctx.translate(-836, -470);
        ctx.drawImage(awakening, 0, 0);
        ctx.globalAlpha = ease((time - 1.35) / 0.11) * (1 - ease((time - 1.53) / 0.19));
        for (const x of [678, 1007]) {
            light(ctx, x, 462, 145, 70, '#ff390283');
            light(ctx, x, 462, 31, 29, '#ffbd39d9');
            light(ctx, x, 462, 205, 3, '#ff9e3ab3');
        }
        ctx.restore();
    }

    // 카메라 쪽으로 튀는 돌은 더 크게 보이며 지면에 부딪치면 한 번 튄다.
    function scatter(ctx: Context, age: number, x: number, y: number, landing: boolean) {
        if (age <= 0 || age > 1.35) return;
        ctx.save();
        ctx.translate(x, y);
        for (const [i, p] of particles.entries()) {
            const t = age - (i % 7) * 0.011;
            if (t < 0) continue;
            const depth = 1 / (1 - p.vz * t);
            const vy = p.vy * (landing ? 0.72 : 1.2);
            const gravity = 1450;
            const ground = landing ? 0 : floor - y;
            const bounce = (Math.sqrt(vy ** 2 + 4 * gravity * ground) - vy) / (2 * gravity);
            const dy =
                t < bounce
                    ? vy * t + gravity * t ** 2
                    : ground + (t - bounce) * (vy * 0.3 + gravity * (t - bounce));
            if (dy > ground) continue;
            const dx = p.vx * t * depth;
            const size = p.size * depth * (landing ? 0.72 : 1);
            ctx.save();
            ctx.translate(dx, dy * depth + t * p.vz * 130);
            ctx.rotate(p.spin * t);
            ctx.globalAlpha = 1 - ease((t - 0.75) / 0.5);
            if (i % 3 === 0) {
                ctx.fillStyle = i % 2 ? '#ffbe68' : '#ffe7a9';
                ctx.fillRect(-1, 0, 1.5, 4 + size * 0.27);
            } else {
                ctx.drawImage(chips[i % chips.length]!, -size / 2, -size / 2, size, size);
            }
            ctx.restore();
        }
        ctx.restore();
    }

    function plume(ctx: Context, age: number, x: number, y: number, landing: boolean) {
        if (age <= 0 || age > 1.85) return;
        ctx.save();
        for (let i = 0; i < 32; i++) {
            const p = particles[i]!;
            const t = age - (i % 5) * 0.031;
            if (t <= 0) continue;
            const travel = 1 - Math.exp(-t * 2.6);
            const radius = (98 + p.size * 2) * (0.7 + travel * 1.4);
            const cx = x + p.vx * (landing ? 0.72 : 0.53) * travel;
            const cy = y + p.vy * (landing ? 0.15 : 0.36) * travel + 110 * p.vz;
            ctx.globalAlpha = 0.54 * clamp(t * 10) * (1 - ease(t / 1.4));
            ctx.drawImage(dust, cx - radius, cy - radius, radius * 2, radius * 2);
        }
        ctx.restore();
    }

    // 봉 끝에서 시작한 충격이 앞쪽 흙을 반원 모양으로 밀어낸다.
    function shockwave(ctx: Context, age: number, x: number, ground: number) {
        if (age > 0.6) return;
        const radius = 1500 * (1 - Math.exp(-age * 3.2));
        ctx.save();
        ctx.globalAlpha = (1 - ease(age / 0.6)) * 0.7;
        for (let i = 0; i <= 44; i++) {
            const angle = (Math.PI * i) / 44;
            const r = radius + particles[i]!.size;
            const size = 42 + r * 0.09;
            const px = x + r * Math.cos(angle);
            const py = ground + r * Math.sin(angle) * 0.19;
            ctx.drawImage(dust, px - size, py - size * 0.46, size * 2, size * 0.68);
        }
        ctx.restore();
    }

    // 도약, 몸을 말아 공중 회전, 봉을 치켜들고 내리찍는 여섯 자세를 포물선 위에 배치한다.
    function vault(ctx: Context, t: number) {
        const pose = t < 0.22 ? 0 : t < 0.36 ? 1 : t < 0.47 ? 2 : t < 0.73 ? 3 : t < 0.91 ? 4 : 5;
        const size = Math.min(800, w * 1.02) * (0.45 + 0.4 * t + 0.2 * t ** 4);
        const x = Math.min(210, w * 0.14) * Math.sin(Math.PI * 2 * (t - 0.23)) * (1 - t);
        const y = 558 - 765 * t * (1 - t) + (floor - 558 - size * 0.4) * t ** 4;
        ctx.save();
        ctx.translate(x, y);
        if (pose === 1) ctx.rotate((t - 0.29) * -13);
        if (pose === 2) ctx.rotate((0.42 - t) * 6);
        if (pose === 3) ctx.rotate((t - 0.66) * 0.65);
        ctx.drawImage(
            poses,
            (pose % 3) * 512,
            Math.floor(pose / 3) * 512,
            512,
            512,
            -size / 2,
            -size / 2,
            size,
            size
        );
        ctx.restore();
    }

    return (time: number) => {
        const rise = time - burst;
        const hit = time - strike;
        const jump = clamp(rise / (strike - burst));
        const reveal = ease((hit - 0.11) / 0.65);
        const shake = tremor(time - 0.5, 14) + tremor(time - 1.02, 23) + tremor(rise, 54) + tremor(hit, 66);
        const tilt = 4 * jump * (1 - jump);
        const lift = narrow ? 385 * reveal : 0;
        const horizon = 648 + 230 * tilt - lift * 0.7;
        const ground = floor - lift;
        const heroX = narrow ? 0 : -Math.min(w * 0.18, 425) * reveal;
        const heroWidth = narrow ? Math.min(w, 615) : Math.min(w * 0.65, 1150);
        const size = heroWidth * (0.86 + reveal * 0.14 + Math.max(0, hit) * 0.024);
        const contact = heroX - size * 0.37;
        const view = Math.max(w + 220, 1990) * (1 + time * 0.027 + tilt * 0.29 + lift / 560);
        const skyHeight = (view * valley.naturalHeight) / valley.naturalWidth;
        back.save();
        back.translate(shake * 0.31, shake);
        back.drawImage(valley, -view / 2 + heroX * 0.16, horizon - skyHeight * 0.654, view, skyHeight);
        back.fillStyle = vignette;
        back.fillRect(-w / 2 - 48, -60, w + 96, 1120);
        front.clearRect(-w / 2, 0, w, 1000);
        front.save();
        front.translate(shake * 0.31, shake);

        if (rise < 0) {
            light(back, 0, floor, 396, 61, '#090604ff');
            light(back, 0, floor, 270, 24, '#080503ff');
            if (time < 1.35) stone(back, time);
            if (time >= 1.18) glare(back, time);
        } else {
            if (rise < 0.81) {
                back.globalAlpha = 1 - ease(rise / 0.81);
                light(back, 0, 456, 930, 880, '#ffcd69');
                back.globalAlpha = 1;
                plume(back, rise, 0, 695, false);
            }
            if (hit < 0) {
                vault(back, jump);
                if (rise < 0.53) stone(front, time);
                scatter(front, rise, 0, 525, false);
                front.globalAlpha = 1 - ease(rise / 0.23);
                light(front, 0, 440, 1120, 880, '#fff1c2');
                front.globalAlpha = 1;
            } else {
                // 봉 끝과 손이 지면에 닿는 위치에 그림자와 잔광을 고정한다.
                light(back, heroX, ground, size * 0.58, size * 0.084, '#100a07ff');
                light(back, heroX, ground, size * 0.46, size * 0.028, '#100a07ff');
                light(back, contact, ground, size * 0.09, size * 0.016, '#0c0703ff');
                light(back, heroX, ground - size * 0.42, size * 0.61, size * 0.48, '#ffd895b3');
                back.drawImage(sage, heroX - size / 2, ground - size * 0.657, size, (size * 2) / 3);
                const flare = Math.exp(-hit * 5);
                front.globalAlpha = flare;
                light(front, contact, ground, 585, 260, '#ffc274');
                light(front, contact, ground, 640, 19, '#fff9ce');
                front.globalAlpha = 1;
                plume(back, hit, heroX, ground, true);
                shockwave(back, hit, contact, ground);
                scatter(back, hit, contact, ground, true);
                if (reveal) {
                    // 세로 화면은 인물 아래, 가로 화면은 오른쪽을 어둡게 해 선수를 공개한다.
                    const shade = narrow
                        ? back.createLinearGradient(0, 396, 0, 908)
                        : back.createLinearGradient(-w * 0.13, 0, w * 0.33, 0);
                    shade.addColorStop(0, '#10090700');
                    shade.addColorStop(0.62, '#170e09db');
                    shade.addColorStop(1, '#0c0806fa');
                    back.globalAlpha = reveal;
                    back.fillStyle = shade;
                    back.fillRect(-w / 2 - 16, 0, w + 32, 1000);
                }
            }
        }
        back.restore();
        front.restore();
        // 끊임없이 부는 산바람에 작은 불씨가 흩날린다.
        for (const [i, p] of particles.entries()) {
            const x = ((p.vx + 1700 + time * (80 + p.size * 3)) % (w + 24)) - w / 2 - 12;
            const y = (Math.abs(p.vy) * 3 + 2000 - time * (80 + p.vz * 250)) % 1020;
            front.globalAlpha =
                (0.38 + Math.sin(i + time * 4) * 0.27) * (0.25 + ease((time - 1) / 0.75) * 0.75);
            front.fillStyle = i % 2 ? '#ffad54' : '#ffdf97';
            front.fillRect(x, y + Math.sin(time * 2 + i) * 22, 1 + p.size * 0.05, 2);
        }
        front.globalAlpha = 1;
    };
}
