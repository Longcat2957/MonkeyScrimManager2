// 선택지와 재생 시간을 공유한다. 장면별 그림과 재생 코드는 경매 화면이 불러온다.
export const auctionMotions = [
    { id: 'monkey-king', label: '원숭이의 왕', renderer: 'spotlight', duration: 5000 },
    { id: 'diamond-king', label: '다이아의 왕', renderer: 'spotlight', duration: 5000 },
    { id: 'woody', label: '우디', renderer: 'spotlight', duration: 5000 },
    { id: 'mejend', label: '메전드', renderer: 'spotlight', duration: 8000 },
    { id: 'capybara', label: '카피바라', renderer: 'spotlight', duration: 5000 },
    { id: 's-class', label: 'S급', renderer: 'reveal', duration: 4400, reveal: 1670 }
] as const;

export type AuctionMotion = (typeof auctionMotions)[number];
export type AuctionMotionId = AuctionMotion['id'];

export function findAuctionMotion(id: unknown) {
    return auctionMotions.find((motion) => motion.id === id);
}
