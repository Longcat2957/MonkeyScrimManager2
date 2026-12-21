// 귤이 머리 위에서 두 번 튀고, 잠시 정적 뒤에 카피바라가 잠수한다.
const landing = 1.36;
export const BURST_MS = 2540;
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const smooth = (v: number) => clamp(v) ** 2 * (3 - 2 * clamp(v));
const arc = (v: number) => 4 * clamp(v) * (1 - clamp(v));
const tau = Math.PI * 2;

function layer(canvas: HTMLCanvasElement, width: number, height: number) {
    const scale = Math.min(devicePixelRatio, 2, Math.sqrt(2_000_000 / (width * height)));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    ctx?.scale(scale, scale);
    return ctx;
}

// 햇빛의 반사점과 물방울을 각각 한 번만 그려서 재사용한다.
function light(drop: boolean) {
    const source = document.createElement('canvas');
    source.width = source.height = 36;
    const ctx = source.getContext('2d')!;
    const glow = ctx.createRadialGradient(18, 18, 0, 18, 18, 18);
    if (drop) {
        glow.addColorStop(0, '#25434655');
        glow.addColorStop(0.65, '#21454888');
        glow.addColorStop(0.87, '#ffeca8ba');
        glow.addColorStop(1, '#ffffff00');
    } else {
        glow.addColorStop(0, '#ffffed');
        glow.addColorStop(0.12, '#ffde94c2');
        glow.addColorStop(0.48, '#ffad4355');
        glow.addColorStop(1, '#ff972300');
    }
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 36, 36);
    if (drop) {
        ctx.fillStyle = '#fffad9';
        ctx.beginPath();
        ctx.ellipse(11, 9, 6, 3, -0.7, 0, tau);
        ctx.fill();
    }
    return source;
}

// 앞쪽으로 튀는 방울만 카드 앞을 가로지른다. 수면 뒤쪽의 방울은 카드에 가린다.
function fountain(count: number) {
    return Array.from({ length: count }, () => {
        const angle = Math.random() * tau;
        const speed = 0.18 + Math.random() * 0.92;
        const vz = Math.sin(angle) * speed;
        return {
            vx: Math.cos(angle) * speed,
            vz,
            vy: 0.52 + Math.random() * 1.46 + (1 - speed) * 0.26,
            delay: Math.random() * 0.16,
            size: 0.001 + Math.random() ** 4 * 0.008,
            front: vz > 0.34
        };
    });
}

