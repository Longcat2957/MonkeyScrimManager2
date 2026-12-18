import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import type { BotPublication } from '../../../../shared/bot-api.js';
import { card, CARD_COLORS, label, preferredPositionLabel, publicationUrl, STATUSES } from './shared.js';
import { standbyButton, viewRegistrationButton } from './registration.js';

export function renderRecruitment(publication: BotPublication, origin: URL) {
    const data = publication.data;
    const date = data.scheduledAt
        ? `<t:${Math.floor(Date.parse(data.scheduledAt) / 1000)}:F>`
        : data.status === 'recruit'
          ? '일정 미정 · 시작 시각 확정 후 늦은 합류 신청 가능'
          : '일정 미정';
    const selected = data.participants.filter((player) => player.status === 'selected');
    const standby = data.participants.filter((player) => player.status === 'standby');
    const roster = (players: typeof selected) =>
        players.length
            ? players
                  .map(
                      (player, index) =>
                          `\`${String(index + 1).padStart(2, '0')}.\` **${label(player.name, 40)}** · ${preferredPositionLabel(player.positions) || '포지션 미정'}`
                  )
                  .join('\n')
            : '없음';
    const heading =
        `## ${label(data.title, 50)}\n${date}\n` +
        `**${STATUSES[data.status]}** · ${data.teamCount}팀${data.hardFearless ? ' · 하드 피어리스' : ''}`;
    const colors = {
        recruit: data.selected >= data.teamCount * 5 ? CARD_COLORS.success : CARD_COLORS.info,
        preparing: CARD_COLORS.warning,
        ready: CARD_COLORS.success,
        in_progress: CARD_COLORS.info,
        completed: CARD_COLORS.success,
        ended_early: CARD_COLORS.warning,
        cancelled: CARD_COLORS.error
    };
    const open = data.status === 'recruit';
    const selectedFull = data.selected >= data.teamCount * 5;
    const full = selectedFull && data.selected + data.standby >= data.capacity;
    const controls = new ActionRowBuilder<ButtonBuilder>();
    if (open) {
        controls.addComponents(
            new ButtonBuilder()
                .setCustomId(`registration:${publication.scrimId}`)
                .setLabel(full ? '신청 정원 마감' : selectedFull ? '일반 참가 · 수동 대기' : '참가하기')
                .setStyle(ButtonStyle.Primary)
                .setDisabled(full),
            standbyButton(publication.scrimId, data.scheduledAt)
                .setLabel(full ? '합류 시각 변경' : '늦게 합류 · 시각 변경')
                .setDisabled(!data.scheduledAt)
        );
    }
    controls.addComponents(viewRegistrationButton(publication.scrimId));
    const web = new ButtonBuilder()
        .setLabel('웹에서 내전 보기')
        .setURL(publicationUrl(origin, publication))
        .setStyle(ButtonStyle.Link);
    const rows = [controls];
    if (open) {
        rows.push(
            new ActionRowBuilder<ButtonBuilder>().addComponents(
                web,
                new ButtonBuilder()
                    .setCustomId(`manual-registration:open:${publication.scrimId}`)
                    .setLabel('운영자 · 참가자 추가')
                    .setStyle(ButtonStyle.Secondary)
            )
        );
    } else controls.addComponents(web);
    const summary =
        `${heading} · 선발 ${data.selected}/${data.teamCount * 5} · 대기 ${data.standby}명` +
        (open ? '' : ' · 모집 마감으로 대기자 자동 이동 종료');
    return {
        flags: MessageFlags.IsComponentsV2 as const,
        components: [
            card(
                summary,
                `### 선발\n${roster(selected)}`,
                `### 대기 · 신청순\n${roster(standby)}`
            ).setAccentColor(colors[data.status]),
            ...rows
        ],
        allowedMentions: { parse: [] as never[] }
    };
}
