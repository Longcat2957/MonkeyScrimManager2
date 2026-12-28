import effectsUrl from '#lib/assets/pinball/arcade.wav?url';
import musicUrl from '#lib/assets/pinball/home-stretch.mp3?url';
import type { Projection } from './labels.ts';
import type { Replay } from './replay.ts';

// arcade.wav 안의 시작 위치와 길이(초). 한 번만 디코딩해 여러 구슬이 공유한다.
const clips = {
    pip: [0, 0.12],
    launch: [0.16, 1.1],
    click: [1.3, 0.21],
    ring: [1.55, 0.55],
    blast: [2.14, 0.84],
    warp: [3.02, 0.94],
    dash: [4, 0.77],
    pop: [4.81, 0.7],
    shield: [5.55, 1.32],
    win: [6.91, 1.58]
} as const;
const skills = { flash: 'pop', ghost: 'dash', teleport: 'warp' } as const;
const traps = { blast: 'blast', brake: 'ring', sinkhole: 'warp' } as const;
const urls = { effects: effectsUrl, music: musicUrl };
export type Channel = keyof typeof urls;
type Screen = { width: number; visible: ReadonlyMap<number, Projection>; showingSkill: boolean };

export function audioPreferences() {
    const settings = { effects: true, music: true };
    if (typeof window === 'undefined') return settings;
    try {
        settings.effects = localStorage.getItem('pinball-effects') !== 'off';
        settings.music = localStorage.getItem('pinball-music') !== 'off';
    } catch {
        // 저장소가 차단된 환경에서도 소리를 조절할 수 있다.
    }
    return settings;
}

