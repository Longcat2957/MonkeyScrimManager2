import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import type { FixtureScope } from '../api/support/database.ts';
import { testDatabaseUrl } from '../api/support/database.ts';

const root = resolve('../..');
const web = process.cwd();
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
export const output = resolve(root, 'artifacts/studio');

export async function scoped<T>(run: (scope: FixtureScope) => Promise<T>) {
    const actions: (() => Promise<void>)[] = [];
    const errors: unknown[] = [];
    let result: T;
    try {
        result = await run({ after: (fn) => actions.push(fn) });
    } catch (error) {
        errors.push(error);
    }
    for (const cleanup of actions.reverse()) {
        try {
            await cleanup();
        } catch (error) {
            errors.push(error);
        }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, '실행 또는 정리에 실패했습니다.');
    return result!;
}

export async function database(scope: FixtureScope, docker: boolean) {
    if (!docker) {
        if (!process.env.TEST_DATABASE_URL && existsSync('.env.test'))
            process.env.TEST_DATABASE_URL =
                parseEnv(readFileSync('.env.test', 'utf8')).TEST_DATABASE_URL ?? '';
        if (!process.env.TEST_DATABASE_URL?.trim())
            throw new Error(
                'Studio에 사용할 테스트 DB가 없습니다. --docker를 붙이거나 TEST_DATABASE_URL을 설정해 주세요.'
            );
        testDatabaseUrl();
        return;
    }
    // 이번 실행만 쓰는 컨테이너다. 비밀번호는 명령행이나 보고서에 남기지 않는다.
    const password = randomBytes(24).toString('hex');
    const id = execFileSync(
        'docker',
        [
            'run',
            '-d',
            '--rm',
            '--label',
            'monkeybot.studio=true',
            '-e',
            'POSTGRES_PASSWORD',
            '-p',
            '127.0.0.1::5432',
            'postgres:17'
        ],
        {
            env: { PATH: process.env.PATH, HOME: process.env.HOME, POSTGRES_PASSWORD: password },
            encoding: 'utf8'
        }
    ).trim();
    scope.after(async () => {
        execFileSync('docker', ['stop', id]);
    });
    const port = execFileSync('docker', ['port', id, '5432/tcp'], { encoding: 'utf8' })
        .trim()
        .split(':')
        .at(-1);
    process.env.TEST_DATABASE_URL = 'postgresql://postgres:' + password + '@127.0.0.1:' + port + '/postgres';
    for (let i = 0; i < 40; i++) {
        if (spawnSync('docker', ['exec', id, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']).status === 0)
            return;
        await wait(500);
    }
    throw new Error('임시 DB 기동 시간 초과');
}

export function build(scope: FixtureScope, reuse: boolean, base?: string) {
    let dir = web;
    let revision = git('rev-parse', 'HEAD');
    if (base !== undefined) {
        revision = git('rev-parse', '--verify', '--end-of-options', base + '^{commit}');
        if (
            git('rev-parse', revision + ':pnpm-lock.yaml') !== git('hash-object', 'pnpm-lock.yaml') ||
            git('diff', '--name-only', revision, '--', 'apps/web/drizzle')
        )
            throw new Error('기준 빌드의 의존성 또는 DB 스키마가 다릅니다.');
        mkdirSync(output, { recursive: true });
        const scratch = mkdtempSync(join(output, '.baseline-'));
        scope.after(async () => rmSync(scratch, { recursive: true, force: true }));
        const archive = join(scratch, 'app.tar');
        git(
            'archive',
            '-o',
            archive,
            revision,
            'apps/web/src',
            'apps/web/static',
            'apps/web/package.json',
            'apps/web/tsconfig.json',
            'apps/web/vite.config.ts',
            'shared'
        );
        execFileSync('tar', ['-xf', archive, '-C', scratch]);
        dir = join(scratch, 'apps/web');
        symlinkSync(join(web, 'node_modules'), join(dir, 'node_modules'), 'junction');
    } else if (reuse) {
        revision = 'reused-build';
    } else if (
        git(
            'status',
            '--porcelain',
            '--',
            'apps/web/src',
            'apps/web/static',
            'shared',
            'apps/web/vite.config.ts',
            'apps/web/package.json',
            'pnpm-lock.yaml'
        )
    )
        revision += '+worktree';
    if (!reuse || base !== undefined) {
        console.error('웹 빌드 중', revision);
        const env = {
            ...process.env,
            DATABASE_URL: '',
            DISCORD_CLIENT_ID: '',
            DISCORD_CLIENT_SECRET: '',
            DISCORD_REDIRECT_URI: '',
            DISCORD_BOT_TOKEN: '',
            RIOT_API_KEY: '',
            BOT_INTERNAL_TOKEN: '',
            BOT_STATUS_URL: '',
            TEST_DATABASE_URL: ''
        };
        execFileSync(
            process.execPath,
            [join(web, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'error'],
            { cwd: dir, env, stdio: ['ignore', 'ignore', 'inherit'] }
        );
    }
    const handler = join(dir, 'build/handler.js');
    if (!existsSync(handler)) throw new Error('웹 빌드가 없습니다. --reuse-build를 빼고 실행해 주세요.');
    return { revision, handler: pathToFileURL(handler) };
}
