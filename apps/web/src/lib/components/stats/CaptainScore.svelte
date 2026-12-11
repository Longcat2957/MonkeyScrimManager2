<script lang="ts">
    import { percent } from '#lib/features/players/format.ts';

    let { wins, losses, primary = false }: { wins: number; losses: number; primary?: boolean } = $props();
</script>

{#if wins + losses}
    <span class="inline-flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
        <span class={primary ? 'font-bold text-ink' : 'font-medium text-ink-2'}
            >{percent(wins / (wins + losses))}</span
        >
        <span class="whitespace-nowrap text-xs text-muted">{wins}승 {losses}패</span>
    </span>
{:else}
    <span class="text-xs text-muted">결과 없음</span>
{/if}
