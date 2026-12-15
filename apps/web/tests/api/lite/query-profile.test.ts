import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import test from 'node:test';
import { queryProfile } from '../../../src/lib/server/db/query-profile.ts';
import { noteDatabaseQuery, observeRequest } from '../../../src/lib/server/operations/context.ts';
import { recordDatabaseQuery, renderMetrics } from '../../../src/lib/server/operations/metrics.ts';

test('Drizzle 목록 길이·자리 번호·단순 리터럴이 달라도 같은 쿼리로 묶고 다른 조건은 구분한다', () => {
    const single = queryProfile('select "id" from "users" where "id" in ($1) limit $2');
    assert.match(single.query_id, /^[0-9a-f]{12}$/);
    assert.equal(single.operation, 'select');
    assert.equal(single.relation, 'users');
    assert.deepEqual(
        single,
        queryProfile(' select "id"  from "users"\nwhere "id" in ($1, $2, $3) limit $4 ')
    );
    assert.deepEqual(single, queryProfile(`select "id" from "users" where "id" in ('it''s secret') limit 5`));
    assert.notEqual(
        single.query_id,
        queryProfile('select "id" from "users" where "id" = $1 limit $2').query_id
    );
    assert.deepEqual(
        queryProfile('insert into "users" values ($1, default, $2)'),
        queryProfile('insert into "users" values ($1, default, $2), ($3, default, $4)')
    );
    assert.equal(queryProfile('select * from "private_alias"').relation, 'unknown');
    assert.equal(queryProfile('secret command').operation, 'other');
    assert.equal(queryProfile().query_id, 'unknown');
});

test('쿼리별 시간·실패·요청 내 반복과 백그라운드를 분리하고 느린 로그를 같은 ID로 연결한다', async () => {
    const sql = "select 'private-literal' from private_table where private_column = $1";
    const id = queryProfile(sql).query_id;
    const logs: string[] = [];
    const input = { routeId: '/g/[guildId]', method: 'GET' };
    for (const requestId of ['first-private-id', 'second-private-id']) {
        await observeRequest(
            { ...input, requestId },
            async () => {
                noteDatabaseQuery(0.5, true, sql);
                if (requestId === 'first-private-id') noteDatabaseQuery(240, false, sql);
                return new Response('');
            },
            (line) => logs.push(line)
        );
    }
    noteDatabaseQuery(9, true, sql);
    const output = renderMetrics();
    const labels = `{query_id="${id}",route="/g/[guildId]"}`;
    const histogram = `operation="select",query_id="${id}",relation="unknown"`;
    assert.ok(output.includes(`msm2_db_statement_duration_seconds_count{${histogram}} 4\n`));
    assert.ok(output.includes(`msm2_db_statement_duration_seconds_sum{${histogram}} 0.25\n`));
    assert.ok(output.includes(`msm2_db_statement_duration_seconds_bucket{${histogram},le="0.0005"} 2\n`));
    assert.ok(output.includes(`msm2_db_statement_duration_seconds_bucket{${histogram},le="+Inf"} 4\n`));
    assert.ok(output.includes(`msm2_db_statement_calls_total${labels} 3\n`));
    assert.ok(output.includes(`msm2_db_statement_time_seconds_total${labels} 0.241\n`));
    assert.ok(output.includes(`msm2_db_statement_repeats_total${labels} 1\n`));
    assert.ok(output.includes(`msm2_db_statement_errors_total${labels} 1\n`));
    assert.ok(output.includes(`msm2_db_statement_calls_total{query_id="${id}",route="background"} 1\n`));
    assert.doesNotMatch(output, /private|\$1/);
    assert.doesNotMatch(logs.join(''), /private[\-_](literal|table|column)|\$1/);
    const slow = JSON.parse(logs[0]!);
    assert.equal(slow.event, 'db_slow');
    assert.equal(slow.queryId, id);
    assert.equal(slow.fingerprint, hash('sha256', sql, 'hex').slice(0, 12));
    assert.equal(logs.length, 3);
});

test('쿼리·경로 시계열은 상한 이후에도 기존 키와 전체 호출 수를 보존한다', () => {
    const first = 'select first_fixture from users';
    const id = queryProfile(first).query_id;
    noteDatabaseQuery(1, true, first);
    for (let i = 0; i < 1000; i++) {
        noteDatabaseQuery(1, true, 'select fixture_' + i + ' from users');
    }
    for (let i = 0; i < 2100; i++) recordDatabaseQuery(1, true, first, '/fixture/' + i);
    noteDatabaseQuery(1, true, first);
    const output = renderMetrics();
    const series = output
        .split('\n')
        .filter((line) => line.startsWith('msm2_db_statement_duration_seconds_count{'));
    assert.equal(series.length, 769);
    assert.ok(series.some((line) => line.includes('query_id="overflow"')));
    assert.ok(series.some((line) => line.includes(id) && line.endsWith(' 2102')));
    const routes = output.split('\n').filter((line) => line.startsWith('msm2_db_statement_calls_total{'));
    assert.equal(routes.length, 2049);
    assert.ok(routes.some((line) => line.includes('query_id="overflow",route="overflow"')));
    assert.ok(routes.some((line) => line.endsWith(`{query_id="${id}",route="background"} 2`)));
    const total = series.reduce((count, line) => count + Number(line.split(' ').at(-1)), 0);
    assert.equal(
        routes.reduce((count, line) => count + Number(line.split(' ').at(-1)), 0),
        total
    );
    assert.ok(output.includes(`msm2_db_query_duration_seconds_count ${total}\n`));
});
