import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { findAuctionMotion, type AuctionMotionId } from '../../features/scrims/auction-motion-catalog.ts';
import { TEAM_SIZE, type AuctionView } from '../../features/scrims/formation.ts';
import { isAllowedTeamCount } from '../../features/scrims/settings.ts';
import type { Actor } from '../auth/types.ts';
import { publicDisplayName, readPublicIdentities } from '../accounts/public-identity.ts';
import type { Database, Transaction } from '../db/types.ts';
import {
    auctionAcquisitions,
    auctionLots,
    auctionQueueEntries,
    auctionTeams,
    auctions,
    guildMembers,
    scrimParticipants,
    scrims,
    scrimTeams,
    users
} from '../db/schema.ts';
import { DomainError } from '../errors.ts';
import { enqueueAuctionJobs } from '../riot/auction-cache.ts';
import { byCandidateName, orderAuctionCandidates } from './auction-order.ts';
import { readCaptainRecords } from '../stats/captain-records.ts';
import { readAuctionPriceHistory } from './auction-prices.ts';
import {
    auctionPlayerLanes,
    auctionTargetProfile,
    type AuctionChampionResolver,
    type AuctionPreferredChampionResolver
} from './auction-profile.ts';
import {
    canRevertAuctionAction,
    invalidateAuctionActions,
    latestAuctionAction,
    recordAuctionAction,
    type AuctionOperationKind
} from './auction-actions.ts';
import { createBracketDraft } from './bracket.ts';
import { formationPlayers, publicFormationPlayers, selectedParticipants } from './manual.ts';
import { mutateScrim, type ScrimRow } from './operation.ts';
import { findScrim, readGuild } from './queries.ts';
import type { RevisionInput, ScrimAccessDependencies } from './service.ts';
import { requireUuid } from './validation.ts';

const DEFAULT_POINTS = 1000;
const MAX_POINTS = 2_147_483_647;
type SetupTeam = { captainId: string | null; startPoints: number };
type LotInput = RevisionInput & { lotId: string };

export function auctionPoints(value: unknown, minimum: number): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum || value > MAX_POINTS) {
        throw new DomainError('INVALID_INPUT', `포인트는 ${minimum} 이상 ${MAX_POINTS} 이하의 정수여야 해요`);
    }
    return value;
}

export function auctionSetup(value: unknown): SetupTeam[] {
    if (!Array.isArray(value) || !isAllowedTeamCount(value.length))
        throw new DomainError('INVALID_INPUT', '경매는 2팀 또는 4팀으로 설정해 주세요');
    const teams = value.map((team: unknown) => {
        if (!team || typeof team !== 'object' || !('captainId' in team) || !('startPoints' in team))
            throw new DomainError('INVALID_INPUT', '팀 설정을 다시 확인해 주세요');
        return {
            captainId: team.captainId === null ? null : requireUuid(team.captainId, '팀장'),
            startPoints: auctionPoints(team.startPoints, 1)
        };
    });
    const captains = teams.flatMap((team) => (team.captainId ? [team.captainId] : []));
    if (new Set(captains).size !== captains.length)
        throw new DomainError('INVALID_INPUT', '같은 참가자를 두 팀의 팀장으로 정할 수 없어요');
    return teams;
}

