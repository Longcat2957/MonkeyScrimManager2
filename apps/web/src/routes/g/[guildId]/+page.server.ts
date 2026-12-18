import { dev } from '$app/env';
import { error, fail } from '@sveltejs/kit';
import { LAST_GUILD_COOKIE, lastGuildCookieOptions } from '#lib/server/auth/cookies.ts';
import { requireGuildView } from '#lib/server/guild/access.ts';
import { observeActions } from '#lib/server/operations/context.ts';
import type { GuildRanking, NextScrim } from '#lib/features/guild/types.ts';
import { groupSeasonTitles } from '#lib/features/players/achievements.ts';
import { mapSection } from '#lib/features/section.ts';
import { observedSection as toSection } from '#lib/server/operations/section.ts';
import { listMockRecentMatches } from '#lib/mocks/matches.ts';
import { mockSeasonTitles } from '#lib/mocks/players.ts';
import { findMockNextScrim, listMockActiveScrims } from '#lib/mocks/scrims.ts';
import { findMockGuild } from '#lib/mocks/session.ts';
import { getDb } from '#lib/server/db/index.ts';
import { listMatches } from '#lib/server/matches/queries.ts';
import { findNextScrim, listActiveScrims } from '#lib/server/scrims/queries.ts';
import { getSeasonLeaders } from '#lib/server/records/queries.ts';
import { randomChampionSplash } from '#lib/server/ddragon/champions.ts';
import {
    getRankingPage,
    latestDataDragonVersion,
    POSITION_KEYS,
    RANKING_PAGE_SIZE
} from '#lib/server/guild/ranking.ts';
import { queryGuildRanking } from '#lib/server/guild/ranking-queries.ts';
import { getRecordSeasons, mockRecordSeasons } from '#lib/server/records/seasons.ts';
import type { RecordSeasonSelection } from '#lib/features/seasons.ts';
import { routeError } from '#lib/server/http.ts';
import type { Actions, PageServerLoad } from './$types';

const RECENT_MATCH_LIMIT = 5;

// 포지션마다 순위 첫 쪽을 받는다. 시즌이 없으면 null이다.
async function loadMockRanking(
    guildId: string,
    userId: string | null,
    seasonId: string | null
): Promise<GuildRanking | null> {
    const pages = await Promise.all(
        POSITION_KEYS.map((position) => getRankingPage(guildId, position, { offset: 0, userId, seasonId }))
    );
    if (pages.some((page) => !page)) return null;
    return {
        seasonName: pages[0]!.seasonName,
        positions: Object.fromEntries(
            POSITION_KEYS.map((position, index) => [position, pages[index]!.page])
        ) as GuildRanking['positions']
    };
}

export const load: PageServerLoad = async ({ parent, params, url, depends, locals }) => {
    const { guild, user } = await parent();
    if (!guild) error(404, '서버를 찾을 수 없습니다.');
    depends('app:guild-home');

    // 개발 모드에서 ?preview=error로 한 영역의 조회 실패를 재현한다.
    const preview = dev ? url.searchParams.get('preview') : null;
    const version = latestDataDragonVersion();
    const mock = dev && Boolean(findMockGuild(params.guildId));
    let seasonSelection: RecordSeasonSelection;
    try {
        seasonSelection = mock
            ? mockRecordSeasons(url.searchParams.get('season'))
            : await getRecordSeasons(getDb(), locals.actor, params.guildId, url.searchParams.get('season'));
    } catch (cause) {
        routeError(cause);
    }

    // 각 조회 영역은 독립적으로 실패를 표시하며, 일반 서버에 목 기록을 섞지 않는다.
    const active = mock ? null : listActiveScrims(getDb(), locals.actor, params.guildId);
    const userId = user?.userId ?? null;
    const seasonId = seasonSelection.selectedSeasonId;
    const [next, activeScrims, recentMatches, ranking, achievements] = await Promise.allSettled([
        active ? active.then(findNextScrim) : findMockNextScrim(params.guildId),
        active ?? listMockActiveScrims(params.guildId),
        mock
            ? listMockRecentMatches(params.guildId, { fail: preview === 'error', limit: RECENT_MATCH_LIMIT })
            : listMatches(getDb(), locals.actor, params.guildId, {
                  page: 1,
                  pageSize: RECENT_MATCH_LIMIT
              }).then((result) => result.matches),
        mock
            ? loadMockRanking(params.guildId, userId, seasonId)
            : queryGuildRanking(getDb(), null, params.guildId, {
                  offset: 0,
                  limit: RANKING_PAGE_SIZE,
                  userId,
                  seasonId
              }),
        mock
            ? groupSeasonTitles(mockSeasonTitles(params.guildId))
            : getSeasonLeaders(getDb(), locals.actor, params.guildId, seasonId).then(groupSeasonTitles)
    ]);

    const nextScrim: NextScrim | null =
        next.status === 'fulfilled' && next.value
            ? { ...next.value, artUrl: await randomChampionSplash(await version) }
            : null;

    return {
        ...seasonSelection,
        guild,
        nextScrim,
        // 맨 위 카드에 보인 내전은 목록에서 빼서 같은 대상으로 가는 링크가 두 번 나오지 않게 한다.
        activeScrims: mapSection(toSection(activeScrims, 'guild-home/active-scrims'), (items) =>
            items.filter((scrim) => scrim.id !== nextScrim?.scrim.id)
        ),
        recentMatches: toSection(recentMatches, 'guild-home/recent-matches'),
        ranking: toSection(ranking, 'guild-home/ranking'),
        achievements: toSection(achievements, 'guild-home/season-titles')
    };
};

// 서버 전환이 확정된 뒤에만 브라우저에서 읽을 수 없는 최근 방문 쿠키를 갱신한다.
const pageActions: Actions = {
    remember: async ({ params, locals, cookies }) => {
        if (!locals.actor) return fail(401);
        try {
            const guild = await requireGuildView(locals.actor, params.guildId);
            if (cookies.get(LAST_GUILD_COOKIE) !== guild.id)
                cookies.set(LAST_GUILD_COOKIE, guild.id, lastGuildCookieOptions);
            return { ok: true };
        } catch (cause) {
            routeError(cause);
        }
    }
};
export const actions: Actions = observeActions(pageActions);
