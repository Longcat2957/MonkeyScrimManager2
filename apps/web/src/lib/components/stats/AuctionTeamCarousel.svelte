<script lang="ts">
    import Button from '#lib/components/common/Button.svelte';
    import PlayerFace from '#lib/components/common/PlayerFace.svelte';
    import type { LedgerPerson, LedgerSigning } from '#lib/features/stats/auction-ledger.ts';
    import { integer, percent } from '#lib/features/players/format.ts';

    let {
        teams,
        replay
    }: {
        teams: {
            id: string;
            auctionId: string;
            title: string;
            teamName: string;
            captain: LedgerPerson | null;
            budget: number;
            spent: number;
            remaining: number;
            largest: { name: string; price: number } | null;
            roster: LedgerSigning[];
        }[];
        replay: (auctionId: string) => string;
    } = $props();
    const point = (value: number) => `${integer(value)}P`;
    const share = (price: number, budget: number) => percent(price / budget);
    let track = $state<HTMLDivElement>();
    let active = $state(0);

    function move(index: number) {
        const slide = track?.children[index] as HTMLElement | undefined;
        if (slide) track?.scrollTo({ left: slide.offsetLeft });
    }

    function sync() {
        if (!track?.clientWidth) return;
        active = Math.min(teams.length - 1, Math.max(0, Math.round(track.scrollLeft / track.clientWidth)));
    }
</script>

<section aria-labelledby="teams" aria-roledescription="캐러셀" class="min-w-0">
    <header class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="teams" class="text-base font-bold">팀장으로 꾸린 팀</h2>
        {#if teams.length > 1}
            <div class="flex items-center gap-1.5">
                <Button
                    variant="quiet"
                    size="sm"
                    ariaLabel="이전 팀"
                    disabled={active === 0}
                    onclick={() => move(active - 1)}
                >
                    <svg
                        aria-hidden="true"
                        viewBox="0 0 16 16"
                        class="size-4"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.5"><path d="m10 3-5 5 5 5" /></svg
                    >
                </Button>
                <span aria-live="polite" aria-atomic="true" class="text-xs text-muted tabular-nums"
                    >{active + 1} / {teams.length}</span
                >
                <Button
                    variant="quiet"
                    size="sm"
                    ariaLabel="다음 팀"
                    disabled={active === teams.length - 1}
                    onclick={() => move(active + 1)}
                >
                    <svg
                        aria-hidden="true"
                        viewBox="0 0 16 16"
                        class="size-4"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.5"><path d="m6 3 5 5-5 5" /></svg
                    >
                </Button>
            </div>
        {/if}
    </header>
    <div
        bind:this={track}
        onscroll={sync}
        class="relative flex min-w-0 snap-x snap-mandatory items-start overflow-x-auto overscroll-x-contain rounded-box border border-line bg-surface [scrollbar-width:thin] motion-safe:scroll-smooth"
    >
        {#each teams as team, index (team.id)}
            <article aria-label={team.title} class="w-full min-w-0 shrink-0 snap-start snap-always">
                <h3 class="grid gap-1 border-b border-line bg-surface-2 px-4 py-4 @min-[45rem]:px-6">
                    <strong class="text-base font-bold leading-snug wrap-anywhere @min-[45rem]:text-lg"
                        >{team.teamName}</strong
                    >
                    <span class="text-ui font-normal leading-snug wrap-anywhere text-ink-2">{team.title}</span
                    >
                </h3>
                <div
                    class="grid min-w-0 gap-5 bg-surface p-4 @min-[45rem]:grid-cols-[minmax(14rem,0.8fr)_minmax(0,1.2fr)] @min-[45rem]:gap-8 @min-[45rem]:p-6"
                >
                    <div class="min-w-0">
                        <dl class="grid grid-cols-2 gap-x-4 gap-y-4 tabular-nums">
                            <div class="col-span-2">
                                <dt class="text-xs font-medium text-ink-2">총지출</dt>
                                <dd
                                    class="mt-1 text-title leading-none font-bold @min-[45rem]:text-[1.6875rem]"
                                >
                                    {point(team.spent)}
                                </dd>
                            </div>
                            <div>
                                <dt class="text-xs text-muted">시작 예산</dt>
                                <dd class="mt-1 text-sm leading-tight font-semibold">{point(team.budget)}</dd>
                            </div>
                            <div>
                                <dt class="text-xs text-muted">잔액</dt>
                                <dd class="mt-1 text-sm leading-tight font-semibold">
                                    {point(team.remaining)}
                                </dd>
                            </div>
                            {#if team.largest}
                                <div class="col-span-2 border-t border-line pt-3">
                                    <dt class="text-xs text-muted">최고가 영입</dt>
                                    <dd
                                        class="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-ui font-semibold"
                                    >
                                        <span class="min-w-0 wrap-anywhere">{team.largest.name}</span>
                                        <span>{point(team.largest.price)}</span>
                                        {#if team.budget > 0}<span class="text-xs font-normal text-muted"
                                                >예산의 {share(team.largest.price, team.budget)}</span
                                            >{/if}
                                    </dd>
                                </div>
                            {/if}
                        </dl>
                        <a
                            class="mt-3 inline-flex min-h-11 items-center py-1 text-xs font-semibold text-nexus underline underline-offset-4"
                            tabindex={index === active ? undefined : -1}
                            href={replay(team.auctionId)}
                            aria-label={`${team.title} 경매 리플레이`}>경매 리플레이</a
                        >
                    </div>
                    <div class="min-w-0">
                        <h4 class="mb-2 text-sm font-bold">팀 명단</h4>
                        <ul class="divide-y divide-line text-ui">
                            {#if team.captain}
                                <li class="flex min-h-12 items-center gap-2.5 py-2.5">
                                    <PlayerFace
                                        name={team.captain.name}
                                        imageUrl={team.captain.avatarUrl}
                                        size="sm"
                                    />
                                    <span class="min-w-0 wrap-anywhere">{team.captain.name}</span>
                                    <span class="ml-auto shrink-0 text-xs text-muted">팀장</span>
                                </li>
                            {/if}
                            {#each team.roster as member (member.id)}
                                <li class="flex min-h-12 items-center gap-2.5 py-2.5 tabular-nums">
                                    <span class="shrink-0 text-xs text-muted">{member.order}번째</span>
                                    <PlayerFace
                                        name={member.player.name}
                                        imageUrl={member.player.avatarUrl}
                                        size="sm"
                                    />
                                    <span class="min-w-0 wrap-anywhere">
                                        {member.player.name}
                                        {#if member.price !== null && member.buyer?.id !== team.captain?.id}
                                            <small class="flex items-center gap-1 text-xs text-muted">
                                                {#if member.buyer}
                                                    <PlayerFace
                                                        name={member.buyer.name}
                                                        imageUrl={member.buyer.avatarUrl}
                                                        size="sm"
                                                    />
                                                {/if}
                                                <span>낙찰 팀장 {member.buyer?.name ?? '미확인'}</span>
                                            </small>
                                        {/if}
                                    </span>
                                    <strong class="ml-auto shrink-0 text-ui font-bold @min-[45rem]:text-sm"
                                        >{member.price === null ? '수동 배정' : point(member.price)}</strong
                                    >
                                </li>
                            {/each}
                        </ul>
                    </div>
                </div>
            </article>
        {/each}
    </div>
</section>
