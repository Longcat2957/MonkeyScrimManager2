// 비교군과 실험군이 서로의 원자료와 회귀 결과를 덮어쓰지 않게 분리한다.
const group = process.env.PERF_GROUP;
if (group && !/^[a-zA-Z0-9_-]+$/.test(group)) throw new Error('잘못된 측정 그룹입니다.');
export const directory = new URL(
    '../../../../artifacts/performance/' + (group ? group + '/' : ''),
    import.meta.url
);
