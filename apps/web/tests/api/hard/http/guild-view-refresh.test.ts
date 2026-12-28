import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq } from 'drizzle-orm';
import * as schema from '../../../../src/lib/server/db/schema.ts';
import { createHttpFixture, HTTP_IDS, type UpstreamRule } from '../../support/http.ts';

type Fixture = Awaited<ReturnType<typeof createHttpFixture>>;
type DataNode = { type: string; data?: unknown[]; uses?: { url?: number } };
const guildPath = '/g/' + HTTP_IDS.guild;
const memberUrl = 'https://discord.com/api/v10/guilds/' + HTTP_IDS.guild + '/members/';

async function createScrim(f: Fixture) {
    const [scrim] = await f.db
        .insert(schema.scrims)
        .values({ guildId: HTTP_IDS.guild, title: '권한 갱신 내전', mmrSeasonId: f.season.id })
        .returning();
    return guildPath + '/scrims/' + scrim!.id;
}

function memberWhere(userId: string) {
    return and(eq(schema.guildMembers.guildId, HTTP_IDS.guild), eq(schema.guildMembers.userId, userId));
}

async function expire(f: Fixture, userId = HTTP_IDS.manager) {
    await f.db
        .update(schema.guildMembers)
        .set({ syncedAt: new Date(Date.now() - 61_000) })
        .where(memberWhere(userId));
}

function discordCalls(f: Fixture) {
    return f.upstreamCalls.filter((path) => path.startsWith('https://discord.com/'));
}

// 사이트 화면은 서버 목록을 읽지 않으므로 레일 셸의 내 정보로 목록 캐시를 채운다.
async function warmGuildList(f: Fixture, cookie: string) {
    const response = await f.request('/me', { headers: { cookie } });
    assert.equal(response.status, 200);
    await response.text();
    f.upstreamCalls.length = 0;
}

async function readData(f: Fixture, path: string, invalidated: string, cookie?: string) {
    const response = await f.request(path + '/__data.json?x-sveltekit-invalidated=' + invalidated, {
        headers: cookie ? { cookie } : {}
    });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { type: string; nodes: DataNode[] };
    assert.equal(payload.type, 'data');
    return payload.nodes;
}

// 노드 순서: 루트, /g, /g/[guildId], 내전 layout, 페이지.
/** SvelteKit data 응답의 참조 배열에서 해당 load가 반환한 문맥의 권한만 읽는다. */
function permission(node: DataNode | undefined, context: 'guild' | 'scrim') {
    assert.equal(node?.type, 'data');
    const values = node!.data!;
    const root = values[0] as Record<string, number>;
    const record = values[root[context]!] as Record<string, number>;
    return values[record[context === 'guild' ? 'isAdmin' : 'canManage']!];
}

test('관리 화면은 소속 만료와 상위 레이아웃 재사용에 관계없이 요청마다 한 번씩 실시간 검증한다', async (t) => {
    const f = await createHttpFixture(t);
    const { cookie } = await f.session(HTTP_IDS.manager);
    await warmGuildList(f, cookie);
    const path = guildPath + '/admin';
    const expected = [memberUrl + HTTP_IDS.manager, 'https://discord.com/api/v10/guilds/' + HTTP_IDS.guild];
    await expire(f);
    const nodes = await readData(f, path, '1111', cookie);
    assert.equal(permission(nodes[2], 'guild'), true);
    assert.equal(nodes.at(-1)?.type, 'data');
    assert.deepEqual(discordCalls(f), expected);

    f.upstreamCalls.length = 0;
    const repeated = await readData(f, path, '0001', cookie);
    assert.equal(repeated[2]?.type, 'skip');
    assert.equal(repeated.at(-1)?.type, 'data');
    assert.deepEqual(discordCalls(f), expected);
});

