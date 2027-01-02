import { AsyncLocalStorage } from 'node:async_hooks';
import { and, eq, isNull } from 'drizzle-orm';
import type { GuildContext } from '../../features/guild/types.ts';
import { requireUser } from '../auth/guards.ts';
import type { Actor } from '../auth/types.ts';
import type { Database, Transaction } from '../db/types.ts';
import { guildDiscordSettings, guildMembers, guilds, users } from '../db/schema.ts';
import { createDiscordClient, DiscordError, isDiscordId, type DiscordClient } from '../discord/client.ts';
import {
    adminPageDiscord,
    fetchGuildMembership,
    isGuildOperator,
    synchronizeGuildMembership
} from '../discord/membership.ts';
import { notePhase, noteVerifiedGuild } from '../operations/context.ts';
import { DomainError } from '../errors.ts';

export type GuildAccessDependencies = { db: Database; discord: DiscordClient };

// 관리 GET 하나에서만 레이아웃·관리 탭·서버 선택 목록이 현재 사용자의 동기화 결과를 공유한다.
const adminPage = new AsyncLocalStorage<{
    db: Database;
    userId: string;
    guildId: string;
    discord?: DiscordClient;
    result?: Promise<GuildContext | null>;
}>();

export function withAdminPageAccess<T>(db: Database, actor: Actor, guildId: string, load: () => Promise<T>) {
    if (!isDiscordId(actor.userId) || !isDiscordId(guildId)) return load();
    return adminPage.run({ db, userId: actor.userId, guildId }, load);
}

function currentAdminPage(db: Database, userId: string, guildId: string) {
    const page = adminPage.getStore();
    if (page?.db === db && page.userId === userId && page.guildId === guildId) return page;
}

export function loadGuildMembership(db: Database, discord: DiscordClient, userId: string, guildId: string) {
    const page = currentAdminPage(db, userId, guildId);
    if (!page || page.discord !== discord) return synchronizeGuildMembership(db, discord, userId, guildId);
    if (!page.result) {
        const started = performance.now();
        page.result = synchronizeGuildMembership(db, discord, userId, guildId).finally(() =>
            notePhase('accessMs', performance.now() - started)
        );
    }
    return page.result;
}

// 동시에 열리는 화면의 만료된 소속만 묶는다. 쓰기 권한 검사에는 공유하지 않는다.
const refreshing = new Map<string, Promise<GuildContext | null>>();

async function refreshMembership(db: Database, discord: DiscordClient, userId: string, guildId: string) {
    const key = userId + ':' + guildId;
    const current = refreshing.get(key);
    if (current) return current;
    const pending = synchronizeGuildMembership(db, discord, userId, guildId).finally(() =>
        refreshing.delete(key)
    );
    refreshing.set(key, pending);
    return pending;
}

/** 화면 로딩 전에 만료된 소속만 갱신한다. 공개 조회 트랜잭션 안에서는 외부 호출이나 쓰기를 하지 않는다. */
export async function refreshGuildViewAccess(
    actor: Actor | null,
    guildId: string,
    dependencies: Partial<GuildAccessDependencies> = {}
): Promise<void> {
    if (!actor || !isDiscordId(actor.userId) || !isDiscordId(guildId)) return;
    const db = dependencies.db ?? (await import('../db/index.ts')).getDb();
    const [membership] = await db
        .select({ syncedAt: guildMembers.syncedAt })
        .from(guildMembers)
        .innerJoin(guilds, eq(guilds.id, guildMembers.guildId))
        .where(
            and(
                eq(guildMembers.guildId, guildId),
                eq(guildMembers.userId, actor.userId),
                eq(guilds.isActive, true)
            )
        )
        .limit(1);
    if (!membership) return;
    if (membership.syncedAt && Date.now() - membership.syncedAt.getTime() <= 60_000) {
        noteVerifiedGuild(guildId);
        return;
    }
    try {
        const { discord } = await getGuildAccessDependencies({ ...dependencies, db });
        // 주입한 연결은 다른 실행 환경의 요청과 합치지 않는다.
        const refresh =
            dependencies.db || dependencies.discord ? synchronizeGuildMembership : refreshMembership;
        const guild = await refresh(db, discord, actor.userId, guildId);
        if (guild) noteVerifiedGuild(guild.id);
    } catch (cause) {
        // 연동 장애에도 공개 열람은 유지한다. 오래된 권한은 assertGuildView에서 계속 제외한다.
        if (!(cause instanceof DiscordError)) throw cause;
    }
}

export type GuildView = GuildContext & { isMember: boolean };

