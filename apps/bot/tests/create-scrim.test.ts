import assert from 'node:assert/strict';
import test from 'node:test';
import { ComponentType, MessageFlags } from 'discord.js';
import type { Interaction, ModalBuilder } from 'discord.js';
import type { BotCreateScrimInput } from '../../../shared/bot-api.js';
import { BotApiError, type BotApi } from '../src/api/client.ts';
import { creationModal, ScrimCreationForms, submitScrimCreation } from '../src/interactions/create-scrim.ts';
import { createInteractionHandler } from '../src/interactions/router.ts';
import { GUILD, SCRIM, USER } from './fixtures.ts';

const origin = new URL('https://monkeybot.example');
const originalId = '970000000000000800';
type Draft = {
    title: string;
    scheduledAt: string;
    teamCount: string;
    reserveCapacity: string;
    hardFearless: string;
};
const draft: Draft = {
    title: '금요일 내전',
    scheduledAt: '',
    teamCount: '2',
    reserveCapacity: '0',
    hardFearless: 'false'
};

function interaction(
    kind: 'command' | 'modal' | 'button',
    customId = '',
    values: Draft = draft,
    actorId = USER
) {
    const replies: unknown[] = [];
    const modals: ModalBuilder[] = [];
    const value = {
        id: kind === 'command' ? originalId : '970000000000000801',
        commandName: '내전모집',
        customId,
        guildId: GUILD,
        user: { id: actorId },
        deferred: false,
        replied: false,
        isAutocomplete: () => false,
        isChatInputCommand: () => kind === 'command',
        isButton: () => kind === 'button',
        isStringSelectMenu: () => false,
        isModalSubmit: () => kind === 'modal',
        isRepliable: () => true,
        fields: {
            getTextInputValue: (key: keyof Draft) => values[key],
            getStringSelectValues: (key: keyof Draft) => [values[key]]
        },
        deferReply: async (options: unknown) => {
            assert.deepEqual(options, { flags: MessageFlags.Ephemeral });
            value.deferred = true;
        },
        deferUpdate: async () => {
            value.deferred = true;
        },
        showModal: async (modal: ModalBuilder) => {
            modals.push(modal);
            value.replied = true;
        },
        reply: async (reply: unknown) => {
            replies.push(reply);
            value.replied = true;
        },
        editReply: async (reply: unknown) => {
            replies.push(reply);
        },
        followUp: async () => assert.fail('모달 결과는 기존 응답을 갱신한다.')
    };
    return { value: value as unknown as Interaction, replies, modals };
}

function scheduleField(modal: ModalBuilder): string {
    const fields = modal.toJSON().components.filter((component) => component.type === ComponentType.Label);
    const schedule = fields
        .map((field) => field.component)
        .find((field) => field.type === ComponentType.TextInput && field.custom_id === 'scheduledAt');
    assert.ok(schedule?.type === ComponentType.TextInput);
    return schedule.value ?? '';
}

test('한국 시각 23:45에 연 새 모집은 다음 날 00:15를 표시하고 같은 시각을 저장한다', async (t) => {
    const now = Date.parse('2026-11-19T23:45:59+09:00');
    t.mock.method(Date, 'now', () => now);
    const calls: BotCreateScrimInput[] = [];
    const handler = createInteractionHandler(
        {
            createScrim: async (_guild: string, input: BotCreateScrimInput) => {
                calls.push(input);
                return { scrimId: SCRIM, isAdmin: true, publication: { state: 'unconfigured' } };
            }
        } as BotApi,
        origin
    );
    const command = interaction('command');
    await handler(command.value);
    const modal = command.modals[0]!;
    const scheduledAt = scheduleField(modal);
    assert.equal(scheduledAt, '2026-11-20 00:15');
    await handler(interaction('modal', modal.data.custom_id!, { ...draft, scheduledAt }).value);
    assert.equal(calls[0]?.scheduledAt, '2026-11-19T15:15:00.000Z');
});

