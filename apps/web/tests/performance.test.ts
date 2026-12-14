import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate, percentile, scenarios, type Run, type Scenario } from './performance/model.ts';

function run(): Run {
    return {
        revision: 'test',
        date: 'test',
        environment: {
            version: 3,
            browser: 'Chromium',
            node: '24',
            platform: 'test',
            cpu: 'test',
            rounds: 1,
            profiles: ['hover']
        },
        initial: [
            { profile: 'hover', ms: 100, bytes: 100 },
            { profile: 'hover', ms: 200, bytes: 100 }
        ],
        samples: (Object.keys(scenarios) as Scenario[]).map((id) => ({
            id,
            profile: 'hover',
            visible: 125,
            ready: 150,
            settled: 400,
            longTasks: 0,
            heap: 0,
            nodes: 0,
            discord: 0,
            preload: true,
            duplicate: 0,
            requests: []
        })),
        sweep: { requests: 0, bytes: 0 }
    };
}

test('성능 백분위는 관측한 값으로 구하고 빈 표본과 잘못된 숫자를 거절한다', () => {
    assert.equal(
        percentile(
            Array.from({ length: 20 }, (_, i) => 20 - i),
            0.95
        ),
        19
    );
    assert.throws(() => percentile([], 0.95));
    assert.throws(() => percentile([NaN], 0.5));
});

test('전송량·초기 화면·중복·사전 로딩이 각각 기준을 만족해야 한다', () => {
    const before = run(),
        after = run();
    for (const s of after.samples) {
        s.visible = 75;
        s.ready = 90;
    }
    assert.ok(evaluate(before, after).checks.every((c) => c.pass));
    after.samples[0]!.duplicate = 1;
    after.initial[0]!.ms = 211;
    after.sweep.bytes = 21;
    for (const s of after.samples) s.preload = false;
    assert.deepEqual(
        evaluate(before, after).checks.map((c) => c.pass),
        [true, true, false, false, false, false]
    );
});

test('다른 브라우저나 누락된 경로를 비교해 통과시키지 않는다', () => {
    const after = run();
    after.environment.browser = 'different';
    assert.throws(() => evaluate(run(), after), /환경/);
    after.environment.browser = 'Chromium';
    after.samples.pop();
    assert.throws(() => evaluate(run(), after), /시나리오/);
});

test('양쪽에서 같은 조건이 잘못 수집돼도 정상 결과로 취급하지 않는다', () => {
    const invalid = run();
    invalid.initial[0]!.profile = 'mobile';
    assert.throws(() => evaluate(invalid, invalid), /첫 방문/);
    invalid.samples[0]!.profile = 'keyboard';
    assert.throws(() => evaluate(invalid, invalid), /경로/);
});
