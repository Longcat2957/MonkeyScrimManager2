const clamp = (value: number) => Math.min(1, Math.max(0, value));
const tau = Math.PI * 2;

// 한 장의 깃을 두 면으로 쪼개 가운데 심과 빗살에 서로 다른 방향으로 빛이 맺히게 한다.
function gildedFeather() {
    const feather = document.createElement('canvas');
    feather.width = 480;
    feather.height = 196;
    const ctx = feather.getContext('2d')!;
    ctx.translate(6, 132);
    const outline = new Path2D(
        'M0 0 Q20 -40 140 -46 C270 -55 363 -44 465 -126 Q424 -65 370 -39 L352 -41 L362 -34 Q308 -3 237 9 L213 6 L228 11 Q104 43 0 0Z'
    );
    const spine = new Path2D('M0 0 C169 -14 323 7 465 -126');
    const gold = ctx.createLinearGradient(8, 48, 438, -105);
    for (const [i, color] of [
        '#673007',
        '#ffd363',
        '#bd5806',
        '#ffae18',
        '#fffbc5',
        '#ffba1e',
        '#ffef88'
    ].entries()) {
        gold.addColorStop(i / 6, color);
    }
    ctx.fillStyle = gold;
    ctx.fill(outline);
    ctx.save();
    ctx.clip(outline);
    const underside = new Path2D(spine);
    underside.lineTo(470, 70);
    underside.lineTo(0, 70);
    const shade = ctx.createLinearGradient(181, -76, 215, 50);
    shade.addColorStop(0, '#34140055');
    shade.addColorStop(0.43, '#512000ac');
    shade.addColorStop(0.8, '#cd54078c');
    shade.addColorStop(1, '#ffdb3899');
    ctx.fillStyle = shade;
    ctx.fill(underside);
    for (let i = 20; i < 460; i += 4) {
        const y = -7 - 117 * (i / 464) ** 4;
        ctx.strokeStyle = i % 12 ? '#fffaac42' : '#65250370';
        ctx.beginPath();
        ctx.moveTo(i + 60, y - 85);
        ctx.lineTo(i, y);
        ctx.lineTo(i + 63, y + 34);
        ctx.stroke();
    }
    ctx.restore();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffdd75';
    ctx.stroke(outline);
    ctx.strokeStyle = '#fffbd0';
    ctx.stroke(spine);
    return feather;
}

export function gildedWings(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const feather = gildedFeather();
    const span = Math.min(w, h);
    const loose = Array.from({ length: 38 }, (_, i) => ({
        angle: ((i + Math.random()) * tau) / 38,
        depth: Math.random(),
        twist: (Math.random() - 0.5) * 9,
        delay: Math.random() * 0.26
    }));

    function plume(length: number) {
        ctx.drawImage(feather, 0, -length * 0.275, length, (length * 196) / 480);
    }

    // 문에 모인 빛을 따라 양쪽 날개의 어깨, 끝깃, 덮깃이 차례로 펼쳐진다.
    return (t: number, x: number, y: number) => {
        if (t < 0.07 || t > 1.55) return;
        const beat = Math.sin(clamp((t - 0.18) * 1.14) * Math.PI);
        const fold = clamp((t - 0.97) / 0.41);
        const arm = span * (0.55 + 0.075 * beat - 0.16 * fold);
        const lift = clamp(h / w - 0.85);
        for (const side of [-1, 1]) {
            ctx.save();
            ctx.translate(x, y + span * 0.046);
            ctx.scale(side, 1);
            ctx.rotate(-0.06 - beat * 0.37 + fold * 0.45 - lift * 0.51);
            for (let layer = 0; layer < 2; layer++) {
                for (let i = 0; i < 7; i++) {
                    const u = i / 6;
                    const age = clamp((t - 0.07 - (1 - u) * 0.21 - layer * 0.06) / 0.33);
                    if (age === 0) continue;
                    const spread = 1 - (1 - age) ** 3;
                    const length = arm * spread * (0.52 + u * 0.48 + (i % 2) * 0.06) * (1 - layer * 0.32);
                    ctx.save();
                    ctx.globalAlpha = clamp(age * 3) * (1 - fold);
                    ctx.translate(length * 0.13, -layer * span * 0.05);
                    ctx.rotate(0.56 * (1 - spread) + (0.79 - u * 0.94) * spread - layer * 0.12);
                    plume(length);
                    ctx.restore();
                }
            }
            ctx.restore();
        }
        // 카메라 앞을 스치는 깃털은 가까워질수록 빠르게 커지며 뒤집힌다.
        for (const p of loose) {
            const age = t - p.delay - 0.26;
            if (age <= 0) continue;
            const depth = 1 / Math.max(0.12, 1 - p.depth * age * 1.47);
            const distance = (1 - Math.exp(-age * 3.4)) * (0.19 + p.depth * 0.42) * depth;
            ctx.save();
            ctx.translate(
                x + Math.cos(p.angle) * distance * w,
                y + (Math.sin(p.angle) * distance + age * age * 0.32) * h
            );
            ctx.rotate(p.angle + p.twist * age);
            ctx.scale(1, Math.cos(p.angle + age * (p.twist + 4)));
            ctx.globalAlpha = clamp(age * 8) * clamp((1.5 - t) * 2.7);
            plume(span * (0.035 + p.depth * 0.1) * depth);
            ctx.restore();
        }
    };
}
