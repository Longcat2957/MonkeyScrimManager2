import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { unflatten } from 'devalue';
import { asc, eq, sql } from 'drizzle-orm';
import type { RecordSeasonSelection } from '../../../../src/lib/features/seasons.ts';
import type {
    AchievementBadge,
    AchievementRanking
} from '../../../../src/lib/features/players/achievements.ts';
import * as schema from '../../../../src/lib/server/db/schema.ts';
import { auctionTargetProfile } from '../../../../src/lib/server/scrims/auction-profile.ts';
import { champion } from '../../support/domain-fixtures.ts';
import { seedMatchFilterGame } from '../../support/http-match-filter-fixtures.ts';
import { createHttpRecordSeasonsFixture } from '../../support/http-record-seasons-fixtures.ts';
import { createHttpFixture, HTTP_IDS } from '../../support/http.ts';

type Fixture = Awaited<ReturnType<typeof createHttpFixture>>;
async function data<T>(f: Fixture, path: string, query = ''): Promise<T> {
    const response = await f.request(path + '/__data.json' + (query ? '?' + query : ''));
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { nodes: ({ type: string; data?: unknown[] } | null)[] };
    for (const node of payload.nodes.toReversed()) {
        if (node?.type !== 'data' || !node.data) continue;
        const result = unflatten(node.data) as Record<string, unknown>;
        if (Object.hasOwn(result, 'selectedSeasonId')) return result as T;
    }
    assert.fail('페이지의 시즌 선택 자료가 없습니다.');
}

test('공개 페이지와 추가 순위는 명시한 과거 시즌만 읽고 홈 운영 자료는 유지한다', async (t) => {
    const f = await createHttpRecordSeasonsFixture(t);
    type Player = RecordSeasonSelection & {
        overallGames: number;
        page: number;
        history: unknown[];
        position: string;
        mmr: { position: string; rating: number; games: number }[];
        badges: AchievementBadge[];
    };
    type Stats = RecordSeasonSelection & {
        empty: boolean;
        position?: string;
        minGames?: number;
        achievements: AchievementRanking[];
        kpis?: { games: number };
    };
    type Home = RecordSeasonSelection & {
        nextScrim: { scrim: { id: string } } | null;
        activeScrims: unknown;
        recentMatches: unknown;
        achievements: { ok: true; value: AchievementRanking[] };
        ranking: {
            ok: boolean;
            value: { seasonName: string; positions: Record<string, { entries: unknown[] }> };
        };
    };
    const beforeScores = await f.db.select().from(schema.userPositionMmr);
    const current = await data<Player>(f, f.paths.player);
    assert.equal(current.selectedSeasonId, f.currentSeason.id);
    assert.equal(current.overallGames, 0);
    assert.equal(current.mmr.find((row) => row.position === 'top')!.rating, 1500);
    const past = await data<Player>(
        f,
        f.paths.player,
        'season=' + f.previousSeason.id + '&position=top&page=2'
    );
    assert.equal(past.selectedSeasonId, f.previousSeason.id);
    assert.equal(past.overallGames, 1);
    assert.equal(past.position, 'top');
    assert.equal(past.page, 2);
    assert.equal(past.history.length, 0);
    assert.equal(past.mmr.find((row) => row.position === 'top')!.rating, 1516);
    const currentStats = await data<Stats>(f, f.paths.stats);
    assert.equal(currentStats.empty, true);
    assert.equal(currentStats.seasons.length, 2);
    const stats = await data<Stats>(
        f,
        f.paths.stats,
        'season=' + f.previousSeason.id + '&position=top&min=1&recent=1'
    );
    assert.equal(stats.empty, false);
    assert.equal(stats.kpis!.games, 1);
    assert.equal(stats.position, 'top');
    assert.equal(stats.minGames, 1);
    assert.ok(stats.achievements.some(({ id }) => id === 'season-champion-pool'));
    const homeCurrent = await data<Home>(f, f.paths.home);
    const homePast = await data<Home>(f, f.paths.home, 'season=' + f.previousSeason.id);
    assert.equal(homeCurrent.nextScrim!.scrim.id, f.currentRecruit.id);
    assert.deepEqual(homePast.nextScrim, homeCurrent.nextScrim);
    assert.deepEqual(homePast.activeScrims, homeCurrent.activeScrims);
    assert.deepEqual(homePast.recentMatches, homeCurrent.recentMatches);
    assert.deepEqual(homeCurrent.achievements, { ok: true, value: [] });
    assert.deepEqual(current.badges, []);
    const winners = stats.achievements.map((group) => ({
        ...group,
        entries: group.entries.filter(({ rank }) => rank === 1)
    }));
    assert.deepEqual(homePast.achievements, { ok: true, value: winners });
    const mine = winners.flatMap(({ entries, id, title }) =>
        entries.filter(({ userId }) => userId === HTTP_IDS.member).map(({ tied }) => ({ id, title, tied }))
    );
    assert.ok(mine.length > 0);
    assert.deepEqual(past.badges, mine);
    assert.equal(homePast.ranking.value.seasonName, f.previousSeason.name);
    assert.equal(homePast.ranking.value.positions.top!.entries.length, 2);
    assert.equal(homeCurrent.ranking.value.positions.top!.entries.length, 0);
    const page = await f.request(
        f.paths.ranking + '?season=' + f.previousSeason.id + '&position=top&offset=1'
    );
    assert.equal(page.status, 200);
    const ranking = await page.json();
    assert.equal(ranking.entries.length, 1);
    assert.equal(ranking.entries[0].rank, 2);
    assert.deepEqual(await f.db.select().from(schema.userPositionMmr), beforeScores);
});

