export const scenarios = {
    P01: '서버 홈 → 내전',
    P02: '내전 → 모집·참가자',
    P03: '모집·참가자 → 팀 편성',
    P04: '팀 편성 → 대진',
    P05: '대진 → 경기 상세',
    P06: '경기 기록 → 경기 상세',
    P07: '경기 상세 → 개인 전적',
    P08: '개인 전적 → 서버 통계',
    P09: '서버 통계 → 홈',
    P10: '서버 전환',
    P11: '뒤로 가기',
    P12: '앞으로 가기'
};
export type Scenario = keyof typeof scenarios;
export type Profile = 'click' | 'hover' | 'mobile' | 'keyboard' | 'slow' | 'cold';
export type Motion = 'normal' | 'arrival' | 'off';
export type Transfer = {
    name: string;
    start: number;
    ms: number;
    bytes: number;
    data: boolean;
    status?: number;
    firstChunk?: number;
    end?: 'complete' | 'cancelled' | 'failed';
    destination?: boolean;
};

export function preloadState(requests: Transfer[]) {
    const hit = requests.find(
        (r) =>
            r.destination &&
            r.status === 200 &&
            r.firstChunk !== undefined &&
            r.start + r.firstChunk <= 0 &&
            r.end !== 'failed'
    );
    if (!hit) return 'none';
    if (hit.end === 'complete' && hit.start + hit.ms <= 0) return 'complete';
    return 'partial';
}

export type Phases = {
    dom: number;
    content: number;
    captures: { start: number; callback?: number }[];
};

export type Sample = {
    id: Scenario;
    profile: Profile;
    phases: Phases;
    visible: number;
    ready: number;
    settled: number;
    longTasks: number;
    heap: number;
    nodes: number;
    discord: number;
    preload: boolean;
    duplicate: number;
    requests: Transfer[];
};
export type Run = {
    revision: string;
    date: string;
    environment: {
        browser: string;
        node: string;
        platform: string;
        cpu: string;
        rounds: number;
        profiles: Profile[];
        version: number;
        motion: Motion;
    };
    samples: Sample[];
    initial: { profile: Profile; ms: number; bytes: number; cold: boolean; firstByte: number }[];
    sweep: { requests: number; bytes: number };
};
export function percentile(values: number[], p: number) {
    if (!values.length || !values.every((v) => Number.isFinite(v) && v >= 0))
        throw new Error('측정값이 비어 있거나 잘못되었습니다.');
    return values.toSorted((a, b) => a - b)[Math.ceil(p * values.length) - 1]!;
}
export const bytes = (items: Transfer[]) => items.reduce((sum, r) => sum + r.bytes, 0);
export function compare(base: Run, candidate: Run) {
    if (JSON.stringify(base.environment) !== JSON.stringify(candidate.environment))
        throw new Error('실행 환경이나 반복 횟수가 다릅니다.');
    const groups = (run: Run) => Object.groupBy(run.samples, (s) => s.profile + '/' + s.id);
    const before = groups(base);
    const after = groups(candidate);
    const keys = Object.keys(before).sort();
    if (!keys.length || keys.join() !== Object.keys(after).sort().join())
        throw new Error('시나리오가 다릅니다.');
    return keys.map((key) => {
        const a = before[key]!,
            b = after[key]!;
        if (a.length !== base.environment.rounds || b.length !== a.length)
            throw new Error('시나리오별 표본 수가 다릅니다.');
        const summary = (rows: Sample[]) => {
            const quantiles = (field: 'visible' | 'ready' | 'settled') =>
                [0.5, 0.95, 0.99].map((p) =>
                    percentile(
                        rows.map((s) => s[field]),
                        p
                    )
                );
            const phases = rows.map((s) => s.phases);
            return {
                ...(base.environment.version >= 4
                    ? {
                          dom: percentile(
                              phases.map((p) => p.dom),
                              0.95
                          ),
                          content: percentile(
                              phases.map((p) => p.content),
                              0.95
                          ),
                          recaptures: phases.filter((p) => p.captures.length > 1).length,
                          complete: rows.filter((s) => preloadState(s.requests) === 'complete').length,
                          partial: rows.filter((s) => preloadState(s.requests) === 'partial').length
                      }
                    : {}),
                visible: quantiles('visible'),
                ready: quantiles('ready'),
                settled: quantiles('settled'),
                duplicates: rows.reduce((n, s) => n + s.duplicate, 0),
                bytes: rows.reduce((n, s) => n + bytes(s.requests), 0),
                hits: rows.filter((s) => s.preload).length
            };
        };
        return { key, base: summary(a), candidate: summary(b) };
    });
}

export function evaluate(base: Run, candidate: Run) {
    const rows = compare(base, candidate);
    const profiles = candidate.environment.profiles;
    const plans = profiles.flatMap((p) => Object.keys(scenarios).map((id) => p + '/' + id));
    if (rows.length !== plans.length || rows.some((r) => !plans.includes(r.key)))
        throw new Error('필수 이동 경로가 누락되었습니다.');
    function totals(run: Run) {
        const visits = run.environment.rounds * 2;
        if (
            run.initial.length !== visits * profiles.length ||
            profiles.some((profile) => run.initial.filter((row) => row.profile === profile).length !== visits)
        )
            throw new Error('첫 방문 측정 수가 일치하지 않습니다.');
        const hits = run.samples.filter((s) => s.preload && s.profile === 'hover');
        const firstPaint = (cold: boolean) => {
            const values = run.initial.filter((s) => s.cold === cold).map((s) => s.ms);
            return values.length ? percentile(values, 0.95) : null;
        };
        return {
            visible: percentile(
                run.samples.map((s) => s.visible),
                0.95
            ),
            ready: percentile(
                run.samples.map((s) => s.ready),
                0.95
            ),
            settled: percentile(
                run.samples.map((s) => s.settled),
                0.95
            ),
            cold: firstPaint(true),
            warm: firstPaint(false),
            first: percentile(
                run.initial.map((s) => s.ms),
                0.95
            ),
            bytes:
                run.samples.reduce((n, s) => n + bytes(s.requests), run.sweep.bytes) +
                run.initial.reduce((n, s) => n + s.bytes, 0),
            hit: hits.length
                ? percentile(
                      hits.map((s) => s.visible),
                      0.95
                  )
                : null,
            duplicates: run.samples.reduce((n, s) => n + s.duplicate, 0),
            discord: run.samples.reduce((n, s) => n + s.discord, 0),
            tasks: run.samples.reduce((n, s) => n + s.longTasks, 0)
        };
    }
    const a = totals(base),
        b = totals(candidate);
    const checks = [
        { label: '표시 p95 40% 단축', pass: b.visible <= a.visible * 0.6 },
        { label: '조작 가능 p95 40% 단축', pass: b.ready <= a.ready * 0.6 },
        { label: '첫 콘텐츠 표시 p95 증가 5% 이내', pass: b.first <= a.first * 1.05 },
        { label: '전송량 증가 10% 이내', pass: b.bytes <= a.bytes * 1.1 },
        { label: '중복 데이터 요청 없음', pass: b.duplicates === 0 }
    ];
    if (candidate.environment.profiles.includes('hover'))
        checks.push({
            label: '호버 사전 로딩 완료 시 표시 p95 100ms 이내',
            pass: b.hit !== null && b.hit <= 100
        });
    return { a, b, rows, checks };
}
