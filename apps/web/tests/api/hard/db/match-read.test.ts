import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { and, eq } from 'drizzle-orm';
import * as schema from '../../../../src/lib/server/db/schema.ts';
import type { GameResolvers } from '../../../../src/lib/features/matches/types.ts';
import { getMatch, listMatches } from '../../../../src/lib/server/matches/queries.ts';
import { champion, createGameFixture, errorCode } from '../../support/domain-fixtures.ts';
import { getMatchOperationContext } from '../../../../src/lib/server/matches/operation-context.ts';
import { createMatchResultFixture } from '../../support/match-fixtures.ts';

const icon = (id: number | null) => (id === null ? null : { id, name: `아이콘 ${id}`, iconUrl: null });
const resolvers: GameResolvers = { champion, item: icon, spell: icon, rune: icon, splash: () => null };

test('기록은 취소되지 않은 내전에서 확정 승자가 ROFL 세트 과반을 얻은 정상 종료 경기만 센다', async (t) => {
    const f = await createGameFixture(t);
    const page = { page: 1, pageSize: 1 };
    const read = () => listMatches(f.db, null, f.guildId, page);
    const completed = { ...f.matchValues, status: 'completed' as const, winnerTeamId: f.match.teamAId };
    const excluded = await f.db
        .insert(schema.matches)
        .values([
            ...(['pending', 'in_progress', 'ended_early', 'cancelled'] as const).map((status) => ({
                ...f.matchValues,
                bestOf: 1,
                status
            })),
            { ...completed, bestOf: 1, winnerTeamId: f.match.teamBId },
            { ...completed, bestOf: 5 }
        ])
        .returning();
    for (const match of excluded) await f.createGame(f.db, 1, match.id);
    await f.db.insert(schema.matches).values({ ...completed, bestOf: 1 });

    // 실제 세트 없이 승자만 지정한 대진이나, 일부 세트만 있는 BO5는 빈 기록을 채우지 않는다.
    const empty = await read();
    assert.equal(empty.empty, true);
    assert.equal(empty.total, 0);
    assert.deepEqual(empty.matches, []);

    await f.db
        .update(schema.matches)
        .set({ status: 'completed', winnerTeamId: f.match.teamBId })
        .where(eq(schema.matches.id, f.match.id));
    await f.createGame(f.db, 1, f.match.id, 'b', { startedAt: new Date('2026-10-01T10:00:00Z') });
    await f.createGame(f.db, 2, f.match.id, 'a', { winnerSide: 'red' });
    const finalGame = await f.createGame(f.db, 3, f.match.id, 'b');
    const all = await read();
    assert.equal(all.total, 1);
    assert.equal(all.empty, false);
    assert.deepEqual(
        all.matches.map(({ id, scoreA, scoreB, playedAt }) => ({ id, scoreA, scoreB, playedAt })),
        [{ id: f.match.id, scoreA: 0, scoreB: 3, playedAt: '2026-10-01T10:00:00.000Z' }]
    );
    assert.equal((await listMatches(f.db, null, f.guildId, { ...page, bestOf: 5 })).total, 1);
    assert.equal((await listMatches(f.db, null, f.guildId, { ...page, page: 2 })).matches.length, 0);
    assert.equal((await listMatches(f.db, null, f.otherGuildId, page)).total, 0);
    assert.equal(await getMatch(f.db, null, f.otherGuildId, f.match.id, null, resolvers), null);
    for (const change of [{ page: 0 }, { bestOf: 2 }])
        await assert.rejects(
            listMatches(f.db, null, f.guildId, { ...page, ...change }),
            errorCode('INVALID_INPUT')
        );

    await f.db.update(schema.scrims).set({ status: 'cancelled' }).where(eq(schema.scrims.id, f.scrimId));
    assert.equal((await read()).empty, true);
    await f.db.update(schema.scrims).set({ status: 'in_progress' }).where(eq(schema.scrims.id, f.scrimId));
    await f.db
        .update(schema.roflGameDataV1)
        .set({ resultStatus: 'conflicting', winnerReplayTeamId: null })
        .where(eq(schema.roflGameDataV1.roflMetadataId, finalGame.roflMetadataId!));
    assert.equal((await read()).empty, true);
});

test('경기 상세는 당시 표시값·실제 0·누락 null과 공통 피어리스를 보존한다', async (t) => {
    const f = await createGameFixture(t);
    const first = await f.createGame(f.db, 1);
    await f.apply(first.id);
    const second = await f.createGame(f.db, 2, f.match.id, 'b', { winnerSide: 'red', durationMs: 0 });
    const target = and(
        eq(schema.roflParticipantDataV1.roflMetadataId, second.roflMetadataId!),
        eq(schema.roflParticipantDataV1.participantIndex, 0)
    );
    const [data] = await f.db.select().from(schema.roflParticipantDataV1).where(target);
    await f.db
        .update(schema.roflParticipantDataV1)
        .set({
            stats: { ...data!.stats, minionsKilled: 0, neutralMinionsKilled: 0, damageDealtToChampions: null }
        })
        .where(target);
    await f.db
        .update(schema.users)
        .set({ username: '바뀐 현재 이름' })
        .where(eq(schema.users.id, f.manager.userId));
    const detail = await getMatch(f.db, null, f.guildId, f.match.id, second.id, resolvers);
    assert.ok(detail?.game);
    assert.equal(detail.match.scoreA, 2);
    assert.equal(detail.game.durationSec, 0);
    assert.equal(detail.game.playedAt, null);
    assert.equal(detail.game.mmrStatus, 'pending');
    const player = detail.game.sides.find((side) => side.slot === 'a')!.players[0]!;
    assert.equal(player.displayName, '당시 이름 0');
    assert.equal(player.riotId, '기록0#KR1');
    assert.equal(player.kills, 0);
    assert.equal(player.cs, 0);
    assert.equal(player.damage, null);
    assert.equal(player.score, null);
    assert.equal(player.items[0]?.id, 0);
    assert.equal(player.items[2], null);
    assert.equal(player.fearlessViolation, true);
    assert.deepEqual(
        detail.usedChampions?.map((value) => value.id),
        ['Ahri']
    );
    assert.equal(detail.can.upload, false);
    assert.equal(
        (await getMatch(f.db, null, f.guildId, f.match.id, first.id, resolvers))?.game?.mmrStatus,
        'applied'
    );
});

