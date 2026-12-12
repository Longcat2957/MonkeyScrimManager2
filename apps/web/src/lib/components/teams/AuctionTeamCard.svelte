<script lang="ts">
    import { onMount, untrack } from 'svelte';
    import Button from '#lib/components/common/Button.svelte';
    import PlayerFace from '#lib/components/common/PlayerFace.svelte';
    import RollingNumber from '#lib/components/common/RollingNumber.svelte';
    import TextField from '#lib/components/common/TextField.svelte';
    import { POSITIONS } from '#lib/features/labels.ts';
    import { bestMmr, formatMmr, TEAM_SIZE, type AuctionTeamView } from '#lib/features/scrims/formation.ts';
    import type { AuctionScene } from '#lib/features/scrims/auction-motion.ts';
    import type { DragState } from './drag.svelte.ts';

    type Props = {
        team: AuctionTeamView;
        // 운영자가 진행 중인 경매에서는 입찰 줄을 유지하고 후보 대기 중에는 비활성화한다.
        bidding: boolean;
        busy: boolean;
        // 현재 후보·유찰 후보를 이 패널로 끌어 놓으면 가격 없이 배치한다.
        drag: DragState;
        // 이 팀의 입찰가 입력값. 후보가 바뀌면 보드가 비운다.
        bid: string;
        // 마지막으로 입찰가가 실제로 바뀐 팀인지. 바뀌었으면 true, 지우거나 무효로 만들었으면 false를 알린다.
        recent: boolean;
        onbid: (changed: boolean) => void;
        // 방금 이 팀으로 온 선수와, 그 선수의 말이 실제로 날아왔는지.
        arrival: AuctionScene | null;
        flight: boolean;
        // 다음 호명 전까지 남기는 직전 영입 선수.
        latest: string | null;
        onaward: (price: number) => void;
    };

    let {
        team,
        bidding,
        busy,
        drag,
        bid = $bindable(''),
        recent,
        onbid,
        arrival,
        flight,
        latest,
        onaward
    }: Props = $props();

    // 같은 증감 조작을 터치와 키보드에서도 바로 사용할 수 있다.
    const STEPS = [-50, -10, 10, 50];
    const full = $derived(team.members.length >= TEAM_SIZE);
    const price = $derived(/^\d+$/.test(bid.trim()) ? Number(bid) : null);
    const overBudget = $derived(price !== null && price > team.remainingPoints);
    const bidError = $derived(
        overBudget
            ? '남은 포인트를 넘어요'
            : bid.trim() && price === null
              ? '0 이상의 정수를 입력해 주세요'
              : ''
    );
    const captain = $derived(team.members.find((member) => member.via === 'captain')?.player ?? null);
    const laneText = (key: string | undefined) =>
        POSITIONS.find((position) => position.key === key)?.text ?? '포지션 미정';

    // 첫 명단은 그대로 두고, 이후 새로 낙찰·배치된 행만 한 번 강조한다.
    let mounted = $state(false);
    onMount(() => {
        mounted = true;
    });

    const parse = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value) : null);

    // 증감 버튼으로 바꾼 입찰가는 입력 칸 위에서 숫자를 돌려 보여 주고, 멈추면 다시 입력 칸 글자를 보인다.
    let rolling = $state(false);

    function edit(value: string) {
        rolling = false;
        const previous = price;
        const next = parse(value);
        bid = value;
        if (next === null || next > team.remainingPoints) onbid(false);
        else if (next !== previous) onbid(true);
    }

    function adjust(delta: number) {
        if (busy || !bidding || full) return;
        const previous = price;
        bid = String(Math.max(0, Math.min(team.remainingPoints, (price ?? 0) + delta)));
        if (parse(bid) === previous) return;
        rolling = true;
        onbid(true);
    }
</script>

<!-- 팀 한 칸: 이름·팀장, 남은 포인트, 인원 막대, 입찰 입력, 팀원. 작업판 안에서 다른 팀과 1px 경계로 붙는다. -->
<section
    aria-labelledby={`auction-${team.id}`}
    class={[
        'metal-edge flex min-h-0 min-w-0 flex-col gap-2 p-3 transition-colors',
        drag.over === team.id ? 'bg-selected ring-2 ring-nexus ring-inset' : 'bg-surface'
    ]}
    ondragover={(event) => drag.enter(event, team.id)}
    ondragleave={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
            drag.leave(team.id);
    }}
    ondrop={(event) => drag.drop(event, team.id)}
