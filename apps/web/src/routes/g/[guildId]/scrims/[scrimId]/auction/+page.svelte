<script lang="ts">
    import { flushSync, untrack } from 'svelte';
    import Button from '#lib/components/common/Button.svelte';
    import { invalidateAll } from '$app/navigation';
    import { page } from '$app/state';
    import { SERVICE_NAME } from '#lib/branding.ts';
    import SectionState from '#lib/components/common/SectionState.svelte';
    import AuctionDraftBoard from '#lib/components/teams/AuctionDraftBoard.svelte';
    import AuctionSetupBoard from '#lib/components/teams/AuctionSetupBoard.svelte';
    import ScrimSummary from '#lib/components/scrims/ScrimSummary.svelte';
    import { auctionContextKey, type AuctionLiveSnapshot } from '#lib/features/scrims/auction-live.ts';
    import { carry } from '#lib/ui/carry.ts';
    import type { PageProps } from './$types';

    let { data }: PageProps = $props();
    let snapshot = $state<AuctionLiveSnapshot | null>(null);
    let refreshing = $state(false);
    let refreshError = $state('');
    let refresh = async () => {};
    let refreshEpoch = $state(0);
    let automatic = $state(true);
    let toggleAutomatic = () => {};
    const viewing = $derived(!data.can.manage);
    const latest = $derived(snapshot ? snapshot.auction : data.auction);
    // 화면에 그린 경매. 같은 내전이 준비에서 진행으로 넘어갈 때만 팀 판과 팀장 말을 이어 준다.
    let auction = $state.raw(untrack(() => latest));
    let shownScrim = untrack(() => data.scrim.id);
    let seenEpoch = untrack(() => refreshEpoch);
    let opening = $state(false);

    $effect.pre(() => {
        const next = latest;
        const scrimId = data.scrim.id;
        const epoch = refreshEpoch;
        untrack(() => {
            // 자동 갱신을 멈췄다가 받은 변화는 방금 일어난 장면처럼 재생하지 않는다.
            const resumed = epoch !== seenEpoch;
            seenEpoch = epoch;
            if (next === auction) return;
            const starting =
                !resumed &&
                scrimId === shownScrim &&
                auction?.status === 'setup' &&
                next?.status === 'in_progress';
            shownScrim = scrimId;
            const show = () => {
                opening = starting;
                auction = latest;
            };
            if (!starting || !carry(['plate', 'token'], () => flushSync(show))) show();
        });
    });

    $effect(() => {
        const initial = data;
        const url = page.url.pathname;
        snapshot = null;
        refreshError = '';
        refreshing = false;
        if (
            (initial.can.manage && !initial.auction?.openProfile?.riot?.pending) ||
            initial.scrim.status !== 'preparing' ||
            !initial.auction ||
            !['setup', 'in_progress'].includes(initial.auction.status)
        )
            return;

        let stopped = false;
        let resuming = false;
        let request: AbortController | null = null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let failures = 0;
        const visible = () => document.visibilityState === 'visible' && navigator.onLine;
        const schedule = () => {
            clearTimeout(timer);
            if (!stopped && visible() && untrack(() => automatic))
                timer = setTimeout(() => void update(), Math.min(30_000, 5_000 * 2 ** failures));
        };
        async function update(manual = false) {
            if (stopped || request || (!manual && (!visible() || !automatic))) return;
            clearTimeout(timer);
            const controller = new AbortController();
            let timedOut = false;
            const timeout = setTimeout(() => {
                timedOut = true;
                controller.abort();
            }, 15_000);
            request = controller;
            if (manual) refreshing = true;
            try {
                const response = await fetch(`${url}/live`, { signal: controller.signal, cache: 'no-store' });
                if (!response.ok) throw new Error('경매 조회 실패');
                const next: AuctionLiveSnapshot = await response.json();
                if (stopped || controller.signal.aborted || page.url.pathname !== url) return;
                if (!next.scrim || next.scrim.id !== initial.scrim.id || !('auction' in next))
                    throw new Error('경매 응답 불일치');
                if (initial.can.manage) {
                    const current = initial.auction;
                    const lot = next.auction;
                    if (!lot || lot.openLotId !== current?.openLotId || !current?.openProfile) {
                        stopped = true;
                        return;
                    }
                    // 운영자의 입찰·팀 상태는 건드리지 않고 같은 후보의 외부 전적만 교체한다.
                    const riot = lot.openProfile?.riot ?? null;
                    snapshot = {
                        scrim: initial.scrim,
                        auction: {
                            ...current,
                            openProfile: lot.openProfile ? { ...current.openProfile, riot } : null
                        }
                    };
                    failures = 0;
                    if (!riot?.pending) stopped = true;
                    return;
                }
                // 단계·설정·권한이 달라지면 기존 상위 load도 다시 읽는다. 경매 진행만 바뀌면 열린 상세와 초점을 보존한다.
                if (auctionContextKey(next.scrim) !== auctionContextKey(initial.scrim)) {
                    stopped = true;
                    await invalidateAll();
                    return;
                }
                if (resuming) refreshEpoch++;
                resuming = false;
                snapshot = next;
                refreshError = '';
                failures = 0;
                if (!next.auction || !['setup', 'in_progress'].includes(next.auction.status)) stopped = true;
            } catch {
                if (!stopped && (!controller.signal.aborted || timedOut)) {
                    failures = Math.min(3, failures + 1);
                    if (!initial.can.manage)
                        refreshError =
                            '진행 상황을 갱신하지 못했어요. 마지막으로 확인한 내용을 표시하고 있어요.';
                }
            } finally {
                clearTimeout(timeout);
                if (request === controller) {
                    request = null;
                    refreshing = false;
                }
                schedule();
            }
        }
        // 자동 갱신을 멈춘 동안의 변화는 수동 갱신으로 받아도 방금 일어난 장면처럼 재생하지 않는다.
        refresh = () => {
            if (!automatic) resuming = true;
            return update(true);
        };
        toggleAutomatic = () => {
            automatic = !automatic;
            clearTimeout(timer);
            if (automatic && visible()) {
                resuming = true;
                void update();
            } else request?.abort();
        };
        function resume() {
            clearTimeout(timer);
            if (stopped) return;
            resuming = true;
            if (!visible()) request?.abort();
            else void update();
        }
        document.addEventListener('visibilitychange', resume);
        window.addEventListener('online', resume);
        window.addEventListener('offline', resume);
        schedule();
        return () => {
            stopped = true;
            clearTimeout(timer);
            request?.abort();
            request = null;
            document.removeEventListener('visibilitychange', resume);
            window.removeEventListener('online', resume);
            window.removeEventListener('offline', resume);
        };
    });
