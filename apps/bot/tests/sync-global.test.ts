import assert from 'node:assert/strict';
import test from 'node:test';
import { ApplicationCommandType, Routes } from 'discord.js';
import { commands } from '../src/commands/definitions.ts';
import { syncGlobalCommands } from '../src/commands/sync-global.ts';

const applicationId = '123456789012345678';
const route = Routes.applicationCommands(applicationId);
const body = commands.map((command) => command.toJSON());
const deployed = body.map((command, index) => ({
    ...command,
    id: String(index),
    application_id: applicationId,
    version: '123',
    name_localizations: null,
    description_localizations: null,
    options: undefined,
    default_member_permissions: null,
    nsfw: false
}));

test('전역 명령의 순서와 Discord 기본값만 다르면 다시 등록하지 않는다', async () => {
    const changed = await syncGlobalCommands(
        {
            async get(path, options) {
                assert.equal(path, route);
                assert.equal(options?.query?.get('with_localizations'), 'true');
                return deployed.toReversed();
            },
            async put() {
                assert.fail('같은 전역 명령을 덮어썼습니다.');
            }
        },
        applicationId
    );
    assert.equal(changed, false);
});

test('전역 명령의 설명·옵션·권한·목록이 달라지면 한 번만 등록한다', async () => {
    for (const current of [
        deployed.map((command) => ({ ...command, description: '이전 설명' })),
        deployed.map((command) => ({
            ...command,
            options: [{ type: 3, name: '라인', description: '희망 라인' }]
        })),
        deployed.map((command) => ({ ...command, default_member_permissions: '8' })),
        deployed.slice(1),
        [...deployed, { ...deployed[0], name: '지난명령' }]
    ]) {
        let writes = 0;
        const rest = {
            async get() {
                return writes ? deployed : current;
            },
            async put(path: string, options?: { body?: unknown }) {
                assert.equal(path, route);
                assert.deepEqual(options?.body, body);
                writes++;
                return deployed;
            }
        };
        assert.equal(await syncGlobalCommands(rest, applicationId), true);
        assert.equal(await syncGlobalCommands(rest, applicationId), false);
        assert.equal(writes, 1);
    }
});

test('조회 실패와 다른 유형의 전역 명령이 있을 때 일괄 등록하지 않는다', async () => {
    let writes = 0;
    const put = async () => {
        writes++;
        return deployed;
    };
    await assert.rejects(
        syncGlobalCommands(
            {
                get: async () => {
                    throw new Error('조회 실패');
                },
                put
            },
            applicationId
        ),
        /조회 실패/
    );
    const get = async () => [...deployed, { type: ApplicationCommandType.User, name: '사용자 메뉴' }];
    await assert.rejects(syncGlobalCommands({ get, put }, applicationId), /슬래시 명령 외/);
    assert.equal(writes, 0);
});

test('등록 실패와 불완전한 응답을 CD에 전달한다', async () => {
    const get = async () => [];
    await assert.rejects(
        syncGlobalCommands(
            {
                get,
                put: async () => {
                    throw new Error('등록 실패');
                }
            },
            applicationId
        ),
        /등록 실패/
    );
    await assert.rejects(
        syncGlobalCommands({ get, put: async () => deployed.slice(1) }, applicationId),
        /등록 결과/
    );
});
