import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { auctionPosition, LANES } from '../../../../src/lib/features/scrims/formation.ts';
import * as schema from '../../../../src/lib/server/db/schema.ts';
import { replaceMyChampionPreferences } from '../../../../src/lib/server/accounts/champions.ts';
import { linkRiotAccount } from '../../../../src/lib/server/accounts/service.ts';
import { auctionRankSeason, AUCTION_FRESH_MS } from '../../../../src/lib/server/riot/auction-season.ts';
import { enqueueAuctionJobs } from '../../../../src/lib/server/riot/auction-cache.ts';
import {
    parseChampionPreferenceCatalog,
    preferredChampionResolver
} from '../../../../src/lib/server/ddragon/champion-preferences.ts';
import {
    drawAuctionLot,
    getAuction,
    passAuctionLot,
    restoreAuctionUnsold,
    revertAuctionLot,
    saveAuctionSetup,
    startAuction
} from '../../../../src/lib/server/scrims/auction.ts';
import { champion, createFormationFixture, createGameFixture } from '../../support/domain-fixtures.ts';

async function fixture(t: TestContext) {
    const f = await createGameFixture(t);
    const [current] = await f.db
        .insert(schema.scrims)
        .values({
            guildId: f.guildId,
            mmrSeasonId: f.season.id,
            title: '현재 경매',
            teamCount: 2,
            status: 'preparing',
            formationMethod: 'auction'
        })
        .returning();
    const scrimId = current!.id;
    const teams = await f.db
        .insert(schema.scrimTeams)
        .values([1, 2].map((ordinal) => ({ scrimId, ordinal, name: `${ordinal}팀` })))
        .returning();
    const participants = await f.db
        .insert(schema.scrimParticipants)
        .values(
            f.users.slice(0, 10).map((user, index) => ({
                scrimId,
                userId: user.id,
                displayName: `현재 이름 ${index}`,
                riotAccountId: f.accounts[index]!.id
            }))
        )
        .returning();
    await f.db.insert(schema.scrimParticipantRegistrations).values(
        participants.map((participant) => ({
            scrimParticipantId: participant.id,
            status: 'selected' as const
        }))
    );
    const row = async () =>
        (await f.db.select().from(schema.scrims).where(eq(schema.scrims.id, scrimId)))[0]!;
    const revision = async () => ({ expectedRevision: (await row()).revision });
    const view = async () => (await getAuction(f.db, null, f.guildId, scrimId, undefined, champion))!;
    const draw = async () => {
        await saveAuctionSetup(
            f.db,
            f.manager,
            f.guildId,
            scrimId,
            {
                ...(await revision()),
                teams: teams.map((_, index) => ({
                    captainId: participants[index + 8]!.id,
                    startPoints: 100
                }))
            },
            f.access
        );
        await startAuction(f.db, f.manager, f.guildId, scrimId, await revision(), f.access);
        await drawAuctionLot(f.db, f.manager, f.guildId, scrimId, await revision(), f.access);
        const state = await view();
        return {
            state,
            userId: state.openLot!.userId!,
            participantId: state.openLot!.participantId,
            index: f.users.findIndex((user) => user.id === state.openLot!.userId)
        };
    };
    return { ...f, currentScrimId: scrimId, currentParticipants: participants, view, draw, revision };
}

