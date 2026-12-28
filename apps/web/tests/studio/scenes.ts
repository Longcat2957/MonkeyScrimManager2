import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import * as db from '../../src/lib/server/db/schema.ts';
import {
    HTTP_IDS as ids,
    createHttpFixture,
    assertAction,
    fixtureUpstreams,
    type UpstreamRule
} from '../api/support/http.ts';
import { prepareHttpAuctionFixture } from '../api/support/http-auction-fixtures.ts';
import { createHttpMatchResultFixture } from '../api/support/http-match-fixtures.ts';
import type { FixtureScope } from '../api/support/database.ts';
import type { Options } from './options.ts';

export const guild = '/g/' + ids.guild;
export const admin = guild + '/admin';
const names = [
    '달빛소나타',
    'Mango',
    '라떼두잔',
    'Orbit',
    '하늘고래',
    '마루',
    'Ari',
    'Wolfpack',
    '바람꽃',
    '하루',
    '귤한박스',
    '새벽녘',
    'Polaris',
    '소금빵',
    '오후네시',
    'MintChoco',
    '나무늘보',
    '모닥불',
    '레몬소다',
    '미리내'
];
type Person = { id: string; username: string };

function lineup(data: Options['data']): Person[] {
    return names.map((name, i) => ({
        id: i === 6 ? ids.member : String(970000000000002100n + (BigInt(i) << 22n)),
        username:
            data === 'standard'
                ? '선수 ' + String(i + 1).padStart(2, '0')
                : data === 'stress' && i === 6
                  ? '봄여름가을겨울다시돌아오는긴한글이름'
                  : data === 'stress' && i === 1
                    ? 'SuperLongSummonerNameWithoutGaps'
                    : name
    }));
}

function discord(people: Person[], guildName: string): UpstreamRule[] {
    const servers = [
        { id: ids.guild, name: guildName, icon: null },
        { id: ids.otherGuild, name: '목요 칼바람', icon: null }
    ];
    const api = 'https://discord.com/api/v10';
    const users = people.map((person) => ({
        user: { ...person, avatar: null, global_name: null, bot: false },
        nick: null,
        roles: []
    }));
    // 서버 선택 목록은 다른 서버의 소속도 동기화하므로 같은 사용자 정보를 반환한다.
    const rules: UpstreamRule[] = [
        { method: 'GET', url: api + '/users/@me/guilds?limit=200', body: servers }
    ];
    const defaults = fixtureUpstreams();
    for (const server of servers) {
        const base = api + '/guilds/' + server.id;
        const guild = defaults.find((r) => r.url === base)!;
        const members =
            server.id === ids.guild
                ? users
                : users.filter((p) =>
                      [ids.manager, ids.member, ids.serviceAdmin].some((id) => id === p.user.id)
                  );
        rules.push(
            { ...guild, body: { ...(guild.body as object), ...server } },
            { method: 'GET', url: base + '/members?limit=1000', body: members }
        );
        for (const body of members)
            rules.push({ method: 'GET', url: base + '/members/' + body.user.id, body });
    }
    return rules;
}