async function auctionState(tx: Transaction, row: ScrimRow) {
    const [auction] = await tx.select().from(auctions).where(eq(auctions.scrimId, row.id));
    const allTeams = await tx
        .select()
        .from(scrimTeams)
        .where(eq(scrimTeams.scrimId, row.id))
        .orderBy(asc(scrimTeams.ordinal));
    const settings = auction
        ? await tx.select().from(auctionTeams).where(eq(auctionTeams.auctionId, auction.id))
        : [];
    const teams = allTeams
        .filter((team) => team.isActive)
        .map((team) => {
            const setup = settings.find((entry) => entry.teamId === team.id);
            return {
                ...team,
                captainId: setup?.captainParticipantId ?? null,
                startPoints: setup?.initialPoints ?? DEFAULT_POINTS
            };
        });
    const lots = auction
        ? await tx
              .select()
              .from(auctionLots)
              .where(eq(auctionLots.auctionId, auction.id))
              .orderBy(asc(auctionLots.sequenceNumber))
        : [];
    const acquisitions = auction
        ? await tx
              .select()
              .from(auctionAcquisitions)
              .where(eq(auctionAcquisitions.auctionId, auction.id))
              .orderBy(asc(auctionAcquisitions.acquiredAt), asc(auctionAcquisitions.id))
        : [];
    const queue = auction
        ? await tx
              .select()
              .from(auctionQueueEntries)
              .where(eq(auctionQueueEntries.auctionId, auction.id))
              .orderBy(asc(auctionQueueEntries.ordinal))
        : [];
    const selected = await selectedParticipants(tx, row.id);
    const active = acquisitions.filter((entry) => !entry.voidedAt);
    const occupied = new Set([
        ...teams.flatMap((team) => (team.captainId ? [team.captainId] : [])),
        ...active.map((entry) => entry.scrimParticipantId)
    ]);
    const open = lots.find((lot) => lot.status === 'open') ?? null;
    const queued = new Set(queue.map((entry) => entry.scrimParticipantId));
    const lastAttempts = new Map(
        lots.filter((lot) => !lot.voidedAt).map((lot) => [lot.scrimParticipantId, lot])
    );
    const unsold = selected
        .filter(
            ({ participant }) =>
                !occupied.has(participant.id) &&
                !queued.has(participant.id) &&
                open?.scrimParticipantId !== participant.id &&
                lastAttempts.get(participant.id)?.status === 'unsold'
        )
        .map(({ participant }) => participant.id);
    const action = auction ? await latestAuctionAction(tx, auction.id) : null;
    return {
        guildId: row.guildId,
        auction,
        teams,
        allTeams,
        lots,
        acquisitions,
        active,
        queue,
        queued,
        selected,
        occupied,
        open,
        unsold,
        action
    };
}

type State = Awaited<ReturnType<typeof auctionState>>;
type MutableState = State & { auction: NonNullable<State['auction']> };

