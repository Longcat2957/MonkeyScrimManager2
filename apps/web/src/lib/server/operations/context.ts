import type { FailureDetail } from '../errors.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import {
    recordDatabasePoolWait,
    recordDatabaseQuery,
    recordHttpRequest,
    recordUpstreamRequest
} from './metrics.ts';

export type OperationCode =
    | 'INVALID_INPUT'
    | 'UNAUTHENTICATED'
    | 'FORBIDDEN'
    | 'NOT_FOUND'
    | 'CONFLICT'
    | 'SERVICE_UNAVAILABLE'
    | 'DB_QUERY_CANCELLED'
    | 'DB_LOCK_UNAVAILABLE'
    | 'DB_CONNECTION_TIMEOUT'
    | 'DB_CONNECTION_LOST'
    | 'DB_TRANSACTION_TIMEOUT'
    | 'ROFL_OVERLOADED'
    | 'ROFL_RATE_LIMITED'
    | 'ROFL_BODY_TIMEOUT'
    | 'ROFL_BODY_TOO_LARGE'
    | 'ROFL_PROCESSING_TIMEOUT'
    | 'ROFL_PROCESSING_FAILED'
    | 'ROFL_ABORTED'
    | 'DISCORD_UNAVAILABLE'
    | 'RIOT_UNAVAILABLE'
    | 'HTTP_ERROR'
    | 'INTERNAL_ERROR';

export type ResponseFailure = {
    status: number;
    code: OperationCode;
    detail?: FailureDetail;
};
export type RequestDiagnostics = {
    action?: string;
    target?: { guildId: string; scrimId: string; matchId?: string };
    gameNumber?: number;
    failure?: ResponseFailure;
};

export function statusCode(status: number): OperationCode {
    switch (status) {
        case 400:
            return 'INVALID_INPUT';
        case 401:
            return 'UNAUTHENTICATED';
        case 403:
            return 'FORBIDDEN';
        case 404:
            return 'NOT_FOUND';
        case 409:
            return 'CONFLICT';
        case 503:
            return 'SERVICE_UNAVAILABLE';
        default:
            return status >= 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR';
    }
}

export function errorSnapshot(diag: RequestDiagnostics = {}, status: number, verifiedGuildId?: string) {
    const failure = diag.failure?.status === status ? diag.failure : { status, code: statusCode(status) };
    const target = diag.target?.guildId === verifiedGuildId ? diag.target : undefined;
    return {
        code: failure.code,
        action: diag.action,
        reason: failure.detail?.reason,
        expectedRevision: failure.detail?.expectedRevision,
        actualRevision: failure.detail?.actualRevision,
        scrimId: target?.scrimId,
        matchId: target?.matchId,
        gameNumber: diag.gameNumber
    };
}

type Duration = { count: number; totalMs: number; maxMs: number };
type ActionPhase = 'membershipMs' | 'roflBodyMs' | 'roflParseMs' | 'riotAccountsMs' | 'transactionMs';
type Observation = {
    diagnostics: RequestDiagnostics;
    requestId: string;
    onGuildVerified?: (guildId: string) => void;
    route: string;
    kind: string;
    method: string;
    status: number;
    code: OperationCode | null;
    sessionMs: number;
    accessMs: number;
    actionPhases: Partial<Record<ActionPhase, number>>;
    db: Duration & { waitMs: number; slow: number; seen: Set<string> };
    upstream: Record<string, Duration>;
    write: (line: string) => void;
};
const observations = new AsyncLocalStorage<Observation>();
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
// statement timeout보다 훨씬 짧은 값으로 실제 병목 후보만 남긴다.
const SLOW_DATABASE_MS = 200;

export function requestMethod(method: string) {
    return methods.has(method) ? method : 'OTHER';
}

function round(milliseconds: number) {
    return Math.round(milliseconds * 100) / 100;
}

function addDuration(target: Duration, durationMs: number) {
    target.count += 1;
    target.totalMs += durationMs;
    target.maxMs = Math.max(target.maxMs, durationMs);
}

/** 요청에서 실제로 확인한 길드만 서버 훅에 전달한다. */
export function noteVerifiedGuild(guildId: string) {
    observations.getStore()?.onGuildVerified?.(guildId);
}

export function noteRequestAction(action: string) {
    const current = observations.getStore();
    if (current) current.diagnostics.action = action;
}

// 등록된 핸들러의 키만 사용하므로 요청 쿼리나 폼 값을 작업명으로 저장하지 않는다.
export function observeActions<E, R>(actions: Record<string, (event: E) => R>): typeof actions {
    const observed: typeof actions = {};
    for (const [name, handler] of Object.entries(actions)) {
        observed[name] = (event) => {
            noteRequestAction(name);
            return handler(event);
        };
    }
    return observed;
}

export function noteRequestTarget(guildId: string, scrimId: string, matchId?: string) {
    const current = observations.getStore();
    if (current) current.diagnostics.target = { guildId, scrimId, matchId };
}

export function noteGameNumber(number: number) {
    const current = observations.getStore();
    if (current) current.diagnostics.gameNumber = number;
}

export function noteResponseFailure(failure: ResponseFailure) {
    const current = observations.getStore();
    if (current) {
        current.diagnostics.failure = failure;
        current.code = failure.code;
    }
}

export function currentOperationCode() {
    return observations.getStore()?.code ?? null;
}

