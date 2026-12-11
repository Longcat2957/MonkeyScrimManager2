<script lang="ts">
    import { resolve } from '$app/paths';
    import { navigating, page } from '$app/state';
    import { SERVICE_NAME } from '#lib/branding.ts';
    import AuctionTeamCarousel from '#lib/components/stats/AuctionTeamCarousel.svelte';
    import PageNav from '#lib/components/common/PageNav.svelte';
    import PlayerAuctionOverview from '#lib/components/stats/PlayerAuctionOverview.svelte';
    import PlayerFace from '#lib/components/common/PlayerFace.svelte';
    import SeasonSelector from '#lib/components/common/SeasonSelector.svelte';
    import { formatSchedule } from '#lib/features/labels.ts';
    import type { PageProps } from './$types';

    let { data }: PageProps = $props();
    const points = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
    const point = (value: number) => `${points.format(value)}P`;
    const share = (price: number, budget: number) => `${points.format((100 * price) / budget)}%`;
    const receiptSize = 5;
    let receiptPage = $state(1);
    $effect(() => {
        page.params.userId;
        data.selectedSeasonId;
        receiptPage = 1;
    });
    function replay(auctionId: string, signingId?: string) {
        const query = new URLSearchParams({ auction: auctionId });
        if (data.selectedSeasonId) query.set('season', data.selectedSeasonId);
        const hash = signingId ? `#signing-${encodeURIComponent(signingId)}` : '';
        return `${resolve('/g/[guildId]/stats/auction', { guildId: page.params.guildId! })}?${query}${hash}`;
    }
</script>

<svelte:head>
    <title>{data.player.name} 경매 기록 | {SERVICE_NAME}</title>
</svelte:head>

<div class="@container grid min-w-0 gap-8" aria-busy={navigating.to?.route.id === page.route.id}>
    <header class="flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
        <div class="flex min-w-0 max-w-full items-center gap-3">
            <PlayerFace name={data.player.name} imageUrl={data.player.iconUrl} size="lg" />
            <h1 class="min-w-0 text-title font-bold wrap-anywhere">{data.player.name}의 경매 기록</h1>
        </div>
        <SeasonSelector seasons={data.seasons} selectedSeasonId={data.selectedSeasonId} />
    </header>

    <PlayerAuctionOverview
        captain={data.captain}
        captainBudget={data.captainBudget}
        prices={data.prices}
        manualCount={data.manualCount}
        freeCount={data.freeCount}
    />

    {#if data.teams.length}
        {#key JSON.stringify([page.params.userId, data.selectedSeasonId])}
            <AuctionTeamCarousel teams={data.teams} {replay} />
        {/key}
    {/if}
    {#if data.receipts.length}
        <section aria-labelledby="receipts" class="min-w-0">
            <h2 id="receipts" class="mb-3 text-lg font-bold">선수 낙찰·배정 내역</h2>
            <ol class="divide-y divide-line border-y border-line">
                {#each data.receipts.slice((receiptPage - 1) * receiptSize, receiptPage * receiptSize) as entry (entry.id)}
                    <li
                        class="grid min-w-0 gap-x-5 gap-y-1.5 py-2.5 @min-[32rem]:grid-cols-[minmax(7rem,auto)_1fr_auto] @min-[32rem]:items-baseline"
                    >
                        <strong class="text-sm tabular-nums"
                            >{entry.price === null ? '수동 배정' : point(entry.price)}</strong
                        >
                        <div class="grid min-w-0 gap-1 wrap-anywhere">
                            <p class="font-semibold">{entry.title}</p>
                            <p class="text-ui">
                                {entry.teamName}{#if entry.price !== null}
                                    · 구매자 {entry.buyer ?? '미확인'}{/if}
                            </p>
                            {#if entry.price !== null}
                                <p class="text-xs text-muted tabular-nums">
                                    시작 예산 {point(entry.budget)}{#if entry.budget > 0}의 {share(
                                            entry.price,
                                            entry.budget
                                        )}{/if}
                                </p>
                            {/if}
                            {#if entry.acquiredAt}
                                <time class="text-xs text-muted" datetime={entry.acquiredAt}
                                    >{formatSchedule(entry.acquiredAt)}</time
                                >
                            {/if}
                        </div>
                        <a
                            class="ledger-link"
                            href={replay(entry.auctionId, entry.id)}
                            aria-label={`${entry.title} 경매 리플레이`}>경매 리플레이</a
                        >
                    </li>
                {/each}
            </ol>
            <PageNav
                total={data.receipts.length}
                pageSize={receiptSize}
                current={receiptPage}
                onchange={(next) => (receiptPage = next)}
                label="선수 거래 내역 쪽 이동"
            />
        </section>
    {/if}

    {#if data.repeated.length}
        <section aria-labelledby="repeated-title" class="min-w-0">
            <h2 id="repeated-title" class="mb-2 text-base font-bold">여러 경매에서 다시 영입한 선수</h2>
            <ul class="divide-y divide-line text-ui">
                {#each data.repeated as recruit (recruit.player.id)}
                    <li class="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                        <strong class="flex min-w-0 items-center gap-2 wrap-anywhere">
                            <PlayerFace
                                name={recruit.player.name}
                                imageUrl={recruit.player.avatarUrl}
                                size="xs"
                            />
                            <span class="min-w-0">
                                {recruit.player.name}
                                <span class="text-muted">{recruit.receipts.length}회</span>
                            </span>
                        </strong>
                        {#each recruit.receipts as receipt (receipt.id)}
                            <a href={replay(receipt.auctionId, receipt.id)} class="ledger-link"
                                >{receipt.title} · {point(receipt.price)}</a
                            >
                        {/each}
                    </li>
                {/each}
            </ul>
        </section>
    {/if}
</div>

<style>
    .ledger-link {
        display: inline-block;
        width: fit-content;
        max-width: 100%;
        padding-block: 0.25rem;
        color: var(--color-nexus);
        font-size: 0.8125rem;
        font-weight: 600;
        text-decoration: underline;
        text-underline-offset: 0.2em;
        overflow-wrap: anywhere;
    }
</style>