test('내전모집은 즉시 네이티브 입력창을 열고 팀·대기·피어리스를 선택으로 제공한다', async () => {
    const request = interaction('command');
    await createInteractionHandler({} as BotApi, origin)(request.value);
    assert.equal(request.replies.length, 0);
    const modal = request.modals[0]!.toJSON();
    assert.equal(modal.components.length, 5);
    assert.match(JSON.stringify(modal), /추가 정원 0명/);
    assert.doesNotMatch(JSON.stringify(modal), /대기 없음/);
    assert.ok(modal.components.every((component) => component.type === ComponentType.Label));
    const fields = modal.components
        .filter((component) => component.type === ComponentType.Label)
        .map((component) => component.component);
    assert.deepEqual(
        fields.map((field) => field.type),
        [4, 4, 3, 3, 3]
    );
    const choices = fields.filter((field) => field.type === ComponentType.StringSelect);
    assert.deepEqual(
        choices[0]!.options.map((option) => option.value),
        ['2', '4']
    );
    assert.deepEqual(
        choices.map((field) =>
            field.options.filter((option) => option.default).map((option) => option.value)
        ),
        [['2'], ['0'], ['false']]
    );
});

test('모달 제출은 KST·선택을 변환하고 최초 명령의 멱등 키를 사용하며 완료한 화면은 다시 생성하지 않는다', async () => {
    const calls: { guild: string; input: BotCreateScrimInput }[] = [];
    const handler = createInteractionHandler(
        {
            createScrim: async (guild: string, input: BotCreateScrimInput) => {
                calls.push({ guild, input });
                return { scrimId: SCRIM, isAdmin: true, publication: { state: 'unconfigured' } };
            }
        } as BotApi,
        origin
    );
    const command = interaction('command');
    await handler(command.value);
    const customId = command.modals[0]!.data.custom_id!;
    const values = {
        title: '  주말 내전  ',
        scheduledAt: '2026-11-20 20:30',
        teamCount: '4',
        reserveCapacity: '2',
        hardFearless: 'true'
    };
    const submitted = interaction('modal', customId, values);
    await handler(submitted.value);
    assert.deepEqual(calls, [
        {
            guild: GUILD,
            input: {
                actorId: USER,
                interactionId: originalId,
                title: '주말 내전',
                scheduledAt: '2026-11-20T11:30:00.000Z',
                teamCount: 4,
                reserveCapacity: 2,
                hardFearless: true
            }
        }
    ]);
    assert.ok(JSON.stringify(submitted.replies).includes(`/g/${GUILD}/scrims/${SCRIM}`));
    assert.match(JSON.stringify(submitted.replies), /웹에서 내전 보기/);
    assert.match(JSON.stringify(submitted.replies), /모집 채널이 없어.*웹에서 서버 관리/);
    await handler(interaction('modal', customId, values).value);
    assert.equal(calls.length, 1);
});

test('입력 오류는 수정하고 응답 유실은 입력을 잠근 뒤 최초 생성 요청으로만 확인한다', async () => {
    const calls: BotCreateScrimInput[] = [];
    const handler = createInteractionHandler(
        {
            createScrim: async (_guild: string, input: BotCreateScrimInput) => {
                calls.push(input);
                if (calls.length === 1)
                    throw new BotApiError(503, 'API_UNAVAILABLE', '잠시 후 다시 시도해 주세요.');
                return { scrimId: SCRIM, isAdmin: true, publication: { state: 'unconfigured' } };
            }
        } as BotApi,
        origin
    );
    const command = interaction('command');
    await handler(command.value);
    const customId = command.modals[0]!.data.custom_id!;
    const unsupported = interaction('modal', customId, { ...draft, teamCount: '3' });
    await handler(unsupported.value);
    assert.equal(calls.length, 0);
    assert.match(JSON.stringify(unsupported.replies), /팀 수/);
    const invalid = interaction('modal', customId, { ...draft, scheduledAt: '2026-02-29 20:00' });
    await handler(invalid.value);
    assert.equal(calls.length, 0);
    assert.match(JSON.stringify(invalid.replies), /실제 달력/);
    const editId = customId.replace('scrim-create:', 'scrim-create:edit:');
    const reopen = interaction('button', editId);
    await handler(reopen.value);
    assert.equal(scheduleField(reopen.modals[0]!), '2026-02-29 20:00');
    const failed = interaction('modal', customId);
    await handler(failed.value);
    assert.match(JSON.stringify(failed.replies), /생성 결과 확인/);
    assert.doesNotMatch(JSON.stringify(failed.replies), /입력 수정/);
    const cleared = interaction('button', editId);
    await handler(cleared.value);
    assert.equal(cleared.modals.length, 0);
    assert.equal(calls[0]?.scheduledAt, null);
    await handler(interaction('modal', customId, { ...draft, title: '바꾼 제목' }).value);
    assert.equal(calls.length, 1);
    await handler(interaction('button', customId.replace('scrim-create:', 'scrim-create:check:')).value);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], calls[1]);
    assert.equal(calls[0]!.interactionId, originalId);
});

