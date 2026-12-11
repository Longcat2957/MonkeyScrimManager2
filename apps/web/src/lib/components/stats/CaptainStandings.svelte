<script lang="ts">
    import PageNav from '#lib/components/common/PageNav.svelte';
    import PlayerFace from '#lib/components/common/PlayerFace.svelte';
    import type { CaptainStanding } from '#lib/features/stats/captain-records.ts';
    import CaptainScore from './CaptainScore.svelte';

    let { captains }: { captains: CaptainStanding[] } = $props();
    const pageSize = 10;
    let requestedPage = $state(1);
    const current = $derived(Math.max(1, Math.min(requestedPage, Math.ceil(captains.length / pageSize))));
</script>

<section aria-labelledby="captain-title" class="@container min-w-0">
    <h2 id="captain-title" class="mb-3 text-lg font-bold">경매 팀장 전적</h2>
    {#if captains.length}
        <table aria-labelledby="captain-title" class="data-table border-y border-line tabular-nums">
            <thead>
                <tr>
                    <th scope="col">팀장</th>
                    <th scope="col" class="hidden @sm:table-cell">경매 진행</th>
                    <th scope="col" aria-sort="descending">시리즈 승률</th>
                    <th scope="col">세트 승률</th>
                </tr>
            </thead>
            <tbody>
                {#each captains.slice((current - 1) * pageSize, current * pageSize) as captain (captain.id)}
                    <tr>
                        <th scope="row">
                            <div class="flex items-center gap-2">
                                <span class="hidden @sm:block"
                                    ><PlayerFace
                                        name={captain.name}
                                        imageUrl={captain.avatarUrl}
                                        size="sm"
                                    /></span
                                >
                                <span class="min-w-0">
                                    <span class="block wrap-anywhere">{captain.name}</span>
                                    <span class="block text-xs font-normal text-muted @sm:hidden"
                                        >팀장 {captain.auctions}회</span
                                    >
                                </span>
                            </div>
                        </th>
                        <td class="hidden @sm:table-cell">{captain.auctions}회</td>
                        <td
                            ><CaptainScore
                                wins={captain.seriesWins}
                                losses={captain.seriesLosses}
                                primary
                            /></td
                        >
                        <td><CaptainScore wins={captain.setWins} losses={captain.setLosses} /></td>
                    </tr>
                {/each}
            </tbody>
        </table>
        <PageNav
            total={captains.length}
            {pageSize}
            {current}
            onchange={(next) => (requestedPage = next)}
            label="팀장 전적 쪽 이동"
        />
    {:else}
        <p class="text-ui text-muted">이 시즌에 확인할 수 있는 팀장 기록이 없어요.</p>
    {/if}
</section>