export async function getAuction(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    access?: ScrimAccessDependencies,
    champion: AuctionChampionResolver = (id) => ({ id, name: id, iconUrl: null }),
    preferredChampion?: AuctionPreferredChampionResolver
): Promise<AuctionView | null> {
    requireUuid(scrimId, '내전');
    return readGuild(
        db,
        actor,
        guildId,
        async (tx, _user, guild) => {
            const row = await findScrim(tx, guildId, scrimId);
            if (!row) throw new DomainError('NOT_FOUND', '내전을 찾을 수 없어요');
            if (row.formationMethod !== 'auction')
                throw new DomainError('CONFLICT', '경매 편성 내전이 아니에요');
            if (row.status === 'recruit') return null;
            const state = await auctionState(tx, row);
            const rawPlayers = await formationPlayers(tx, row, state.selected);
            const participants = await tx
                .select({
                    id: scrimParticipants.id,
                    userId: scrimParticipants.userId,
                    displayName: scrimParticipants.displayName
                })
                .from(scrimParticipants)
                .where(eq(scrimParticipants.scrimId, row.id));
            const identities = await readPublicIdentities(
                tx,
                participants.map((entry) => entry.userId),
                guildId
            );
            const status = state.auction?.status ?? 'setup';
            let captainRecords: AuctionView['captainRecords'];
            if (status === 'setup') {
                const assigned = new Set(state.teams.map((team) => team.captainId));
                const candidates =
                    guild.isAdmin && row.status === 'preparing'
                        ? rawPlayers
                        : rawPlayers.filter((player) => assigned.has(player.participantId));
                const userIds = candidates.flatMap((player) => (player.userId ? [player.userId] : []));
                const records = await readCaptainRecords(tx, guildId, { userIds });
                captainRecords = Object.fromEntries(
                    [...records].map(([id, record]) => [identities.get(id)!.userId, record])
                );
            }
            const openId = state.open?.scrimParticipantId;
            const openParticipant = state.selected.find(
                ({ participant }) => participant.id === openId
            )?.participant;
            const openProfile = openParticipant
                ? await auctionTargetProfile(
                      tx,
                      guildId,
                      row.mmrSeasonId,
                      openParticipant,
                      champion,
                      rawPlayers.find((player) => player.participantId === openId)?.positions[0] ?? null,
                      preferredChampion
                  )
                : null;
            const lanes = await auctionPlayerLanes(
                tx,
                guildId,
                row.mmrSeasonId,
                rawPlayers,
                openParticipant?.id,
                openProfile
            );
            const players = publicFormationPlayers(rawPlayers, identities).map((player) => ({
                ...player,
                ...(lanes.get(player.participantId) ?? { mainLane: null, laneGames: null })
            }));
            const pick = (id: string) => players.find((player) => player.participantId === id);
            const openLot = openParticipant ? (pick(openParticipant.id) ?? null) : null;
            const [price] = openParticipant?.userId
                ? await readAuctionPriceHistory(tx, guildId, [openParticipant.userId], row.id)
                : [];
            return {
                status,
                captainRecords,
                canRevert:
                    row.status === 'preparing' &&
                    state.auction?.status === 'in_progress' &&
                    canRevertAuctionAction(state.action),
                players,
                teams: state.teams.map((team) => ({
                    id: team.id,
                    name: team.name,
                    captainId: team.captainId,
                    startPoints: team.startPoints,
                    remainingPoints: remainingPoints(state, team.id),
                    members: [
                        ...(team.captainId && pick(team.captainId)
                            ? [{ player: pick(team.captainId)!, via: 'captain' as const, price: null }]
                            : []),
                        ...state.active
                            .filter((entry) => entry.teamId === team.id && pick(entry.scrimParticipantId))
                            .map((entry) => ({
                                player: pick(entry.scrimParticipantId)!,
                                via: entry.method,
                                price: entry.price
                            }))
                    ]
                })),
                openLot,
                openLotId: state.open?.id ?? null,
                // 호명 후 비공개로 전환해도 전용 연출로 신원이 드러나지 않게 한다.
                openMotion:
                    openParticipant?.userId && identities.get(openParticipant.userId)?.profileVisible
                        ? (findAuctionMotion(state.open?.motion)?.id ?? null)
                        : null,
                openPriceHistory: price
                    ? { average: price.auctionAveragePrice, count: price.auctionPurchaseCount }
                    : null,
                openProfile,
                queue: players
                    .filter((player) => state.queued.has(player.participantId))
                    .sort(byCandidateName),
                unsold: state.unsold.flatMap((id) => (pick(id) ? [pick(id)!] : [])),
                history: state.lots
                    .filter((lot) => lot.status === 'sold' || lot.status === 'unsold')
                    .map((lot) => {
                        const acquisition = state.acquisitions.find((entry) => entry.lotId === lot.id);
                        const participant = participants.find(
                            (entry) => entry.id === lot.scrimParticipantId
                        )!;
                        const identity = participant.userId ? identities.get(participant.userId) : undefined;
                        return {
                            id: lot.id,
                            order: lot.sequenceNumber,
                            displayName: publicDisplayName(identity, participant.displayName),
                            iconUrl: identity?.avatarUrl ?? null,
                            result:
                                acquisition?.method === 'manual'
                                    ? 'manual'
                                    : lot.status === 'sold'
                                      ? 'sold'
                                      : 'unsold',
                            teamName:
                                state.allTeams.find((team) => team.id === acquisition?.teamId)?.name ?? null,
                            price: acquisition?.price ?? null,
                            voided: Boolean(lot.voidedAt || acquisition?.voidedAt)
                        };
                    })
            };
        },
        access
    );
}

async function mutateAuction<T>(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput,
    status: 'setup' | 'in_progress',
    operation: (tx: Transaction, row: ScrimRow, user: Actor, state: MutableState) => Promise<T>,
    access?: ScrimAccessDependencies
): Promise<T> {
    return mutateScrim(
        db,
        actor,
        guildId,
        scrimId,
        input,
        async (tx, row, user) => {
            if (row.formationMethod !== 'auction' || row.status !== 'preparing')
                throw new DomainError('CONFLICT', '경매 편성 중에만 변경할 수 있어요');
            await tx
                .insert(auctions)
                .values({ scrimId: row.id })
                .onConflictDoNothing({ target: auctions.scrimId });
            const state = await auctionState(tx, row);
            if (!state.auction || state.auction.status !== status)
                throw new DomainError('CONFLICT', '경매 단계가 바뀌었어요. 새로고침해 주세요');
            if (state.teams.length !== row.teamCount || state.selected.length !== row.teamCount * TEAM_SIZE)
                throw new DomainError('CONFLICT', '팀 수와 선발 참가자를 다시 확인해 주세요');
            await tx
                .insert(auctionTeams)
                .values(
                    state.teams.map((team) => ({
                        scrimId: row.id,
                        auctionId: state.auction!.id,
                        teamId: team.id,
                        initialPoints: team.startPoints
                    }))
                )
                .onConflictDoNothing();
            return operation(tx, row, user, { ...state, auction: state.auction });
        },
        access
    );
}

