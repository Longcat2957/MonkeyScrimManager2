import { noteRequestAction, noteVerifiedGuild } from '../operations/context.ts';
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, ilike, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type {
    BotCreateScrimInput,
    BotCreateScrimResult,
    BotInitializationResult,
    BotFailedPublication,
    BotGuildSyncInput,
    BotPublicationRetryInput,
    BotRegistrationContext,
    BotRegistrationInput,
    BotManualRegistrationContext,
    BotManualRegistrationInput,
    BotManualRegistrationResult
} from '../../../../../../shared/bot-api.js';
import type { Actor } from '../auth/types.ts';
import type { Database, Transaction } from '../db/types.ts';
import {
    discordPublicationJobs,
    scrimDiscordMessages,
    guildDiscordChannels,
    guildDiscordRoles,
    guildDiscordSettings,
    guildMembers,
    guildRiotAccounts,
    guilds,
    games,
    matchLineups,
    matches,
    mmrSeasons,
    riotAccounts,
    scrimParticipantPreferences,
    scrimParticipantRegistrations,
    scrimParticipants,
    scrims,
    scrimTeams,
    users
} from '../db/schema.ts';
import { DomainError } from '../errors.ts';
import {
    assertGuildAccess,
    getGuildAccessDependencies,
    requireGuildAdmin,
    requireGuildMember
} from '../guild/access.ts';
import { canPostToDiscordChannel } from '../guild/settings.ts';
import {
    createRegistrationInTransaction,
    setOwnStandbyInTransaction,
    createManualRegistrationInTransaction,
    createScrimInTransaction,
    updateRegistrationInTransaction,
    withdrawRegistrationInTransaction,
    type ScrimAccessDependencies
} from '../scrims/service.ts';
import { requireUuid, validateRegistration, validateSettings } from '../scrims/validation.ts';
import { registrationCounts } from '../scrims/queries.ts';
import { DiscordError, isDiscordId } from './client.ts';
import { withBotReceipt } from './bot-receipts.ts';
import { saveGuildMembers, synchronizeGuildMembership } from './membership.ts';
import { enqueueGuildPublications, publicationChannel } from './publications.ts';
import { discordDisplayName } from './display-name.ts';

export function botActor(actorId: string): Actor {
    if (!isDiscordId(actorId)) throw new DomainError('INVALID_INPUT', '사용자 식별자가 올바르지 않아요');
    return { userId: actorId, isServiceAdmin: false };
}
function requireGuildId(guildId: string) {
    if (!isDiscordId(guildId)) throw new DomainError('INVALID_INPUT', '서버 식별자가 올바르지 않아요');
}

export async function initializeBotGuild(
    db: Database,
    guildId: string,
    input: { actorId: string; interactionId: string },
    access?: ScrimAccessDependencies
): Promise<BotInitializationResult> {
    requireGuildId(guildId);
    const actor = botActor(input.actorId);
    const dependencies = await getGuildAccessDependencies({ ...access, db });
    await requireGuildAdmin(actor, guildId, dependencies);
    const { discord } = dependencies;
    if (!discord.listMembers) throw new DiscordError(503, 'Discord 서버의 전체 멤버 목록을 가져올 수 없어요');
    // 일부 명단으로 완료하지 않도록 모든 페이지 조회를 저장보다 먼저 끝낸다.
    const members = await discord.listMembers(guildId);
    await requireGuildAdmin(actor, guildId, dependencies);
    const guild = await discord.getGuild(guildId);
    if (!guild) throw new DomainError('NOT_FOUND', '서버를 찾을 수 없어요');
    return db.transaction(async (tx) =>
        withBotReceipt(tx, { ...input, guildId, operation: 'initialize', payload: {} }, async () => {
            // receipt 외래키의 KEY SHARE와 충돌하지 않는 잠금으로 최초 시즌 생성만 직렬화한다.
            await tx
                .select({ id: guilds.id })
                .from(guilds)
                .where(eq(guilds.id, guildId))
                .for('no key update');
            await assertGuildAccess(tx, actor, guildId, true);
            const seasons = await tx.select().from(mmrSeasons).where(eq(mmrSeasons.guildId, guildId));
            const active = seasons.find((season) => season.endedAt === null);
            if (!active && seasons.length)
                throw new DomainError('CONFLICT', '종료된 시즌이 있어요. 새 시즌 운영을 먼저 준비해 주세요');
            await tx.insert(guildDiscordSettings).values({ guildId }).onConflictDoNothing();
            const [settings] = await tx
                .select({ channelId: guildDiscordSettings.recruitmentChannelId })
                .from(guildDiscordSettings)
                .where(eq(guildDiscordSettings.guildId, guildId));
            const recruitmentChannelId = settings?.channelId ?? null;
            const membersSynced = await saveGuildMembers(tx, guild, members);
            if (active) return { guildId, seasonId: active.id, membersSynced, recruitmentChannelId };
            const [season] = await tx
                .insert(mmrSeasons)
                .values({ guildId, name: '시즌 1' })
                .returning({ id: mmrSeasons.id });
            return { guildId, seasonId: season!.id, membersSynced, recruitmentChannelId };
        })
    );
}