/** 공개 열람은 Discord 로그인이나 외부 API 가용성에 의존하지 않는다. */
export async function assertGuildView(
    db: Database | Transaction,
    actor: Actor | null,
    guildId: string
): Promise<GuildView> {
    if (!isDiscordId(guildId)) throw new DomainError('NOT_FOUND', '서버를 찾을 수 없어요');
    const guild = await db.query.guilds.findFirst({
        where: and(eq(guilds.id, guildId), eq(guilds.isActive, true))
    });
    if (!guild) throw new DomainError('NOT_FOUND', '서버를 찾을 수 없어요');
    noteVerifiedGuild(guild.id);
    let isMember = false;
    let isAdmin = false;
    if (actor) {
        const [membership] = await db
            .select({
                manageGuild: guildMembers.manageGuild,
                roleIds: guildMembers.roleIds,
                syncedAt: guildMembers.syncedAt,
                operatorRoleId: guildDiscordSettings.operatorRoleId
            })
            .from(guildMembers)
            .innerJoin(users, eq(users.id, guildMembers.userId))
            .leftJoin(guildDiscordSettings, eq(guildDiscordSettings.guildId, guildMembers.guildId))
            .where(
                and(
                    eq(guildMembers.guildId, guildId),
                    eq(guildMembers.userId, actor.userId),
                    isNull(users.withdrawnAt)
                )
            )
            .limit(1);
        // 화면에 보여 주는 기능의 힌트이며, 쓰기는 항상 실시간 권한 검사와 트랜잭션 검사를 거친다.
        if (membership?.syncedAt && Date.now() - membership.syncedAt.getTime() <= 60_000) {
            isMember = true;
            isAdmin =
                membership.manageGuild ||
                (membership.operatorRoleId !== null &&
                    membership.operatorRoleId !== guildId &&
                    membership.roleIds.includes(membership.operatorRoleId));
        }
    }
    return { id: guild.id, name: guild.name, isMember, isAdmin };
}

export async function requireGuildView(
    actor: Actor | null,
    guildId: string,
    dependencies: { db?: Database } = {}
): Promise<GuildContext> {
    const db = dependencies.db ?? (await import('../db/index.ts')).getDb();
    if (actor && currentAdminPage(db, actor.userId, guildId)) {
        // 관리 탭과 레이아웃이 동시에 시작해도 갱신 전의 권한을 메뉴에 표시하지 않는다.
        try {
            return await requireGuildMember(actor, guildId, { db });
        } catch (cause) {
            // 공개 레이아웃은 유지하고 관리 탭에서 같은 연동 오류와 Retry-After를 전달한다.
            const missing = cause instanceof DomainError && cause.code === 'NOT_FOUND';
            if (missing || cause instanceof DiscordError) return assertGuildView(db, null, guildId);
            throw cause;
        }
    }
    return assertGuildView(db, actor, guildId);
}

/** 실제 런타임 설정은 호출할 때 읽어 빌드나 순수 규칙 테스트에서 연결을 만들지 않는다. */
export async function getGuildAccessDependencies(
    overrides: Partial<GuildAccessDependencies> = {}
): Promise<GuildAccessDependencies> {
    let discord = overrides.discord;
    const db = overrides.db ?? (await import('../db/index.ts')).getDb();
    if (!discord) {
        const { DISCORD_BOT_TOKEN } = await import('$app/env/private');
        if (!DISCORD_BOT_TOKEN?.trim()) throw new DiscordError(503, 'Discord 연동을 사용할 수 없어요');
        const page = adminPage.getStore();
        if (page?.db === db && page.discord) return { db, discord: page.discord };
        discord = createDiscordClient({ token: DISCORD_BOT_TOKEN });
        if (page?.db === db) {
            discord = adminPageDiscord(discord, page.userId, page.guildId);
            page.discord = discord;
        }
    }
    return { db, discord };
}

function requireGuildUser(actor: Actor | null, guildId: string) {
    const user = requireUser(actor);
    if (!isDiscordId(guildId)) throw new DomainError('NOT_FOUND', '서버를 찾을 수 없어요');
    if (!isDiscordId(user.userId)) throw new DomainError('UNAUTHENTICATED', '다시 로그인해 주세요');
    return user;
}

