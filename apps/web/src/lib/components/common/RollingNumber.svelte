<script lang="ts">
    import { untrack } from 'svelte';

    type Props = {
        value: number;
        class?: string;
        // 숫자가 모두 멈추면 알린다. 동작 줄이기에서는 바로 알린다.
        onsettled?: () => void;
    };

    // 값이 바뀌면 모든 자리가 한 바퀴 넘게 돌아 새 숫자에 멈춘다(주행거리계). 숫자가 그대로인 자리도 한 바퀴 돌고,
    // 일의 자리는 한 바퀴를 더 돌아 가장 늦게 멈춘다. 늘면 위로, 줄면 아래로 돈다. 돌아가는 숫자 띠는 CSS 생성 내용이라 본문 텍스트에는 최종 값만 남는다.
    let { value, class: className = '', onsettled }: Props = $props();

    // 0~9 띠를 일곱 번 쌓고, 멈출 때는 가운데 바퀴(30~39)에 둔다. 어느 방향으로 세 바퀴 가까이 돌아도 띠 안에 있다.
    const REST = 30;
    const digits = $derived(
        String(Math.max(0, Math.round(value)))
            .split('')
            .map(Number)
    );
    let root: HTMLElement;
    let previous = untrack(() => value);
    let version = 0;

    const at = (position: number) => `translateY(calc(var(--cell) * ${-position}))`;
    const modulo = (n: number, m: number) => ((n % m) + m) % m;

    $effect(() => {
        const next = Math.max(0, Math.round(value));
        const before = untrack(() => previous);
        previous = next;
        if (next === before) return;
        const current = ++version;
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
            onsettled?.();
            return;
        }

        const style = getComputedStyle(document.documentElement);
        // 숫자 회전은 말의 이동보다 25% 짧게 끝내 연속 입력을 따라간다.
        const base = (parseFloat(style.getPropertyValue('--duration-move')) || 840) * 0.75;
        const easing = style.getPropertyValue('--ease-arrive').trim() || 'ease-out';
        const up = next > before;
        const old = String(before).split('').map(Number).reverse();
        const now = String(next).split('').map(Number).reverse();
        const running: Animation[] = [];
        // 자릿수가 바뀌면 블록 순서가 바뀌므로 갱신된 DOM에서 자리 열을 다시 찾는다.
        const columns = [...root.querySelectorAll<HTMLElement>(':scope > .window > .column')];

        // 오른쪽 자리일수록 오래 돌아 맨 끝 숫자가 가장 늦게 멈춘다.
        now.forEach((digit, place) => {
            const column = columns[now.length - 1 - place];
            if (!column) return;
            const spinning = column.getAnimations();
            const cell = parseFloat(getComputedStyle(column).lineHeight) || 1;
            // 돌던 중이면 지금 보이는 위치에서 이어서 돈다.
            const from = spinning.length
                ? -new DOMMatrixReadOnly(getComputedStyle(column).transform).m42 / cell
                : REST + (old[place] ?? 0);
            spinning.forEach((animation) => animation.cancel());
            const to = REST + digit;
            const laps = place === 0 ? 20 : 10;
            const start = up ? to - (modulo(to - from, 10) + laps) : to + (modulo(from - to, 10) + laps);
            running.push(
                column.animate(
                    [
                        { transform: at(start), filter: 'blur(0.05em)' },
                        { transform: at(to), filter: 'blur(0)' }
                    ],
                    { duration: base + 105 * (now.length - 1 - place), easing }
                )
            );
        });

        // 숫자 전체가 한 번 튀어 오르며 시안색으로 빛났다가 돌아온다.
        root.getAnimations().forEach((animation) => animation.cancel());
        running.push(
            root.animate(
                [
                    { transform: 'scale(1)' },
                    { transform: 'scale(1.18)', color: style.getPropertyValue('--color-nexus'), offset: 0.2 },
                    { transform: 'scale(1)' }
                ],
                { duration: base, easing: 'ease-out' }
            )
        );

        void Promise.allSettled(running.map((animation) => animation.finished)).then(() => {
            if (current === version) onsettled?.();
        });
    });
</script>

<!-- 태그 사이 공백이 텍스트로 끼지 않도록 붙여 쓴다. -->
<span bind:this={root} class={['rolling inline-flex tabular-nums', className]}
    ><span class="sr-only">{digits.join('')}</span>{#each digits as digit, index (digits.length - index)}<span
            aria-hidden="true"
            class="window"><span class="column" style:transform={at(REST + digit)}></span></span
        >{/each}</span
>

<style>
    .rolling {
        --cell: 1.25em;
        transform-origin: left center;
    }
    /* 위아래 가장자리를 흐려 돌아가는 숫자가 창 밖으로 사라지듯 보이게 한다. */
    .window {
        display: inline-block;
        height: var(--cell);
        overflow: clip;
        line-height: var(--cell);
        mask-image: linear-gradient(transparent, black 12%, black 88%, transparent);
    }
    .column {
        display: block;
        white-space: pre;
        line-height: var(--cell);
        text-align: center;
    }
    .column::before {
        content: '0\A 1\A 2\A 3\A 4\A 5\A 6\A 7\A 8\A 9\A 0\A 1\A 2\A 3\A 4\A 5\A 6\A 7\A 8\A 9\A 0\A 1\A 2\A 3\A 4\A 5\A 6\A 7\A 8\A 9\A 0\A 1\A 2\A 3\A 4\A 5\A 6\A 7\A 8\A 9\A 0\A 1\A 2\A 3\A 4\A 5\A 6\A 7\A 8\A 9\A 0\A 1\A 2\A 3\A 4\A 5\A 6\A 7\A 8\A 9\A 0\A 1\A 2\A 3\A 4\A 5\A 6\A 7\A 8\A 9';
    }
</style>
