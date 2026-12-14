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
    // 현재 서버의 소속을 이미 확인했다면 본문은 다른 서버의 Discord 응답을 기다릴 필요가 없다.
    // 직접 방문과 /servers 리다이렉트에는 기존처럼 완성된 목록을 전달한다.
    const stream =
        isDataRequest &&
        params.guildId &&
        locals.verifiedGuildId === params.guildId &&
        !route.id?.endsWith('/admin') &&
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
