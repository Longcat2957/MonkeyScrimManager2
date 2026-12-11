<script lang="ts">
    import CaptainScore from '#lib/components/stats/CaptainScore.svelte';
    import type { CaptainRecord } from '#lib/features/stats/captain-records.ts';

    let { record, identifiable }: { record?: CaptainRecord; identifiable: boolean } = $props();
</script>

<section aria-label="역대 팀장 전적" class="border-t border-line pt-3">
    <h4 class="mb-2 text-ui font-semibold text-ink">역대 팀장 전적</h4>
    {#if record}
        <div class="grid gap-2 pb-2 text-ui tabular-nums">
            <p class="flex justify-between gap-2 text-muted">
                경매 진행 <strong class="text-ink">{record.auctions}회</strong>
            </p>
            {#if record.setWins + record.setLosses}
                <div>
                    <div class="flex flex-wrap items-baseline justify-between gap-x-2">
                        <span>시리즈 승률</span><CaptainScore
                            wins={record.seriesWins}
                            losses={record.seriesLosses}
                            primary
                        />
                    </div>
                    {#if record.seriesWins + record.seriesLosses}
                        <div aria-hidden="true" class="mt-1.5 h-1 overflow-hidden rounded-full bg-line">
                            <div
                                class="h-full bg-ink-2"
                                style:width={`${(100 * record.seriesWins) / (record.seriesWins + record.seriesLosses)}%`}
                            ></div>
                        </div>
                    {/if}
                </div>
                <p class="flex flex-wrap items-baseline justify-between gap-x-2 text-muted">
                    세트 승률 <CaptainScore wins={record.setWins} losses={record.setLosses} />
                </p>
            {:else}
                <p class="text-muted">경기 결과 없음</p>
            {/if}
        </div>
    {:else}
        <p class="pb-2 text-ui text-muted">{identifiable ? '팀장 이력 없음' : '팀장 이력 확인 불가'}</p>
    {/if}
</section>
