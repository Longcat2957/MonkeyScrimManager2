<script lang="ts">
    import { prefersReducedMotion } from 'svelte/motion';
    import Button from '#lib/components/common/Button.svelte';

    type Props = {
        title: string;
        alt: string;
        still: string;
        gif?: string;
        width: number;
        height: number;
    };

    let { title, alt, still, gif, width, height }: Props = $props();
    let figure: HTMLElement;
    let inView = $state(false);
    let playback = $state<boolean>();
    let unavailable = $state(false);
    const playing = $derived(
        Boolean(gif) && !unavailable && (playback ?? (inView && !prefersReducedMotion.current))
    );

    // 실제로 읽는 예시만 재생한다. 직접 정지한 장면은 스크롤로 돌아와도 정지 상태를 유지한다.
    $effect(() => {
        if (!gif) return;
        const observer = new IntersectionObserver(
            ([entry]) => {
                if (!entry) return;
                inView = entry.intersectionRatio >= 0.45;
                if (!entry.isIntersecting && playback) playback = undefined;
            },
            { threshold: [0, 0.45] }
        );
        observer.observe(figure);
        return () => observer.disconnect();
    });
</script>

<figure
    bind:this={figure}
    class="relative mx-auto my-5 w-full break-inside-avoid"
    style:max-width={width + 'px'}
>
    <div class="relative overflow-hidden rounded-box ring-1 ring-line-strong">
        <img src={still} {alt} {width} {height} loading="lazy" decoding="async" class="block h-auto w-full" />
        {#if gif && playing}
            <img
                src={gif}
                alt=""
                {width}
                {height}
                class="absolute inset-0 h-full w-full print:hidden"
                onerror={() => (unavailable = true)}
            />
        {/if}
    </div>
    <figcaption class="mt-1 flex min-h-9 items-center gap-1 text-sm leading-snug text-muted">
        <span class="mr-auto break-keep">{title}</span>
        <a
            class="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-form px-2 text-ui text-nexus no-underline after:absolute after:inset-0 after:cursor-zoom-in hover:bg-surface-hover pointer-coarse:min-h-11 print:hidden"
            href={playing ? gif : still}
            target="_blank"
            rel="noopener"
            aria-label={title + ' 원본 보기 (새 탭)'}
        >
            <svg
                aria-hidden="true"
                class="size-4"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
            >
                <path d="M6 2H2v4m8-4h4v4M2 10v4h4m4 0h4v-4" />
            </svg>
            원본
        </a>
        {#if gif && !unavailable}
            <Button
                variant="quiet"
                class="relative shrink-0 gap-1.5 px-2 text-nexus print:hidden"
                ariaLabel={title + ' 시연 ' + (playing ? '정지' : '재생')}
                onclick={() => (playback = !playing)}
            >
                <svg aria-hidden="true" class="size-3" viewBox="0 0 12 12" fill="currentColor">
                    <path d={playing ? 'M1 1h10v10H1z' : 'M2 0l10 6-10 6z'} />
                </svg>
                {playing ? '정지' : '재생'}
            </Button>
        {/if}
    </figcaption>
</figure>
