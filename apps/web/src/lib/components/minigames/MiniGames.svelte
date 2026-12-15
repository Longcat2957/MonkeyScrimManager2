<script lang="ts">
    import SelectionTabs from '#lib/components/common/SelectionTabs.svelte';
    import CoinTossGame from './CoinTossGame.svelte';
    import LadderGame from './LadderGame.svelte';
    import RouletteGame from './RouletteGame.svelte';

    let active = $state(0);
    const games = [CoinTossGame, LadderGame, RouletteGame];
    const labels = ['코인토스', '사다리', '룰렛'];
</script>

{#snippet icon(index: number)}
    <svg
        aria-hidden="true"
        class="size-4 shrink-0"
        viewBox="0 0 20 20"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        fill="none"
    >
        {#if index === 0}
            <ellipse cx="9" cy="10" rx="6.5" ry="8" />
            <path d="M9 2h2a6.5 8 0 0 1 0 16H9M7 7v6m4-6v6m-4-3h4" />
        {:else if index === 1}
            <path d="M3 2v16m7-16v16m7-16v16M3 5h7m0 5h7M3 15h7" />
        {:else}
            <circle cx="10" cy="10" r="8" />
            <circle cx="10" cy="10" r="1.8" />
            <path d="M10 2v6m0 4v6M3 6l5.4 3m3.2 2L17 14M3 14l5.4-3m3.2-2L17 6" />
        {/if}
    </svg>
{/snippet}

<SelectionTabs {labels} bind:active {icon} stretch />
{#each games as Game, index (Game)}
    <section
        hidden={active !== index}
        aria-label={labels[index]}
        class="mt-4 [@media(max-height:40rem)]:mt-2"
    >
        <Game />
    </section>
{/each}