test('희망 무관과 다른 라인 희망 모두 가장 많이 출전한 라인의 점수를 표시한다', async (t) => {
    const f = await fixture(t);
    const player = f.currentParticipants[2]!;
    const preference = eq(schema.scrimParticipantPreferences.scrimParticipantId, player.id);
    const current = async () => (await f.view()).players.find((row) => row.participantId === player.id)!;
    await f.db
        .insert(schema.scrimParticipantPreferences)
        .values(
            LANES.map((position, index) => ({ scrimParticipantId: player.id, position, priority: index + 1 }))
        );
    assert.deepEqual(auctionPosition(await current()), { lane: null, label: '포지션 기록 없음', mmr: null });
    await f.db.insert(schema.userPositionMmr).values([
        { userId: player.userId!, seasonId: f.season.id, position: 'mid', mmr: 1580 },
        { userId: player.userId!, seasonId: f.season.id, position: 'top', mmr: 1620 }
    ]);
    // 승률은 탑(1승)이 더 높아도 출전 수가 더 많은 미드(2패)가 우선이다.
    await f.createGame(f.db, 1, f.match.id, 'a', { winnerSide: 'red' });
    await f.createGame(f.db, 2, f.match.id, 'a', { winnerSide: 'red' });
    const last = await f.createGame(f.db, 3, f.match.id, 'a', { startedAt: new Date() });
    await f.db
        .update(schema.gameParticipants)
        .set({ position: null })
        .where(
            and(
                eq(schema.gameParticipants.gameId, last.id),
                eq(schema.gameParticipants.roflParticipantIndex, 0)
            )
        );
    await f.db
        .update(schema.gameParticipants)
        .set({ position: 'top' })
        .where(
            and(
                eq(schema.gameParticipants.gameId, last.id),
                eq(schema.gameParticipants.roflParticipantIndex, 2)
            )
        );
    const expected = { lane: 'mid', label: '주력 미드', mmr: 1580 };
    const any = await current();
    assert.deepEqual(any.laneGames, { top: 1, jungle: 0, mid: 2, bot: 0, support: 0 });
    assert.deepEqual(auctionPosition(any), expected);
    await f.db.delete(schema.scrimParticipantPreferences).where(preference);
    await f.db
        .insert(schema.scrimParticipantPreferences)
        .values({ scrimParticipantId: player.id, position: 'top', priority: 1 });
    const top = await current();
    assert.deepEqual(top.positions, ['top']);
    assert.deepEqual(auctionPosition(top), expected);
    await f.db.update(schema.matches).set({ status: 'cancelled' }).where(eq(schema.matches.id, f.match.id));
    assert.deepEqual(auctionPosition(await current()), { lane: null, label: '포지션 기록 없음', mmr: null });
    await f.db.update(schema.scrims).set({ mmrSeasonId: null }).where(eq(schema.scrims.id, f.currentScrimId));
    assert.deepEqual(auctionPosition(await current()), { lane: null, label: '포지션 미확인', mmr: null });
});

test('10인과 20인 경매에서 선발자 전체의 출전 라인을 한 번만 집계한다', async (t) => {
    for (const teamCount of [2, 4] as const) {
        const f = await createFormationFixture(t, teamCount, 'auction');
        let queries = 0;
        const db = drizzle({
            client: f.pool,
            schema,
            logger: {
                logQuery(query) {
                    if (query.includes('from "game_participants"')) queries++;
                }
            }
        });
        const setup = await getAuction(db, null, f.guildId, f.scrimId);
        assert.equal(setup?.players.length, teamCount * 5);
        assert.equal(queries, 1);
    }
});

test('공개 경매는 현재 후보의 실제 0기록을 제공하고 후보가 없으면 조회하지 않는다', async (t) => {
    const f = await fixture(t);
    assert.equal((await f.view()).openProfile, null);
    const target = await f.draw();
    assert.ok(target.state.openProfile);
    assert.deepEqual(target.state.openProfile.summary, { games: 0, wins: 0, losses: 0 });
    assert.equal(target.state.openProfile.mainLane, null);
    assert.deepEqual(target.state.openProfile.laneGames, {
        top: 0,
        jungle: 0,
        mid: 0,
        bot: 0,
        support: 0
    });
    assert.deepEqual(target.state.openProfile.championRecords, []);
    assert.deepEqual(target.state.openProfile.recentGames, []);
    assert.deepEqual(target.state.openProfile.preferredChampions, []);
    assert.deepEqual(target.state.openProfile.riot, { rank: null, recent: null, pending: true });
    assert.deepEqual(
        (await f.db.select().from(schema.riotAuctionJobs)).map((job) => job.accountId),
        [f.accounts[target.index]!.id]
    );
    const before = await f.revision();
    assert.deepEqual((await f.view()).openProfile, target.state.openProfile);
    assert.deepEqual(await f.revision(), before);
});

