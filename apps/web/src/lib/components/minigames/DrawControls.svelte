<script lang="ts">
    import Button from '#lib/components/common/Button.svelte';

    let {
        action,
        count,
        result,
        busy,
        blocked,
        ondraw
    }: {
        action: '던지기' | '돌리기';
        count: number;
        result: string | null;
        busy: boolean;
        blocked?: string;
        ondraw: () => void;
    } = $props();

    let trigger: HTMLButtonElement | undefined;
    const tossing = $derived(action === '던지기');

    // 비활성화로 사라진 키보드 포커스만 복원하고, 다른 곳으로 옮긴 포커스는 그대로 둔다.
    $effect(() => {
        if (busy || !trigger) return;
        if (document.activeElement === document.body) trigger.focus({ preventScroll: true });
        trigger = undefined;
    });
</script>

<div class="@container">
    <div class="grid items-center gap-2 @min-[18rem]:grid-cols-[minmax(0,1fr)_auto]">
        <p
            role="status"
            aria-atomic="true"
            class="flex min-h-8 min-w-0 flex-wrap items-center justify-center gap-x-2 text-sm text-muted @min-[18rem]:justify-start"
        >
            {#if blocked}
                {blocked}
            {:else if result !== null}
                <span class="whitespace-nowrap">{count}번째</span>
                <strong class="min-w-0 text-center text-title leading-7 text-ink">{result}</strong>
            {:else if busy}
                <span>{count}번째</span>
            {:else}
                {tossing ? '던진 횟수' : '돌린 횟수'} {count}회
            {/if}
        </p>
        <Button
            variant="primary"
            size="lg"
            class="min-w-32"
            disabled={busy || !!blocked}
            onclick={(event) => {
                trigger = event.detail === 0 ? (event.currentTarget as HTMLButtonElement) : undefined;
                ondraw();
            }}
        >
            {#if result}
                <svg
                    aria-hidden="true"
                    class="size-4"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.6"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                >
                    <path d="M2.5 7a5.7 5.7 0 1 1 1 4.5M2.5 2.8V7H7" />
                </svg>
            {/if}
            {busy ? (tossing ? '던지는 중' : '돌리는 중') : result ? '다시 ' + action : action}
        </Button>
    </div>
</div>
