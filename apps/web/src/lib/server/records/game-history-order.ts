import { asc, desc, sql } from 'drizzle-orm';
import { games, scrimRounds, scrims } from '../db/schema.ts';

// 내전 예정 시각은 정렬에만 쓰고, 같은 내전·시각의 기록은 대진 라운드와 세트 순서로 묶는다.
export const gameHistoryOrder = [
    sql`coalesce(${games.startedAt}, ${scrims.expectedStartAt}) desc nulls last`,
    asc(games.scrimId),
    sql`${scrimRounds.roundNumber} desc nulls last`,
    asc(games.matchId),
    desc(games.gameNumber)
];