test('재호명은 현재 후보의 만료된 자료만 예약하고 되돌리기는 재시도 대기를 보존한다', async (t) => {
    const f = await fixture(t);
    const now = new Date();
    await f.db.update(schema.riotAccounts).set({ platform: 'kr' });
    await f.db.insert(schema.riotAuctionCache).values(
        f.accounts.map(({ id }) => ({
            accountId: id,
            rankSeason: auctionRankSeason('kr', now),
            rankFetchedAt: now,
            matchesFetchedAt: now,
            matchCount: 0,
            champions: []
        }))
    );
    const target = await f.draw();
    const accountId = f.accounts[target.index]!.id;
    const jobs = () => f.db.select().from(schema.riotAuctionJobs);
    assert.deepEqual(await jobs(), []);
    const pass = async (lotId: string) =>
        passAuctionLot(
            f.db,
            f.manager,
            f.guildId,
            f.currentScrimId,
            { ...(await f.revision()), lotId },
            f.access
        );
    await pass(target.state.openLotId!);
    await f.db
        .update(schema.riotAuctionCache)
        .set({ matchesFetchedAt: new Date(Date.now() - AUCTION_FRESH_MS) });
    await restoreAuctionUnsold(
        f.db,
        f.manager,
        f.guildId,
        f.currentScrimId,
        {
            ...(await f.revision()),
            participantId: target.participantId
        },
        f.access
    );
    const queued = await jobs();
    assert.equal(queued.length, 1);
    assert.equal(queued[0]!.accountId, accountId);
    assert.equal(queued[0]!.rankDueAt, null);
    assert.ok(queued[0]!.matchDueAt);
    const current = await f.view();
    assert.ok(current.openProfile?.riot?.recent?.stale);
    assert.ok(current.openProfile.riot.pending);
    await pass(current.openLotId!);
    const retryAt = new Date(now.getTime() + 60_000);
    await f.db.update(schema.riotAuctionJobs).set({ matchDueAt: retryAt });
    await f.db.update(schema.riotAuctionCache).set({ rankFetchedAt: new Date(0) });
    await revertAuctionLot(f.db, f.manager, f.guildId, f.currentScrimId, await f.revision(), f.access);
    const reopened = await jobs();
    assert.equal(reopened.length, 1);
    assert.ok(reopened[0]!.rankDueAt);
    assert.deepEqual(reopened[0]!.matchDueAt, retryAt);
    assert.deepEqual(
        (await f.db.select().from(schema.riotAuctionJobParticipants)).map((row) => row.participantId),
        [target.participantId]
    );
});

test('경매 참고 전적은 희망 위치와 별개인 실출전·진영 승패·실제 null을 보존한다', async (t) => {
    const f = await fixture(t);
    const first = await f.createGame(f.db, 1, f.match.id, 'a', {
        startedAt: new Date('2026-01-01T00:00:00Z'),
        champion: 'Ahri'
    });
    const second = await f.createGame(f.db, 2, f.match.id, 'b', { missingStats: true });
    const target = await f.draw();
    await f.db.insert(schema.scrimParticipantPreferences).values({
        scrimParticipantId: target.participantId,
        position: LANES[(target.index + 1) % 5]!,
        priority: 1
    });
    await f.db
        .update(schema.gameParticipants)
        .set({ position: null })
        .where(
            and(
                eq(schema.gameParticipants.gameId, second.id),
                eq(schema.gameParticipants.scrimParticipantId, f.participants[target.index]!.id)
            )
        );
    const profile = (await f.view()).openProfile!;
    assert.deepEqual(profile.summary, { games: 2, wins: 1, losses: 1 });
    assert.equal(profile.mainLane, LANES[target.index % 5]);
    assert.ok(profile.laneGames);
    assert.equal(profile.laneGames[LANES[target.index % 5]!], 1);
    assert.equal(
        Object.values(profile.laneGames).reduce((sum, games) => sum + games, 0),
        1
    );
    assert.deepEqual(profile.championRecords, [
        { champion: champion('Ahri'), games: 1, wins: target.index < 5 ? 1 : 0 }
    ]);
    assert.deepEqual(profile.recentGames, [
        {
            id: first.id,
            champion: champion('Ahri'),
            lane: LANES[target.index % 5],
            win: target.index < 5,
            playedAt: '2026-01-01T00:00:00.000Z'
        },
        {
            id: second.id,
            champion: { id: 'unknown', name: '미확인', iconUrl: null },
            lane: null,
            win: target.index >= 5,
            playedAt: null
        }
    ]);
    assert.equal(profile.recentChronologyKnown, false);
    assert.deepEqual(profile.preferredChampions, []);
    assert.deepEqual(profile.riot, { rank: null, recent: null, pending: true });
});

