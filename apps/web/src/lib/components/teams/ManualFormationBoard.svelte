<script lang="ts">
    import { tick } from 'svelte';
    import Button from '#lib/components/common/Button.svelte';
    import Spinner from '#lib/components/common/Spinner.svelte';
    import StatusTag from '#lib/components/common/StatusTag.svelte';
    import PositionChips from '#lib/components/scrims/PositionChips.svelte';
    import { toast } from '#lib/ui/toast.ts';
    import BracketFormatControl from '#lib/components/bracket/BracketFormatControl.svelte';
    import type { BestOf } from '#lib/features/scrims/bracket.ts';
    import {
        moveAssignment,
        occupantOf,
        type Assignments,
        type FormationPlayer,
        type FormationTeam,
        type PairRecord,
        type SlotKey
    } from '#lib/features/scrims/formation.ts';
    import { postAction } from '#lib/ui/actions.ts';
    import { confirm } from '#lib/ui/confirm.ts';
    import { flashChange } from '#lib/ui/mark-change.svelte.ts';
    import { desktop } from '#lib/ui/viewport.svelte.ts';
    import ChangeMethodButton from './ChangeMethodButton.svelte';
    import { DragState } from './drag.svelte.ts';
    import FormationHeadToHead from './FormationHeadToHead.svelte';
    import FormationPool from './FormationPool.svelte';
    import FormationSynergyRail from './FormationSynergyRail.svelte';
    import FormationTeamCard from './FormationTeamCard.svelte';

    type Props = {
        teams: FormationTeam[];
        players: FormationPlayer[];
        assignments: Assignments;
        confirmed: boolean;
        editable: boolean;
        pairs: Record<string, PairRecord>;
    };

    let { teams, players, assignments, confirmed, editable, pairs }: Props = $props();

    let board: HTMLElement | undefined;
    let selectedId = $state<string | null>(null);
    // 서버 응답 전에 화면을 먼저 바꾸는 낙관적 배정이다. 응답이 모두 끝나면 서버 값으로 돌아간다.
    let optimistic = $state<Assignments | null>(null);
    let pending = $state(0);
    let busy = $state(false);
    let details = $state(false);
    let bestOf = $state<BestOf>(3);
    let selectionHeight = $state(0);
    let queue: { participantId: string; slot: SlotKey | null }[] = [];
    let processing = false;

    // 끌어 놓기: 자리에 놓으면 배치·교환, 미배정 목록에 놓으면 배정 해제다.
    const drag = new DragState({
        enabled: () => editable && !busy,
        accepts: (id, target) => target !== 'pool' || Boolean(current[id]),
        ondrop: (id, target) => move(id, target === 'pool' ? null : (target as SlotKey))
    });

    const current = $derived(optimistic ?? assignments);
    const unassigned = $derived(players.filter((player) => !current[player.participantId]));
    const placed = $derived(players.length - unassigned.length);
    const showPool = $derived(!confirmed && (editable || unassigned.length > 0));
    const selected = $derived(players.find((player) => player.participantId === selectedId));
    const confirmBlocked = $derived(unassigned.length ? '모든 참가자를 배치해야 확정할 수 있어요' : null);

    function select(participantId: string) {
        if (!editable || busy) return;
        selectedId = selectedId === participantId ? null : participantId;
    }

    async function highlightMove(participantId: string, displacedId: string | null) {
        await tick();
        for (const id of [participantId, displacedId]) {
            if (!id) continue;
            const destination = board?.querySelector<HTMLElement>(
                `[data-formation-player="${CSS.escape(id)}"]`
            );
            if (destination) flashChange(destination);
        }
    }

    async function move(participantId: string, slot: SlotKey | null) {
        if (!editable || busy) return;
        selectedId = null;
        const previous = current[participantId] ?? null;
        const displaced = slot && previous !== slot ? occupantOf(current, slot) : null;
        optimistic = moveAssignment(current, participantId, slot);
        // 저장 여부가 아니라 낙관적으로 바뀐 도착 위치만 표시한다.
        if (previous !== slot) void highlightMove(participantId, displaced);
        queue.push({ participantId, slot });
        pending++;
        if (processing) return;
        processing = true;
        try {
            while (queue.length) {
                const next = queue[0]!;
                const message = await postAction('move', {
                    participantId: next.participantId,
                    slot: next.slot ?? ''
                });
                await tick();
                queue.shift();
                pending--;
                if (message) {
                    toast.error(message);
                    break;
                }
                optimistic = queue.length
                    ? queue.reduce(
                          (value, item) => moveAssignment(value, item.participantId, item.slot),
                          assignments
                      )
                    : null;
            }
        } finally {
            queue = [];
            pending = 0;
            optimistic = null;
            processing = false;
        }
    }

    async function run(name: 'reset' | 'confirm') {
        if (busy || pending) return;
        busy = true;
        try {
            const message = await postAction(
                name,
                name === 'confirm' && teams.length === 2 ? { bestOf: String(bestOf) } : {}
            );
            if (message) toast.error(message);
        } finally {
            busy = false;
        }
    }

    async function reset() {
        if (await confirm('배정된 모든 참가자를 미배정으로 되돌릴까요?', '배정 초기화')) await run('reset');
    }

    async function confirmFormation() {
        if (await confirm('지금 배치한 팀과 포지션을 확정하고 대진으로 이동할까요?', '편성 확정'))
            await run('confirm');
    }

    async function cancelSelection() {
        const source = board?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
        selectedId = null;
        await tick();
        source?.focus();
    }

    function onkeydown(event: KeyboardEvent) {
        if (
            event.key === 'Escape' &&
            selectedId &&
            !drag.id &&
            !busy &&
            !document.querySelector('dialog[open]')
        ) {
            void cancelSelection();
        }
    }
