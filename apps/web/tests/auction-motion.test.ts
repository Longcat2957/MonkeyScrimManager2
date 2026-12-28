import assert from 'node:assert/strict';
import test from 'node:test';
import { auctionTier, resolveAuctionMotion } from '../src/lib/features/scrims/auction-motion.ts';
import { auctionMotions } from '../src/lib/features/scrims/auction-motion-catalog.ts';
import { auctionMotionChange } from '../src/lib/server/guild/auction-motion.ts';

test('관리 메뉴의 모든 연출을 저장하고 가격과 관계없이 단독으로 재생할 수 있다', () => {
    assert.equal(new Set(auctionMotions.map(({ id }) => id)).size, auctionMotions.length);
    for (const motion of auctionMotions) {
        const change = auctionMotionChange('', motion.id);
        assert.deepEqual(change.after, { id: motion.id, name: motion.label });
        assert.equal(auctionMotionChange(motion.id, '').after, null);
        for (const history of [null, { average: 75, count: 2 }, { average: 450, count: 3 }]) {
            assert.equal(resolveAuctionMotion(history, motion.id), motion);
        }
    }
});

test('자동은 여섯 가격 연출의 색과 시간을 그대로 쓴다', () => {
    for (const average of [0, 75, 150, 225, 300, 400]) {
        const history = { average, count: 1 };
        assert.deepEqual(resolveAuctionMotion(history, null), {
            renderer: 'reveal',
            ...auctionTier(history)
        });
    }
});