</script>

<svelte:head>
    <title>{data.scrim.title} · 경매 | {SERVICE_NAME}</title>
</svelte:head>

<ScrimSummary scrim={data.scrim} />

{#snippet refreshAction()}
    {#if viewing && data.scrim.status === 'preparing' && auction && ['setup', 'in_progress'].includes(auction.status)}
        <Button variant="quiet" class="px-2 text-ui" disabled={refreshing} onclick={() => toggleAutomatic()}
            >{automatic ? '자동 갱신 끄기' : '자동 갱신 켜기'}</Button
        >
        <Button variant="quiet" class="px-2 text-ui" disabled={refreshing} onclick={() => refresh()}
            >새로고침</Button
        >
    {/if}
{/snippet}

<div data-scrim-board data-auction-board>
    {#if refreshError}<p role="status" class="mb-3 text-sm text-muted">{refreshError}</p>{/if}

    {#if !auction}
        <section aria-labelledby="auction-board" class="flex flex-col gap-2">
            <h2 id="auction-board" class="page-head border-b border-line pb-2 text-base font-bold">경매</h2>
            <SectionState state="empty" message="모집이 마감되면 선발된 참가자로 경매를 준비할 수 있어요" />
        </section>
    {:else if auction.status === 'setup'}
        <AuctionSetupBoard
            contextKey={data.scrim.id}
            teams={auction.teams}
            players={auction.players}
            captainRecords={auction.captainRecords}
            editable={data.can.manage}
            {refreshAction}
        />
    {:else}
        <AuctionDraftBoard
            {opening}
            {refreshEpoch}
            {auction}
            manager={data.can.manage}
            {refreshAction}
            {refreshing}
        />
    {/if}
</div>