test('경매는 MSM1처럼 상위 세 챔피언과 여덟 게임만 제공하고 전체 승패는 유지한다', async (t) => {
    const f = await fixture(t);
    const [other] = await f.db.insert(schema.matches).values(f.matchValues).returning();
    const picks = ['Ahri', 'Zed', 'Ahri', 'Lux', 'Ahri', 'Zed', 'Ashe', 'Ahri', 'Lux', 'Zed'];
    const ids: string[] = [];
    for (const [index, pick] of picks.entries()) {
        const game = await f.createGame(f.db, (index % 5) + 1, index < 5 ? f.match.id : other!.id, 'a', {
            startedAt: new Date(Date.UTC(2026, 0, index + 1)),
            champion: pick,
            winnerSide: index % 2 ? 'red' : 'blue'
        });
        ids.push(game.id);
    }
    await f.draw();
    const profile = (await f.view()).openProfile!;
    assert.deepEqual(profile.summary, { games: 10, wins: 5, losses: 5 });
    assert.deepEqual(
        profile.championRecords.map((record) => [record.champion.id, record.games]),
        [
            ['Ahri', 4],
            ['Zed', 3],
            ['Lux', 2]
        ]
    );
    assert.deepEqual(
        profile.recentGames.map((game) => game.id),
        ids.slice(2).reverse()
    );
    assert.equal(profile.recentChronologyKnown, true);
});

test('출전 수가 같으면 승률로, 승률도 같으면 전적 순서로 주력 라인과 MMR을 고른다', async (t) => {
    for (const sameRate of [false, true]) {
        const f = await fixture(t);
        const target = await f.draw();
        const previousLane = LANES[target.index % 5]!;
        const side = target.index < 5 ? 'blue' : 'red';
        await f.createGame(f.db, 1, f.match.id, 'a', {
            winnerSide: side,
            startedAt: new Date('2026-01-01T00:00:00Z')
        });
        const second = await f.createGame(f.db, 2, f.match.id, 'a', {
            winnerSide: sameRate ? side : side === 'blue' ? 'red' : 'blue',
            startedAt: new Date('2026-02-01T00:00:00Z')
        });
        const otherIndex = Math.floor(target.index / 5) * 5 + ((target.index + 1) % 5);
        const recentLane = LANES[(target.index + 1) % 5]!;
        await f.db
            .update(schema.gameParticipants)
            .set({ position: null })
            .where(
                and(
                    eq(schema.gameParticipants.gameId, second.id),
                    eq(schema.gameParticipants.scrimParticipantId, f.participants[otherIndex]!.id)
                )
            );
        await f.db
            .update(schema.gameParticipants)
            .set({ position: recentLane })
            .where(
                and(
                    eq(schema.gameParticipants.gameId, second.id),
                    eq(schema.gameParticipants.scrimParticipantId, f.participants[target.index]!.id)
                )
            );
        await f.db.insert(schema.userPositionMmr).values([
            { userId: target.userId, seasonId: f.season.id, position: previousLane, mmr: 1380 },
            { userId: target.userId, seasonId: f.season.id, position: recentLane, mmr: 1670 }
        ]);
        await f.db.insert(schema.scrimParticipantPreferences).values({
            scrimParticipantId: target.participantId,
            position: sameRate ? previousLane : recentLane,
            priority: 1
        });
        const expected = sameRate ? recentLane : previousLane;
        const view = await f.view();
        const profile = view.openProfile!;
        assert.ok(profile.laneGames);
        assert.equal(profile.laneGames[previousLane], 1);
        assert.equal(profile.laneGames[recentLane], 1);
        assert.equal(profile.mainLane, expected);
        const open = view.openLot!;
        assert.equal(open.mainLane, expected);
        assert.equal(auctionPosition(open).mmr, sameRate ? 1670 : 1380);
        assert.deepEqual(open.laneGames, profile.laneGames);
        await passAuctionLot(
            f.db,
            f.manager,
            f.guildId,
            f.currentScrimId,
            { ...(await f.revision()), lotId: target.state.openLotId! },
            f.access
        );
        const unsold = (await f.view()).unsold[0]!;
        assert.equal(unsold.mainLane, expected);
        assert.deepEqual(auctionPosition(unsold), auctionPosition(open));
        assert.deepEqual(unsold.laneGames, profile.laneGames);
    }
});

