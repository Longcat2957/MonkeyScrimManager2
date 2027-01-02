import { parseArgs } from 'node:util';
import { auctionMotions, findAuctionMotion } from '../../src/lib/features/scrims/auction-motion-catalog.ts';

export const scenes = {
    'guild-home': '서버 홈과 내전 현황',
    'admin-members': '관리자 멤버 목록',
    'admin-motion-menu': '멤버별 경매 연출 메뉴',
    'admin-motion': '연출 지정·호명·자동 복원',
    'admin-discord': 'Discord 연동 설정',
    'admin-audit': '변경 이력',
    'admin-seasons': '시즌 관리',
    'admin-errors': '오류 로그',
    'scrim-recruiting': '신청 가능한 내전',
    'scrim-full': '참가 정원 마감',
    'manual-formation': '수동 팀 편성',
    'auction-ready': '팀장 지정 전 경매',
    'auction-live': '입찰 대기 중인 경매',
    'auction-motion': '경매 후보 호명',
    'auction-sold': '첫 후보 낙찰 직후',
    'pinball-10': '10인 팀장 추첨',
    'pinball-20': '20인 팀장 추첨',
    bracket: '진행 중인 대진표',
    'match-result': 'ROFL 등록 후 경기 상세',
    'player-profile': '참가자 전적',
    statistics: '서버 통계',
    ranking: '서버 홈 순위',
    home: '서비스 홈',
    docs: '이용 안내'
};
export type Scene = keyof typeof scenes;
export const roles = ['manager', 'member', 'visitor', 'outsider', 'serviceAdmin'] as const;
export type Role = (typeof roles)[number];
const devices = {
    desktop: [1440, 900],
    mobile: [390, 844],
    small: [320, 640],
    phone: [360, 760],
    tablet: [768, 1024],
    laptop: [1280, 720],
    fhd: [1920, 1080],
    qhd: [2560, 1440]
} as const;

export const catalog = { scenes, roles, devices, motions: auctionMotions.map((m) => m.id) };
export const help = [
    './scripts/studio doctor | list [--json]',
    './scripts/studio guide [--docker] [--reuse-build]',
    './scripts/studio open | shot | check | video | compare <장면> [옵션]',
    './scripts/studio shot | check <장면1>,<장면2> [옵션]',
    '--role manager|member|visitor|outsider|serviceAdmin  --data showcase|standard|stress',
    '--theme light|dark|both  --device desktop,mobile|너비x높이  --headed  --full-page  --region main|dialog|menu',
    '--motion ' + catalog.motions.join('|') + '  --seed <숫자>  --stage select|ready|skill|finish|result',
    '--profile quick|full|recovery  --base <커밋>  --duration <초>  --audio',
    '--docker (임시 PostgreSQL)  --reuse-build (이미 만든 웹 빌드 사용)'
].join('\n');

function choice<T extends string>(input: string, allowed: readonly T[]): T {
    const match = allowed.find((item) => item === input);
    if (!match) throw new Error('지원하지 않는 값입니다. 선택 가능 값은 ' + allowed.join(', '));
    return match;
}

function deviceSize(name: string) {
    if (Object.hasOwn(devices, name)) return devices[name as keyof typeof devices];
    const m = /^(\d{3,4})x(\d{3,4})$/.exec(name);
    if (m && +m[1]! >= 280 && +m[1]! <= 3840 && +m[2]! >= 320 && +m[2]! <= 3840)
        return [+m[1]!, +m[2]!] as const;
    throw new Error('기기 이름이나 화면 크기를 확인해 주세요.');
}

