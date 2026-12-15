import { directory as output } from './directory.ts';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const web = join(root, 'apps/web');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const mode = process.argv[2];
const options = process.argv.slice(3).filter((a) => a !== '--');
const baseline = mode === 'baseline';
const regression = mode === 'regression';
const paint = mode === 'paint';
const menuOnly = options.includes('--guild-list');
const suites = [
    'api/hard/http/auth',
    'api/hard/http/guild-view-refresh',
    'browser/preload',
    'browser/guild-switch',
    'browser/navigation-motion',
    'browser/ranking',
    'browser/privacy',
    'browser/champion-preferences',
    'browser/workflow-navigation',
    'browser/stats-live',
    'browser/auction-operations',
    'browser/rofl-results',
    'browser/record-seasons',
    'browser/scrim-lifecycle'
];
const ref = options.find((a) => a.startsWith('--ref='))?.slice(6);
if (paint && options.some((a) => !a.startsWith('--ref=')))
    throw new Error('첫 방문 비교는 --ref만 받습니다.');
if (!paint && !baseline && ref) throw new Error('기준 빌드에만 --ref를 지정할 수 있습니다.');
const revision = git(
    'rev-parse',
    '--verify',
    '--end-of-options',
    (baseline || paint ? (ref ?? 'aa474a0') : 'HEAD') + '^{commit}'
);
const directory = fileURLToPath(output);
mkdirSync(directory, { recursive: true });
const regressionFile = join(directory, 'regression.json');
if (regression) rmSync(regressionFile, { force: true });
if (baseline && existsSync(join(directory, menuOnly ? 'baseline-guild-list.json' : 'baseline.json')))
    throw new Error('기준 파일이 이미 있습니다. 새 측정이 필요하면 기존 기준 파일을 먼저 보관하세요.');
if (existsSync(join(web, '.env.test'))) process.loadEnvFile(join(web, '.env.test'));
if (!process.env.TEST_DATABASE_URL) throw new Error('격리 테스트용 TEST_DATABASE_URL이 필요합니다.');
const env = {
    ...process.env,
    DATABASE_URL: '',
    DISCORD_BOT_TOKEN: '',
    DISCORD_CLIENT_SECRET: '',
    DISCORD_CLIENT_ID: '',
    DISCORD_REDIRECT_URI: '',
    RIOT_API_KEY: '',
    BOT_INTERNAL_TOKEN: '',
    BOT_STATUS_URL: '',
    MSM2_ALLOW_TEST_HTTP: '1'
};
const scratch = mkdtempSync(join(directory, '.build-'));
try {
    let source = web;
    if (baseline || paint) {
        // 기준과 후보 모두 현재 테스트 코드로 측정하며 사용자 작업 트리를 전환하지 않는다.
        const archive = join(scratch, 'source.tar');
        git(
            'archive',
            '-o',
            archive,
            revision,
            'apps/web/src',
            'apps/web/static',
            'apps/web/vite.config.ts',
            'apps/web/package.json',
            'apps/web/tsconfig.json',
            'shared',
            'pnpm-lock.yaml'
        );
        execFileSync('tar', ['-xf', archive, '-C', scratch]);
        source = join(scratch, 'apps/web');
        if (git('rev-parse', revision + ':pnpm-lock.yaml') !== git('hash-object', 'pnpm-lock.yaml'))
            throw new Error('의존성 잠금 파일이 달라 기준과 비교할 수 없습니다.');
        symlinkSync(join(web, 'node_modules'), join(source, 'node_modules'), 'junction');
    }
    const buildApp = (cwd) => {
        execFileSync(process.execPath, [join(web, 'node_modules/vite/bin/vite.js'), 'build'], {
            cwd,
            env,
            stdio: 'inherit'
        });
        return pathToFileURL(join(cwd, 'build/handler.js')).href;
    };
    if (paint) {
        env.PERF_BASE_BUILD = buildApp(source);
        env.PERF_BASE_REVISION = revision;
        source = web;
    }
    const handler = buildApp(source);
    const dirty =
        !baseline &&
        !!git(
            'status',
            '--porcelain',
            '--',
            'apps/web/src',
            'apps/web/static',
            'apps/web/vite.config.ts',
            'shared',
            'pnpm-lock.yaml'
        );
    const build = (paint ? git('rev-parse', 'HEAD') : revision) + (dirty ? '+worktree' : '');
    const common = ['--experimental-strip-types', '--import', './tests/api/support/network-guard.mjs'];
    if (regression) {
        let pass = false;
        try {
            execFileSync(
                process.execPath,
                [
                    ...common,
                    '--test',
                    '--test-concurrency=2',
                    ...suites.map((file) => 'tests/' + file + '.test.ts')
                ],
                { cwd: web, stdio: 'inherit', env }
            );
            pass = true;
        } finally {
            writeFileSync(
                regressionFile,
                JSON.stringify({ revision: build, pass, suites, date: new Date().toISOString() }, null, 2) +
                    '\n'
            );
        }
    } else {
        execFileSync(
            process.execPath,
            [
                ...common,
                paint
                    ? 'tests/performance/first-paint.ts'
                    : menuOnly
                      ? 'tests/performance/guild-list.ts'
                      : 'tests/performance/measure.ts',
                ...options.filter((a) => !a.startsWith('--ref=') && a !== '--guild-list')
            ],
            {
                cwd: web,
                stdio: 'inherit',
                env: {
                    ...env,
                    PERF_BUILD: handler,
                    PERF_MODE: mode,
                    PERF_REVISION: build
                }
            }
        );
    }
} finally {
    rmSync(scratch, { recursive: true, force: true });
}
