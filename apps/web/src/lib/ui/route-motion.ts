import { onNavigate } from '$app/navigation';
import { page } from '$app/state';
import { guildNavItems } from '#lib/components/layout/navigation.ts';

const stageTiming = { duration: 200, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' };

export function initRouteMotion() {
    let arrival: Animation | undefined;

    onNavigate(({ from, to, shallow }) => {
        arrival?.cancel();
        if (
            shallow ||
            !from ||
            !to ||
            from.url.pathname === to.url.pathname ||
            !page.data.guild ||
            from.params?.guildId !== to.params?.guildId ||
            matchMedia('(prefers-reduced-motion: reduce)').matches
        )
            return;

        const header = document.querySelector<HTMLElement>('[data-scrim-stage]');
        const scrim = header?.dataset.scrim;
        if (header && scrim && (to.params?.scrimId === scrim || to.params?.matchId)) {
            const stage = Number(header.dataset.scrimStage);
            // 작업판 전체를 캡처하지 않고 한 줄 단계 바의 밑줄 위치만 이어 준다.
            const previous = matchMedia('(min-width: 48rem)').matches
                ? header.querySelector('.phase-line')?.getBoundingClientRect()
                : undefined;
            return () => {
                const next = document.querySelector<HTMLElement>('[data-scrim-stage]');
                const direction = Math.sign(Number(next?.dataset.scrimStage) - stage);
                if (!direction || next?.dataset.scrim !== scrim) return;
                const line = next.querySelector('.phase-line');
                if (line && previous?.width) {
                    const rect = line.getBoundingClientRect();
                    if (rect.width) {
                        const dx = previous.left - rect.left;
                        const scale = previous.width / rect.width;
                        line.animate(
                            [{ transform: `translateX(${dx}px) scaleX(${scale})` }, { transform: 'none' }],
                            stageTiming
                        );
                    }
                }
                arrival = document.querySelector('[data-scrim-board]')?.animate(
                    [
                        { opacity: 0.55, transform: `translateX(${direction * 12}px)` },
                        { opacity: 1, transform: 'none' }
                    ],
                    stageTiming
                );
            };
        }

        const menu = guildNavItems(page.data.guild, from.url.pathname).some(
            ({ href }) => href === from.url.pathname || href === to.url.pathname
        );
        if (!menu) return;
        // 목적지 준비까지 기존 본문을 그대로 둔다. 교체한 첫 프레임부터 글자가 보여야 한다.
        return () => {
            arrival = document.querySelector('.route-content')?.animate([{ opacity: 0.65 }, { opacity: 1 }], {
                duration: 260,
                easing: 'cubic-bezier(0.25, 0.1, 0.25, 1)'
            });
        };
    });
}
