import assert from 'node:assert/strict';
import test from 'node:test';
import { ComponentType, ModalBuilder } from 'discord.js';
import type { ButtonInteraction, ModalSubmitInteraction, StringSelectMenuInteraction } from 'discord.js';
import { BotApiError, type BotApi } from '../src/api/client.ts';
import type { BotRegistrationInput } from '../../../shared/bot-api.js';
import {
    handleRegistration,
    parseFormId,
    RegistrationForms,
    renderForm,
    submitRegistrationModal
} from '../src/interactions/registration.ts';
import { ACCOUNT, GUILD, REGISTRATION, registrationContext, SCRIM, USER } from './fixtures.ts';

function interaction(customId: string, values?: string[], actorId = USER) {
    const replies: unknown[] = [];
    const value = {
        customId,
        guildId: GUILD,
        user: { id: actorId },
        id: '970000000000000100',
        createdTimestamp: Date.parse('2026-11-28T15:07:58Z'),
        values: values ?? [],
        message: { components: [] },
        deferReply: async () => {},
        deferUpdate: async () => {},
        showModal: async (modal: unknown) => {
            replies.push(modal);
        },
        reply: async (reply: unknown) => {
            replies.push(reply);
        },
        editReply: async (reply: unknown) => {
            replies.push(reply);
        },
        isStringSelectMenu: () => values !== undefined
    };
    return { value: value as unknown as ButtonInteraction | StringSelectMenuInteraction, replies };
}

test('개인 폼은 실행자·서버·만료 시각에 묶인다', () => {
    let now = 1000;
    const forms = new RegistrationForms(() => now);
    const form = forms.create(USER, GUILD, registrationContext());
    assert.equal(forms.get(form.id, USER, GUILD), form);
    assert.equal(forms.get(form.id, '970000000000000999', GUILD), null);
    assert.equal(forms.get(form.id, USER, '970000000000000888'), null);
    now += 600_001;
    assert.equal(forms.get(form.id, USER, GUILD), null);
});

function selectedContext() {
    return registrationContext({
        registration: {
            id: REGISTRATION,
            status: 'selected',
            riotAccountId: ACCOUNT,
            positions: ['mid'],
            availableAt: null
        }
    });
}

function buttonId(replies: unknown[], action: string) {
    const match = JSON.stringify(replies).match(new RegExp('form:[0-9a-f]{24}:' + action));
    assert.ok(match);
    return match[0];
}

test('개인 입력 변경은 저장하지 않고 제출할 때만 수정한다', async () => {
    const forms = new RegistrationForms();
    const context = selectedContext();
    const form = forms.create(USER, GUILD, context);
    const calls: BotRegistrationInput[] = [];
    const api = {
        saveRegistration: async (_guild: string, _scrim: string, input: BotRegistrationInput) => {
            calls.push(input);
            return registrationContext({
                registration: {
                    id: REGISTRATION,
                    status: 'standby',
                    riotAccountId: ACCOUNT,
                    availableAt: null,
                    positions: ['bot', 'support']
                }
            });
        }
    } as unknown as BotApi;
    assert.match(JSON.stringify(renderForm(form)), /변경 저장.*"disabled":true/);
    await handleRegistration(interaction(`form:${form.id}:submit`).value, api, forms);
    await handleRegistration(interaction(`form:${form.id}:positions`, ['bot', 'support']).value, api, forms);
    assert.match(
        JSON.stringify(renderForm(form)),
        /저장됨.*미드.*저장 전.*원딜.*서포터.*변경 저장.*"disabled":false/
    );
    assert.equal(calls.length, 0);
    const submitted = interaction(`form:${form.id}:submit`);
    await handleRegistration(submitted.value, api, forms);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.action, 'update');
    assert.deepEqual(calls[0]!.expectedRegistration, context.registration);
    assert.doesNotMatch(JSON.stringify(submitted.replies), /저장 전/);
    assert.deepEqual(calls[0]!.positions, ['bot', 'support']);
    assert.match(JSON.stringify(submitted.replies), /대기/);
});

