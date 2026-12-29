<script lang="ts">
    import PositionIcon from '#lib/components/common/PositionIcon.svelte';
    import type { LolPosition } from '#lib/features/guild/types.ts';
    import { POSITIONS } from '#lib/features/labels.ts';

    // 전체 선택은 포지션 무관이며, 일부만 고르면 신청 순서의 첫 포지션을 강조한다.
    let { positions, compact = false }: { positions: LolPosition[]; compact?: boolean } = $props();

    const text = (key: LolPosition) => POSITIONS.find((position) => position.key === key)?.text ?? key;
</script>

<span class="inline-flex flex-wrap items-center gap-1">
    {#if positions.length === POSITIONS.length}
        <span
            class="rounded-(--radius-small) border border-line bg-surface-hover px-1.5 py-0.5 text-xs leading-none text-muted"
        >
            포지션 무관
        </span>
    {:else}
        {#each positions as position, index (position)}
            {@const label = index === 0 ? `주 포지션: ${text(position)}` : text(position)}
            <span
                title={label}
                class={compact
                    ? ['inline-flex', index === 0 && 'rounded-xs outline outline-offset-1 outline-role-gold']
                    : [
                          'inline-flex min-h-6 items-center gap-1 whitespace-nowrap rounded-small border bg-surface-2 pr-2 pl-1.5 text-xs leading-tight font-semibold',
                          index === 0 ? 'border-role-gold text-ink' : 'border-line text-ink-2'
                      ]}
            >
                <PositionIcon {position} size="sm" />
                {#if compact}
                    <span class="sr-only">{label}</span>
                {:else}
                    {#if index === 0}<span class="sr-only">주 포지션: </span>{/if}{text(position)}
                {/if}
            </span>
        {/each}
    {/if}
</span>
