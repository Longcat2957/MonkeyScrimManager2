import { databasePoolStatus } from '../db/status.ts';
import { queryProfile } from '../db/query-profile.ts';

// 프로세스 누적 메트릭이다. 재시작하면 0부터 다시 시작하며 replica별로 별도 노출한다.
type Labels = Readonly<Record<string, string>>;
type CounterSeries = { labels: string; value: number };
type HistogramSeries = { labels: string; buckets: number[]; sum: number; count: number };
type CounterMetric = { help: string; series: Map<string, CounterSeries> };
type HistogramMetric = { help: string; bounds: readonly number[]; series: Map<string, HistogramSeries> };

const HTTP_DURATION_BOUNDS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30] as const;
const DB_DURATION_BOUNDS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 15, 30] as const;
const UPSTREAM_DURATION_BOUNDS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30] as const;

const httpRequests: CounterMetric = {
    help: 'HTTP requests by route template, method, kind, status, and operation code.',
    series: new Map()
};
const httpDuration: HistogramMetric = {
    help: 'HTTP request duration in seconds.',
    bounds: HTTP_DURATION_BOUNDS,
    series: new Map()
};
const dbQueries: CounterMetric = {
    help: 'Database queries by outcome.',
    series: new Map()
};
const dbDuration: HistogramMetric = {
    help: 'Database query duration in seconds.',
    bounds: DB_DURATION_BOUNDS,
    series: new Map()
};
const dbPoolWait: HistogramMetric = {
    help: 'Database pool connection wait in seconds.',
    bounds: DB_DURATION_BOUNDS,
    series: new Map()
};
// 라우트마다 히스토그램을 복제하지 않는다. 한도를 넘으면 기존 시계열을 유지하고 나머지만 합친다.
const MAX_STATEMENTS = 768;
const MAX_STATEMENT_ROUTES = 2048;
const statementDuration: HistogramMetric = {
    help: 'Database duration by normalized statement, excluding pool wait.',
    bounds: [0.00025, 0.0005, ...DB_DURATION_BOUNDS],
    series: new Map()
};
const statementCalls: CounterMetric = {
    help: 'Database statement executions by route template.',
    series: new Map()
};
const statementTime: CounterMetric = {
    help: 'Cumulative database statement duration by route template.',
    series: new Map()
};
const statementErrors: CounterMetric = {
    help: 'Failed database statement executions by route template.',
    series: new Map()
};
const statementRepeats: CounterMetric = {
    help: 'Executions after the first occurrence of the same statement shape in one request.',
    series: new Map()
};
const upstreamRequests: CounterMetric = {
    help: 'External HTTP requests by target and outcome.',
    series: new Map()
};
const upstreamDuration: HistogramMetric = {
    help: 'External HTTP request duration in seconds.',
    bounds: UPSTREAM_DURATION_BOUNDS,
    series: new Map()
};

function labelKey(labels: Labels) {
    return Object.keys(labels)
        .sort()
        .map((key) => `${key}\u0001${labels[key]}`)
        .join('\u0002');
}

function recordCounter(metric: CounterMetric, labels: Labels, amount = 1) {
    const key = labelKey(labels);
    const series = metric.series.get(key) ?? { labels: formatLabels(labels), value: 0 };
    series.value += amount;
    metric.series.set(key, series);
}

function recordHistogram(metric: HistogramMetric, labels: Labels, seconds: number) {
    const value = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
    const key = labelKey(labels);
    let series = metric.series.get(key);
    if (!series) {
        series = {
            labels: formatLabels(labels),
            buckets: Array.from({ length: metric.bounds.length }, () => 0),
            sum: 0,
            count: 0
        };
        metric.series.set(key, series);
    }
    for (let index = 0; index < metric.bounds.length; index += 1) {
        if (value <= metric.bounds[index]!) series.buckets[index]! += 1;
    }
    series.sum += value;
    series.count += 1;
}

export function recordHttpRequest(input: {
    route: string;
    method: string;
    kind: string;
    status: number;
    code: string | null;
    durationMs: number;
}) {
    recordCounter(httpRequests, {
        route: input.route,
        method: input.method,
        kind: input.kind,
        status: String(input.status),
        code: input.code ?? 'none'
    });
    recordHistogram(
        httpDuration,
        { route: input.route, method: input.method, kind: input.kind },
        input.durationMs / 1000
    );
}

export function recordDatabaseQuery(
    durationMs: number,
    ok: boolean,
    sql?: string,
    route = 'background',
    seen?: Set<string>
) {
    recordCounter(dbQueries, { outcome: ok ? 'success' : 'error' });
    recordHistogram(dbDuration, {}, durationMs / 1000);

    let profile = queryProfile(sql);
    if (statementDuration.series.size >= MAX_STATEMENTS && !statementDuration.series.has(labelKey(profile)))
        profile = { query_id: 'overflow', operation: 'other', relation: 'unknown' };
    recordHistogram(statementDuration, profile, durationMs / 1000);

    const id = profile.query_id;
    const repeated = seen?.has(id) ?? false;
    if (id !== 'overflow' && id !== 'unknown') seen?.add(id);
    let labels = { query_id: id, route };
    if (statementCalls.series.size >= MAX_STATEMENT_ROUTES && !statementCalls.series.has(labelKey(labels)))
        labels = { query_id: 'overflow', route: 'overflow' };
    recordCounter(statementCalls, labels);
    recordCounter(
        statementTime,
        labels,
        Number.isFinite(durationMs) && durationMs > 0 ? durationMs / 1000 : 0
    );
    recordCounter(statementErrors, labels, ok ? 0 : 1);
    recordCounter(statementRepeats, labels, repeated ? 1 : 0);
    return id;
}

