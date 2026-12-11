export type CaptainRecord = {
    auctions: number;
    seriesWins: number;
    seriesLosses: number;
    setWins: number;
    setLosses: number;
};

export type CaptainStanding = CaptainRecord & { id: string; name: string; avatarUrl: string | null };

export function compareCaptains(a: CaptainStanding, b: CaptainStanding) {
    const aSeries = a.seriesWins + a.seriesLosses;
    const bSeries = b.seriesWins + b.seriesLosses;
    // 표본이 없는 팀장은 0승인 팀장과 구분하고, 동률이면 더 많은 시리즈를 맡은 순으로 표시한다.
    return (
        Number(Boolean(bSeries)) - Number(Boolean(aSeries)) ||
        b.seriesWins * aSeries - a.seriesWins * bSeries ||
        bSeries - aSeries ||
        b.auctions - a.auctions ||
        a.name.localeCompare(b.name, 'ko') ||
        a.id.localeCompare(b.id)
    );
}
