// 선택지와 검증에 쓰는 정보만 공유한다. 장면별 그림과 재생 코드는 경매 화면이 불러온다.
export const auctionMotions = [
    { id: 'monkey-king', label: '원숭이의 왕', renderer: 'spotlight' },
    { id: 'diamond-king', label: '다이아의 왕', renderer: 'spotlight' },
    { id: 'capybara', label: '카피바라', renderer: 'spotlight' },
    { id: 's-class', label: 'S급', renderer: 'reveal', duration: 4400, reveal: 1670 }
] as const;

export type AuctionMotion = (typeof auctionMotions)[number];
export type AuctionMotionId = AuctionMotion['id'];

export function findAuctionMotion(id: unknown) {
    return auctionMotions.find((motion) => motion.id === id);
}
