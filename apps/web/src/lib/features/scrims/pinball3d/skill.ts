import { clamp } from './course.ts';
import type { Projection } from './labels.ts';
import { SKILL_DURATION, SKILL_LEAD, type Snapshot } from './replay.ts';

const font = '"Noto Sans KR", sans-serif';

// 시간을 기준으로 그려 프레임을 건너뛰거나 중계 방식이 바뀌어도 같은 시점에 발동한다.
export function skillCutIn(
    ctx: CanvasRenderingContext2D,
    { kind, elapsed }: Snapshot['skill'],
    name: string,
    hero: Projection | undefined,
    width: number,
    height: number,
    spotlight: boolean
) {
    if (elapsed < -SKILL_LEAD || elapsed >= SKILL_DURATION) return;
    const ignite = kind === 'ignition';
    const title = ignite ? '점화' : '사이드 스텝';
    const accent = ignite ? '#ff9a38' : '#29f3ff';
    const light = ignite ? '#ffec9f' : '#befff9';
    const age = elapsed + SKILL_LEAD;
    const enter = 1 - (1 - clamp(age / 0.12)) ** 3;
    const release = clamp(elapsed / 0.42);
    const fade = clamp((SKILL_DURATION - elapsed) / 0.3);
    ctx.save();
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
        for (let i = 0; i < 3; i++) {
            const angle = age * (ignite ? 7 : -8) + (Math.PI * 2 * i) / 3;
            const r = size * (1.13 + 1.4 * (1 - charge)) + release * height * 0.84;
            ctx.globalAlpha = (1 - release) * enter;
            ctx.strokeStyle = light;
            ctx.lineWidth = Math.max(1.5, size * 0.044);
            ctx.beginPath();
            ctx.arc(0, 0, r, angle, angle + (ignite ? 1.45 : 1.97));
            ctx.stroke();
        }
        for (let i = 0; i < 48; i++) {
            const t = (i * 0.3751 + age * 2.8) % 1;
            const r = size * 1.12 + (elapsed < 0 ? (1 - t) ** 2 : t) * width * 0.65;
            const a = i * 2.4 + (ignite ? 0 : age * 0.5);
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
    const unit = Math.min(width / 15, height / 7, compact ? 23 : 58);
    const y = compact ? height - unit * 2.5 : height * 0.66;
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
    ctx.fillText(name, 0, -unit * 0.93, length * 0.75);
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