test('활성 시즌이 바뀌어도 경매에 고정한 시즌의 참고 전적을 읽는다', async (t) => {
    const f = await fixture(t);
    await f.createGame(f.db, 1);
    await f.draw();
    await f.db
        .update(schema.mmrSeasons)
        .set({ endedAt: new Date() })
        .where(eq(schema.mmrSeasons.id, f.season.id));
    const [next] = await f.db
        .insert(schema.mmrSeasons)
        .values({ guildId: f.guildId, name: '다음 시즌' })
        .returning();
    assert.equal((await f.view()).openProfile!.summary?.games, 1);
    await f.db.update(schema.scrims).set({ mmrSeasonId: next!.id }).where(eq(schema.scrims.id, f.scrimId));
    assert.equal((await f.view()).openProfile!.summary?.games, 0);
    const [other] = await f.db
        .insert(schema.mmrSeasons)
        .values({ guildId: f.otherGuildId, name: '다른 서버 시즌' })
        .returning();
    await f.db
        .update(schema.scrims)
        .set({ guildId: f.otherGuildId, mmrSeasonId: other!.id })
        .where(eq(schema.scrims.id, f.scrimId));
    assert.equal((await f.view()).openProfile!.summary?.games, 0);
});

test('미완료·취소 세트와 취소 부모는 제외하며 중도 종료의 유효 결과는 유지한다', async (t) => {
    const f = await fixture(t);
    await f.createGame(f.db, 1);
    const pending = await f.createGame(f.db, 2);
    await f.db
        .update(schema.games)
        .set({ status: 'pending', winnerSide: null })
        .where(eq(schema.games.id, pending.id));
    const cancelled = await f.createGame(f.db, 3);
    await f.db
        .update(schema.games)
        .set({ status: 'cancelled', winnerSide: null })
        .where(eq(schema.games.id, cancelled.id));
    await f.draw();
    assert.equal((await f.view()).openProfile!.summary?.games, 1);
    await f.db.update(schema.matches).set({ status: 'cancelled' }).where(eq(schema.matches.id, f.match.id));
    assert.equal((await f.view()).openProfile!.summary?.games, 0);
    await f.db.update(schema.matches).set({ status: 'ended_early' }).where(eq(schema.matches.id, f.match.id));
    assert.equal((await f.view()).openProfile!.summary?.games, 1);
    await f.db.update(schema.scrims).set({ status: 'cancelled' }).where(eq(schema.scrims.id, f.scrimId));
    assert.equal((await f.view()).openProfile!.summary?.games, 0);
    await f.db.update(schema.scrims).set({ status: 'ended_early' }).where(eq(schema.scrims.id, f.scrimId));
    assert.equal((await f.view()).openProfile!.summary?.games, 1);
});

test('계정 소유자 변경은 당시 사용자의 경매 참고 기록을 바꾸지 않는다', async (t) => {
    const f = await fixture(t);
    await f.createGame(f.db, 1);
    const target = await f.draw();
    const before = (await f.view()).openProfile;
    await f.db
        .update(schema.guildRiotAccounts)
        .set({ userId: f.users[15]!.id, isPrimary: false })
        .where(
            and(
                eq(schema.guildRiotAccounts.guildId, f.guildId),
                eq(schema.guildRiotAccounts.riotAccountId, f.accounts[target.index]!.id)
            )
        );
    assert.deepEqual((await f.view()).openProfile, { ...before, riot: null });
});

test('후보의 사용자나 시즌 귀속이 미확인이면 임의의 0기록을 만들지 않는다', async (t) => {
    const f = await fixture(t);
    const target = await f.draw();
    await f.db
        .update(schema.scrimParticipants)
        .set({ userId: null })
        .where(eq(schema.scrimParticipants.id, target.participantId));
    assert.equal((await f.view()).openProfile, null);
    await f.db
        .update(schema.scrimParticipants)
        .set({ userId: target.userId })
        .where(eq(schema.scrimParticipants.id, target.participantId));
    await f.db.update(schema.scrims).set({ mmrSeasonId: null }).where(eq(schema.scrims.id, f.currentScrimId));
    assert.equal((await f.view()).openProfile?.summary, null);
    await f.db.update(schema.users).set({ publicRiotIds: false }).where(eq(schema.users.id, target.userId));
    assert.equal((await f.view()).openProfile, null);
});

