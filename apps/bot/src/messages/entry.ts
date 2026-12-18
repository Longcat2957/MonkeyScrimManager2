import { MessageFlags } from 'discord.js';
import type { BotPublication } from '../../../../shared/bot-api.js';
import { card, CARD_COLORS, label, linkRow, POSITIONS, publicationUrl } from './shared.js';

export function renderEntry(publication: BotPublication, origin: URL) {
    const heading =
        publication.data.formationMethod === 'auction'
            ? '**경매 팀 구성 확정** · 출전 명단과 포지션은 경기별로 확정해요.'
            : '**팀 편성 확정**';
    const teams = publication.data.teams.map(
        (team) =>
            `### ${label(team.name)}\n` +
            team.players
                .map(
                    (player) =>
                        `${player.position ? POSITIONS[player.position] + ' · ' : ''}**${label(player.name, 40)}**`
                )
                .join('\n')
    );
    return {
        flags: MessageFlags.IsComponentsV2 as const,
        components: [
            card(`## ${label(publication.data.title, 50)}\n${heading}`, ...teams).setAccentColor(
                CARD_COLORS.success
            ),
            linkRow('웹에서 대진 보기', publicationUrl(origin, publication, '/bracket'))
        ],
        allowedMentions: { parse: [] as never[] }
    };
}
