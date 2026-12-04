import { Events, GatewayDispatchEvents } from 'discord.js';
import type { Client, GatewayGuildMemberRemoveDispatchData } from 'discord.js';
import type { BotGuildSyncInput } from '../../../../shared/bot-api.js';
import type { BotApi } from '../api/client.js';
import { BotApiError, errorCode } from '../api/client.js';

type SyncJob = { attempts: number; retryAt?: number } & (
    | { kind: 'reconcile' }
    | { kind: 'sync'; guildId: string; input: BotGuildSyncInput; recoverMembers: boolean }
);

/** 같은 길드·멤버의 연속 이벤트는 합치고 실행 중에는 다음 변경을 한 번 더 확인한다. */
export class GuildSynchronizer {
    private readonly pending = new Map<string, SyncJob>();
    private readonly running = new Set<Promise<void>>();
    private timer: ReturnType<typeof setTimeout> | null = null;
    private timerAt = 0;
    private stopped = false;
    constructor(private readonly api: Pick<BotApi, 'sync' | 'knownMembers' | 'reconcile'>) {}

    reconcile(guildIds: readonly string[]) {
        if (this.stopped) return;
        this.pending.set('reconcile', { kind: 'reconcile', attempts: 0 });
        for (const guildId of guildIds) this.recoverGuild(guildId);
        this.arm(500);
    }

    recoverGuild(guildId: string) {
        this.schedule(guildId, { state: 'available' }, true);
    }

    private guildUnavailable(guildId: string) {
        const guild = this.pending.get(guildId + ':guild');
        return guild?.kind === 'sync' && guild.input.state !== 'available';
    }

    private async queueKnownMembers(guildId: string) {
        let after: string | undefined;
        const seen = new Set<string>();
        while (!this.stopped && !this.guildUnavailable(guildId)) {
            const page = await this.api.knownMembers(guildId, after);
            if (this.guildUnavailable(guildId)) return;
            for (const memberId of page.memberIds) this.schedule(guildId, { state: 'available', memberId });
            if (!page.nextCursor) return;
            if (seen.has(page.nextCursor)) throw new Error('멤버 동기화 페이지가 반복됩니다.');
            seen.add(page.nextCursor);
            after = page.nextCursor;
        }
    }

    schedule(guildId: string, input: BotGuildSyncInput, recoverMembers = false) {
        if (this.stopped) return;
        if (input.memberId && this.guildUnavailable(guildId)) return;
        if (input.state !== 'available') {
            for (const [key, job] of this.pending) {
                if (job.kind === 'sync' && job.guildId === guildId && job.input.memberId)
                    this.pending.delete(key);
            }
        }
        const key = guildId + ':' + (input.memberId ?? 'guild');
        const previous = this.pending.get(key);
        this.pending.set(key, {
            kind: 'sync',
            guildId,
            input,
            recoverMembers:
                input.state === 'available' &&
                (recoverMembers || (previous?.kind === 'sync' && previous.recoverMembers)),
            attempts: 0
        });
        this.arm(500);
    }

    private arm(delay: number) {
        const at = Date.now() + delay;
        if (this.stopped || (this.timer && this.timerAt <= at)) return;
        if (this.timer) clearTimeout(this.timer);
        this.timerAt = at;
        this.timer = setTimeout(() => {
            this.timer = null;
            void this.flush();
        }, delay);
    }