test('Discord 연동 탭은 실행자와 서버만 재사용하고 봇과 게시 채널을 별도로 확인한다', async (t) => {
    const f = await createHttpFixture(t);
    const { cookie } = await f.session(HTTP_IDS.manager);
    await warmGuildList(f, cookie);
    const response = await f.request(guildPath + '/admin?tab=discord', { headers: { cookie } });
    assert.equal(response.status, 200);
    await response.text();
    const guild = 'https://discord.com/api/v10/guilds/' + HTTP_IDS.guild;
    assert.deepEqual(
        discordCalls(f).sort(),
        [
            memberUrl + HTTP_IDS.manager,
            guild,
            guild + '/roles',
            guild + '/channels',
            'https://discord.com/api/v10/users/@me',
            memberUrl + HTTP_IDS.bot
        ].sort()
    );
});

test('관리 화면은 서버 선택 목록보다 본문을 먼저 보내고 같은 서버만 소속 확인을 재사용한다', async (t) => {
    const f = await createHttpFixture(t, [
        {
            method: 'GET',
            url: 'https://discord.com/api/v10/users/@me/guilds?limit=200',
            body: [HTTP_IDS.guild, HTTP_IDS.otherGuild].map((id) => ({
                id,
                name: 'HTTP 검증 서버',
                icon: null
            })),
            delayMs: 550
        }
    ]);
    const { cookie } = await f.session(HTTP_IDS.manager);
    const response = await f.request(guildPath + '/admin/__data.json', { headers: { cookie } });
    assert.equal(response.status, 200);
    const other = 'https://discord.com/api/v10/guilds/' + HTTP_IDS.otherGuild;
    assert.ok(!discordCalls(f).includes(other));
    const lines = (await response.text())
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    assert.match(JSON.stringify(lines[0].nodes[0]), /pendingGuilds/);
    assert.equal(lines[0].nodes.at(-1).type, 'data');
    assert.ok(
        lines.some((line) => line.type === 'chunk' && JSON.stringify(line).includes(HTTP_IDS.otherGuild))
    );
    assert.deepEqual(
        discordCalls(f).sort(),
        [
            memberUrl + HTTP_IDS.manager,
            'https://discord.com/api/v10/guilds/' + HTTP_IDS.guild,
            'https://discord.com/api/v10/users/@me/guilds',
            other + '/members/' + HTTP_IDS.manager,
            other
        ].sort()
    );
});

test('HTTP: 61초 지난 운영 권한은 공개 GET과 상위 layout 재사용 이동 전에 갱신된다', async (t) => {
    const f = await createHttpFixture(t);
    const path = await createScrim(f);
    const { cookie } = await f.session(HTTP_IDS.manager);
    await warmGuildList(f, cookie);
    await expire(f);
    const response = await f.request(path, { headers: { cookie } });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /운영 메뉴/);
    assert.deepEqual(discordCalls(f), [
        memberUrl + HTTP_IDS.manager,
        'https://discord.com/api/v10/guilds/' + HTTP_IDS.guild
    ]);

    await expire(f);
    // 루트·서버 layout을 재사용하는 요청에서도 내전 조회보다 먼저 권한을 갱신한다.
    const reused = await readData(f, path, '00011', cookie);
    assert.equal(reused[0]?.type, 'skip');
    assert.equal(reused[1]?.type, 'skip');
    assert.equal(reused[2]?.type, 'skip');
    assert.equal(permission(reused[3], 'scrim'), true);
    assert.equal(permission(reused[4], 'scrim'), true);
    const refreshed = await f.db.query.guildMembers.findFirst({ where: memberWhere(HTTP_IDS.manager) });
    assert.ok(refreshed?.syncedAt && Date.now() - refreshed.syncedAt.getTime() < 60_000);
    assert.equal(discordCalls(f).length, 4);

    const current = await readData(f, path, '01111', cookie);
    assert.equal(permission(current[2], 'guild'), true);
    assert.equal(permission(current[3], 'scrim'), true);
    assert.equal(current[2]?.uses?.url, 1);
    assert.equal(current[3]?.uses?.url, 1);
    assert.equal(discordCalls(f).length, 4, '갱신 직후 다시 읽을 때 Discord를 중복 조회하지 않는다.');
});

