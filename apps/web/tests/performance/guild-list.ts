import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import test from 'node:test';
import { createHttpFixture, HTTP_IDS } from '../api/support/http.ts';
import { percentile } from './model.ts';

const mode = process.env.PERF_MODE;
assert.ok(mode === 'baseline' || mode === 'candidate');
assert.equal(process.argv.length, 2, '서버 목록 검사는 다른 측정 조건과 함께 사용할 수 없습니다.');

test('서버 목록이 비어 있을 때 Discord 지연과 본문 전송을 분리해 측정한다', async (t) => {
    const delayMs = 550;
    const samples: { first: number; total: number }[] = [];
    for (let i = 0; i < 5; i++) {
        await t.test('새 세션 ' + (i + 1), async (step) => {
            // 매번 새 앱에서 시작해 이전 요청이 채운 서버 선택 목록을 재사용하지 않는다.
            const f = await createHttpFixture(
                step,
                [
                    {
                        method: 'GET',
                        url: 'https://discord.com/api/v10/users/@me/guilds?limit=200',
                        body: [{ id: HTTP_IDS.guild, name: 'HTTP 검증 서버', icon: null }],
                        delayMs
                    }
                ],
                { handler: new URL(process.env.PERF_BUILD!) }
            );
            const { cookie } = await f.session(HTTP_IDS.member);
            const start = performance.now();
            const response = await f.request('/g/' + HTTP_IDS.guild + '/matches/__data.json', {
                headers: { cookie }
            });
            assert.equal(response.status, 200);
            assert.ok(response.body);
            const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
            let data = '';
            let first = 0;
            for (;;) {
                const chunk = await reader.read();
                if (chunk.done) break;
                data += chunk.value;
                if (!first && data.includes('\n')) first = performance.now() - start;
            }
            const total = performance.now() - start;
            const frame = JSON.parse(data.split('\n')[0]!);
            assert.equal(frame.nodes.at(-1).type, 'data');
            assert.equal(f.upstreamCalls.filter((p) => p.endsWith('/users/@me/guilds')).length, 1);
            samples.push({ first: first || total, total });
        });
    }
    assert.equal(samples.length, 5);
    const summary = {
        revision: process.env.PERF_REVISION,
        delayMs,
        firstMedian: percentile(
            samples.map((s) => s.first),
            0.5
        ),
        totalMedian: percentile(
            samples.map((s) => s.total),
            0.5
        ),
        samples
    };
    console.log(summary);
    const file = new URL('../../../../artifacts/performance/' + mode + '-guild-list.json', import.meta.url);
    await writeFile(file, JSON.stringify(summary, null, 2) + '\n', {
        flag: mode === 'baseline' ? 'wx' : 'w'
    });
});