test('개인 전적 두 페이지와 경매 8개 기록은 실제 시각·예정 시각·라운드·세트 순서로 조회한다', async (t) => {
    const f = await createHttpRecordSeasonsFixture(t, { games: 3 });
    const [undated, older, newer] = await f.db
        .select()
        .from(schema.games)
        .orderBy(asc(schema.games.gameNumber));
    await f.db
        .update(schema.games)
        .set({ startedAt: new Date('2026-10-01') })
        .where(eq(schema.games.id, older!.id));
    await f.db
        .update(schema.games)
        .set({ startedAt: new Date('2026-10-03') })
        .where(eq(schema.games.id, newer!.id));

    const [scheduled] = await f.db
        .insert(schema.scrims)
        .values({
            guildId: HTTP_IDS.guild,
            title: '예정 시각이 있는 내전',
            teamCount: 4,
            formationMethod: 'manual',
            status: 'completed',
            mmrSeasonId: f.previousSeason.id,
            expectedStartAt: new Date('2026-10-02')
        })
        .returning();
    const scrimId = scheduled!.id;
    const [player] = await f.db
        .insert(schema.scrimParticipants)
        .values({
            scrimId,
            userId: HTTP_IDS.member,
            displayName: '기록 선수'
        })
        .returning();
    const teams = await f.db
        .insert(schema.scrimTeams)
        .values([1, 2, 3].map((ordinal) => ({ scrimId, ordinal, name: ordinal + '팀' })))
        .returning();
    const bracketGames: string[] = [];
    for (const roundNumber of [1, 2]) {
        const [round] = await f.db
            .insert(schema.scrimRounds)
            .values({
                scrimId,
                roundNumber,
                label: roundNumber === 1 ? '준결승' : '결승',
                bestOf: 5
            })
            .returning();
        const [match] = await f.db
            .insert(schema.matches)
            .values({
                // ID 오름차순으로는 준결승이 먼저 나오게 해 라운드 정렬을 검증한다.
                id: `00000000-0000-4000-8000-00000000000${roundNumber}`,
                scrimId,
                teamAId: teams[0]!.id,
                teamBId: teams[roundNumber]!.id,
                bestOf: 5,
                status: 'completed',
                winnerTeamId: teams[0]!.id,
                isHardFearless: false
            })
            .returning();
        await f.db
            .insert(schema.scrimBracketNodes)
            .values({ scrimId, roundId: round!.id, matchNumber: 1, matchId: match!.id });
        for (let gameNumber = 1; gameNumber <= 5; gameNumber++) {
            const startedAt = roundNumber === 2 && gameNumber === 5 ? '2026-10-04' : null;
            const game = await seedMatchFilterGame(f.db, match!, gameNumber, startedAt);
            await f.db
                .insert(schema.roflParticipants)
                .values({ roflMetadataId: game.roflMetadataId, participantIndex: 0 });
            await f.db.insert(schema.gameParticipants).values({
                ...game,
                scrimId,
                scrimParticipantId: player!.id,
                displayName: player!.displayName,
                side: 'blue',
                position: 'top',
                roflParticipantIndex: 0
            });
            bracketGames.push(game.gameId);
        }
    }
    const [finalSet, ...scheduledSets] = bracketGames.toReversed();
    const expected = [finalSet, newer!.id, ...scheduledSets, older!.id, undated!.id];

    type History = { history: { gameId: string; playedAt: string | null }[]; recent: unknown[] };
    const query = 'season=' + f.previousSeason.id + '&position=top&page=';
    const first = await data<History>(f, f.paths.player, query + '1');
    const second = await data<History>(f, f.paths.player, query + '2');
    assert.deepEqual(
        first.history.map((game) => game.gameId),
        expected.slice(0, 10)
    );
    assert.deepEqual(
        second.history.map((game) => game.gameId),
        expected.slice(10)
    );
    assert.ok(first.history.slice(2).every((game) => game.playedAt === null));
    assert.deepEqual(first.recent, []);

    const profile = await f.db.transaction((tx) =>
        auctionTargetProfile(tx, HTTP_IDS.guild, f.previousSeason.id, player!, champion)
    );
    assert.deepEqual(
        profile!.recentGames.map((game) => game.id),
        expected.slice(0, 8)
    );
    assert.equal(profile!.recentChronologyKnown, false);
});

