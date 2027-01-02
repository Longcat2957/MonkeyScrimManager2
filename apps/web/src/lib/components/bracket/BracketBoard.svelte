<script lang="ts">
    import { page } from '$app/state';
    import { onMount, tick, untrack } from 'svelte';
    import Button from '#lib/components/common/Button.svelte';
    import SectionState from '#lib/components/common/SectionState.svelte';
    import Spinner from '#lib/components/common/Spinner.svelte';
    import StatusTag from '#lib/components/common/StatusTag.svelte';
    import { DragState } from '#lib/components/teams/drag.svelte.ts';
    import {
        bestOfLabel,
        bracketSeats,
        STAGE_LABEL,
        type BracketMatch,
        type BracketView
    } from '#lib/features/scrims/bracket.ts';
    import { formationReturnAction } from '#lib/features/scrims/formation.ts';
    import { postAction } from '#lib/ui/actions.ts';
    import { confirm } from '#lib/ui/confirm.ts';
    import { flashChange } from '#lib/ui/mark-change.svelte.ts';
    import { stageTiming } from '#lib/ui/route-motion.ts';
    import BracketFormatControl from './BracketFormatControl.svelte';
    import FirstSetSideField from './FirstSetSideField.svelte';
    import BracketMatchBox from './BracketMatchBox.svelte';
    import BracketTeamContent from './BracketTeamContent.svelte';

    let {
        bracket,
        auction,
        guildId,
        emptyMessage = '팀 편성이 끝나면 대진을 만들 수 있어요'
    }: { bracket: BracketView | null; auction: boolean; guildId: string; emptyMessage?: string } = $props();

    let board = $state<HTMLElement>();
    let selectedId = $state<string | null>(null);
    let selectionHeight = $state(0);
    let busy = $state(false);
    let failure = $state<{ message: string; matchKey?: string } | null>(null);
    let blueChoices = $state<Record<string, string>>({});
    let draftUnavailable = $state(false);

    const pairingKey = (match: BracketMatch) => `${match.key}:${match.a.teamId}:${match.b.teamId}`;
    const resolved = $derived(bracket?.matches.filter((match) => match.a.teamId && match.b.teamId) ?? []);
    const firstBlue = (match: BracketMatch) => (auction ? match.a.teamId : blueChoices[pairingKey(match)]);
    const missingSide = $derived(resolved.find((match) => !firstBlue(match)));
    const sideFields = $derived(
        Object.fromEntries(resolved.map((match) => [`blueTeamId:${match.key}`, firstBlue(match) ?? '']))
    );

    const editing = $derived(Boolean(bracket?.can.edit));
    const operating = $derived(editing || Boolean(auction && bracket?.can.unlock));

    // 편집 줄이 생기거나 사라져도 대진이 튀지 않고 새 자리로 옮겨 간다.
    let lanes = $state<HTMLElement>();
    let lanesTop: number | undefined;
    $effect.pre(() => {
        void operating;
        lanesTop = untrack(() => lanes)?.getBoundingClientRect().top;
    });
    $effect(() => {
        void operating;
        const node = untrack(() => lanes);
        if (!node || lanesTop === undefined || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const delta = lanesTop - node.getBoundingClientRect().top;
        if (delta)
            node.animate([{ transform: `translateY(${delta}px)` }, { transform: 'none' }], stageTiming());
    });

    const draftKey = $derived(
        !auction && page.data.user && page.data.scrim
            ? `bracket-sides:${page.data.user.userId}:${guildId}:${page.data.scrim.id}`
            : null
    );

    // 팀이 바뀐 경기의 진영은 버리고, 양 팀과 순서가 같은 경기만 복구한다.
    function validChoices(choices: Record<string, string>) {
        const result: Record<string, string> = {};
        for (const match of resolved) {
            const key = pairingKey(match);
            const blue = choices[key];
            if (blue && (blue === match.a.teamId || blue === match.b.teamId)) result[key] = blue;
        }
        return result;
    }

    onMount(() => {
        if (!draftKey || !(editing || bracket?.can.unlock)) return;
        try {
            const raw = sessionStorage.getItem(draftKey);
            if (!raw) return;
            const draft = JSON.parse(raw);
            if (draft?.choices && draft.revision === page.data.scrim?.revision)
                blueChoices = validChoices(draft.choices);
        } catch {
            draftUnavailable = true;
        }
    });

    function saveChoices(key: string | null, choices: Record<string, string>) {
        blueChoices = validChoices(choices);
        if (!key) return;
        try {
            if (Object.keys(blueChoices).length) {
                sessionStorage.setItem(
                    key,
                    JSON.stringify({ revision: page.data.scrim?.revision, choices: blueChoices })
                );
            } else sessionStorage.removeItem(key);
            draftUnavailable = false;
        } catch {
            // 저장소를 사용할 수 없는 브라우저에서도 현재 화면의 선택과 시작은 허용한다.
            draftUnavailable = true;
        }
    }

    const returnAction = $derived(formationReturnAction(auction ? 'auction' : 'manual'));
    const openingSides = (match: BracketMatch) =>
        Boolean(auction && match.a.seat && match.b.seat && !match.matchId && match.status === 'pending');
    const canSwap = (match: BracketMatch) =>
        Boolean(bracket?.can.unlock && openingSides(match) && match.a.teamId && match.b.teamId);
    const seats = $derived(bracket ? bracketSeats(bracket.matches) : []);
    const placed = $derived(seats.filter((seat) => seat.teamId).length);
    const pool = $derived(
        bracket?.teams.filter((team) => !seats.some((seat) => seat.teamId === team.id)) ?? []
    );
    const sidesReady = $derived(!pool.length && resolved.length > 0 && !missingSide);
    const stages = $derived(
        (['semi', 'final'] as const)
            .map((stage) => ({
                stage,
                matches: bracket?.matches.filter((match) => match.stage === stage) ?? []
            }))
            .filter((column) => column.matches.length)
    );
    const labelOf = (key: string) => bracket?.matches.find((match) => match.key === key)?.label ?? '';
    const seatLabel = (key: string) => seats.find((seat) => seat.key === key)?.label ?? '';
    const seatOf = (teamId: string) => seats.find((seat) => seat.teamId === teamId)?.key ?? null;
    const teamButton = (id: string) =>
        board?.querySelector<HTMLElement>(`[data-bracket-team="${CSS.escape(id)}"]`);

    function accepts(teamId: string, target: string) {
        if (editing) return target === 'pool' ? seatOf(teamId) !== null : seatLabel(target) !== '';
        return Boolean(
            bracket?.matches.some(
                (match) =>
                    canSwap(match) &&
                    ((match.a.teamId === teamId && match.b.seat === target) ||
                        (match.b.teamId === teamId && match.a.seat === target))
            )
        );
    }

    const drag = new DragState({
        enabled: () => !busy && operating,
        accepts,
        ondrop: (teamId, target) => {
            // 저장 응답을 기다리는 중에도 방금 놓은 팀을 표시한다.
            selectedId = teamId;
            return target === 'pool' ? place(seatOf(teamId)!, null) : place(target, teamId);
        }
    });
    const activeId = $derived(drag.id ?? selectedId);
    const activeName = $derived(bracket?.teams.find((team) => team.id === activeId)?.name ?? '');
    const origin = $derived(
        activeId &&
            bracket?.matches.find((match) => match.a.teamId === activeId || match.b.teamId === activeId)
    );

    async function run(name: string, fields: Record<string, string> = {}, matchKey?: string) {
        if (busy) return false;
        busy = true;
        const key = draftKey;
        try {
            const message = await postAction(name, fields);
            failure = message ? { message, matchKey } : null;
            if (!message && key) {
                const clear = ['reset', 'confirm', 'start', 'reopenFormation'].includes(name);
                saveChoices(key, clear ? {} : blueChoices);
            }
            return !message;
        } finally {
            busy = false;
        }
    }

    function select(teamId: string) {
        if (busy) return;
        selectedId = selectedId === teamId ? null : teamId;
    }

    async function place(seat: string, teamId: string | null) {
        if (busy || (teamId ? !accepts(teamId, seat) : !editing)) return;
        const trigger = document.activeElement;
        const keyboard = trigger instanceof HTMLElement && trigger.matches(':focus-visible');
        const previousTeam = seats.find((item) => item.key === seat)?.teamId ?? null;
        const movedTeam = teamId ?? previousTeam;
        const match = bracket?.matches.find((item) => item.a.seat === seat || item.b.seat === seat);
        const saved = await run('place', { seat, teamId: teamId ?? '' }, match?.key);
        if (saved) selectedId = null;
        await tick();
        if (saved && previousTeam !== teamId) {
            // 확정된 배치에서 교체된 팀은 반대편 자리나 팀 풀로 돌아간다.
            for (const id of [teamId, previousTeam]) {
                const destination = id && teamButton(id);
                if (destination) flashChange(destination);
            }
        }
        if (keyboard && (document.activeElement === document.body || document.activeElement === trigger)) {
            if (!saved && trigger.isConnected) trigger.focus();
            else if (movedTeam) teamButton(movedTeam)?.focus();
        }
    }

    async function reset() {
        const message =
            !auction && Object.keys(blueChoices).length
                ? '팀 배치와 1세트 진영 선택을 모두 지울까요? 경기 방식은 그대로 둬요.'
                : '팀 배치를 모두 지울까요? 경기 방식은 그대로 둬요.';
        if (!(await confirm(message, '배치 초기화'))) return;
        if (!(await run('reset'))) return;
        selectedId = null;
        await tick();
        if (pool[0] && document.activeElement === document.body) teamButton(pool[0].id)?.focus();
    }

    async function reopenFormation() {
        const fields = {
            formationMethod: auction ? 'auction' : 'manual',
            expectedRevision: String(page.data.scrim?.revision ?? '')
        };
        if (await confirm(returnAction.message, returnAction.label)) await run('reopenFormation', fields);
    }

    async function start() {
        if (!bracket || !sidesReady || busy) return;
        const { teams, bestOf } = bracket;
        const summary = resolved.map((match) => {
            const blue = firstBlue(match);
            const red = blue === match.a.teamId ? match.b.teamId : match.a.teamId;
            const teamName = (id: string | null) => teams.find((team) => team.id === id)?.name;
            return `${match.label} · 블루 ${teamName(blue)} / 레드 ${teamName(red)} · ${bestOfLabel(bestOf[match.stage]!)}`;
        });
        if (bestOf.semi && bestOf.final) summary.push(`결승 · ${bestOfLabel(bestOf.final)}`);
        const title = editing ? '대진 확정·내전 시작' : '내전 시작';
        if (!(await confirm(`${summary.join('\n')}\n\n이 대진으로 내전을 시작할까요?`, title))) return;
        if (editing) await run('confirm', { start: '1', ...sideFields });
        else await run('start', sideFields);
    }

    async function cancelSelection() {
        const id = selectedId;
        selectedId = null;
        await tick();
        if (id) teamButton(id)?.focus();
    }

    function focusMissing() {
        if (pool.length && activeId) board?.querySelector<HTMLButtonElement>('[data-empty-seat]')?.focus();
        else if (pool.length) teamButton(pool[0]!.id)?.focus();
        else if (missingSide)
            board?.querySelector<HTMLSelectElement>(`[data-side="${missingSide.key}"] select`)?.focus();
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

{#if !bracket}
    <section aria-labelledby="bracket-board" class="flex flex-col gap-3">
        <h2 id="bracket-board" class="sr-only">대진</h2>
        <SectionState state="empty" message={emptyMessage} />
    </section>
{:else}
    <!-- 팀 선택과 라운드별 배치를 먼저 하고, 경기 방식과 시작 여부는 아래에서 결정한다. -->
    <section
        bind:this={board}
        aria-labelledby="bracket-board"
        aria-busy={busy}
        class="bracket-board @container/bracket min-w-0"
        style:--selection-height={`${activeId ? selectionHeight : 0}px`}
    >
        <h2 id="bracket-board" class="sr-only">대진</h2>

        {#if operating}
            <div
                bind:clientHeight={selectionHeight}
                aria-live="polite"
                class={[
                    'mb-2 flex min-h-11 min-w-0 items-center gap-2 text-ui',
                    activeId &&
                        'sticky top-(--app-header-height) z-20 rounded-form bg-selected px-3 ring-1 ring-nexus ring-inset lg:top-0'
                ]}
            >
                {#if activeId}
                    <p class="min-w-0 flex-1 wrap-anywhere">
                        {#if origin}<span class="mr-1 text-ink-2">{origin.label} ·</span>{/if}
                        <strong>{activeName}</strong>
                        {drag.id ? '이동 중' : '선택됨'}
                        <span class="ml-2 hidden text-ink-2 @min-[28rem]:inline">
                            {#if drag.id}
                                {editing ? '원하는 자리에 놓으세요' : '같은 경기의 반대 진영에 놓으세요'}
                            {:else}
                                {editing ? '놓을 자리를 선택하세요' : '같은 경기에서 반대 진영을 선택하세요'}
                            {/if}
                        </span>
                    </p>
                    {#if !drag.id}
                        <Button
                            variant="quiet"
                            size="sm"
                            class="min-h-11 shrink-0 px-2"
                            disabled={busy}
                            onclick={cancelSelection}>선택 취소</Button
                        >
                    {/if}
                {:else if pool.length}
                    <h3 class="text-sm font-bold">배치할 팀</h3>
                    <span class="font-semibold text-nexus tabular-nums">{pool.length}팀</span>
                    <p class="ml-auto text-xs text-muted">팀을 끌거나 선택해 배치하세요</p>
                {:else}
                    <p class="text-ink-2">
                        {auction
                            ? '같은 경기의 두 팀을 차례로 누르면 진영이 바뀌어요.'
                            : '배치한 팀을 선택해 다른 자리로 옮길 수 있어요.'}
                    </p>
                {/if}
            </div>
        {/if}

        <div bind:this={lanes} class="relative grid min-w-0 gap-5">
            {#if editing && (pool.length || drag.id)}
                <!-- 팀 풀: 끌어서 자리에 놓거나 누른 뒤 자리를 누른다. 배치된 팀을 여기로 끌면 배치 해제다. -->
                <section
                    aria-label="배치할 팀"
                    class={[
                        'min-w-0 rounded-form',
                        !pool.length &&
                            'flex min-h-11 items-center justify-center border border-dashed border-nexus bg-selected',
                        !pool.length && 'absolute inset-x-0 top-full z-10 mt-2',
                        drag.id && '[&>*]:pointer-events-none',
                        drag.over === 'pool' && 'ring-2 ring-nexus/40 ring-inset'
                    ]}
                    ondragover={(event) => drag.enter(event, 'pool')}
                    ondragleave={() => drag.leave('pool')}
                    ondrop={(event) => drag.drop(event, 'pool')}
                >
                    {#if pool.length}
                        <ul
                            class={[
                                'grid gap-3',
                                bracket.teams.length === 2
                                    ? '@min-[50rem]/bracket:grid-cols-2'
                                    : '@min-[38rem]:grid-cols-2 @min-[70rem]:grid-cols-4'
                            ]}
                        >
                            {#each pool as team (team.id)}
                                <li class="min-w-0">
                                    <button
                                        type="button"
                                        draggable="true"
                                        disabled={busy}
                                        aria-pressed={activeId === team.id}
                                        data-bracket-team={team.id}
                                        data-plate={team.id}
                                        class={[
                                            'flex h-full min-h-16 w-full cursor-grab items-center rounded-form border border-line bg-surface-2 px-3 py-3 active:cursor-grabbing',
                                            drag.id === team.id && 'opacity-50',
                                            activeId === team.id
                                                ? 'bg-selected text-nexus ring-1 ring-inset ring-nexus'
                                                : 'hover:bg-surface-hover'
                                        ]}
                                        ondragstart={(event) => drag.start(event, team.id)}
                                        ondragend={() => drag.end()}
                                        onclick={() => select(team.id)}
                                    >
                                        <BracketTeamContent {team} />
                                    </button>
                                </li>
                            {/each}
                        </ul>
                    {:else}
                        <p class="text-ui font-medium text-ink-2">여기에 놓아 배치 해제</p>
                    {/if}
                </section>
            {/if}

            <div class="grid min-w-0 gap-5">
                {#each stages as { stage, matches } (stage)}
                    <section aria-label={STAGE_LABEL[stage]}>
                        <div class={['grid min-w-0 gap-3', matches.length > 1 && '@min-[42rem]:grid-cols-2']}>
                            {#each matches as match (match.key)}
                                <div class="grid min-w-0 content-start gap-2">
                                    <BracketMatchBox
                                        {match}
                                        formatLabel={!editing && bracket.bestOf[stage]
                                            ? bestOfLabel(bracket.bestOf[stage]!)
                                            : ''}
                                        teams={bracket.teams}
                                        {guildId}
                                        {labelOf}
                                        {seatLabel}
                                        {editing}
                                        openingSides={openingSides(match)}
                                        swapOnly={canSwap(match)}
                                        disabled={busy}
                                        selectedId={activeId}
                                        {drag}
                                        onselect={select}
                                        onplace={place}
                                    />
                                    {#if failure?.matchKey === match.key}
                                        <p role="alert" class="text-ui text-error">{failure.message}</p>
                                    {/if}
                                    {#if editing || bracket.can.unlock}
                                        {@const teamA = bracket.teams.find(
                                            (team) => team.id === match.a.teamId
                                        )}
                                        {@const teamB = bracket.teams.find(
                                            (team) => team.id === match.b.teamId
                                        )}
                                        {#if !auction && teamA && teamB}
                                            <div data-side={match.key} class="w-full min-w-0 max-w-sm">
                                                <FirstSetSideField
                                                    label={`${match.label} 1세트 진영`}
                                                    {teamA}
                                                    {teamB}
                                                    disabled={busy}
                                                    bind:value={
                                                        () => blueChoices[pairingKey(match)] ?? '',
                                                        (value) =>
                                                            saveChoices(draftKey, {
                                                                ...blueChoices,
                                                                [pairingKey(match)]: value
                                                            })
                                                    }
                                                />
                                            </div>
                                        {:else if match.a.from || match.b.from}
                                            <p class="text-xs text-muted">
                                                결승 진영은 대진 결정 후 경기 상세에서 선택해요.
                                            </p>
                                        {/if}
                                    {/if}
                                </div>
                            {/each}
                        </div>
                    </section>
                {/each}
            </div>
        </div>
        {#if editing || bracket.can.unlock}
            {#if failure && !failure.matchKey}
                <p role="alert" class="mt-3 text-ui text-error">{failure.message}</p>
            {/if}
            <section
                class="mt-5 grid gap-3 border-t border-line pt-3 @min-[48rem]:grid-cols-[minmax(0,1fr)_auto] @min-[48rem]:items-end"
            >
                {#if editing}
                    <div class="min-w-0">
                        <h3 class="mb-1 text-sm font-bold">경기 방식</h3>
                        <div class="flex flex-wrap gap-x-6 gap-y-1">
                            {#each stages as { stage } (stage)}
                                <div class="flex flex-wrap items-center gap-x-2">
                                    <span class="text-ui font-medium text-ink-2">{STAGE_LABEL[stage]}</span>
                                    <BracketFormatControl
                                        label={STAGE_LABEL[stage]}
                                        bestOf={bracket.bestOf[stage]!}
                                        disabled={busy}
                                        onchange={async (value) =>
                                            void (await run('bestOf', { stage, bestOf: String(value) }))}
                                    />
                                </div>
                            {/each}
                        </div>
                    </div>
                {/if}
                <div class="flex min-w-0 flex-col gap-2 @min-[48rem]:items-end">
                    {#if !auction && Object.keys(blueChoices).length}
                        <p class="text-xs text-muted" role="status">
                            {draftUnavailable
                                ? '이 브라우저에서는 새로고침하면 진영 선택이 사라져요.'
                                : '1세트 진영은 시작 전까지 이 탭에만 임시 저장돼요.'}
                        </p>
                    {/if}
                    {#if pool.length || missingSide}
                        <button
                            type="button"
                            class="self-start text-left text-ui text-ink-2 underline decoration-line-strong underline-offset-4 hover:text-ink pointer-coarse:min-h-11 @min-[48rem]:self-end"
                            disabled={busy}
                            onclick={focusMissing}
                        >
                            {#if pool.length && activeId}
                                {activeName} 놓을 빈자리로 이동
                            {:else if pool.length}
                                {pool[0]!.name} 배치가 남았어요
                            {:else}
                                {missingSide?.label}의 1세트 블루 팀을 골라 주세요
                            {/if}
                        </button>
                    {/if}
                    <div class="flex flex-wrap items-center gap-2">
                        {#if busy}<Spinner label="대진 처리 중" />{/if}
                        <Button variant="secondary" disabled={busy} onclick={reopenFormation}>
                            {returnAction.label}
                        </Button>
                        {#if editing}
                            <Button variant="quiet" disabled={busy || placed === 0} onclick={reset}
                                >초기화</Button
                            >
                        {:else}
                            <StatusTag text="확정" state="success" />
                            <Button variant="secondary" disabled={busy} onclick={() => run('unlock')}
                                >대진 확정 해제</Button
                            >
                        {/if}
                        <Button variant="primary" disabled={busy || !sidesReady} onclick={start}>
                            {editing ? '대진 확정·내전 시작' : '내전 시작'}
                        </Button>
                    </div>
                </div>
            </section>
        {/if}
    </section>
{/if}

<style>
    .bracket-board :global(button) {
        scroll-margin-block-start: var(--selection-height);
    }
</style>
