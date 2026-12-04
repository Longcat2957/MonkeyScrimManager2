import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Collection, Events, GatewayDispatchEvents } from 'discord.js';
import type { Client } from 'discord.js';
import type { BotGuildSyncInput } from '../../../shared/bot-api.js';
import { BotApiError } from '../src/api/client.ts';
import { attachGuildSynchronization, GuildSynchronizer } from '../src/gateway/sync.ts';
import { GUILD, USER } from './fixtures.ts';

const OTHER_USER = '970000000000000012';
const OTHER_GUILD = '970000000000000002';

function gateway(t: TestContext, guilds: { id: string; available: boolean; shardId: number }[] = []) {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] });
    const client = Object.assign(new EventEmitter(), {
        guilds: { cache: new Collection(guilds.map((guild) => [guild.id, guild])) },
        user: { id: '970000000000000099' },
        ws: new EventEmitter()
    });
    const sync = t.mock.fn(async (_guild: string, _input: BotGuildSyncInput) => ({ ok: true as const }));
    const knownMembers = t.mock.fn(async (_guild: string, _after?: string) => ({
        memberIds: [] as string[],
        nextCursor: null as string | null
    }));
    const reconcile = t.mock.fn(async () => ({ ok: true as const }));
    const synchronizer = new GuildSynchronizer({ sync, knownMembers, reconcile });
    t.after(() => synchronizer.stop());
    attachGuildSynchronization(client as unknown as Client, synchronizer);
    const tick = async (ms = 500) => {
        t.mock.timers.tick(ms);
        await new Promise<void>((resolve) => setImmediate(resolve));
    };
    return { client, sync, knownMembers, reconcile, tick };
}

test('멤버 변경은 해당 사용자만, 역할·채널 변경은 해당 서버만 동기화한다', async (t) => {
    const { client, sync, knownMembers, tick } = gateway(t);
    await tick();
    const guild = { id: GUILD };
    client.emit(Events.GuildRoleUpdate, {}, { guild });
    client.emit(Events.ChannelUpdate, {}, { guild });
    const member = { guild_id: GUILD, user: { id: USER } };
    client.ws.emit(GatewayDispatchEvents.GuildMemberAdd, member);
    client.ws.emit(GatewayDispatchEvents.GuildMemberUpdate, member);
    client.ws.emit(GatewayDispatchEvents.GuildMemberRemove, member);
    await tick();
    assert.deepEqual(
        sync.mock.calls.map((call) => call.arguments),
        [
            [GUILD, { state: 'available' }],
            [GUILD, { state: 'available', memberId: USER, memberRemoved: true }]
        ]
    );
    assert.equal(knownMembers.mock.callCount(), 0);
    client.ws.emit(GatewayDispatchEvents.GuildMemberUpdate, {
        guild_id: GUILD,
        user: { id: OTHER_USER, bot: true }
    });
    client.ws.emit(GatewayDispatchEvents.GuildMemberUpdate, {
        guild_id: GUILD,
        user: { ...client.user, bot: true }
    });
    await tick();
    assert.deepEqual(
        sync.mock.calls.slice(2).map((call) => call.arguments),
        [[GUILD, { state: 'available' }]]
    );
    assert.equal(knownMembers.mock.callCount(), 0);
});

test('시작 시 등록 멤버를 페이지별로 복구하고 유휴 시간과 정상 세션 재개에는 전체 조회를 반복하지 않는다', async (t) => {
    const { client, sync, knownMembers, reconcile, tick } = gateway(t, [
        { id: GUILD, shardId: 0, available: true }
    ]);
    knownMembers.mock.mockImplementation((_guild, after) =>
        Promise.resolve(
            after ? { memberIds: [OTHER_USER], nextCursor: null } : { memberIds: [USER], nextCursor: USER }
        )
    );
    client.emit(Events.ChannelCreate, { guild: { id: GUILD } });
    await tick();
    assert.deepEqual(
        knownMembers.mock.calls.map((call) => call.arguments),
        [
            [GUILD, undefined],
            [GUILD, USER]
        ]
    );
    await tick();
    assert.deepEqual(
        sync.mock.calls.map((call) => call.arguments[1].memberId ?? 'guild'),
        ['guild', USER, OTHER_USER]
    );
    await tick(10 * 60_000);
    assert.equal(sync.mock.callCount(), 3);
    client.ws.emit(GatewayDispatchEvents.GuildMemberUpdate, { guild_id: GUILD, user: { id: USER } });
    client.emit(Events.ShardResume, 0, 1);
    await tick();
    assert.deepEqual(
        sync.mock.calls.slice(3).map((call) => call.arguments),
        [[GUILD, { state: 'available', memberId: USER }]]
    );
    assert.equal(knownMembers.mock.callCount(), 2);
    assert.equal(reconcile.mock.callCount(), 1);
});

