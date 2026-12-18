import { clamp } from './course.ts';
import type { Projection } from './labels.ts';
import { SKILL_DURATION, SKILL_LEAD, type Snapshot } from './replay.ts';

const font = '"Noto Sans KR", sans-serif';
export const skillStyles = {
    flash: { title: '점멸', accent: '#ffcf25', light: '#fff8b6' },
    ghost: { title: '유체화', accent: '#29f3ff', light: '#befff9' },
    teleport: { title: '텔레포트', accent: '#bb79ff', light: '#f2dcff' }
};

// 시간을 기준으로 그려 프레임을 건너뛰거나 중계 방식이 바뀌어도 같은 시점에 발동한다.
export function skillCutIn(
    ctx: CanvasRenderingContext2D,
    { kind, elapsed, blocked, id, targetId }: Snapshot['skill'],
    name: string,
    visible: Map<number, Projection>,
    width: number,
    height: number,
    spotlight: boolean
) {
    if (elapsed < -SKILL_LEAD || elapsed >= SKILL_DURATION) return;
    const hero = visible.get(id);
    const flash = kind === 'flash';
    const { title, accent, light } = skillStyles[kind];
    const age = elapsed + SKILL_LEAD;
    const enter = 1 - (1 - clamp(age / 0.12)) ** 3;
    const release = clamp(elapsed / 0.42);
    const fade = clamp((SKILL_DURATION - elapsed) / 0.3);
    ctx.save();
    if (targetId !== null) {
        // 두 구슬이 멀리 떨어져 있거나 개별 추적 중이어도 화면 안의 양쪽에 고리를 그린다.
        ctx.save();
        ctx.globalAlpha = enter * fade;
        ctx.lineWidth = 2;
        ctx.shadowColor = accent;
        ctx.shadowBlur = 8;
        for (const index of [id, targetId]) {
            const ball = visible.get(index);
            if (!ball) continue;
            for (const side of [-1, 1]) {
                const r = (ball.radius + 5) * (1.55 + side * 0.16);
                ctx.strokeStyle = side === 1 ? light : accent;
                ctx.beginPath();
                ctx.ellipse(ball.x, ball.y, r, r * 0.65, side * (age * 4 + 0.5), 0, Math.PI * 2);
                ctx.stroke();
            }
            if (spotlight) {
                ctx.font = '900 ' + clamp(ball.radius * 0.78, 12, 20) + 'px ' + font;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.lineWidth = 3;
                ctx.strokeStyle = '#160630';
                ctx.fillStyle = '#fff';
                const label = String(index + 1).padStart(2, '0');
                ctx.strokeText(label, ball.x, ball.y);
                ctx.fillText(label, ball.x, ball.y);
            }
        }
        ctx.restore();
    }
    if (hero && kind === 'ghost' && elapsed >= 0) {
        // 면역이 유지되는 동안 구슬 주위에 두 겹의 보호막을 돌린다.
        const r = hero.radius * 1.28 + 3;
        ctx.lineWidth = Math.max(1.5, r * 0.04);
        ctx.strokeStyle = light;
        ctx.fillStyle = accent + '28';
        ctx.beginPath();
        ctx.arc(hero.x, hero.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = accent;
        for (let i = 0; i < 3; i++) {
            const start = elapsed * 8 + (i * Math.PI * 2) / 3;
            ctx.beginPath();
            ctx.arc(hero.x, hero.y, r * 1.12, start, start + 1.45);
            ctx.stroke();
        }
        if (blocked && spotlight) {
            const y = hero.y - r * 1.2 - 8;
            ctx.font = '900 ' + clamp(r * 0.6, 14, 22) + 'px ' + font;
            ctx.textAlign = 'center';
            ctx.lineWidth = 4;
            ctx.strokeStyle = '#041020';
            ctx.strokeText('면역', hero.x, y);
            ctx.fillStyle = light;
            ctx.fillText('면역', hero.x, y);
        }
    }
    if (spotlight && hero) {
        const { x, y, radius } = hero;
        const size = Math.max(18, radius);
        const charge = clamp(age / SKILL_LEAD);
        const glow = ctx.createRadialGradient(x, y, size * 0.65, x, y, size * 2.9);
        glow.addColorStop(0, accent + '00');
        glow.addColorStop(0.16, accent + '98');
        glow.addColorStop(1, accent + '00');
        ctx.globalAlpha = fade * (0.3 + charge * 0.7);
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, width, height);
        // 모여드는 빛과 발동 순간 퍼지는 파동은 화면 전체를 번쩍이지 않고 구슬에서 시작한다.
        ctx.translate(x, y);
        ctx.globalCompositeOperation = 'lighter';
        if (flash && elapsed >= 0 && elapsed < 0.24) {
            const burst = 1 - elapsed / 0.24;
            ctx.globalAlpha = burst;
            ctx.fillStyle = light;
            ctx.beginPath();
            for (let i = 0; i < 16; i++) {
                const r = size * burst * (i % 2 ? 0.38 : i % 4 ? 1.8 : 3.8);
                ctx.lineTo(Math.cos((i * Math.PI) / 8) * r, Math.sin((i * Math.PI) / 8) * r);
            }
            ctx.fill();
        }
        for (let i = 0; i < 3; i++) {
            const angle = age * (flash ? 7 : -8) + (Math.PI * 2 * i) / 3;
            const r = size * (1.13 + 1.4 * (1 - charge)) + release * height * 0.84;
            ctx.globalAlpha = (1 - release) * enter;
            ctx.strokeStyle = light;
            ctx.lineWidth = Math.max(1.5, size * 0.044);
            ctx.beginPath();
            ctx.arc(0, 0, r, angle, angle + (flash ? 1.45 : 1.97));
            ctx.stroke();
        }
        for (let i = 0; i < 48; i++) {
            const t = (i * 0.3751 + age * 2.8) % 1;
            const r = size * 1.12 + (elapsed < 0 ? (1 - t) ** 2 : t) * width * 0.65;
            const a = i * 2.4 + (flash ? 0 : age * 0.5);
            ctx.globalAlpha = fade * Math.sin(t * Math.PI) * (elapsed < 0 ? 0.45 : 0.86);
            ctx.strokeStyle = i % 3 ? accent : light;
            ctx.lineWidth = i % 4 === 0 ? 2.2 : 1;
            ctx.beginPath();
            ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
            const end = r + (elapsed < 0 ? 7 : width * 0.17);
            ctx.lineTo(Math.cos(a) * end, Math.sin(a) * end);
            ctx.stroke();
        }
        ctx.translate(-x, -y);
        ctx.globalCompositeOperation = 'source-over';
    }
    // 개인 추적 중에는 카메라와 화면 중심을 가리지 않고 발동자만 알려 준다.
    const compact = !spotlight || width < 530;
    const unit = Math.min(width / 15, height / 9, compact ? 23 : 50);
    const y = height - unit * 1.45;
    const length = unit * 7.8;
    ctx.translate(unit * 0.75 - length * (1 - enter) + release * 8, y);
    ctx.rotate(-0.065);
    ctx.globalAlpha = fade;
    const gradient = ctx.createLinearGradient(0, 0, length, 0);
    gradient.addColorStop(0, '#030a1ffa');
    gradient.addColorStop(0.48, '#07132ef2');
    gradient.addColorStop(1, '#06132600');
    ctx.fillStyle = gradient;
    ctx.fillRect(-unit * 2, -unit * 1.45, length + unit * 2, unit * 2.3);
    const streak = ctx.createLinearGradient(0, 0, length, 0);
    streak.addColorStop(0, light);
    streak.addColorStop(0.4, accent);
    streak.addColorStop(1, accent + '00');
    ctx.fillStyle = streak;
    ctx.fillRect(-unit * 2, unit * 0.8, length * 1.18, unit * 0.055);
    ctx.fillRect(-unit * 2, unit * 0.95, length, 1);
    ctx.fillRect(-unit * 2, -unit * 1.45, length * 0.87, 1);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = light;
    ctx.font = '700 ' + Math.max(12, unit * 0.4) + 'px ' + font;
    ctx.fillText(name, 0, -unit * 0.93, length * 0.92);
    ctx.transform(1, 0, -0.18, 1, 0, 0);
    ctx.font = '900 ' + unit + 'px ' + font;
    ctx.shadowColor = accent;
    ctx.shadowBlur = 9;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(title, 0, unit * 0.06);
    const edge = ctx.measureText(title).width + unit * 0.3;
    ctx.fillStyle = accent;
    for (let i = 0; i < 3; i++) {
        ctx.globalAlpha = fade * (1 - i * 0.29);
        ctx.fillRect(edge + i * unit * 0.21, -unit * 0.36, unit * 0.11, unit * 0.7);
    }
    ctx.restore();
}
