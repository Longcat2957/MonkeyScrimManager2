import { resolve } from '$app/paths';
import type { GuildContext } from '#lib/features/guild/types.ts';
import type { MatchStatus } from '#lib/features/matches/types.ts';
import { formationPath, hasResult } from '#lib/features/scrims/paths.ts';
import type { ScrimContext, ScrimStatus } from '#lib/features/scrims/types.ts';

export type NavItem = {
    label: string;
    href: string;
    current: boolean;
    // 내전이 이미 지나온 단계. 단계 바가 번호 대신 체크를 그린다.
    done?: boolean;
    parent?: boolean;
    static?: boolean;
    disabled?: boolean;
    disabledReason?: string;
};

// 하위 경로까지 현재 항목으로 표시한다. exact는 홈·요약처럼 하위 메뉴가 따로 있는 항목에 쓴다.
function isCurrent(pathname: string, href: string, exact = false) {
    return exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}

// 서버 문맥이 없는 사이트 화면의 상단 바 메뉴다. 약관·개인정보·문의는 푸터가 맡는다.
export function siteNavItems(pathname: string): NavItem[] {
    return [
        { label: '이용 안내', href: resolve('/(site)/docs') },
        { label: '봇 설치', href: resolve('/(site)/discord') }
    ].map((item) => ({ ...item, current: isCurrent(pathname, item.href) }));
}

export function guildNavItems(guild: GuildContext, pathname: string, matchStatus?: MatchStatus): NavItem[] {
    const guildId = guild.id;
    const scrims = resolve('/g/[guildId]/scrims', { guildId });
    const currentPath = matchStatus && matchStatus !== 'completed' ? scrims : pathname;
    const items = [
        { label: '서버 홈', href: resolve('/g/[guildId]', { guildId }), exact: true },
        { label: '내전', href: scrims },
        { label: '경기 기록', href: resolve('/g/[guildId]/matches', { guildId }) },
        { label: '통계', href: resolve('/g/[guildId]/stats', { guildId }) },
        ...(guild.isAdmin ? [{ label: '관리', href: resolve('/g/[guildId]/admin', { guildId }) }] : [])
    ];
    return items.map(({ label, href, exact }) => ({
        label,
        href,
        current: isCurrent(currentPath, href, exact),
        // 관리 화면 안의 보기 전환과 같은 이동을 헤더에 중복하지 않는다.
        static: label === '관리' && pathname === href
    }));
}

// 내전 상태가 도달한 단계 순번. 취소·중도 종료는 어디까지 마쳤는지 단정하지 않는다.
const REACHED: Partial<Record<ScrimStatus, number>> = {
    preparing: 1,
    ready: 2,
    in_progress: 2,
    completed: 3
};

export function scrimNavItems(guildId: string, scrim: ScrimContext, pathname: string): NavItem[] {
    const params = { guildId, scrimId: scrim.id };
    const overview = resolve('/g/[guildId]/scrims/[scrimId]', params);
    const teams = formationPath(params, scrim.formationMethod);
    const finished = hasResult(scrim.status);
    const cancelled = scrim.status === 'cancelled';
    const beforeBracket = scrim.status === 'recruit' || scrim.status === 'preparing';
    const matchPage = pathname.startsWith(`${resolve('/g/[guildId]/matches', { guildId })}/`);
    const items = [
        { label: '모집·참가자', href: overview },
        { label: '팀 편성', href: teams, disabledReason: teams ? undefined : '편성 방식 미정' },
        {
            label: '대진·경기',
            href: resolve('/g/[guildId]/scrims/[scrimId]/bracket', params),
            disabledReason: cancelled
                ? '취소됨'
                : finished
                  ? '결과에서 확인'
                  : beforeBracket
                    ? '편성 확정 후'
                    : undefined,
            current: matchPage && !finished
        },
        {
            label: '결과',
            href: resolve('/g/[guildId]/scrims/[scrimId]/result', params),
            disabledReason: cancelled ? '취소됨' : finished ? undefined : '종료 후',
            current: matchPage && finished
        }
    ];
    const reached = REACHED[scrim.status] ?? 0;
    return items.map(({ label, href, disabledReason, current }, index) => {
        const active = current || (href !== null && isCurrent(pathname, href, true));
        return {
            label,
            href: href ?? overview,
            done: index < reached,
            disabled: !active && Boolean(disabledReason),
            disabledReason,
            parent: matchPage && scrim.teamCount > 2 && current,
            current: active
        };
    });
}
