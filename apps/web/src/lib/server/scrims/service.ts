import { noteRequestTarget } from '../operations/context.ts';
import { and, asc, eq, inArray, isNotNull, isNull, lte, ne, sql } from 'drizzle-orm';
import {
    playCapacity,
    registrationCapacity,
    RESERVE_CAPACITY,
    TEAM_COUNT,
    TEAM_NAMES
} from '../../features/scrims/settings.ts';
import type { LolPosition } from '../../features/guild/types.ts';
import type { ManualRegistrationResult, ScrimSettings } from '../../features/scrims/types.ts';
import { requireUser } from '../auth/guards.ts';
import { lockUserLifecycleChanges } from '../accounts/lifecycle.ts';
import type { Actor } from '../auth/types.ts';
import type { Database, Transaction } from '../db/types.ts';
import {
    auctions,
    games,
    guildMembers,
    guildRiotAccounts,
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
import { assertRecoverableParticipants } from './recovery.ts';
import { lockMmrSeason } from '../mmr/service.ts';
import {
    activeScrimCancellation,
    cancelRunningScrimInTransaction,
    fullCancellationRestoreBlock,
    restoreFullCancellationInTransaction
} from './cancellation.ts';
import { enqueueScrimPublications } from '../discord/publications.ts';
import { enqueueAuctionJobs } from '../riot/auction-cache.ts';
import {
    assertGuildAccess,
    requireGuildAdmin,
    requireGuildMember,
    type GuildAccessDependencies
} from '../guild/access.ts';
import { isDiscordId } from '../discord/client.ts';
import { discordDisplayName } from '../discord/display-name.ts';
import {
    assertCapacity,
    assertEditableSettings,
    assertRevision,
    requireRecruitment,
    requireRevision,
    requireUuid,
    validateRegistration,
    validateSelection,
    validateSettings,
    validateStandbyTime
} from './validation.ts';

type ScrimRow = typeof scrims.$inferSelect;
export type RevisionInput = { expectedRevision: number };
type RegistrationPreferences = { riotAccountId: string | null; positions: readonly LolPosition[] };
export type RegistrationInput = RegistrationPreferences & { availableAt?: string };
export type ScrimAccessDependencies = Pick<GuildAccessDependencies, 'discord'>;

export function settingsFromRow(row: ScrimRow): ScrimSettings {
    return {
        title: row.title,
        scheduledAt: row.expectedStartAt?.toISOString() ?? null,
        teamCount: row.teamCount,
        reserveCapacity: row.reserveCapacity,
        hardFearless: row.isHardFearless
    };
}

export async function lockScrim(
    tx: Transaction,
    actor: Actor,
    guildId: string,
    scrimId: string,
    manager: boolean,
    expectedRevision?: number
): Promise<ScrimRow> {
    const [row] = await tx
        .select()
        .from(scrims)
        .where(and(eq(scrims.id, scrimId), eq(scrims.guildId, guildId)))
        .for('update');
    if (!row) throw new DomainError('NOT_FOUND', '내전을 찾을 수 없어요');
    await assertGuildAccess(tx, actor, guildId, manager);
    noteRequestTarget(row.guildId, row.id);
    if (expectedRevision !== undefined) assertRevision(row.revision, expectedRevision);
    return row;
}

export async function bumpRevision(tx: Transaction, scrimId: string): Promise<void> {
    await tx
        .update(scrims)
        .set({ revision: sql`${scrims.revision} + 1` })
        .where(eq(scrims.id, scrimId));
    await enqueueScrimPublications(tx, scrimId);
}

async function registrations(tx: Transaction, scrimId: string) {
    return tx
        .select({
            id: scrimParticipantRegistrations.id,
            participantId: scrimParticipants.id,
            riotAccountId: scrimParticipants.riotAccountId,
            userId: scrimParticipants.userId,
            status: scrimParticipantRegistrations.status,
            availableAt: scrimParticipantRegistrations.availableAt
        })
        .from(scrimParticipantRegistrations)
        .innerJoin(
            scrimParticipants,
            eq(scrimParticipants.id, scrimParticipantRegistrations.scrimParticipantId)
        )
        .where(
            and(eq(scrimParticipants.scrimId, scrimId), isNull(scrimParticipantRegistrations.withdrawnAt))
        );
}

type RegistrationSnapshot = RegistrationPreferences & {
    id: string;
    status: string;
    availableAt: string | null;
};

// 내전 잠금을 얻은 뒤 본인의 신청만 비교한다. 다른 참가자의 변경은 편집을 막지 않는다.
async function checkRegistrationSnapshot(
    tx: Transaction,
    mine: Awaited<ReturnType<typeof registrations>>[number],
    expected?: RegistrationSnapshot
) {
    if (expected === undefined) return;
    const preferences = await tx
        .select({ position: scrimParticipantPreferences.position })
        .from(scrimParticipantPreferences)
        .where(eq(scrimParticipantPreferences.scrimParticipantId, mine.participantId))
        .orderBy(asc(scrimParticipantPreferences.priority));
    if (
        !expected ||
        expected.id !== mine.id ||
        expected.status !== mine.status ||
        expected.riotAccountId !== mine.riotAccountId ||
        expected.availableAt !== (mine.availableAt?.toISOString() ?? null) ||
        !Array.isArray(expected.positions) ||
        expected.positions.length !== preferences.length ||
        preferences.some(({ position }, index) => expected.positions[index] !== position)
    )
        throw new DomainError('CONFLICT', '신청 내용이 바뀌었어요. 내 신청을 다시 확인해 주세요.');
}

function timedStandbyInScrim(tx: Transaction, scrimId: string) {
    return and(
        isNotNull(scrimParticipantRegistrations.availableAt),
        inArray(
            scrimParticipantRegistrations.scrimParticipantId,
            tx
                .select({ id: scrimParticipants.id })
                .from(scrimParticipants)
                .where(eq(scrimParticipants.scrimId, scrimId))
        )
    );
}

async function clearStandbyTimes(tx: Transaction, scrimId: string) {
    await tx
        .update(scrimParticipantRegistrations)
        .set({ availableAt: null })
        .where(timedStandbyInScrim(tx, scrimId));
}

/** 호출자가 잡은 모집 내전 잠금 안에서만 빈 선발 자리를 채운다. */
async function fillStandbyVacancies(tx: Transaction, scrimId: string, teamCount: number) {
    const result = await tx.execute(sql`
        WITH active AS (
            SELECT r.id, r.status, r.available_at, r.joined_at
            FROM ${scrimParticipantRegistrations} AS r
            JOIN ${scrimParticipants} AS p ON p.id = r.scrim_participant_id
            WHERE p.scrim_id = ${scrimId} AND r.withdrawn_at IS NULL
        ), ready AS (
            SELECT id FROM active
            WHERE status = 'standby' AND available_at <= statement_timestamp()
            ORDER BY available_at, joined_at, id
            LIMIT (
                SELECT greatest(0, ${playCapacity(teamCount)}::int - count(*) FILTER (WHERE status = 'selected'))
                FROM active
            )
        )
        UPDATE ${scrimParticipantRegistrations} SET status = 'selected', available_at = NULL
        WHERE id IN (SELECT id FROM ready)
    `);
    return (result.rowCount ?? 0) > 0;
}

export async function promoteDueStandby(db: Database): Promise<void> {
    const due = lte(scrimParticipantRegistrations.availableAt, sql`now()`);
    const candidates = await db
        .selectDistinct({ id: scrimParticipants.scrimId })
        .from(scrimParticipantRegistrations)
        .innerJoin(
            scrimParticipants,
            eq(scrimParticipants.id, scrimParticipantRegistrations.scrimParticipantId)
        )
        .innerJoin(scrims, eq(scrims.id, scrimParticipants.scrimId))
        .where(
            and(
                due,
                isNull(scrimParticipantRegistrations.withdrawnAt),
                eq(scrimParticipantRegistrations.status, 'standby'),
                eq(scrims.status, 'recruit')
            )
        );
    for (const { id } of candidates) {
        await db.transaction(async (tx) => {
            const [open] = await tx
                .select({ teamCount: scrims.teamCount })
                .from(scrims)
                .where(and(eq(scrims.id, id), eq(scrims.status, 'recruit')))
                .for('update', { skipLocked: true });
            if (!open) return;
            if (await fillStandbyVacancies(tx, id, open.teamCount)) await bumpRevision(tx, id);
        });
    }
}

/** 계정 연결·해제와 같은 사용자 → 계정 → 내전 순서로 잠근다. */
async function lockRegistrationAccounts(
    tx: Transaction,
    actor: Actor,
    guildId: string,
    scrimId: string,
    nextAccountId?: string | null
) {
    const [user] = await tx.select().from(users).where(eq(users.id, actor.userId)).for('no key update');
    if (!user || user.withdrawnAt) throw new DomainError('UNAUTHENTICATED', '다시 로그인해 주세요');
    const [participant] = await tx
        .select()
        .from(scrimParticipants)
        .where(and(eq(scrimParticipants.scrimId, scrimId), eq(scrimParticipants.userId, actor.userId)));
    const accountIds = [
        ...new Set([participant?.riotAccountId, nextAccountId].filter((id): id is string => !!id))
    ].sort();
    const accounts = accountIds.length
        ? await tx
              .select()
              .from(riotAccounts)
              .where(inArray(riotAccounts.id, accountIds))
              .orderBy(asc(riotAccounts.id))
              .for('update')
        : [];
    if (nextAccountId) {
        const [link] = await tx
            .select()
            .from(guildRiotAccounts)
            .where(
                and(
                    eq(guildRiotAccounts.guildId, guildId),
                    eq(guildRiotAccounts.riotAccountId, nextAccountId),
                    eq(guildRiotAccounts.userId, actor.userId)
                )
            )
            .for('update');
        if (!accounts.some((account) => account.id === nextAccountId) || !link)
            throw new DomainError('INVALID_INPUT', '이 서버에서 본인에게 연결된 Riot 계정을 골라 주세요', {
                riotAccountId: '이 서버에서 본인에게 연결된 Riot 계정을 골라 주세요'
            });
    }
    return { user, participant };
}

async function requireUnusedAccount(
    tx: Transaction,
    scrimId: string,
    accountId: string | null,
    participantId?: string
): Promise<void> {
    if (!accountId) return;
    const [other] = await tx
        .select({ id: scrimParticipants.id })
        .from(scrimParticipants)
        .where(
            and(
                eq(scrimParticipants.scrimId, scrimId),
                eq(scrimParticipants.riotAccountId, accountId),
                participantId ? ne(scrimParticipants.id, participantId) : undefined
            )
        )
        .limit(1);
    if (other) throw new DomainError('CONFLICT', '이 Riot 계정은 이 내전의 다른 참가자가 사용한 계정이에요');
}

async function replacePreferences(
    tx: Transaction,
    participantId: string,
    positions: readonly LolPosition[]
): Promise<void> {
    await tx
        .delete(scrimParticipantPreferences)
        .where(eq(scrimParticipantPreferences.scrimParticipantId, participantId));
    await tx.insert(scrimParticipantPreferences).values(
        positions.map((position, index) => ({
            scrimParticipantId: participantId,
            position,
            priority: index + 1
        }))
    );
}

export async function createScrim(
    db: Database,
    actor: Actor | null,
    guildId: string,
    input: ScrimSettings<number> & { requestId: string },
    access?: ScrimAccessDependencies
): Promise<string> {
    const user = requireUser(actor);
    const settings = validateSettings(input);
    const requestId = requireUuid(input.requestId, '요청');
    await requireGuildAdmin(user, guildId, { ...access, db });
    return db.transaction((tx) => createScrimInTransaction(tx, user, guildId, settings, requestId));
}

export async function createScrimInTransaction(
    tx: Transaction,
    user: Actor,
    guildId: string,
    settings: ScrimSettings,
    requestId: string
): Promise<string> {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, user.userId)).for('no key update');
    await assertGuildAccess(tx, user, guildId, true);
    const [existing] = await tx
        .select({ id: scrims.id, guildId: scrims.guildId })
        .from(scrims)
        .where(and(eq(scrims.createdByUserId, user.userId), eq(scrims.creationRequestId, requestId)))
        .limit(1);
    if (existing) {
        if (existing.guildId !== guildId)
            throw new DomainError('CONFLICT', '다른 생성 요청과 겹쳤어요. 다시 시도해 주세요');
        return existing.id;
    }
    const [season] = await tx
        .select({ id: mmrSeasons.id })
        .from(mmrSeasons)
        .where(and(eq(mmrSeasons.guildId, guildId), isNull(mmrSeasons.endedAt)))
        .limit(1)
        .for('share');
    if (!season) throw new DomainError('CONFLICT', '활성 시즌이 없어요. 서버 초기 설정을 먼저 완료해 주세요');
    const [created] = await tx
        .insert(scrims)
        .values({
            guildId,
            createdByUserId: user.userId,
            creationRequestId: requestId,
            mmrSeasonId: season.id,
            title: settings.title,
            expectedStartAt: settings.scheduledAt ? new Date(settings.scheduledAt) : null,
            teamCount: settings.teamCount,
            reserveCapacity: settings.reserveCapacity,
            isHardFearless: settings.hardFearless
        })
        .returning({ id: scrims.id });
    await enqueueScrimPublications(tx, created!.id);
    return created!.id;
}

