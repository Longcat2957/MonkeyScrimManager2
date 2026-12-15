import { directory as dir } from './directory.ts';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evaluate, scenarios, type Run, type Scenario } from './model.ts';

const load = (filename: string): Run => JSON.parse(readFileSync(new URL(filename + '.json', dir), 'utf8'));
const base = load('baseline'),
    current = load('candidate');
const { a, b, rows, checks } = evaluate(base, current);
const prior = existsSync(new URL('previous.json', dir)) ? load('previous') : null;
const previous = prior && { revision: prior.revision, ...evaluate(base, prior).b };
const escape = (value: string) =>
    value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const ms = (value: number) => value.toFixed(1);
const kb = (value: number) => (value / 1024).toFixed(1);
const change = (old: number, next: number) => (old ? ((next / old - 1) * 100).toFixed(1) + '%' : '—');
function matchingResult<T extends { revision: string }>(name: string, run: Run): T | null {
    const file = new URL(name + '.json', dir);
    if (!existsSync(file) || run.revision.includes('+')) return null;
    const saved: T = JSON.parse(readFileSync(file, 'utf8'));
    return saved.revision === run.revision ? saved : null;
}
const regression = matchingResult<{ revision: string; pass: boolean; date: string; suites: string[] }>(
    'regression',
    current
);
type GuildListResult = { revision: string; delayMs: number; firstMedian: number; totalMedian: number };
const oldMenu = matchingResult<GuildListResult>('baseline-guild-list', base);
const newMenu = matchingResult<GuildListResult>('candidate-guild-list', current);
const menu =
    oldMenu && newMenu && oldMenu.delayMs === newMenu.delayMs ? { base: oldMenu, candidate: newMenu } : null;
type Paint = {
    baseline: string;
    candidate: string;
    browser: string;
    summary: Record<string, { n: number; p95: number }>;
};
const paintFile = new URL('first-paint.json', dir);
const savedPaint: Paint | null = existsSync(paintFile) ? JSON.parse(readFileSync(paintFile, 'utf8')) : null;
const paint =
    savedPaint &&
    savedPaint.browser === current.environment.browser &&
    savedPaint.baseline === base.revision &&
    savedPaint.candidate === current.revision &&
    !current.revision.includes('+')
        ? savedPaint.summary
        : null;
const normal =
    (base.environment.motion ?? 'normal') === 'normal' &&
    base.environment.rounds >= 20 &&
    ['click', 'hover'].every((p) => current.environment.profiles.some((profile) => profile === p));
const pass = checks.every((c) => c.pass);
const label = normal ? (pass ? '성능 목표 충족' : '성능 목표 미달') : '예비 측정 · 실험 설정 또는 표본 부족';
const regressionLabel = regression ? (regression.pass ? '통과' : '실패') : '같은 커밋의 검사 결과 없음';
const metric = (name: string, before: number, after: number) =>
    `<tr><th>${name}</th><td>${ms(before)}</td><td>${ms(after)}</td><td>${change(before, after)}</td></tr>`;
