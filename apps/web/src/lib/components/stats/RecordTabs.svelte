<script lang="ts">
    import { page } from '$app/state';

    const base = $derived(page.url.pathname.replace(/\/(?:auction\/?)?$/, ''));
    const season = $derived(page.url.searchParams.get('season'));
    const query = $derived(season ? `?${new URLSearchParams({ season })}` : '');
    const auction = $derived(page.url.pathname.replace(/\/$/, '').endsWith('/auction'));
</script>

<nav aria-label="기록 종류" class="mb-5 flex gap-6 border-b border-line">
    {#each ['게임', '경매'] as label, i (label)}
        {@const active = auction === (i === 1)}
        {@const tab = '-mb-px inline-flex min-h-11 items-center border-b-2 px-1 text-sm font-bold'}
        {#if active}
            <span aria-current="page" class="{tab} border-nexus text-ink">{label}</span>
        {:else}
            <a
                href={`${base}${i ? '/auction' : ''}${query}`}
                class="{tab} border-transparent text-muted hover:text-ink"
            >
                {label}
            </a>
        {/if}
    {/each}
</nav>
