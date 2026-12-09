import { createHash } from 'node:crypto';
import { dev } from '$app/env';
import { error, fail } from '@sveltejs/kit';
import {
    getMockMatch,
    previewMockGame,
    recordMockGame,
    setMockMatchSide,
    type RawGame
} from '#lib/mocks/matches.ts';
import { findMockGuild } from '#lib/mocks/session.ts';
import { findMockScrim } from '#lib/mocks/scrims.ts';
import { getScrim } from '#lib/server/scrims/queries.ts';
import { getDb } from '#lib/server/db/index.ts';
import { getMatch } from '#lib/server/matches/queries.ts';
import { getMatchOperationContext } from '#lib/server/matches/operation-context.ts';
import { previewMatchRofl } from '#lib/server/matches/results.ts';
import {
    confirmMatchLineup,
    releaseMatchLineup,
    setMatchSide,
    importMatchRofl,
    revertLastMatchGame
} from '#lib/server/matches/service.ts';
import { requireUser } from '#lib/server/auth/guards.ts';
import { actionFailure } from '#lib/server/actions.ts';
import { DomainError } from '#lib/server/errors.ts';
import { RiotError } from '#lib/server/riot/errors.ts';
import type { LolPosition } from '#lib/features/guild/types.ts';
import type { RoflPreview } from '#lib/features/matches/rofl-preview.ts';
import { routeError } from '#lib/server/http.ts';
import { dataDragonSplashUrl } from '#lib/server/ddragon/assets.ts';
import { championResolver } from '#lib/server/ddragon/champions.ts';
import { loadoutResolver } from '#lib/server/ddragon/loadout.ts';
import { latestDataDragonVersion } from '#lib/server/guild/ranking.ts';
import { RoflError } from '#lib/server/rofl/format.ts';
import { readRoflForm } from '#lib/server/rofl/processing.ts';
import { uploadAdmission, uploadLimits } from '#lib/server/rofl/processing-runtime.ts';
import { noteFinalError, OperationLimitError } from '#lib/server/operations/errors.ts';
import { noteRequestAction, noteResponseFailure, observeActions } from '#lib/server/operations/context.ts';
import type { Actions, PageServerLoad } from './$types';

// 실제 경기 파일은 수십 MB 안쪽이다. 이보다 크면 읽기 전에 거절한다.
const MAX_ROFL_BYTES = 64 * 1024 * 1024;

export const load: PageServerLoad = async ({ params, url, locals }) => {
    const version = await latestDataDragonVersion();
    const [champion, loadout] = await Promise.all([championResolver(version), loadoutResolver(version)]);
    const resolvers = {
        champion,
        ...loadout,
        splash: (championId: string) => (version && championId ? dataDragonSplashUrl(championId) : null)
    };
    try {
        if (dev && findMockGuild(params.guildId)) {
            const result = await getMockMatch(
                params.guildId,
                params.matchId,
                url.searchParams.get('game'),
                resolvers
            );
            if (!result) error(404, '경기를 찾을 수 없습니다.');
            const scrim = findMockScrim(params.guildId, result.match.scrim.id);
            if (!scrim) error(404, '내전을 찾을 수 없습니다.');
            return { ...result, scrim };
        }
        const result = await getMatch(
            getDb(),
            locals.actor,
            params.guildId,
            params.matchId,
            url.searchParams.get('game'),
            resolvers
        );
        if (!result) error(404, '경기를 찾을 수 없습니다.');
        const scrim = await getScrim(getDb(), locals.actor, params.guildId, result.match.scrim.id);
        if (!scrim) error(404, '내전을 찾을 수 없습니다.');
        const operation = await getMatchOperationContext(
            getDb(),
            locals.actor,
            params.guildId,
            params.matchId
        );
        return { ...result, scrim, operation, can: { upload: operation.can.upload } };
    } catch (cause) {
        routeError(cause);
    }
};

