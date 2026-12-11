import type { CaptainStanding } from '../features/stats/captain-records.ts';
import type { LedgerAuction } from '../features/stats/auction-ledger.ts';
import { getMockBracket } from './bracket.ts';
import { listMockAuctionScrims } from './scrims.ts';
import { getMockAuction, mockLedgerAuction } from './teams.ts';

export function getMockAuctionLedger(guildId: string, userId?: string) {
    return listMockAuctionScrims(guildId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .flatMap((scrim) => {
            const auction = mockLedgerAuction(scrim);
            if (!auction) return [];
            if (
                userId &&
                !auction.teams.some(
                    (team) =>
                        team.captain?.id === userId ||
                        team.signings.some(
                            (signing) => signing.player.id === userId || signing.buyer?.id === userId
                        )
                )
            )
                return [];
            return [auction];
        });
}

export async function getMockCaptainStandings(guildId: string, auctions: LedgerAuction[]) {
    const records = new Map<string, CaptainStanding>();
    for (const auction of auctions) {
        const bracket = await getMockBracket(guildId, auction.id);
        for (const team of auction.teams) {
            const captain = team.captain;
            if (!captain?.id) continue;
            const record = records.get(captain.id) ?? {
                ...captain,
                id: captain.id,
                auctions: 0,
                seriesWins: 0,
                seriesLosses: 0,
                setWins: 0,
                setLosses: 0
            };
            record.auctions++;
            for (const match of bracket?.matches ?? []) {
                if (match.status === 'cancelled' || !match.a.teamId || !match.b.teamId) continue;
                const isA = team.id === match.a.teamId;
                if (!isA && team.id !== match.b.teamId) continue;
                record.setWins += isA ? match.scoreA : match.scoreB;
                record.setLosses += isA ? match.scoreB : match.scoreA;
                if (match.status === 'completed' && match.winner) {
                    if ((match.winner === 'a') === isA) record.seriesWins++;
                    else record.seriesLosses++;
                }
            }
            records.set(captain.id, record);
        }
    }
    return [...records.values()];
}

/** 화면 조회에만 전적을 붙인다. 집계가 읽는 대진 목은 기본 경매 조회를 사용한다. */
export async function getMockAuctionForPage(...args: Parameters<typeof getMockAuction>) {
    const auction = await getMockAuction(...args);
    if (auction?.status === 'setup') {
        const [guildId] = args;
        const captains = await getMockCaptainStandings(guildId, getMockAuctionLedger(guildId));
        auction.captainRecords = Object.fromEntries(captains.map((record) => [record.id, record]));
    }
    return auction;
}
