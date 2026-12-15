<script lang="ts">
    import { onDestroy, tick } from 'svelte';
    import Button from '#lib/components/common/Button.svelte';
    import TextField from '#lib/components/common/TextField.svelte';
    import DrawControls from './DrawControls.svelte';
    import MetalDisc from './MetalDisc.svelte';
    import { POSITIONS } from '#lib/features/labels.ts';
    import { preventComposingSubmit } from '#lib/ui/form.ts';
    import { animateDraw, drawIndex, MAX_OPTIONS, pointerRotation } from './spin.ts';

    let options = $state(POSITIONS.map((position) => position.text));
    let draft = $state('');
    let result = $state<string | null>(null);
    let count = $state(0);
    let rotation = $state(0);
    let wheel: SVGSVGElement;
    let pointer = $state<SVGSVGElement>();
    const id = $props.id();
    let details: Animation[] = [];
    let pasteError = $state('');
    let list = $state<HTMLUListElement>();
    let board: HTMLDivElement;
    let form: HTMLFormElement;
    let motion = $state<Animation>();
    const label = $derived(draft.trim());
    const duplicate = $derived(options.some((option) => option.toLowerCase() === label.toLowerCase()));
    const full = $derived(options.length >= MAX_OPTIONS);
    const error = $derived(
        pasteError || (duplicate ? '이미 있는 선택지예요. 다른 이름을 입력해 주세요.' : '')
    );
    const numbered = $derived(options.length > 6 || options.some((value) => Array.from(value).length > 3));
    const step = $derived(360 / Math.max(options.length, 1));
    const radians = $derived((step * Math.PI) / 180);
    const sector = $derived(
        `M50,50 V7 A43,43 0 0,1 ${50 + 43 * Math.sin(radians)},${50 - 43 * Math.cos(radians)} Z`
    );

    onDestroy(() => {
        motion?.cancel();
        details.forEach((animation) => animation.cancel());
    });

    function updateOptions(next: string[]) {
        options = next;
        pasteError = '';
        const index = result !== null && next.length >= 2 ? next.indexOf(result) : -1;
        if (index === -1) result = null;
        rotation = index === -1 ? 0 : pointerRotation(index, next.length);
    }

    async function append(values: string[]) {
        updateOptions([...options, ...values]);
        draft = '';
        await tick();
        if (list) list.scrollTop = list.scrollHeight;
        if (full) board.querySelector('button')?.focus({ preventScroll: true });
        else form.querySelector('input')?.focus();
    }

    function add(event: SubmitEvent) {
        event.preventDefault();
        if (motion || full || !label || duplicate) return;
        void append([label]);
    }

    function paste(event: ClipboardEvent) {
        if (motion || full || !(event.target instanceof HTMLInputElement)) return;
        const values = event.clipboardData
            ?.getData('text/plain')
            .split(/[\r\n\t]+/)
            .map((s) => s.trim())
            .filter(Boolean);
        if (!values || values.length < 2) return;
        event.preventDefault();
        // 목록 일부만 들어가면 추첨 대상이 빠져도 알아차리기 어렵다. 한 번에 검증해 반영한다.
        const all = [...options, ...values].map((value) => value.toLowerCase());
        if (all.length > MAX_OPTIONS) {
            pasteError = `지금은 ${MAX_OPTIONS - options.length}개까지 추가할 수 있어요.`;
        } else if (new Set(all).size !== all.length) {
            pasteError = '중복된 이름을 빼고 다시 붙여넣어 주세요.';
        } else if (draft && event.target.selectionEnd! - event.target.selectionStart! < draft.length) {
            pasteError = '입력하던 이름을 먼저 추가하거나 지워 주세요.';
        } else {
            void append(values);
        }
    }

    function remove(event: MouseEvent, option: string) {
        if (motion) return;
        const row = (event.currentTarget as HTMLButtonElement).closest('li');
        const nextRow = row?.nextElementSibling ?? row?.previousElementSibling;
        (nextRow?.querySelector('button') ?? form.querySelector('input'))?.focus();
        updateOptions(options.filter((value) => value !== option));
    }

    function spin() {
        if (motion || options.length < 2) return;
        board.scrollIntoView({ block: 'nearest' });
        const index = drawIndex(options.length);
        const winner = options[index];
        const from = rotation;
        rotation = pointerRotation(index, options.length);
        const turns = 4 + (count % 2);
        const to = rotation + turns * 360;
        const duration = 1550;
        const easing = 'cubic-bezier(0.333333, 1, 0.666667, 1)';
        count += 1;
        result = null;
        motion = animateDraw(
            wheel,
            [{ transform: `rotate(${from}deg)`, easing }, { transform: `rotate(${to}deg)` }],
            duration,
            () => {
                result = winner;
                motion = undefined;
                // 결과 행을 목록 안에서만 드러낸다. 추첨판과 실행 버튼은 제자리에 둔다.
                const row = list?.children[index];
                if (list && row instanceof HTMLElement) {
                    const offset = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
                    if (offset < 0) list.scrollTop += offset;
                    else if (offset + row.offsetHeight > list.clientHeight)
                        list.scrollTop += offset + row.offsetHeight - list.clientHeight;
                }
            }
        );
        if (!motion) return;
        const taps: Keyframe[] = [{ offset: 0, transform: 'rotate(0deg)' }];
        let previous = 0;
        // 바퀴의 3차 감속 곡선을 역산해 핀이 지침을 지날 때만 튕긴다.
        for (let peg = Math.floor(from / step) + 1; peg * step < to; peg++) {
            const contact = 1 - Math.cbrt(1 - (peg * step - from) / (to - from));
            const lead = Math.min((contact - previous) / 2, 0.024);
            taps.push(
                { offset: contact - lead, transform: 'rotate(0deg)' },
                { offset: contact, transform: 'rotate(-18deg)' },
                { offset: contact + lead / 2, transform: 'rotate(0deg)' }
            );
            previous = contact;
        }
        // 바퀴가 도는 동안 글자는 반대로 회전시켜 어느 칸에서나 바로 읽힌다.
        details = [...wheel.querySelectorAll('text')].map((text) =>
            text.animate(
                [{ transform: `rotate(${-from}deg)`, easing }, { transform: `rotate(${-to}deg)` }],
                duration
            )
        );
        if (pointer) details.push(pointer.animate(taps, duration));
    }