test('수정과 철회에는 폼을 열었을 때의 신청 ID를 전달하고 철회는 확인 후 처리한다', async () => {
    const forms = new RegistrationForms();
    const original = registrationContext({
        registration: {
            id: REGISTRATION,
            status: 'selected',
            riotAccountId: ACCOUNT,
            positions: ['mid'],
            availableAt: null
        }
    });
    const form = forms.create(USER, GUILD, original);
    const calls: BotRegistrationInput[] = [];
    const api = {
        saveRegistration: async (_guild: string, _scrim: string, input: BotRegistrationInput) => {
            calls.push(input);
            return input.action === 'withdraw'
                ? registrationContext({ registration: { ...original.registration!, status: 'withdrawn' } })
                : original;
        }
    } as unknown as BotApi;
    await handleRegistration(interaction(`form:${form.id}:positions`, ['top']).value, api, forms);
    await handleRegistration(interaction(`form:${form.id}:submit`).value, api, forms);
    assert.equal(calls[0]!.action, 'update');
    assert.equal(calls[0]!.registrationId, REGISTRATION);
    await handleRegistration(interaction(`form:${form.id}:withdraw`).value, api, forms);
    assert.equal(calls.length, 1);
    await handleRegistration(interaction(`form:${form.id}:confirm`).value, api, forms);
    assert.equal(calls[1]!.action, 'withdraw');
    assert.equal(calls[1]!.registrationId, REGISTRATION);
});

test('봇 재시작으로 개인 폼이 없어져도 공개 내 신청 버튼에서 다시 조회한다', async () => {
    const forms = new RegistrationForms();
    const calls: string[][] = [];
    const api = {
        registration: async (...args: string[]) => {
            calls.push(args);
            return registrationContext();
        },
        saveRegistration: async () => assert.fail('내 신청 조회는 참가를 생성하지 않는다.')
    } as unknown as BotApi;
    const reopened = interaction(`registration-view:${SCRIM}`);
    await handleRegistration(reopened.value, api, forms);
    assert.deepEqual(calls, [[GUILD, SCRIM, USER]]);
    assert.match(JSON.stringify(reopened.replies), /신청 전/);
    assert.doesNotMatch(JSON.stringify(reopened.replies), /:submit/);
    const expired = interaction('form:' + '0'.repeat(24) + ':submit');
    await handleRegistration(expired.value, api, forms);
    assert.match(JSON.stringify(expired.replies), /만료/);
    assert.match(JSON.stringify(expired.replies), /내 신청을 다시 열어/);
    assert.equal(calls.length, 1);
});

test('타인의 폼 요청은 업무 API를 호출하지 않는다', async () => {
    const forms = new RegistrationForms();
    const form = forms.create(USER, GUILD, registrationContext());
    const fake = interaction(`form:${form.id}:submit`, undefined, '970000000000000999');
    await handleRegistration(fake.value, {} as BotApi, forms);
    assert.match(JSON.stringify(fake.replies), /만료/);
});

function submission(modal: ModalBuilder, positions: string[], availableAt?: string, actorId = USER) {
    const request = interaction(modal.toJSON().custom_id, undefined, actorId);
    const value = Object.assign(request.value, {
        fields: {
            getStringSelectValues: (id: string) => {
                assert.equal(id, 'positions');
                return positions;
            },
            getTextInputValue: (id: string) => {
                assert.equal(id, 'availableAt');
                assert.ok(availableAt !== undefined);
                return availableAt;
            }
        }
    }) as unknown as ModalSubmitInteraction;
    return { value, replies: request.replies };
}

