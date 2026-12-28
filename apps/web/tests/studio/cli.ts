import { chromium, type Browser } from 'playwright';
import { constants, accessSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { catalog, help, requests, scenes, type Options, type View } from './options.ts';
import { build, database, output, scoped } from './environment.ts';
import { createHttpFixture } from '../api/support/http.ts';
import { prepare } from './scenes.ts';
import { enter, visit } from './browser.ts';
import { check, permissions } from './checks.ts';
import { compare, report, type Report } from './report.ts';
import { commands, interact } from './interactive.ts';
import { muxer, record } from './video.ts';

function message(error: unknown): string {
    if (error instanceof AggregateError) return error.errors.map(message).join('\n');
    return (error instanceof Error ? error.message : '실행 실패')
        .replace(/postgres(ql)?:\/\/\S+|__Host-monkeybot_session=\S+/gi, '[비공개]')
        .replace(/\u001b\[[0-9;]*m/g, '')
        .slice(0, 800);
}

async function execute(
    browser: Browser,
    options: Options,
    view: View,
    handler: URL,
    run: Report,
    before?: string,
    lines?: AsyncIterator<string>
) {
    return scoped(async (scope) => {
        const scenario = await prepare(scope, handler, options);
        scope.after(async () => {
            for (const context of browser.contexts()) await context.close();
        });
        const current = await visit(browser, scenario, options, view);
        const { result } = run;
        try {
            await enter(scenario, current, options);
            result.steps.push('화면 진입');
            let reset = false;
            if (lines)
                reset = (await interact(browser, scenario, options, view, current, run, lines)) === 'reset';
            else if (options.command === 'video') await record(current.page, options, run);
            else {
                const file = await run.shot(current.page, options.scene);
                if (before) await compare(current.page, run, before, file);
                if (options.command === 'check') {
                    if (options.scene.startsWith('admin-') && view === options.views[0]) {
                        await permissions(browser, scenario, options);
                        result.steps.push('관리 접근 권한·메뉴 5종');
                    }
                    await check(browser, scenario, current, options, view, run);
                }
            }
            if (current.errors.length) throw new Error(current.errors.join('\n'));
            return { reset };
        } catch (error) {
            if (!current.page.isClosed()) await run.shot(current.page, '실패 시점').catch(() => {});
            throw error;
        }
    });
}

async function main() {
    const args = process.argv.slice(2);
    if (!args.length || args.includes('--help')) return console.log(help);
    if (args[0] === 'list')
        return args.includes('--json')
            ? console.log(JSON.stringify(catalog))
            : console.log(
                  Object.entries(scenes)
                      .map(([id, name]) => id.padEnd(20) + name)
                      .join('\n')
              );
    const batch = requests(args);
    const first = batch[0]!;
    await scoped(async (scope) => {
        if (first.audio && !muxer()) throw new Error('오디오 합성에 FFmpeg 또는 GStreamer가 필요합니다.');
        if (first.command === 'guide' && muxer() !== 'ffmpeg')
            throw new Error('이용 안내 GIF를 만들려면 FFmpeg를 설치해 주세요.');
        mkdirSync(output, { recursive: true });
        accessSync(output, constants.W_OK);
        let stopping = false;
        let active: Browser | undefined;
        const stop = () => {
            stopping = true;
            process.exitCode = 130;
            void active?.close();
        };
        process.on('SIGINT', stop);
        process.on('SIGTERM', stop);
        scope.after(async () => {
            process.off('SIGINT', stop);
            process.off('SIGTERM', stop);
        });
        await database(scope, first.docker);
        if (stopping) return;
        const browser = await chromium.launch({
            headless: !first.headed,
            handleSIGINT: false,
            handleSIGTERM: false
        });
        active = browser;
        scope.after(() => browser.close());
        if (stopping) return;
        if (first.command === 'doctor') {
            console.log('Chromium', browser.version(), '· 오디오 합성', muxer() ?? '도구 없음');
            if (!existsSync(resolve('build/handler.js'))) console.log('웹 빌드가 없어 새로 준비합니다.');
            const current = build(scope, existsSync(resolve('build/handler.js')));
            const f = await createHttpFixture(scope, [], { handler: current.handler });
            const response = await f.request('/');
            await response.body?.cancel();
            if (!response.ok) throw new Error('로컬 앱 응답 오류');
            console.log('격리 DB · 로컬 앱 응답 확인');
            return;
        }
        const builds = first.command === 'compare' ? [build(scope, false, first.base)] : [];
        builds.push(build(scope, first.reuse));
        if (first.command === 'guide') {
            const { captureGuide } = await import('./guide.ts');
            await captureGuide(browser, builds[0]!.handler);
            return;
        }
        const lines = first.command === 'open' ? commands(browser) : undefined;
        for (const options of batch) {
            const log = report(options, browser.version());
            for (const view of options.views) {
                let before: string | undefined;
                for (const target of builds) {
                    let reset = false;
                    do {
                        if (stopping) return;
                        const run = log.start(view, target.revision);
                        try {
                            const outcome = await execute(
                                browser,
                                options,
                                view,
                                target.handler,
                                run,
                                before,
                                lines
                            );
                            reset = outcome.reset;
                            before = run.result.evidence[0]?.file;
                        } catch (error) {
                            run.result.error =
                                (run.result.steps.length ? '실행 실패 · ' : '준비 실패 · ') + message(error);
                            console.error(run.result.error);
                            process.exitCode = stopping ? 130 : 1;
                            break;
                        } finally {
                            log.save();
                        }
                    } while (reset);
                    if (!before && options.command === 'compare') break;
                }
            }
        }
    });
}
main().catch((error) => {
    console.error(message(error));
    process.exitCode ||= 1;
});