const preferenceCatalog = parseChampionPreferenceCatalog(
    {
        data: {
            Ahri: { id: 'Ahri', key: '103', name: '아리' },
            Lux: { id: 'Lux', key: '99', name: '럭스' },
            Garen: { id: 'Garen', key: '86', name: '가렌' }
        }
    },
    '26.21.1'
);
const preferenceDependencies = { catalog: async () => preferenceCatalog };
const preferenceResolver = preferredChampionResolver(preferenceCatalog);

test('현재 경매 후보는 희망 포지션의 저장 순서와 실제 카탈로그만 표시하며 전적·경매 상태를 바꾸지 않는다', async (t) => {
    const f = await fixture(t);
    const target = await f.draw();
    await f.db
        .insert(schema.scrimParticipantPreferences)
        .values({ scrimParticipantId: target.participantId, position: 'mid', priority: 1 });
    const before = {
        revision: await f.revision(),
        games: await f.db.select().from(schema.games),
        ratings: await f.ratings()
    };
    await replaceMyChampionPreferences(
        f.db,
        { userId: target.userId, isServiceAdmin: false },
        { position: 'mid', championIds: [99, 103] },
        preferenceDependencies
    );
    await f.db
        .insert(schema.userChampionPreferences)
        .values({ userId: target.userId, position: 'mid', championId: 999999, ordinal: 3 });
    const profile = (await getAuction(
        f.db,
        null,
        f.guildId,
        f.currentScrimId,
        undefined,
        champion,
        preferenceResolver
    ))!.openProfile!;
    assert.equal(profile.mainLane, null);
    assert.deepEqual(profile.summary, { games: 0, wins: 0, losses: 0 });
    assert.equal(profile.preferredChampionPosition, 'mid');
    assert.deepEqual(
        profile.preferredChampions.map((entry) => entry.id),
        ['Lux', 'Ahri']
    );
    assert.equal(profile.preferredChampions[0]!.name, '럭스');
    assert.ok(profile.preferredChampions[0]!.iconUrl?.endsWith('/Lux.png'));
    assert.deepEqual(
        {
            revision: await f.revision(),
            games: await f.db.select().from(schema.games),
            ratings: await f.ratings()
        },
        before
    );
});

test('희망 위치가 없으면 실제 주력 포지션의 선호를 읽고 비공개·탈퇴 프로필은 숨긴다', async (t) => {
    const f = await fixture(t);
    const game = await f.createGame(f.db, 1);
    await f.apply(game.id);
    const target = await f.draw();
    const lane = LANES[target.index % 5]!;
    await replaceMyChampionPreferences(
        f.db,
        { userId: target.userId, isServiceAdmin: false },
        { position: lane, championIds: [86, 103] },
        preferenceDependencies
    );
    const read = async () =>
        (await getAuction(f.db, null, f.guildId, f.currentScrimId, undefined, champion, preferenceResolver))!
            .openProfile!;
    const visible = await read();
    assert.equal(visible.preferredChampionPosition, lane);
    assert.equal(visible.mainLane, lane);
    assert.deepEqual(
        visible.preferredChampions.map((entry) => entry.id),
        ['Garen', 'Ahri']
    );
    const before = {
        games: await f.db.select().from(schema.games),
        ratings: await f.ratings(),
        revision: await f.revision()
    };
    for (const change of [
        { publicProfile: false },
        { publicProfile: false, publicRiotIds: false, isServiceAdmin: false, withdrawnAt: new Date() }
    ]) {
        await f.db.update(schema.users).set(change).where(eq(schema.users.id, target.userId));
        const profile = await read();
        assert.deepEqual(profile.preferredChampions, []);
        assert.equal(profile.preferredChampionPosition, null);
        assert.deepEqual(profile.summary, visible.summary);
        assert.deepEqual(profile.championRecords, visible.championRecords);
    }
    assert.deepEqual(
        {
            games: await f.db.select().from(schema.games),
            ratings: await f.ratings(),
            revision: await f.revision()
        },
        before
    );
});