export async function createRegistration(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RegistrationInput,
    access?: ScrimAccessDependencies
): Promise<void> {
    const user = requireUser(actor);
    requireUuid(scrimId, '내전');
    const next = { ...validateRegistration(input), availableAt: input.availableAt };
    await requireGuildMember(user, guildId, { ...access, db });
    await db.transaction((tx) => createRegistrationInTransaction(tx, user, guildId, scrimId, next));
}

export async function createRegistrationInTransaction(
    tx: Transaction,
    user: Actor,
    guildId: string,
    scrimId: string,
    next: RegistrationInput,
    options: { joinedBy?: Actor; expectedScheduledAt?: string } = {}
): Promise<'selected' | 'standby'> {
    const { joinedBy } = options;
    const { user: profile, participant } = await lockRegistrationAccounts(
        tx,
        user,
        guildId,
        scrimId,
        next.riotAccountId
    );
    const row = await lockScrim(tx, joinedBy ?? user, guildId, scrimId, Boolean(joinedBy));
    if (joinedBy) await assertGuildAccess(tx, user, guildId);
    requireRecruitment(row.status);
    // 주기 작업 직전에 신청하더라도 이미 합류할 수 있는 대기자가 먼저 들어간다.
    await fillStandbyVacancies(tx, row.id, row.teamCount);
    const active = await registrations(tx, row.id);
    const current = active.find((registration) => registration.userId === user.userId);
    if (current)
        throw new DomainError('CONFLICT', '이미 신청했어요', undefined, { reason: 'ALREADY_REGISTERED' });
    const hasPlaySlot =
        active.filter((entry) => entry.status === 'selected').length < playCapacity(row.teamCount);
    const availableAt = validateStandbyTime(next.availableAt);
    checkStandbySchedule(row, options.expectedScheduledAt, availableAt);
    const status = !availableAt && hasPlaySlot ? 'selected' : 'standby';
    if (status === 'standby' && active.length >= registrationCapacity(row))
        throw new DomainError('CONFLICT', '신청 정원이 찼어요', undefined, { reason: 'CAPACITY_FULL' });
    await requireUnusedAccount(tx, row.id, next.riotAccountId, participant?.id);
    const [membership] = await tx
        .select({ nickname: guildMembers.nickname })
        .from(guildMembers)
        .where(and(eq(guildMembers.guildId, guildId), eq(guildMembers.userId, user.userId)));
    const displayName = discordDisplayName(profile, membership?.nickname);
    let participantId = participant?.id;
    if (participantId) {
        await tx
            .update(scrimParticipants)
            .set({
                riotAccountId: next.riotAccountId,
                displayName,
                teamId: null,
                position: null
            })
            .where(eq(scrimParticipants.id, participantId));
    } else {
        const [created] = await tx
            .insert(scrimParticipants)
            .values({
                scrimId: row.id,
                userId: user.userId,
                riotAccountId: next.riotAccountId,
                displayName
            })
            .returning({ id: scrimParticipants.id });
        participantId = created!.id;
    }
    await replacePreferences(tx, participantId, next.positions);
    await tx.insert(scrimParticipantRegistrations).values({
        scrimParticipantId: participantId,
        joinedByUserId: joinedBy?.userId ?? user.userId,
        status,
        availableAt
    });
    await bumpRevision(tx, row.id);
    return status;
}

