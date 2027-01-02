<script lang="ts">
    import { flushSync, onMount, untrack, type Snippet } from 'svelte';
    import Button from '#lib/components/common/Button.svelte';
    import PlayerFace from '#lib/components/common/PlayerFace.svelte';
    import Spinner from '#lib/components/common/Spinner.svelte';
    import StatusTag from '#lib/components/common/StatusTag.svelte';
    import { toast } from '#lib/ui/toast.ts';
    import { TEAM_SIZE, type AuctionHistoryEntry, type AuctionView } from '#lib/features/scrims/formation.ts';
    import { actionPoster, localActions } from '#lib/ui/actions.ts';
    import { goto } from '$app/navigation';
    import { page } from '$app/state';
    import { bracketPath } from '#lib/features/scrims/paths.ts';
    import { confirm } from '#lib/ui/confirm.ts';
    import { markChange } from '#lib/ui/mark-change.svelte.ts';
    import {
        auctionScene,
        isPool,
        teamPlace,
        type AuctionScene
    } from '#lib/features/scrims/auction-motion.ts';
    import AuctionCandidateCard from './AuctionCandidateCard.svelte';
    import AuctionTeamCard from './AuctionTeamCard.svelte';
    import CandidateListDialog from './CandidateListDialog.svelte';
    import ChangeMethodButton from './ChangeMethodButton.svelte';
    import { DragState } from './drag.svelte.ts';

    let {
        auction: incoming,
        manager,
        refreshAction,
        refreshing = false,
        opening = false,
        refreshEpoch = 0
    }: {
        auction: AuctionView;
        manager: boolean;
        refreshAction?: Snippet;
        refreshing?: boolean;
        // 이 화면에서 방금 경매가 시작됐다. 팀 판이 이어지는 동안 나머지 작업판이 나타난다.
        opening?: boolean;
        // 열람자의 자동 갱신이 멈췄다가 다시 시작될 때마다 늘어난다. 그 사이의 변화는 장면으로 재생하지 않는다.
        refreshEpoch?: number;
    } = $props();

    const postAction = actionPoster();
    // 체험 화면은 편성 확정 뒤 다음 단계를 직접 보여 주고, 방식·팀장 재설정 같은 앞 단계 복귀는 제공하지 않는다.
    const local = Boolean(localActions());

    // 입찰가를 조정할 때마다 다시 차는 진행자용 타이머다. 결과를 강제하지 않는 안내용이다.
    const TIMER_MS = 9_000;

    let bids = $state<Record<string, string>>({});
    let busy = $state(false);
    let entering = $state(false);
    let timerStart = $state<number | null>(null);
    let now = $state(Date.now());
    let listOpen = $state(false);
    let candidateHeight = $state(0);
    // 넓은 화면에서 후보가 빠져도 매물 칸 높이를 유지해 아래 후보 현황이 튀지 않게 한다.
    let slotHeight = $state(0);
    let lotHeight = $state(0);
    // 마지막으로 입찰가가 실제로 바뀐 팀이다. 우세가 아니라 방금 부른 팀을 뜻한다.
    let bidder = $state<string | null>(null);

    // 화면에 그린 경매 상태. 들어온 상태와 달라지면 선수 말 하나의 이동으로 설명할 수 있을 때만 장면을 재생한다.
    let auction = $state.raw(untrack(() => incoming));
    let scene = $state.raw<AuctionScene | null>(null);
    let flight = $state(false);
    // 공유 화면 시청자를 위한 유일한 거래 기록. 다음 호명·되돌리기·초기화 때 해제된다.
    let latest = $state.raw<{ participantId: string; teamId: string } | null>(null);
    let board: HTMLElement;
    let active: ViewTransition | undefined;
    let waiting = false;
    // 시작 전 장면 위로 더 새로운 상태가 오면, 그 장면의 이동은 최신 상태와 맞지 않으므로 장면 없이 그린다.
    let stale = false;
    let seenEpoch = untrack(() => refreshEpoch);

    $effect.pre(() => {
        const next = incoming;
        const epoch = refreshEpoch;
        untrack(() => present(next, epoch));
    });

    function commit(next: AuctionView, change: AuctionScene | null, moving: boolean) {
        auction = next;
        scene = change;
        flight = moving;
        latest =
            change && change.to.startsWith('team:')
                ? { participantId: change.participantId, teamId: change.to.slice(5) }
                : null;
    }

    const token = (participantId: string) =>
        board?.querySelector<HTMLElement>(`[data-token="${CSS.escape(participantId)}"]`) ?? null;

    // 도착 자리가 뷰포트나 명단 스크롤 밖이면 날아가지 않는다. 화면을 강제로 스크롤하지 않는다.
    function visible(node: HTMLElement) {
        const rect = node.getBoundingClientRect();
        const list = node.closest('ul')?.getBoundingClientRect() ?? rect;
        return rect.top >= Math.max(0, list.top) - 1 && rect.bottom <= Math.min(innerHeight, list.bottom) + 1;
    }

    function present(next: AuctionView, epoch: number) {
        if (next === auction) return;
        const resumed = epoch !== seenEpoch;
        seenEpoch = epoch;
        // 장면이 시작 전이면 그 장면을 건너뛴다. 건너뛴 장면의 갱신은 가장 최신 상태를 그린다.
        if (waiting) {
            stale = true;
            active?.skipTransition();
            return;
        }
        active?.skipTransition();
        const { moved, scene: change } = auctionScene(auction, next);
        if (!moved) {
            auction = next;
            return;
        }
        // 호명·재경매는 카드가 스스로 등장한다. 이전 화면을 캡처할 필요가 없어 모든 브라우저에서 같은 장면을 본다.
        if (change && change.to === 'lot' && isPool(change.from) && !resumed && !document.hidden) {
            commit(next, change, false);
            return;
        }
        const motion =
            change &&
            !resumed &&
            !document.hidden &&
            typeof document.startViewTransition === 'function' &&
            !matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!motion) {
            commit(next, resumed || document.hidden ? null : change, false);
            return;
        }

        // 출발 자리의 초상과 매물 카드만 캡처한다. 나머지 보드는 살아 있는 화면이라 조작이 막히지 않는다.
        const named: HTMLElement[] = [];
        const name = (node: HTMLElement | null, value: string) => {
            if (!node) return;
            node.style.viewTransitionName = value;
            named.push(node);
        };
        const clear = () => {
            for (const node of named.splice(0)) node.style.removeProperty('view-transition-name');
        };
        // 날아가는 말의 빛은 장면의 결과색을 쓴다. View Transition 의사 요소는 루트의 변수를 이어받는다.
        document.documentElement.style.setProperty('--token-glow', `var(--color-${change.tone})`);
        const origin = token(change.participantId);
        name(origin, 'auction-token');
        if (change.from === 'lot') name(board.querySelector('[data-lot-card]'), 'auction-lot');
        waiting = true;
        stale = false;
        const transition = document.startViewTransition(() => {
            waiting = false;
            clear();
            const current = active === transition && !stale;
            flushSync(() =>
                commit(
                    untrack(() => incoming),
                    current ? change : null,
                    current && Boolean(origin)
                )
            );
            if (!current) return;
            const target = token(change.participantId);
            if (target && change.to.startsWith('team:') && !visible(target)) {
                transition.skipTransition();
                return;
            }
            name(target, 'auction-token');
            if (change.to === 'lot') name(board.querySelector('[data-lot-card]'), 'auction-lot');
        });
        active = transition;
        void transition.ready.catch(() => {});
        void transition.finished
            .finally(() => {
                clear();
                if (active !== transition) return;
                active = undefined;
                document.documentElement.style.removeProperty('--token-glow');
            })
            .catch(() => {});
    }

    const live = $derived(auction.status === 'in_progress');
    const controls = $derived(manager && live);
    const open = $derived(auction.openLot);
    const lotKey = $derived(auction.openLotId ?? open?.participantId ?? null);
    const canRevert = $derived(auction.canRevert ?? auction.history.some((entry) => !entry.voided));
    const canReset = $derived(auction.history.some((entry) => !entry.voided));
    const fullyAssigned = $derived(
        auction.teams.length > 0 && auction.teams.every((team) => team.members.length === TEAM_SIZE)
    );
    const remainingMs = $derived(
        timerStart === null ? TIMER_MS : Math.min(TIMER_MS, Math.max(0, TIMER_MS - (now - timerStart)))
    );
    const seconds = $derived(Math.ceil(remainingMs / 1000));
    const running = $derived(timerStart !== null && seconds > 0);
    const STATUS = {
        setup: { text: '준비', state: 'theme' },
        in_progress: { text: '진행 중', state: 'warning' },
        completed: { text: '완료', state: 'success' },
        cancelled: { text: '취소', state: 'error' }
    } as const;
    const RESULT = { sold: '낙찰', unsold: '유찰', manual: '수동 배치' } as const;
    const resultOrder = ['sold', 'manual', 'unsold'] as const;
    const done = $derived(auction.status === 'completed');
    // 되돌린 기록은 세지 않고, 유상 낙찰 중에서만 최고가를 고른다.
    const digest = $derived.by(() => {
        const counts = { sold: 0, manual: 0, unsold: 0 };
        let top: AuctionHistoryEntry | null = null;
        for (const entry of auction.history) {
            if (entry.voided) continue;
            counts[entry.result]++;
            if (entry.result === 'sold' && (entry.price ?? 0) > (top?.price ?? 0)) top = entry;
        }
        return { top, counts };
    });

    // 현재 매물이나 유찰 후보를 팀 패널로 끌어 놓으면 가격 없이 배치한다.
    const drag = new DragState({
        enabled: () => controls && !busy,
        accepts: (id, teamId) => {
            const team = auction.teams.find((item) => item.id === teamId);
            const movable =
                id === open?.participantId ||
                (!open && auction.unsold.some((player) => player.participantId === id));
            return Boolean(team && team.members.length < TEAM_SIZE && movable);
        },
        ondrop: (id, teamId) => (id === open?.participantId ? assignCurrent(teamId) : assign(id, teamId))
    });

    // 호명·재경매 연출이 끝나거나 생략된 순간부터 온전히 9초를 주고 입찰가 변경 시 다시 채운다.
    $effect(() => {
        void JSON.stringify(bids);
        timerStart = entering ? null : Date.now();
    });

    $effect(() => {
        if (open && slotHeight) lotHeight = slotHeight;
    });

    // 새 후보에게 이전 후보의 입찰가를 적용하지 않는다. 같은 후보의 재조회에는 입력을 유지한다.
    $effect(() => {
        void lotKey;
        bids = {};
        bidder = null;
    });

    // 첫 기록은 그대로 두고, 이후 새로 생긴 기록 행만 한 번 강조한다.
    let mounted = $state(false);
    onMount(() => {
        mounted = true;
        const interval = setInterval(() => (now = Date.now()), 200);
        return () => clearInterval(interval);
    });

    async function run(name: string, fields: Record<string, string> = {}) {
        if (busy || refreshing || !controls) return false;
        busy = true;
        try {
            const message = await postAction(name, {
                ...fields,
                ...(auction.openLotId ? { lotId: auction.openLotId } : {})
            });
            // 장면이 화면을 갱신한 뒤에 다음 조작을 받는다. 장면이 끝나기를 기다리지는 않는다.
            await active?.updateCallbackDone.catch(() => {});
            if (message) toast.error(message);
            else if (!local && incoming.status === 'completed') {
                // 마지막 영입 장면과 완성된 명단을 보여 준 뒤 대진으로 넘어간다.
                await active?.finished.catch(() => {});
                await new Promise((resolve) => setTimeout(resolve, 1050));
                await goto(
                    bracketPath({ guildId: page.params.guildId!, scrimId: page.params.scrimId! }, 'ready')
                );
            }
            return !message;
        } finally {
            busy = false;
        }
    }

    async function award(teamId: string, price: number) {
        if (await run('award', { teamId, price: String(price) })) bids = {};
    }

    async function assignCurrent(teamId: string) {
        await run('assignCurrent', { teamId });
    }

    async function assign(participantId: string, teamId: string) {
        if (await run('assign', { participantId, teamId })) listOpen = false;
    }

    async function draw() {
        if (await run('draw')) bids = {};
    }

    async function revert() {
        if (
            await confirm(
                '마지막 경매 작업을 되돌릴까요? 추첨·유찰·배치 전 상태로 돌아가며 되돌린 이력은 남아요.',
                '마지막 작업 되돌리기'
            )
        )
            await run('revert');
    }

    async function confirmFormation() {
        if (await confirm('현재 팀과 경매 기록을 그대로 확정하고 대진으로 이동할까요?', '경매 편성 확정'))
            await run('confirmFormation');
    }

    async function reset() {
        if (
            await confirm(
                '낙찰·유찰·수동 배치를 모두 되돌리고 팀장과 시작 포인트만 남긴 처음 상태로 돌아갈까요?',
                '경매 초기화'
            )
        )
            await run('reset');
    }

    async function reopenSetup() {
        if (
            await confirm(
                '낙찰·유찰·수동 배치를 무효화하고 팀장·시작 포인트 설정으로 돌아갈까요?',
                '팀장 다시 정하기'
            )
        )
            await run('reopenSetup');
    }
