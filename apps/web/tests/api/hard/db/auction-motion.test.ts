import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq } from 'drizzle-orm';
import { guildDiscordRoles, guildMembers, users } from '../../../../src/lib/server/db/schema.ts';
import {
    auctionMotionChange,
    setMemberAuctionMotion
} from '../../../../src/lib/server/guild/auction-motion.ts';
import { listGuildAudit } from '../../../../src/lib/server/guild/audit.ts';
import { requireGuildMember } from '../../../../src/lib/server/guild/access.ts';
import { createDomainFixture, errorCode } from '../../support/domain-fixtures.ts';

test('연출 변경은 같은 서버에서만 유지되고 권한 동기화와 독립적이며 변경 전후를 기록한다', async (t) => {
    const { db, guildId, otherGuildId, viewer, manager, access } = await createDomainFixture(t, 2);
    const userId = viewer.userId;
    await db.insert(guildMembers).values({ guildId: otherGuildId, userId, auctionMotion: 's-class' });
    const set = (before: string, after: string) =>
        setMemberAuctionMotion(db, manager, guildId, userId, auctionMotionChange(before, after), access);
    await set('', 'capybara');
    await requireGuildMember(viewer, guildId, { ...access, db });
    await assert.rejects(set('', 'diamond-king'), errorCode('CONFLICT'));
    await set('capybara', 'capybara');
    const read = async (id: string) =>
        (
            await db
                .select()
                .from(guildMembers)
                .where(and(eq(guildMembers.userId, userId), eq(guildMembers.guildId, id)))
        )[0]!.auctionMotion;
    assert.equal(await read(guildId), 'capybara');
    await set('capybara', 'monkey-king');
    await set('monkey-king', '');
    assert.equal(await read(guildId), null);
    assert.equal(await read(otherGuildId), 's-class');
    const audit = await listGuildAudit(db, manager, guildId, { page: 1, pageSize: 20 }, access);
    assert.equal(audit.total, 3);
    assert.ok(
        audit.entries.every(
            (entry) =>
                entry.kind === 'auction_motion_changed' &&
                entry.actor.userId === manager.userId &&
                entry.target?.userId === userId
        )
    );
    assert.deepEqual(
        audit.entries.map((entry) => entry.setting),
        [
            auctionMotionChange('monkey-king', ''),
            auctionMotionChange('capybara', 'monkey-king'),
            auctionMotionChange('', 'capybara')
        ]
    );
});

test('연출 변경 이력을 저장하지 못하면 멤버 설정도 원복한다', async (t) => {
    const { db, guildId, viewer, manager, access, pool } = await createDomainFixture(t, 2);
    await pool.query('ALTER TABLE guild_audit_entries ADD CONSTRAINT fixture_audit_failure CHECK (false)');
    await assert.rejects(
        setMemberAuctionMotion(
            db,
            manager,
            guildId,
            viewer.userId,
            auctionMotionChange('', 's-class'),
            access
        ),
        /guild_audit_entries/
    );
    assert.ok((await db.select().from(guildMembers)).every((row) => row.auctionMotion === null));
});

test('0026은 같은 서버에서 동기화된 공개 멤버의 기존 연출만 역할 우선순위대로 한 번 옮긴다', async (t) => {
    const f = await createDomainFixture(t, 8);
    const { db, guildId, otherGuildId } = f;
    const roles = ['S급', '카피바라', '다왕', '원숭이의왕', '원숭이의 왕'].map((name, position) => ({
        guildId,
        roleId: String(910000000000000000n + BigInt(position)),
        name,
        position
    }));
    await db.insert(guildDiscordRoles).values(roles);
    await db.insert(guildMembers).values({
        guildId: otherGuildId,
        userId: f.manager.userId,
        syncedAt: new Date(),
        roleIds: [roles[0]!.roleId]
    });
    await db.update(users).set({ publicProfile: false }).where(eq(users.id, f.users[6]!.id));
    for (const [i, user] of f.users.entries()) {
        await db
            .update(guildMembers)
            .set({
                roleIds: i === 4 ? [roles[4]!.roleId] : roles.slice(0, i + 1).map((role) => role.roleId),
                syncedAt: i === 5 ? null : new Date()
            })
            .where(and(eq(guildMembers.guildId, guildId), eq(guildMembers.userId, user.id)));
    }
    // 테스트 전용 스키마를 변경 직전으로 되돌려 실제 이관 SQL을 기존 멤버에 적용한다.
    await f.pool.query(
        'ALTER TABLE guild_members DROP COLUMN auction_motion; ALTER TABLE auction_lots DROP COLUMN motion'
    );
    await f.pool.query(f.migrationSql('0026_member_auction_motion'));
    await db.delete(guildDiscordRoles);
    const rows = await db.select().from(guildMembers).orderBy(guildMembers.guildId, guildMembers.userId);
    assert.deepEqual(
        rows.map((row) => row.auctionMotion),
        ['s-class', 'capybara', 'diamond-king', 'monkey-king', null, null, null, 'monkey-king', null]
    );
});