/** 운영자가 실제 서버 멤버를 대신 신청한다. 정원·대기·중복 검사는 본인 신청과 공유한다. */
export async function createManualRegistration(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: { userId: string },
    access?: ScrimAccessDependencies
): Promise<'selected' | 'standby'> {
    const operator = requireUser(actor);
    requireUuid(scrimId, '내전');
    if (!isDiscordId(input.userId)) throw new DomainError('INVALID_INPUT', '추가할 서버 멤버를 골라 주세요');
    const target: Actor = { userId: input.userId, isServiceAdmin: false };
    await requireGuildAdmin(operator, guildId, { ...access, db });
    // 실제 소속과 봇 여부를 확인하면서 사전 웹 가입이 없는 대상도 등록한다.
    await requireGuildMember(target, guildId, { ...access, db });
    return db.transaction((tx) =>
        createManualRegistrationInTransaction(tx, operator, target, guildId, scrimId)
    );
}

/** 앞선 성공을 보존하고, 선택 순서대로 기존 단건 검증과 정원 잠금을 적용한다. */
export async function createManualRegistrations(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    userIds: string[],
    access?: ScrimAccessDependencies
): Promise<ManualRegistrationResult[]> {
    requireUser(actor);
    const maximum = playCapacity(TEAM_COUNT.max) + RESERVE_CAPACITY.max;
    if (!userIds.length || userIds.length > maximum || userIds.some((id) => !isDiscordId(id)))
        throw new DomainError('INVALID_INPUT', `추가할 서버 멤버를 1~${maximum}명 골라 주세요`);
    requireUuid(scrimId, '내전');
    await requireGuildAdmin(actor, guildId, { ...access, db });
    const results: ManualRegistrationResult[] = [];
    for (const userId of new Set(userIds)) {
        try {
            const status = await createManualRegistration(db, actor, guildId, scrimId, { userId }, access);
            results.push({ userId, status });
        } catch (cause) {
            if (!(cause instanceof DomainError)) throw cause;
            results.push({ userId, status: 'failed', message: cause.message });
        }
    }
    return results;
}

