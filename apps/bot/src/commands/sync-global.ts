import { isDeepStrictEqual } from 'node:util';
import { ApplicationCommandType, Routes, type APIApplicationCommand, type REST } from 'discord.js';
import { commands } from './definitions.js';

export class CommandSyncError extends Error {}

// Discord가 부여한 ID·버전과 응답 순서는 제외하고 생략 가능한 기본값을 맞춘다.
function definition(command: Partial<APIApplicationCommand>) {
    return {
        type: command.type,
        name: command.name,
        description: command.description,
        name_localizations: command.name_localizations ?? null,
        description_localizations: command.description_localizations ?? null,
        options: command.options ?? [],
        contexts: command.contexts,
        integration_types: command.integration_types,
        default_member_permissions: command.default_member_permissions ?? null,
        nsfw: command.nsfw ?? false
    };
}

export async function syncGlobalCommands(rest: Pick<REST, 'get' | 'put'>, applicationId: string) {
    const route = Routes.applicationCommands(applicationId);
    const body = commands.map((command) => command.toJSON());
    const expected = new Set(body.map(definition));
    const matches = (values: APIApplicationCommand[]) =>
        isDeepStrictEqual(new Set(values.map(definition)), expected);
    const current = (await rest.get(route, {
        query: new URLSearchParams({ with_localizations: 'true' })
    })) as APIApplicationCommand[];
    if (matches(current)) return false;
    // 일괄 등록은 다른 유형의 전역 명령까지 교체하므로 관리하지 않는 메뉴는 지우지 않는다.
    if (current.some((command) => command.type !== ApplicationCommandType.ChatInput))
        throw new CommandSyncError('슬래시 명령 외의 전역 명령이 있어 일괄 등록을 중단했습니다.');
    const updated = (await rest.put(route, { body })) as APIApplicationCommand[];
    if (!matches(updated))
        throw new CommandSyncError('Discord 전역 명령 등록 결과가 배포한 정의와 다릅니다.');
    return true;
}