async function toRawGame(bytes: Uint8Array, signal: AbortSignal): Promise<RawGame | string> {
    try {
        const { projectRoflInWorker } = await import('#lib/server/rofl/processing-worker.ts');
        const projection = await projectRoflInWorker(bytes, { timeoutMs: uploadLimits.parseMs, signal });
        if (projection.result.status !== 'consistent') return '결과를 확인할 수 없어 기록하지 않았어요';
        if (
            projection.participants.length !== 10 ||
            [100, 200].some((id) => projection.participants.filter((p) => p.teamId === id).length !== 5) ||
            projection.participants.some(
                (p) =>
                    !p.riotId.gameName ||
                    !p.riotId.tagLine ||
                    !p.champion ||
                    p.stats.kills === null ||
                    p.stats.deaths === null ||
                    p.stats.assists === null
            )
        )
            return '양 팀 다섯 명의 계정과 최종 성적이 필요해요';
        return {
            gameVersion: projection.gameVersion,
            gameLengthMs: projection.gameLengthMs,
            participants: projection.participants.map((player) => ({
                riotId: player.riotId,
                champion: player.champion,
                teamId: player.teamId,
                win: player.win,
                stats: player.stats,
                loadout: { ...player.loadout, keystoneId: player.loadout.runeIds[0] ?? null }
            }))
        };
    } catch (cause) {
        if (cause instanceof RoflError) return '읽을 수 없는 ROFL 파일이에요';
        throw cause;
    }
}

type ActionEvent = Parameters<NonNullable<Actions[string]>>[0];

function integer(data: FormData, name: string) {
    const value = data.get(name);
    return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
}

async function changeLineup(name: 'confirmLineup' | 'releaseLineup' | 'revertResult', event: ActionEvent) {
    const { request, params, locals, setHeaders } = event;
    try {
        requireUser(locals.actor);
        const data = await request.formData();
        const input = {
            expectedRevision: integer(data, 'expectedRevision')
        };
        const db = getDb();
        if (name === 'confirmLineup') {
            let players: { participantId: string; position: LolPosition }[];
            try {
                players = JSON.parse(String(data.get('players') ?? ''));
                if (!Array.isArray(players)) throw new Error();
            } catch {
                throw new DomainError('INVALID_INPUT', '출전 선수를 다시 확인해 주세요');
            }
            await confirmMatchLineup(db, locals.actor, params.guildId, params.matchId, {
                ...input,
                players
            });
        } else if (name === 'releaseLineup') {
            await releaseMatchLineup(db, locals.actor, params.guildId, params.matchId, {
                ...input,
                lineupId: String(data.get('lineupId') ?? '')
            });
        } else {
            await revertLastMatchGame(db, locals.actor, params.guildId, params.matchId, {
                expectedRevision: input.expectedRevision,
                gameId: String(data.get('gameId') ?? ''),
                reason: '운영자가 마지막 세트 결과를 취소함'
            });
        }
        return { saved: true };
    } catch (cause) {
        return actionFailure(cause, setHeaders);
    }
}

async function previewResponse(preview: RoflPreview) {
    const champion = await championResolver(await latestDataDragonVersion());
    for (const player of preview.players) player.champion = champion(player.champion).name;
    return { preview };
}

