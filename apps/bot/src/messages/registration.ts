import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    LabelBuilder,
    ModalBuilder,
    StringSelectMenuBuilder,
    TextInputBuilder,
    TextInputStyle
} from 'discord.js';
import { formatKstMinute } from '../commands/schedule.js';
import type { BotPosition } from '../../../../shared/bot-api.js';
import { notice, POSITIONS } from './shared.js';

export function standbyButton(scrimId: string, scheduledAt: string | null) {
    return new ButtonBuilder()
        .setCustomId(`registration-standby:${scrimId}:${scheduledAt ? Date.parse(scheduledAt) : 'unset'}`)
        .setLabel('늦게 합류 · 시각 변경')
        .setStyle(ButtonStyle.Secondary);
}

export function viewRegistrationButton(scrimId: string) {
    return new ButtonBuilder()
        .setCustomId(`registration-view:${scrimId}`)
        .setLabel('내 신청')
        .setStyle(ButtonStyle.Secondary);
}

export function registrationPrompt(message: string, button: ButtonBuilder) {
    const prompt = notice(message);
    return {
        ...prompt,
        components: [...prompt.components, new ActionRowBuilder<ButtonBuilder>().addComponents(button)]
    };
}

export function positionMenu(id: string, positions: readonly BotPosition[]) {
    // 다시 열 때 미리 선택된 라인이 저장한 희망 순서대로 보이게 한다.
    const choices = new Set([...positions, ...(Object.keys(POSITIONS) as BotPosition[])]);
    return new StringSelectMenuBuilder()
        .setCustomId(id)
        .setPlaceholder('희망 포지션 선택')
        .setMinValues(1)
        .setMaxValues(5)
        .addOptions(
            Array.from(choices, (value) => ({
                label: POSITIONS[value],
                value,
                default: positions.includes(value)
            }))
        );
}

export function registrationModal(
    id: string,
    positions: readonly BotPosition[],
    standby?: { scheduledAt: string; draft: string }
) {
    const modal = new ModalBuilder()
        .setCustomId(`registration-apply:${id}`)
        .setTitle(standby ? '늦게 합류 · 시각 변경' : '내전 참가 신청');
    if (standby) {
        const start = formatKstMinute(Date.parse(standby.scheduledAt));
        modal.addLabelComponents(
            new LabelBuilder()
                .setLabel('합류 가능 시각 (한국 시간)')
                .setDescription(
                    `지금과 시작(${start}) 이후로 입력하세요(예시 12일 23시 → 13일 00시). 모집 중 합류 시각부터 빈 선발석으로 자동 이동해요.`
                )
                .setTextInputComponent(
                    new TextInputBuilder()
                        .setCustomId('availableAt')
                        .setStyle(TextInputStyle.Short)
                        .setRequired(true)
                        .setMaxLength(16)
                        .setPlaceholder('YYYY-MM-DD HH:mm')
                        .setValue(standby.draft)
                )
        );
    }
    return modal.addLabelComponents(
        new LabelBuilder()
            .setLabel('희망 포지션')
            .setDescription(
                '선택한 라인 중 첫 번째가 주 포지션, 나머지는 부 포지션이에요. 비워 두거나 모두 고르면 상관없음이에요.'
            )
            .setStringSelectMenuComponent(
                positionMenu('positions', positions.length === 5 ? [] : positions)
                    .setPlaceholder('상관없음')
                    .setRequired(false)
                    .setMinValues(0)
            )
    );
}
