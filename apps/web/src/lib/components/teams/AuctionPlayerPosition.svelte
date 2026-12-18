<script lang="ts">
    import PositionIcon from '#lib/components/common/PositionIcon.svelte';
    import { auctionPosition, formatMmr, type AuctionPlayer } from '#lib/features/scrims/formation.ts';

    let { player }: { player: AuctionPlayer } = $props();
    const position = $derived(auctionPosition(player));
</script>

<span class="flex flex-wrap items-center gap-x-2 text-xs text-muted tabular-nums">
    <span class="inline-flex items-center gap-1 whitespace-nowrap">
        {#if position.lane}<PositionIcon position={position.lane} size="sm" />{/if}
        {position.label}
    </span>
    {#if position.mmr !== null}
        <span class="whitespace-nowrap">MMR {formatMmr(position.mmr)}</span>
    {/if}
</span>