export function parseOptions(args: string[]) {
    const flag = { type: 'boolean' } as const;
    const value = { type: 'string' } as const;
    const { positionals, values: v } = parseArgs({
        args,
        allowPositionals: true,
        options: {
            role: value,
            theme: value,
            device: value,
            data: value,
            seed: value,
            motion: value,
            stage: value,
            profile: value,
            base: value,
            duration: value,
            region: value,
            headed: flag,
            docker: flag,
            'reuse-build': flag,
            'full-page': flag,
            audio: flag
        }
    });
    const command = choice(positionals[0] ?? '', [
        'doctor',
        'guide',
        'shot',
        'check',
        'compare',
        'video',
        'open'
    ] as const);
    if (positionals.length !== (command === 'doctor' || command === 'guide' ? 1 : 2)) throw new Error(help);
    if (Object.values(v).some((x) => typeof x === 'string' && !x.trim()))
        throw new Error('옵션 값이 비어 있습니다.');
    if (command === 'doctor' && Object.keys(v).some((key) => key !== 'docker'))
        throw new Error('doctor는 --docker만 지원합니다.');
    if (command === 'guide' && Object.keys(v).some((key) => !['docker', 'reuse-build'].includes(key)))
        throw new Error('guide는 --docker와 --reuse-build만 지원합니다.');
    const scene = choice(positionals[1] ?? 'guild-home', Object.keys(scenes) as Scene[]);
    const role = choice(v.role ?? 'manager', roles);
    const region = v.region ? choice(v.region, ['main', 'dialog', 'menu'] as const) : undefined;
    if (region && (v['full-page'] || !['shot', 'compare'].includes(command)))
        throw new Error('영역 촬영은 shot 또는 compare에서 --full-page 없이 사용합니다.');
    const data = choice(v.data ?? 'showcase', ['standard', 'showcase', 'stress'] as const);
    const motion = findAuctionMotion(v.motion ?? 'monkey-king');
    if (!motion) throw new Error('지원하지 않는 경매 연출입니다.');
    const pinball = scene.startsWith('pinball-');
    if (v.seed !== undefined && !pinball) throw new Error('시드는 핀볼 장면에서만 사용합니다.');
    if (v.motion !== undefined && !['auction-motion', 'admin-motion'].includes(scene))
        throw new Error('연출 지정은 auction-motion 또는 admin-motion에서 사용합니다.');
    const seed = Number(v.seed ?? 4158848036);
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
        throw new Error('시드는 32비트 부호 없는 정수입니다.');
    const stage = choice(v.stage ?? 'select', ['select', 'ready', 'skill', 'finish', 'result'] as const);
    if (v.stage && (!pinball || !['shot', 'compare'].includes(command)))
        throw new Error('장면 시점은 핀볼 shot 또는 compare에서만 지정합니다.');
    if (v.audio && (!pinball || command !== 'video'))
        throw new Error('소리 포함 녹화는 핀볼 video에서 지원합니다.');
    if (v.duration !== undefined && (command !== 'video' || pinball))
        throw new Error('일반 영상에서만 녹화 시간을 지정합니다. 핀볼은 완주까지 녹화합니다.');
    if (v['full-page'] && command === 'video') throw new Error('영상은 뷰포트만 녹화합니다.');
    const duration = Number(
        v.duration ?? (scene === 'auction-motion' ? Math.ceil(motion.duration / 1000) + 1 : 4)
    );
    if (!Number.isFinite(duration) || duration <= 0 || duration > 120)
        throw new Error('영상 길이는 0초 초과 120초 이하로 지정해 주세요.');
    const check = command === 'check';
    const profile = choice(v.profile ?? 'quick', ['quick', 'full', 'recovery'] as const);
    if (v.profile && !check) throw new Error('profile은 check에서 사용합니다.');
    if (profile === 'recovery' && !pinball && scene !== 'admin-motion')
        throw new Error('recovery는 핀볼 또는 admin-motion에서 지원합니다.');
    if (v.base && command !== 'compare') throw new Error('base는 compare에서 사용합니다.');
    if (
        (pinball ||
            ['admin-motion-menu', 'admin-motion', 'auction-motion', 'auction-sold'].includes(scene)) &&
        role !== 'manager'
    )
        throw new Error('이 장면은 서버 관리자의 조작이 필요합니다.');
    const theme = choice(v.theme ?? (check ? 'both' : 'dark'), ['light', 'dark', 'both'] as const);
    const names =
        v.device?.split(',') ?? (check ? ['desktop', 'mobile'] : [command === 'video' ? 'fhd' : 'desktop']);
    if (!v.device && profile === 'full')
        names.push(
            'small',
            'phone',
            'laptop',
            ...(scene === 'home' || scene === 'docs' ? ['767x900', '768x900'] : ['1023x900', '1024x900'])
        );
    const views = [...new Set(names)].flatMap((device) => {
        const [width, height] = deviceSize(device);
        return (theme === 'both' ? ['light', 'dark'] : [theme]).map((mode) => ({
            device,
            width,
            height,
            theme: mode
        }));
    });
    if (['open', 'video'].includes(command) && views.length !== 1)
        throw new Error('한 화면 크기와 테마만 선택해 주세요.');
    return {
        command,
        scene,
        region,
        role,
        data,
        motion,
        seed,
        stage,
        profile,
        views,
        pinball,
        duration,
        base: v.base ?? 'main',
        audio: !!v.audio,
        docker: !!v.docker,
        headed: !!v.headed,
        reuse: !!v['reuse-build'],
        fullPage: !!v['full-page']
    };
}
export type Options = ReturnType<typeof parseOptions>;
export type View = Options['views'][number];

export function requests(args: string[]) {
    if ((args[0] === 'shot' || args[0] === 'check') && args[1]?.includes(',') && !args[1].startsWith('-')) {
        return [...new Set(args[1].split(','))].map((scene) =>
            parseOptions([args[0]!, scene, ...args.slice(2)])
        );
    }
    return [parseOptions(args)];
}