const max = Math.max(...rows.flatMap((row) => [row.base.visible[1]!, row.candidate.visible[1]!]), 1);
const graph = (values: number[], color: string) => {
    const peak = Math.max(1, ...values);
    return `<svg viewBox="0 0 500 64" width="100%" height="80" role="img" aria-label="최댓값 ${ms(peak)}"><polyline fill="none" stroke="${color}" stroke-width="1.4" points="${values.map((v, i) => [(i * 500) / Math.max(1, values.length - 1), 62 - (v * 60) / peak].join(',')).join(' ')}"/></svg>`;
};
const cards = rows
    .map(({ key, base: before, candidate: after }) => {
        const [profile, id] = key.split('/');
        const samples = current.samples.filter((r) => r.id === id && r.profile === profile);
        const worst = samples.toSorted((l, r) => r.visible - l.visible)[0]!;
        const timings = (values: number[]) => values.map(ms).join(' / ');
        const bar = (v: number) => `<i style="width:${(100 * v) / max}%"></i>`;
        return `<details><summary>${escape(key)} · ${scenarios[id as Scenario]} <b>${ms(before.visible[1]!)} → ${ms(after.visible[1]!)} ms　${change(before.visible[1]!, after.visible[1]!)}</b></summary>
    <div class="bars">${bar(before.visible[1]!)}${bar(after.visible[1]!)}</div>
    <table><tr><th>단계 (ms)</th><th>기준 p50 / p95 / p99</th><th>후보 p50 / p95 / p99</th></tr>
    ${(['visible', 'ready', 'settled'] as const).map((k, i) => `<tr><td>${['표시', '조작 가능', '전환 완료'][i]}</td><td>${timings(before[k])}</td><td>${timings(after[k])}</td></tr>`).join('')}</table>
    ${
        after.dom !== undefined
            ? `<p>후보 p95 · 주요 DOM 반영 ${ms(after.dom)}ms · 핵심 콘텐츠 표시 ${ms(after.content!)}ms · 재캡처 ${after.recaptures}회</p>
    <p>클릭 전 목적지 데이터 · 전체 수신 ${after.complete}회 · 일부 수신 ${after.partial}회</p>`
            : ''
    }
    <p>기존 사전 로딩 판정 ${before.hits}/${samples.length} → ${after.hits}/${samples.length} · 중복 요청 ${before.duplicates} → ${after.duplicates} · 전송량 ${kb(before.bytes)} → ${kb(after.bytes)} KiB</p>
    <p>후보 표시 시간 추이 · 최대 ${ms(worst.visible)} ms</p>${graph(
        samples.map((r) => r.visible),
        '#0e7490'
    )}
    <h3>가장 늦은 표본의 요청</h3><p>클릭 이전에 시작한 요청은 음수로 표시합니다.</p>
    <table><tr><th>리소스</th><th>시작 ms</th><th>소요 ms</th><th>KiB</th></tr>${worst.requests.map((r) => `<tr><td>${escape(r.name)}</td><td>${r.start}</td><td>${r.ms}</td><td>${kb(r.bytes)}</td></tr>`).join('')}</table></details>`;
    })
    .join('');
const info = (run: Run) =>
    escape(run.revision.slice(0, 9) + (run.revision.includes('+') ? ' + 작업 트리' : '') + ' · ' + run.date);
const history = previous
    ? `<h2>버전별 p95 (ms)</h2>
<table><tr><th>버전</th><th>표시</th><th>조작 가능</th><th>사전 로딩</th><th>첫 콘텐츠</th></tr>
${[a, previous, b].map((v, i) => `<tr><th>${['기준', '직전', '후보'][i]} · ${escape([base.revision, previous.revision, current.revision][i]!.slice(0, 7))}</th><td>${ms(v.visible)}</td><td>${ms(v.ready)}</td><td>${v.hit === null ? '—' : ms(v.hit)}</td><td>${ms(v.first)}</td></tr>`).join('')}</table>`
    : '';
const paintTable = paint
    ? `<h2>첫 콘텐츠 표시 교차 측정</h2>
<p>동일 경로를 빌드 순서를 바꿔 가며 방문했습니다. 전체 성능 판정과 별도로 집계한 수치입니다.</p>
<table><tr><th>p95 (ms)</th><th>기준</th><th>후보</th><th>변화</th></tr>
${['cold', 'warm'].map((key, i) => metric(['최초 방문', '반복 방문'][i]!, paint['baseline-' + key]!.p95, paint['candidate-' + key]!.p95)).join('')}</table>`
    : '';