test('HTTP: 운영 권한 회수는 내부 이동의 서버·내전·페이지 문맥에 함께 반영된다', async (t) => {
    const f = await createHttpFixture(t);
    const path = await createScrim(f);
    const { cookie } = await f.session(HTTP_IDS.member);
    await warmGuildList(f, cookie);
    await f.db
        .update(schema.guildMembers)
        .set({ manageGuild: true, isAdmin: true })
        .where(memberWhere(HTTP_IDS.member));
    const initial = await readData(f, path, '01111', cookie);
    assert.equal(permission(initial[2], 'guild'), true);
    assert.equal(permission(initial[3], 'scrim'), true);
    await expire(f, HTTP_IDS.member);

    const revoked = await readData(f, path, '01111', cookie);
    assert.equal(permission(revoked[2], 'guild'), false);
    assert.equal(permission(revoked[3], 'scrim'), false);
    assert.equal(permission(revoked[4], 'scrim'), false);
    const membership = await f.db.query.guildMembers.findFirst({ where: memberWhere(HTTP_IDS.member) });
    assert.equal(membership?.manageGuild, false);
    assert.equal(membership?.isAdmin, false);
    assert.ok(membership?.syncedAt && Date.now() - membership.syncedAt.getTime() < 60_000);
    assert.equal(discordCalls(f).length, 2);
});

test('HTTP: 탈퇴한 운영자의 공개 열람은 유지하고 소속과 운영 권한을 제거한다', async (t) => {
    const f = await createHttpFixture(t, [
        { method: 'GET', url: memberUrl + HTTP_IDS.manager, status: 404, body: {} }
    ]);
    const path = await createScrim(f);
    const { cookie } = await f.session(HTTP_IDS.manager);
    await warmGuildList(f, cookie);
    // 이전 방문 이후 탈퇴했지만 아직 서버에 남아 있는 소속 캐시를 재현한다.
    await f.db.insert(schema.guildMembers).values({
        guildId: HTTP_IDS.guild,
        userId: HTTP_IDS.manager,
        manageGuild: true,
        isAdmin: true,
        roleIds: [],
        syncedAt: new Date(Date.now() - 61_000)
    });
    const nodes = await readData(f, path, '01111', cookie);
    assert.equal(permission(nodes[2], 'guild'), false);
    assert.equal(permission(nodes[3], 'scrim'), false);
    assert.equal(permission(nodes[4], 'scrim'), false);
    assert.equal(
        await f.db.query.guildMembers.findFirst({ where: memberWhere(HTTP_IDS.manager) }),
        undefined
    );
    const response = await f.request(path, { headers: { cookie } });
    assert.equal(response.status, 200);
    assert.doesNotMatch(await response.text(), /운영 메뉴/);
    assert.deepEqual(discordCalls(f), [memberUrl + HTTP_IDS.manager]);
});

test('HTTP: Discord 503이면 공개 HTML과 내부 이동은 200이며 만료된 권한은 비활성이다', async (t) => {
    const outage: UpstreamRule = { method: 'GET', url: memberUrl + HTTP_IDS.manager, status: 503, body: {} };
    const f = await createHttpFixture(t, [outage]);
    const path = await createScrim(f);
    const { cookie } = await f.session(HTTP_IDS.manager);
    await expire(f);
    const response = await f.request(path, { headers: { cookie } });
    assert.equal(response.status, 200);
    assert.doesNotMatch(await response.text(), /운영 메뉴/);
    const nodes = await readData(f, path, '01111', cookie);
    assert.equal(permission(nodes[2], 'guild'), false);
    assert.equal(permission(nodes[3], 'scrim'), false);
    assert.equal(permission(nodes[4], 'scrim'), false);
    const membership = await f.db.query.guildMembers.findFirst({ where: memberWhere(HTTP_IDS.manager) });
    assert.ok(membership?.syncedAt && Date.now() - membership.syncedAt.getTime() > 60_000);
    assert.ok(discordCalls(f).includes(memberUrl + HTTP_IDS.manager));
});