export async function createBotScrim(
    db: Database,
    guildId: string,
    input: BotCreateScrimInput,
    access?: ScrimAccessDependencies
): Promise<BotCreateScrimResult> {
    requireGuildId(guildId);
    const actor = botActor(input.actorId);
    const settings = validateSettings(input);
    const { isAdmin } = await requireGuildMember(actor, guildId, { ...access, db });
    // 기존 생성 함수의 UUID 멱등키도 동일한 interaction에 고정한다.
    const hex = createHash('sha256')
        .update('discord:' + input.interactionId)
        .digest('hex');
    const requestId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    return db.transaction(async (tx) => {
        const { scrimId } = await withBotReceipt(
            tx,
            { ...input, guildId, operation: 'create-scrim', payload: settings },
            async () => ({
                scrimId: await createScrimInTransaction(tx, actor, guildId, settings, requestId)
            })
        );
        // 생성 결과는 고정하되 게시 상태는 같은 요청을 확인할 때마다 최신 작업에서 읽는다.
        return { scrimId, isAdmin, publication: await recruitmentPublication(tx, guildId, scrimId) };
    });
}

async function recruitmentPublication(
    tx: Transaction,
    guildId: string,
    scrimId: string
): Promise<BotCreateScrimResult['publication']> {
    const [row] = await tx
        .select({
            scrimStatus: scrims.status,
            channelId: guildDiscordSettings.recruitmentChannelId,
            status: discordPublicationJobs.status,
            sentChannelId: scrimDiscordMessages.channelId,
            messageId: scrimDiscordMessages.messageId
        })
        .from(scrims)
        .leftJoin(guildDiscordSettings, eq(guildDiscordSettings.guildId, scrims.guildId))
        .leftJoin(
            discordPublicationJobs,
            and(
                eq(discordPublicationJobs.scrimId, scrims.id),
                eq(discordPublicationJobs.kind, 'recruitment'),
                eq(discordPublicationJobs.subjectId, 'scrim')
            )
        )
        .leftJoin(
            scrimDiscordMessages,
            and(
                eq(scrimDiscordMessages.scrimId, scrims.id),
                eq(scrimDiscordMessages.kind, 'recruitment'),
                eq(scrimDiscordMessages.subjectId, 'scrim')
            )
        )
        .where(and(eq(scrims.guildId, guildId), eq(scrims.id, scrimId)));
    if (!row || row.scrimStatus === 'cancelled') return { state: 'inactive' };
    if (!row.channelId) return { state: 'unconfigured' };
    const channelId = row.channelId;
    if (row.status === 'blocked' || row.status === 'uncertain') return { state: row.status, channelId };
    if (row.status === 'sent' && row.messageId && row.sentChannelId === channelId)
        return { state: 'sent', channelId, messageId: row.messageId };
    if (row.status === 'pending' || row.status === 'processing') return { state: 'queued', channelId };
    return { state: 'inactive' };
}

