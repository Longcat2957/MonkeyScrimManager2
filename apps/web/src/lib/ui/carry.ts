type Kind = 'plate' | 'token';

// 화면에 실제로 보이는 것만 잇는다. 화면 밖 팀이나 접힌 명단은 제자리에서 바뀐다.
function marked(kind: Kind) {
    return [...document.querySelectorAll<HTMLElement>(`main [data-${kind}]`)].filter((node) => {
        const box = node.getBoundingClientRect();
        return (
            box.width > 0 &&
            box.height > 0 &&
            box.bottom > 0 &&
            box.top < innerHeight &&
            box.right > 0 &&
            box.left < innerWidth
        );
    });
}

/**
 * 단계 경계에서 팀 판(data-plate)과 선수 말(data-token)을 갱신 전 자리에서 갱신 후 자리로 잇는다.
 * 같은 값이 갱신 전후에 모두 보일 때만 이어지고 나머지 화면은 그대로 교체된다.
 * 이을 것이 없거나 View Transition·동작을 쓸 수 없으면 null을 돌려주며, 이때는 호출한 쪽이 직접 갱신한다.
 */
export function carry(kinds: Kind[], update: () => void | Promise<void>): ViewTransition | null {
    if (
        typeof document.startViewTransition !== 'function' ||
        document.hidden ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
    )
        return null;
    const names = new Map<string, string>();
    const tagged: HTMLElement[] = [];
    const tag = (node: HTMLElement, kind: Kind, name: string) => {
        node.style.setProperty('view-transition-name', name);
        node.style.setProperty('view-transition-class', `carry-${kind}`);
        tagged.push(node);
    };
    const clear = () => {
        for (const node of tagged.splice(0)) {
            node.style.removeProperty('view-transition-name');
            node.style.removeProperty('view-transition-class');
        }
    };
    for (const kind of kinds)
        for (const node of marked(kind)) {
            const key = `${kind}:${node.dataset[kind]}`;
            if (names.has(key)) continue;
            const name = `carry-${kind}-${names.size}`;
            names.set(key, name);
            tag(node, kind, name);
        }
    if (!names.size) return null;
    const transition = document.startViewTransition(async () => {
        clear();
        await update();
        const arrived = new Set<string>();
        for (const kind of kinds)
            for (const node of marked(kind)) {
                const name = names.get(`${kind}:${node.dataset[kind]}`);
                if (!name || arrived.has(name)) continue;
                arrived.add(name);
                tag(node, kind, name);
            }
        // 도착한 자리가 하나도 없으면 사라지는 장면만 남으므로 재생하지 않는다.
        if (!arrived.size) transition.skipTransition();
    });
    void transition.ready.catch(() => {});
    void transition.finished.finally(clear).catch(() => {});
    return transition;
}
