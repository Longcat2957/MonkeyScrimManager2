<script lang="ts">
    import { flushSync, onDestroy, type Snippet } from 'svelte';
    import Button from '#lib/components/common/Button.svelte';
    import PlayerFace from '#lib/components/common/PlayerFace.svelte';
    import PositionIcon from '#lib/components/common/PositionIcon.svelte';
    import { POSITIONS } from '#lib/features/labels.ts';
    import { isAuctionSourceStale } from '#lib/features/scrims/auction-live.ts';
    import {
        formatMmr,
        formatSoloRank,
        winRate,
        type AuctionView,
        type FormationPlayer
    } from '#lib/features/scrims/formation.ts';
    import AuctionTargetProfile from './AuctionTargetProfile.svelte';
    import type { DragState } from './drag.svelte.ts';

    let {
        player,
        profile,
        now,
        price,
        controls,
        drag,
        timer,
        passAction,
        retry,
        entrance,
        height = $bindable(0)
    }: {
        player: FormationPlayer;
        profile: AuctionView['openProfile'];
        now: number;
        price: AuctionView['openPriceHistory'];
        controls: boolean;
        drag: DragState;
        timer: Snippet;
        passAction: Snippet;
        // 유찰 후보를 다시 올린 경우. 새 추첨과 구분한다.
        retry: boolean;
        // 방금 후보 풀에서 호명된 카드인지. 처음 열거나 새로고침한 화면에서는 등장 장면을 재생하지 않는다.
        entrance: boolean;
        height?: number;
    } = $props();

    let details = $state(false);
    // 동작 줄이기에서는 뒤집지 않고 같은 자리에서 교차 페이드한다. 처음 그릴 때는 재생하지 않는다.
    let toggled = $state(false);
    // 한 번 뒤집은 뒤에는 앞면이 다시 그려져도 호명 때의 초상 등장과 핑을 재생하지 않는다.
    let flipped = $state(false);
    let card: HTMLDivElement;
    let turn: Animation | undefined;
    const lane = $derived(player.positions[0] ?? profile?.mainLane);
    const laneName = $derived(POSITIONS.find((position) => position.key === lane)?.text);
    const points = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });

    // 카드 전체가 세로축으로 뒤집힌다. 회전은 다른 모션보다 빠르게(약 0.5초) 끝낸다. 옆면이 되는 순간 앞·뒷면을 바꾸고 나머지 반을 돌아 정면으로 온다.
    function toggle() {
        turn?.cancel();
        flipped = true;
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
            toggled = true;
            details = !details;
            return;
        }
        const root = getComputedStyle(document.documentElement);
        const state = parseFloat(root.getPropertyValue('--duration-state')) || 350;
        const edge = details ? -90 : 90;
        const face = (degrees: number, scale = 1) =>
            `perspective(60rem) rotateY(${degrees}deg) scale(${scale})`;
        const away = card.animate([{ transform: face(0) }, { transform: face(edge, 0.94) }], {
            duration: state * 0.5,
            easing: root.getPropertyValue('--ease-leave').trim() || 'ease-in',
            fill: 'forwards'
        });
        turn = away;
        away.onfinish = () => {
            flushSync(() => (details = !details));
            turn = card.animate([{ transform: face(-edge, 0.94) }, { transform: face(0) }], {
                duration: state * 0.8,
                easing: root.getPropertyValue('--ease-arrive').trim() || 'ease-out'
            });
            away.cancel();
        };
    }

    onDestroy(() => turn?.cancel());
</script>