</script>

<section
    bind:this={board}
    aria-labelledby="auction-board"
    aria-busy={busy || refreshing}
    class="auction-board flex w-full min-w-0 flex-col gap-2"
    class:opening
    style:--candidate-height={`${open ? candidateHeight : 0}px`}
>
    <!-- 완료되면 조작 버튼이 사라져도 팀 판의 윗변을 유지한다. -->
    <header class="page-head min-h-9 pointer-coarse:min-h-11">
        <div class="flex shrink-0 items-center gap-2">
            <h2 id="auction-board" class="text-lg font-bold tracking-tight">경매</h2>
            <StatusTag text={STATUS[auction.status].text} state={STATUS[auction.status].state} />
            {#if busy || refreshing}<Spinner />{/if}
        </div>
        <div class="flex flex-wrap items-center gap-1">
            {@render refreshAction?.()}
            {#if controls && !local}
                <!-- 진행 중에도 앞 단계로 돌아갈 수 있다. 기존 경매 기록은 무효화해 보존한다. -->
                <Button variant="quiet" class="px-3 text-ui" disabled={busy} onclick={reopenSetup}
                    >팀장 다시 정하기</Button
                >
                <ChangeMethodButton disabled={busy} />
            {/if}
        </div>
    </header>

    <!-- 작업판: 왼쪽 현재 매물·후보 현황, 오른쪽 팀 패널. 1px 경계로 붙는다. -->
    <div
        class={[
            'panel overflow-clip xl:bg-line',
            (live || done) && 'grid gap-px xl:grid-cols-[minmax(19rem,23rem)_minmax(0,1fr)]',
            live && 'auction-live-grid xl:grid-rows-[max-content_1fr]'
        ]}
    >
        {#if live}
            <div class="contents xl:col-start-1 xl:row-start-1 xl:block">
                <!-- 현재 매물 -->
                <section aria-labelledby="open-lot" class="contents xl:flex xl:flex-col xl:bg-surface">
                    <div
                        class="flex flex-wrap items-center justify-between gap-1 border-b border-line bg-surface-2 px-3 py-2"
                    >
                        <div class="flex items-center gap-2">
                            <h3 id="open-lot" class="text-base font-bold tracking-tight">현재 매물</h3>
                            {#if open}<span class="size-2 rounded-full bg-success" aria-hidden="true"
                                ></span>{/if}
                        </div>
                        <div class="flex flex-wrap items-center justify-end gap-0.5">
                            {#if controls && canRevert}
                                <Button
                                    variant="quiet"
                                    class="px-2 text-ui text-warning"
                                    disabled={busy}
                                    onclick={revert}>되돌리기</Button
                                >
                            {/if}
                            {#if controls && !fullyAssigned}
                                <Button
                                    variant={!open && auction.queue.length > 0 ? 'primary' : 'quiet'}
                                    class="px-2 text-ui"
                                    disabled={busy || Boolean(open) || auction.queue.length === 0}
                                    onclick={draw}>다음 후보</Button
                                >
                            {/if}
                        </div>
                    </div>

                    <div
                        class="contents xl:flex xl:flex-col xl:overflow-clip xl:p-2"
                        bind:clientHeight={slotHeight}
                        style:--lot-height={lotHeight ? `${lotHeight}px` : undefined}
                    >
                        {#if open}
                            {#key lotKey}
                                <AuctionCandidateCard
                                    player={open}
                                    retry={scene?.from === 'unsold' && scene.to === 'lot' && !scene.revert}
                                    entrance={scene?.to === 'lot' && isPool(scene.from) && !scene.revert}
                                    profile={auction.openProfile}
                                    {now}
                                    price={auction.openPriceHistory}
                                    motion={auction.openMotion}
                                    {controls}
                                    {drag}
                                    bind:entering
                                    bind:height={candidateHeight}
                                >
                                    {#snippet timer()}
                                        <div class="flex items-center gap-2">
                                            <div
                                                role="progressbar"
                                                aria-label="남은 입찰 조정 시간"
                                                aria-valuemin={0}
                                                aria-valuemax={TIMER_MS / 1000}
                                                aria-valuenow={seconds}
                                                aria-valuetext={`${seconds}초`}
                                                class="h-2 flex-1 overflow-hidden rounded-full bg-line"
                                                style:--duration={`${TIMER_MS}ms`}
                                            >
                                                {#key timerStart}
                                                    <div
                                                        class="clock-fill h-full origin-left"
                                                        style:transform={`scaleX(${seconds / (TIMER_MS / 1000)})`}
                                                        class:running
                                                    ></div>
                                                {/key}
                                            </div>
                                            <!-- 숫자도 막대와 같은 시계로 색이 바뀐다. 입찰가가 바뀌면 둘 다 처음 색으로 돌아간다. -->
                                            {#key timerStart}
                                                <strong
                                                    aria-hidden="true"
                                                    style:--duration={`${TIMER_MS}ms`}
                                                    class:running
                                                    class:text-error={seconds === 0}
                                                    class="clock-text shrink-0 text-xs tabular-nums"
                                                    >{seconds}초</strong
                                                >
                                            {/key}
                                        </div>
                                    {/snippet}
                                    {#snippet passAction()}
                                        <Button
                                            variant="quiet"
                                            class="ml-auto px-2 text-ui text-warning"
                                            disabled={busy}
                                            onclick={() => run('pass')}>유찰</Button
                                        >
                                    {/snippet}
                                </AuctionCandidateCard>
                            {/key}
                        {:else}
                            <!-- 매물이 빠져나간 직후에는 사라지는 카드와 글자가 겹치지 않게 조금 늦게 나타난다. -->
                            <div
                                class:emptied={scene?.from === 'lot'}
                                class="row-span-2 flex min-h-36 flex-1 flex-col items-center justify-center gap-1 rounded-form border border-dashed border-line-strong/60 bg-surface-2 px-4 py-4 text-center xl:min-h-[max(20rem,calc(var(--lot-height,0px)-1rem))]"
                            >
                                {#if fullyAssigned}
                                    <p class="font-semibold text-ink-2">모든 팀에 5명씩 배치됐어요</p>
                                    {#if controls}
                                        <Button variant="primary" disabled={busy} onclick={confirmFormation}>
                                            경매 편성 확정
                                        </Button>
                                    {/if}
                                {:else}
                                    <p class="font-semibold text-ink-2">후보 대기</p>
                                    <p class="text-sm text-muted">
                                        {auction.queue.length
                                            ? controls
                                                ? '다음 후보를 뽑아 입찰을 시작해요'
                                                : '다음 후보를 기다리고 있어요'
                                            : controls
                                              ? '대기 후보가 없어요. 후보 목록에서 유찰 후보를 배치하거나 다시 올려 주세요'
                                              : '대기 중인 후보가 없어요'}
                                    </p>
                                {/if}
                            </div>
                        {/if}
                    </div>
                </section>
            </div>
        {:else if done}
            <!-- 매물 열의 자리를 지킨다. 마지막 말이 도착해도 팀 칸이 움직이지 않는다. -->
            <section
                aria-labelledby="auction-result"
                class:emptied={scene?.from === 'lot'}
                class="flex min-w-0 flex-col bg-surface xl:col-start-1"
            >
                <div class="border-b border-line bg-surface-2 px-3 py-2">
                    <h3 id="auction-result" class="text-base font-bold tracking-tight">경매 결과</h3>
                </div>
                <div class="flex flex-col gap-2 p-3">
                    {#if digest.top}
                        <div
                            class="flex items-center gap-2.5 rounded-form border border-line bg-surface-2 px-2.5 py-2"
                        >
                            <PlayerFace
                                name={digest.top.displayName}
                                imageUrl={digest.top.iconUrl}
                                size="sm"
                            />
                            <span class="flex min-w-0 flex-1 flex-col">
                                <span class="text-xs text-muted">최고 낙찰</span>
                                <span class="truncate text-sm font-semibold">{digest.top.displayName}</span>
                            </span>
                            <span class="shrink-0 text-right">
                                <strong class="block font-brand text-lg leading-tight font-bold tabular-nums"
                                    >{digest.top.price}P</strong
                                >
                                <span class="block text-xs text-muted">{digest.top.teamName}</span>
                            </span>
                        </div>
                    {/if}
                    <dl
                        class="grid grid-cols-3 gap-px overflow-hidden rounded-form border border-line bg-line text-center"
                    >
                        {#each resultOrder as result (result)}
                            <div class="bg-surface-2 px-2 py-1.5">
                                <dt class="text-xs text-muted">{RESULT[result]}</dt>
                                <dd class="font-brand text-lg leading-tight font-bold tabular-nums">
                                    {digest.counts[result]}
                                </dd>
                            </div>
                        {/each}
                    </dl>
                </div>
            </section>
        {/if}

        <!-- 팀 패널 -->
        <div
            class={[
                'grid min-h-0 gap-px md:grid-cols-2',
                auction.teams.length > 2 && 'md:grid-rows-2',
                live && 'row-start-4 xl:col-start-2 xl:row-span-2 xl:row-start-1',
                done && 'xl:col-start-2'
            ]}
        >
            {#each auction.teams as team (team.id)}
                <AuctionTeamCard
                    {team}
                    latest={!open && latest?.teamId === team.id ? latest.participantId : null}
                    arrival={scene?.to === teamPlace(team.id) ? scene : null}
                    {flight}
                    recent={bidder === team.id}
                    onbid={(changed) => {
                        if (changed) bidder = team.id;
                        else if (bidder === team.id) bidder = null;
                    }}
                    bidding={controls}
                    busy={busy || !open}
                    {drag}
                    bind:bid={() => bids[team.id] ?? '', (value) => (bids[team.id] = value)}
                    onaward={(price) => award(team.id, price)}
                />
            {/each}
        </div>
        {#if live}
            <!-- 후보 현황 -->
            <section
                aria-labelledby="candidates"
                class="flex flex-col gap-2 bg-surface p-3 xl:col-start-1 xl:row-start-2"
            >
                <div class="flex items-center justify-between">
                    <h3 id="candidates" class="text-base font-bold tracking-tight">후보 현황</h3>
                    <span class="text-xs font-semibold text-muted tabular-nums"
                        >{(open ? 1 : 0) + auction.queue.length + auction.unsold.length}명</span
                    >
                </div>
                <div class={['grid gap-1', controls && 'sm:grid-cols-2']}>
                    <Button variant="secondary" class="w-full" onclick={() => (listOpen = true)}
                        >후보 목록</Button
                    >
                    {#if controls}
                        <Button variant="danger" class="w-full" disabled={busy || !canReset} onclick={reset}
                            >초기화</Button
                        >
                    {/if}
                </div>
                <div
                    class="grid grid-cols-3 gap-px overflow-hidden rounded-form border border-line bg-line text-center"
                >
                    {#each [['현재', open ? 1 : 0, 'text-nexus', 'lot'], ['대기', auction.queue.length, '', 'queue'], ['유찰 후보', auction.unsold.length, 'text-warning', 'unsold']] as [label, value, tone, place] (label)}
                        <!-- 말이 풀로 들어오거나 나가면 그 칸이 장면의 색으로 가라앉는다. -->
                        <div
                            class="bg-surface-2 px-2 py-1.5"
                            style:--change-color={scene && (scene.from === place || scene.to === place)
                                ? `var(--color-${scene.tone})`
                                : undefined}
                            {@attach place === 'lot' ? undefined : markChange(() => String(value))}
                        >
                            <p class="text-xs text-muted">{label}</p>
                            <p class={['font-brand text-lg leading-tight font-bold tabular-nums', tone]}>
                                {value}
                            </p>
                        </div>
                    {/each}
                </div>
            </section>
        {/if}
    </div>

    <p class="sr-only" role="status" aria-atomic="true">
        {#if scene?.to.startsWith('team:')}{scene.displayName}
            {scene.teamName}
            {scene.via === 'manual'
                ? '수동 배치'
                : `${scene.price ?? 0}P 낙찰`}{:else if scene?.from === 'lot' && scene.to === 'unsold'}{scene.displayName}
            유찰{:else if scene?.to === 'lot'}{scene.displayName}
            {scene.revert ? '되돌림' : scene.from === 'unsold' ? '재경매' : '호명'}{/if}
    </p>

    {#if auction.history.length}
        <details class="panel group overflow-hidden">
            <summary
                class="flex min-h-9 cursor-pointer list-none items-center gap-2 px-3 text-ui font-semibold marker:content-none hover:bg-surface-hover focus-visible:-outline-offset-2 group-open:bg-surface-2 pointer-coarse:min-h-11"
            >
                <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    class="size-4 text-muted transition-transform group-open:rotate-90"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.5"
                >
                    <path d="m6 4 4 4-4 4" />
                </svg>
                경매 기록 ({auction.history.length})
            </summary>
            <div class="overflow-x-auto border-t border-line">
                <table class="data-table">
                    <caption class="sr-only">경매 기록</caption>
                    <thead>
                        <tr>
                            <th scope="col" class="py-2 text-right font-medium">순서</th>
                            <th scope="col" class="px-3 py-2 text-left font-medium">후보</th>
                            <th scope="col" class="px-3 py-2 text-left font-medium">결과</th>
                            <th scope="col" class="px-3 py-2 text-left font-medium">팀</th>
                            <th scope="col" class="py-2 text-right font-medium">가격</th>
                        </tr>
                    </thead>
                    <tbody>
                        {#each auction.history as entry (entry.id)}
                            <tr
                                class={['border-t border-line', entry.voided && 'text-muted']}
                                class:workflow-change={untrack(() => mounted)}
                                style:--change-color={scene ? `var(--color-${scene.tone})` : undefined}
                            >
                                <td class="py-2 text-right text-muted tabular-nums">{entry.order}</td>
                                <td class={['px-3 py-2 font-semibold', entry.voided && 'line-through']}>
                                    <span class="flex items-center gap-2">
                                        <PlayerFace
                                            name={entry.displayName}
                                            imageUrl={entry.iconUrl}
                                            size="sm"
                                        />
                                        {entry.displayName}
                                    </span>
                                </td>
                                <td class="px-3 py-2"
                                    >{RESULT[entry.result]}{entry.voided ? ' (되돌림)' : ''}</td
                                >
                                <td class="px-3 py-2">{entry.teamName ?? '-'}</td>
                                <td class="py-2 text-right font-semibold tabular-nums"
                                    >{entry.price === null ? '-' : `${entry.price}P`}</td
                                >
                            </tr>
                        {/each}
                    </tbody>
                </table>
            </div>
        </details>
    {/if}
</section>

{#if live}
    <CandidateListDialog
        bind:open={listOpen}
        {auction}
        {controls}
        {busy}
        onassign={assign}
        onassignCurrent={assignCurrent}
        onrestore={(participantId) => run('restore', { participantId })}
    />
{/if}

<style>
    @media (prefers-reduced-motion: no-preference) {
        .emptied {
            animation: emptied var(--duration-state) ease-out 210ms backwards;
        }
        /* 작업판 테두리와 왼쪽 열의 바탕은 유지하고 새 내용만 드러낸다. */
        .opening [aria-labelledby='open-lot'] > div,
        .opening [aria-labelledby='candidates'] > div {
            animation: emptied var(--duration-state) var(--ease-arrive) backwards;
        }
    }
    @keyframes emptied {
        from {
            opacity: 0;
        }
    }

    /* 남은 시간에 따라 파랑 → 주황 → 빨강으로 끊김 없이 물든다. 막대 안에는 빛이 반복해서 지나간다. */
    .clock-fill {
        background-color: var(--color-nexus);
        background-image: linear-gradient(
            90deg,
            transparent,
            color-mix(in srgb, white 55%, transparent),
            transparent
        );
        background-size: 35% 100%;
        background-repeat: no-repeat;
        background-position: -50% 0;
    }

    /* 천천히 줄어드는 진행 막대와 색 변화는 어지럼을 주는 움직임이 아니다. 동작 줄이기에서도 초 단위로 끊지 않는다. */
    .clock-fill.running {
        animation:
            drain-clock var(--duration) linear forwards,
            clock-hue var(--duration) linear forwards;
    }
    .clock-text.running {
        animation: clock-hue-text var(--duration) linear forwards;
    }
    @media (prefers-reduced-motion: no-preference) {
        .clock-fill.running {
            animation:
                drain-clock var(--duration) linear forwards,
                clock-hue var(--duration) linear forwards,
                clock-shimmer 1.6s ease-in-out infinite;
        }
    }

    @keyframes clock-hue {
        from {
            background-color: var(--color-nexus);
        }
        60% {
            background-color: var(--color-warning);
        }
        to {
            background-color: var(--color-error);
        }
    }

    @keyframes clock-hue-text {
        from,
        30% {
            color: var(--color-ink);
        }
        70% {
            color: var(--color-warning);
        }
        to {
            color: var(--color-error);
        }
    }

    @keyframes clock-shimmer {
        from {
            background-position: -50% 0;
        }
        to {
            background-position: 150% 0;
        }
    }

    @keyframes drain-clock {
        from {
            transform: scaleX(1);
        }
        to {
            transform: scaleX(0);
        }
    }

    @media (width < 80rem) {
        .auction-live-grid {
            grid-template-rows: auto minmax(13rem, auto) minmax(3.5rem, auto) auto auto;
        }

        .auction-board :global(button) {
            scroll-margin-block-start: var(--candidate-height);
        }

        /* 입찰 입력으로 이동할 때 팀 이름이 포함된 제목도 고정 후보 아래에 남긴다. */
        .auction-board :global(input) {
            scroll-margin-block-start: calc(var(--candidate-height) + 2rem);
        }
    }
</style>