test('Riot 전적은 내전 시즌 없이도 부분 성공·마지막 성공 시각·이번 시즌 관측 최고를 구분한다', async (t) => {
    const f = await fixture(t);
    const target = await f.draw();
    const accountId = f.accounts[target.index]!.id;
    const now = new Date('2026-10-15T12:00:00.000Z');
    const old = new Date(now.getTime() - 40 * 60_000);
    t.mock.timers.enable({ apis: ['Date'], now });
    await f.db
        .update(schema.riotAccounts)
        .set({ platform: 'kr' })
        .where(eq(schema.riotAccounts.id, accountId));
    await f.db.update(schema.scrims).set({ mmrSeasonId: null }).where(eq(schema.scrims.id, f.currentScrimId));
    await f.db
        .delete(schema.riotAuctionJobParticipants)
        .where(eq(schema.riotAuctionJobParticipants.accountId, accountId));
    assert.equal((await f.view()).openProfile, null);
    await f.db.transaction((tx) => enqueueAuctionJobs(tx, f.currentScrimId, target.participantId));
    const read = async () =>
        (await getAuction(f.db, null, f.guildId, f.currentScrimId, undefined, champion, preferenceResolver))!
            .openProfile!;
    assert.deepEqual((await read()).riot, { rank: null, recent: null, pending: true });
    const current = { tier: 'EMERALD', rank: 'I', leaguePoints: 70 };
    const peak = { tier: 'DIAMOND', rank: 'IV', leaguePoints: 20 };
    const raw = { ...current, puuid: f.accounts[target.index]!.puuid };
    await f.db.insert(schema.riotAuctionCache).values({
        accountId,
        rankSeason: '2026-S3',
        currentRank: raw,
        rankFetchedAt: now
    });
    await f.db.insert(schema.riotAuctionPeaks).values({ accountId, season: '2026-S3', peak });
    const partial = await read();
    assert.equal(partial.summary, null);
    assert.equal(partial.laneGames, null);
    assert.deepEqual(partial.riot, {
        rank: { current, peak, fetchedAt: now.toISOString(), stale: false },
        recent: null,
        pending: true
    });
    await f.db
        .update(schema.riotAuctionCache)
        .set({
            currentRank: null,
            matchCount: 8,
            champions: [
                { championId: 103, count: 4 },
                { championId: 99, count: 4 }
            ],
            matchesFetchedAt: old
        })
        .where(eq(schema.riotAuctionCache.accountId, accountId));
    await f.db.delete(schema.riotAuctionJobs).where(eq(schema.riotAuctionJobs.accountId, accountId));
    const complete = (await read()).riot!;
    assert.deepEqual(complete.rank, { current: null, peak, fetchedAt: now.toISOString(), stale: false });
    assert.deepEqual(complete.recent, {
        games: 8,
        champions: [
            { champion: preferenceResolver(103), count: 4 },
            { champion: preferenceResolver(99), count: 4 }
        ],
        fetchedAt: old.toISOString(),
        stale: true
    });
    assert.equal(complete.pending, false);
    await f.db
        .update(schema.riotAuctionCache)
        .set({
            rankSeason: '2026-S2',
            matchCount: 0,
            champions: [],
            matchesFetchedAt: now
        })
        .where(eq(schema.riotAuctionCache.accountId, accountId));
    const empty = (await read()).riot!;
    assert.equal(empty.rank, null);
    assert.deepEqual(empty.recent, { games: 0, champions: [], fetchedAt: now.toISOString(), stale: false });
});