</script>

<div class="@container">
    <div class="grid min-w-0 gap-4 @min-[30rem]:grid-cols-2 @min-[30rem]:gap-6">
        <div bind:this={board} class="grid min-w-0 content-start gap-2">
            <div class="wheel-stage" aria-hidden="true">
                <div class="wheel-box">
                    <MetalDisc>
                        <svg
                            bind:this={wheel}
                            class="relative block w-full"
                            viewBox="0 0 100 100"
                            style:transform={`rotate(${rotation}deg)`}
                        >
                            <defs>
                                <radialGradient
                                    id={`${id}-dial`}
                                    cx="50"
                                    cy="50"
                                    r="43"
                                    gradientUnits="userSpaceOnUse"
                                >
                                    <stop offset=".2" stop-color="var(--color-rail)" />
                                    <stop offset=".52" stop-color="var(--color-surface-hover)" />
                                    <stop offset=".84" stop-color="var(--color-metal-edge)" />
                                    <stop offset="1" stop-color="var(--color-rail)" />
                                </radialGradient>
                                <radialGradient
                                    id={`${id}-prize`}
                                    cx="50"
                                    cy="50"
                                    r="43"
                                    gradientUnits="userSpaceOnUse"
                                >
                                    <stop offset=".2" stop-color="var(--color-ambient)" />
                                    <stop offset=".52" stop-color="var(--color-nexus)" />
                                    <stop offset=".85" stop-color="var(--color-reflection)" />
                                    <stop offset="1" stop-color="var(--color-nexus)" />
                                </radialGradient>
                            </defs>
                            <circle cx="50" cy="50" r="43" fill={`url(#${id}-dial)`} />
                            {#each options as option, index (option)}
                                {@const angle = (index + 0.5) * radians}
                                {@const chosen = result === option}
                                {@const enamel = index % 2 ? 'var(--color-rail)' : 'var(--color-ambient)'}
                                <g transform={`rotate(${index * step} 50 50)`}>
                                    {#if options.length > 1}
                                        <path
                                            d={sector}
                                            class="sector"
                                            class:chosen
                                            fill={chosen ? `url(#${id}-prize)` : enamel}
                                        />
                                        <path d="M50 7V42" stroke="var(--color-rail)" stroke-width=".95" />
                                        <path
                                            d="M50.5 7V42"
                                            stroke="var(--color-ink-2)"
                                            stroke-opacity=".55"
                                            stroke-width=".35"
                                        />
                                    {/if}
                                </g>
                                <g
                                    transform={`translate(${50 + 28 * Math.sin(angle)},${50 - 28 * Math.cos(angle)})`}
                                >
                                    <text
                                        text-anchor="middle"
                                        dominant-baseline="central"
                                        style:transform={`rotate(${-rotation}deg)`}
                                        font-size={numbered ? 7.2 : 6.6}
                                        class={['font-bold', chosen ? 'fill-nexus-ink' : 'fill-ink']}
                                        >{numbered ? index + 1 : option}</text
                                    >
                                </g>
                            {/each}
                            <circle
                                cx="50"
                                cy="50"
                                r="43"
                                fill="none"
                                stroke="var(--alloy)"
                                stroke-width=".65"
                            />
                            <circle
                                cx="50"
                                cy="50"
                                r="40.5"
                                fill="none"
                                class="stroke-nexus"
                                stroke-width="1.1"
                                pathLength={Math.max(1, options.length) * 100}
                                stroke-dasharray="72 28"
                                stroke-dashoffset="-14"
                                transform="rotate(-90 50 50)"
                                opacity=".65"
                            />
                            {#each options as option, index (option)}
                                <g transform={`rotate(${index * step} 50 50)`}>
                                    <path
                                        d="M47.8 4.4 50 2 52.2 4.4 50 10Z"
                                        class="fill-medal-gold stroke-rail"
                                        stroke-width=".5"
                                    />
                                    <path d="M50 2.5V8.8L48.2 4.5Z" fill="var(--shine)" />
                                </g>
                            {/each}
                        </svg>
                        <div class="hub">
                            <svg viewBox="0 0 32 32">
                                <path d="M16 3 26 14 16 29 6 14Z" class="fill-nexus" />
                                <path d="M16 3V14H6Z" class="fill-reflection" />
                                <path d="M16 14H26L16 29Z" class="fill-ambient" />
                                <path d="M16 14H6L16 29Z" class="fill-nexus-hover" />
                            </svg>
                        </div>
                        {#if options.length >= 2}
                            <svg bind:this={pointer} class="pointer" viewBox="0 0 28 36">
                                <path
                                    d="M1 5 14 1 27 5 14 35Z"
                                    class="fill-medal-gold stroke-rail"
                                    stroke-width="1.4"
                                />
                                <path d="M2 5.5 14 2V31Z" fill="var(--shine)" />
                                <path d="M14 31V2L26 5.5 21 8Z" fill="var(--color-medal-bronze)" />
                                <path d="M5 6.5 14 4 23 6.5 14 26Z" class="fill-rail" />
                                <path d="M14 6 19 10 14 20 9 10Z" class="fill-nexus" />
                                <path d="M14 6V17L9 10Z" class="fill-reflection" />
                            </svg>
                        {/if}
                    </MetalDisc>
                </div>
            </div>
            <DrawControls
                action="돌리기"
                {count}
                {result}
                busy={!!motion}
                blocked={options.length < 2
                    ? `선택지 ${2 - options.length}개를 더 추가해 주세요.`
                    : undefined}
                ondraw={spin}
            />
        </div>
        <div class="min-w-0 border-t border-line pt-3 @min-[30rem]:border-0 @min-[30rem]:pt-0">
            <form
                bind:this={form}
                {@attach preventComposingSubmit}
                onsubmit={add}
                onpaste={paste}
                class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2"
            >
                <TextField
                    label={`선택지 추가 (${options.length}/${MAX_OPTIONS})`}
                    bind:value={draft}
                    {error}
                    oninput={() => (pasteError = '')}
                    disabled={!!motion || full}
                    placeholder={full ? '삭제 후 추가할 수 있어요' : '이름 또는 여러 줄 붙여넣기'}
                    autocomplete="off"
                />
                <Button type="submit" class="mt-5" disabled={!!motion || full || !label || duplicate}
                    >추가</Button
                >
            </form>
            {#if options.length}
                <ul bind:this={list} class="choices" aria-label="룰렛 선택지">
                    {#each options as option, index (option)}
                        <li class:chosen={result === option} class="flex min-w-0 items-center gap-1">
                            <span
                                aria-hidden="true"
                                class="w-6 shrink-0 text-center font-brand text-xs font-semibold text-muted"
                                >{index + 1}</span
                            >
                            <span class="min-w-0 flex-1 font-semibold">{option}</span>
                            <Button
                                size="sm"
                                variant="quiet"
                                class="remove shrink-0"
                                disabled={!!motion}
                                ariaLabel={`${option} 제거`}
                                onclick={(event) => remove(event, option)}
                            >
                                <svg
                                    aria-hidden="true"
                                    class="size-4"
                                    viewBox="0 0 16 16"
                                    fill="none"
                                    stroke="currentColor"
                                    stroke-width="1.5"
                                    stroke-linecap="round"
                                >
                                    <path d="m4 4 8 8m0-8-8 8" />
                                </svg>
                            </Button>
                        </li>
                    {/each}
                </ul>
            {/if}
        </div>
    </div>
</div>

<style>
    .wheel-stage {
        display: grid;
        place-items: center;
        padding: 1rem 0 0.625rem;
        border-radius: var(--radius-form);
        background: radial-gradient(circle, var(--color-selected), var(--color-surface-2) 70%);
    }
    .wheel-box {
        position: relative;
        width: min(92%, clamp(9rem, 29dvh, 14rem));
    }
    @media (max-height: 40rem) {
        .wheel-stage {
            padding-block: 0.625rem 0.25rem;
        }
    }
    .sector {
        fill-opacity: 0.26;
    }
    .sector.chosen {
        fill-opacity: 1;
    }
    .hub {
        position: absolute;
        inset: 39%;
        display: grid;
        place-items: center;
        border-radius: 50%;
        background: var(--polished);
        box-shadow: 0 2px 5px var(--color-rail);
    }
    .hub svg {
        width: 80%;
        border-radius: 50%;
        background: var(--color-rail);
    }
    .pointer {
        position: absolute;
        top: -4%;
        left: 43%;
        width: 14%;
        transform-origin: 50% 24%;
        filter: drop-shadow(0 2px 2px var(--color-rail));
    }
    @media (prefers-reduced-motion: no-preference) {
        .sector.chosen {
            animation: reveal var(--duration-state) var(--ease-arrive);
        }
        @keyframes reveal {
            from {
                fill-opacity: 0.6;
            }
        }
    }
    .choices {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 0 0.5rem;
        margin-top: 0.625rem;
        overflow-y: auto;
        scrollbar-width: thin;
        max-height: 8.5rem;
    }
    .choices li {
        min-height: 2.625rem;
        border-bottom: 1px solid var(--color-line);
    }
    .choices li.chosen {
        background-color: var(--color-selected);
        color: var(--color-nexus);
    }
    .choices :global(.remove) {
        outline-offset: -2px;
        padding-inline: 0;
        min-width: 2.5rem;
        color: var(--color-muted);
    }
    .choices :global(.remove:hover) {
        color: var(--color-error);
        background-color: color-mix(in oklab, var(--color-error) 10%, var(--color-surface));
    }
    @media (pointer: coarse) {
        .choices :global(.remove) {
            min-width: 2.75rem;
        }
    }
    @container (max-width: 18.5rem) {
        .choices {
            grid-template-columns: minmax(0, 1fr);
        }
    }
    @container (min-width: 30rem) {
        .choices {
            grid-template-columns: minmax(0, 1fr);
            max-height: 16rem;
        }
    }
</style>
