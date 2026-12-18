import { and, asc, count, eq, inArray, isNotNull, isNull, min, ne, sql } from 'drizzle-orm';
import {
    type AuctionLanes,
    type AuctionRiotProfile,
    type ChampionRef,
    type TargetProfile
} from '../../features/scrims/formation.ts';
import type { LolPosition } from '../../features/guild/types.ts';
import type { Transaction } from '../db/types.ts';
import { gameHistoryOrder } from '../records/game-history-order.ts';
import { AUCTION_FRESH_MS, auctionRankSeason } from '../riot/auction-season.ts';
import {
    gameParticipants,
    games,
    guildMembers,
    guildRiotAccounts,
    matches,
    riotAccounts,
    riotAuctionCache,
    riotAuctionJobParticipants,
    riotAuctionPeaks,
    type AuctionRank,
    roflParticipantDataV1,
    scrimBracketNodes,
    scrimParticipants,
    scrimRounds,
    scrims,
    userChampionPreferences,
    users
} from '../db/schema.ts';

export type AuctionChampionResolver = (id: string) => ChampionRef;
export type AuctionPreferredChampionResolver = (championId: number) => ChampionRef | null;

type OpenParticipant = Pick<typeof scrimParticipants.$inferSelect, 'id' | 'userId' | 'riotAccountId'>;

// JSON 캐시의 필드가 늘어나도 공개 응답에는 티어·단계·LP만 노출한다.
function publicRank(value: AuctionRank | null): AuctionRank | null {
    return value && { tier: value.tier, rank: value.rank, leaguePoints: value.leaguePoints };
}

async function publicRiotProfile(
    tx: Transaction,
    guildId: string,
    userId: string,
    { id, riotAccountId }: OpenParticipant,
    resolveChampion?: AuctionPreferredChampionResolver
): Promise<AuctionRiotProfile | null> {
    const [row] = await tx
        .select({
            platform: riotAccounts.platform,
            season: riotAuctionCache.rankSeason,
            current: riotAuctionCache.currentRank,
            rankFetchedAt: riotAuctionCache.rankFetchedAt,
            peak: riotAuctionPeaks.peak,
            games: riotAuctionCache.matchCount,
            champions: riotAuctionCache.champions,
            matchesFetchedAt: riotAuctionCache.matchesFetchedAt,
            job: riotAuctionJobParticipants.accountId
        })
        .from(guildRiotAccounts)
        .innerJoin(users, eq(users.id, guildRiotAccounts.userId))
        .innerJoin(
            guildMembers,
            and(
                eq(guildMembers.guildId, guildRiotAccounts.guildId),
                eq(guildMembers.userId, guildRiotAccounts.userId)
            )
        )
        .innerJoin(riotAccounts, eq(riotAccounts.id, guildRiotAccounts.riotAccountId))
        // 지역 변경 트랜잭션에서 캐시를 폐기하며, 지역 미확인 계정에는 성공값을 표시하지 않는다.
        .leftJoin(
            riotAuctionCache,
            and(eq(riotAuctionCache.accountId, riotAccounts.id), isNotNull(riotAccounts.platform))
        )
        .leftJoin(
            riotAuctionPeaks,
            and(
                eq(riotAuctionPeaks.accountId, riotAccounts.id),
                eq(riotAuctionPeaks.season, riotAuctionCache.rankSeason)
            )
        )
        .leftJoin(
            riotAuctionJobParticipants,
            and(
                eq(riotAuctionJobParticipants.accountId, riotAccounts.id),
                eq(riotAuctionJobParticipants.participantId, id)
            )
        )
        .where(
            and(
                eq(guildRiotAccounts.guildId, guildId),
                eq(guildRiotAccounts.userId, userId),
                // 지정 계정 연결이 해제되면 대표 계정으로 대체하지 않는다.
                riotAccountId !== null
                    ? eq(guildRiotAccounts.riotAccountId, riotAccountId)
                    : eq(guildRiotAccounts.isPrimary, true),
                eq(users.publicProfile, true),
                eq(users.publicRiotIds, true),
                isNull(users.withdrawnAt)
            )
        );
    if (!row) return null;
    const now = new Date();
    const season = auctionRankSeason(row.platform, now);
    const cutoff = now.getTime() - AUCTION_FRESH_MS;
    const rank =
        row.rankFetchedAt && (!season || row.season === season)
            ? {
                  current: publicRank(row.current),
                  peak: season && row.season === season ? publicRank(row.peak) : null,
                  fetchedAt: row.rankFetchedAt.toISOString(),
                  stale: row.rankFetchedAt.getTime() <= cutoff
              }
            : null;
    const recent =
        row.matchesFetchedAt && row.games !== null && row.champions
            ? {
                  games: row.games,
                  champions: row.champions.map(({ championId, count }) => ({
                      champion: resolveChampion?.(championId) ?? {
                          id: String(championId),
                          name: `챔피언 #${championId}`,
                          iconUrl: null
                      },
                      count
                  })),
                  fetchedAt: row.matchesFetchedAt.toISOString(),
                  stale: row.matchesFetchedAt.getTime() <= cutoff
              }
            : null;
    return rank || recent || row.job ? { rank, recent, pending: row.job !== null } : null;
}