export async function createManualRegistrationInTransaction(
    tx: Transaction,
    operator: Actor,
    target: Actor,
    guildId: string,
    scrimId: string
): Promise<'selected' | 'standby'> {
    const [primary] = await tx
        .select({ id: guildRiotAccounts.riotAccountId })
        .from(guildRiotAccounts)
        .where(and(eq(guildRiotAccounts.guildId, guildId), eq(guildRiotAccounts.userId, target.userId)))
        .orderBy(
            sql`${guildRiotAccounts.isPrimary} desc`,
            asc(guildRiotAccounts.linkedAt),
            asc(guildRiotAccounts.riotAccountId)
        )
        .limit(1);
    return createRegistrationInTransaction(
        tx,
        target,
        guildId,
        scrimId,
        { riotAccountId: primary?.id ?? null, positions: ['top', 'jungle', 'mid', 'bot', 'support'] },
        { joinedBy: operator }
    );
}

function checkStandbySchedule(
    row: ScrimRow,
    expectedScheduledAt: string | undefined,
    availableAt: Date | null
) {
    if (expectedScheduledAt === undefined) return;
    if (!row.expectedStartAt || row.expectedStartAt.toISOString() !== expectedScheduledAt)
        throw new DomainError(
            'CONFLICT',
            '예정 시작 시각이 변경됐어요. 모집 글에서 대기 신청을 다시 열어 주세요'
        );
    if (!availableAt || availableAt <= row.expectedStartAt)
        throw new DomainError('INVALID_INPUT', '예정 시작 시각보다 늦은 합류 시각을 입력해 주세요');
}