</script>

<svelte:window {onkeydown} />

<!--
    엔트리 편성 작업판: 도구 줄 → 미배정 목록 → 팀 열(1px 경계로 붙음).
	참가자를 끌어 자리에 놓거나 누른 뒤 자리를 누르면 배치되고, 자리에 사람이 있으면 서로 바뀐다.
-->
<section
    bind:this={board}
    aria-labelledby="manual-formation"
    aria-busy={pending > 0 || busy}
    class="panel manual-board @container w-full min-w-0 overflow-clip"
    style:--selection-height={`${selectedId ? selectionHeight : 0}px`}
>
    <!-- 도구 줄 -->
    {#if editable && selected}
        <!-- 선택한 참가자와 배치 안내는 스크롤 중에도 유지한다. -->
        <header
            bind:clientHeight={selectionHeight}
            class="panel-bar sticky top-(--app-header-height) z-20 flex-nowrap gap-2 border-nexus bg-selected text-ui"
        >
            <h2 id="manual-formation" class="sr-only">수동 편성</h2>
            <p class="min-w-0 flex-1 leading-4" aria-live="polite">
                <span class="flex items-center gap-2">
                    <strong class="truncate">{selected.displayName}</strong>
                    <span class="shrink-0 text-xs font-semibold text-nexus">선택됨</span>
                    <span class="inline-flex shrink-0">
                        <PositionChips positions={selected.positions} compact />
                    </span>
                </span>
                <span class="text-xs text-ink-2">놓을 자리를 고르세요</span>
            </p>
            <Button variant="quiet" class="shrink-0 px-2 text-ui" onclick={cancelSelection}>선택 취소</Button>
        </header>
    {:else}
        <header class="panel-bar">
            <div class="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                <div class="flex items-center gap-2">
                    <h2 id="manual-formation" class="text-lg leading-6 font-bold tracking-tight">
                        수동 편성
                    </h2>
                    {#if confirmed}
                        <StatusTag text="확정" state="success" />
                    {:else if !editable}
                        <StatusTag text="편성 중" state="info" />
                    {/if}
                    {#if pending > 0 || busy}
                        <Spinner />
                    {/if}
                </div>
                <p class="text-xs font-medium text-muted tabular-nums">
                    <strong class="text-ink">{placed}</strong>/{players.length} 배치
                </p>
            </div>
            <!-- 시너지·라인 상대 전적 레일을 펼친다. -->
            <Button
                variant={details ? 'secondary' : 'quiet'}
                class="px-3 text-ui"
                aria-expanded={details}
                onclick={() => (details = !details)}
            >
                {details ? '상세 닫기' : '상세'}
            </Button>
        </header>
    {/if}

    {#snippet teamColumn(team: FormationTeam)}
        <FormationTeamCard
            {team}
            {players}
            assignments={current}
            {selectedId}
            interactive={editable && !busy}
            {drag}
            onselect={select}
            onplace={(slot) => selectedId && move(selectedId, slot)}
            onremove={(id) => move(id, null)}
        />
    {/snippet}

    <div
        class={[
            'grid min-w-0 grid-cols-1',
            showPool &&
                (details
                    ? '@min-[74rem]:grid-cols-[22.5rem_minmax(0,1fr)]'
                    : '@min-[60rem]:grid-cols-[22.5rem_minmax(0,1fr)]')
        ]}
    >
        {#if showPool}
            <div
                class={[
                    'min-w-0',
                    !unassigned.length &&
                        !drag.id &&
                        (details ? 'hidden @min-[74rem]:block' : 'hidden @min-[60rem]:block')
                ]}
            >
                <FormationPool
                    players={unassigned}
                    {selectedId}
                    interactive={editable && !busy}
                    {drag}
                    onselect={select}
                />
            </div>
        {/if}

        <!-- 좁은 화면은 참가자를 먼저 고른 뒤 세로로 이어지는 팀 자리에 배치한다. -->
        <div class="relative min-w-0 bg-line">
            {#if details && desktop.current && teams.length === 2}
                <div class="grid grid-cols-[7rem_minmax(0,1fr)_5rem_minmax(0,1fr)_7rem] gap-px pt-px">
                    <FormationSynergyRail team={teams[0]!} {players} assignments={current} {pairs} />
                    {@render teamColumn(teams[0]!)}
                    <FormationHeadToHead
                        teams={[teams[0]!, teams[1]!]}
                        {players}
                        assignments={current}
                        {pairs}
                    />
                    {@render teamColumn(teams[1]!)}
                    <FormationSynergyRail team={teams[1]!} {players} assignments={current} {pairs} />
                </div>
            {:else if details && desktop.current}
                <div class="grid grid-cols-[7rem_minmax(0,1fr)_7rem_minmax(0,1fr)] gap-px pt-px">
                    {#each teams as team (team.id)}
                        <FormationSynergyRail {team} {players} assignments={current} {pairs} />
                        {@render teamColumn(team)}
                    {/each}
                </div>
            {:else}
                <div class="grid gap-px pt-px sm:grid-cols-2">
                    {#each teams as team (team.id)}
                        <div class="min-w-0 bg-surface">
                            {@render teamColumn(team)}
                            {#if details}
                                <FormationSynergyRail
                                    {team}
                                    {players}
                                    assignments={current}
                                    {pairs}
                                    compact
                                />
                            {/if}
                        </div>
                    {/each}
                </div>
                {#if details && teams.length === 2}
                    <div class="pt-px">
                        <FormationHeadToHead
                            teams={[teams[0]!, teams[1]!]}
                            {players}
                            assignments={current}
                            {pairs}
                            compact
                        />
                    </div>
                {/if}
            {/if}
        </div>
    </div>
    {#if editable}
        <footer class="border-t border-line">
            <div class="flex flex-wrap items-center justify-end gap-1 px-3 py-1">
                <ChangeMethodButton disabled={busy || pending > 0} />
                <Button variant="quiet" disabled={placed === 0 || busy || pending > 0} onclick={reset}
                    >배정 초기화</Button
                >
            </div>
            <div class="flex flex-wrap items-end gap-x-8 gap-y-4 border-t border-line bg-surface-2 px-4 py-4">
                {#if teams.length === 2}
                    <div>
                        <p aria-hidden="true" class="text-xs font-semibold text-ink-2">경기 방식</p>
                        <BracketFormatControl
                            label="시리즈"
                            {bestOf}
                            disabled={busy || pending > 0}
                            onchange={async (value) => {
                                bestOf = value;
                            }}
                        />
                    </div>
                {/if}
                <div
                    role="group"
                    aria-label="편성 확정"
                    aria-describedby={confirmBlocked ? 'formation-blocked' : undefined}
                    class="flex w-full flex-col gap-1.5 sm:ml-auto sm:w-auto sm:items-end"
                >
                    {#if confirmBlocked}
                        <p id="formation-blocked" class="text-xs text-ink-2">{confirmBlocked}</p>
                    {/if}
                    <Button
                        variant="primary"
                        disabled={Boolean(confirmBlocked) || busy || pending > 0}
                        onclick={confirmFormation}>편성 확정</Button
                    >
                </div>
            </div>
        </footer>
    {/if}
</section>

<style>
    .manual-board :global(button) {
        scroll-margin-block-start: var(--selection-height);
    }
</style>