// 후보 상세와 나머지 참가자의 집계가 같은 채택 ROFL·출전자·기록 순서를 사용한다.
function auctionGames(tx: Transaction, guildId: string, seasonId: string, userIds: string[]) {
    return tx
        .select({
            userId: scrimParticipants.userId,
            gameId: games.id,
            playedAt: games.startedAt,
            position: gameParticipants.position,
            side: gameParticipants.side,
            winnerSide: games.winnerSide,
            metadataId: gameParticipants.roflMetadataId,
            participantIndex: gameParticipants.roflParticipantIndex,
            ordinal: sql<number>`row_number() over (order by ${sql.join(gameHistoryOrder, sql`, `)})`.as(
                'ordinal'
            )
        })
        .from(gameParticipants)
        .innerJoin(
            games,
            and(
                eq(games.id, gameParticipants.gameId),
                eq(games.scrimId, gameParticipants.scrimId),
                eq(games.roflMetadataId, gameParticipants.roflMetadataId)
            )
        )
        .innerJoin(
            scrimParticipants,
            and(
                eq(scrimParticipants.id, gameParticipants.scrimParticipantId),
                eq(scrimParticipants.scrimId, gameParticipants.scrimId)
            )
        )
        .innerJoin(scrims, eq(scrims.id, games.scrimId))
        .innerJoin(matches, and(eq(matches.id, games.matchId), eq(matches.scrimId, scrims.id)))
        .leftJoin(scrimBracketNodes, eq(scrimBracketNodes.matchId, games.matchId))
        .leftJoin(scrimRounds, eq(scrimRounds.id, scrimBracketNodes.roundId))
        .where(
            and(
                eq(scrims.guildId, guildId),
                eq(scrims.mmrSeasonId, seasonId),
                inArray(scrimParticipants.userId, userIds),
                ne(scrims.status, 'cancelled'),
                ne(matches.status, 'cancelled'),
                eq(games.status, 'completed'),
                isNotNull(games.winnerSide)
            )
        )
        .as('auction_games');
}

function emptyLaneGames(): Record<LolPosition, number> {
    return { top: 0, jungle: 0, mid: 0, bot: 0, support: 0 };
}

// 출전 수가 같으면 승수 비교가 승률 비교와 같다. 둘 다 같을 때만 개인 전적 순서를 유지한다.
function mostPlayed(counts: Record<LolPosition, number>, laneWins: ReadonlyMap<LolPosition, number>) {
    let main: LolPosition | null = null;
    for (const [lane, wins] of laneWins) {
        if (
            !main ||
            counts[lane] > counts[main] ||
            (counts[lane] === counts[main] && wins > laneWins.get(main)!)
        ) {
            main = lane;
        }
    }
    return main;
}

/** 현재 후보의 상세 집계는 그대로 쓰고 나머지는 사용자별 최대 다섯 행만 받는다. */
export async function auctionPlayerLanes(
    tx: Transaction,
    guildId: string,
    seasonId: string | null,
    players: { participantId: string; userId: string | null }[],
    openId: string | undefined,
    profile: TargetProfile | null
) {
    const lanes = new Map<string, AuctionLanes>();
    if (!seasonId) return lanes;
    const participants = new Map<string, string>();
    for (const { participantId, userId } of players) {
        if (!userId) continue;
        if (participantId === openId && profile) {
            lanes.set(participantId, { mainLane: profile.mainLane, laneGames: profile.laneGames });
        } else {
            participants.set(userId, participantId);
        }
    }
    if (!participants.size) return lanes;
    const history = auctionGames(tx, guildId, seasonId, [...participants.keys()]);
    const rows = await tx
        .select({
            userId: history.userId,
            position: history.position,
            games: count(),
            wins: sql<number>`count(*) filter (where ${history.side} = ${history.winnerSide})`.mapWith(Number)
        })
        .from(history)
        .where(isNotNull(history.position))
        .groupBy(history.userId, history.position)
        .orderBy(asc(min(history.ordinal)));
    const byUser = Map.groupBy(rows, (row) => row.userId);
    for (const [userId, participantId] of participants) {
        const laneGames = emptyLaneGames();
        const laneWins = new Map<LolPosition, number>();
        for (const row of byUser.get(userId) ?? []) {
            if (!row.position) continue;
            laneGames[row.position] = row.games;
            laneWins.set(row.position, row.wins);
        }
        lanes.set(participantId, { mainLane: mostPlayed(laneGames, laneWins), laneGames });
    }
    return lanes;
}

