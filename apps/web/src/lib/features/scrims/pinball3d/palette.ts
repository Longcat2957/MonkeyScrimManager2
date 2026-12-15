// 구슬과 선발권 표식은 테마와 관계없이 같은 색을 쓴다.
const palette = [
    '#36e4ff',
    '#ffc24d',
    '#3defa2',
    '#ae99ff',
    '#ff6269',
    '#598fff',
    '#ff83ca',
    '#d0f251',
    '#ff9350',
    '#80fff0'
];
export function marbleColor(id: number) {
    return palette[id % palette.length]!;
}