export function hotSpring(water: HTMLCanvasElement, drops: HTMLCanvasElement, art: HTMLImageElement[]) {
    const { width: w, height: h } = water.getBoundingClientRect();
    if (!w || !h) return;
    const back = layer(water, w, h);
    const front = layer(drops, w, h);
    if (!back || !front) return;
    const bath = art[0]!;
    const bather = art[1]!;
    const citrus = art[2]!;
    const spray = art[3]!;
    const maple = art[4]!;
    const cx = w / 2;
    const span = Math.min(w, h);
    const level = h * 0.68;
    const size = Math.min(h * 0.405, w * 0.56);
    const glow = light(false);
    const bead = light(true);
    const rain = fountain(w < 650 ? 270 : 540);
    // 넓고 흐린 수증기는 작은 버퍼에서 합성해 원본 해상도에서는 한 번만 덧그린다.
    const steam = document.createElement('canvas');
    steam.width = 320;
    steam.height = Math.ceil((h * steam.width) / w);
    const fog = steam.getContext('2d')!;
    fog.scale(steam.width / w, steam.height / h);
    fog.globalCompositeOperation = 'screen';
    fog.globalAlpha = 0.14;
    const mist = Array.from({ length: 32 }, () => ({
        x: Math.random() * 1.25 - 0.125,
        y: Math.random() * 0.17,
        r: 0.09 + Math.random() * 0.2,
        speed: Math.random() + 0.5
    }));
    const glints = Array.from({ length: 95 }, () => ({
        x: Math.random() * w,
        y: h * (0.57 + Math.random() * 0.43),
        phase: Math.random() * tau,
        speed: 1.8 + Math.random() * 2.4
    }));
    const vignette = back.createRadialGradient(
        cx,
        h * 0.46,
        span * 0.24,
        cx,
        h * 0.46,
        Math.hypot(w, h) * 0.54
    );
    vignette.addColorStop(0, '#03101300');
    vignette.addColorStop(0.72, '#07120e33');
    vignette.addColorStop(1, '#04131bcc');

    function ripples(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, age: number) {
        if (age <= 0 || age > 1.8) return;
        ctx.save();
        for (let i = 0; i < 3; i++) {
            const t = age - i * 0.16;
            if (t <= 0) break;
            const r = radius * (1 - Math.exp(-t * 2.1));
            ctx.globalAlpha = 0.7 * clamp(1 - t / 1.45);
            ctx.lineWidth = Math.max(1, span * 0.0035 * (1 - t));
            ctx.strokeStyle = i === 1 ? '#a2ece9' : '#ffdb89';
            ctx.beginPath();
            ctx.ellipse(x, y + t * 7, r, r * 0.148, 0, 0, tau);
            ctx.stroke();
        }
        ctx.restore();
    }

    // 양쪽으로 흩날리던 단풍잎은 물기둥이 터질 때 바깥으로 밀려난다.
    const leaves = (t: number, shock: number) => {
        for (let i = 0; i < 12; i++) {
            const side = i % 2 === 0 ? -1 : 1;
            const near = i % 3 === 0;
            const ctx = near ? front : back;
            const angle = t * (near ? 2.7 : 1.8) + i * 4;
            const drift = Math.sin(angle) * 0.058 + 0.1 * smooth(shock / 0.6);
            const x = cx + side * w * ((near ? 0.39 : 0.21) + Math.cos(i * 11) * 0.087 + drift);
            const y = h * (((i * 0.41) % 1) - 0.54 + t * (near ? 0.175 : 0.115) - 0.19 * arc(shock));
            if (y > level || y < -span * 0.1) continue;
            const r = span * (near ? 0.082 : 0.033);
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(angle + side * smooth(shock / 0.65) * Math.PI);
            ctx.scale(Math.cos(angle * 0.72), 1);
            ctx.globalAlpha = clamp((level - y) / (h * 0.1)) * 0.88;
            ctx.drawImage(maple, -r / 2, -r / 2, r, r);
            ctx.restore();
        }
    };

    // 수면 아래에는 현재 드러난 만큼만 거꾸로 비친다. 잔물결의 밝기와 간격은 거리에 따라 달라진다.
    function animal(ctx: CanvasRenderingContext2D, t: number, impact: number) {
        const rise = smooth((t - 0.12) / 0.86);
        const dive = smooth((t - 2.21) / 0.34);
        const recoil = 0.075 * arc(impact / 0.26) + 0.018 * arc((impact - 0.36) / 0.17);
        const height = size * (0.81 + 0.19 * smooth(t / 2.34));
        const width = (height * bather.naturalWidth) / bather.naturalHeight;
        const top = level - height * (rise * (1 - dive) * 0.95 - recoil + Math.sin(t * 5) * 0.012);
        if (top >= level) return top;
        const reflected = Math.min(h - level, (level - top) * 0.72);
        ctx.save();
        ctx.translate(cx, level - span * 0.008);
        ctx.scale(1, -1);
        const line = Math.max(1, Math.floor(span * 0.002));
        const ratio = bather.naturalHeight / height;
        for (let i = 0; i < reflected; i += line) {
            const shift = (Math.sin(i * 0.43 - t * 5) + Math.sin(i * 0.29 + t * 3)) * (1 + i * 0.09);
            ctx.globalAlpha = 0.48 * (1 - i / reflected) ** 1.5;
            ctx.drawImage(
                bather,
                0,
                (level - top - i - line) * ratio,
                bather.naturalWidth,
                line * ratio,
                -width / 2 + shift,
                -i - line,
                width,
                line + 0.4
            );
        }
        ctx.restore();
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(cx - width / 2, top);
        ctx.lineTo(cx + width / 2, top);
        for (let x = width / 2; x >= -width / 2; x -= 3) {
            const wave = Math.sin(x * 0.083 - 4 * t) + Math.sin(x * 0.047 + 5 * t);
            ctx.lineTo(cx + x, level + span * 0.004 * wave);
        }
        ctx.clip();
        ctx.drawImage(bather, cx - width / 2, top, width, height);
        ctx.restore();
        return top;
    }

    function mandarin(ctx: CanvasRenderingContext2D, top: number, impact: number, burst: number) {
        const fruit = size * 0.44;
        const fall = clamp(1 + impact / 0.66);
        const bounce = 0.19 * arc(impact / 0.36) + 0.05 * arc((impact - 0.36) / 0.18);
        const contact = top + size * (0.074 - bounce);
        // 머리가 잠기면 귤만 수면에 남았다가 왼쪽 앞쪽으로 튄다.
        const flight = clamp(burst / 1.05);
        const x = cx - Math.min(w * 0.37, cx - fruit * 0.68) * flight;
        const rest = level + h * 0.15 * flight;
        const y =
            burst < 0
                ? -fruit + (contact + fruit) * fall ** 2
                : rest - span * 0.55 * arc(flight) + 3 * Math.sin(burst * 10);
        const scale = fruit * (1 + flight * 0.34);
        ctx.save();
        if (burst >= 1.05) {
            ctx.beginPath();
            ctx.rect(0, 0, w, rest - scale * 0.25);
            ctx.clip();
        }
        ctx.translate(x, y - scale * 0.36);
        ctx.rotate((fall - 1) * 2.4 + 0.23 * Math.sin(impact * 16) * clamp(1 - impact * 2) - flight * tau);
        ctx.drawImage(citrus, -scale * 0.48, -scale * 0.64, scale, scale);
        ctx.restore();
        ripples(ctx, x, rest - scale * 0.26, span * 0.2, burst - 1.05);
    }

    return (t: number) => {
        const impact = t - landing;
        const burst = t - BURST_MS / 1000;
        const shock = Math.max(0, burst);
        const move = smooth(t / (BURST_MS / 1000)) * (1 - smooth(shock / 0.68));
        const scale = Math.max(w / bath.naturalWidth, h / bath.naturalHeight) * (1 + 0.082 * move);
        const bw = bath.naturalWidth * scale;
        const bh = bath.naturalHeight * scale;
        const left = (w - bw) * (w < h ? 0.406 : 0.5);
        back.drawImage(bath, left, (h - bh) / 2, bw, bh);
        back.fillStyle = vignette;
        back.fillRect(0, 0, w, h);
        front.clearRect(0, 0, w, h);
        fog.clearRect(0, 0, w, h);
        for (const p of mist) {
            const r = w * p.r;
            const x = w * (p.x + t * p.speed * 0.018);
            const y = h * (0.44 + p.y - 0.025 * Math.sin(t * p.speed));
            fog.drawImage(glow, x - r, y - r * 0.5, r * 2, r);
        }
        back.save();
        back.globalCompositeOperation = 'screen';
        back.drawImage(steam, 0, 0, w, h);
        for (const p of glints) {
            back.globalAlpha = Math.max(0, Math.sin(p.phase + t * p.speed)) ** 8 * 0.9;
            back.drawImage(glow, p.x, p.y + Math.cos(t * 3 + p.phase) * 3, span * 0.035, span * 0.009);
        }
        back.restore();
        leaves(t, shock);
        ripples(back, cx, level, span * 0.52, t - 0.13);
        ripples(back, cx, level, span * 0.58, impact);
        const top = animal(back, t, impact);
        mandarin(back, top, impact, burst);
        if (impact < 0) return;

        // 1차 충격은 이마에서 튀는 물방울로만 보인다. 잠수 직후 물기둥과 물방울이 같은 곳에서 솟는다.
        const lift = smooth((burst + 0.28) / 0.31);
        back.fillStyle = `rgba(2, 16, 19, ${lift * (0.58 - smooth(shock / 1.15) * 0.16)})`;
        back.fillRect(0, 0, w, h);
        if (burst >= 0) {
            ripples(back, cx, level, w * 0.76, burst);
            back.save();
            back.globalCompositeOperation = 'screen';
            const flare = span * (0.3 + 1.9 * smooth(burst / 0.42));
            back.globalAlpha = clamp(1.26 - burst * 2.25);
            back.drawImage(glow, cx - flare, level - flare, flare * 2, flare * 2);
            const crest = clamp(burst / 0.54);
            const size = Math.max(w * 1.22, Math.min(w * 1.46, h * 1.85));
            const width = size * (0.24 + 0.72 * (1 - (1 - crest) ** 3) + burst * 0.15);
            const height =
                Math.min(h * 0.94, Math.max(h * 0.82, size * 0.6)) * (0.18 + 0.82 * (1 - (1 - crest) ** 2));
            back.globalAlpha = smooth(burst / 0.1) * (1 - smooth((burst - 0.43) / 1.06));
            back.drawImage(
                spray,
                cx - width / 2,
                level - height * 0.78 + h * 0.48 * Math.max(0, burst - 0.47) ** 2,
                width,
                height
            );
            back.restore();
        }
        for (const p of rain) {
            const small = burst < 0;
            const age = (small ? impact * 2.2 : burst) - p.delay;
            if (age <= 0 || (small && (!p.front || age > 1.05))) continue;
            const distance = small ? size * 0.24 : Math.min(h * 0.86, w * 1.02);
            const depth = 1 / (1 - p.vz * Math.min(age, 1) * 0.6);
            const dx = p.vx * age * depth;
            const lift = p.vy * age - 1.47 * age * age;
            const x = cx + distance * dx;
            const y = (small ? level - size * 0.79 : level) + distance * (p.vz * 0.18 * age - lift) * depth;
            if (x < 0 || x > w || y < 0 || y > h || lift < 0) continue;
            const r = Math.max(1, distance * p.size * depth);
            const ctx = p.front ? front : back;
            ctx.globalAlpha = small ? clamp(1 - age) : clamp(1.6 - age);
            ctx.drawImage(bead, x - r, y - r, r * 2, r * 2);
            if (p.size > 0.004) {
                ctx.globalAlpha *= 0.57;
                ctx.drawImage(glow, x - r * 3, y - r * 3, r * 6, r * 6);
            }
        }
        front.globalAlpha = back.globalAlpha = 1;
    };
}
