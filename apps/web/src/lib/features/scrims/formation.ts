import type { AuctionRank, auctionStatus } from '#lib/server/db/schema.ts';
import type { CaptainRecord } from '../stats/captain-records.ts';
import type { LolPosition } from '#lib/features/guild/types.ts';
import { POSITIONS } from '#lib/features/labels.ts';
import type { FormationMethod, ScrimRevertAction } from './types.ts';

export const TEAM_SIZE = 5;
export const LANES: LolPosition[] = POSITIONS.map((position) => position.key);

export function formationReturnAction(method: FormationMethod): ScrimRevertAction {
    const auction = method === 'auction';
    return {
        label: auction ? '경매 다시 열기' : '수동 편성 다시 열기',
        message:
            (auction
                ? '팀장, 낙찰·수동 배치 기록과 남은 포인트는 유지돼요.'
                : '참가자의 팀과 포지션 배정은 유지돼요.') +
            ' 대진 배치와 확정은 해제되고 경기 방식은 초기화돼요.',
        blockedReason: null
    };
}

// 팀 편성·경매 화면의 선발 참가자다. mmr은 현재 시즌의 포지션별 값이다.
export type FormationPlayer = {
    participantId: string;
    userId: string | null;
    displayName: string;
    iconUrl: string | null;
    positions: LolPosition[];
    mmr: Record<LolPosition, number | null>;
};

export type FormationTeam = { id: string; name: string };

// 팀·포지션 한 자리. 예: team1:mid
export type SlotKey = `${string}:${LolPosition}`;

// 참가 기록 ID → 배정된 자리. 배정되지 않은 사람은 키가 없다.
export type Assignments = Record<string, SlotKey>;

export function slotKey(teamId: string, lane: LolPosition): SlotKey {
    return `${teamId}:${lane}`;
}

export function parseSlot(slot: SlotKey): { teamId: string; lane: LolPosition } {
    const index = slot.lastIndexOf(':');
    return { teamId: slot.slice(0, index), lane: slot.slice(index + 1) as LolPosition };
}

export function occupantOf(assignments: Assignments, slot: SlotKey): string | null {
    return Object.keys(assignments).find((id) => assignments[id] === slot) ?? null;
}

/**
 * 한 사람을 자리로 옮기거나(slot) 미배정으로 돌린다(null).
 * 자리에 이미 다른 사람이 있으면 그 사람은 옮기는 사람의 원래 자리로 가고, 원래 자리가 없으면 미배정이 된다.
 */
export function moveAssignment(
    assignments: Assignments,
    participantId: string,
    slot: SlotKey | null
): Assignments {
    const next = { ...assignments };
    if (!slot) {
        delete next[participantId];
        return next;
    }
    const current = occupantOf(next, slot);
    const previous = next[participantId];
    if (current && current !== participantId) {
        if (previous) next[current] = previous;
        else delete next[current];
    }
    next[participantId] = slot;
    return next;
}

// 배정된 자리의 포지션 MMR 평균이다. 아무도 없으면 null이다.
export function teamAverage(
    teamId: string,
    players: FormationPlayer[],
    assignments: Assignments
): number | null {
    const values = LANES.flatMap((lane) => {
        const id = occupantOf(assignments, slotKey(teamId, lane));
        const player = id ? players.find((item) => item.participantId === id) : undefined;
        const value = player?.mmr[lane];
        return typeof value === 'number' ? [value] : [];
    });
    return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
}

// 희망 포지션 중 가장 높은 MMR. 후보 목록에서 대략의 실력을 보여 줄 때 쓴다.
export function bestMmr(player: FormationPlayer): number | null {
    const lanes = player.positions.length ? player.positions : LANES;
    const values = lanes.map((lane) => player.mmr[lane]).filter((value): value is number => value !== null);
    return values.length ? Math.max(...values) : null;
}

export function formatMmr(value: number | null) {
    return value === null ? '-' : Math.round(value).toLocaleString('ko-KR');
}

export type AuctionStatus = (typeof auctionStatus.enumValues)[number];

export type AuctionLanes = {
    mainLane: LolPosition | null;
    // 시즌·사용자를 확인할 수 없을 때만 null이다. 기록이 없는 참가자는 각 포지션이 0이다.
    laneGames: Record<LolPosition, number> | null;
};

export type AuctionPlayer = FormationPlayer & AuctionLanes;

// 주력 위치와 MMR을 한 쌍으로 고른다. 전 포지션 선택은 첫 희망이 없는 신청이다.
export function auctionPosition(player: AuctionPlayer) {
    const { mainLane, positions } = player;
    const anyLane = positions.length === LANES.length;
    const lane = mainLane ?? (player.laneGames && !anyLane ? positions[0] : null);
    if (!lane) {
        return {
            lane: null,
            label: player.laneGames && anyLane ? '포지션 무관' : '포지션 미확인',
            mmr: null
        };
    }
    const name = POSITIONS.find((position) => position.key === lane)!.text;
    return { lane, label: `${mainLane ? '주력' : '희망'} ${name}`, mmr: player.mmr[lane] };
}

