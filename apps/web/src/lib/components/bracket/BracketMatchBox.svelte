<script lang="ts">
    import { resolve } from '$app/paths';
    import Button from '#lib/components/common/Button.svelte';
    import StatusTag from '#lib/components/common/StatusTag.svelte';
    import type { DragState } from '#lib/components/teams/drag.svelte.ts';
    import { MATCH_STATUS } from '#lib/features/labels.ts';
    import type { BracketMatch, BracketSide, BracketTeam } from '#lib/features/scrims/bracket.ts';
    import { markChange } from '#lib/ui/mark-change.svelte.ts';
    import BracketTeamContent from './BracketTeamContent.svelte';

    type Props = {
        match: BracketMatch;
        formatLabel: string;
        teams: BracketTeam[];
        guildId: string;
        // 앞 경기 이름. 승자 자리를 "준결승 A 승자"처럼 표시한다.
        labelOf: (key: string) => string;
        // 배치 자리 이름(예: 준결승 A 첫 번째 팀).
        seatLabel: (seat: string) => string;
        // 배치 중이면 자리에 팀을 놓고 빼는 조작을 보여 준다. 확정 후에는 점수와 승자를 보여 준다.
        editing: boolean;
        openingSides: boolean;
        swapOnly: boolean;
        disabled?: boolean;
        selectedId: string | null;
        drag: DragState;
        onselect: (teamId: string) => void;
        onplace: (seat: string, teamId: string | null) => void;
    };

    let {
        match,
        formatLabel,
        teams,
        guildId,
        labelOf,
        seatLabel,
        editing,
        openingSides,
        swapOnly,
        disabled = false,
        selectedId,
        drag,
        onselect,
        onplace
    }: Props = $props();

    const teamOf = (id: string | null) => teams.find((team) => team.id === id) ?? null;
    const selectedName = $derived(teamOf(selectedId)?.name ?? '');
    // 치르지 않고 취소된 경기는 점수 대신 –를 쓴다. 상태 태그는 시작 전 경기에만 생략한다.
    const scored = $derived(match.status !== 'pending' && match.status !== 'cancelled');
</script>

