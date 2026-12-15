<script lang="ts">
    import type { Snippet } from 'svelte';

    let { gold = false, children }: { gold?: boolean; children: Snippet } = $props();
</script>

<div class="disc inverse-surface" class:gold>
    {@render children()}
</div>

<style>
    /* 가장자리의 연마 방향과 눈금은 공유하고, 안쪽 도안은 각 게임이 그린다. */
    .disc {
        --alloy: var(--color-ink-2);
        --light: var(--color-nexus);
        --shine: color-mix(in srgb, var(--alloy) 30%, white);
        --shade: color-mix(in srgb, var(--alloy) 40%, var(--color-rail));
        --polished: conic-gradient(
            from -40deg,
            white,
            var(--alloy) 6%,
            var(--shade) 18%,
            var(--shine) 27%,
            var(--shade) 34%,
            var(--alloy) 43%,
            var(--shine) 49%,
            var(--shade) 61%,
            var(--alloy) 72%,
            var(--shine) 77%,
            var(--shade) 86%,
            white
        );
        position: relative;
        width: 100%;
        aspect-ratio: 1;
        border-radius: 50%;
        pointer-events: none;
        background: var(--polished);
        box-shadow:
            inset 0 1px 1px var(--shine),
            inset 0 -1px 1px var(--shade),
            0 2px 0 var(--shade),
            0 4px 0 var(--color-rail),
            0 7px 12px color-mix(in srgb, var(--color-rail) 40%, transparent);
    }
    .disc.gold {
        --alloy: var(--color-medal-gold);
        --light: var(--color-warning);
    }
    .disc::before {
        content: '';
        position: absolute;
        inset: 1.9%;
        border-radius: inherit;
        background:
            radial-gradient(
                circle closest-side,
                var(--color-rail) 89%,
                transparent 90% 97%,
                var(--color-rail) 98%
            ),
            repeating-conic-gradient(var(--alloy) 0deg 0.7deg, transparent 0.7deg 4deg),
            linear-gradient(160deg, var(--color-rail), var(--shade), var(--color-rail));
    }
</style>