function modalFrom(replies: unknown[]) {
    const [modal] = replies;
    assert.ok(modal instanceof ModalBuilder);
    assert.doesNotMatch(JSON.stringify(modal.toJSON()), /계정|account|Player#KR1/i);
    return modal;
}

function positionField(modal: ModalBuilder) {
    const field = modal.toJSON().components.at(-1);
    assert.ok(field?.type === ComponentType.Label && field.component.type === ComponentType.StringSelect);
    assert.equal(field.label, '희망 포지션');
    assert.match(field.description!, /첫 번째가 주 포지션.*나머지는 부 포지션.*비워 두거나 모두.*상관없음/);
    const menu = field.component;
    assert.equal(menu.custom_id, 'positions');
    assert.equal(menu.placeholder, '상관없음');
    assert.equal(menu.required, false);
    assert.equal(menu.min_values, 0);
    assert.equal(menu.max_values, 5);
    const values = menu.options.map((option) => option.value);
    assert.equal(values.length, 5);
    assert.deepEqual(new Set(values), new Set(['top', 'jungle', 'mid', 'bot', 'support']));
    return menu.options.filter((option) => option.default).map((option) => option.value);
}

async function openApplication(api: BotApi, forms: RegistrationForms, standby = false) {
    const open = interaction(standby ? `registration-standby:${SCRIM}:${start}` : `registration:${SCRIM}`);
    await handleRegistration(open.value, api, forms);
    return modalFrom(open.replies);
}

test('일반 참가는 모달을 닫으면 저장하지 않고, 계정 없는 참가자는 선택 없이 제출할 수 있다', async () => {
    const forms = new RegistrationForms();
    const calls: BotRegistrationInput[] = [];
    let context = registrationContext({ accounts: [] });
    const api = {
        registration: async () => context,
        saveRegistration: async (_guild: string, _scrim: string, input: BotRegistrationInput) => {
            calls.push(input);
            context = registrationContext({
                accounts: [],
                registration: {
                    id: REGISTRATION,
                    status: 'selected',
                    riotAccountId: null,
                    availableAt: null,
                    positions: input.positions!
                }
            });
            return context;
        }
    } as unknown as BotApi;
    const modal = await openApplication(api, forms);
    assert.equal(modal.toJSON().components.length, 1);
    assert.deepEqual(positionField(modal), []);
    assert.equal(calls.length, 0);
    const submitted = submission(modal, []);
    await submitRegistrationModal(submitted.value, api, forms);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.action, 'create');
    assert.equal(calls[0]!.riotAccountId, null);
    assert.deepEqual(calls[0]!.positions, ['top', 'jungle', 'mid', 'bot', 'support']);
    assert.match(JSON.stringify(submitted.replies), /신청 완료.*선발.*포지션 무관.*내 신청/);
    assert.doesNotMatch(JSON.stringify(submitted.replies), /계정|account|https?:|auth\/discord/);
    await handleRegistration(interaction(`registration:${SCRIM}`).value, api, forms);
    assert.equal(calls.length, 1);
});

test('마감된 신청은 상태를 보여 주고 수정 조작은 제공하지 않는다', () => {
    const forms = new RegistrationForms();
    const form = forms.create(
        USER,
        GUILD,
        registrationContext({ status: 'preparing', canEdit: false, reason: '모집이 마감됐어요.' })
    );
    const result = renderForm(form);
    assert.equal(result.components.length, 1);
    assert.match(JSON.stringify(result), /마감/);
});

test('내 신청은 선택 메뉴 아래에 계정 이동과 저장·취소 버튼을 모아 둔다', async () => {
    const forms = new RegistrationForms();
    const form = forms.create(
        USER,
        GUILD,
        registrationContext({
            registration: selectedContext().registration,
            accounts: Array.from({ length: 26 }, (_, index) => ({
                id: 'account-' + index,
                label: 'Player' + index,
                isPrimary: index === 0
            }))
        })
    );
    let json = renderForm(form).components.map((component) => component.toJSON());
    assert.deepEqual(
        json.slice(1).map((row) => row.components.map((item) => item.type)),
        [
            [ComponentType.StringSelect],
            [ComponentType.StringSelect],
            [ComponentType.Button, ComponentType.Button],
            [ComponentType.Button, ComponentType.Button]
        ]
    );
    const accountRow = json[2] as { components: { options: unknown[]; custom_id: string }[] };
    assert.equal(accountRow.components[0]!.options.length, 25);
    assert.ok(accountRow.components[0]!.custom_id.length <= 100);
    await handleRegistration(interaction(`form:${form.id}:next`).value, {} as BotApi, forms);
    json = renderForm(form).components.map((component) => component.toJSON());
    const last = json[2] as { components: { options: unknown[] }[] };
    assert.equal(last.components[0]!.options.length, 3);
    assert.equal(parseFormId(`form:${form.id}:next`)?.id, form.id);
});

const scheduledAt = '2099-02-28T14:45:00.000Z';
const start = Date.parse(scheduledAt);