async function processRofl({ request, params, locals, setHeaders }: ActionEvent, previewOnly: boolean) {
    noteRequestAction(previewOnly ? 'rofl_preview' : 'rofl_upload');
    let release: (() => void) | undefined;
    try {
        const demo = dev && Boolean(findMockGuild(params.guildId));
        const user = demo ? null : requireUser(locals.actor);
        release = uploadAdmission.claim(user?.userId ?? `demo:${params.guildId}`);
        const data = await readRoflForm(request, uploadLimits.bodyMs);
        const file = data.get('file');
        if (!(file instanceof File) || !file.name.toLowerCase().endsWith('.rofl')) {
            noteResponseFailure({ status: 400, code: 'INVALID_INPUT' });
            return fail(400, { message: 'ROFL 파일을 골라 주세요' });
        }
        if (file.size > MAX_ROFL_BYTES) {
            noteResponseFailure({ status: 413, code: 'ROFL_BODY_TOO_LARGE' });
            return fail(413, { message: '파일이 너무 커요' });
        }
        const previewDigest = String(data.get('previewDigest') ?? '');
        if (!previewOnly && !/^[a-f0-9]{64}$/.test(previewDigest))
            throw new DomainError('INVALID_INPUT', '먼저 등록값을 미리 확인해 주세요');
        const bytes = new Uint8Array(await file.arrayBuffer());
        const input = {
            expectedRevision: integer(data, 'expectedRevision'),
            nextGameNumber: integer(data, 'expectedGameNumber'),
            blueTeamSlot: String(data.get('blueTeamSlot') ?? '') as 'a' | 'b',
            blueTeamConfirmed: data.get('blueTeamConfirmed') === 'true'
        };
        if (demo) {
            const raw = await toRawGame(bytes, request.signal);
            if (typeof raw === 'string') return fail(422, { message: raw });
            // 명시적 개발 샘플은 운영 DB와 분리된 메모리 예시만 변경한다.
            const digest = createHash('sha256')
                .update(JSON.stringify([params.guildId, params.matchId, input]))
                .update(bytes)
                .digest('hex');
            if (previewOnly) {
                const candidate = previewMockGame(params.guildId, params.matchId, raw, input);
                if ('status' in candidate) return fail(candidate.status, { message: candidate.message });
                return await previewResponse({ ...candidate, digest });
            }
            if (digest !== previewDigest)
                throw new DomainError('CONFLICT', '등록값이 달라졌어요. 다시 확인해 주세요');
            const result = await recordMockGame(params.guildId, params.matchId, raw, input);
            if ('status' in result) return fail(result.status, { message: result.message });
            return result;
        }
        const db = getDb();
        const slot = { ...input, lineupId: String(data.get('lineupId') ?? ''), bytes };
        const deps = { roflProcessing: { timeoutMs: uploadLimits.parseMs, signal: request.signal } };
        if (previewOnly)
            return await previewResponse(
                await previewMatchRofl(db, locals.actor, params.guildId, params.matchId, slot, deps)
            );
        return await importMatchRofl(
            db,
            locals.actor,
            params.guildId,
            params.matchId,
            { ...slot, previewDigest },
            deps
        );
    } catch (cause) {
        if (cause instanceof OperationLimitError && [408, 413, 429].includes(cause.status))
            setHeaders({ Connection: 'close' });
        if (cause instanceof RoflError) {
            noteResponseFailure({
                status: 422,
                code: 'INVALID_INPUT',
                detail: { reason: 'ROFL_INVALID_FILE' }
            });
            return fail(422, { message: '읽을 수 없는 ROFL 파일이에요' });
        }
        if (cause instanceof RiotError) {
            noteFinalError(cause);
            if (cause.retryAfterSeconds) setHeaders({ 'Retry-After': String(cause.retryAfterSeconds) });
            return fail(cause.status, {
                message: 'Riot 계정 정보를 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요'
            });
        }
        return actionFailure(cause, setHeaders);
    } finally {
        release?.();
    }
}

const pageActions: Actions = {
    confirmLineup: (event) => changeLineup('confirmLineup', event),
    releaseLineup: (event) => changeLineup('releaseLineup', event),
    revertResult: (event) => changeLineup('revertResult', event),
    setSide: async ({ params, request, locals, setHeaders }) => {
        try {
            const preview = dev && findMockGuild(params.guildId);
            if (!preview) requireUser(locals.actor);
            const data = await request.formData();
            const input = {
                expectedRevision: integer(data, 'expectedRevision'),
                nextGameNumber: integer(data, 'nextGameNumber'),
                blueTeamSlot: String(data.get('blueTeamSlot') ?? '') as 'a' | 'b'
            };
            if (preview) {
                const failure = setMockMatchSide(params.guildId, params.matchId, input);
                if (failure) return fail(failure.status, { message: failure.message });
            } else {
                await setMatchSide(getDb(), locals.actor, params.guildId, params.matchId, input);
            }
            return { saved: true };
        } catch (cause) {
            return actionFailure(cause, setHeaders);
        }
    },
    preview: (event) => processRofl(event, true),
    upload: (event) => processRofl(event, false)
};

export const actions: Actions = observeActions(pageActions);
