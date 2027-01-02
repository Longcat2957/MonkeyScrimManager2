import { onNavigate } from '$app/navigation';
import { page } from '$app/state';
import { guildNavItems } from '#lib/components/layout/navigation.ts';
import { carry } from './carry.ts';

const auctionRoute = '/g/[guildId]/scrims/[scrimId]/auction';
const bracketRoute = '/g/[guildId]/scrims/[scrimId]/bracket';

/** 작업판 이동은 공유 화면에서도 보이도록 경매판과 같은 상태 전환 토큰을 읽는다. */
export function stageTiming(): KeyframeAnimationOptions {
    const root = getComputedStyle(document.documentElement);
    return {
        duration: parseFloat(root.getPropertyValue('--duration-state')) || 350,
        easing: root.getPropertyValue('--ease-arrive').trim() || 'ease-out'
    };
}

export function initRouteMotion() {
    let arrival: Animation | undefined;

    onNavigate((navigation) => {
        const { from, to, shallow } = navigation;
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
            const timing = stageTiming();
            // 작업판 전체를 캡처하지 않고 한 줄 단계 바의 밑줄 위치만 이어 준다.
            const previous = matchMedia('(min-width: 48rem)').matches
                ? header.querySelector('.phase-line')?.getBoundingClientRect()
                : undefined;
            const arrive = () => {
                const next = document.querySelector<HTMLElement>('[data-scrim-stage]');
                const direction =
                    Math.sign(Number(next?.dataset.scrimStage) - stage) ||
                    Number(Boolean(to.params?.matchId)) - Number(Boolean(from.params?.matchId));
                if (!direction || next?.dataset.scrim !== scrim) return;
                const line = next.querySelector('.phase-line');
                if (line && previous?.width) {
                    const rect = line.getBoundingClientRect();
                    if (rect.width) {
                        const dx = previous.left - rect.left;
                        const scale = previous.width / rect.width;
                        line.animate(
                            [{ transform: `translateX(${dx}px) scaleX(${scale})` }, { transform: 'none' }],
                            timing
                        );
                    }
                }
                arrival = document.querySelector('[data-scrim-board]')?.animate(
                    [
                        { opacity: 0.55, transform: `translateX(${direction * 12}px)` },
                        { opacity: 1, transform: 'none' }
                    ],
                    timing
                );
            };
            if (
                !(from.route.id === auctionRoute && to.route.id === bracketRoute) &&
                !(from.route.id === bracketRoute && to.route.id === auctionRoute)
            )
                return arrive;
            // 팀 판을 옛 자리에서 잡아 둔 뒤에 화면을 바꾼다. 이을 수 없으면 바로 넘어간다.
            const { promise, resolve } = Promise.withResolvers<() => void>();
            const moving = carry(['plate'], async () => {
                resolve(arrive);
                await navigation.complete.catch(() => {});
            });
            return moving ? promise : arrive;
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