async function replaceQueue(tx: Transaction, state: MutableState, participantIds: string[]) {
    await tx.delete(auctionQueueEntries).where(eq(auctionQueueEntries.auctionId, state.auction.id));
    if (participantIds.length)
        await tx.insert(auctionQueueEntries).values(
            participantIds.map((id, index) => ({
                scrimId: state.auction.scrimId,
                auctionId: state.auction.id,
                scrimParticipantId: id,
                ordinal: index + 1
            }))
        );
}

async function removeQueuedCandidate(tx: Transaction, auctionId: string, participantId: string) {
    await tx
        .delete(auctionQueueEntries)
        .where(
            and(
                eq(auctionQueueEntries.auctionId, auctionId),
                eq(auctionQueueEntries.scrimParticipantId, participantId)
            )
        );
}

async function seedAuctionQueue(tx: Transaction, guildId: string, state: MutableState) {
    const captains = new Set(state.teams.map((team) => team.captainId));
    const candidates = state.selected
        .map(({ participant }) => participant)
        .filter((participant) => !captains.has(participant.id));
    const userIds = candidates.flatMap((p) => (p.userId ? [p.userId] : []));
    const history = await readAuctionPriceHistory(tx, guildId, userIds, state.auction.scrimId);
    const prices = new Map(history.map((row) => [row.userId, row.auctionAveragePrice]));
    const ordered = orderAuctionCandidates(candidates, (p) => prices.get(p.userId) ?? null);
    await replaceQueue(
        tx,
        state,
        ordered.map((p) => p.id)
    );
}

function remainingPoints(state: State, teamId: string): number {
    return (
        state.teams.find((team) => team.id === teamId)!.startPoints -
        state.active
            .filter((entry) => entry.teamId === teamId)
            .reduce((sum, entry) => sum + (entry.price ?? 0), 0)
    );
}

function currentLot(state: MutableState, lotId: string) {
    requireUuid(lotId, '현재 후보');
    if (!state.open || state.open.id !== lotId)
        throw new DomainError(
            'CONFLICT',
            '현재 후보가 바뀌었어요. 새로고침 후 다시 시도해 주세요',
            undefined,
            { reason: 'AUCTION_CANDIDATE_CHANGED' }
        );
    return state.open;
}

async function createLot(
    tx: Transaction,
    state: MutableState,
    participantId: string,
    options: { status?: 'sold'; motion?: AuctionMotionId | null } = {}
) {
    const { status = 'open' } = options;
    const selected = state.selected.find(({ participant }) => participant.id === participantId);
    if (state.occupied.has(participantId) || state.open?.scrimParticipantId === participantId || !selected)
        throw new DomainError('CONFLICT', '진행할 수 없는 후보예요');
    // 새 호명 시에만 설정을 읽는다. 되돌리기는 자동(null)을 포함해 원래 매물의 값을 그대로 쓴다.
    let motion = options.motion;
    const userId = selected.participant.userId;
    if (status === 'open' && motion === undefined && userId) {
        const [member] = await tx
            .select({ motion: guildMembers.auctionMotion })
            .from(guildMembers)
            .innerJoin(users, eq(users.id, guildMembers.userId))
            .where(
                and(
                    eq(guildMembers.guildId, state.guildId),
                    eq(guildMembers.userId, userId),
                    eq(users.publicProfile, true),
                    isNull(users.withdrawnAt)
                )
            );
        motion = member?.motion;
    }
    const [lot] = await tx
        .insert(auctionLots)
        .values({
            scrimId: state.auction.scrimId,
            auctionId: state.auction.id,
            scrimParticipantId: participantId,
            status,
            motion,
            closedAt: status === 'sold' ? sql`now()` : null,
            sequenceNumber: (state.lots.at(-1)?.sequenceNumber ?? 0) + 1
        })
        .returning();
    if (status === 'open') await enqueueAuctionJobs(tx, state.auction.scrimId, participantId);
    return lot!;
}

