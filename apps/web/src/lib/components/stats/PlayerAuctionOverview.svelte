<script lang="ts">
    import type { CaptainRecord } from '#lib/features/stats/captain-records.ts';
    import type { priceSummary } from '#lib/features/stats/auction-ledger.ts';
    import { integer, percent } from '#lib/features/players/format.ts';
    import CaptainScore from './CaptainScore.svelte';

    let {
        captain,
        captainBudget,
        prices,
        manualCount,
        freeCount
    }: {
        captain: CaptainRecord | null;
        captainBudget: { budget: number; spent: number };
        prices: ReturnType<typeof priceSummary>;
        manualCount: number;
        freeCount: number;
    } = $props();
</script>

<div class="grid overflow-hidden rounded-box border border-line bg-surface @min-[42rem]:grid-cols-2">
    <section aria-labelledby="captain-overview" class="min-w-0 p-4">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="captain-overview" class="text-base font-bold">팀장 전적</h2>
            {#if captain}<span class="text-ui text-muted"
                    >경매 진행 <b class="text-ink">{captain.auctions}회</b></span
                >{/if}
        </div>
        {#if captain}
            <dl class="mt-4 grid grid-cols-2 gap-4">
                <div>
                    <dt class="text-xs text-muted">시리즈 승률</dt>
                    <dd class="mt-1 text-3xl leading-tight">
                        <CaptainScore wins={captain.seriesWins} losses={captain.seriesLosses} primary />
                    </dd>
                </div>
                <div>
                    <dt class="text-xs text-muted">세트 승률</dt>
                    <dd class="mt-1 text-xl leading-tight">
                        <CaptainScore wins={captain.setWins} losses={captain.setLosses} />
                    </dd>
                </div>
            </dl>
            {#if captainBudget.budget}
                <div class="mt-4 border-t border-line pt-3">
                    <p class="flex flex-wrap items-baseline justify-between gap-x-2 text-xs text-muted">
                        <span>시작 예산 대비 지출</span>
                        <span class="tabular-nums"
                            ><b class="text-ink">{integer(captainBudget.spent)}P</b> / {integer(
                                captainBudget.budget
                            )}P · {percent(captainBudget.spent / captainBudget.budget)}</span
                        >
                    </p>
                    <div aria-hidden="true" class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line">
                        <div
                            class="h-full bg-ink-2"
                            style:width={`${(100 * captainBudget.spent) / captainBudget.budget}%`}
                        ></div>
                    </div>
                </div>
            {/if}
        {:else}
            <p class="mt-4 text-ui text-muted">이 시즌에 팀장으로 진행한 경매가 없어요.</p>
        {/if}
    </section>
    <section
        aria-labelledby="signing-overview"
        class="min-w-0 border-t border-line bg-surface-2 p-4 @min-[42rem]:border-t-0 @min-[42rem]:border-l"
    >
        <h2 id="signing-overview" class="text-base font-bold">선수로 참여한 경매</h2>
        {#if prices}
            <dl class="mt-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 tabular-nums">
                <div>
                    <dt class="text-xs font-semibold text-ink-2">평균 낙찰가</dt>
                    <dd class="mt-1 text-3xl leading-none font-bold tracking-tight">
                        {integer(prices.average)}<span class="ml-0.5 text-base text-muted">P</span>
                    </dd>
                </div>
                <div>
                    <dt class="text-xs text-muted">최저 낙찰가</dt>
                    <dd class="mt-1 text-lg leading-none font-semibold">
                        {integer(prices.min)}<span class="ml-0.5 text-xs text-muted">P</span>
                    </dd>
                </div>
                <div>
                    <dt class="text-xs text-muted">최고 낙찰가</dt>
                    <dd class="mt-1 text-lg leading-none font-semibold">
                        {integer(prices.max)}<span class="ml-0.5 text-xs text-muted">P</span>
                    </dd>
                </div>
            </dl>
        {:else if freeCount || manualCount}
            <p class="mt-4 text-sm font-semibold">유상 낙찰 기록 없음</p>
        {:else}
            <p class="mt-4 text-ui text-muted">이 시즌에 선수로 낙찰되거나 배정된 기록이 없어요.</p>
        {/if}
        {#if prices || freeCount || manualCount}
            <dl
                class="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line pt-3 text-xs text-muted tabular-nums"
            >
                {#if prices}
                    <div class="flex gap-1">
                        <dt>유상 낙찰</dt>
                        <dd>{prices.count}회</dd>
                    </div>
                    {#if prices.count > 1}<div class="flex gap-1">
                            <dt>중앙값</dt>
                            <dd>{integer(prices.median)}P</dd>
                        </div>{/if}
                {/if}
                {#if freeCount}<div class="flex gap-1">
                        <dt>0P 낙찰</dt>
                        <dd>{freeCount}회</dd>
                    </div>{/if}
                {#if manualCount}<div class="flex gap-1">
                        <dt>수동 배정</dt>
                        <dd>{manualCount}회</dd>
                    </div>{/if}
            </dl>
        {/if}
    </section>
</div>