/** 현재 계정 소유자가 아니라 해당 시즌의 실제 출전자에게 귀속된 경매 참고 전적을 읽는다. */
export async function auctionTargetProfile(
    tx: Transaction,
    guildId: string,
    seasonId: string | null,
    participant: OpenParticipant,
    champion: AuctionChampionResolver,
    preferredPosition: LolPosition | null = null,
    preferredChampion?: AuctionPreferredChampionResolver
): Promise<(TargetProfile & { recentChronologyKnown: boolean }) | null> {
    const { userId } = participant;
    if (!userId) return null;
    const riot = await publicRiotProfile(tx, guildId, userId, participant, preferredChampion);
    if (!seasonId) {
        if (!riot) return null;
        return {
            summary: null,
            mainLane: null,
            laneGames: null,
            championRecords: [],
            recentGames: [],
            recentChronologyKnown: false,
            preferredChampions: [],
            preferredChampionPosition: null,
            riot
        };
    }
    const history = auctionGames(tx, guildId, seasonId, [userId]);
    const records = await tx
        .select({
            gameId: history.gameId,
            playedAt: history.playedAt,
            position: history.position,
            side: history.side,
            winnerSide: history.winnerSide,
            championId: roflParticipantDataV1.champion
        })
        .from(history)
        .leftJoin(
            roflParticipantDataV1,
            and(
                eq(roflParticipantDataV1.roflMetadataId, history.metadataId),
                eq(roflParticipantDataV1.participantIndex, history.participantIndex)
            )
        )
        .orderBy(asc(history.ordinal));

    const laneGames = emptyLaneGames();
    const laneWins = new Map<LolPosition, number>();
    const champions = new Map<string, TargetProfile['championRecords'][number]>();
    let wins = 0;
    for (const record of records) {
        const won = record.side === record.winnerSide;
        if (won) wins++;
        if (record.position) {
            laneWins.set(record.position, (laneWins.get(record.position) ?? 0) + Number(won));
            laneGames[record.position]++;
        }
        if (record.championId) {
            const previous = champions.get(record.championId) ?? {
                champion: champion(record.championId),
                games: 0,
                wins: 0
            };
            previous.games++;
            if (won) previous.wins++;
            champions.set(record.championId, previous);
        }
    }
    const mainLane = mostPlayed(laneGames, laneWins);
    // 희망 포지션은 선호 목록 선택에만 사용하고 실제 출전·주력 포지션을 바꾸지 않는다.
    const preferredLane = preferredPosition ?? mainLane;
    const preferred =
        preferredLane && preferredChampion
            ? await tx
                  .select({ championId: userChampionPreferences.championId })
                  .from(userChampionPreferences)
                  .innerJoin(users, eq(users.id, userChampionPreferences.userId))
                  .where(
                      and(
                          eq(userChampionPreferences.userId, userId),
                          eq(userChampionPreferences.position, preferredLane),
                          eq(users.publicProfile, true),
                          isNull(users.withdrawnAt)
                      )
                  )
                  .orderBy(asc(userChampionPreferences.ordinal), asc(userChampionPreferences.championId))
                  .limit(10)
            : [];
    const preferredChampions = preferred.flatMap(({ championId }) => {
        const resolved = preferredChampion?.(championId);
        return resolved ? [resolved] : [];
    });
    return {
        summary: { games: records.length, wins, losses: records.length - wins },
        mainLane,
        laneGames,
        // MSM1 경매 프로필처럼 게임 수·승수·챔피언 ID 순으로 세 챔피언을 제공한다.
        championRecords: [...champions.values()]
            .sort(
                (left, right) =>
                    right.games - left.games ||
                    right.wins - left.wins ||
                    (left.champion.id < right.champion.id ? -1 : left.champion.id > right.champion.id ? 1 : 0)
            )
            .slice(0, 3),
        recentGames: records.slice(0, 8).map((record) => ({
            id: record.gameId,
            champion: record.championId
                ? champion(record.championId)
                : { id: 'unknown', name: '미확인', iconUrl: null },
            lane: record.position,
            win: record.side === record.winnerSide,
            playedAt: record.playedAt?.toISOString() ?? null
        })),
        recentChronologyKnown: records.every((record) => record.playedAt !== null),
        preferredChampions,
        preferredChampionPosition: preferredChampions.length ? preferredLane : null,
        riot
    };
}