test('현재 길드 소유권과 공개 설정을 잃으면 Riot 성공값과 대기 상태를 모두 숨긴다', async (t) => {
    const f = await fixture(t);
    const { participantId, userId, index } = await f.draw();
    const account = f.accounts[index]!;
    const link = and(
        eq(schema.guildRiotAccounts.guildId, f.guildId),
        eq(schema.guildRiotAccounts.riotAccountId, account.id)
    );
    await f.db
        .update(schema.riotAccounts)
        .set({ platform: 'kr' })
        .where(eq(schema.riotAccounts.id, account.id));
    await f.db.insert(schema.riotAuctionCache).values({
        accountId: account.id,
        rankSeason: auctionRankSeason('kr'),
        rankFetchedAt: new Date()
    });
    const read = async () => (await f.view()).openProfile!.riot;
    const original = await read();
    assert.ok(original?.pending && original.rank);
    const serialized = JSON.stringify(original);
    for (const secret of [userId, account.id, account.puuid, account.gameName!, account.tagLine!]) {
        assert.ok(!serialized.includes(secret));
    }
    const user = eq(schema.users.id, userId);
    for (const flags of [
        { publicProfile: false, publicRiotIds: true },
        { publicProfile: true, publicRiotIds: false },
        { publicProfile: false, publicRiotIds: false, withdrawnAt: new Date(), isServiceAdmin: false }
    ]) {
        await f.db.update(schema.users).set(flags).where(user);
        assert.equal(await read(), null);
    }
    await f.db
        .update(schema.users)
        .set({ publicProfile: true, publicRiotIds: true, withdrawnAt: null })
        .where(user);
    // 미지정 참가자는 그 길드의 현재 대표 계정만 사용한다.
    const participant = eq(schema.scrimParticipants.id, participantId);
    await f.db.update(schema.scrimParticipants).set({ riotAccountId: null }).where(participant);
    assert.deepEqual(await read(), original);
    await f.db.update(schema.guildRiotAccounts).set({ isPrimary: false }).where(link);
    assert.equal(await read(), null);
    await f.db.update(schema.scrimParticipants).set({ riotAccountId: account.id }).where(participant);
    assert.deepEqual(await read(), original);
    // 지정 계정이 이 길드에서 재연결되면 다른 길드의 기존 소유 연결을 참조하지 않는다.
    await f.db.insert(schema.guildRiotAccounts).values({
        guildId: f.otherGuildId,
        userId,
        riotAccountId: account.id,
        isPrimary: true
    });
    await f.db.update(schema.guildRiotAccounts).set({ userId: f.users[15]!.id }).where(link);
    const replacement = f.accounts[15]!.id;
    await f.db
        .update(schema.guildRiotAccounts)
        .set({ userId })
        .where(
            and(
                eq(schema.guildRiotAccounts.guildId, f.guildId),
                eq(schema.guildRiotAccounts.riotAccountId, replacement)
            )
        );
    await f.db.insert(schema.riotAuctionCache).values({ accountId: replacement, rankFetchedAt: new Date() });
    assert.equal(await read(), null);
});

test('다른 길드의 재연결로 지역이 바뀌면 공개 경매는 다음 수집 전에도 옛 서버 자료를 숨긴다', async (t) => {
    const f = await fixture(t);
    const target = await f.draw(),
        account = f.accounts[target.index]!;
    await f.db
        .update(schema.riotAccounts)
        .set({ platform: 'kr' })
        .where(eq(schema.riotAccounts.id, account.id));
    const now = new Date();
    await f.db.insert(schema.riotAuctionCache).values({
        accountId: account.id,
        currentRank: { tier: 'GOLD', rank: 'I', leaguePoints: 1 },
        rankSeason: auctionRankSeason('kr'),
        rankFetchedAt: now,
        matchCount: 0,
        champions: [],
        matchesFetchedAt: now
    });
    await f.db.delete(schema.riotAuctionJobs).where(eq(schema.riotAuctionJobs.accountId, account.id));
    const read = async () => (await f.view()).openProfile!.riot;
    const original = await read();
    assert.ok(original?.rank && original.recent && !original.pending);
    await linkRiotAccount(f.db, f.manager, f.otherGuildId, f.manager.userId, 'Transfer#NA1', {
        discord: { ...f.access.discord, getMember: (_, id) => f.access.discord.getMember(f.guildId, id) },
        riot: {
            getAccountByRiotId: async () => ({ puuid: account.puuid, gameName: 'Transfer', tagLine: 'NA1' }),
            getActiveRegion: async (puuid) => ({ puuid, game: 'lol', region: 'na1' })
        }
    });
    assert.equal(await read(), null);
    await f.db.transaction((tx) => enqueueAuctionJobs(tx, f.currentScrimId));
    assert.deepEqual(await read(), { rank: null, recent: null, pending: true });
});