/** 기존 계정과 신청 순서는 유지하고, 변경한 희망 포지션은 합류 시각과 함께 저장한다. */
export async function setOwnStandbyInTransaction(
    tx: Transaction,
    user: Actor,
    guildId: string,
    scrimId: string,
    input: {
        registrationId: string;
        availableAt?: string;
        expectedScheduledAt?: string;
        positions?: readonly LolPosition[];
        expectedRegistration?: RegistrationSnapshot;
    }
): Promise<void> {
    await lockRegistrationAccounts(tx, user, guildId, scrimId);
    const row = await lockScrim(tx, user, guildId, scrimId, false);
    requireRecruitment(row.status);
    const active = await registrations(tx, row.id);
    const mine = active.find((registration) => registration.userId === user.userId);
    if (!mine || mine.id !== input.registrationId)
        throw new DomainError('CONFLICT', '신청이 변경됐어요. 내 신청을 다시 열어 주세요');
    await checkRegistrationSnapshot(tx, mine, input.expectedRegistration);
    const availableAt = validateStandbyTime(input.availableAt);
    checkStandbySchedule(row, input.expectedScheduledAt, availableAt);
    const sameTime = mine.status === 'standby' && mine.availableAt?.getTime() === availableAt?.getTime();
    const positions = input.positions;
    const changePositions = positions && positions.join() !== input.expectedRegistration?.positions.join();
    if (sameTime && !changePositions) return;
    if (
        mine.status === 'selected' &&
        active.filter((entry) => entry.status === 'standby').length >= registrationCapacity(row)
    )
        throw new DomainError('CONFLICT', '대기 정원이 찼어요', undefined, { reason: 'CAPACITY_FULL' });
    if (changePositions) await replacePreferences(tx, mine.participantId, positions);
    if (!sameTime)
        await tx
            .update(scrimParticipantRegistrations)
            .set({ status: 'standby', availableAt })
            .where(eq(scrimParticipantRegistrations.id, mine.id));
    if (mine.status === 'selected') {
        await tx
            .update(scrimParticipants)
            .set({ teamId: null, position: null })
            .where(eq(scrimParticipants.id, mine.participantId));
        await fillStandbyVacancies(tx, row.id, row.teamCount);
    }
    await bumpRevision(tx, row.id);
}

export async function updateRegistration(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RegistrationPreferences,
    access?: ScrimAccessDependencies
): Promise<void> {
    const user = requireUser(actor);
    requireUuid(scrimId, '내전');
    const next = validateRegistration(input);
    await requireGuildMember(user, guildId, { ...access, db });
    await db.transaction((tx) => updateRegistrationInTransaction(tx, user, guildId, scrimId, next));
}

export async function updateRegistrationInTransaction(
    tx: Transaction,
    user: Actor,
    guildId: string,
    scrimId: string,
    next: RegistrationPreferences,
    expectedRegistrationId?: string,
    expectedRegistration?: RegistrationSnapshot
): Promise<void> {
    const { participant } = await lockRegistrationAccounts(tx, user, guildId, scrimId, next.riotAccountId);
    const row = await lockScrim(tx, user, guildId, scrimId, false);
    requireRecruitment(row.status);
    const mine = (await registrations(tx, row.id)).find(
        (registration) => registration.userId === user.userId
    );
    if (!participant || !mine) throw new DomainError('NOT_FOUND', '신청 기록을 찾을 수 없어요');
    if (expectedRegistrationId !== undefined && mine.id !== expectedRegistrationId)
        throw new DomainError('CONFLICT', '신청이 변경됐어요. 내 신청을 다시 열어 주세요');
    await checkRegistrationSnapshot(tx, mine, expectedRegistration);
    await requireUnusedAccount(tx, row.id, next.riotAccountId, participant.id);
    await tx
        .update(scrimParticipants)
        .set({ riotAccountId: next.riotAccountId })
        .where(eq(scrimParticipants.id, participant.id));
    await replacePreferences(tx, participant.id, next.positions);
    await bumpRevision(tx, row.id);
}