test('다른 사용자·만료·재시작 전 작성 화면은 생성 API에 접근하지 않는다', async () => {
    let now = 0;
    const forms = new ScrimCreationForms(() => now);
    const form = forms.create(USER, GUILD, originalId);
    const api = {
        createScrim: async () => assert.fail('만료되거나 다른 사용자의 화면이다.')
    } as unknown as BotApi;
    const submit = async (request: ReturnType<typeof interaction>, store = forms) => {
        await submitScrimCreation(
            request.value as Parameters<typeof submitScrimCreation>[0],
            api,
            origin,
            store
        );
        assert.match(JSON.stringify(request.replies), /만료/);
    };
    await submit(interaction('modal', 'scrim-create:' + form.id, draft, '970000000000000099'));
    await submit(interaction('modal', 'scrim-create:' + form.id), new ScrimCreationForms());
    now = 10 * 60_000;
    await submit(interaction('modal', 'scrim-create:' + form.id));
    assert.equal(creationModal({ ...form, draft }).toJSON().components.length, 5);
});

test('게시 예약 이후 같은 생성 요청으로 게시 완료를 확인하고 실제 메시지 링크를 연다', async () => {
    const channelId = '970000000000000099';
    const messageId = '970000000000000098';
    const calls: BotCreateScrimInput[] = [];
    const handler = createInteractionHandler(
        {
            createScrim: async (_guild: string, input: BotCreateScrimInput) => {
                calls.push(input);
                return {
                    scrimId: SCRIM,
                    isAdmin: false,
                    publication:
                        calls.length === 1
                            ? { state: 'queued', channelId }
                            : { state: 'sent', channelId, messageId }
                };
            }
        } as unknown as BotApi,
        origin
    );
    const command = interaction('command');
    await handler(command.value);
    const customId = command.modals[0]!.data.custom_id!;
    const submit = interaction('modal', customId);
    await handler(submit.value);
    assert.match(JSON.stringify(submit.replies), /예약.*게시 상태 확인/);
    assert.doesNotMatch(JSON.stringify(submit.replies), /모집 글 보기/);
    const check = interaction('button', customId.replace('scrim-create:', 'scrim-create:check:'));
    await handler(check.value);
    assert.deepEqual(calls[0], calls[1]);
    assert.ok(
        JSON.stringify(check.replies).includes(
            `https://discord.com/channels/${GUILD}/${channelId}/${messageId}`
        )
    );
});

test('일반 멤버는 게시 문제가 생기면 관리 메뉴 대신 운영자에게 요청하고 게시 상태를 확인할 수 있다', async () => {
    for (const state of ['unconfigured', 'blocked', 'uncertain'] as const) {
        const handler = createInteractionHandler(
            {
                createScrim: async () => ({
                    scrimId: SCRIM,
                    isAdmin: false,
                    publication: { state, channelId: '970000000000000099' }
                })
            } as unknown as BotApi,
            origin
        );
        const command = interaction('command');
        await handler(command.value);
        const submit = interaction('modal', command.modals[0]!.data.custom_id!);
        await handler(submit.value);
        const reply = JSON.stringify(submit.replies);
        assert.match(reply, /내전을 만들었어요.*운영자에게.*게시 상태 확인/);
        assert.doesNotMatch(reply, /서버 관리|\/admin|\/게시복구/);
    }
});

test('서버 소속과 시즌 오류는 입력 수정을 권하지 않는다', async () => {
    for (const status of [404, 409]) {
        const handler = createInteractionHandler(
            {
                createScrim: async () => {
                    throw new BotApiError(
                        status,
                        status === 404 ? 'NOT_FOUND' : 'CONFLICT',
                        status === 404 ? '서버를 찾을 수 없어요' : '활성 시즌이 없어요'
                    );
                }
            } as unknown as BotApi,
            origin
        );
        const command = interaction('command');
        await handler(command.value);
        const submit = interaction('modal', command.modals[0]!.data.custom_id!);
        await handler(submit.value);
        assert.match(JSON.stringify(submit.replies), status === 404 ? /서버 멤버/ : /운영자.*초기설정/);
        assert.doesNotMatch(JSON.stringify(submit.replies), /입력 수정|생성 결과 확인/);
    }
});
