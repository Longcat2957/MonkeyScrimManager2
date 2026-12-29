import { and, asc, eq, inArray } from 'drizzle-orm';
import type { MatchOperationContext } from '../../features/matches/types.ts';
import type { Actor } from '../auth/types.ts';
import { publicDisplayName, readPublicIdentities } from '../accounts/public-identity.ts';
import type { Database, Transaction } from '../db/types.ts';
import { games, matchSetSides, riotAccounts, scrimParticipantPreferences, scrimTeams } from '../db/schema.ts';
import type { GuildContext } from '../../features/guild/types.ts';
import { readGuild } from '../scrims/queries.ts';
import { completedGames, findMatch, readLineup, readRoster } from './state.ts';
import { resultReversalBlock } from './reversal.ts';

export async function getMatchOperationContext(
    db: Database,
    actor: Actor | null,
    guildId: string,
    matchId: string
): Promise<MatchOperationContext> {
    return readGuild(db, actor, guildId, async (tx, user, guild) =>
        readMatchOperationContext(tx, user, guild, await findMatch(tx, guildId, matchId))
    );
}

export async function readMatchOperationContext(
    tx: Transaction,
    actor: Actor | null,
    guild: GuildContext,
    { match, scrim }: Awaited<ReturnType<typeof findMatch>>
): Promise<MatchOperationContext> {
    const guildId = guild.id;
    const matchId = match.id;
    const completed = await completedGames(tx, matchId);
    const nextGameNumber = completed.length + 1;
    const lineup = await readLineup(tx, matchId);
    const roster = await readRoster(tx, match);
    const identities = await readPublicIdentities(
        tx,
        roster.map(({ participant }) => participant.userId),
        guildId
    );
    const teams = await tx
        .select()
        .from(scrimTeams)
        .where(inArray(scrimTeams.id, [match.teamAId, match.teamBId]))
        .orderBy(asc(scrimTeams.ordinal));
    const accountIds = roster.flatMap(({ participant }) =>
        participant.riotAccountId ? [participant.riotAccountId] : []
    );
    const accounts = accountIds.length
        ? await tx.select().from(riotAccounts).where(inArray(riotAccounts.id, accountIds))
        : [];
    const operating =
        scrim.status === 'in_progress' && match.status === 'in_progress' && nextGameNumber <= match.bestOf;
    const [side] = operating
        ? await tx
              .select({ blueTeamSlot: matchSetSides.blueTeamSlot })
              .from(matchSetSides)
              .where(and(eq(matchSetSides.matchId, matchId), eq(matchSetSides.gameNumber, nextGameNumber)))
        : [];
    const [artifact] = await tx
        .select({ id: games.id })
        .from(games)
        .where(eq(games.matchId, matchId))
        .limit(1);
    const editLineup = operating && guild.isAdmin && !artifact && !lineup?.confirmedAt;
    const preferences = editLineup
        ? await tx
              .select()
              .from(scrimParticipantPreferences)
              .where(
                  inArray(
                      scrimParticipantPreferences.scrimParticipantId,
                      roster.map(({ participant }) => participant.id)
                  )
              )
              .orderBy(asc(scrimParticipantPreferences.priority))
        : [];
    const participant = Boolean(
        actor &&
        lineup?.players.some(
            (player) =>
                roster.find((row) => row.participant.id === player.participantId)?.participant.userId ===
                actor.userId
        )
    );
    const latest = completed.at(-1);
    const blockedReason =
        guild.isAdmin && latest ? await resultReversalBlock(tx, scrim, match, latest) : null;
    return {
        revision: match.revision,
        nextGameNumber,
        plannedBlueTeamSlot: side?.blueTeamSlot ?? null,
        lineup: lineup
            ? {
                  id: lineup.id,
                  status: lineup.confirmedAt ? 'confirmed' : 'draft',
                  players: lineup.players.map((player) => ({
                      participantId: player.participantId,
                      position: player.position
                  }))
              }
            : null,
        teams: [match.teamAId, match.teamBId].map((teamId, index) => ({
            id: teamId,
            slot: index === 0 ? ('a' as const) : ('b' as const),
            name: teams.find((team) => team.id === teamId)?.name ?? '팀',
            players: roster
                .filter(({ participant }) => participant.teamId === teamId)
                .map(({ participant }) => {
                    const account = accounts.find((row) => row.id === participant.riotAccountId);
                    const identity = participant.userId ? identities.get(participant.userId) : undefined;
                    return {
                        participantId: participant.id,
                        userId: identity?.userId ?? null,
                        displayName: publicDisplayName(identity, participant.displayName),
                        iconUrl: identity?.avatarUrl ?? null,
                        riotId:
                            identity?.showRiotIds && account?.gameName && account.tagLine
                                ? `${account.gameName}#${account.tagLine}`
                                : null,
                        position: participant.position,
                        preferredPositions: preferences
                            .filter((preference) => preference.scrimParticipantId === participant.id)
                            .map((preference) => preference.position)
                    };
                })
        })),
        can: {
            setSide: operating && guild.isAdmin,
            editLineup,
            confirmLineup: editLineup,
            releaseLineup: operating && guild.isAdmin && !artifact && Boolean(lineup?.confirmedAt),
            upload: operating && Boolean(lineup?.confirmedAt) && (guild.isAdmin || participant),
            revertResult: guild.isAdmin && Boolean(latest) && !blockedReason
        },
        latestGameId: latest?.id ?? null,
        ...(blockedReason ? { blockedReason } : {})
    };
}