async function registrationContext(
    tx: Transaction,
    guildId: string,
    scrimId: string,
    actorId: string
): Promise<BotRegistrationContext> {
    const [row] = await tx
        .select()
        .from(scrims)
        .where(and(eq(scrims.id, scrimId), eq(scrims.guildId, guildId)));
    if (!row) throw new DomainError('NOT_FOUND', '내전을 찾을 수 없어요');
    const accounts = await tx
        .select({
            id: riotAccounts.id,
            gameName: riotAccounts.gameName,
            tagLine: riotAccounts.tagLine,
            isPrimary: guildRiotAccounts.isPrimary
        })
        .from(guildRiotAccounts)
        .innerJoin(riotAccounts, eq(riotAccounts.id, guildRiotAccounts.riotAccountId))
        .where(and(eq(guildRiotAccounts.guildId, guildId), eq(guildRiotAccounts.userId, actorId)))
        .orderBy(desc(guildRiotAccounts.isPrimary), asc(guildRiotAccounts.linkedAt), asc(riotAccounts.id));
    const [mine] = await tx
        .select({
            id: scrimParticipantRegistrations.id,
            participantId: scrimParticipants.id,
            status: scrimParticipantRegistrations.status,
            availableAt: scrimParticipantRegistrations.availableAt,
            riotAccountId: scrimParticipants.riotAccountId,
            withdrawnAt: scrimParticipantRegistrations.withdrawnAt
        })
        .from(scrimParticipantRegistrations)
        .innerJoin(
            scrimParticipants,
            eq(scrimParticipants.id, scrimParticipantRegistrations.scrimParticipantId)
        )
        .where(and(eq(scrimParticipants.scrimId, scrimId), eq(scrimParticipants.userId, actorId)))
        .orderBy(
            sql`${scrimParticipantRegistrations.withdrawnAt} is null desc`,
            desc(scrimParticipantRegistrations.joinedAt),
            desc(scrimParticipantRegistrations.id)
        )
        .limit(1);
    const preferences = mine
        ? await tx
              .select()
              .from(scrimParticipantPreferences)
              .where(eq(scrimParticipantPreferences.scrimParticipantId, mine.participantId))
              .orderBy(asc(scrimParticipantPreferences.priority))
        : [];
    const counts = await registrationCounts(tx, row);
    const reason =
        row.status !== 'recruit'
            ? '모집이 마감되어 신청을 변경할 수 없어요'
            : (!mine || mine.withdrawnAt !== null) &&
                counts.selected + counts.standby >= counts.activeCapacity
              ? '신청 정원이 찼어요'
              : null;
    return {
        guildId,
        scrimId,
        title: row.title,
        scheduledAt: row.expectedStartAt?.toISOString() ?? null,
        status: row.status,
        canEdit: reason === null,
        reason,
        accounts: accounts.map((account) => ({
            id: account.id,
            label: `${account.gameName}#${account.tagLine}`,
            isPrimary: account.isPrimary
        })),
        registration: mine
            ? {
                  id: mine.id,
                  status: mine.status,
                  availableAt: mine.availableAt?.toISOString() ?? null,
                  riotAccountId: mine.riotAccountId,
                  positions: preferences.map((preference) => preference.position)
              }
            : null
    };
}

