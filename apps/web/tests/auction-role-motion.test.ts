import assert from 'node:assert/strict';
import test from 'node:test';
import { auctionTier, resolveAuctionMotion } from '../src/lib/features/scrims/auction-motion.ts';
import { selectAuctionRoleMotion } from '../src/lib/server/scrims/auction-role-motion.ts';

const rules = [
    { motion: 'monkey-king', roleIds: ['910000000000000006'] },
    { motion: 'diamond-king', roleIds: ['910000000000000005'] },
    { motion: 's-class', roleIds: ['910000000000000001', '910000000000000002'] },
    { motion: 'capybara', roleIds: ['910000000000000003'] }
] as const;

test('전용 역할은 낙찰 기록이 없거나 울트라 기준을 넘더라도 해당 연출 하나만 선택한다', () => {
    for (const history of [null, { average: 75, count: 2 }, { average: 450, count: 3 }]) {
        for (const { motion, roleIds } of rules) {
            const selected = selectAuctionRoleMotion(roleIds, rules);
            assert.deepEqual(resolveAuctionMotion(history, selected), { source: 'role', id: motion });
        }
    }
});

test('역할이 여러 개면 Discord의 반환 순서와 무관하게 먼저 설정한 규칙을 적용한다', () => {
    const held = ['910000000000000003', '910000000000000001'];
    assert.equal(selectAuctionRoleMotion(held, rules), 's-class');
    assert.equal(selectAuctionRoleMotion(held.toReversed(), rules), 's-class');
    assert.equal(selectAuctionRoleMotion(held, rules.toReversed()), 'capybara');
});

test('설정이나 일치하는 역할이 없으면 여섯 가격 연출의 색과 시간을 그대로 쓴다', () => {
    assert.equal(selectAuctionRoleMotion(['910000000000000001'], []), null);
    assert.equal(selectAuctionRoleMotion([], rules), null);
    const motion = selectAuctionRoleMotion(['910000000000000004'], rules);
    for (const average of [0, 75, 150, 225, 300, 400]) {
        const history = { average, count: 1 };
        assert.deepEqual(resolveAuctionMotion(history, motion), { source: 'price', ...auctionTier(history) });
    }
});