/** 타이머·풀 콜백이 다른 비동기 문맥에서 실행돼도 원래 요청에만 기록한다. */
export function captureOperationIssue() {
    const current = observations.getStore();
    return (code: OperationCode) => {
        if (current) current.code = code;
    };
}

export function noteOperationIssue(code: OperationCode) {
    captureOperationIssue()(code);
}

export function noteResponseStatus(status: number) {
    const current = observations.getStore();
    if (current) current.status = status;
}

export function notePhase(name: 'sessionMs' | 'accessMs', durationMs: number) {
    const current = observations.getStore();
    if (current) current[name] = durationMs;
}

/** 성공·실패 모두 고정된 작업 구간의 경과 시간만 기록한다. 병렬 외부 호출의 누적 시간과 구분한다. */
export async function measureActionPhase<T>(name: ActionPhase, run: () => Promise<T>): Promise<T> {
    const current = observations.getStore();
    if (!current) return run();
    const started = performance.now();
    try {
        return await run();
    } finally {
        current.actionPhases[name] = round(performance.now() - started);
    }
}

export function noteDatabaseQuery(durationMs: number, ok: boolean, sql?: string) {
    const current = observations.getStore();
    // 관측 실패로 pg의 완료 콜백이나 연결 반환이 중단되면 안 된다.
    let queryId: string | undefined;
    try {
        queryId = recordDatabaseQuery(durationMs, ok, sql, current?.route, current?.db.seen);
    } catch {}
    if (!current) return;
    addDuration(current.db, durationMs);
    if (durationMs < SLOW_DATABASE_MS) return;
    current.db.slow += 1;
    try {
        current.write(
            JSON.stringify({
                event: 'db_slow',
                requestId: current.requestId,
                route: current.route,
                durationMs: round(durationMs),
                queryId,
                fingerprint: sql ? createHash('sha256').update(sql).digest('hex').slice(0, 12) : null
            })
        );
    } catch {}
}

export function noteDatabaseWait(durationMs: number) {
    recordDatabasePoolWait(durationMs);
    const current = observations.getStore();
    if (current) current.db.waitMs += durationMs;
}

export function noteUpstreamRequest(target: string, durationMs: number, ok: boolean) {
    recordUpstreamRequest(target, durationMs, ok);
    const current = observations.getStore();
    if (!current) return;
    const entry = (current.upstream[target] ??= { count: 0, totalMs: 0, maxMs: 0 });
    addDuration(entry, durationMs);
}

function requestKind(routeId: string | null, method: string, isDataRequest: boolean) {
    if (isDataRequest) return 'data';
    if (!routeId) return 'unmatched';
    if (routeId === '/metrics' || routeId.startsWith('/internal/')) return 'internal';
    if (routeId.startsWith('/api/')) return 'api';
    return method === 'GET' || method === 'HEAD' ? 'page' : 'action';
}

/** 라우트 ID는 manifest의 템플릿만 받는다. URL·헤더·본문·실행자 식별자는 받지 않는다. */
export function observeRequest(
    input: {
        requestId: string;
        routeId: string | null;
        diagnostics?: RequestDiagnostics;
        method: string;
        isDataRequest?: boolean;
        onGuildVerified?: (guildId: string) => void;
    },
    run: () => Promise<Response>,
    write: (line: string) => void = (line) => console.info(line)
) {
    const method = requestMethod(input.method);
    const state: Observation = {
        requestId: input.requestId,
        diagnostics: input.diagnostics ?? {},
        onGuildVerified: input.onGuildVerified,
        route: input.routeId ?? 'unmatched',
        kind: requestKind(input.routeId, method, input.isDataRequest ?? false),
        method,
        status: 500,
        code: null,
        sessionMs: 0,
        accessMs: 0,
        actionPhases: {},
        db: { count: 0, totalMs: 0, maxMs: 0, waitMs: 0, slow: 0, seen: new Set() },
        upstream: {},
        write
    };
    return observations.run(state, async () => {
        const started = performance.now();
        try {
            const response = await run();
            state.status = response.status;
            return response;
        } finally {
            const durationMs = performance.now() - started;
            const failure = state.diagnostics.failure;
            const code =
                failure?.code ?? state.code ?? (state.status >= 400 ? statusCode(state.status) : null);
            try {
                recordHttpRequest({
                    route: state.route,
                    method: state.method,
                    kind: state.kind,
                    status: state.status,
                    code,
                    durationMs
                });
            } catch {}
            try {
                write(
                    JSON.stringify({
                        event: 'request',
                        requestId: state.requestId,
                        route: state.route,
                        kind: state.kind,
                        method: state.method,
                        status: state.status,
                        code,
                        action: state.diagnostics.action,
                        reason: failure?.detail?.reason,
                        durationMs: round(durationMs),
                        phases: {
                            sessionMs: round(state.sessionMs),
                            accessMs: round(state.accessMs),
                            ...state.actionPhases
                        },
                        db: {
                            count: state.db.count,
                            totalMs: round(state.db.totalMs),
                            maxMs: round(state.db.maxMs),
                            waitMs: round(state.db.waitMs),
                            slow: state.db.slow
                        },
                        upstream: Object.fromEntries(
                            Object.entries(state.upstream).map(([target, value]) => [
                                target,
                                {
                                    count: value.count,
                                    totalMs: round(value.totalMs),
                                    maxMs: round(value.maxMs)
                                }
                            ])
                        )
                    })
                );
            } catch {}
        }
    });
}
