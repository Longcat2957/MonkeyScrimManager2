import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq } from 'drizzle-orm';
import { guildDiscordRoles, guildMembers, users } from '../../../../src/lib/server/db/schema.ts';
import { readAuctionRoleMotion } from '../../../../src/lib/server/scrims/auction-role-motion.ts';
import { createDomainFixture } from '../../support/domain-fixtures.ts';

test('호명된 선수의 현재 서버 역할만 사용하며 운영자 권한과 다른 서버의 동명 역할은 무시한다', async (t) => {
    const { db, guildId, otherGuildId, viewer, manager } = await createDomainFixture(t, 2);
    const roleId = '910000000000000001';
    const otherRoleId = '910000000000000002';
    const rules = [{ motion: 's-class', roleIds: [roleId] }] as const;
    const candidate = { userId: viewer.userId };
    const read = (server: string, userId: string | null) =>
        db.transaction((tx) => readAuctionRoleMotion(tx, server, { userId }, rules));
    await db.insert(guildDiscordRoles).values([
        { guildId, roleId, name: 'S급', position: 1 },
        { guildId: otherGuildId, roleId: otherRoleId, name: 'S급', position: 1 }
    ]);
    await db.insert(guildMembers).values({
        ...candidate,
        guildId: otherGuildId,
        roleIds: [otherRoleId],
        syncedAt: new Date()
    });
    const member = and(eq(guildMembers.guildId, guildId), eq(guildMembers.userId, candidate.userId));
    await db
        .update(guildMembers)
        .set({ roleIds: [roleId] })
        .where(member);
    assert.equal(await read(guildId, candidate.userId), 's-class');
    assert.equal(await read(otherGuildId, candidate.userId), null);
    assert.equal(await read(guildId, manager.userId), null);
    assert.equal(await read(guildId, null), null);

    await db
        .update(guildDiscordRoles)
        .set({ name: '역할 이름 변경' })
        .where(eq(guildDiscordRoles.roleId, roleId));
    assert.equal(await read(guildId, candidate.userId), 's-class');
    await db.delete(guildDiscordRoles).where(eq(guildDiscordRoles.roleId, roleId));
    assert.equal(await read(guildId, candidate.userId), null);
});

test('동기화가 무효이거나 프로필이 비공개면 역할 전용 연출로 선수를 식별할 수 없다', async (t) => {
    const { db, guildId, viewer } = await createDomainFixture(t, 2);
    const roleId = '910000000000000001';
    const candidate = { userId: viewer.userId };
    const read = () =>
        db.transaction((tx) =>
            readAuctionRoleMotion(tx, guildId, candidate, [{ motion: 's-class', roleIds: [roleId] }])
        );
    await db.insert(guildDiscordRoles).values({ guildId, roleId, name: 'S급', position: 1 });
    const member = and(eq(guildMembers.guildId, guildId), eq(guildMembers.userId, candidate.userId));
    await db
        .update(guildMembers)
        .set({ roleIds: [roleId], syncedAt: null })
        .where(member);
    assert.equal(await read(), null);
    await db.update(guildMembers).set({ syncedAt: new Date() }).where(member);
    assert.equal(await read(), 's-class');
    await db.update(users).set({ publicProfile: false }).where(eq(users.id, candidate.userId));
    assert.equal(await read(), null);
});