test('선별 상세가 없는 결과는 수치와 출전자를 합성하지 않는다', async (t) => {
    const f = await createGameFixture(t);
    const [metadata] = await f.db
        .insert(schema.roflMetadata)
        .values({
            fileSha256: randomBytes(32).toString('hex'),
            fileSizeBytes: 100,
            formatVersion: 2,
            gameVersion: '26.21',
            projectionVersion: 1
        })
        .returning();
    const [game] = await f.db
        .insert(schema.games)
        .values({
            scrimId: f.scrimId,
            matchId: f.match.id,
            gameNumber: 1,
            blueTeamSlot: 'a',
            status: 'completed',
            winnerSide: 'blue',
            roflMetadataId: metadata!.id
        })
        .returning();
    const detail = await getMatch(f.db, null, f.guildId, f.match.id, game!.id, resolvers);
    assert.equal(detail?.game?.durationSec, null);
    assert.equal(detail?.game?.mmrStatus, 'pending');
    assert.ok(detail?.game?.sides.every((side) => side.players.length === 0));
    assert.equal(detail?.usedChampions, null);
});

test('아직 결과가 없는 실제 Match는 빈 경기와 빈 피어리스 안내를 반환한다', async (t) => {
    const f = await createGameFixture(t);
    const detail = await getMatch(f.db, null, f.guildId, f.match.id, null, resolvers);
    assert.equal(detail?.game, null);
    assert.deepEqual(detail?.match.games, []);
    assert.equal(detail?.usedChampions, null);
    assert.equal(detail?.match.scoreA, 0);
    assert.equal(detail?.match.scoreB, 0);
});

test('경매 희망 포지션은 라인업을 편집할 수 있는 운영자만 신청 순서로 본다', async (t) => {
    const f = await createMatchResultFixture(t, { method: 'auction' });
    const scrimParticipantId = f.participants[0]!.id;
    await f.db.insert(schema.scrimParticipantPreferences).values([
        { scrimParticipantId, position: 'mid', priority: 2 },
        { scrimParticipantId, position: 'support', priority: 1 }
    ]);
    const read = async (actor: typeof f.manager | null) => {
        const view = await getMatchOperationContext(f.db, actor, f.guildId, f.match.id);
        return view.teams
            .flatMap((team) => team.players)
            .find((p) => p.participantId === scrimParticipantId)!;
    };
    const player = await read(f.manager);
    assert.deepEqual(player.preferredPositions, ['support', 'mid']);
    assert.equal(player.position, null);
    assert.deepEqual((await read(null)).preferredPositions, []);
    assert.deepEqual((await read(f.actors[2]!)).preferredPositions, []);
    await f.confirm();
    assert.deepEqual((await read(f.manager)).preferredPositions, []);
    const [assigned] = await f.db
        .select()
        .from(schema.matchLineupPlayers)
        .where(eq(schema.matchLineupPlayers.participantId, scrimParticipantId));
    assert.equal(assigned?.position, 'top');
});

test('경기 운영 조회는 공개되며 확정 출전자와 관리자의 업로드 권한만 제공한다', async (t) => {
    const f = await createMatchResultFixture(t, { keepAutomaticLineup: true });
    const anonymous = await getMatchOperationContext(f.db, null, f.guildId, f.match.id);
    const player = await getMatchOperationContext(f.db, f.actors[2]!, f.guildId, f.match.id);
    const nonPlayer = await getMatchOperationContext(f.db, f.actors[15]!, f.guildId, f.match.id);
    const manager = await getMatchOperationContext(f.db, f.manager, f.guildId, f.match.id);
    assert.equal(anonymous.lineup?.status, 'confirmed');
    assert.equal(anonymous.can.upload, false);
    assert.equal(player.can.upload, true);
    assert.equal(nonPlayer.can.upload, false);
    assert.equal(manager.can.upload, true);
    assert.equal(player.can.releaseLineup, false);
    assert.equal(manager.can.releaseLineup, true);
    assert.equal(manager.nextGameNumber, 1);
    const detail = await getMatch(f.db, f.manager, f.guildId, f.match.id, null, resolvers);
    assert.deepEqual(detail?.operation, manager);
    assert.equal(detail?.scrim.canManage, true);
    assert.equal(detail?.can.upload, manager.can.upload);
});