export async function withdrawRegistration(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    access?: ScrimAccessDependencies
): Promise<void> {
    const user = requireUser(actor);
    requireUuid(scrimId, '내전');
    await requireGuildMember(user, guildId, { ...access, db });
    await db.transaction((tx) => withdrawRegistrationInTransaction(tx, user, guildId, scrimId));
}

export async function withdrawRegistrationInTransaction(
    tx: Transaction,
    user: Actor,
    guildId: string,
    scrimId: string,
    expectedRegistrationId?: string,
    expectedRegistration?: RegistrationSnapshot
): Promise<void> {
    await lockRegistrationAccounts(tx, user, guildId, scrimId);
    const row = await lockScrim(tx, user, guildId, scrimId, false);
    requireRecruitment(row.status);
    const mine = (await registrations(tx, row.id)).find(
        (registration) => registration.userId === user.userId
    );
    if (!mine) throw new DomainError('NOT_FOUND', '이미 철회된 신청이에요');
    if (expectedRegistrationId !== undefined && mine.id !== expectedRegistrationId)
        throw new DomainError('CONFLICT', '신청이 변경됐어요. 내 신청을 다시 열어 주세요');
    await checkRegistrationSnapshot(tx, mine, expectedRegistration);
    await tx
        .update(scrimParticipantRegistrations)
        .set({
            status: 'withdrawn',
            availableAt: null,
            withdrawnAt: new Date(),
            withdrawnByUserId: user.userId,
            withdrawalReason: '본인 철회'
        })
        .where(eq(scrimParticipantRegistrations.id, mine.id));
    await tx
        .update(scrimParticipants)
        .set({ teamId: null, position: null })
        .where(eq(scrimParticipants.id, mine.participantId));
    if (mine.status === 'selected') await fillStandbyVacancies(tx, row.id, row.teamCount);
    await bumpRevision(tx, row.id);
}

export async function setParticipantStatus(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput & {
        registrationIds: readonly string[];
        status: 'selected' | 'standby' | 'excluded';
    },
    access?: ScrimAccessDependencies
): Promise<void> {
    const user = requireUser(actor);
    requireUuid(scrimId, '내전');
    const expectedRevision = requireRevision(input.expectedRevision);
    const next = validateSelection(input.registrationIds, input.status);
    await requireGuildAdmin(user, guildId, { ...access, db });
    await db.transaction(async (tx) => {
        const row = await lockScrim(tx, user, guildId, scrimId, true, expectedRevision);
        requireRecruitment(row.status);
        const active = await registrations(tx, row.id);
        const targets = active.filter((registration) => next.registrationIds.includes(registration.id));
        if (targets.length !== next.registrationIds.length)
            throw new DomainError('CONFLICT', '다른 사람이 먼저 참가 신청을 변경했어요');
        assertCapacity(
            settingsFromRow(row),
            active.map((registration) =>
                next.registrationIds.includes(registration.id)
                    ? { ...registration, status: next.status, availableAt: null }
                    : registration
            )
        );
        await tx
            .update(scrimParticipantRegistrations)
            .set({
                status: next.status,
                availableAt: null,
                ...(next.status === 'excluded'
                    ? {
                          withdrawnAt: new Date(),
                          withdrawnByUserId: user.userId,
                          withdrawalReason: '운영자 제외'
                      }
                    : {})
            })
            .where(inArray(scrimParticipantRegistrations.id, next.registrationIds));
        if (next.status !== 'selected')
            await tx
                .update(scrimParticipants)
                .set({ teamId: null, position: null })
                .where(
                    inArray(
                        scrimParticipants.id,
                        targets.map((target) => target.participantId)
                    )
                );
        if (next.status !== 'selected') await fillStandbyVacancies(tx, row.id, row.teamCount);
        await bumpRevision(tx, row.id);
    });
}