export function recordDatabasePoolWait(durationMs: number) {
    recordHistogram(dbPoolWait, {}, durationMs / 1000);
}

export function recordUpstreamRequest(target: string, durationMs: number, ok: boolean) {
    recordCounter(upstreamRequests, { target, outcome: ok ? 'success' : 'error' });
    recordHistogram(upstreamDuration, { target }, durationMs / 1000);
}

function formatLabels(labels: Labels) {
    const entries = Object.entries(labels).sort(([left], [right]) => left.localeCompare(right));
    if (!entries.length) return '';
    const escape = (value: string) =>
        value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n');
    return `{${entries.map(([key, value]) => `${key}="${escape(value)}"`).join(',')}}`;
}

function formatNumber(value: number) {
    if (!Number.isFinite(value)) return '0';
    if (Number.isInteger(value)) return String(value);
    return Number(value.toFixed(6)).toString();
}

function renderCounter(lines: string[], name: string, metric: CounterMetric) {
    lines.push(`# HELP ${name} ${metric.help}`, `# TYPE ${name} counter`);
    for (const key of [...metric.series.keys()].sort()) {
        const entry = metric.series.get(key)!;
        lines.push(`${name}${entry.labels} ${formatNumber(entry.value)}`);
    }
}

function renderHistogram(lines: string[], name: string, metric: HistogramMetric) {
    lines.push(`# HELP ${name} ${metric.help}`, `# TYPE ${name} histogram`);
    for (const key of [...metric.series.keys()].sort()) {
        const entry = metric.series.get(key)!;
        const prefix = name + '_bucket' + (entry.labels ? entry.labels.slice(0, -1) + ',' : '{');
        for (let index = 0; index < metric.bounds.length; index += 1)
            lines.push(`${prefix}le="${metric.bounds[index]}"} ${entry.buckets[index]}`);
        lines.push(`${prefix}le="+Inf"} ${entry.count}`);
        lines.push(`${name}_sum${entry.labels} ${formatNumber(entry.sum)}`);
        lines.push(`${name}_count${entry.labels} ${entry.count}`);
    }
}

function renderGauge(
    lines: string[],
    name: string,
    help: string,
    series: readonly { labels: Labels; value: number }[]
) {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
    for (const entry of series)
        lines.push(`${name}${formatLabels(entry.labels)} ${formatNumber(entry.value)}`);
}

/** Prometheus text exposition 형식으로 현재 프로세스의 누적 값을 반환한다. */
export function renderMetrics() {
    const lines: string[] = [];
    renderCounter(lines, 'msm2_http_requests_total', httpRequests);
    renderHistogram(lines, 'msm2_http_request_duration_seconds', httpDuration);
    renderCounter(lines, 'msm2_db_queries_total', dbQueries);
    renderHistogram(lines, 'msm2_db_query_duration_seconds', dbDuration);
    renderHistogram(lines, 'msm2_db_pool_wait_seconds', dbPoolWait);
    renderHistogram(lines, 'msm2_db_statement_duration_seconds', statementDuration);
    renderCounter(lines, 'msm2_db_statement_calls_total', statementCalls);
    renderCounter(lines, 'msm2_db_statement_time_seconds_total', statementTime);
    renderCounter(lines, 'msm2_db_statement_errors_total', statementErrors);
    renderCounter(lines, 'msm2_db_statement_repeats_total', statementRepeats);
    renderCounter(lines, 'msm2_upstream_requests_total', upstreamRequests);
    renderHistogram(lines, 'msm2_upstream_request_duration_seconds', upstreamDuration);

    const pool = databasePoolStatus();
    renderGauge(lines, 'msm2_db_pool_connections', 'Current database pool connections.', [
        { labels: { state: 'total' }, value: pool?.total ?? 0 },
        { labels: { state: 'idle' }, value: pool?.idle ?? 0 },
        { labels: { state: 'waiting' }, value: pool?.waiting ?? 0 }
    ]);

    const memory = process.memoryUsage();
    renderGauge(lines, 'msm2_process_resident_memory_bytes', 'Resident memory size in bytes.', [
        { labels: {}, value: memory.rss }
    ]);
    renderGauge(lines, 'msm2_process_heap_used_bytes', 'Heap used in bytes.', [
        { labels: {}, value: memory.heapUsed }
    ]);
    renderGauge(lines, 'msm2_process_uptime_seconds', 'Process uptime in seconds.', [
        { labels: {}, value: process.uptime() }
    ]);

    return `${lines.join('\n')}\n`;
}
