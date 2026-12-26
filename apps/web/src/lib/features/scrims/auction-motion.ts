import type { AuctionView } from './formation.ts';

// 상황판 위 선수 말의 자리. 대기·유찰은 같은 후보 풀이지만 도착 표시 색이 다르다.
export type AuctionPlace = 'lot' | 'queue' | 'unsold' | `team:${string}`;
export type AuctionTone = 'nexus' | 'success' | 'info' | 'warning';

export type AuctionScene = {
    participantId: string;
    displayName: string;
    from: AuctionPlace;
    to: AuctionPlace;
    tone: AuctionTone;
    // 팀으로 간 경우의 획득 경로와 가격이다.
    via: 'auction' | 'manual' | null;
    price: number | null;
    teamName: string | null;
    // 직전 작업을 되돌린 이동인지. 유찰 취소와 재경매처럼 같은 경로를 구분한다.
    revert: boolean;
};

export const teamPlace = (teamId: string): AuctionPlace => `team:${teamId}`;
export const isPool = (place: AuctionPlace) => place === 'queue' || place === 'unsold';

// 호명 시점의 역대 유상 낙찰 평균을 표시용 반올림 전에 비교한다.
const common = { id: 'common', minimum: 0, reveal: 130, duration: 1000 } as const;
const auctionTiers = [
    { id: 'ultra', minimum: 400, reveal: 2500, duration: 4400 },
    { id: 'legendary', minimum: 300, reveal: 1600, duration: 3200 },
    { id: 'epic', minimum: 225, reveal: 520, duration: 1800 },
    { id: 'rare', minimum: 150, reveal: 400, duration: 1550 },
    { id: 'uncommon', minimum: 75, reveal: 260, duration: 1250 },
    common
] as const;

export type AuctionTier = (typeof auctionTiers)[number];
const roleMotions = {
    'monkey-king': { source: 'role', id: 'monkey-king' },
    'diamond-king': { source: 'role', id: 'diamond-king' },
    's-class': { source: 'role', id: 's-class' },
    capybara: { source: 'role', id: 'capybara' }
} as const;
export type AuctionCardMotion = AuctionTier | (typeof roleMotions)['s-class'];

export function auctionTier(history: AuctionView['openPriceHistory']): AuctionTier {
    const average = history?.average ?? 0;
    return auctionTiers.find((tier) => average >= tier.minimum) ?? common;
}

// 역할 전용 연출이 있으면 가격 등급의 시간과 효과를 섞지 않고 그 연출만 선택한다.
export function resolveAuctionMotion(
    history: AuctionView['openPriceHistory'],
    roleMotion: AuctionView['openRoleMotion']
) {
    if (roleMotion) return roleMotions[roleMotion];
    return { source: 'price', ...auctionTier(history) } as const;
}

function places(view: AuctionView) {
    const map = new Map<string, AuctionPlace>();
    if (view.openLot) map.set(view.openLot.participantId, 'lot');
    for (const player of view.queue) map.set(player.participantId, 'queue');
    for (const player of view.unsold) map.set(player.participantId, 'unsold');
    for (const team of view.teams)
        for (const member of team.members) map.set(member.player.participantId, teamPlace(team.id));
    return map;
}

/**
 * 두 화면 사이에서 자리를 옮긴 선수 수와, 정확히 한 명이면 그 이동을 돌려준다.
 * 초기화·재조회 누락처럼 여러 명이 바뀌면 장면 없이 최신 상태로 교체한다.
 */
export function auctionScene(
    before: AuctionView,
    after: AuctionView
): { moved: number; scene: AuctionScene | null } {
    const old = places(before);
    const next = places(after);
    const moved = [...next].filter(([id, place]) => old.get(id) !== place);
    for (const id of old.keys()) if (!next.has(id)) moved.push([id, 'queue']);
    const single = moved.length === 1 && old.size === next.size && before.status === 'in_progress';
    if (!single || (after.status !== 'in_progress' && after.status !== 'completed'))
        return { moved: moved.length, scene: null };

    const [participantId, to] = moved[0];
    const from = old.get(participantId)!;
    const team = after.teams.find((item) => teamPlace(item.id) === to);
    const member = team?.members.find((item) => item.player.participantId === participantId);
    const player =
        member?.player ??
        [after.openLot, ...after.queue, ...after.unsold].find(
            (item) => item?.participantId === participantId
        );
    const via = member?.via === 'auction' || member?.via === 'manual' ? member.via : null;
    const voided = new Set(before.history.filter((entry) => entry.voided).map((entry) => entry.id));
    const revert = after.history.some((entry) => entry.voided && !voided.has(entry.id));
    return {
        moved: 1,
        scene: {
            participantId,
            displayName: player?.displayName ?? '',
            from,
            to,
            tone:
                via === 'auction'
                    ? 'success'
                    : via === 'manual'
                      ? 'info'
                      : from === 'lot' && to === 'unsold'
                        ? 'warning'
                        : 'nexus',
            via,
            price: member?.price ?? null,
            teamName: team?.name ?? null,
            revert
        }
    };
}
