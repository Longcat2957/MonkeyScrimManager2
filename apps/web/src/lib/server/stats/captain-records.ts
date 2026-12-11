import { sql } from 'drizzle-orm';
import type { CaptainRecord } from '../../features/stats/captain-records.ts';
import type { Transaction } from '../db/types.ts';

type Scope = { seasonId: string; userIds?: string[] } | { seasonId?: never; userIds: string[] };

export function captainRecordQuery(guildId: string, scope: Scope) {
    return sql`
        with captains as (
            select p.user_id, a.id as auction_id, s.id as scrim_id, t.team_id
            from scrims s
            join auctions a on a.scrim_id = s.id and a.status = 'completed'
            join auction_teams t on t.auction_id = a.id
            join scrim_teams st on st.id = t.team_id and st.is_active
            join scrim_participants p on p.id = t.captain_participant_id
            where s.guild_id = ${guildId} and s.formation_method = 'auction' and s.status <> 'cancelled'
              and p.user_id is not null
              ${scope.seasonId ? sql`and s.mmr_season_id = ${scope.seasonId}` : sql``}
              ${scope.userIds ? sql`and p.user_id = any(${sql.param(scope.userIds)}::text[])` : sql``}
        ), scores as (
            -- 두 팀장이 모두 대상이어도 각 세트는 경기 점수에 한 번만 더한다.
            select m.id, m.team_a_id, m.team_b_id, m.winner_team_id, m.status, m.best_of / 2 + 1 as needed,
                   bool_and(r.rofl_metadata_id is not null) as verified,
                   count(r.rofl_metadata_id) filter (where (g.winner_side = 'blue') = (g.blue_team_slot = 'a')) as a_wins,
                   count(r.rofl_metadata_id) filter (where (g.winner_side = 'blue') <> (g.blue_team_slot = 'a')) as b_wins
            from matches m
            join games g on g.match_id = m.id and g.status = 'completed'
            left join rofl_game_data_v1 r on r.rofl_metadata_id = g.rofl_metadata_id and r.result_status = 'consistent'
            where m.status <> 'cancelled' and exists (
                select 1 from captains c where c.scrim_id = m.scrim_id and c.team_id in (m.team_a_id, m.team_b_id)
            )
            group by m.id
        ), team_results as (
            -- 중도 종료와 일부 ROFL 누락은 시리즈 승패만 비워 두고 검증된 세트는 유지한다.
            select team_id, wins, losses,
                   case when status = 'completed' and verified and
                       ((winner_team_id = team_a_id and a_wins = needed and b_wins < needed) or
                        (winner_team_id = team_b_id and b_wins = needed and a_wins < needed))
                   then winner_team_id = team_id end as series_win
            from scores
            cross join lateral (values (team_a_id, a_wins, b_wins), (team_b_id, b_wins, a_wins)) team(team_id, wins, losses)
        )
        select c.user_id as "userId", count(distinct c.auction_id)::int as auctions,
               count(*) filter (where r.series_win)::int as "seriesWins",
               count(*) filter (where not r.series_win)::int as "seriesLosses",
               coalesce(sum(r.wins), 0)::int as "setWins", coalesce(sum(r.losses), 0)::int as "setLosses"
        from captains c left join team_results r on r.team_id = c.team_id
        group by c.user_id
    `;
}

export async function readCaptainRecords(tx: Transaction, guildId: string, scope: Scope) {
    if (scope.userIds?.length === 0) return new Map<string, CaptainRecord>();
    const result = await tx.execute<CaptainRecord & { userId: string }>(captainRecordQuery(guildId, scope));
    return new Map(result.rows.map(({ userId, ...record }) => [userId, record]));
}
