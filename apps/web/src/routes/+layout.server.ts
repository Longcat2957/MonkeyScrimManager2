import { dev } from '$app/env';
import { findMockGuild, mockGuilds, mockUser } from '#lib/mocks/session.ts';
import { hasFreshGuildList, listAccessibleGuilds } from '#lib/server/guild/queries.ts';
import { DiscordError } from '#lib/server/discord/client.ts';
import { DomainError } from '#lib/server/errors.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals, params, route, url, setHeaders, isDataRequest }) => {
    if (route.id === '/(site)') setHeaders({ 'Cache-Control': 'private, no-store' });
    // 사이트 화면은 서버 목록을 쓰지 않는다. 서버 진입(/servers)과 레일 화면만 조회한다.
    const needsGuilds = !route.id?.startsWith('/(site)') || route.id === '/(site)/servers';
    // 개발 바로가기의 명시적 샘플 경로만 목 화면을 제공한다. 실제 조회 실패를 목으로 대체하지 않는다.
    const mockPreview =
        dev && (Boolean(findMockGuild(params.guildId ?? '')) || url.searchParams.get('mock') === '1');
    if (mockPreview)
        return {
            user: mockUser,
            guilds: mockGuilds,
            authenticated: Boolean(locals.actor),
            mockPreview,
            guildListError: null
        };
    const base = {
        user: locals.user,
        authenticated: Boolean(locals.actor),
        mockPreview,
        guilds: [] as typeof mockGuilds,
        guildListError: null
    };
    const actor = locals.actor;
    if (!actor || !needsGuilds) return base;
    // 관리 화면은 탭과 레이아웃에서 현재 서버를 실시간으로 확인하므로 목록과 병렬로 불러온다.
    const stream =
        params.guildId &&
        (route.id === '/g/[guildId]/admin' || (isDataRequest && locals.verifiedGuildId === params.guildId)) &&
        !hasFreshGuildList(actor);
    const menu = listAccessibleGuilds(actor)
        .then((guilds) => ({ guilds, guildListError: null }))
        .catch((cause: unknown) => {
            if (cause instanceof DiscordError || cause instanceof DomainError)
                return { guilds: [], guildListError: cause.message };
            if (!stream) throw cause;
            return { guilds: [], guildListError: '서버 목록을 불러오지 못했어요' };
        });
    if (stream) return { ...base, pendingGuilds: menu };
    return { ...base, ...(await menu) };
};