export async function saveAuctionSetup(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput & { teams: unknown },
    access?: ScrimAccessDependencies
) {
    const teams = auctionSetup(input.teams);
    return mutateAuction(
        db,
        actor,
        guildId,
        scrimId,
        input,
        'setup',
        async (tx, row, _user, state) => {
            if (
                teams.length !== state.teams.length ||
                teams.some(
                    (team) =>
                        team.captainId &&
                        !state.selected.some(({ participant }) => participant.id === team.captainId)
                )
            )
                throw new DomainError('INVALID_INPUT', '팀 수와 선발된 팀장 후보를 다시 확인해 주세요');
            // 팀장 교환 시 고유 제약에 걸리지 않게 모두 해제한 다음 같은 트랜잭션에서 저장한다.
            await tx
                .update(auctionTeams)
                .set({ captainParticipantId: null })
                .where(eq(auctionTeams.auctionId, state.auction.id));
            await tx
                .update(scrimParticipants)
                .set({ teamId: null, position: null })
                .where(eq(scrimParticipants.scrimId, row.id));
            for (const [index, team] of teams.entries()) {
                const teamId = state.teams[index]!.id;
                await tx
                    .update(auctionTeams)
                    .set({ captainParticipantId: team.captainId, initialPoints: team.startPoints })
                    .where(
                        and(eq(auctionTeams.auctionId, state.auction.id), eq(auctionTeams.teamId, teamId))
                    );
                if (team.captainId)
                    await tx
                        .update(scrimParticipants)
                        .set({ teamId })
                        .where(eq(scrimParticipants.id, team.captainId));
            }
        },
        access
    );
}

export async function startAuction(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput,
    access?: ScrimAccessDependencies
) {
    return mutateAuction(
        db,
        actor,
        guildId,
        scrimId,
        input,
        'setup',
        async (tx, _row, _user, state) => {
            if (
                state.teams.some(
                    (team) =>
                        !team.captainId ||
                        !state.selected.some(({ participant }) => participant.id === team.captainId)
                )
            )
                throw new DomainError('CONFLICT', '모든 팀의 팀장을 정해야 해요');
            await invalidateAuctionActions(tx, state.auction.id);
            await seedAuctionQueue(tx, guildId, state);
            await tx
                .update(auctions)
                .set({ status: 'in_progress', startedAt: new Date(), endedAt: null })
                .where(eq(auctions.id, state.auction.id));
        },
        access
    );
}

export async function drawAuctionLot(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput,
    access?: ScrimAccessDependencies
) {
    return mutateAuction(
        db,
        actor,
        guildId,
        scrimId,
        input,
        'in_progress',
        async (tx, _row, user, state) => {
            if (state.open) throw new DomainError('CONFLICT', '진행 중인 후보를 먼저 처리해 주세요');
            const next = state.queue[0];
            if (!next) throw new DomainError('CONFLICT', '대기 중인 후보가 없어요');
            await removeQueuedCandidate(tx, state.auction.id, next.scrimParticipantId);
            const lot = await createLot(tx, state, next.scrimParticipantId);
            await recordAuctionAction(tx, state.auction, user.userId, {
                kind: 'draw',
                participantId: next.scrimParticipantId,
                lotId: lot.id
            });
        },
        access
    );
}

