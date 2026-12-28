<script lang="ts">
    import { tick } from 'svelte';
    import Button from '#lib/components/common/Button.svelte';
    import PopoverMenu from '#lib/components/common/PopoverMenu.svelte';
    import type { MenuAction } from '#lib/components/common/menu.ts';

    type Props = {
        label: string;
        // 지금 설정된 값을 사람이 읽을 수 있게 쓴 문구
        value: string;
        actions: MenuAction[];
        busy: boolean;
        disabled: boolean;
        onselect: (index: number) => Promise<string | null>;
    };

    let { label, value, actions, busy, disabled, onselect }: Props = $props();
    let open = $state(false);
    let side = $state<'up' | 'down'>('down');
    let error = $state('');
    let field: HTMLSpanElement;
</script>

<span bind:this={field} class="relative inline-flex w-full min-w-0 max-w-full wrap-anywhere">
    <Button
        variant="secondary"
        aria-expanded={open}
        aria-haspopup="menu"
        class="w-full max-w-full justify-between gap-1.5 whitespace-normal"
        loading={busy}
        {disabled}
        onclick={() => {
            if (disabled) return;
            const box = field.getBoundingClientRect();
            const below = window.innerHeight - box.bottom;
            side = box.top > below ? 'up' : 'down';
            open = !open;
        }}
    >
        <span class="sr-only">{label} 바꾸기, 현재 </span><span class="min-w-0 wrap-anywhere">{value}</span>
        <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            class="size-4 opacity-60"
            fill="none"
            stroke="currentColor"
            stroke-width="2"><path d="m6 9 6 6 6-6" /></svg
        >
    </Button>
    <PopoverMenu
        bind:open
        {label}
        {actions}
        {side}
        align="right"
        onselect={async (index) => {
            open = false;
            if (disabled) return;
            error = '';
            error = (await onselect(index)) ?? '';
            await tick();
            if (document.activeElement === document.body)
                field?.querySelector('button')?.focus({ preventScroll: true });
        }}
    />
</span>
{#if error}<p role="alert" class="mt-1 text-ui text-error wrap-anywhere">{error}</p>{/if}