// 팀원이 들어온 경로다. 0점 낙찰(auction, price 0)과 가격 없는 수동 배치(manual)를 구분한다.
export type AcquisitionVia = 'captain' | 'auction' | 'manual';

export type AuctionTeamView = {
    id: string;
    name: string;
    captainId: string | null;
    startPoints: number;
    remainingPoints: number;
    members: { player: AuctionPlayer; via: AcquisitionVia; price: number | null }[];
};

// 경매 기록 한 줄. 되돌린 기록은 지우지 않고 voided로 남긴다.
export type AuctionHistoryEntry = {
    id: string;
    order: number;
    displayName: string;
    iconUrl: string | null;
    result: 'sold' | 'unsold' | 'manual';
    teamName: string | null;
    price: number | null;
    voided: boolean;
};

export type AuctionView = {
    status: AuctionStatus;
    // 실제 행위 원장이 있는 경우에만 서버가 직전 작업의 되돌리기 가능 여부를 제공한다.
    canRevert?: boolean;
    captainRecords?: Record<string, CaptainRecord>;
    teams: AuctionTeamView[];
    // 준비 단계에서 팀장 후보로 고를 선발 참가자 전체다.
    players: AuctionPlayer[];
    openLot: AuctionPlayer | null;
    openLotId?: string | null;
    openPriceHistory: { average: number; count: number } | null;
    // 열람용 이름순 명단이다. 실제 호명 순서는 서버에만 보관한다.
    queue: AuctionPlayer[];
    unsold: AuctionPlayer[];
    history: AuctionHistoryEntry[];
    // 현재 후보의 상세 보기다. 후보가 없으면 null이다.
    openProfile: TargetProfile | null;
};

// ─── 상세 보기용 전적 ──────────────────────────────────────────

// 같은 팀에서 붙어 다니는 포지션 쌍이다. 상세 보기에서 팀별 시너지로 보여 준다.
export const SYNERGY_PAIRS: [LolPosition, LolPosition][] = [
    ['top', 'jungle'],
    ['jungle', 'mid'],
    ['bot', 'support']
];

// 두 사람의 지난 내전 전적. together는 같은 팀, against는 서로 다른 팀이었을 때다.
// against.firstWins는 pairKey의 앞사람 기준 승수다.
export type PairRecord = {
    together: { plays: number; wins: number };
    against: { plays: number; firstWins: number };
    // 실제 실출전 포지션별 맞대결이다. 기존 목 자료에만 이 값이 없을 수 있다.
    againstByLane?: Partial<Record<LolPosition, { plays: number; firstWins: number }>>;
};

export function pairKey(a: string, b: string) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
}

// a 기준 상대 전적(승·패)으로 바꾼다.
export function headToHead(pairs: Record<string, PairRecord>, a: string, b: string, lane?: LolPosition) {
    const pair = pairs[pairKey(a, b)];
    const record = lane && pair?.againstByLane ? pair.againstByLane[lane] : pair?.against;
    if (!record || record.plays === 0) return null;
    const firstWins = record.firstWins;
    const wins = a < b ? firstWins : record.plays - firstWins;
    return { wins, losses: record.plays - wins };
}

export type ChampionRef = { id: string; name: string; iconUrl: string | null };

export type AuctionRiotProfile = {
    pending: boolean;
    rank: { current: AuctionRank | null; peak: AuctionRank | null; fetchedAt: string; stale: boolean } | null;
    recent: {
        games: number;
        champions: { champion: ChampionRef; count: number }[];
        fetchedAt: string;
        stale: boolean;
    } | null;
};

const RANK_TIERS: Record<string, string> = {
    IRON: '아이언',
    BRONZE: '브론즈',
    SILVER: '실버',
    GOLD: '골드',
    PLATINUM: '플래티넘',
    EMERALD: '에메랄드',
    DIAMOND: '다이아몬드',
    MASTER: '마스터',
    GRANDMASTER: '그랜드마스터',
    CHALLENGER: '챌린저'
};

export function formatSoloRank({ tier, rank, leaguePoints }: AuctionRank) {
    const division = ['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(tier) ? '' : ` ${rank}`;
    return `${RANK_TIERS[tier] ?? tier}${division} · ${leaguePoints} LP`;
}

// 경매 현재 후보의 상세 보기다.
export type TargetProfile = AuctionLanes & {
    summary: { games: number; wins: number; losses: number } | null;
    championRecords: { champion: ChampionRef; games: number; wins: number }[];
    preferredChampions: ChampionRef[];
    preferredChampionPosition?: LolPosition | null;
    recentGames: {
        id: string;
        champion: ChampionRef;
        lane: LolPosition | null;
        win: boolean;
        playedAt: string | null;
    }[];
    // 실제 시각이 없는 결과가 섞이면 최근 순서를 추정하지 않는다. 기존 목 자료는 생략할 수 있다.
    recentChronologyKnown?: boolean;
    riot: AuctionRiotProfile | null;
};

export function winRate(games: number, wins: number) {
    return games ? `${Math.round((wins / games) * 100)}%` : '-';
}