async function acquire(
    tx: Transaction,
    row: ScrimRow,
    user: Actor,
    state: MutableState,
    lot: typeof auctionLots.$inferSelect,
    teamId: string,
    price: number | null,
    kind: Extract<AuctionOperationKind, 'award' | 'assign_current' | 'assign_unsold' | 'assign_queued'>,
    queueOrdinal?: number
) {
    const team = state.teams.find((entry) => entry.id === teamId);
    if (!team) throw new DomainError('NOT_FOUND', '이 내전의 팀을 찾을 수 없어요');
    if (state.occupied.has(lot.scrimParticipantId))
        throw new DomainError('CONFLICT', '이미 팀에 배정된 참가자예요');
    const memberCount =
        (team.captainId ? 1 : 0) + state.active.filter((entry) => entry.teamId === team.id).length;
    if (memberCount >= TEAM_SIZE) throw new DomainError('CONFLICT', '이 팀은 정원이 찼어요');
    if (price !== null && price > remainingPoints(state, team.id))
        throw new DomainError('CONFLICT', '남은 포인트보다 높게 낙찰할 수 없어요', undefined, {
            reason: 'AUCTION_POINTS_EXCEEDED'
        });
    if (!team.captainId) throw new DomainError('CONFLICT', '팀장이 없는 팀에는 배정할 수 없어요');
    const [acquisition] = await tx
        .insert(auctionAcquisitions)
        .values({
            scrimId: row.id,
            auctionId: state.auction.id,
            scrimParticipantId: lot.scrimParticipantId,
            teamId,
            buyerParticipantId: price === null ? null : team.captainId,
            method: price === null ? 'manual' : 'auction',
            price,
            lotId: lot.id,
            recordedByUserId: user.userId
        })
        .returning();
    if (lot.status === 'open')
        await tx
            .update(auctionLots)
            .set({ status: 'sold', closedAt: new Date() })
            .where(eq(auctionLots.id, lot.id));
    // 희망 포지션을 실출전 포지션으로 간주하지 않는다.
    await tx
        .update(scrimParticipants)
        .set({ teamId, position: null })
        .where(eq(scrimParticipants.id, lot.scrimParticipantId));
    await recordAuctionAction(tx, state.auction, user.userId, {
        kind,
        participantId: lot.scrimParticipantId,
        lotId: lot.id,
        queueOrdinal,
        acquisitionId: acquisition!.id
    });
    state.active.push(acquisition!);
    if (auctionRosterFull(state)) await finishAuction(tx, row, state.auction.id);
}

function auctionRosterFull(state: MutableState): boolean {
    return state.teams.every(
        (team) =>
            team.captainId !== null &&
            1 + state.active.filter((entry) => entry.teamId === team.id).length === TEAM_SIZE
    );
}

async function finishAuction(tx: Transaction, row: ScrimRow, auctionId: string) {
    await tx
        .update(auctions)
        .set({ status: 'completed', endedAt: new Date() })
        .where(eq(auctions.id, auctionId));
    await createBracketDraft(tx, row);
    await tx.update(scrims).set({ status: 'ready' }).where(eq(scrims.id, row.id));
}

export async function confirmAuctionFormation(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput,
    access?: ScrimAccessDependencies
) {
    return mutateAuction(
        db,
        actor,
        guildId,
        scrimId,
        input,
        'in_progress',
        async (tx, row, _user, state) => {
            const assigned = new Map(state.active.map((entry) => [entry.scrimParticipantId, entry.teamId]));
            for (const team of state.teams) if (team.captainId) assigned.set(team.captainId, team.id);
            if (
                state.open ||
                !auctionRosterFull(state) ||
                state.selected.some(({ participant }) => assigned.get(participant.id) !== participant.teamId)
            )
                throw new DomainError('CONFLICT', '모든 팀의 배정을 마친 뒤 확정해 주세요');
            await finishAuction(tx, row, state.auction.id);
        },
        access
    );
}

export async function awardAuctionLot(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: LotInput & { teamId: string; price: number },
    access?: ScrimAccessDependencies
) {
    requireUuid(input.teamId, '팀');
    const price = auctionPoints(input.price, 0);
    return mutateAuction(
        db,
        actor,
        guildId,
        scrimId,
        input,
        'in_progress',
        (tx, row, user, state) =>
            acquire(tx, row, user, state, currentLot(state, input.lotId), input.teamId, price, 'award'),
        access
    );
}

export async function passAuctionLot(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: LotInput,
    access?: ScrimAccessDependencies
) {
    return mutateAuction(
        db,
        actor,
        guildId,
        scrimId,
        input,
        'in_progress',
        async (tx, _row, user, state) => {
            const lot = currentLot(state, input.lotId);
            await tx
                .update(auctionLots)
                .set({ status: 'unsold', closedAt: new Date() })
                .where(eq(auctionLots.id, lot.id));
            await recordAuctionAction(tx, state.auction, user.userId, {
                kind: 'pass',
                participantId: lot.scrimParticipantId,
                lotId: lot.id
            });
        },
        access
    );
}

export async function assignAuctionCurrent(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: LotInput & { teamId: string },
    access?: ScrimAccessDependencies
) {
    requireUuid(input.teamId, '팀');
    return mutateAuction(
        db,
        actor,
        guildId,
        scrimId,
        input,
        'in_progress',
        (tx, row, user, state) =>
            acquire(
                tx,
                row,
                user,
                state,
                currentLot(state, input.lotId),
                input.teamId,
                null,
                'assign_current'
            ),
        access
    );
}