{#snippet priceSummary()}
    {#if price}
        <span class="text-ink-2">역대 평균 낙찰가</span>
        <span class="inline-flex items-baseline gap-2 whitespace-nowrap tabular-nums">
            <strong class="text-lg leading-none">{points.format(price.average)}P</strong>
            <span class="text-xs text-muted">({price.count}회)</span>
        </span>
    {:else}
        <span class="text-muted">유상 낙찰 기록 없음</span>
    {/if}
{/snippet}

<div
    class="sticky top-(--app-header-height) z-20 mx-2 overflow-clip rounded-box xl:relative xl:top-auto xl:z-auto xl:mx-0"
>
    <!-- 운영자는 이 카드를 팀 패널로 끌어 가격 없이 배치할 수 있다. -->
    <div
        bind:this={card}
        bind:clientHeight={height}
        data-lot-card
        class:called={entrance}
        role="group"
        aria-label={`현재 매물 ${player.displayName}`}
        draggable={controls && !details}
        ondragstart={(event) => drag.start(event, player.participantId)}
        ondragend={() => drag.end()}
        class={[
            'summary panel relative flex h-full flex-col gap-2 overflow-hidden bg-selected px-3 py-2 xl:min-h-92 xl:p-4',
            controls && !details && 'cursor-grab active:cursor-grabbing',
            drag.id === player.participantId ? 'border-nexus opacity-70' : 'border-nexus/40'
        ]}
    >
        {#if controls}{@render timer()}{/if}
        {#key details}<div
                class="relative grid min-w-0 flex-1 content-between gap-3"
                class:show-back={details}
                class:swap={toggled}
            >
                <div class="flex min-w-0 items-center gap-3">
                    <!-- 상황판 위의 선수 말. 낙찰·배치·유찰 장면에서 이 초상이 자리를 옮긴다. -->
                    <div
                        class="portrait"
                        class:ping={entrance && !flipped}
                        class:rising={entrance && !flipped}
                        data-token={player.participantId}
                    >
                        <PlayerFace name={player.displayName} imageUrl={player.iconUrl} size="lg" />
                    </div>
                    <div class="min-w-0">
                        <p
                            class="text-2xl leading-tight font-bold tracking-tight wrap-anywhere xl:text-[1.75rem]"
                        >
                            {player.displayName}
                        </p>
                        <div class="badges flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                            {#if retry}<span class="text-nexus">재경매</span>{/if}
                            <span class="inline-flex items-center gap-1 text-role-gold">
                                {#if lane}<PositionIcon position={lane} size="sm" />{player.positions.length
                                        ? '희망'
                                        : '주력'}
                                    {laneName}{:else}포지션 미확인{/if}
                            </span>
                        </div>
                        {#if profile?.riot?.pending}
                            <p class="mt-1 text-xs text-muted">Riot 전적 갱신 중</p>
                        {/if}
                    </div>
                </div>
                {#if profile?.riot?.rank}
                    {@const rank = profile.riot.rank}
                    <dl aria-label="솔로랭크" class="grid grid-cols-2 gap-x-3 tabular-nums">
                        <div>
                            <dt class="text-xs text-muted">
                                {isAuctionSourceStale(rank, now) ? '최근 확인 티어' : '현재 티어'}
                            </dt>
                            <dd class="mt-0.5 text-sm font-semibold">
                                {rank.current ? formatSoloRank(rank.current) : '배치 전'}
                            </dd>
                        </div>
                        <div>
                            <dt class="text-xs text-muted">최고 티어</dt>
                            <dd class="mt-0.5 text-sm font-semibold">
                                {rank.peak ? formatSoloRank(rank.peak) : '기록 없음'}
                            </dd>
                        </div>
                    </dl>
                {/if}
                <dl class="stats flex divide-x divide-line-strong border-t border-line pt-3 tabular-nums">
                    <div>
                        <dt>MMR</dt>
                        <dd>{formatMmr(lane ? player.mmr[lane] : null)}</dd>
                    </div>
                    {#if profile?.summary?.games}
                        <div>
                            <dt>시즌 전적</dt>
                            <dd>{profile.summary.wins}승 {profile.summary.losses}패</dd>
                        </div>
                        <div>
                            <dt>승률</dt>
                            <dd>{winRate(profile.summary.games, profile.summary.wins)}</dd>
                        </div>
                    {/if}
                </dl>
                {#if profile?.championRecords.length}
                    <div class="hidden border-t border-line pt-3 xl:block">
                        <h4 class="text-xs font-semibold text-ink-2">내전 주력 챔피언</h4>
                        <ul class="mt-2 divide-y divide-line">
                            {#each profile.championRecords.slice(0, 3) as record (record.champion.id)}
                                <li class="flex min-w-0 items-center gap-2 py-1 text-ui">
                                    {#if record.champion.iconUrl}<img
                                            class="size-6 shrink-0 rounded-small"
                                            src={record.champion.iconUrl}
                                            alt=""
                                            draggable="false"
                                        />{/if}
                                    <span class="min-w-0 flex-1 font-semibold wrap-anywhere"
                                        >{record.champion.name}</span
                                    >
                                    <span class="shrink-0 text-xs text-muted tabular-nums"
                                        >{record.games}게임</span
                                    >
                                </li>
                            {/each}
                        </ul>
                    </div>
                {/if}
                {#if details}
                    <div class="back absolute inset-0 flex flex-col overflow-hidden">
                        <AuctionTargetProfile {player} {profile} {now} {priceSummary} />
                    </div>
                {/if}
            </div>{/key}
    </div>
</div>
<!-- 유찰은 현재 매물 칸 하단에 고정해 카드 길이와 상관없이 같은 자리에 둔다. -->
<div class="flex items-center gap-2 bg-surface px-3 pt-2 pb-3 xl:-mx-2 xl:-mb-2">
    <Button
        size="sm"
        variant="quiet"
        aria-expanded={details}
        aria-controls={details ? 'auction-target-profile' : undefined}
        onclick={toggle}
    >
        {details ? '상세 접기' : '상세 보기'}
    </Button>
    {#if controls}{@render passAction()}{/if}
</div>

<style>
    .portrait {
        flex: none;
        pointer-events: none;
    }
    .badges {
        margin-top: 0.25rem;
    }
    .show-back > :not(.back) {
        visibility: hidden;
    }
    .stats > div {
        flex: 1;
        min-width: 0;
        padding-inline: 0.75rem;
    }
    .stats > :first-child {
        padding-inline-start: 0;
    }
    .stats > :nth-child(2) {
        flex-grow: 1.5;
    }
    .stats > :last-child {
        padding-inline-end: 0;
    }
    .stats dt {
        font-size: 0.75rem;
        color: var(--color-muted);
    }
    .stats dd {
        margin-top: 0.125rem;
        font-size: 1.125rem;
        line-height: 1.25;
        font-weight: 700;
    }
    @media (width >= 80rem) {
        .portrait :global(:first-child) {
            width: 4.5rem;
            height: 4.5rem;
        }
    }

    /* 호명: 카드가 후보 풀 쪽(아래)에서 올라오고, 초상이 뒤따라 자리를 잡으며, 카드 바탕의 시안색이 가라앉는다.
       경매의 가장 큰 장면이라 공통 시간보다 25% 느리게(--called-pace) 재생한다. */
    .called {
        --called-pace: 1.25;
        animation:
            called-rise calc(var(--duration-enter) * var(--called-pace)) var(--ease-arrive) both,
            called-tint calc(var(--duration-settle) * var(--called-pace)) ease-out;
    }
    .called .portrait.rising {
        /* 카드 바탕이 시안색으로 물든 동안에도 보이도록 글자색 링을 쓴다. */
        --ping-color: var(--color-ink);
        --ping-delay: calc(300ms * var(--called-pace));
        --ping-gap: calc(240ms * var(--called-pace));
        --ping-duration: calc(var(--duration-settle) * var(--called-pace));
        animation: called-token calc(var(--duration-enter) * var(--called-pace)) var(--ease-arrive)
            calc(160ms * var(--called-pace)) both;
    }
    /* 카드가 자리를 잡는 동안 시안 빛줄기가 한 번 지나간다. */
    .called::after {
        content: '';
        position: absolute;
        inset: 0;
        pointer-events: none;
        background: linear-gradient(
            105deg,
            transparent 35%,
            color-mix(in srgb, var(--color-nexus) 30%, transparent) 50%,
            transparent 65%
        );
        transform: translateX(110%);
        animation: called-glint calc(var(--duration-move) * var(--called-pace)) ease-in-out
            calc(120ms * var(--called-pace)) both;
    }
    @media (prefers-reduced-motion: reduce) {
        .called {
            animation:
                called-fade calc(var(--duration-state) * var(--called-pace)) ease-out both,
                called-tint calc(var(--duration-settle) * var(--called-pace)) ease-out;
        }
        .called .portrait.rising {
            animation: none;
        }
        .called::after {
            display: none;
        }
    }
    @keyframes called-glint {
        from {
            transform: translateX(-110%);
        }
        to {
            transform: translateX(110%);
        }
    }
    @keyframes called-rise {
        from {
            opacity: 0;
            transform: translateY(3rem);
        }
    }
    @keyframes called-fade {
        from {
            opacity: 0;
        }
    }
    @keyframes called-token {
        from {
            opacity: 0;
            transform: translateY(1.5rem) scale(0.7);
        }
    }
    @keyframes called-tint {
        from {
            background-color: color-mix(in srgb, var(--color-nexus) 34%, var(--color-surface));
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .swap {
            animation: swap var(--duration-state) var(--ease-arrive);
        }
    }
    @keyframes swap {
        from {
            opacity: 0;
        }
    }
</style>
