import { and, eq } from 'drizzle-orm';
import { findAuctionMotion } from '../../features/scrims/auction-motion-catalog.ts';
import type { Actor } from '../auth/types.ts';
import { guildMembers } from '../db/schema.ts';
import type { Database } from '../db/types.ts';
import type { DiscordClient } from '../discord/client.ts';
import { DomainError } from '../errors.ts';
import { assertGuildAccess, requireGuildMemberManagement } from './access.ts';
import { writeGuildAudit } from './audit.ts';

function motionSetting(value: unknown) {
    // 자동을 명시한 경우만 해제한다. 누락되거나 모르는 키로 기존 설정을 지우지 않는다.
    if (value === '') return null;
    const motion = findAuctionMotion(value);
    if (!motion) throw new DomainError('INVALID_INPUT', '경매 연출을 다시 선택해 주세요');
    return { id: motion.id, name: motion.label };
}

export function auctionMotionChange(expected: unknown, value: unknown) {
    return { key: 'auctionMotion', before: motionSetting(expected), after: motionSetting(value) } as const;
}

export async function setMemberAuctionMotion(
    db: Database,
    actor: Actor | null,
    guildId: string,
    userId: string,
    change: ReturnType<typeof auctionMotionChange>,
    dependencies: { discord?: DiscordClient } = {}
) {
    const user = await requireGuildMemberManagement(db, actor, guildId, userId, dependencies);
    await db.transaction(async (tx) => {
        const target = and(eq(guildMembers.guildId, guildId), eq(guildMembers.userId, userId));
        const [member] = await tx
            .select({ motion: guildMembers.auctionMotion })
            .from(guildMembers)
            .where(target)
            .for('no key update');
        if (!member) throw new DomainError('NOT_FOUND', '멤버를 찾을 수 없어요');
        await assertGuildAccess(tx, user, guildId, true);
        await assertGuildAccess(tx, { userId, isServiceAdmin: false }, guildId);
        if (member.motion !== (change.before?.id ?? null))
            throw new DomainError('CONFLICT', '다른 관리자가 먼저 변경했어요. 현재 연출을 확인해 주세요');
        const motion = change.after?.id ?? null;
        if (member.motion === motion) return;
        await tx.update(guildMembers).set({ auctionMotion: motion }).where(target);
        await writeGuildAudit(tx, {
            kind: 'auction_motion_changed',
            guildId,
            actorUserId: user.userId,
            targetUserId: userId,
            ...change
        });
    });
}