function requireUnsold(state: MutableState, participantId: string) {
    if (state.open) throw new DomainError('CONFLICT', '진행 중인 후보를 먼저 처리해 주세요');
    if (!state.unsold.includes(participantId))
        throw new DomainError('CONFLICT', '유찰 후보가 바뀌었어요. 새로고침해 주세요');
}

export async function assignAuctionCandidate(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput & { participantId: string; teamId: string },
    access?: ScrimAccessDependencies
) {
    requireUuid(input.participantId, '참가자');
    requireUuid(input.teamId, '팀');
    return mutateAuction(
        db,
        actor,
        guildId,
        scrimId,
        input,
        'in_progress',
        async (tx, row, user, state) => {
            const queued = state.queue.find((entry) => entry.scrimParticipantId === input.participantId);
            if (queued) await removeQueuedCandidate(tx, state.auction.id, input.participantId);
            else requireUnsold(state, input.participantId);
            await acquire(
                tx,
                row,
                user,
                state,
                await createLot(tx, state, input.participantId, { status: 'sold' }),
                input.teamId,
                null,
                queued ? 'assign_queued' : 'assign_unsold',
                queued?.ordinal
            );
        },
        access
    );
}

export async function restoreAuctionUnsold(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput & { participantId: string },
    access?: ScrimAccessDependencies
) {
    requireUuid(input.participantId, '참가자');
    return mutateAuction(
        db,
        actor,
        guildId,
        scrimId,
        input,
        'in_progress',
        async (tx, _row, user, state) => {
            requireUnsold(state, input.participantId);
            const lot = await createLot(tx, state, input.participantId);
            await recordAuctionAction(tx, state.auction, user.userId, {
                kind: 'restore',
                participantId: input.participantId,
                lotId: lot.id
            });
        },
        access
    );
}

export async function revertAuctionLot(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput,
    access?: ScrimAccessDependencies
) {
    return mutateAuction(
        db,
        actor,
        guildId,
        scrimId,
        input,
        'in_progress',
        async (tx, _row, user, state) => {
            const action = state.action;
            if (!action || !canRevertAuctionAction(action))
                throw new DomainError('CONFLICT', '되돌릴 작업이 없어요');
            const lot = state.lots.find((entry) => entry.id === action.lotId && !entry.voidedAt);
            if (!lot || lot.scrimParticipantId !== action.scrimParticipantId)
                throw new DomainError('CONFLICT', '후보 상태가 바뀌었어요. 새로고침해 주세요');
            const opening = action.kind === 'draw' || action.kind === 'restore';
            const acquisition = state.active.find((entry) => entry.id === action.acquisitionId);
            if (opening) {
                if (state.open?.id !== lot.id || state.occupied.has(lot.scrimParticipantId))
                    throw new DomainError('CONFLICT', '현재 후보가 바뀌었어요. 새로고침해 주세요');
            } else if (
                (state.open &&
                    (action.kind !== 'assign_queued' ||
                        state.open.scrimParticipantId === lot.scrimParticipantId)) ||
                (action.kind === 'pass'
                    ? lot.status !== 'unsold' || !state.unsold.includes(lot.scrimParticipantId)
                    : lot.status !== 'sold' ||
                      !acquisition ||
                      acquisition.scrimParticipantId !== lot.scrimParticipantId ||
                      acquisition.lotId !== lot.id ||
                      acquisition.method !== (action.kind === 'award' ? 'auction' : 'manual'))
            ) {
                throw new DomainError('CONFLICT', '마지막 작업 상태가 바뀌었어요. 새로고침해 주세요');
            }
            if (
                action.kind === 'assign_queued' &&
                (action.queueOrdinal === null ||
                    state.queued.has(lot.scrimParticipantId) ||
                    state.queue.some((entry) => entry.ordinal === action.queueOrdinal))
            )
                throw new DomainError('CONFLICT', '복원할 대기 순서를 확인할 수 없어요');
            if (
                (action.kind === 'restore' || action.kind === 'assign_unsold') &&
                !state.lots.some(
                    (entry) =>
                        entry.scrimParticipantId === lot.scrimParticipantId &&
                        entry.id !== lot.id &&
                        !entry.voidedAt &&
                        entry.status === 'unsold'
                )
            )
                throw new DomainError('CONFLICT', '복원할 유찰 기록을 확인할 수 없어요');
            const now = new Date();
            const voided = { voidedAt: now, voidedByUserId: user.userId, voidReason: '마지막 작업 되돌리기' };
            await tx
                .update(auctionLots)
                .set({
                    ...voided,
                    ...(opening ? { status: 'cancelled' as const, closedAt: now } : {})
                })
                .where(eq(auctionLots.id, lot.id));
            if (acquisition) {
                await tx
                    .update(auctionAcquisitions)
                    .set(voided)
                    .where(eq(auctionAcquisitions.id, acquisition.id));
                await tx
                    .update(scrimParticipants)
                    .set({ teamId: null, position: null })
                    .where(eq(scrimParticipants.id, lot.scrimParticipantId));
            }
            if (action.kind === 'draw') {
                await replaceQueue(tx, state, [
                    lot.scrimParticipantId,
                    ...state.queue.map((entry) => entry.scrimParticipantId)
                ]);
            } else if (action.kind === 'assign_queued') {
                await tx.insert(auctionQueueEntries).values({
                    scrimId: state.auction.scrimId,
                    auctionId: state.auction.id,
                    scrimParticipantId: lot.scrimParticipantId,
                    ordinal: action.queueOrdinal!
                });
            } else if (!opening && action.kind !== 'assign_unsold') {
                state.occupied.delete(lot.scrimParticipantId);
                await createLot(tx, state, lot.scrimParticipantId, { motion: lot.motion });
            }
            // 역기록도 최신 행위다. 새 행위 전의 연속 스택 되감기는 제공하지 않는다.
            await recordAuctionAction(tx, state.auction, user.userId, {
                kind: 'revert',
                participantId: lot.scrimParticipantId,
                lotId: lot.id,
                reversesId: action.id
            });
        },
        access
    );
}

