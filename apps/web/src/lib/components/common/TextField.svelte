<script lang="ts">
    import type { Snippet } from 'svelte';
    import type { HTMLInputAttributes, HTMLInputTypeAttribute } from 'svelte/elements';

    type Props = {
        label: string;
        labelEnd?: Snippet;
        // 입력 칸 위에 겹쳐 그리는 장식. 포인터를 받지 않으며 입력 내용과 같은 자리에 맞춘다.
        overlay?: Snippet;
        name?: string;
        list?: string;
        value?: string;
        type?: HTMLInputTypeAttribute;
        placeholder?: string;
        hint?: string;
        error?: string;
        disabled?: boolean;
        required?: boolean;
        maxlength?: number;
        min?: string | number;
        max?: string | number;
        step?: string | number;
        autocomplete?: HTMLInputAttributes['autocomplete'];
        inputmode?: HTMLInputAttributes['inputmode'];
        oninput?: (value: string) => void;
        onkeydown?: HTMLInputAttributes['onkeydown'];
    };

    let {
        label,
        labelEnd,
        overlay,
        name,
        list,
        value = $bindable(''),
        type = 'text',
        placeholder = '',
        hint = '',
        error = '',
        disabled = false,
        required = false,
        maxlength,
        min,
        max,
        step,
        autocomplete,
        inputmode,
        oninput,
        onkeydown
    }: Props = $props();

    const id = $props.id();
</script>

<div class="flex min-w-0 flex-col gap-1">
    {#if labelEnd}<div class="flex flex-wrap items-baseline justify-between gap-x-1">
            <label for={`${id}-input`} class="text-xs font-semibold text-ink-2">{label}</label>
            {@render labelEnd()}
        </div>{:else}
        <label for={`${id}-input`} class="text-xs font-semibold text-ink-2">{label}</label>
    {/if}
    <div class="relative min-w-0">
        <input
            id={`${id}-input`}
            {name}
            {list}
            {type}
            bind:value
            {placeholder}
            {disabled}
            {required}
            {maxlength}
            {min}
            {max}
            {step}
            {autocomplete}
            {inputmode}
            {onkeydown}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
            class={[
                'min-h-9 w-full min-w-0 rounded-form border bg-surface-2 px-2.5 text-sm text-ink pointer-coarse:min-h-11',
                'disabled:cursor-not-allowed disabled:opacity-45',
                error ? 'border-error' : 'border-line-strong'
            ]}
            oninput={(event) => oninput?.(event.currentTarget.value)}
        />
        {#if overlay}<div
                aria-hidden="true"
                class="pointer-events-none absolute inset-y-px left-[calc(0.625rem+1px)] flex items-center"
            >
                {@render overlay()}
            </div>{/if}
    </div>
    {#if error}
        <p id={`${id}-error`} role="alert" class="text-xs text-error">{error}</p>
    {:else if hint}
        <p id={`${id}-hint`} class="text-xs text-muted">{hint}</p>
    {/if}
</div>