export async function prepare(
    scope: FixtureScope,
    handler: URL,
    options: Options,
    teamCount: 2 | 4 = options.scene === 'pinball-10' ? 2 : 4
) {
    const { scene, data } = options;
    const players = lineup(data);
    const member = players[6]!;
    const guildName = '원숭이 내전 연구소';
    const staff = [
        { id: ids.manager, username: '숲지기' },
        { id: ids.serviceAdmin, username: '운영지원' }
    ];
    const upstream = discord([...players, ...staff], guildName);
    const matchScene = ['match-result', 'bracket', 'statistics', 'player-profile', 'ranking'].includes(scene);
    const match = matchScene
        ? await createHttpMatchResultFixture(scope, upstream, {
              handler,
              gameNames: [member, ...players.filter((p) => p !== member)].map((p) => p.username.slice(0, 16))
          })
        : null;
    const f = match ?? (await createHttpFixture(scope, upstream, { handler }));
    const preferences = (people: { id: string }[]) => {
        const positions = ['top', 'jungle', 'mid', 'bot', 'support'] as const;
        return f.db.insert(db.scrimParticipantPreferences).values(
            people.map((person, i) => ({
                scrimParticipantId: person.id,
                position: positions[i % positions.length]!,
                priority: 1
            }))
        );
    };
    for (const person of [...staff, member, { id: ids.outsider, username: '방문자' }])
        await f.db.update(db.users).set({ username: person.username }).where(eq(db.users.id, person.id));
    await f.db.update(db.guilds).set({ name: guildName }).where(eq(db.guilds.id, ids.guild));
    await f.db.update(db.guilds).set({ name: '목요 칼바람' }).where(eq(db.guilds.id, ids.otherGuild));
    await f.db.update(db.mmrSeasons).set({ name: '새벽 리그' }).where(eq(db.mmrSeasons.id, f.season.id));
    const extras = players.filter((p) => p.id !== ids.member);
    await f.db.insert(db.users).values(extras);
    await f.db
        .insert(db.guildMembers)
        .values(extras.map((p) => ({ guildId: ids.guild, userId: p.id, syncedAt: new Date() })));
    let path = guild;
    let auctionPath = '';
    if (match) {
        await f.db
            .update(db.scrims)
            .set({ title: '금요일 정기 내전' })
            .where(eq(db.scrims.id, match.scrim.id));
        if (scene !== 'bracket') {
            assertAction(await match.record(), 200);
            assertAction(await match.record(2, match.file(1_900_125)), 200);
        }
        if (scene === 'bracket') path = guild + '/scrims/' + match.scrim.id + '/bracket';
        if (scene === 'match-result') path = match.path;
        if (scene === 'statistics') path = guild + '/stats';
        if (scene === 'player-profile') path = guild + '/players/' + ids.member;
    } else if (scene === 'home') path = '/';
    else if (scene === 'docs') path = '/docs';
    else if (scene.startsWith('admin-') && scene !== 'admin-motion') {
        path =
            admin +
            (scene === 'admin-members'
                ? ''
                : scene === 'admin-motion-menu'
                  ? '?q=' + encodeURIComponent(member.username)
                  : '?tab=' + scene.slice(6));
    } else if (scene === 'guild-home' || scene.startsWith('scrim-')) {
        const full = scene === 'scrim-full';
        const [scrim] = await f.db
            .insert(db.scrims)
            .values({
                guildId: ids.guild,
                mmrSeasonId: f.season.id,
                title: '금요일 밤 정기 내전',
                teamCount: 2,
                reserveCapacity: 3,
                expectedStartAt: new Date(Date.now() + 86400_000)
            })
            .returning();
        const people = await f.db
            .insert(db.scrimParticipants)
            .values(
                players
                    .filter((p) => p !== member)
                    .slice(0, full ? 11 : 7)
                    .map((p) => ({
                        scrimId: scrim!.id,
                        userId: p.id,
                        displayName: p.username
                    }))
            )
            .returning();
        await f.db.insert(db.scrimParticipantRegistrations).values(
            people.map((p, i) => ({
                scrimParticipantId: p.id,
                joinedAt: new Date(Date.now() - (people.length - i) * 1000),
                status: i < 10 ? ('selected' as const) : ('standby' as const)
            }))
        );
        await preferences(people);
        if (scene !== 'guild-home') path += '/scrims/' + scrim!.id;
    } else {
        const a = await prepareHttpAuctionFixture(f, teamCount);
        const manual = scene === 'manual-formation';
        if (manual) await preferences(a.people);
        await f.db
            .update(db.scrims)
            .set({ title: '금요일 밤 정기 내전', formationMethod: manual ? 'manual' : 'auction' })
            .where(eq(db.scrims.id, a.scrim.id));
        const live = ['auction-live', 'auction-motion', 'auction-sold', 'admin-motion'].includes(scene);
        let order = a.people.map((p) => p.id);
        if (live) {
            assertAction(await a.setup(), 200);
            assertAction(await a.action('start'), 200);
            // 실제 무작위 대기열에 같은 순서로 이름을 붙여 버전 비교 시 후보가 바뀌지 않게 한다.
            const queue = await f.db
                .select()
                .from(db.auctionQueueEntries)
                .orderBy(db.auctionQueueEntries.ordinal);
            order = [...order.slice(0, a.teams.length), ...queue.map((q) => q.scrimParticipantId)];
            assert.equal(new Set(order).size, a.people.length);
            const at = a.teams.length;
            [players[at], players[6]] = [member, players[at]!];
            if (scene === 'auction-motion')
                await f.db
                    .update(db.guildMembers)
                    .set({ auctionMotion: options.motion.id })
                    .where(
                        and(eq(db.guildMembers.userId, member.id), eq(db.guildMembers.guildId, ids.guild))
                    );
        }
        for (const [i, id] of order.entries()) {
            await f.db
                .update(db.scrimParticipantRegistrations)
                .set({ joinedAt: new Date(Date.UTC(2025, 0, 1, 0, i)) })
                .where(eq(db.scrimParticipantRegistrations.scrimParticipantId, id));
            const user = players[i]!;
            await f.db
                .update(db.scrimParticipants)
                .set({ userId: user.id, displayName: user.username })
                .where(eq(db.scrimParticipants.id, id));
        }
        auctionPath = a.path;
        path = scene.startsWith('admin-')
            ? admin + '?q=' + encodeURIComponent(member.username)
            : manual
              ? a.path.replace(/auction$/, 'manual')
              : a.path;
    }
    return { f, path, auctionPath, member, replay: match?.file };
}
export type Scenario = Awaited<ReturnType<typeof prepare>>;