test('세션을 새로 수립한 샤드와 다시 사용 가능해진 서버만 멤버를 재확인한다', async (t) => {
    const guilds = [
        { id: GUILD, shardId: 0, available: true },
        { id: OTHER_GUILD, shardId: 1, available: true },
        { id: '970000000000000003', shardId: 1, available: false }
    ];
    const { client, knownMembers, reconcile, tick } = gateway(t, guilds);
    await tick();
    knownMembers.mock.resetCalls();
    client.emit(Events.ShardReady, 1);
    await tick();
    assert.deepEqual(
        knownMembers.mock.calls.map((call) => call.arguments[0]),
        [OTHER_GUILD]
    );
    client.emit(Events.GuildAvailable, guilds[2]);
    await tick();
    assert.deepEqual(
        knownMembers.mock.calls.map((call) => call.arguments[0]),
        [OTHER_GUILD, guilds[2]!.id]
    );
    assert.equal(reconcile.mock.callCount(), 2);
});

test('같은 묶음 처리 중 서버에서 퇴장하면 대기 중인 복구를 취소하고 봇의 서버 목록으로 확인한다', async (t) => {
    const { client, sync, knownMembers, reconcile, tick } = gateway(t, [
        { id: GUILD, shardId: 0, available: true }
    ]);
    reconcile.mock.mockImplementationOnce(async () => {
        client.emit(Events.GuildUnavailable, { id: GUILD, available: false });
        client.emit(Events.GuildDelete, { id: GUILD, available: false });
        return { ok: true };
    });
    await tick();
    assert.equal(reconcile.mock.callCount(), 2);
    assert.equal(sync.mock.callCount(), 0);
    assert.equal(knownMembers.mock.callCount(), 0);
});

test('목록 복구 중 서버가 중단되면 이미 예약한 멤버와 뒤늦게 도착한 페이지를 건너뛴다', async (t) => {
    const { client, sync, knownMembers, tick } = gateway(t, [{ id: GUILD, shardId: 0, available: true }]);
    knownMembers.mock.mockImplementation(async (_guild, after) => {
        if (!after) return { memberIds: [USER], nextCursor: USER };
        client.emit(Events.GuildUnavailable, { id: GUILD });
        return { memberIds: [OTHER_USER], nextCursor: null };
    });
    await tick();
    await tick(10_000);
    assert.equal(knownMembers.mock.callCount(), 2);
    assert.deepEqual(
        sync.mock.calls.map((call) => call.arguments),
        [[GUILD, { state: 'available' }]]
    );
});

test('API 일시 장애가 길어져도 실패한 변경만 재시도하고 성공하면 멈춘다', async (t) => {
    const { client, sync, knownMembers, tick } = gateway(t);
    await tick();
    const member = { guild_id: GUILD, user: { id: USER } };
    client.ws.emit(GatewayDispatchEvents.GuildMemberUpdate, member);
    let failures = 4;
    sync.mock.mockImplementation(async () => {
        if (failures-- > 0) throw new BotApiError(503, 'API_UNAVAILABLE', '연결 실패');
        return { ok: true };
    });
    await tick();
    for (const delay of [5000, 10_000, 20_000]) await tick(delay);
    assert.equal(sync.mock.callCount(), 4);
    client.emit(Events.ChannelCreate, { guild: { id: OTHER_GUILD } });
    await tick();
    assert.deepEqual(sync.mock.calls[4]!.arguments, [OTHER_GUILD, { state: 'available' }]);
    await tick(40_000);
    await tick(10 * 60_000);
    assert.equal(sync.mock.callCount(), 6);
    assert.deepEqual(sync.mock.calls[5]!.arguments, [GUILD, { state: 'available', memberId: USER }]);
    assert.equal(knownMembers.mock.callCount(), 0);
});