test('새 공지와 기존 공지 모두 한국 시각과 동일한 희망 포지션 메뉴만 제공한다', async () => {
    for (const suffix of [':' + start, '']) {
        const open = interaction(`registration-standby:${SCRIM}${suffix}`);
        const api = { registration: async () => registrationContext() } as unknown as BotApi;
        await handleRegistration(open.value, api, new RegistrationForms());
        const modal = modalFrom(open.replies);
        const { components } = modal.toJSON();
        assert.equal(components.length, 2);
        assert.deepEqual(positionField(modal), []);
        const [label] = components;
        assert.ok(label?.type === ComponentType.Label);
        assert.match(label.description!, /2099-02-28 23:45/);
        assert.match(label.description!, /12일 23시 → 13일 00시.*합류 시각부터.*자동 이동/);
        assert.ok(label.component.type === ComponentType.TextInput);
        assert.equal(label.component.custom_id, 'availableAt');
        assert.equal(label.component.required, true);
        assert.equal(label.component.value, '2026-11-29 00:07');
    }
});

test('신규·기존 신청 모두 사용자가 고친 한국 날짜와 시각을 합류 시각으로 저장한다', async () => {
    for (const [inputTime, availableAt, existing] of [
        ['2099-02-28 23:46', '2099-02-28T14:46:00.000Z', false],
        ['2099-03-01 00:15', '2099-02-28T15:15:00.000Z', true]
    ] as const) {
        const registration = {
            id: REGISTRATION,
            status: 'selected' as const,
            riotAccountId: ACCOUNT,
            positions: ['mid' as const],
            availableAt: null
        };
        const calls: BotRegistrationInput[] = [];
        const api = {
            registration: async () => registrationContext({ registration: existing ? registration : null }),
            saveRegistration: async (_guild: string, _scrim: string, input: BotRegistrationInput) => {
                calls.push(input);
                return registrationContext({
                    registration: {
                        ...registration,
                        status: 'standby',
                        positions: input.positions!,
                        availableAt
                    }
                });
            }
        } as unknown as BotApi;
        const forms = new RegistrationForms();
        const modal = await openApplication(api, forms, true);
        assert.deepEqual(positionField(modal), existing ? ['mid'] : []);
        const positions = ['top', 'jungle'];
        const submitted = submission(modal, positions, inputTime);
        await submitRegistrationModal(submitted.value, api, forms);
        let result = submitted.replies;
        if (existing) {
            assert.equal(calls.length, 0);
            assert.match(JSON.stringify(result), /탑 \/ 정글.*선발 자리를 반납/);
            const confirm = interaction(buttonId(result, 'confirm'));
            await handleRegistration(confirm.value, api, forms);
            result = confirm.replies;
        }
        assert.deepEqual(calls, [
            {
                action: 'standby',
                actorId: USER,
                interactionId: submitted.value.id,
                expectedScheduledAt: scheduledAt,
                availableAt,
                positions,
                ...(existing
                    ? { registrationId: REGISTRATION, expectedRegistration: registration }
                    : { riotAccountId: ACCOUNT })
            }
        ]);
        assert.match(JSON.stringify(result), /합류 가능 · 선발 대기 중.*탑 \/ 정글/);
        assert.doesNotMatch(JSON.stringify(result), /계정|Player#KR1|account/);
    }
});

test('빈 값·형식 오류·과거·예정 시작 이하·일정 변경은 저장하지 않고 다시 입력하게 한다', async () => {
    const old = '2020-01-01T00:00:00.000Z';
    for (const [inputTime, scheduled, shown, error] of [
        ['', scheduledAt, start, /YYYY-MM-DD HH:mm/],
        ['30분', scheduledAt, start, /YYYY-MM-DD HH:mm/],
        ['2099-02-29 23:46', scheduledAt, start, /YYYY-MM-DD HH:mm/],
        ['2099-02-28 23:44', scheduledAt, start, /예정 시작.*보다 늦은/],
        ['2099-02-28 23:45', scheduledAt, start, /예정 시작.*보다 늦은/],
        ['2020-01-01 09:01', old, Date.parse(old), /이미 지난/],
        ['2099-03-01 00:15', scheduledAt, Date.parse(old), /시각이 변경/],
        ['2099-03-01 00:15', null, start, /정해지면/]
    ] as const) {
        let lookups = 0;
        let saves = 0;
        const api = {
            registration: async () =>
                registrationContext({
                    scheduledAt: lookups++ === 0 ? new Date(shown).toISOString() : scheduled
                }),
            saveRegistration: async () => {
                saves++;
                throw new BotApiError(409, 'CONFLICT', '일정 변경');
            }
        } as unknown as BotApi;
        const forms = new RegistrationForms();
        const submitted = submission(await openApplication(api, forms, true), ['mid', 'top'], inputTime);
        await submitRegistrationModal(submitted.value, api, forms);
        assert.equal(saves, scheduled === new Date(shown).toISOString() ? 0 : 1);
        if (scheduled && inputTime) {
            const retry = interaction(buttonId(submitted.replies, 'apply'));
            await handleRegistration(retry.value, api, forms);
            const retryModal = modalFrom(retry.replies);
            assert.deepEqual(positionField(retryModal), ['mid', 'top']);
            const modal = retryModal.toJSON();
            const field = modal.components[0]!;
            assert.ok(field.type === ComponentType.Label && field.component.type === ComponentType.TextInput);
            assert.equal(field.component.value, inputTime);
        }
        const result = JSON.stringify(submitted.replies);
        assert.match(result, error);
        assert.equal(result.includes('합류 시각 입력'), scheduled !== null);
    }
});

test('참가 버튼은 기존 대기자를 승격하지 않고 본인 신청 화면을 연다', async () => {
    for (const availableAt of [null, '2099-02-28T15:15:00.000Z']) {
        const original = registrationContext({
            registration: {
                id: REGISTRATION,
                status: 'standby',
                riotAccountId: null,
                positions: ['mid'],
                availableAt
            }
        });
        const api = { registration: async () => original } as unknown as BotApi;
        const request = interaction(`registration:${SCRIM}`);
        await handleRegistration(request.value, api, new RegistrationForms());
        const reply = JSON.stringify(request.replies);
        assert.match(reply, availableAt ? /2099-03-01 00:15 KST/ : /수동 배정 대기/);
        // 저장 API 없이 화면만 열고, 포지션 수정과 철회를 제공한다.
        assert.match(reply, /form:[0-9a-f]{24}:positions/);
        assert.match(reply, /변경 저장/);
        assert.match(reply, /form:[0-9a-f]{24}:withdraw/);
    }
});

test('모집 마감·미신청 철회·동일 대기는 쓰기 없이 상태를 안내한다', async () => {
    let context = registrationContext({
        registration: {
            id: REGISTRATION,
            status: 'selected',
            riotAccountId: null,
            positions: ['mid'],
            availableAt: null
        },
        canEdit: false,
        reason: '모집이 마감됐어요.'
    });
    let calls = 0;
    const api = {
        registration: async () => context,
        saveRegistration: async () => {
            calls++;
            throw Error('호출되면 안 됨');
        }
    } as unknown as BotApi;
    const request = interaction(`registration-withdraw:${SCRIM}`);
    await handleRegistration(request.value, api, new RegistrationForms());
    assert.match(JSON.stringify(request.replies), /마감/);
    const submitted = interaction(`registration-standby:${SCRIM}:${start}`);
    await handleRegistration(submitted.value, api, new RegistrationForms());
    assert.match(JSON.stringify(submitted.replies), /마감/);
    context = registrationContext();
    await handleRegistration(
        interaction(`registration-withdraw:${SCRIM}`).value,
        api,
        new RegistrationForms()
    );
    context = registrationContext({
        registration: {
            id: REGISTRATION,
            status: 'standby',
            riotAccountId: null,
            positions: ['mid'],
            availableAt: null
        }
    });
    context.registration!.availableAt = new Date(start + 30 * 60_000).toISOString();
    const forms = new RegistrationForms();
    const repeat = submission(await openApplication(api, forms, true), ['mid'], '2099-03-01 00:15');
    await submitRegistrationModal(repeat.value, api, forms);
    assert.match(JSON.stringify(repeat.replies), /현재 상태/);
    assert.equal(calls, 0);
});

test('이전 공개 글의 취소도 개인 확인을 거친 뒤 기존 신청 ID로 취소한다', async () => {
    const current = registrationContext({
        registration: {
            id: REGISTRATION,
            status: 'standby',
            riotAccountId: null,
            positions: ['mid'],
            availableAt: '2099-03-01T01:00:00.000Z'
        }
    });
    const calls: BotRegistrationInput[] = [];
    const api = {
        registration: async () => current,
        saveRegistration: async (_guild: string, _scrim: string, input: BotRegistrationInput) => {
            calls.push(input);
            return registrationContext();
        }
    } as unknown as BotApi;
    const cancel = interaction(`registration-withdraw:${SCRIM}`);
    const forms = new RegistrationForms();
    await handleRegistration(cancel.value, api, forms);
    assert.equal(calls.length, 0);
    assert.match(JSON.stringify(cancel.replies), /대기 명단에서 빠져요/);
    const confirm = interaction(buttonId(cancel.replies, 'confirm'));
    await handleRegistration(confirm.value, api, forms);
    assert.deepEqual(calls, [
        {
            actorId: USER,
            interactionId: cancel.value.id,
            action: 'withdraw',
            expectedRegistration: current.registration,
            registrationId: REGISTRATION
        }
    ]);
    assert.match(JSON.stringify(confirm.replies), /참가를 취소했어요/);
});

test('이전 창과 대기 전환 취소는 선발자의 저장 내용을 바꾸지 않는다', async () => {
    const forms = new RegistrationForms();
    const old = forms.create(USER, GUILD, selectedContext());
    let calls = 0;
    const api = {
        registration: async () => selectedContext(),
        saveRegistration: async () => {
            calls++;
        }
    } as unknown as BotApi;
    const time = submission(await openApplication(api, forms, true), ['jungle'], '2099-03-01 01:00');
    await submitRegistrationModal(time.value, api, forms);
    const expired = interaction(`form:${old.id}:submit`);
    await handleRegistration(expired.value, api, forms);
    assert.match(JSON.stringify(expired.replies), /만료/);
    const cancel = interaction(buttonId(time.replies, 'cancel'));
    await handleRegistration(cancel.value, api, forms);
    assert.match(JSON.stringify(cancel.replies), /선발/);
    await handleRegistration(interaction(buttonId(time.replies, 'confirm')).value, api, forms);
    assert.equal(calls, 0);
});

test('취소 저장 후 응답이 유실돼도 내 신청 확인은 재신청하지 않는다', async () => {
    const forms = new RegistrationForms();
    let context = selectedContext();
    const form = forms.create(USER, GUILD, context);
    let calls = 0;
    const api = {
        registration: async () => context,
        saveRegistration: async () => {
            calls++;
            context = registrationContext({
                registration: { ...context.registration!, status: 'withdrawn' }
            });
            throw new Error('연결 종료');
        }
    } as unknown as BotApi;
    await handleRegistration(interaction(`form:${form.id}:withdraw`).value, api, forms);
    const confirm = interaction(`form:${form.id}:confirm`);
    await handleRegistration(confirm.value, api, forms);
    assert.match(JSON.stringify(confirm.replies), /저장 결과.*registration-view:.*내 신청 확인/);
    const check = interaction(`registration-view:${SCRIM}`);
    await handleRegistration(check.value, api, forms);
    assert.match(JSON.stringify(check.replies), /참가 취소/);
    assert.doesNotMatch(JSON.stringify(check.replies), /:submit/);
    assert.equal(calls, 1);
});

test('마감된 대기자는 합류 시각 자동 이동 종료와 재개 시 재지정 안내만 확인한다', () => {
    const form = new RegistrationForms().create(
        USER,
        GUILD,
        registrationContext({
            canEdit: false,
            status: 'preparing',
            registration: { ...selectedContext().registration!, status: 'standby' }
        })
    );
    const reply = renderForm(form);
    assert.match(JSON.stringify(reply), /자동 이동 종료.*합류 시각을 다시/);
    assert.equal(reply.components.length, 1);
});

test('일반 참가와 늦은 합류는 주·부 포지션 순서를 유지하고 비우거나 전부 고르면 무관으로 저장한다', async () => {
    const all = ['top', 'jungle', 'mid', 'bot', 'support'];
    for (const standby of [false, true]) {
        for (const chosen of [[], ['support', 'jungle', 'top'], all.toReversed()]) {
            const context = registrationContext();
            context.accounts.unshift({ id: 'other', label: 'Other#KR1', isPrimary: false });
            const calls: BotRegistrationInput[] = [];
            const api = {
                registration: async () => context,
                saveRegistration: async (_guild: string, _scrim: string, input: BotRegistrationInput) => {
                    calls.push(input);
                    return registrationContext({
                        registration: {
                            ...selectedContext().registration!,
                            status: standby ? 'standby' : 'selected',
                            positions: input.positions!,
                            availableAt: input.availableAt ?? null
                        }
                    });
                }
            } as unknown as BotApi;
            const forms = new RegistrationForms();
            const modal = await openApplication(api, forms, standby);
            assert.deepEqual(positionField(modal), []);
            assert.equal(calls.length, 0);
            const submit = submission(modal, chosen, standby ? '2099-03-01 01:00' : undefined);
            await submitRegistrationModal(submit.value, api, forms);
            assert.equal(calls.length, 1);
            assert.equal(calls[0]!.action, standby ? 'standby' : 'create');
            assert.deepEqual(calls[0]!.positions, chosen.length === 0 || chosen.length === 5 ? all : chosen);
            if (chosen.length === 3) assert.match(JSON.stringify(submit.replies), /서포터 \/ 정글 \/ 탑/);
            assert.equal(calls[0]!.riotAccountId, ACCOUNT);
            assert.doesNotMatch(JSON.stringify(submit.replies), /계정|account|#KR1/);
        }
    }
});

test('새 신청 모달을 열면 이전 모달과 다른 멤버의 제출을 거절하고 중복 제출을 막는다', async () => {
    const forms = new RegistrationForms();
    const current = selectedContext();
    const original = registrationContext({ registration: { ...current.registration!, status: 'withdrawn' } });
    let calls = 0;
    const api = {
        registration: async () => original,
        saveRegistration: async () => {
            calls++;
            return current;
        }
    } as unknown as BotApi;
    const old = await openApplication(api, forms);
    const modal = await openApplication(api, forms);
    assert.deepEqual(positionField(modal), ['mid']);
    for (const stale of [
        submission(old, ['top']),
        submission(modal, ['top'], undefined, '970000000000000099')
    ]) {
        await submitRegistrationModal(stale.value, api, forms);
        assert.match(JSON.stringify(stale.replies), /만료/);
    }
    assert.equal(calls, 0);
    await Promise.all(
        [1, 2].map(() => submitRegistrationModal(submission(modal, ['mid']).value, api, forms))
    );
    assert.equal(calls, 1);
});

test('대기자가 합류 시각은 그대로 두고 포지션만 바꿀 때도 계정은 그대로 둔다', async () => {
    const forms = new RegistrationForms();
    const current = registrationContext({
        registration: {
            ...selectedContext().registration!,
            status: 'standby',
            riotAccountId: null,
            availableAt: '2099-02-28T15:15:00.000Z'
        }
    });
    const calls: BotRegistrationInput[] = [];
    const api = {
        registration: async () => current,
        saveRegistration: async (_guild: string, _scrim: string, input: BotRegistrationInput) => {
            calls.push(input);
            return registrationContext({
                registration: { ...current.registration!, positions: input.positions! }
            });
        }
    } as unknown as BotApi;
    const modal = await openApplication(api, forms, true);
    assert.deepEqual(positionField(modal), ['mid']);
    const submit = submission(modal, ['bot', 'support'], '2099-03-01 00:15');
    await submitRegistrationModal(submit.value, api, forms);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.expectedRegistration, current.registration);
    assert.deepEqual(calls[0]!.positions, ['bot', 'support']);
    assert.equal(calls[0]!.riotAccountId, undefined);
    assert.match(JSON.stringify(submit.replies), /원딜 \/ 서포터/);
});

test('신청 조회가 지연되면 먼저 개인 응답을 예약하고 이어서 모달을 연다', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let release!: (value: ReturnType<typeof registrationContext>) => void;
    const waiting = new Promise<ReturnType<typeof registrationContext>>((resolve) => {
        release = resolve;
    });
    const api = { registration: async () => waiting } as unknown as BotApi;
    const forms = new RegistrationForms();
    const open = interaction(`registration:${SCRIM}`);
    const deferred = t.mock.fn(async () => {});
    Object.assign(open.value, { deferReply: deferred });
    const pending = handleRegistration(open.value, api, forms);
    t.mock.timers.tick(1500);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(deferred.mock.callCount(), 1);
    release(registrationContext());
    await pending;
    const next = interaction(buttonId(open.replies, 'apply'));
    await handleRegistration(next.value, api, forms);
    assert.deepEqual(positionField(modalFrom(next.replies)), []);
});
