import assert from 'node:assert/strict';
import test from 'node:test';
import { getMockAuctionLedger, getMockCaptainStandings } from '../src/lib/mocks/auction-ledger.ts';
import { priceSummary } from '../src/lib/features/stats/auction-ledger.ts';

test('수동 배치와 0P 낙찰은 표본·평균·중앙값·범위에서 제외한다', () => {
    assert.equal(priceSummary([null, 0]), null);
    assert.deepEqual(priceSummary([0, 100, null, 9, 30, 11]), {
        count: 4,
        average: 37.5,
        median: 20.5,
        min: 9,
        max: 100
    });
});

test('u06 개발 샘플은 같은 경매 장부에서 팀장 전적과 세 종류의 선수 거래를 재현한다', async () => {
    const guild = 'devGuild001';
    const id = 'u06';
    const auctions = getMockAuctionLedger(guild, id);
    const [captain] = (await getMockCaptainStandings(guild, auctions)).filter((row) => row.id === id);
    assert.ok(captain);
    const { auctions: count, seriesWins, seriesLosses, setWins, setLosses } = captain;
    assert.deepEqual([count, seriesWins, seriesLosses, setWins, setLosses], [3, 3, 1, 8, 4]);
    const prices = auctions.flatMap((auction) =>
        auction.teams.flatMap((team) =>
            team.signings.filter((signing) => signing.player.id === id).map((signing) => signing.price)
        )
    );
    assert.equal(prices.filter((price) => price === null).length, 1);
    assert.equal(prices.filter((price) => price === 0).length, 1);
    assert.deepEqual(priceSummary(prices), { count: 4, average: 134, min: 40, max: 252, median: 122 });
});