export async function updateScrimSettings(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput & { settings: ScrimSettings<number> },
    access?: ScrimAccessDependencies
): Promise<void> {
    const user = requireUser(actor);
    requireUuid(scrimId, '내전');
    const expectedRevision = requireRevision(input.expectedRevision);
    await requireGuildAdmin(user, guildId, { ...access, db });
    await db.transaction(async (tx) => {
        const row = await lockScrim(tx, user, guildId, scrimId, true, expectedRevision);
        const settings = validateSettings(input.settings);
        const previous = settingsFromRow(row);
        assertEditableSettings(row.status, previous, settings);
        assertCapacity(settings, await registrations(tx, row.id), previous);
        await tx
            .update(scrims)
            .set({
                title: settings.title,
                expectedStartAt: settings.scheduledAt ? new Date(settings.scheduledAt) : null,
                teamCount: settings.teamCount,
                reserveCapacity: settings.reserveCapacity,
                isHardFearless: settings.hardFearless,
                revision: row.revision + 1
            })
            .where(eq(scrims.id, row.id));
        if (row.status === 'recruit' && settings.teamCount > row.teamCount)
            await fillStandbyVacancies(tx, row.id, settings.teamCount);
        await enqueueScrimPublications(tx, row.id);
    });
}

export async function closeRecruitment(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput,
    access?: ScrimAccessDependencies
): Promise<void> {
    const user = requireUser(actor);
    requireUuid(scrimId, '내전');
    const expectedRevision = requireRevision(input.expectedRevision);
    await requireGuildAdmin(user, guildId, { ...access, db });
    await db.transaction(async (tx) => {
        const row = await lockScrim(tx, user, guildId, scrimId, true, expectedRevision);
        requireRecruitment(row.status);
        await fillStandbyVacancies(tx, row.id, row.teamCount);
        const selected = (await registrations(tx, row.id)).filter(
            (registration) => registration.status === 'selected'
        ).length;
        if (selected !== playCapacity(row.teamCount))
            throw new DomainError(
                'CONFLICT',
                `선발 인원이 ${playCapacity(row.teamCount)}명이어야 해요 (현재 ${selected}명)`,
                undefined,
                { reason: 'SELECTED_COUNT_MISMATCH' }
            );
        const teams = await tx
            .select()
            .from(scrimTeams)
            .where(eq(scrimTeams.scrimId, row.id))
            .orderBy(asc(scrimTeams.ordinal));
        await tx.update(scrimTeams).set({ isActive: false }).where(eq(scrimTeams.scrimId, row.id));
        for (let index = 0; index < row.teamCount; index += 1) {
            const existing = teams.find((team) => team.ordinal === index + 1);
            if (existing)
                await tx.update(scrimTeams).set({ isActive: true }).where(eq(scrimTeams.id, existing.id));
            else
                await tx.insert(scrimTeams).values({
                    scrimId: row.id,
                    name: TEAM_NAMES[index]!,
                    ordinal: index + 1,
                    isActive: true
                });
        }
        await clearStandbyTimes(tx, row.id);
        await tx
            .update(scrims)
            .set({ status: 'preparing', revision: row.revision + 1 })
            .where(eq(scrims.id, row.id));
        await enqueueAuctionJobs(tx, row.id);
        await enqueueScrimPublications(tx, row.id);
    });
}

export async function reopenRecruitment(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput,
    access?: ScrimAccessDependencies
): Promise<void> {
    const user = requireUser(actor);
    requireUuid(scrimId, '내전');
    const expectedRevision = requireRevision(input.expectedRevision);
    await requireGuildAdmin(user, guildId, { ...access, db });
    await db.transaction(async (tx) => {
        const row = await lockScrim(tx, user, guildId, scrimId, true, expectedRevision);
        if (row.status !== 'preparing')
            throw new DomainError('CONFLICT', '현재 단계에서는 모집을 다시 열 수 없어요');
        const [auction] = await tx
            .select({ id: auctions.id })
            .from(auctions)
            .where(eq(auctions.scrimId, row.id))
            .limit(1);
        const [game] = await tx
            .select({ id: games.id })
            .from(games)
            .innerJoin(matches, eq(matches.id, games.matchId))
            .where(and(eq(games.scrimId, row.id), isNull(matches.cancellationBatchId)))
            .limit(1);
        if (auction || game)
            throw new DomainError('CONFLICT', '진행 이력이 있어 모집 단계로 되돌릴 수 없어요');
        await tx
            .update(scrimParticipants)
            .set({ teamId: null, position: null })
            .where(eq(scrimParticipants.scrimId, row.id));
        await tx
            .update(scrims)
            .set({ status: 'recruit', revision: row.revision + 1 })
            .where(eq(scrims.id, row.id));
        await enqueueScrimPublications(tx, row.id);
    });
}