test('HTTP: 비로그인 사용자는 공개 열람과 내부 이동 중 Discord를 조회하지 않는다', async (t) => {
    const f = await createHttpFixture(t);
    const path = await createScrim(f);
    await expire(f);
    const response = await f.request(path);
    assert.equal(response.status, 200);
    assert.doesNotMatch(await response.text(), /운영 메뉴/);
    const nodes = await readData(f, path, '01111');
    assert.equal(permission(nodes[2], 'guild'), false);
    assert.equal(permission(nodes[3], 'scrim'), false);
    assert.equal(permission(nodes[4], 'scrim'), false);
    assert.deepEqual(discordCalls(f), []);
});

test('동시에 들어오는 만료된 서버 조회끼리만 Discord 갱신을 공유한다', async (t) => {
    const member = memberUrl + HTTP_IDS.manager;
    const f = await createHttpFixture(t, [
        {
            method: 'GET',
            url: member,
            body: {
                user: { id: HTTP_IDS.manager, username: '운영자', global_name: null, avatar: null },
                roles: []
            },
            delayMs: 180
        }
    ]);
    const { cookie } = await f.session(HTTP_IDS.manager);
    await warmGuildList(f, cookie);
    await expire(f);
    const responses = await Promise.all(
        ['/scrims', '/matches', '/stats'].map((path) => f.request(guildPath + path, { headers: { cookie } }))
    );
    for (const response of responses) {
        assert.equal(response.status, 200);
        await response.text();
    }
    assert.equal(discordCalls(f).filter((call) => call === member).length, 1);
    await expire(f);
    await (await f.request(guildPath + '/scrims', { headers: { cookie } })).text();
    assert.equal(discordCalls(f).filter((call) => call === member).length, 2);
});

test('권한을 확인한 내부 이동은 느린 Discord 서버 선택 목록보다 본문을 먼저 전송한다', async (t) => {
    const f = await createHttpFixture(t, [
        {
            method: 'GET',
            url: 'https://discord.com/api/v10/users/@me/guilds?limit=200',
            body: [{ id: HTTP_IDS.guild, name: 'HTTP 검증 서버', icon: null }],
            delayMs: 550
        }
    ]);
    const { cookie } = await f.session(HTTP_IDS.member);
    const response = await f.request(guildPath + '/matches/__data.json', { headers: { cookie } });
    assert.equal(response.status, 200);
    // 전체 응답을 버퍼링했다면 목록 조회 다음 단계인 소속 확인까지 이미 시작됐을 것이다.
    assert.ok(!discordCalls(f).includes(memberUrl + HTTP_IDS.member));
    const lines = (await response.text())
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    assert.equal(lines[0].type, 'data');
    assert.equal(lines[0].nodes.at(-1).type, 'data');
    assert.match(JSON.stringify(lines[0].nodes[0]), /pendingGuilds/);
    assert.ok(lines.some((row) => row.type === 'chunk' && JSON.stringify(row).includes(HTTP_IDS.guild)));
    assert.ok(discordCalls(f).includes(memberUrl + HTTP_IDS.member));
    // 선택 목록을 실제로 필요로 하는 화면은 완성된 목록과 서버 이동 정책을 유지한다.
    const next = await f.request('/servers', { headers: { cookie } });
    assert.equal(next.status, 303);
    assert.equal(next.headers.get('location'), guildPath);
    assert.equal(discordCalls(f).filter((call) => call.includes('/users/@me/guilds')).length, 1);
});
