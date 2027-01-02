/** 웹 내부 API와 봇이 공유하는 JSON 계약이다. 런타임 업무 코드는 웹 서버에 둔다. */
export interface BotInitializationResult {
    guildId: string;
    seasonId: string;
    membersSynced: number;
    recruitmentChannelId?: string | null;
}

export interface BotSeason {
    id: string;
    name: string;
    startedAt: string;
    endedAt: string | null;
}

export interface BotSeasonSnapshot {
    current: BotSeason | null;
    completed: BotSeason[];
}

export interface BotRotateSeasonInput {
    actorId: string;
    interactionId: string;
    expectedCurrentSeasonId: string;
    name: string;
    confirm: boolean;
}

export type BotPosition = 'top' | 'jungle' | 'mid' | 'bot' | 'support';
export type BotScrimStatus =
    | 'recruit'
    | 'preparing'
    | 'ready'
    | 'in_progress'
    | 'completed'
    | 'ended_early'
    | 'cancelled';

export interface BotRegistrationContext {
    guildId: string;
    scrimId: string;
    title: string;
    scheduledAt: string | null;
    status: BotScrimStatus;
    canEdit: boolean;
    reason: string | null;
    accounts: { id: string; label: string; isPrimary: boolean }[];
    registration: {
        id: string;
        status: 'selected' | 'standby' | 'withdrawn' | 'excluded';
        riotAccountId: string | null;
        availableAt: string | null;
        positions: BotPosition[];
    } | null;
}

export interface BotRegistrationInput {
    actorId: string;
    interactionId: string;
    action: 'create' | 'update' | 'withdraw' | 'standby';
    registrationId?: string;
    expectedRegistration?: NonNullable<BotRegistrationContext['registration']>;
    riotAccountId?: string | null;
    positions?: BotPosition[];
    availableAt?: string;
    expectedScheduledAt?: string;
}

export interface BotManualRegistrationContext {
    guildId: string;
    scrimId: string;
    title: string;
    canAdd: boolean;
    reason: string | null;
}

export interface BotManualRegistrationInput {
    actorId: string;
    interactionId: string;
    userId: string;
}

export interface BotManualRegistrationResult {
    context: BotManualRegistrationContext;
    participant: { name: string; status: 'selected' | 'standby' };
}

export interface BotPublicationData {
    guildName?: string;
    title: string;
    status: BotScrimStatus;
    scheduledAt: string | null;
    teamCount: 2 | 4;
    formationMethod: 'manual' | 'auction' | null;
    hardFearless: boolean;
    selected: number;
    standby: number;
    capacity: number;
    participants: { name: string; status: 'selected' | 'standby'; positions: BotPosition[] }[];
    teams: { name: string; players: { name: string; position: BotPosition | null }[] }[];
    match?: {
        id: string;
        label: string;
        gameNumber: number | null;
        bestOf: number;
        teamAName: string;
        teamBName: string;
        blueTeamName: string | null;
        redTeamName: string | null;
        scoreA: number;
        scoreB: number;
        winnerSide: 'blue' | 'red' | null;
        seriesWinnerName: string | null;
        players: {
            name: string;
            position: BotPosition | null;
            side: 'blue' | 'red' | null;
            teamSlot: 'a' | 'b';
            champion: string | null;
            kills: number | null;
            deaths: number | null;
            assists: number | null;
        }[];
    };
}

export type BotPublicationKind = 'recruitment' | 'entry' | 'lineup' | 'result' | 'confirmation_dm';

export interface BotPublication {
    id: string;
    guildId: string;
    scrimId: string;
    kind: BotPublicationKind;
    subjectId: string;
    revision: number;
    leaseToken: string;
    operation: 'upsert' | 'delete';
    channelId: string | null;
    recipientId: string | null;
    messageId: string | null;
    nonce: string;
    data: BotPublicationData;
}

export interface BotPublicationResult {
    leaseToken: string;
    revision: number;
    outcome: 'sent' | 'retry' | 'blocked' | 'uncertain';
    messageId?: string;
    channelId?: string;
    errorCode?: string;
    retryAfterSeconds?: number;
}

export interface BotCreateScrimResult {
    scrimId: string;
    isAdmin: boolean;
    publication:
        | { state: 'unconfigured' | 'inactive' }
        | { state: 'queued' | 'blocked' | 'uncertain'; channelId: string }
        | { state: 'sent'; channelId: string; messageId: string };
}

export interface BotCreateScrimInput {
    actorId: string;
    interactionId: string;
    title: string;
    scheduledAt: string | null;
    teamCount: 2 | 4;
    reserveCapacity: number;
    hardFearless: boolean;
}

export interface BotGuildSyncInput {
    state: 'available' | 'removed' | 'unavailable';
    memberId?: string;
    memberRemoved?: boolean;
}

export interface BotApiErrorBody {
    error: { code: string; message: string };
}

export interface BotFailedPublication {
    id: string;
    scrimId: string;
    title: string;
    targetLabel: string | null;
    kind: BotPublicationKind;
    state: 'blocked' | 'uncertain';
    channelId: string | null;
    messageId: string | null;
    errorCode: string | null;
}

export interface BotPublicationRetryInput {
    actorId: string;
    interactionId: string;
    messageId?: string;
    confirmAbsent?: boolean;
}
