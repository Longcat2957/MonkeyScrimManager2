import { initPhysics, simulate } from './physics.ts';

// 작업자 하나가 추첨 한 번만 맡는다. 참가자 식별자나 선발 인원은 전달받지 않는다.
const engine = initPhysics();
self.onmessage = async ({ data }: MessageEvent<{ count: number; seed: number }>) => {
    try {
        await engine;
        const replay = simulate(data.count, data.seed);
        self.postMessage(replay, { transfer: [replay.frames.buffer, replay.tilts.buffer] });
    } catch (error) {
        console.error('핀볼 물리 계산 실패', data.seed, error);
        self.postMessage(null);
    }
};