    private async flush() {
        if (this.running.size || this.stopped) {
            this.arm(1000);
            return;
        }
        const work = (async () => {
            // 짧은 동기화 묶음으로 제한해 권한 확인 REST 요청이 한꺼번에 몰리지 않게 한다.
            const now = Date.now();
            const batch = [...this.pending].filter(([, entry]) => (entry.retryAt ?? 0) <= now).slice(0, 10);
            for (const [key] of batch) {
                if (this.stopped) break;
                const entry = this.pending.get(key);
                if (!entry) continue;
                this.pending.delete(key);
                try {
                    // 탈퇴한 길드는 개별 조회 권한도 사라질 수 있어 봇이 속한 길드 목록으로 확인한다.
                    if (entry.kind === 'reconcile' || entry.input.state === 'removed') {
                        await this.api.reconcile();
                    } else if (entry.input.state === 'available') {
                        await this.api.sync(entry.guildId, entry.input);
                        if (entry.recoverMembers) await this.queueKnownMembers(entry.guildId);
                    }
                } catch (error) {
                    console.error('Discord 상태 동기화 실패:', errorCode(error));
                    const newer = this.pending.get(key);
                    if (entry.kind === 'sync' && this.guildUnavailable(entry.guildId)) continue;
                    if (
                        entry.kind === 'sync' &&
                        entry.recoverMembers &&
                        newer?.kind === 'sync' &&
                        newer.input.state === 'available'
                    )
                        newer.recoverMembers = true;
                    const temporary =
                        error instanceof BotApiError && (error.status === 429 || error.status >= 500);
                    if (!this.stopped && !newer && (temporary || entry.attempts < 3)) {
                        const backoff = Math.min(300_000, 5000 * 2 ** entry.attempts);
                        this.pending.set(key, {
                            ...entry,
                            attempts: entry.attempts + 1,
                            retryAt: Date.now() + backoff
                        });
                    }
                }
            }
        })();
        this.running.add(work);
        try {
            await work;
        } finally {
            this.running.delete(work);
            if (this.pending.size) {
                let earliest = Infinity;
                for (const entry of this.pending.values()) earliest = Math.min(earliest, entry.retryAt ?? 0);
                this.arm(Math.max(5000, earliest - Date.now()));
            }
        }
    }

    async stop() {
        this.stopped = true;
        if (this.timer) clearTimeout(this.timer);
        this.pending.clear();
        await Promise.allSettled(this.running);
    }
}

export function attachGuildSynchronization(client: Client, synchronizer: GuildSynchronizer) {
    // 최초 연결과 세션을 새로 수립한 샤드만 복구한다. 정상 재개 시에는 Discord가 변경을 재전송한다.
    const reconcile = (shardId?: number) => {
        const available = client.guilds.cache.filter(
            (guild) => guild.available && (shardId === undefined || guild.shardId === shardId)
        );
        synchronizer.reconcile([...available.keys()]);
    };
    reconcile();
    client.on(Events.ShardReady, reconcile);
    client.on(Events.GuildCreate, (guild) => synchronizer.recoverGuild(guild.id));
    client.on(Events.GuildAvailable, (guild) => synchronizer.recoverGuild(guild.id));
    client.on(Events.GuildUnavailable, (guild) => synchronizer.schedule(guild.id, { state: 'unavailable' }));
    // discord.js는 일시 장애를 GuildUnavailable로 분리한다. 이전에 unavailable이었던 길드도 실제 퇴장 시 제거한다.
    client.on(Events.GuildDelete, (guild) => synchronizer.schedule(guild.id, { state: 'removed' }));
    client.on(Events.GuildUpdate, (_old, guild) => synchronizer.schedule(guild.id, { state: 'available' }));
    client.on(Events.GuildRoleCreate, (role) => synchronizer.schedule(role.guild.id, { state: 'available' }));
    client.on(Events.GuildRoleUpdate, (_old, role) =>
        synchronizer.schedule(role.guild.id, { state: 'available' })
    );
    client.on(Events.GuildRoleDelete, (role) => synchronizer.schedule(role.guild.id, { state: 'available' }));
    for (const event of [Events.ChannelCreate, Events.ChannelDelete] as const)
        client.on(event, (channel) => {
            if ('guild' in channel) synchronizer.schedule(channel.guild.id, { state: 'available' });
        });
    client.on(Events.ChannelUpdate, (_old, channel) => {
        if ('guild' in channel) synchronizer.schedule(channel.guild.id, { state: 'available' });
    });
    // 캐시에 없는 멤버의 탈퇴와 세션 재개 중 재전송된 변경도 원본 Gateway 이벤트에서 받는다.
    for (const event of [
        GatewayDispatchEvents.GuildMemberAdd,
        GatewayDispatchEvents.GuildMemberUpdate,
        GatewayDispatchEvents.GuildMemberRemove
    ] as const) {
        client.ws.on(event, ({ guild_id, user }: GatewayGuildMemberRemoveDispatchData) => {
            if (user.id === client.user?.id) {
                if (event === GatewayDispatchEvents.GuildMemberUpdate)
                    synchronizer.schedule(guild_id, { state: 'available' });
            } else if (!user.bot) {
                synchronizer.schedule(guild_id, {
                    state: 'available',
                    memberId: user.id,
                    ...(event === GatewayDispatchEvents.GuildMemberRemove ? { memberRemoved: true } : {})
                });
            }
        });
    }
}