export async function getBotRegistration(
    db: Database,
    guildId: string,
    scrimId: string,
    actorId: string,
    access?: ScrimAccessDependencies
): Promise<BotRegistrationContext> {
    requireGuildId(guildId);
    requireUuid(scrimId, '내전');
    const actor = botActor(actorId);
    await requireGuildMember(actor, guildId, { ...access, db });
    return db.transaction(
        async (tx) => {
            await assertGuildAccess(tx, actor, guildId);
            return registrationContext(tx, guildId, scrimId, actorId);
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' }
    );
}

export async function mutateBotRegistration(
    db: Database,
    guildId: string,
    scrimId: string,
    input: BotRegistrationInput,
    access?: ScrimAccessDependencies
): Promise<BotRegistrationContext> {
    requireGuildId(guildId);
    requireUuid(scrimId, '내전');
    const actor = botActor(input.actorId);
    if (!['create', 'update', 'withdraw', 'standby'].includes(input.action))
        throw new DomainError('INVALID_INPUT', '신청 동작이 올바르지 않아요');
    const actions = {
        create: 'botRegister',
        update: 'botUpdate',
        withdraw: 'botWithdraw',
        standby: 'botStandby'
    } as const;
    noteRequestAction(actions[input.action]);
    if (input.action === 'standby') {
        if (typeof input.availableAt !== 'string' || typeof input.expectedScheduledAt !== 'string')
            throw new DomainError(
                'INVALID_INPUT',
                '모집 글에서 대기 신청을 다시 열고 합류 시각을 입력해 주세요'
            );
    } else if (input.availableAt !== undefined || input.expectedScheduledAt !== undefined) {
        throw new DomainError('INVALID_INPUT', '합류 시각은 대기 신청에서만 지정할 수 있어요');
    }
    if (input.action === 'create' && input.registrationId !== undefined)
        throw new DomainError('INVALID_INPUT', '신규 신청에는 기존 신청 식별자를 사용할 수 없어요');
    const creating =
        input.action === 'create' || (input.action === 'standby' && input.registrationId === undefined);
    if (!creating) requireUuid(input.registrationId ?? '', '신청');
    const registration =
        creating || input.action === 'update' || (input.action === 'standby' && input.positions !== undefined)
            ? validateRegistration({ riotAccountId: input.riotAccountId, positions: input.positions! })
            : null;
    await requireGuildMember(actor, guildId, { ...access, db });
    return db.transaction(async (tx) =>
        withBotReceipt(
            tx,
            { ...input, guildId, operation: 'registration:' + scrimId, payload: input },
            async () => {
                if (creating)
                    await createRegistrationInTransaction(
                        tx,
                        actor,
                        guildId,
                        scrimId,
                        { ...registration!, availableAt: input.availableAt },
                        { expectedScheduledAt: input.expectedScheduledAt }
                    );
                else if (input.action === 'update')
                    await updateRegistrationInTransaction(
                        tx,
                        actor,
                        guildId,
                        scrimId,
                        registration!,
                        input.registrationId,
                        input.expectedRegistration
                    );
                else if (input.action === 'standby')
                    await setOwnStandbyInTransaction(tx, actor, guildId, scrimId, {
                        registrationId: input.registrationId!,
                        expectedRegistration: input.expectedRegistration,
                        positions: registration?.positions,
                        expectedScheduledAt: input.expectedScheduledAt,
                        availableAt: input.availableAt
                    });
                else
                    await withdrawRegistrationInTransaction(
                        tx,
                        actor,
                        guildId,
                        scrimId,
                        input.registrationId,
                        input.expectedRegistration
                    );
                return registrationContext(tx, guildId, scrimId, actor.userId);
            }
        )
    );
}

export async function synchronizeBotGuild(
    db: Database,
    guildId: string,
    input: BotGuildSyncInput,
    access?: ScrimAccessDependencies
): Promise<void> {
    requireGuildId(guildId);
    if (!['available', 'removed', 'unavailable'].includes(input.state))
        throw new DomainError('INVALID_INPUT', '서버 동기화 상태가 올바르지 않아요');
    if (input.memberId !== undefined && !isDiscordId(input.memberId))
        throw new DomainError('INVALID_INPUT', '멤버 식별자가 올바르지 않아요');
    if (input.memberRemoved !== undefined && typeof input.memberRemoved !== 'boolean')
        throw new DomainError('INVALID_INPUT', '멤버 동기화 상태가 올바르지 않아요');
    // Discord의 일시 unavailable 이벤트는 봇 퇴장으로 취급하지 않는다.
    if (input.state === 'unavailable') return;
    const { discord } = await getGuildAccessDependencies({ ...access, db });
    if (input.memberId) {
        const known = await db.query.guildMembers.findFirst({
            where: and(eq(guildMembers.guildId, guildId), eq(guildMembers.userId, input.memberId))
        });
        if (!known) return;
        // 이벤트 내용을 저장하지 않고 현재 REST 결과로 탈퇴와 재가입까지 확인한다.
        await synchronizeGuildMembership(db, discord, input.memberId, guildId);
        return;
    }
    const guild = await discord.getGuild(guildId);
    if (!guild) {
        await db.transaction(async (tx) => {
            await tx
                .update(guilds)
                .set({ isActive: false, syncedAt: new Date() })
                .where(eq(guilds.id, guildId));
            await tx.update(guildMembers).set({ syncedAt: null }).where(eq(guildMembers.guildId, guildId));
        });
        return;
    }
    if (!discord.listRoles || !discord.listChannels || !discord.getCurrentUserId)
        throw new DomainError('SERVICE_UNAVAILABLE', 'Discord 동기화 기능을 사용할 수 없어요');
    const [roles, channels, botId] = await Promise.all([
        discord.listRoles(guildId),
        discord.listChannels(guildId),
        discord.getCurrentUserId()
    ]);
    const bot = await discord.getMember(guildId, botId);
    if (!bot) throw new DomainError('SERVICE_UNAVAILABLE', '봇의 서버 소속을 확인할 수 없어요');
    const categories = new Map(
        channels.filter((channel) => channel.type === 4).map((channel) => [channel.id, channel.name])
    );
    await db.transaction(async (tx) => {
        const before = await tx.query.guilds.findFirst({ where: eq(guilds.id, guildId) });
        await tx
            .insert(guilds)
            .values({
                id: guildId,
                name: guild.name,
                iconHash: guild.iconHash,
                isActive: true,
                syncedAt: new Date()
            })
            .onConflictDoUpdate({
                target: guilds.id,
                set: { name: guild.name, iconHash: guild.iconHash, isActive: true, syncedAt: new Date() }
            });
        await tx.delete(guildDiscordRoles).where(eq(guildDiscordRoles.guildId, guildId));
        const choices = roles.filter((role) => role.id !== guildId && !role.managed);
        if (choices.length)
            await tx.insert(guildDiscordRoles).values(
                choices.map((role) => ({
                    guildId,
                    roleId: role.id,
                    name: role.name,
                    position: role.position
                }))
            );
        await tx.delete(guildDiscordChannels).where(eq(guildDiscordChannels.guildId, guildId));
        const textChannels = channels.filter((channel) => channel.type === 0 || channel.type === 5);
        if (textChannels.length)
            await tx.insert(guildDiscordChannels).values(
                textChannels.map((channel) => ({
                    guildId,
                    channelId: channel.id,
                    name: channel.name,
                    position: channel.position,
                    categoryName: channel.parentId ? (categories.get(channel.parentId) ?? null) : null,
                    botCanPost: canPostToDiscordChannel({ ...guild, roles }, bot, channel)
                }))
            );
        // 역할·채널 변경 이벤트 뒤 화면의 오래된 운영 권한 힌트를 즉시 무효화한다.
        await tx.update(guildMembers).set({ syncedAt: null }).where(eq(guildMembers.guildId, guildId));
        if (before && !before.isActive) await enqueueGuildPublications(tx, guildId);
    });
}

export async function listFailedPublications(
    db: Database,
    guildId: string,
    actorId: string,
    access?: ScrimAccessDependencies,
    q = ''
): Promise<{ publications: BotFailedPublication[] }> {
    requireGuildId(guildId);
    const query = q.trim();
    if (query.length > 100 || query.includes('\0'))
        throw new DomainError('INVALID_INPUT', '검색어는 100자 이내의 올바른 문자열이어야 해요');
    await requireGuildAdmin(botActor(actorId), guildId, { ...access, db });
    const teamA = alias(scrimTeams, 'publication_team_a');
    const teamB = alias(scrimTeams, 'publication_team_b');
    const matchLabel = sql<string>`concat(coalesce(${matches.label}, '경기'), ' · ', coalesce(${teamA.name}, '팀'), ' vs ', coalesce(${teamB.name}, '팀'))`;
    const targetLabel = sql<string | null>`case
        when ${discordPublicationJobs.kind} = 'confirmation_dm'
            then coalesce(${scrimParticipants.displayName}, ${discordPublicationJobs.subjectId})
        when ${discordPublicationJobs.kind} = 'lineup'
            then case when ${matches.id} is null
                then concat('삭제된 라인업 · ', ${discordPublicationJobs.subjectId})
                else ${matchLabel} end
        when ${discordPublicationJobs.kind} = 'result' and ${games.id} is not null
            then concat(case when ${games.status} = 'cancelled' then '취소 결과 · ' else '' end,
                ${games.gameNumber}, '세트 · ', ${matchLabel})
        else null end`;
    // 표시할 제목·대상을 전체 실패 이력에서 먼저 검색한 뒤 Discord 선택지 상한을 적용한다.
    const pattern = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
    const rows = await db
        .select({
            job: discordPublicationJobs,
            title: scrims.title,
            targetLabel,
            message: scrimDiscordMessages,
            settings: guildDiscordSettings
        })
        .from(discordPublicationJobs)
        .innerJoin(scrims, eq(scrims.id, discordPublicationJobs.scrimId))
        .leftJoin(
            scrimDiscordMessages,
            and(
                eq(scrimDiscordMessages.scrimId, scrims.id),
                eq(scrimDiscordMessages.kind, discordPublicationJobs.kind),
                eq(scrimDiscordMessages.subjectId, discordPublicationJobs.subjectId)
            )
        )
        .leftJoin(guildDiscordSettings, eq(guildDiscordSettings.guildId, scrims.guildId))
        .leftJoin(
            scrimParticipants,
            and(
                eq(scrimParticipants.scrimId, scrims.id),
                eq(scrimParticipants.userId, discordPublicationJobs.subjectId),
                eq(discordPublicationJobs.kind, 'confirmation_dm')
            )
        )
        // subjectId에는 'scrim'과 Discord ID도 있으므로 대상 UUID 열을 text로 변환한다.
        .leftJoin(
            matchLineups,
            and(
                eq(discordPublicationJobs.kind, 'lineup'),
                eq(matchLineups.scrimId, scrims.id),
                eq(sql`${matchLineups.id}::text`, discordPublicationJobs.subjectId)
            )
        )
        .leftJoin(
            games,
            and(
                eq(discordPublicationJobs.kind, 'result'),
                eq(games.scrimId, scrims.id),
                eq(sql`${games.id}::text`, discordPublicationJobs.subjectId)
            )
        )
        .leftJoin(
            matches,
            and(
                eq(matches.scrimId, scrims.id),
                eq(matches.id, sql`coalesce(${matchLineups.matchId}, ${games.matchId})`)
            )
        )
        .leftJoin(teamA, and(eq(teamA.scrimId, scrims.id), eq(teamA.id, matches.teamAId)))
        .leftJoin(teamB, and(eq(teamB.scrimId, scrims.id), eq(teamB.id, matches.teamBId)))
        .where(
            and(
                eq(scrims.guildId, guildId),
                inArray(discordPublicationJobs.status, ['blocked', 'uncertain']),
                query ? ilike(sql`concat_ws(' · ', ${scrims.title}, ${targetLabel})`, pattern) : undefined
            )
        )
        .orderBy(desc(discordPublicationJobs.updatedAt), asc(discordPublicationJobs.id))
        .limit(25);
    return {
        publications: rows.map(({ job, title, targetLabel, message, settings }) => ({
            id: job.id,
            scrimId: job.scrimId,
            title,
            targetLabel,
            kind: job.kind,
            state: job.status as 'blocked' | 'uncertain',
            channelId:
                job.leaseChannelId ?? message?.channelId ?? publicationChannel(job.kind, settings) ?? null,
            messageId: job.leaseMessageId ?? message?.messageId ?? null,
            errorCode: job.errorCode
        }))
    };
}

function containsScrimLink(value: unknown, basePath: string, publicationId: string, depth = 0): boolean {
    if (depth > 12 || !value || typeof value !== 'object') return false;
    if (Array.isArray(value))
        return value.some((child) => containsScrimLink(child, basePath, publicationId, depth + 1));
    const object = value as Record<string, unknown>;
    if (typeof object.url === 'string') {
        try {
            const url = new URL(object.url);
            if (
                ['http:', 'https:'].includes(url.protocol) &&
                (url.pathname === basePath || url.pathname.startsWith(basePath + '/')) &&
                url.searchParams.get('publication') === publicationId
            )
                return true;
        } catch {
            /* URL이 아닌 값은 복구 근거로 사용하지 않는다. */
        }
    }
    return Object.values(object).some((child) =>
        containsScrimLink(child, basePath, publicationId, depth + 1)
    );
}

export async function retryBotPublication(
    db: Database,
    guildId: string,
    jobId: string,
    input: BotPublicationRetryInput,
    access?: ScrimAccessDependencies
): Promise<void> {
    requireGuildId(guildId);
    requireUuid(jobId, '게시 작업');
    const actor = botActor(input.actorId);
    if (input.messageId !== undefined && !isDiscordId(input.messageId))
        throw new DomainError('INVALID_INPUT', '메시지 식별자가 올바르지 않아요');
    if (input.confirmAbsent !== undefined && typeof input.confirmAbsent !== 'boolean')
        throw new DomainError('INVALID_INPUT', '메시지 부재 확인이 올바르지 않아요');
    if (input.messageId && input.confirmAbsent)
        throw new DomainError('INVALID_INPUT', '메시지 확인 방법을 하나만 골라 주세요');
    const dependencies = await getGuildAccessDependencies({ ...access, db });
    await requireGuildAdmin(actor, guildId, dependencies);
    const [before] = await db
        .select({ job: discordPublicationJobs, guildId: scrims.guildId })
        .from(discordPublicationJobs)
        .innerJoin(scrims, eq(scrims.id, discordPublicationJobs.scrimId))
        .where(and(eq(discordPublicationJobs.id, jobId), eq(scrims.guildId, guildId)));
    if (!before) throw new DomainError('NOT_FOUND', '게시 작업을 찾을 수 없어요');
    const needsConfirmation =
        before.job.status === 'uncertain' ||
        (before.job.status === 'blocked' && before.job.privacyRefreshMessageId !== null);
    if (needsConfirmation && !input.messageId && input.confirmAbsent !== true)
        throw new DomainError('INVALID_INPUT', '게시된 메시지 ID 또는 메시지가 없다는 확인이 필요해요');
    let recovered: { id: string; channelId: string } | null = null;
    if (input.messageId && ['blocked', 'uncertain'].includes(before.job.status)) {
        const [storedMessage] = await db
            .select()
            .from(scrimDiscordMessages)
            .where(
                and(
                    eq(scrimDiscordMessages.scrimId, before.job.scrimId),
                    eq(scrimDiscordMessages.kind, before.job.kind),
                    eq(scrimDiscordMessages.subjectId, before.job.subjectId)
                )
            );
        const settings = await db.query.guildDiscordSettings.findFirst({
            where: eq(guildDiscordSettings.guildId, guildId)
        });
        const channelId =
            before.job.leaseChannelId ??
            storedMessage?.channelId ??
            publicationChannel(before.job.kind, settings);
        if (!channelId && before.job.kind === 'confirmation_dm')
            throw new DomainError(
                'CONFLICT',
                'DM 채널을 확인할 수 없어요. 수신자에게 안내가 없음을 확인한 뒤 글없음확인으로 복구해 주세요'
            );
        if (!channelId || !dependencies.discord.getMessage || !dependencies.discord.getCurrentUserId)
            throw new DomainError('SERVICE_UNAVAILABLE', '게시 메시지를 확인할 수 없어요');
        const [message, botId] = await Promise.all([
            dependencies.discord.getMessage(channelId, input.messageId),
            dependencies.discord.getCurrentUserId()
        ]);
        if (
            !message ||
            message.authorId !== botId ||
            !containsScrimLink(
                message.components,
                `/g/${guildId}/scrims/${before.job.scrimId}`,
                before.job.id
            )
        )
            throw new DomainError('CONFLICT', '이 게시 작업의 봇 메시지인지 확인할 수 없어요');
        recovered = { id: message.id, channelId };
    }
    await db.transaction(async (tx) =>
        withBotReceipt(
            tx,
            { ...input, guildId, operation: 'retry-publication:' + jobId, payload: input },
            async () => {
                // 복구한 메시지의 FK도 같은 부모를 참조하므로 내전부터 잠근다.
                const [scrim] = await tx
                    .select({ id: scrims.id })
                    .from(scrims)
                    .where(and(eq(scrims.id, before.job.scrimId), eq(scrims.guildId, guildId)))
                    .for('update');
                if (!scrim) throw new DomainError('NOT_FOUND', '게시 대상 내전을 찾을 수 없어요');
                const [job] = await tx
                    .select()
                    .from(discordPublicationJobs)
                    .where(
                        and(
                            eq(discordPublicationJobs.id, jobId),
                            eq(discordPublicationJobs.scrimId, scrim.id)
                        )
                    )
                    .for('update');
                await assertGuildAccess(tx, actor, guildId, true);
                if (!job || !['blocked', 'uncertain'].includes(job.status))
                    throw new DomainError('CONFLICT', '이미 처리 중이거나 복구된 게시 작업이에요');
                if (
                    job.status !== before.job.status ||
                    job.leaseChannelId !== before.job.leaseChannelId ||
                    job.leaseRevision !== before.job.leaseRevision
                )
                    throw new DomainError('CONFLICT', '게시 상태가 변경됐어요. 다시 확인해 주세요');
                if (recovered) {
                    await tx
                        .insert(scrimDiscordMessages)
                        .values({
                            scrimId: job.scrimId,
                            kind: job.kind,
                            subjectId: job.subjectId,
                            channelId: recovered.channelId,
                            messageId: recovered.id,
                            publishedRevision: job.leaseRevision ?? 0
                        })
                        .onConflictDoUpdate({
                            target: [
                                scrimDiscordMessages.scrimId,
                                scrimDiscordMessages.kind,
                                scrimDiscordMessages.subjectId
                            ],
                            set: {
                                channelId: recovered.channelId,
                                messageId: recovered.id,
                                publishedRevision: job.leaseRevision ?? 0
                            }
                        });
                } else if (input.confirmAbsent) {
                    await tx
                        .delete(scrimDiscordMessages)
                        .where(
                            and(
                                eq(scrimDiscordMessages.scrimId, job.scrimId),
                                eq(scrimDiscordMessages.kind, job.kind),
                                eq(scrimDiscordMessages.subjectId, job.subjectId)
                            )
                        );
                }
                await tx
                    .update(discordPublicationJobs)
                    .set({
                        status: 'pending',
                        attempts: 0,
                        nextAttemptAt: new Date(),
                        errorCode: null,
                        // 실제 글 또는 부재를 확인한 운영자의 명시 복구는 기존 게시 정책으로 재개한다.
                        privacyRefreshMessageId: null,
                        nonce: input.confirmAbsent
                            ? randomUUID().replaceAll('-', '').slice(0, 24)
                            : job.nonce,
                        leaseToken: null,
                        leaseUntil: null,
                        leaseRevision: null,
                        leaseChannelId: null,
                        leaseMessageId: null,
                        leaseOperation: null
                    })
                    .where(eq(discordPublicationJobs.id, jobId));
                return { ok: true };
            }
        )
    );
}

export async function listKnownBotMembers(
    db: Database,
    guildId: string,
    after?: string
): Promise<{ memberIds: string[]; nextCursor: string | null }> {
    requireGuildId(guildId);
    if (after !== undefined && !isDiscordId(after))
        throw new DomainError('INVALID_INPUT', '멤버 조회 위치가 올바르지 않아요');
    const guild = await db.query.guilds.findFirst({
        where: and(eq(guilds.id, guildId), eq(guilds.isActive, true))
    });
    if (!guild) throw new DomainError('NOT_FOUND', '서버를 찾을 수 없어요');
    noteVerifiedGuild(guild.id);
    const rows = await db
        .select({ id: guildMembers.userId })
        .from(guildMembers)
        .where(and(eq(guildMembers.guildId, guildId), after ? gt(guildMembers.userId, after) : undefined))
        .orderBy(asc(guildMembers.userId))
        .limit(101);
    const memberIds = rows.slice(0, 100).map((row) => row.id);
    return { memberIds, nextCursor: rows.length > 100 ? memberIds[memberIds.length - 1]! : null };
}

/** 봇이 꺼진 동안의 탈퇴도 복구한다. 완전한 목록 조회가 실패하면 DB 활성 상태를 바꾸지 않는다. */
export async function reconcileBotGuilds(db: Database, access?: ScrimAccessDependencies): Promise<void> {
    const { discord } = await getGuildAccessDependencies({ ...access, db });
    const checkedAt = new Date();
    const remote = await discord.listGuilds();
    const actualIds = new Set(remote.map((guild) => guild.id));
    await db.transaction(async (tx) => {
        const known = await tx
            .select({ id: guilds.id })
            .from(guilds)
            .where(
                and(eq(guilds.isActive, true), or(isNull(guilds.syncedAt), lte(guilds.syncedAt, checkedAt)))
            )
            .for('update');
        const removed = known.filter((guild) => !actualIds.has(guild.id)).map((guild) => guild.id);
        if (!removed.length) return;
        await tx
            .update(guilds)
            .set({ isActive: false, syncedAt: new Date() })
            .where(inArray(guilds.id, removed));
        await tx.update(guildMembers).set({ syncedAt: null }).where(inArray(guildMembers.guildId, removed));
    });
}

async function manualRegistrationContext(
    tx: Transaction,
    guildId: string,
    scrimId: string
): Promise<BotManualRegistrationContext> {
    const [scrim] = await tx
        .select({
            id: scrims.id,
            title: scrims.title,
            status: scrims.status,
            teamCount: scrims.teamCount,
            reserveCapacity: scrims.reserveCapacity
        })
        .from(scrims)
        .where(and(eq(scrims.id, scrimId), eq(scrims.guildId, guildId)));
    if (!scrim) throw new DomainError('NOT_FOUND', '내전을 찾을 수 없어요');
    const counts = await registrationCounts(tx, scrim);
    const reason =
        scrim.status !== 'recruit'
            ? '모집이 마감되어 참가자를 추가할 수 없어요.'
            : counts.selected + counts.standby >= counts.activeCapacity
              ? '신청 정원이 찼어요.'
              : null;
    return { guildId, scrimId, title: scrim.title, canAdd: reason === null, reason };
}

/** 모집 글의 운영자용 참가자 선택 화면에서만 사용하는 조회다. */
export async function getBotManualRegistration(
    db: Database,
    guildId: string,
    scrimId: string,
    actorId: string,
    access?: ScrimAccessDependencies
): Promise<BotManualRegistrationContext> {
    requireGuildId(guildId);
    requireUuid(scrimId, '내전');
    const actor = botActor(actorId);
    await requireGuildAdmin(actor, guildId, { ...access, db });
    return db.transaction(
        async (tx) => {
            await assertGuildAccess(tx, actor, guildId, true);
            return manualRegistrationContext(tx, guildId, scrimId);
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' }
    );
}

export async function addBotParticipant(
    db: Database,
    guildId: string,
    scrimId: string,
    input: BotManualRegistrationInput,
    access?: ScrimAccessDependencies
): Promise<BotManualRegistrationResult> {
    requireGuildId(guildId);
    requireUuid(scrimId, '내전');
    const actor = botActor(input.actorId);
    const target = botActor(input.userId);
    const dependencies = await getGuildAccessDependencies({ ...access, db });
    await requireGuildAdmin(actor, guildId, dependencies);
    // 대상의 현재 서버 소속을 확인하면서 미등록 사용자를 만들고 봇·탈퇴 사용자는 제외한다.
    await requireGuildMember(target, guildId, dependencies);
    return db.transaction(async (tx) =>
        withBotReceipt(
            tx,
            {
                ...input,
                guildId,
                operation: 'manual-registration:' + scrimId,
                payload: { userId: input.userId }
            },
            async () => {
                await createManualRegistrationInTransaction(tx, actor, target, guildId, scrimId);
                const [participant] = await tx
                    .select({
                        status: scrimParticipantRegistrations.status,
                        nickname: guildMembers.nickname,
                        username: users.username,
                        globalName: users.globalName
                    })
                    .from(scrimParticipantRegistrations)
                    .innerJoin(
                        scrimParticipants,
                        eq(scrimParticipants.id, scrimParticipantRegistrations.scrimParticipantId)
                    )
                    .innerJoin(users, eq(users.id, scrimParticipants.userId))
                    .innerJoin(
                        guildMembers,
                        and(eq(guildMembers.guildId, guildId), eq(guildMembers.userId, users.id))
                    )
                    .where(
                        and(
                            eq(scrimParticipants.scrimId, scrimId),
                            eq(scrimParticipants.userId, input.userId),
                            isNull(scrimParticipantRegistrations.withdrawnAt)
                        )
                    )
                    .limit(1);
                if (!participant || (participant.status !== 'selected' && participant.status !== 'standby'))
                    throw new DomainError('CONFLICT', '참가 처리 결과를 다시 확인해 주세요.');
                return {
                    context: await manualRegistrationContext(tx, guildId, scrimId),
                    participant: {
                        name: discordDisplayName(participant, participant.nickname),
                        status: participant.status
                    }
                };
            }
        )
    );
}
