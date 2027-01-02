<script lang="ts">
    import { flushSync, onDestroy, onMount, type Snippet } from 'svelte';
    import Button from '#lib/components/common/Button.svelte';
    import PlayerFace from '#lib/components/common/PlayerFace.svelte';
    import PositionIcon from '#lib/components/common/PositionIcon.svelte';
    import { resolveAuctionMotion } from '#lib/features/scrims/auction-motion.ts';
    import AuctionSpotlight from './AuctionSpotlight.svelte';
    import AuctionReveal from './AuctionReveal.svelte';
    import { isAuctionSourceStale } from '#lib/features/scrims/auction-live.ts';
    import {
        auctionPosition,
        formatMmr,
        formatSoloRank,
        winRate,
        type AuctionView,
        type AuctionPlayer
    } from '#lib/features/scrims/formation.ts';
    import AuctionTargetProfile from './AuctionTargetProfile.svelte';
    import type { DragState } from './drag.svelte.ts';

    let {
        player,
        profile,
        now,
        price,
        motion,
        controls,
        drag,
        timer,
        passAction,
        retry,
        entrance,
        entering = $bindable(false),
        height = $bindable(0)
    }: {
        player: AuctionPlayer;
        profile: AuctionView['openProfile'];
        now: number;
        price: AuctionView['openPriceHistory'];
        motion: AuctionView['openMotion'];
        controls: boolean;
        drag: DragState;
        timer: Snippet;
        passAction: Snippet;
        // 유찰 후보를 다시 올린 경우. 새 추첨과 구분한다.
        retry: boolean;
        // 방금 후보 풀에서 호명된 카드인지. 처음 열거나 새로고침한 화면에서는 등장 장면을 재생하지 않는다.
        entrance: boolean;
        entering?: boolean;
        height?: number;
    } = $props();

    let details = $state(false);
    // 동작 줄이기에서는 뒤집지 않고 같은 자리에서 교차 페이드한다. 처음 그릴 때는 재생하지 않는다.
    let toggled = $state(false);
    const tier = $derived(resolveAuctionMotion(price, motion));
    const staging = $derived(entering && !retry);
    let card: HTMLDivElement;
    let turn: Animation | undefined;
    const position = $derived(auctionPosition(player));
    const points = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });

    function finishEntrance() {
        entering = false;
    }

    // 전체 화면 연출도 경매판 조작을 가로채지 않고 첫 입력에서 바로 끝낸다.
    $effect(() => {
        if (!staging) return;
        const events = new AbortController();
        const options = { signal: events.signal, capture: true };
        // 다음 후보 버튼이 비활성화되면 포커스가 경매판 밖으로 옮겨질 수 있다.
        const fullscreen = card.querySelector('[popover]');
        const target = fullscreen ? document : card.closest('.auction-live-grid');
        target?.addEventListener('pointerdown', finishEntrance, options);
        target?.addEventListener('keydown', finishEntrance, options);
        document.addEventListener('visibilitychange', finishEntrance, options);
        matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', finishEntrance, options);
        // 영상의 첫 프레임 크기가 정해질 때 발생하는 resize는 캡처하지 않는다.
        window.addEventListener('resize', finishEntrance, { signal: events.signal });
        if (fullscreen) window.addEventListener('scroll', finishEntrance, options);
        return () => events.abort();
    });

    // 카드 전체가 세로축으로 뒤집힌다. 회전은 다른 모션보다 빠르게(약 0.5초) 끝낸다. 옆면이 되는 순간 앞·뒷면을 바꾸고 나머지 반을 돌아 정면으로 온다.
    function toggle() {
        entering = false;
        turn?.cancel();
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

    // 매물 하나당 최초 한 번만 재생한다. 전적 갱신과 상세 보기에는 같은 카드를 유지한다.
    onMount(() => {
        entering = entrance && !document.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!entering) return;
        if (retry) {
            const arrival = card.animate(
                [
                    { opacity: 0.6, transform: 'translateY(12px)' },
                    { opacity: 1, transform: 'none' }
                ],
                {
                    duration: 350,
                    easing: 'ease-out'
                }
            );
            arrival.onfinish = finishEntrance;
            return () => arrival.cancel();
        }
    });
    onDestroy(() => {
        entering = false;
        turn?.cancel();
    });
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
        data-tier={tier.id}
        data-staging={staging || undefined}
        style:--accent={`var(--color-auction-${tier.id})`}
        role="group"
        aria-label={`현재 매물 ${player.displayName}`}
        draggable={controls && !details}
        ondragstart={(event) => drag.start(event, player.participantId)}
        ondragend={() => drag.end()}
        class={[
            'summary panel relative isolate flex h-full flex-col gap-2 overflow-hidden px-3 py-2 xl:min-h-92 xl:p-4',
            controls && !details && 'cursor-grab active:cursor-grabbing',
            drag.id === player.participantId && 'opacity-70'
        ]}
    >
        {#if controls}{@render timer()}{/if}
        {#key details}<div
                class="face relative grid min-w-0 flex-1 content-between gap-3"
                class:show-back={details}
                class:swap={toggled}
            >
                {#if staging}
                    {#if tier.renderer === 'spotlight'}
                        {#key tier.id}
                            <AuctionSpotlight {player} motion={tier} onfinish={finishEntrance} />
                        {/key}
                    {:else}
                        <AuctionReveal {tier} {position} onfinish={finishEntrance} />
                    {/if}
                {/if}
                <div class="flex min-w-0 items-center gap-3">
                    <!-- 상황판 위의 선수 말. 낙찰·배치·유찰 장면에서 이 초상이 자리를 옮긴다. -->
                    <div class="portrait" data-token={player.participantId}>
                        <PlayerFace name={player.displayName} imageUrl={player.iconUrl} size="lg" />
                    </div>
                    <div class="min-w-0">
                        <p
                            data-player-name
                            class="w-fit max-w-full text-2xl leading-tight font-bold tracking-tight wrap-anywhere xl:text-[1.75rem]"
                        >
                            {player.displayName}
                        </p>
                        <div class="badges flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                            {#if retry}<span class="text-nexus">재경매</span>{/if}
                            <span class="inline-flex items-center gap-1 text-role-gold">
                                {#if position.lane}<PositionIcon position={position.lane} size="sm" />{/if}
                                {position.label}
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
                        <dd>{formatMmr(position.mmr)}</dd>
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
        border-radius: var(--radius-form);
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

    .summary {
        --edge: color-mix(in srgb, var(--accent) 72%, var(--color-ink));
        border-color: color-mix(in srgb, var(--accent) 55%, var(--color-line));
        background:
            linear-gradient(155deg, color-mix(in srgb, var(--accent) 14%, transparent), transparent 44%),
            var(--color-surface);
    }
    .summary::before {
        content: '';
        position: absolute;
        z-index: -1;
        inset: 0;
        background: url('../../assets/auction/foil.webp') center / cover;
        mix-blend-mode: luminosity;
        opacity: 0.08;
        pointer-events: none;
    }
    .portrait {
        box-shadow:
            0 0 0 2px var(--color-surface),
            0 0 0 3px var(--edge);
    }
    [data-staging] :is(.portrait, [data-player-name]) {
        position: relative;
        z-index: 2;
        pointer-events: none;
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
