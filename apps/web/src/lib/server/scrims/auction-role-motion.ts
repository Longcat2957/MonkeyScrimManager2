import { and, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { guildDiscordRoles, guildMembers, users, type ScrimParticipant } from '../db/schema.ts';
import type { Transaction } from '../db/types.ts';

export type AuctionRoleMotionRule<Motion extends string = string> = {
    motion: Motion;
    roleIds: readonly string[];
};

// 한 규칙 안에서는 역할 하나만 일치해도 된다. 여러 규칙이 맞으면 설정 순서대로 하나만 고른다.
export function selectAuctionRoleMotion<Motion extends string>(
    heldRoleIds: readonly string[],
    rules: readonly AuctionRoleMotionRule<Motion>[]
): Motion | null {
    const held = new Set(heldRoleIds);
    return rules.find((rule) => rule.roleIds.some((id) => held.has(id)))?.motion ?? null;
}

// 호명된 선수의 역할만 확인한다. 관전자와 운영자 모두에게 역할 정보 없이 같은 모션 키를 전달한다.
export async function readAuctionRoleMotion<Motion extends string>(
    tx: Transaction,
    guildId: string,
    openParticipant: Pick<ScrimParticipant, 'userId'> | null | undefined,
    rules: readonly (AuctionRoleMotionRule<Motion> | { motion: Motion; roleName: string })[]
): Promise<Motion | null> {
    const userId = openParticipant?.userId;
    if (!userId || !rules.length) return null;

    // 현재 서버의 동기화된 역할만 인정한다. 비공개 선수가 고유한 연출로 식별되지 않게 한다.
    const roles = await tx
        .select({ id: guildDiscordRoles.roleId, name: guildDiscordRoles.name })
        .from(guildMembers)
        .innerJoin(users, eq(users.id, guildMembers.userId))
        .innerJoin(
            guildDiscordRoles,
            and(
                eq(guildDiscordRoles.guildId, guildMembers.guildId),
                sql`${guildDiscordRoles.roleId} = any(${guildMembers.roleIds})`
            )
        )
        .where(
            and(
                eq(guildMembers.guildId, guildId),
                eq(guildMembers.userId, userId),
                isNotNull(guildMembers.syncedAt),
                eq(users.publicProfile, true),
                isNull(users.withdrawnAt),
                ne(guildDiscordRoles.roleId, guildId)
            )
        );
    return selectAuctionRoleMotion(
        roles.map((role) => role.id),
        rules.map((rule) =>
            'roleIds' in rule
                ? rule
                : {
                      motion: rule.motion,
                      roleIds: roles.filter((role) => role.name === rule.roleName).map((role) => role.id)
                  }
        )
    );
}
