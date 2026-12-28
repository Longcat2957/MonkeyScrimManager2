import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { statSync, writeFileSync, unlinkSync } from 'node:fs';
import type { Page } from 'playwright';
import { callCandidate, pinballDialog } from './browser.ts';
import type { Options } from './options.ts';
import type { Report } from './report.ts';

export function muxer() {
    for (const name of ['ffmpeg', 'gst-launch-1.0']) {
        if (spawnSync(name, [name === 'ffmpeg' ? '-version' : '--version']).status === 0) return name;
    }
}

// 촬영 중인 탭의 Web Audio 출력만 복제한다. 마이크와 시스템 소리에는 접근하지 않는다.
async function captureAudio(page: Page) {
    return page.evaluateHandle(() => {
        const connect = AudioNode.prototype.connect;
        let recorder: MediaRecorder | undefined;
        let sink: MediaStreamAudioDestinationNode | undefined;
        let peak = 0;
        let first = 0;
        let started = performance.now();
        const chunks: Blob[] = [];
        AudioNode.prototype.connect = new Proxy(connect, {
            apply(fn, node: AudioNode, args) {
                const context = node.context;
                if (context instanceof AudioContext && args[0] === context.destination) {
                    if (!sink) {
                        sink = context.createMediaStreamDestination();
                        recorder = new MediaRecorder(sink.stream, { mimeType: 'audio/webm;codecs=opus' });
                        recorder.ondataavailable = (e) => chunks.push(e.data);
                        first = performance.now();
                        recorder.start(500);
                    }
                    Reflect.apply(fn, node, [sink]);
                    const meter = context.createAnalyser();
                    Reflect.apply(fn, node, [meter]);
                    const samples = new Float32Array(meter.fftSize);
                    const measure = () => {
                        meter.getFloatTimeDomainData(samples);
                        for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
                        if (recorder?.state === 'recording') requestAnimationFrame(measure);
                    };
                    measure();
                }
                return Reflect.apply(fn, node, args);
            }
        });
        return {
            mark() {
                started = performance.now();
            },
            async finish() {
                AudioNode.prototype.connect = connect;
                if (!recorder || peak < 0.001) throw new Error('녹화 중 오디오 신호가 감지되지 않았습니다.');
                if (recorder.state !== 'inactive') {
                    const ended = new Promise<void>((resolve) => (recorder!.onstop = () => resolve()));
                    recorder.stop();
                    await ended;
                }
                const data = new Uint8Array(await new Blob(chunks).arrayBuffer());
                let encoded = '';
                for (let i = 0; i < data.length; i += 24576)
                    encoded += btoa(String.fromCharCode(...data.subarray(i, i + 24576)));
                return { encoded, delay: Math.max(0, Math.round(first - started)) };
            }
        };
    });
}

export async function record(page: Page, options: Options, run: Report) {
    const file = run.prefix + '.webm';
    const output = join(run.directory, file);
    const video = options.audio ? output + '.video.webm' : output;
    const sound = options.audio ? await captureAudio(page) : null;
    let frames = 0;
    await page.screencast.start({
        path: video,
        size: page.viewportSize()!,
        fps: 30,
        onFrame: () => {
            frames++;
        }
    });
    try {
        await sound?.evaluate((c) => c.mark());
        if (options.pinball) {
            const dialog = pinballDialog(page);
            await dialog.getByRole('button', { name: '추첨 시작' }).click();
            await dialog.getByRole('img', { name: /3D 핀볼/ }).waitFor({ timeout: 32000 });
            await dialog.getByRole('button', { name: '팀장 배정' }).waitFor({ timeout: 75000 });
            await page.waitForTimeout(1800);
        } else {
            if (options.scene === 'auction-motion') await callCandidate(page, options);
            await page.waitForTimeout(options.duration * 1000);
        }
    } finally {
        await page.screencast.stop();
    }
    if (!frames || !statSync(video).size) throw new Error('녹화된 프레임이 없습니다.');
    if (sound) {
        const { encoded, delay } = await sound.evaluate((c) => c.finish());
        const audio = output + '.audio.webm';
        if (!encoded) throw new Error('오디오 스트림이 비어 있습니다.');
        writeFileSync(audio, Buffer.from(encoded, 'base64'));
        if (muxer() === 'ffmpeg') {
            execFileSync('ffmpeg', [
                '-v',
                'error',
                '-i',
                video,
                '-itsoffset',
                String(delay / 1000),
                '-i',
                audio,
                '-map',
                '0:v',
                '-map',
                '1:a',
                '-c',
                'copy',
                output
            ]);
        } else {
            execFileSync('gst-launch-1.0', [
                '-q',
                '-e',
                'webmmux',
                'name=m',
                '!',
                'filesink',
                'location=' + output,
                'filesrc',
                'location=' + video,
                '!',
                'matroskademux',
                '!',
                'queue',
                '!',
                'm.video_0',
                'filesrc',
                'location=' + audio,
                '!',
                'matroskademux',
                '!',
                'identity',
                'ts-offset=' + delay * 1000000,
                '!',
                'queue',
                '!',
                'm.audio_0'
            ]);
        }
        if (statSync(output).size < statSync(audio).size) throw new Error('영상과 소리 합성에 실패했습니다.');
        unlinkSync(video);
        unlinkSync(audio);
        run.result.steps.push('Web Audio 신호 확인');
    }
    run.result.evidence.push({ step: '영상', file, review: [] });
    console.log(file);
}