{#snippet seatRow(side: BracketSide, seat: string)}
    {@const team = teamOf(side.teamId)}
    {@const sideName = openingSides ? `1세트 ${seat === match.a.seat ? '블루' : '레드'}` : ''}
    {@const label = sideName ? `${match.label} ${sideName}` : seatLabel(seat)}
    {@const targeting =
        selectedId !== null &&
        selectedId !== side.teamId &&
        (!swapOnly || selectedId === match.a.teamId || selectedId === match.b.teamId)}
    {@const swap = openingSides && (selectedId === match.a.teamId || selectedId === match.b.teamId)}
    <div
        role="group"
        aria-label={label}
        class={[
            'flex min-h-20 min-w-0 items-stretch gap-1 p-1 transition-colors',
            drag.id && '[&>*]:pointer-events-none',
            drag.over === seat ? 'bg-nexus/10 ring-2 ring-nexus/40 ring-inset' : ''
        ]}
        ondragover={(event) => drag.enter(event, seat)}
        ondragleave={() => drag.leave(seat)}
        ondrop={(event) => drag.drop(event, seat)}
    >
        {#if sideName}
            <span
                class={[
                    'flex w-14 shrink-0 flex-col items-center justify-center gap-0.5 text-sm font-bold',
                    seat === match.a.seat ? 'text-team-blue' : 'text-team-red'
                ]}
            >
                <span class="text-xs font-medium text-muted">1세트</span>
                {seat === match.a.seat ? '블루' : '레드'}
            </span>
        {/if}
        {#if targeting}
            <button
                type="button"
                data-empty-seat={team ? undefined : true}
                {disabled}
                class="flex min-w-0 flex-1 items-center gap-2 rounded-(--radius-small) border border-dashed border-nexus/60 bg-nexus/5 px-2 py-2 hover:bg-nexus/10"
                onclick={() => onplace(seat, selectedId)}
            >
                {#if team}
                    <BracketTeamContent {team} action={swap ? '진영 교환' : '교체 시 목록으로'} />
                {:else}
                    <span class="flex-1 text-center text-sm font-semibold text-nexus">여기에 배치</span>
                {/if}
                <span class="sr-only">, {selectedName} 배치 위치 {label}</span>
            </button>
        {:else if team}
            <button
                type="button"
                {disabled}
                draggable={!disabled}
                aria-pressed={selectedId === team.id}
                data-bracket-team={team.id}
                data-plate={team.id}
                class={[
                    'flex min-w-0 flex-1 cursor-grab items-center rounded-(--radius-small) px-2 py-2 active:cursor-grabbing',
                    drag.id === team.id && 'opacity-50',
                    selectedId === team.id
                        ? 'bg-nexus/10 text-nexus ring-2 ring-nexus/40'
                        : 'hover:bg-surface-hover'
                ]}
                ondragstart={(event) => drag.start(event, team.id)}
                ondragend={() => drag.end()}
                onclick={() => onselect(team.id)}
            >
                <BracketTeamContent {team} />
            </button>
            {#if !swapOnly}
                <Button
                    variant="quiet"
                    size="sm"
                    class="min-h-11 min-w-11 px-2"
                    {disabled}
                    onclick={() => onplace(seat, null)}
                >
                    <svg
                        aria-hidden="true"
                        viewBox="0 0 20 20"
                        class="size-4 text-muted"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.75"><path d="m5 5 10 10M15 5 5 15" /></svg
                    >
                    <span class="sr-only">{team.name} 배치 해제</span>
                </Button>
            {/if}
        {:else}
            <span
                class="flex min-w-0 flex-1 items-center justify-center rounded-(--radius-small) border border-dashed border-line-strong text-ui text-muted"
            >
                비어 있음
            </span>
        {/if}
    </div>
{/snippet}

{#snippet resultRow(side: BracketSide, score: number, key: 'a' | 'b')}
    {@const team = teamOf(side.teamId)}
    {@const won = match.winner === key}
    <div data-plate={team?.id} class={['flex min-h-11 items-stretch gap-2 pl-3', won && 'bg-success/5']}>
        <span class="flex min-w-0 flex-1 flex-col justify-center py-2">
            {#if team && (match.status === 'pending' || match.status === 'in_progress')}
                <BracketTeamContent {team} />
            {:else}
                <span
                    class={['break-words text-sm', won ? 'font-bold' : 'font-medium', !team && 'text-muted']}
                >
                    {team?.name ?? (side.from ? `${labelOf(side.from)} 승자` : '미정')}
                </span>
            {/if}
            {#if team && side.from}<span class="text-xs text-muted">{labelOf(side.from)} 승자</span>{/if}
        </span>
        {#if won}<span class="self-center text-xs font-semibold text-success">승</span>{/if}
        <span
            class={[
                'grid w-11 shrink-0 place-items-center border-l border-line text-lg font-bold tabular-nums',
                won ? 'text-success' : 'text-muted'
            ]}>{scored ? score : '–'}</span
        >
    </div>
{/snippet}

{#snippet sideRow(side: BracketSide, score: number, key: 'a' | 'b')}
    {#if (editing || swapOnly) && side.seat}
        {@render seatRow(side, side.seat)}
    {:else if side.seat && !match.matchId && match.status === 'pending' && teamOf(side.teamId)}
        {@const sideName = openingSides ? (key === 'a' ? '1세트 블루' : '1세트 레드') : seatLabel(side.seat)}
        <div
            role="group"
            aria-label={openingSides ? `${match.label} ${sideName}` : sideName}
            data-plate={side.teamId}
            class="flex min-w-0 items-center gap-3 px-3 py-3"
        >
            {#if openingSides}
                <span
                    class={[
                        'shrink-0 text-xs font-semibold',
                        key === 'a' ? 'text-team-blue' : 'text-team-red'
                    ]}>{sideName}</span
                >
            {/if}
            <BracketTeamContent team={teamOf(side.teamId)!} />
        </div>
    {:else}
        {@render resultRow(side, score, key)}
    {/if}
{/snippet}

{#snippet matchContent(linked: boolean)}
    <header class="flex min-h-10 items-center gap-2 border-b border-line bg-surface-2 px-3 py-1">
        <h3 class="min-w-0 flex-1 text-sm font-bold">
            {match.label}
            {#if linked}<span class="sr-only"> 경기 상세</span>{/if}
            {#if formatLabel}<span class="ml-1 text-xs font-normal text-muted">{formatLabel}</span>{/if}
        </h3>
        {#if match.status !== 'pending'}<StatusTag {...MATCH_STATUS[match.status]} />{/if}
        {#if linked}
            <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                class="size-4 text-ink-2"
                fill="none"
                stroke="currentColor"
                stroke-width="1.75"
            >
                <path d="m7 4 6 6-6 6" />
            </svg>
        {/if}
    </header>
    <div
        class={[
            'grid divide-y divide-line',
            match.a.seat && !match.matchId && match.status === 'pending'
                ? match.stage === 'final' &&
                  '@min-[50rem]/bracket:grid-cols-2 @min-[50rem]/bracket:divide-x @min-[50rem]/bracket:divide-y-0'
                : '@min-[36rem]/match:grid-cols-2 @min-[36rem]/match:divide-x @min-[36rem]/match:divide-y-0'
        ]}
    >
        {@render sideRow(match.a, match.scoreA, 'a')}
        {@render sideRow(match.b, match.scoreB, 'b')}
    </div>
{/snippet}

<article
    aria-label={match.label}
    {@attach markChange(
        () => `${match.status}:${match.a.from ? match.a.teamId : ''}:${match.b.from ? match.b.teamId : ''}`
    )}
    class={[
        'metal-edge @container/match min-w-0 overflow-hidden rounded-form border bg-surface',
        match.status === 'in_progress' ? 'border-warning/60' : 'border-line'
    ]}
>
    {#if match.matchId && !editing && !swapOnly}
        <a
            data-sveltekit-preload-code="viewport"
            data-sveltekit-preload-data="tap"
            href={resolve('/g/[guildId]/matches/[matchId]', { guildId, matchId: match.matchId })}
            class="block text-ink no-underline hover:bg-surface-hover focus-visible:outline-offset-[-2px]"
        >
            {@render matchContent(true)}
        </a>
    {:else}
        {@render matchContent(false)}
    {/if}
</article>
