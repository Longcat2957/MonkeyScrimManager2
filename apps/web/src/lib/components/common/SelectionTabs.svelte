<script lang="ts">
    import type { Snippet } from 'svelte';

    // 필터·보기 전환은 한 가지 탭 어휘로 통일한다.
    let {
        labels,
        active = $bindable(0),
        stretch = false,
        icon,
        onchange
    }: {
        labels: string[];
        active?: number;
        stretch?: boolean;
        icon?: Snippet<[number]>;
        onchange?: (index: number) => void;
    } = $props();
</script>

<div
    class={[
        'flex max-w-full min-w-0 gap-0.75 overflow-x-auto rounded-form border border-line bg-surface-2 p-1',
        stretch ? 'w-full' : 'w-fit'
    ]}
>
    {#each labels as label, index (label)}
        <button
            type="button"
            aria-pressed={active === index}
            class={[
                'whitespace-nowrap rounded-small border font-semibold focus-visible:-outline-offset-2 pointer-coarse:min-h-11',
                stretch
                    ? 'flex min-h-10 flex-1 items-center justify-center gap-1.5 px-1 text-ui'
                    : 'min-h-7 px-2.5 text-xs',
                active === index
                    ? 'border-nexus bg-selected text-ink'
                    : 'border-transparent text-muted hover:bg-surface-hover hover:text-ink'
            ]}
            onclick={() => {
                active = index;
                onchange?.(index);
            }}
        >
            {@render icon?.(index)}
            {label}
        </button>
    {/each}
</div>