async function clearAuction(
    tx: Transaction,
    row: ScrimRow,
    user: Actor,
    state: MutableState,
    setup: boolean
) {
    await invalidateAuctionActions(tx, state.auction.id);
    const now = new Date();
    const voided = {
        voidedAt: now,
        voidedByUserId: user.userId,
        voidReason: setup ? '경매 설정 다시 열기' : '경매 초기화'
    };
    if (state.open)
        await tx
            .update(auctionLots)
            .set({ status: 'cancelled', closedAt: now })
            .where(eq(auctionLots.id, state.open.id));
    await tx
        .update(auctionLots)
        .set(voided)
        .where(and(eq(auctionLots.auctionId, state.auction.id), isNull(auctionLots.voidedAt)));
    await tx
        .update(auctionAcquisitions)
        .set(voided)
        .where(
            and(eq(auctionAcquisitions.auctionId, state.auction.id), isNull(auctionAcquisitions.voidedAt))
        );
    await tx
        .update(scrimParticipants)
        .set({ teamId: null, position: null })
        .where(eq(scrimParticipants.scrimId, row.id));
    for (const team of state.teams)
        if (team.captainId)
            await tx
                .update(scrimParticipants)
                .set({ teamId: team.id })
                .where(eq(scrimParticipants.id, team.captainId));
    if (setup) await replaceQueue(tx, state, []);
    else await seedAuctionQueue(tx, row.guildId, state);
    await tx
        .update(auctions)
        .set({
            status: setup ? 'setup' : 'in_progress',
            startedAt: setup ? null : state.auction.startedAt,
            endedAt: null
        })
        .where(eq(auctions.id, state.auction.id));
}

export async function resetAuction(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput,
    access?: ScrimAccessDependencies
) {
    return mutateAuction(
        db,
        actor,
        guildId,
        scrimId,
        input,
        'in_progress',
        (tx, row, user, state) => clearAuction(tx, row, user, state, false),
        access
    );
}

export async function reopenAuctionSetup(
    db: Database,
    actor: Actor | null,
    guildId: string,
    scrimId: string,
    input: RevisionInput,
    access?: ScrimAccessDependencies
) {
    return mutateAuction(
        db,
        actor,
        guildId,
        scrimId,
        input,
        'in_progress',
        (tx, row, user, state) => clearAuction(tx, row, user, state, true),
        access
    );
}
