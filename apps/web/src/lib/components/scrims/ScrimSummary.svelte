<script lang="ts">
    import type { Snippet } from 'svelte';
    import { page } from '$app/state';
    import StatusTag from '#lib/components/common/StatusTag.svelte';
    import { formatSchedule, formationMethodLabel, SCRIM_STATUS } from '#lib/features/labels.ts';
    import type { ScrimContext } from '#lib/features/scrims/types.ts';
    import { scrimNavItems } from '#lib/components/layout/navigation.ts';
    import type { NavItem } from '#lib/components/layout/navigation.ts';

    type Props = {
        scrim: ScrimContext;
        navigation?: NavItem[];
        headingLevel?: 1 | 2 | 3;
        // 현재 단계 노드 안에 둘 다음 행동.
        action?: Snippet;
        // 제목 줄 오른쪽에 둘 운영 메뉴.
        menu?: Snippet;
        // 현재 단계 아래에 쓸 짧은 사유. 예: 선발 정원 충족
        activeReason?: string;
    };

    let { scrim, navigation, headingLevel = 1, action, menu, activeReason = '' }: Props = $props();

    const status = $derived(SCRIM_STATUS[scrim.status]);
    const items = $derived(
        navigation ?? (page.data.guild ? scrimNavItems(page.data.guild.id, scrim, page.url.pathname) : [])
    );
    const meta = $derived(
        [
            formatSchedule(scrim.scheduledAt),
            `${scrim.teamCount}팀`,
            scrim.canManage && scrim.formationMethod && formationMethodLabel(scrim.formationMethod)
        ].filter((item): item is string => Boolean(item))
    );
</script>

{#snippet stepLabel(item: NavItem, number: number, hint: string)}
    <span class={['flex min-w-0 items-center gap-2', item.current && action && 'max-md:min-h-10']}>
        <span
            class={[
                'grid size-[26px] shrink-0 place-items-center rounded-[5px] border font-brand text-base font-bold',
                item.current
                    ? 'border-nexus bg-nexus text-nexus-ink'
                    : item.done
                      ? 'border-nexus text-nexus'
                      : 'border-line-strong text-muted'
            ]}
        >
            {#if item.done}
                <svg
                    aria-hidden="true"
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="3"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg
                >
            {:else}
                {number}
            {/if}
        </span>
        <span class="flex min-w-0 flex-col">
            <strong class="text-sm">{item.label}</strong>
            {#if hint}<span class="text-micro text-muted">{hint}</span>{/if}
        </span>
        {#if item.done}<span class="sr-only">완료한 단계</span>{/if}
    </span>
{/snippet}

<header
    data-scrim={scrim.id}
    data-scrim-stage={items.findIndex((item) => item.current)}
    class={['flex min-w-0 flex-col gap-3', !action && 'mb-4']}
>
    <div class="flex min-h-9 flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <svelte:element
            this={`h${headingLevel}`}
            class="min-w-0 self-start text-title font-bold tracking-[-0.02em] text-balance"
            >{scrim.title}</svelte:element
        >
        <StatusTag text={status.text} state={status.state} />
        <!-- 빛줄기가 지나가도 날짜와 편성 정보의 작은 글자는 바탕색 위에서 읽힌다. -->
        <p
            class="relative isolate flex flex-wrap items-center gap-x-2 text-ui text-muted before:absolute before:-inset-1 before:-z-10 before:bg-ground before:blur-xs"
        >
            {#each meta as item, index (item)}
                {#if index > 0}<span aria-hidden="true">·</span>{/if}
                <span>{item}</span>
            {/each}
        </p>
        {#if scrim.hardFearless}
            <span
                class="inline-flex items-center rounded-(--radius-small) border border-role-gold bg-surface-2 px-2 py-0.5 text-xs font-semibold text-role-gold"
                >하드 피어리스</span
            >
        {/if}
        {#if menu}
            <div class="ml-auto flex items-center gap-2">{@render menu()}</div>
        {/if}
    </div>

    {#if items.length}
        <!-- 네 단계는 한 상자의 칸으로 이어지고, 현재 칸만 시안 밑줄로 점등된다. -->
        <nav
            aria-label="내전 단계"
            class="grid grid-cols-2 gap-px overflow-hidden rounded-box border border-line bg-line md:grid-cols-[1.45fr_1fr_0.9fr_0.85fr]"
        >
            {#each items as item, index (item.label)}
                {@const base =
                    'relative flex min-h-[54px] min-w-0 flex-wrap items-center justify-between gap-2.5 px-3 py-2.5 sm:px-3.5'}
                {#if item.static || item.disabled}
                    <span
                        class={[base, 'bg-surface text-muted']}
                        aria-disabled={item.disabled || undefined}
                        aria-current={item.current ? 'page' : undefined}
                    >
                        {@render stepLabel(item, index + 1, item.disabledReason ?? '')}
                    </span>
                {:else if item.current && !item.parent}
                    <div
                        class={[base, 'bg-selected text-ink', action && 'max-md:content-start']}
                        aria-current="page"
                    >
                        <span
                            aria-hidden="true"
                            class="phase-line absolute inset-x-0 bottom-0 h-0.5 origin-left bg-nexus"
                        ></span>
                        {@render stepLabel(item, index + 1, activeReason)}
                        {#if action}{@render action()}{/if}
                    </div>
                {:else}
                    <a
                        href={item.href}
                        aria-current={item.parent ? 'step' : undefined}
                        data-sveltekit-preload-code="viewport"
                        data-sveltekit-preload-data={item.href.endsWith('/auction') ? 'tap' : undefined}
                        class={[
                            base,
                            'metal-edge no-underline focus-visible:-outline-offset-2',
                            item.parent ? 'bg-selected text-ink' : 'bg-surface text-ink-2'
                        ]}
                    >
                        {@render stepLabel(item, index + 1, item.parent ? '목록으로' : '')}
                        {#if item.parent}
                            <span
                                aria-hidden="true"
                                class="phase-line absolute inset-x-0 bottom-0 h-0.5 bg-nexus"
                            ></span>
                        {/if}
                    </a>
                {/if}
            {/each}
        </nav>
    {/if}
</header>