>
    <header class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <div class="flex min-w-0 flex-col gap-1">
            <h3 id={`auction-${team.id}`} class="flex min-w-0 items-center gap-1.5">
                <span
                    class={[
                        'team-name max-w-[60%] truncate rounded-small px-1.5 py-0.5 text-lg leading-snug font-bold',
                        recent
                            ? 'bg-selected text-nexus ring-1 ring-nexus ring-inset'
                            : 'bg-surface-2 text-ink'
                    ]}>{team.name}</span
                >
                <span class="truncate text-base font-semibold tracking-tight"
                    >{captain?.displayName ?? '팀장 미지정'}</span
                >
            </h3>
            <span class="text-xs text-muted tabular-nums">시작 {team.startPoints}P</span>
        </div>
        <span class="shrink-0 text-right">
            <strong class="flex items-baseline justify-end font-brand text-xl leading-none font-bold"
                ><RollingNumber value={team.remainingPoints} /><span class="ml-0.5 text-xs">P</span></strong
            >
            <span class="block text-xs text-muted">남음</span>
        </span>
    </header>

    <div class="flex items-center gap-2">
        <span class={['shrink-0 text-xs font-medium tabular-nums', full ? 'text-success' : 'text-muted']}
            >인원 {team.members.length}/{TEAM_SIZE}</span
        >
        <span aria-hidden="true" class="grid flex-1 grid-cols-5 gap-1">
            {#each Array.from({ length: TEAM_SIZE }, (_, index) => index) as index (index)}
                <span
                    class={[
                        'h-1.5 rounded-small border transition-colors duration-(--duration-state)',
                        index < team.members.length
                            ? full
                                ? 'border-success bg-success'
                                : 'border-nexus bg-nexus'
                            : 'border-line bg-surface-2'
                    ]}
                ></span>
            {/each}
        </span>
    </div>

    {#if bidding && !full}
        <!-- 입찰 줄은 경매 중 가장 자주 누르는 곳이라 다른 조작보다 크게 둔다. -->
        <div
            class={[
                '-mx-3 flex flex-col gap-1.5 border-y border-line px-3 py-2',
                drag.id && 'pointer-events-none',
                drag.over === team.id ? 'bg-transparent' : 'bg-surface-2'
            ]}
        >
            <div class="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
                <div
                    class={[
                        'bid min-w-0 [&_input]:bg-surface [&_input]:text-[1.375rem] [&_input]:leading-tight [&_input]:font-semibold [&_input]:tabular-nums [&_input:enabled:not([aria-invalid]):hover]:border-nexus',
                        recent && '[&_input:not([aria-invalid])]:border-nexus',
                        rolling && '[&_input]:text-transparent'
                    ]}
                >
                    {#snippet marker()}
                        <!-- 자리를 미리 잡아 두어 표시가 옮겨 가도 입력 칸이 움직이지 않는다. -->
                        <span
                            class:invisible={!recent}
                            aria-hidden={!recent}
                            class="text-xs font-semibold text-nexus">최근 입력</span
                        >
                    {/snippet}
                    {#snippet roller()}
                        <RollingNumber
                            value={price ?? 0}
                            class={`text-[1.375rem] leading-tight font-semibold text-ink ${rolling ? '' : 'invisible'}`}
                            onsettled={() => (rolling = false)}
                        />
                    {/snippet}
                    <TextField
                        label={`${team.name} 입찰가`}
                        labelEnd={marker}
                        overlay={roller}
                        inputmode="numeric"
                        placeholder="입찰가"
                        bind:value={() => bid, edit}
                        disabled={busy}
                        error={bidError}
                    />
                </div>
                <Button
                    variant="primary"
                    class="px-4 text-sm"
                    disabled={busy || price === null || overBudget}
                    onclick={() => price !== null && onaward(price)}
                >
                    낙찰<span class="sr-only"> {team.name}</span>
                </Button>
            </div>
            <div role="group" aria-label={`${team.name} 입찰가 조정`} class="grid grid-cols-4 gap-1">
                {#each STEPS as step (step)}
                    <Button
                        variant="secondary"
                        class="w-full px-1 font-brand text-sm font-bold tabular-nums"
                        disabled={busy}
                        onclick={() => adjust(step)}
                    >
                        {step > 0 ? '+' : '−'}{Math.abs(step)}<span class="sr-only">
                            {team.name} 입찰가 {Math.abs(step)}포인트 {step > 0 ? '올리기' : '내리기'}</span
                        >
                    </Button>
                {/each}
            </div>
        </div>
    {/if}

    <ul
        class={[
            'flex min-h-0 flex-col divide-y divide-line overflow-y-auto',
            (!bidding || full) && 'border-t border-line'
        ]}
        aria-label={`${team.name} 팀원`}
    >
        {#each team.members as member (`${member.player.participantId}:${member.via}:${member.price}`)}
            {@const placed = untrack(() => mounted && member.via !== 'captain')}
            {@const landing = arrival?.participantId === member.player.participantId}
            {@const marked = latest === member.player.participantId}
            <!-- 새 행은 말이 착지하는 시점에 결과 색으로 가라앉고, 직전 영입은 다음 호명까지 테두리와 색으로 남는다. -->
            <li
                class={[
                    'flex items-center gap-2.5 rounded-small px-1 py-1.5',
                    marked && (member.via === 'manual' ? 'latest-manual' : 'latest-sold')
                ]}
                class:workflow-change={placed}
                style:--change-color={landing ? `var(--color-${arrival?.tone})` : undefined}
                style:--change-delay={landing && flight ? '420ms' : undefined}
                data-latest={marked ? member.via : undefined}
            >
                <span
                    class="shrink-0"
                    class:ping={landing}
                    style:--ping-color={landing ? `var(--color-${arrival?.tone})` : undefined}
                    style:--ping-delay={landing && flight ? '420ms' : undefined}
                    data-token={member.player.participantId}
                >
                    <PlayerFace name={member.player.displayName} imageUrl={member.player.iconUrl} size="sm" />
                </span>
                <span class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-sm font-semibold">{member.player.displayName}</span>
                    {#if marked}<span class="sr-only">방금 영입</span>{/if}
                    <span class="truncate text-xs text-muted tabular-nums"
                        >{laneText(member.player.positions[0])} · MMR {formatMmr(
                            bestMmr(member.player)
                        )}</span
                    >
                </span>
                <span
                    class={[
                        'chip shrink-0 rounded-sm px-1.5 py-0.5 text-right text-xs font-semibold tabular-nums',
                        member.via === 'captain' && 'bg-surface-2 text-ink-2',
                        member.via === 'auction' && 'font-brand text-ui text-ink-2',
                        member.via === 'manual' && 'bg-info/10 text-info'
                    ]}
                >
                    {member.via === 'captain'
                        ? '팀장'
                        : member.via === 'manual'
                          ? '수동'
                          : `${member.price}P`}
                </span>
            </li>
        {:else}
            <li class="py-3 text-center text-sm text-muted">아직 없음</li>
        {/each}
    </ul>
</section>

<style>
    .team-name {
        transition:
            color var(--duration-state) ease-out,
            background-color var(--duration-state) ease-out;
    }
    .bid :global(input) {
        transition: border-color var(--duration-state) ease-out;
    }
    .latest-sold {
        --latest: var(--color-success);
    }
    .latest-manual {
        --latest: var(--color-info);
    }
    [data-latest] {
        background-color: color-mix(in srgb, var(--latest) 12%, var(--color-surface));
        box-shadow: inset 0 0 0 1px var(--latest);
    }
    [data-latest] > .chip {
        color: var(--latest);
    }
    /* 말이 날아오는 동안에는 표시를 비워 두고, 착지하는 순간 결과 색이 칠해진다. */
    [data-latest]:global(.workflow-change) {
        animation:
            latest-wait var(--change-delay, 0ms) step-end,
            workflow-change var(--duration-settle) ease-out var(--change-delay, 0ms);
    }
    @keyframes latest-wait {
        from {
            background-color: transparent;
            box-shadow: none;
        }
    }
</style>
