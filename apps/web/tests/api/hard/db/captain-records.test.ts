import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import * as schema from '../../../../src/lib/server/db/schema.ts';
import { getAuction } from '../../../../src/lib/server/scrims/auction.ts';
import { readCaptainRecords } from '../../../../src/lib/server/stats/captain-records.ts';
import { createFormationFixture } from '../../support/domain-fixtures.ts';

test('경매 팀장은 편성마다 한 번 집계하고 맡은 팀의 정상 시리즈와 유효 세트만 합산한다', async (t) => {
    const f = await createFormationFixture(t, 4, 'auction');
    const { db, scrimId, teams } = f;
    const user = (index: number) => f.participants[index]!.userId!;
    const auctionId = randomUUID();
    await db.insert(schema.auctions).values({ id: auctionId, scrimId, status: 'completed' });
    await db.insert(schema.auctionTeams).values(
        teams.map((team, i) => ({
            scrimId,
            auctionId,
            teamId: team.id,
            captainParticipantId: f.participants[i]!.id,
            initialPoints: 1000
        }))
    );
    const seasonRecords = (seasonId = f.season.id, guildId = f.guildId) =>
        db.transaction((tx) => readCaptainRecords(tx, guildId, { seasonId }));
    const candidates = () =>
        db.transaction((tx) => readCaptainRecords(tx, f.guildId, { userIds: [user(0), user(4)] }));
    const empty = { auctions: 1, seriesWins: 0, seriesLosses: 0, setWins: 0, setLosses: 0 };
    assert.deepEqual(await candidates(), new Map([[user(0), empty]]));
    assert.equal((await seasonRecords(randomUUID())).size, 0);
    assert.equal((await seasonRecords(f.season.id, f.otherGuildId)).size, 0);

    async function series(a: number, b: number, status: 'completed' | 'ended_early') {
        const [match] = await db
            .insert(schema.matches)
            .values({
                scrimId,
                teamAId: teams[a]!.id,
                teamBId: teams[b]!.id,
                bestOf: 3,
                isHardFearless: false,
                status,
                winnerTeamId: teams[a]!.id
            })
            .returning();
        return match!.id;
    }
    async function set(
        matchId: string,
        gameNumber: number,
        blueTeamSlot: 'a' | 'b',
        winnerSide: 'red' | 'blue'
    ) {
        const [metadata] = await db
            .insert(schema.roflMetadata)
            .values({
                fileSha256: randomBytes(32).toString('hex'),
                fileSizeBytes: 100,
                formatVersion: 2,
                projectionVersion: 1,
                gameVersion: '26.21'
            })
            .returning();
        const roflMetadataId = metadata!.id;
        await db.insert(schema.roflGameDataV1).values({
            roflMetadataId,
            resultStatus: 'consistent',
            winnerReplayTeamId: winnerSide === 'blue' ? 100 : 200,
            gameLengthMs: 1200000,
            teams: [
                { teamId: 100, win: winnerSide === 'blue' },
                { teamId: 200, win: winnerSide === 'red' }
            ]
        });
        const [game] = await db
            .insert(schema.games)
            .values({
                matchId,
                scrimId,
                gameNumber,
                blueTeamSlot,
                winnerSide,
                status: 'completed',
                roflMetadataId
            })
            .returning();
        return game!;
    }

    const semi = await series(0, 1, 'completed');
    await set(semi, 1, 'a', 'blue');
    await set(semi, 2, 'b', 'blue');
    const deciding = await set(semi, 3, 'b', 'red');
    const secondSemi = await series(2, 3, 'completed');
    await set(secondSemi, 1, 'b', 'red');
    await set(secondSemi, 2, 'a', 'blue');
    const final = await series(0, 2, 'ended_early');
    await set(final, 1, 'b', 'red');
    const records = await seasonRecords();
    assert.deepEqual(records.get(user(0)), { ...empty, seriesWins: 1, setWins: 3, setLosses: 1 });
    assert.deepEqual(records.get(user(1)), { ...empty, seriesLosses: 1, setWins: 1, setLosses: 2 });
    assert.deepEqual(records.get(user(2)), { ...empty, seriesWins: 1, setWins: 2, setLosses: 1 });
    assert.equal(records.size, 4);
    const personal = (seasonId: string) =>
        db.transaction((tx) => readCaptainRecords(tx, f.guildId, { seasonId, userIds: [user(0)] }));
    assert.deepEqual(await personal(f.season.id), new Map([[user(0), records.get(user(0))]]));
    assert.equal((await personal(randomUUID())).size, 0);
    assert.deepEqual(await candidates(), new Map([[user(0), records.get(user(0))]]));

    const [upcoming] = await db
        .insert(schema.scrims)
        .values({
            guildId: f.guildId,
            title: '다음 경매',
            formationMethod: 'auction',
            status: 'preparing'
        })
        .returning();
    const [candidate] = await db
        .insert(schema.scrimParticipants)
        .values({
            scrimId: upcoming!.id,
            userId: user(0),
            displayName: '과거 이름'
        })
        .returning();
    await db
        .insert(schema.scrimParticipantRegistrations)
        .values({ scrimParticipantId: candidate!.id, status: 'selected' });
    const [masked] = await db
        .update(schema.users)
        .set({ publicProfile: false })
        .where(eq(schema.users.id, user(0)))
        .returning();
    const setup = await getAuction(db, f.manager, f.guildId, upcoming!.id, f.access);
    assert.deepEqual(setup?.captainRecords, { [masked!.publicId]: records.get(user(0)) });
    assert.equal(setup?.players[0]?.displayName, '비공개 사용자');

    await db
        .update(schema.games)
        .set({ status: 'cancelled', winnerSide: null })
        .where(eq(schema.games.id, deciding.id));
    assert.deepEqual((await candidates()).get(user(0)), { ...empty, setWins: 2, setLosses: 1 });
    const replacement = await set(semi, 3, 'b', 'red');
    assert.deepEqual(await seasonRecords(), records);
    await db
        .update(schema.roflGameDataV1)
        .set({ resultStatus: 'conflicting', winnerReplayTeamId: null })
        .where(eq(schema.roflGameDataV1.roflMetadataId, replacement.roflMetadataId!));
    assert.deepEqual((await candidates()).get(user(0)), { ...empty, setWins: 2, setLosses: 1 });
    await db
        .update(schema.matches)
        .set({ status: 'cancelled', winnerTeamId: null })
        .where(eq(schema.matches.id, semi));
    assert.deepEqual((await candidates()).get(user(0)), { ...empty, setWins: 1 });
    await db.update(schema.scrims).set({ formationMethod: 'manual' }).where(eq(schema.scrims.id, scrimId));
    assert.equal((await seasonRecords()).size, 0);
    await db
        .update(schema.scrims)
        .set({ formationMethod: 'auction', status: 'cancelled' })
        .where(eq(schema.scrims.id, scrimId));
    assert.equal((await seasonRecords()).size, 0);
});