/** 쓰기 없는 미리보기도 Discord에서 실시간 소속을 확인하고, 결과를 읽을 때 현재 운영자 설정을 적용한다. */
export async function readLiveGuildMembership(
    actor: Actor | null,
    guildId: string,
    dependencies: Partial<GuildAccessDependencies>
) {
    const user = requireGuildUser(actor, guildId);
    const { discord } = await getGuildAccessDependencies(dependencies);
    const { member, guild } = await fetchGuildMembership(discord, user.userId, guildId);
    if (!member || !guild) throw new DomainError('NOT_FOUND', '서버를 찾을 수 없어요');
    noteVerifiedGuild(guild.id);
    const syncedAt = Date.now();
    return async (db: Database | Transaction): Promise<GuildContext> => {
        const [row] = await db
            .select({ operatorRoleId: guildDiscordSettings.operatorRoleId })
            .from(users)
            .leftJoin(guildDiscordSettings, eq(guildDiscordSettings.guildId, guildId))
            .where(and(eq(users.id, user.userId), isNull(users.withdrawnAt)));
        if (!row) throw new DomainError('NOT_FOUND', '서버를 찾을 수 없어요');
        if (Date.now() - syncedAt > 60_000)
            throw new DomainError('SERVICE_UNAVAILABLE', '서버 권한을 다시 확인해 주세요');
        return { id: guildId, name: guild.name, isAdmin: isGuildOperator(guild, member, row.operatorRoleId) };
    };
}

export async function requireGuildMember(
    actor: Actor | null,
    guildId: string,
    dependencies?: Partial<GuildAccessDependencies>
): Promise<GuildContext> {
    const user = requireGuildUser(actor, guildId);
    const { db, discord } = await getGuildAccessDependencies(dependencies);
    const guild = await loadGuildMembership(db, discord, user.userId, guildId);
    // 다른 서버의 존재 여부를 구분해서 알려 주지 않는다.
    if (!guild) throw new DomainError('NOT_FOUND', '서버를 찾을 수 없어요');
    noteVerifiedGuild(guild.id);
    return guild;
}

export async function requireGuildAdmin(
    actor: Actor | null,
    guildId: string,
    dependencies?: Partial<GuildAccessDependencies>
): Promise<GuildContext> {
    const guild = await requireGuildMember(actor, guildId, dependencies);
    if (!guild.isAdmin) throw new DomainError('FORBIDDEN', '서버를 관리할 권한이 없어요');
    return guild;
}

/** 서버 관리에서 한 멤버를 변경할 때 실행자의 권한과 대상의 실제 소속을 확인한다. */
export async function requireGuildMemberManagement(
    db: Database,
    actor: Actor | null,
    guildId: string,
    userId: string,
    dependencies: { discord?: DiscordClient }
) {
    const user = requireUser(actor);
    if (!isDiscordId(userId)) throw new DomainError('NOT_FOUND', '멤버를 찾을 수 없어요');
    await requireGuildAdmin(user, guildId, { db, discord: dependencies.discord });
    if (user.userId !== userId)
        await requireGuildMember({ userId, isServiceAdmin: false }, guildId, {
            db,
            discord: dependencies.discord
        });
    return user;
}

/** 외부 조회를 끝낸 쓰기 트랜잭션 안에서 현재 소속과 운영자 역할 설정을 다시 확인한다. */
export async function assertGuildAccess(
    db: Database | Transaction,
    actor: Actor | null,
    guildId: string,
    requireAdmin = false
): Promise<GuildContext> {
    const user = requireUser(actor);
    const [membership] = await db
        .select({
            id: guilds.id,
            name: guilds.name,
            isActive: guilds.isActive,
            manageGuild: guildMembers.manageGuild,
            roleIds: guildMembers.roleIds,
            syncedAt: guildMembers.syncedAt,
            operatorRoleId: guildDiscordSettings.operatorRoleId
        })
        .from(guildMembers)
        .innerJoin(guilds, eq(guilds.id, guildMembers.guildId))
        .innerJoin(users, eq(users.id, guildMembers.userId))
        .leftJoin(guildDiscordSettings, eq(guildDiscordSettings.guildId, guildMembers.guildId))
        .where(
            and(
                eq(guildMembers.guildId, guildId),
                eq(guildMembers.userId, user.userId),
                isNull(users.withdrawnAt)
            )
        )
        .limit(1);
    if (!membership?.isActive) throw new DomainError('NOT_FOUND', '서버를 찾을 수 없어요');
    if (!membership.syncedAt || Date.now() - membership.syncedAt.getTime() > 60_000) {
        throw new DomainError('SERVICE_UNAVAILABLE', '서버 권한을 다시 확인해 주세요');
    }
    const isAdmin =
        membership.manageGuild ||
        (membership.operatorRoleId !== null &&
            membership.operatorRoleId !== guildId &&
            membership.roleIds.includes(membership.operatorRoleId));
    noteVerifiedGuild(membership.id);
    if (requireAdmin && !isAdmin) throw new DomainError('FORBIDDEN', '서버를 관리할 권한이 없어요');
    return { id: membership.id, name: membership.name, isAdmin };
}
