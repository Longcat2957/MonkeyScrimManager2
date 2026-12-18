import { and, asc, between, eq, isNull, ne, or, sql } from 'drizzle-orm';
import type { GuildRanking, LolPosition, RankingEntry, RankingPage } from '../../features/guild/types.ts';
import type { Actor } from '../auth/types.ts';
import { publicDisplayName, readPublicIdentities } from '../accounts/public-identity.ts';
import type { Database } from '../db/types.ts';
import {
    gameMmrApplications,
    gameParticipants,
    games,
    guildMembers,
    lolPosition,
    matches,
    mmrLedgerEntries,
    scrimParticipants,
    scrims,
    userPositionMmr,
    users
} from '../db/schema.ts';
import { DomainError } from '../errors.ts';
import { readGuild } from '../scrims/queries.ts';
import { selectRecordSeason } from '../records/seasons.ts';

type RankingOptions = {
    offset: number;
    limit: number;
    userId: string | null;
    seasonId?: string | null;
};

export async function queryRankingPage(
    db: Database,
    actor: Actor | null,
    guildId: string,
    position: LolPosition,
    options: RankingOptions
): Promise<{ seasonName: string; page: RankingPage } | null> {
    if (!lolPosition.enumValues.includes(position)) {
        throw new DomainError('INVALID_INPUT', '순위 범위를 다시 확인해 주세요');
    }
    const ranking = await queryGuildRanking(db, actor, guildId, options, position);
    return ranking ? { seasonName: ranking.seasonName, page: ranking.positions[position] } : null;
}

/** 홈은 전 포지션을 한 번에, 추가 페이지는 해당 포지션만 집계한다. */
export async function queryGuildRanking(
    db: Database,
    actor: Actor | null,
    guildId: string,
    options: RankingOptions,
    position?: LolPosition
): Promise<GuildRanking | null> {
    if (
        !Number.isInteger(options.offset) ||
        options.offset < 0 ||
        options.offset > 1_000_000 ||
        !Number.isInteger(options.limit) ||
        options.limit < 1 ||
        options.limit > 100
    ) {
        throw new DomainError('INVALID_INPUT', '순위 범위를 다시 확인해 주세요');
    }
    return readGuild(db, actor, guildId, async (tx) => {
        const selection = await selectRecordSeason(tx, guildId, options.seasonId);
        const season = selection.seasons.find((row) => row.id === selection.selectedSeasonId);
        if (!season) return null;
        const ranked = tx.$with('ranked').as(
            tx
                .select({
                    position: userPositionMmr.position,
                    userId: users.id,
                    mmr: userPositionMmr.mmr,
                    rank: sql<number>`row_number() over (partition by ${userPositionMmr.position} order by ${userPositionMmr.mmr} desc, ${users.id} asc)::integer`.as(
                        'rank'
                    ),
                    games: sql<number>`count(${scrimParticipants.id})::integer`.as('game_count'),
                    wins: sql<number>`count(${scrimParticipants.id}) filter (where ${gameParticipants.side} = ${games.winnerSide})::integer`.as(
                        'wins'
                    )
                })
                .from(userPositionMmr)
                .innerJoin(users, eq(users.id, userPositionMmr.userId))
                .innerJoin(
                    guildMembers,
                    and(eq(guildMembers.guildId, guildId), eq(guildMembers.userId, users.id))
                )
                .leftJoin(
                    mmrLedgerEntries,
                    and(
                        eq(mmrLedgerEntries.ratingId, userPositionMmr.id),
                        eq(mmrLedgerEntries.kind, 'game_result')
                    )
                )
                .leftJoin(
                    gameMmrApplications,
                    and(
                        eq(gameMmrApplications.id, mmrLedgerEntries.applicationId),
                        isNull(gameMmrApplications.reversedAt)
                    )
                )
                .leftJoin(
                    games,
                    and(
                        eq(games.id, gameMmrApplications.gameId),
                        eq(games.roflMetadataId, gameMmrApplications.roflMetadataId),
                        eq(games.status, 'completed')
                    )
                )
                .leftJoin(matches, and(eq(matches.id, games.matchId), ne(matches.status, 'cancelled')))
                .leftJoin(
                    scrims,
                    and(
                        eq(scrims.id, matches.scrimId),
                        eq(scrims.guildId, guildId),
                        eq(scrims.mmrSeasonId, season.id),
                        ne(scrims.status, 'cancelled')
                    )
                )
                .leftJoin(
                    gameParticipants,
                    and(
                        eq(gameParticipants.gameId, games.id),
                        eq(gameParticipants.scrimId, scrims.id),
                        eq(gameParticipants.scrimParticipantId, mmrLedgerEntries.scrimParticipantId),
                        eq(gameParticipants.roflMetadataId, games.roflMetadataId),
                        eq(gameParticipants.position, userPositionMmr.position)
                    )
                )
                .leftJoin(
                    scrimParticipants,
                    and(
                        eq(scrimParticipants.id, gameParticipants.scrimParticipantId),
                        eq(scrimParticipants.userId, users.id)
                    )
                )
                .where(
                    and(
                        eq(userPositionMmr.seasonId, season.id),
                        position ? eq(userPositionMmr.position, position) : undefined
                    )
                )
                .groupBy(userPositionMmr.id, users.id)
                .having(sql`count(${scrimParticipants.id}) > 0`)
        );
        // 내 순위는 현재 페이지 밖에 있어도 같은 집계에서 읽는다.
        const lastRank = options.offset + options.limit;
        const rows = await tx
            .with(ranked)
            .select()
            .from(ranked)
            .where(
                or(
                    between(ranked.rank, options.offset + 1, lastRank + 1),
                    options.userId ? eq(ranked.userId, options.userId) : undefined
                )
            )
            .orderBy(asc(ranked.position), asc(ranked.rank));
        const identities = await readPublicIdentities(
            tx,
            rows.map((row) => row.userId),
            guildId
        );
        const entry = (row: (typeof rows)[number]): RankingEntry => {
            const identity = identities.get(row.userId)!;
            return {
                rank: row.rank,
                mmr: row.mmr,
                games: row.games,
                wins: row.wins,
                userId: identity.userId,
                identityKey: identity.identityKey,
                displayName: publicDisplayName(identity),
                iconUrl: identity.avatarUrl,
                isMe: row.userId === options.userId
            };
        };
        const positions = {} as GuildRanking['positions'];
        for (const key of lolPosition.enumValues) {
            const group = rows.filter((row) => row.position === key);
            const mine = group.find((row) => row.userId === options.userId);
            positions[key] = {
                entries: group.filter((row) => row.rank > options.offset && row.rank <= lastRank).map(entry),
                hasMore: group.some((row) => row.rank === lastRank + 1),
                me: mine ? entry(mine) : null
            };
        }
        return { seasonName: season.name, positions };
    });
}