const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>화면 전환 성능 비교</title>
<style>body{font:15px/1.65 system-ui,sans-serif;color:#193144;max-width:1000px;margin:4vh auto;padding:16px}h1,h2,h3{line-height:1.3}h2{margin-top:36px}p{color:#465c6e}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}td,th{padding:6px;text-align:right;border-bottom:1px solid #d7e2eb;overflow-wrap:anywhere}tr>:first-child{text-align:left}details{border-top:1px solid #b6cdd9;padding:13px 0}summary{cursor:pointer}b{float:right}i{display:block;height:6px;margin:6px 0;background:#91a7b7}i+i{background:#0e7490}.bars{padding:8px 0}strong{color:#0e7490}.fail{color:#b12339}@media(max-width:650px){b{display:block;float:none}table{font-size:12px}}</style>
<main><h1>화면 전환 성능 비교</h1><p>기준 ${info(base)}<br>후보 ${info(current)}<br>Chromium ${escape(current.environment.browser)} · ${escape(current.environment.cpu)} · 각 ${current.environment.rounds}회 · 빌드당 ${current.samples.length}회 이동</p>
<p>격리 환경에서 같은 브라우저로 측정한 결과입니다. 본문 표시는 목적지 내용이 보이는 첫 프레임으로, 조작 가능 시점은 활성 요소의 중앙을 클릭할 수 있는 첫 프레임으로 추정합니다.</p>
<h2>${label}</h2><ul>${checks.map((c) => `<li><strong class="${c.pass ? '' : 'fail'}">${c.pass ? '충족' : '미달'}</strong>　${c.label}</li>`).join('')}</ul>
${history}
<table><tr><th>전체 표본</th><th>기준</th><th>후보</th><th>변화</th></tr>
${metric('본문 표시 p95 (ms)', a.visible, b.visible)}${metric('조작 가능 p95 (ms)', a.ready, b.ready)}${metric('전환 완료 p95 (ms)', a.settled, b.settled)}${metric('첫 콘텐츠 표시 p95 (ms)', a.first, b.first)}${a.hit !== null && b.hit !== null ? metric('사전 로딩 완료 시 p95 (ms)', a.hit, b.hit) : ''}
${a.cold !== null && b.cold !== null ? metric('첫 콘텐츠 표시 · 캐시 없음 (ms)', a.cold, b.cold) : ''}
${a.warm !== null && b.warm !== null ? metric('첫 콘텐츠 표시 · 반복 방문 (ms)', a.warm, b.warm) : ''}
${metric('총 전송량 (KiB)', a.bytes / 1024, b.bytes / 1024)}${metric('미사용 호버 요청 수', base.sweep.requests, current.sweep.requests)}${metric('미사용 호버 전송량 (KiB)', base.sweep.bytes / 1024, current.sweep.bytes / 1024)}${metric('중복 데이터 요청', a.duplicates, b.duplicates)}${metric('전환 중 Discord 호출', a.discord, b.discord)}${metric('긴 작업 수', a.tasks, b.tasks)}</table>
${
    menu
        ? `<h2>서버 선택 목록 갱신</h2><p>Discord 목록 응답을 ${ms(menu.base.delayMs)}ms 지연시킨 별도 HTTP 검사입니다. 새 세션 5회의 중앙값이며 화면 전환 목표에는 합산하지 않습니다.</p>
<table><tr><th>경기 기록 데이터</th><th>기준</th><th>후보</th><th>변화</th></tr>
${metric('본문 데이터 도착 (ms)', menu.base.firstMedian, menu.candidate.firstMedian)}
${metric('목록 포함 응답 완료 (ms)', menu.base.totalMedian, menu.candidate.totalMedian)}</table>`
        : ''
}
${paintTable}
<h2>기능 회귀 검사 · ${regressionLabel}</h2>${regression ? `<details><summary>HTTP 및 브라우저 검사 ${regression.suites.length}개 파일 · ${escape(regression.date)}</summary><ul>${regression.suites.map((s: string) => '<li>' + escape(s) + '</li>').join('')}</ul></details>` : '<p>커밋된 후보에서 pnpm perf:regression을 실행한 뒤 보고서를 다시 생성하세요.</p>'}
<h2>후보 메모리 추이</h2><p>화면 전환 직후 JS 힙 사용량입니다. 반복 이동 시 누수 여부는 별도 회귀 테스트에서 확인합니다.</p>${graph(
    current.samples.map((s) => s.heap / 1048576),
    '#7957b1'
)}
<h2>경로별 분석</h2><p>표시 시간 p95 · 회색은 기준, 청록색은 후보입니다. 행을 열면 시점별 결과와 요청 목록을 확인할 수 있습니다.</p>${cards}</main></html>`;
writeFileSync(new URL('report.html', dir), html);
writeFileSync(
    new URL('comparison.json', dir),
    JSON.stringify(
        {
            label,
            baseline: base.revision,
            candidate: current.revision,
            a,
            b,
            checks,
            regression,
            menu,
            rows,
            previous,
            paint
        },
        null,
        2
    ) + '\n'
);
console.table({ 기준: a, ...(previous ? { 직전: previous } : {}), 후보: b });
console.table(checks);
console.log(label, '· 회귀 검사', regressionLabel, fileURLToPath(new URL('report.html', dir)));
if (process.argv[2] === 'compare' && (!normal || !pass || regression?.pass !== true)) process.exitCode = 1;