export async function cancelScrim(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput,
    access?: ScrimAccessDependencies
): Promise<void> {
    const user = requireUser(actor);
    requireUuid(scrimId, '내전');
    const expectedRevision = requireRevision(input.expectedRevision);
    await requireGuildAdmin(user, guildId, { ...access, db });
    await db.transaction(async (tx) => {
        // 결과 취소와 같은 시즌 → 내전 순서다. 상태 변경 경쟁 뒤에도 시즌을 뒤늦게 잠그지 않는다.
        const [target] = await tx
            .select({ seasonId: scrims.mmrSeasonId })
            .from(scrims)
            .where(and(eq(scrims.id, scrimId), eq(scrims.guildId, guildId)));
        if (target?.seasonId) await lockMmrSeason(tx, guildId, target.seasonId);
        const row = await lockScrim(tx, user, guildId, scrimId, true, expectedRevision);
        if (row.mmrSeasonId !== target?.seasonId)
            throw new DomainError('CONFLICT', '내전의 MMR 시즌이 변경됐어요');
        if (row.status === 'in_progress') {
            await cancelRunningScrimInTransaction(tx, row, user);
            return;
        }
        if (!['recruit', 'preparing', 'ready'].includes(row.status))
            throw new DomainError('CONFLICT', '모집·편성·대진 준비·진행 중인 내전만 취소할 수 있어요');
        const [game] = await tx
            .select({ id: games.id })
            .from(games)
            .innerJoin(matches, eq(matches.id, games.matchId))
            .where(and(eq(games.scrimId, row.id), isNull(matches.cancellationBatchId)))
            .limit(1);
        if (game) throw new DomainError('CONFLICT', '기록된 경기가 있어 취소할 수 없어요');
        const [auction] = await tx
            .select({ status: auctions.status })
            .from(auctions)
            .where(eq(auctions.scrimId, row.id))
            .for('update');
        if (row.status === 'recruit') await clearStandbyTimes(tx, row.id);
        await tx
            .update(scrims)
            .set({
                status: 'cancelled',
                cancelledFromStatus: row.status,
                cancelledAuctionStatus: auction?.status ?? null,
                revision: row.revision + 1
            })
            .where(eq(scrims.id, row.id));
        // 복구할 편성·포인트·이력과 시각은 보존하고 경매의 현재 상태만 함께 잠근다.
        if (auction)
            await tx.update(auctions).set({ status: 'cancelled' }).where(eq(auctions.scrimId, row.id));
        await enqueueScrimPublications(tx, row.id);
    });
}

/** 과거 취소 행의 복귀 단계를 현재 편성 자료에서 추정하지 않는다. */
export async function cancellationRestoreBlock(
    db: Database | Transaction,
    row: ScrimRow
): Promise<string | null> {
    if (row.status !== 'cancelled') return '취소된 내전만 복구할 수 있어요';
    const full = await activeScrimCancellation(db, row.id);
    if (full) return fullCancellationRestoreBlock(db, row, full);
    if (!row.cancelledFromStatus || !['recruit', 'preparing', 'ready'].includes(row.cancelledFromStatus))
        return '취소 전 단계가 남아 있지 않아 복구할 수 없어요';
    const [game] = await db
        .select({ id: games.id })
        .from(games)
        .innerJoin(matches, eq(matches.id, games.matchId))
        .where(and(eq(games.scrimId, row.id), isNull(matches.cancellationBatchId)))
        .limit(1);
    if (game) return '기록된 경기가 있어 내전 취소를 복구할 수 없어요';
    const [auction] = await db
        .select({ status: auctions.status })
        .from(auctions)
        .where(eq(auctions.scrimId, row.id));
    if (
        (row.cancelledAuctionStatus === null && auction) ||
        (row.cancelledAuctionStatus !== null && (!auction || auction.status !== 'cancelled'))
    )
        return '취소 전 경매 상태를 확인할 수 없어 복구할 수 없어요';
    return null;
}

export async function restoreCancelledScrim(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput,
    access?: ScrimAccessDependencies
): Promise<void> {
    const user = requireUser(actor);
    requireUuid(scrimId, '내전');
    const expectedRevision = requireRevision(input.expectedRevision);
    await requireGuildAdmin(user, guildId, { ...access, db });
    await db.transaction(async (tx) => {
        await lockUserLifecycleChanges(tx);
        const row = await lockScrim(tx, user, guildId, scrimId, true, expectedRevision);
        const blocked = await cancellationRestoreBlock(tx, row);
        if (blocked) throw new DomainError('CONFLICT', blocked);
        await assertRecoverableParticipants(tx, row, {
            includeStandby: row.cancelledFromStatus === 'recruit'
        });
        const full = await activeScrimCancellation(tx, row.id);
        if (full) {
            await restoreFullCancellationInTransaction(tx, row, full);
            await enqueueAuctionJobs(tx, row.id);
            return;
        }
        if (row.cancelledAuctionStatus !== null)
            await tx
                .update(auctions)
                .set({ status: row.cancelledAuctionStatus })
                .where(eq(auctions.scrimId, row.id));
        await tx
            .update(scrims)
            .set({
                status: row.cancelledFromStatus!,
                cancelledFromStatus: null,
                cancelledAuctionStatus: null,
                revision: row.revision + 1
            })
            .where(eq(scrims.id, row.id));
        if (row.cancelledFromStatus !== 'recruit') await enqueueAuctionJobs(tx, row.id);
        await enqueueScrimPublications(tx, row.id);
    });
}