test('종료 시즌의 빈 상태에서도 선택을 유지하고 잘못된 시즌·서버 경계를 거절한다', async (t) => {
    const f = await createHttpFixture(t);
    await f.db
        .update(schema.mmrSeasons)
        .set({ endedAt: sql`greatest(now(), ${schema.mmrSeasons.startedAt})` })
        .where(eq(schema.mmrSeasons.id, f.season.id));
    const [foreign] = await f.db
        .insert(schema.mmrSeasons)
        .values({ guildId: HTTP_IDS.otherGuild, name: '다른 서버 시즌' })
        .returning();
    const paths = [
        '/g/' + HTTP_IDS.guild,
        '/g/' + HTTP_IDS.guild + '/stats',
        '/g/' + HTTP_IDS.guild + '/players/' + HTTP_IDS.member
    ];
    for (const path of paths) {
        const selected = await data<RecordSeasonSelection>(f, path, 'season=' + f.season.id);
        assert.equal(selected.selectedSeasonId, f.season.id);
        assert.equal(selected.seasons.length, 1);
        for (const value of ['', 'all', 'not-a-uuid'])
            assert.equal((await f.request(path + '?season=' + value)).status, 400);
        for (const value of [foreign!.id, randomUUID()])
            assert.equal((await f.request(path + '?season=' + value)).status, 404);
    }
    const ranking = '/g/' + HTTP_IDS.guild + '/ranking?position=top&offset=0';
    assert.equal((await f.request(ranking)).status, 404);
    const empty = await f.request(ranking + '&season=' + f.season.id);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { entries: [], me: null, hasMore: false });
    assert.equal((await f.request(ranking + '&season=' + foreign!.id)).status, 404);
    assert.equal((await f.request(ranking + '&season=all')).status, 400);
});