export function createPinballAudio(settings: Record<Channel, boolean>) {
    // 사용자 입력 직후에만 오디오를 열고, 로딩은 물리 계산과 독립적으로 진행한다.
    let context: AudioContext;
    try {
        context = new AudioContext();
    } catch {
        return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const effects = context.createGain();
    const music = context.createGain();
    effects.connect(context.destination);
    music.connect(context.destination);
    const buffers: Partial<Record<Channel, AudioBuffer>> = {};
    const pending = new Set<Channel>();
    let startTime: number | undefined;
    let quiet = false;
    let closing = 0;
    let previous = -1;
    let hitIndex = 0;
    let trapIndex = 0;
    let lastClick = -1;
    let lastTrap = -1;

    async function load(channel: Channel) {
        if (buffers[channel] || pending.has(channel)) return;
        pending.add(channel);
        try {
            const response = await fetch(urls[channel], { signal });
            if (!response.ok) return;
            const buffer = await context.decodeAudioData(await response.arrayBuffer());
            if (signal.aborted || closing) return;
            buffers[channel] = buffer;
            schedule(channel);
        } catch {
            // 파일 요청·디코딩 실패 시 해당 채널만 생략한다.
        } finally {
            pending.delete(channel);
        }
    }

    function mix() {
        const audible = !document.hidden;
        const level = settings.music && audible && !closing ? (quiet ? 0.18 : 0.4) : 0;
        music.gain.setTargetAtTime(level, context.currentTime, 0.035);
        effects.gain.setTargetAtTime(settings.effects && audible ? 1 : 0, context.currentTime, 0.01);
    }

    function sync() {
        if (signal.aborted) return;
        if (settings.effects) void load('effects');
        if (settings.music) void load('music');
        mix();
        if (!document.hidden && context.state === 'suspended') void context.resume().catch(() => {});
    }
    sync();
    document.addEventListener('visibilitychange', sync, { signal });

    function play(clip: keyof typeof clips, level: number, rate = 1, pan = 0, when = 0) {
        if (!settings.effects || !buffers.effects || document.hidden) return;
        try {
            const source = context.createBufferSource();
            source.buffer = buffers.effects;
            source.playbackRate.value = rate;
            const gain = context.createGain();
            gain.gain.value = level;
            const stereo = context.createStereoPanner();
            stereo.pan.value = pan;
            source.connect(gain).connect(stereo).connect(effects);
            source.start(when, ...clips[clip]);
        } catch {
            // 재생 장치 오류가 중계나 추첨을 중단하지 않게 한다.
            stop();
        }
    }

    // 첫 프레임이 늦어져도 출발 신호는 오디오 시계에 맞춰 재생한다.
    function schedule(channel: Channel) {
        const buffer = buffers[channel];
        if (startTime === undefined || !buffer || signal.aborted) return;
        const remaining = (startTime - performance.now()) / 1000;
        const start = context.currentTime + remaining;
        if (channel === 'effects') {
            for (const lead of [0.95, 0.68, 0.41]) {
                if (remaining >= lead - 0.05) play('pip', 0.17, 1, 0, Math.max(0, start - lead));
            }
            if (remaining >= -0.1) play('launch', 0.3, 1, 0, Math.max(0, start));
            return;
        }
        try {
            const source = context.createBufferSource();
            source.buffer = buffer;
            source.loop = true;
            // 168 BPM 후반 8마디만 반복한다. 뒤늦게 켜도 현재 중계 시간에 맞춘다.
            const loop = (32 * 60) / 168;
            source.loopStart = buffer.duration - loop;
            source.connect(music);
            const elapsed = Math.max(0, -remaining);
            const offset = elapsed - source.loopStart;
            source.start(Math.max(0, start), offset > 0 ? source.loopStart + (offset % loop) : elapsed);
        } catch {
            stop();
        }
    }

    function start(at: number) {
        startTime = at;
        schedule('effects');
        schedule('music');
    }

    // 음악은 실제 시간, 충돌과 스킬은 감속이 적용된 경기 기록을 따른다.
    function advance(replay: Replay, elapsed: number, time: number, slow: boolean, screen?: Screen) {
        if (signal.aborted) return;
        const duck = slow || !!screen?.showingSkill;
        if (quiet !== duck) {
            quiet = duck;
            mix();
        }
        const age = time - replay.skill.time;
        if (previous < replay.skill.time && age >= 0 && age < 0.2) play(skills[replay.skill.kind], 0.46);
        previous = time;

        // 화면에서 사라진 구슬과 탭 복귀 시 이미 지나간 충돌은 건너뛴다.
        function position(id: number) {
            const p = screen?.visible.get(id);
            if (screen && p && (p.opacity ?? 1) > 0.1) return (p.x / screen.width - 0.5) * 1.4;
        }
        while (trapIndex < replay.trapHits.length && replay.trapHits[trapIndex]!.time <= time) {
            const hit = replay.trapHits[trapIndex++]!;
            if (time - hit.time > 0.15 || elapsed - lastTrap < 0.32) continue;
            const pan = position(hit.id);
            if (pan === undefined) continue;
            play(
                hit.blocked ? 'shield' : traps[hit.trap.kind],
                0.32,
                hit.trap.kind === 'sinkhole' ? 0.75 : 1,
                pan
            );
            lastTrap = elapsed;
        }
        let strength = 0;
        let pan = 0;
        while (hitIndex < replay.hits.length && replay.hits[hitIndex]!.time <= time) {
            const hit = replay.hits[hitIndex++]!;
            if (time - hit.time > 0.12 || hit.strength <= strength) continue;
            const side = position(hit.id);
            if (side === undefined) continue;
            strength = hit.strength;
            pan = side;
        }
        if (strength && elapsed - lastClick >= 0.11 && elapsed - lastTrap > 0.1) {
            play('click', 0.14 + strength * 0.31, 0.76 + strength * 0.48 + pan * 0.12, pan);
            lastClick = elapsed;
        }
    }

    function stop() {
        if (signal.aborted) return;
        controller.abort();
        clearTimeout(closing);
        delete buffers.effects;
        delete buffers.music;
        void context.close().catch(() => {});
    }

    function finish() {
        if (signal.aborted) return;
        closing = window.setTimeout(stop, 1700);
        mix();
        play('win', 0.48);
    }

    return { sync, start, advance, finish, stop };
}
