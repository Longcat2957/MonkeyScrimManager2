<script lang="ts">
    import PlayerFace from '#lib/components/common/PlayerFace.svelte';
    import type { BracketTeam } from '#lib/features/scrims/bracket.ts';

    let { team, action }: { team: BracketTeam; action?: string } = $props();
</script>

<span class="@container/roster flex min-w-0 flex-1 items-center gap-3 text-left">
    <span class="flex min-w-0 flex-1 flex-col gap-1">
        <span class="flex flex-wrap items-baseline justify-between gap-x-2">
            <span class="text-sm font-bold wrap-anywhere">{team.name}</span>
            {#if action}<span class="text-xs font-semibold text-nexus">{action}</span>{/if}
        </span>
        {#if team.members.length}
            <span class="flex flex-wrap gap-x-2 text-ui leading-5 text-ink-2">
                {#each team.members as member (member.id)}
                    <span class="min-w-0 wrap-anywhere">{member.displayName}</span>
                {/each}
            </span>
        {/if}
    </span>
    <span aria-hidden="true" class="hidden shrink-0 -space-x-2 @min-[25rem]/roster:flex">
        {#each team.members as member (member.id)}
            <PlayerFace name={member.displayName} imageUrl={member.iconUrl} size="sm" />
        {/each}
    </span>
</span>
