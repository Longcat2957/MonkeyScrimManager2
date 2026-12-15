<script lang="ts">
    import { afterNavigate } from '$app/navigation';
    import { resolve } from '$app/paths';
    import { page } from '$app/state';
    import RailShell from '#lib/components/layout/RailShell.svelte';
    import { submitAction } from '#lib/ui/actions.ts';
    import type { LayoutProps } from './$types';

    let { children, data }: LayoutProps = $props();
    let remembering = Promise.resolve();

    afterNavigate(({ from, to }) => {
        const guildId = to?.params?.guildId;
        if (
            !from ||
            !guildId ||
            from.params?.guildId === guildId ||
            page.status !== 200 ||
            !data.authenticated ||
            data.mockPreview ||
            page.data.guild?.id !== guildId
        )
            return;

        // 빠르게 왕복할 때도 응답 순서가 최근 방문 순서를 뒤집지 않도록 직렬로 저장한다.
        const path = resolve('/g/[guildId]', { guildId });
        remembering = remembering
            .then(async () => {
                await submitAction(undefined, 'remember', new FormData(), path);
            })
            .catch(() => {
                // 최근 방문 저장 실패는 이미 표시한 서버의 이용을 막지 않는다.
            });
    });
</script>

<!-- 서버가 바뀌면 열린 메뉴, 선택한 탭, 구독을 모두 새 문맥으로 교체한다. -->
{#key page.params.guildId}
    <RailShell {children} />
{/key}
