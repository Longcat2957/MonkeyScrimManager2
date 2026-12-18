import { randomBytes } from 'node:crypto';
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags,
    StringSelectMenuBuilder
} from 'discord.js';
import type { ButtonInteraction, ModalSubmitInteraction, StringSelectMenuInteraction } from 'discord.js';
import type {
    BotPosition,
    BotRegistrationContext,
    BotRegistrationInput
} from '../../../../shared/bot-api.js';
import { BotApiError, type BotApi } from '../api/client.js';
import { formatKstMinute, scheduleFromKst } from '../commands/schedule.js';
import {
    positionMenu,
    registrationModal,
    registrationPrompt,
    viewRegistrationButton
} from '../messages/registration.js';
import { card, label, notice, POSITIONS, preferredPositionLabel } from '../messages/shared.js';
import { withProgress } from './progress.js';

type ComponentInteraction = ButtonInteraction | StringSelectMenuInteraction;
export interface RegistrationForm {
    id: string;
    actorId: string;
    guildId: string;
    expiresAt: number;
    context: BotRegistrationContext;
    accountId: string;
    positions: BotPosition[];
    accountPage: number;
    confirmation:
        | { action: 'withdraw' }
        | { action: 'standby'; availableAt: string; positions: BotPosition[] }
        | null;
    application?: 'join' | { scheduledAt: string; draft: string };
    busy: boolean;
    feedback: string | null;
}

export function activeRegistration(context: BotRegistrationContext): boolean {
    return context.registration?.status === 'selected' || context.registration?.status === 'standby';
}

export class RegistrationForms {
    private readonly forms = new Map<string, RegistrationForm>();
    constructor(
        private readonly now: () => number = Date.now,
        private readonly maximum = 1000
    ) {}

    create(actorId: string, guildId: string, context: BotRegistrationContext): RegistrationForm {
        for (const [id, form] of this.forms) {
            if (
                form.expiresAt <= this.now() ||
                (form.actorId === actorId &&
                    form.guildId === guildId &&
                    form.context.scrimId === context.scrimId)
            )
                this.forms.delete(id);
        }
        if (this.forms.size >= this.maximum) this.forms.delete(this.forms.keys().next().value!);
        const accountId = activeRegistration(context)
            ? (context.registration!.riotAccountId ?? '')
            : (context.accounts.find((account) => account.isPrimary)?.id ?? context.accounts[0]?.id ?? '');
        const form: RegistrationForm = {
            id: randomBytes(12).toString('hex'),
            actorId,
            guildId,
            expiresAt: this.now() + 10 * 60_000,
            context,
            accountId,
            positions: context.registration?.positions.slice() ?? [],
            accountPage: 0,
            confirmation: null,
            busy: false,
            feedback: null
        };
        this.forms.set(form.id, form);
        return form;
    }

    // 확인을 취소한 뒤 도착한 버튼이 다음 확인 요청에 적용되지 않게 한다.
    rotate(form: RegistrationForm) {
        if (!this.forms.delete(form.id)) return;
        form.id = randomBytes(12).toString('hex');
        this.forms.set(form.id, form);
    }

    get(id: string, actorId: string, guildId: string | null): RegistrationForm | null {
        const form = this.forms.get(id);
        if (!form) return null;
        if (form.expiresAt <= this.now()) {
            this.forms.delete(id);
            return null;
        }
        return form.actorId === actorId && form.guildId === guildId ? form : null;
    }
}

export function parseFormId(value: string): { id: string; action: string } | null {
    const match =
        /^form:([a-f0-9]{24}):(account|positions|submit|withdraw|confirm|cancel|previous|next|apply)$/.exec(
            value
        );
    return match ? { id: match[1]!, action: match[2]! } : null;
}

function changed(form: RegistrationForm) {
    const saved = form.context.registration;
    return (
        saved &&
        (form.accountId !== (saved.riotAccountId ?? '') || form.positions.join() !== saved.positions.join())
    );
}

export function renderForm(form: RegistrationForm) {
    const current = form.context.registration;
    const status = current
        ? {
              selected: '선발',
              standby:
                  form.context.status === 'recruit'
                      ? standbyStatus(current.availableAt)
                      : '대기 · 자동 이동 종료',
              withdrawn: '참가 취소',
              excluded: '제외'
          }[current.status]
        : '신청 전';
    const account = form.context.accounts.find((value) => value.id === form.accountId);
    const active = activeRegistration(form.context);
    const editable = active && form.context.canEdit;
    const parts = [`## ${label(form.context.title, 50)} · 내 신청`, `현재 상태 · **${status}**`];
    if (form.feedback) parts.push(form.feedback);
    if (form.context.reason) parts.push(form.context.reason);
    if (current?.status === 'standby' && !form.confirmation) {
        if (form.context.status !== 'recruit') parts.push('모집을 재개하면 합류 시각을 다시 지정해 주세요.');
        else if (current.availableAt) parts.push('모집 중 합류 시각부터 선발 자리가 비면 자동으로 이동해요.');
    }
    if (current && active && !form.confirmation) {
        const savedAccount = form.context.accounts.find((value) => value.id === current.riotAccountId);
        parts.push(
            `저장됨 · ${savedAccount ? label(savedAccount.label) : '계정 미지정'} · ${preferredPositionLabel(current.positions) || '희망 미지정'}`
        );
        if (changed(form))
            parts.push(
                `**저장 전** · ${account ? label(account.label) : '계정 미지정'} · ${preferredPositionLabel(form.positions)}`
            );
    }
    const components: (
        | ReturnType<typeof card>
        | ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>
    )[] = [card(parts[0]!, parts.slice(1).join('\n\n'))];
    const message = {
        flags: MessageFlags.IsComponentsV2 as const,
        components,
        allowedMentions: { parse: [] as never[] }
    };
    const customId = (action: string) => `form:${form.id}:${action}`;
    if (!editable) return message;
    if (form.confirmation) {
        const standby = form.confirmation.action === 'standby';
        const warning =
            form.confirmation.action === 'standby'
                ? `**${formatKstMinute(Date.parse(form.confirmation.availableAt))} KST**부터 합류 가능한 대기로 변경할까요?\n희망 포지션 · **${preferredPositionLabel(form.confirmation.positions)}**\n지금 선발 자리를 반납하며, 모집 중 해당 시각 이후 빈자리가 있어야 다시 선발돼요.`
                : current?.status === 'selected'
                  ? '참가를 취소하면 선발 자리를 반납해요. 다시 신청해도 선발이 보장되지 않아요.'
                  : '참가를 취소하면 대기 명단에서 빠져요. 다시 신청하면 신청 순서가 바뀌어요.';
        components.push(card(warning));
        components.push(
            new ActionRowBuilder<ButtonBuilder>().addComponents(
                new ButtonBuilder()
                    .setCustomId(customId('confirm'))
                    .setLabel(standby ? '대기로 변경' : '참가 취소 확정')
                    .setStyle(ButtonStyle.Danger),
                new ButtonBuilder()
                    .setCustomId(customId('cancel'))
                    .setLabel('돌아가기')
                    .setStyle(ButtonStyle.Secondary)
            )
        );
        return message;
    }
    if (form.context.accounts.length) {
        const accounts = form.context.accounts.slice(form.accountPage * 24, form.accountPage * 24 + 24);
        components.push(
            new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId(customId('account'))
                    .setPlaceholder(
                        account ? `계정: ${account.label}`.slice(0, 150) : '참가 계정 선택 (선택 사항)'
                    )
                    .setMinValues(1)
                    .setMaxValues(1)
                    .addOptions([
                        { label: '계정 없이 참가', value: 'none', default: !form.accountId },
                        ...accounts.map((value) => ({
                            label: value.label.slice(0, 100),
                            value: value.id,
                            default: value.id === form.accountId
                        }))
                    ])
            )
        );
        if (form.context.accounts.length > 24)
            components.push(
                new ActionRowBuilder<ButtonBuilder>().addComponents(
                    new ButtonBuilder()
                        .setCustomId(customId('previous'))
                        .setLabel('이전 계정')
                        .setStyle(ButtonStyle.Secondary)
                        .setDisabled(form.accountPage === 0),
                    new ButtonBuilder()
                        .setCustomId(customId('next'))
                        .setLabel('다음 계정')
                        .setStyle(ButtonStyle.Secondary)
                        .setDisabled((form.accountPage + 1) * 24 >= form.context.accounts.length)
                )
            );
    }
    components.push(
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
            positionMenu(customId('positions'), form.positions)
        )
    );
    const actions = new ActionRowBuilder<ButtonBuilder>();
    actions.addComponents(
        new ButtonBuilder()
            .setCustomId(customId('submit'))
            .setLabel('변경 저장')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(!changed(form) || form.positions.length === 0)
    );
    actions.addComponents(
        new ButtonBuilder()
            .setCustomId(customId('withdraw'))
            .setLabel('참가 취소')
            .setStyle(ButtonStyle.Secondary)
    );
    components.push(actions);
    return message;
}

function standbyStatus(availableAt: string | null) {
    return availableAt
        ? `${formatKstMinute(Date.parse(availableAt))} KST부터 합류 가능 · 선발 대기 중`
        : '운영자의 수동 배정 대기 중';
}

function registrationResult(context: BotRegistrationContext) {
    const saved = context.registration!;
    const status = saved.status === 'selected' ? '선발' : standbyStatus(saved.availableAt);
    const automatic =
        saved.status === 'standby' && saved.availableAt
            ? '\n모집 중 합류 시각부터 선발 자리가 비면 자동으로 이동해요.'
            : '';
    return registrationPrompt(
        `## ${label(context.title, 50)} · 신청 완료\n**${status}** · ${preferredPositionLabel(saved.positions)}${automatic}`,
        viewRegistrationButton(context.scrimId)
    );
}

function resumeApplication(form: RegistrationForm, message: string) {
    return registrationPrompt(
        message,
        new ButtonBuilder()
            .setCustomId(`form:${form.id}:apply`)
            .setStyle(ButtonStyle.Primary)
            .setLabel(form.application === 'join' ? '참가 신청 열기' : '합류 시각 입력')
    );
}

function applicationModal(form: RegistrationForm) {
    return registrationModal(
        form.id,
        form.positions,
        form.application === 'join' ? undefined : form.application
    );
}

async function saveRegistration(
    interaction: ComponentInteraction | ModalSubmitInteraction,
    api: BotApi,
    form: RegistrationForm,
    input: Omit<BotRegistrationInput, 'actorId' | 'interactionId'>
) {
    const context = form.context;
    const save = () =>
        api.saveRegistration(context.guildId, context.scrimId, {
            actorId: interaction.user.id,
            interactionId: interaction.id,
            ...input,
            ...(activeRegistration(context)
                ? {
                      registrationId: context.registration!.id,
                      expectedRegistration: context.registration!
                  }
                : {})
        });
    try {
        return interaction.customId.startsWith('form:')
            ? await withProgress(interaction, '신청 변경을 저장하고 있어요.', save)
            : await save();
    } catch (error) {
        if (input.action === 'standby' && error instanceof BotApiError && error.status === 409) {
            const latest = await api.registration(form.guildId, context.scrimId, form.actorId);
            if (latest.canEdit && latest.scheduledAt !== context.scheduledAt) {
                if (!latest.scheduledAt) {
                    await interaction.editReply(notice('예정 시작 시각이 정해지면 대기를 신청할 수 있어요.'));
                    return null;
                }
                // 기존 신청의 비교 기준은 그대로 두고, 변경된 일정만 다시 확인받는다.
                form.context = { ...context, scheduledAt: latest.scheduledAt };
                form.confirmation = null;
                form.positions = input.positions ?? form.positions;
                form.application = {
                    scheduledAt: latest.scheduledAt,
                    draft: formatKstMinute(Date.parse(input.availableAt!))
                };
                await interaction.editReply(
                    resumeApplication(
                        form,
                        '예정 시작 시각이 변경됐어요. 새 일정을 확인하고 합류 시각을 다시 입력해 주세요.'
                    )
                );
                return null;
            }
        }
        const message =
            error instanceof BotApiError && error.status < 500
                ? error.message
                : '저장 결과를 확인하지 못했어요. 다시 신청하기 전에 현재 상태를 확인해 주세요.';
        await interaction.editReply(
            registrationPrompt(message, viewRegistrationButton(context.scrimId).setLabel('내 신청 확인'))
        );
        return null;
    }
}

async function openApplication(
    interaction: ComponentInteraction,
    api: BotApi,
    forms: RegistrationForms,
    scrimId: string,
    standby: boolean
) {
    const guildId = interaction.guildId!;
    const contextRequest = api.registration(guildId, scrimId, interaction.user.id);
    // 모달은 최초 응답으로만 열 수 있다. 조회가 지연되면 먼저 응답하고 개인 버튼으로 이어간다.
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 1500);
    });
    const immediate = await Promise.race([contextRequest, timeout]).finally(() => clearTimeout(timer));
    if (!immediate) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const context = immediate ?? (await contextRequest);
    const form = forms.create(interaction.user.id, guildId, context);
    if (!context.canEdit || (!standby && activeRegistration(context)) || (standby && !context.scheduledAt)) {
        const reply =
            context.canEdit && standby
                ? notice('예정 시작 시각이 정해지면 대기를 신청할 수 있어요.')
                : renderForm(form);
        if (immediate)
            await interaction.reply({
                ...reply,
                flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
            });
        else await interaction.editReply(reply);
        return;
    }
    form.application = standby
        ? { scheduledAt: context.scheduledAt!, draft: formatKstMinute(interaction.createdTimestamp) }
        : 'join';
    if (immediate) await interaction.showModal(applicationModal(form));
    else
        await interaction.editReply(
            resumeApplication(form, `**${label(context.title, 50)}** 신청을 계속해 주세요.`)
        );
}

function readPositions(interaction: ModalSubmitInteraction): BotPosition[] {
    const values = interaction.fields.getStringSelectValues('positions') ?? [];
    if (values.some((value) => !Object.hasOwn(POSITIONS, value)) || new Set(values).size !== values.length)
        throw new BotApiError(400, 'INVALID_POSITION', '희망 포지션을 다시 선택해 주세요.');
    // 선택이 없거나 전부 선택한 경우에는 같은 순서의 다섯 포지션으로 저장한다.
    return (values.length === 0 || values.length === 5 ? Object.keys(POSITIONS) : values) as BotPosition[];
}

function parseStandbyTime(start: number, draft: string) {
    let availableAt: string | null;
    try {
        availableAt = scheduleFromKst(draft);
    } catch {
        availableAt = null;
    }
    if (!availableAt)
        return {
            error: '합류 가능한 날짜와 시각을 한국 시간으로 YYYY-MM-DD HH:mm 형식에 맞춰 입력해 주세요.'
        };
    const arrival = Date.parse(availableAt);
    if (arrival <= start)
        return { error: `예정 시작(${formatKstMinute(start)})보다 늦은 합류 시각을 입력해 주세요.` };
    if (arrival <= Date.now())
        return { error: '이미 지난 합류 시각이에요. 지금보다 늦은 시각을 입력해 주세요.' };
    return { availableAt };
}

export async function submitRegistrationModal(
    interaction: ModalSubmitInteraction,
    api: BotApi,
    forms: RegistrationForms
) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const id = /^registration-apply:([a-f0-9]{24})$/.exec(interaction.customId)?.[1];
    const form = id ? forms.get(id, interaction.user.id, interaction.guildId) : null;
    if (!form?.application || form.busy) {
        await interaction.editReply(
            notice('이전 신청 화면이거나 만료됐어요. 모집 글에서 내 신청을 확인해 주세요.')
        );
        return;
    }
    const application = form.application;
    const context = form.context;
    const positions = readPositions(interaction);
    forms.rotate(form);
    let input: Omit<BotRegistrationInput, 'actorId' | 'interactionId'>;
    if (application === 'join') {
        input = { action: 'create', positions, riotAccountId: form.accountId || null };
    } else {
        const draft = interaction.fields.getTextInputValue('availableAt');
        const time = parseStandbyTime(Date.parse(application.scheduledAt), draft);
        if (time.error !== undefined) {
            application.draft = draft || application.draft;
            form.positions = positions;
            await interaction.editReply(resumeApplication(form, time.error));
            return;
        }
        const { availableAt } = time;
        const current = context.registration;
        if (
            current?.status === 'standby' &&
            current.availableAt === availableAt &&
            current.positions.join() === positions.join()
        ) {
            await interaction.editReply(
                registrationPrompt(
                    `현재 상태 · ${standbyStatus(availableAt)} · ${preferredPositionLabel(positions)}`,
                    viewRegistrationButton(context.scrimId)
                )
            );
            return;
        }
        if (current?.status === 'selected') {
            form.application = undefined;
            form.confirmation = { action: 'standby', availableAt, positions };
            await interaction.editReply(renderForm(form));
            return;
        }
        input = {
            action: 'standby',
            positions,
            availableAt,
            expectedScheduledAt: application.scheduledAt,
            ...(activeRegistration(context) ? {} : { riotAccountId: form.accountId || null })
        };
    }
    form.application = undefined;
    const saved = await saveRegistration(interaction, api, form, input);
    if (saved) await interaction.editReply(registrationResult(saved));
}

export async function handleRegistration(
    interaction: ComponentInteraction,
    api: BotApi,
    forms: RegistrationForms
) {
    const opener = /^registration(?:-(withdraw|view|standby))?:([a-f0-9-]{36})(?::(?:\d{1,15}|unset))?$/.exec(
        interaction.customId
    );
    if (opener) {
        if (!interaction.guildId) {
            await interaction.reply({
                ...notice('서버의 모집 글에서 신청해 주세요.'),
                flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
            });
            return;
        }
        const scrimId = opener[2]!;
        if (!opener[1] || opener[1] === 'standby') {
            await openApplication(interaction, api, forms, scrimId, opener[1] === 'standby');
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const context = await api.registration(interaction.guildId, scrimId, interaction.user.id);
        const form = forms.create(interaction.user.id, interaction.guildId, context);
        // 예전 모집 글의 취소 버튼도 같은 확인 단계를 거친다.
        if (opener[1] === 'withdraw' && activeRegistration(context) && context.canEdit)
            form.confirmation = { action: 'withdraw' };
        await interaction.editReply(renderForm(form));
        return;
    }
    const parsed = parseFormId(interaction.customId);
    const form = parsed ? forms.get(parsed.id, interaction.user.id, interaction.guildId) : null;
    if (!parsed || !form) {
        await interaction.reply({
            ...notice('이전 신청 화면이거나 만료됐어요. 모집 글에서 내 신청을 다시 열어 주세요.'),
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
        });
        return;
    }
    if (parsed.action === 'apply' && form.application) {
        await interaction.showModal(applicationModal(form));
        return;
    }
    if (form.busy) {
        await interaction.reply({
            ...notice('신청을 처리하고 있어요. 잠시 기다려 주세요.'),
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
        });
        return;
    }
    form.busy = true;
    try {
        await interaction.deferUpdate();
        if (
            !forms.get(parsed.id, interaction.user.id, interaction.guildId) ||
            !form.context.canEdit ||
            !activeRegistration(form.context) ||
            form.application !== undefined ||
            (form.confirmation && !['confirm', 'cancel'].includes(parsed.action))
        ) {
            await interaction.editReply(notice('모집 글에서 내 신청을 다시 확인해 주세요.'));
            return;
        }
        form.feedback = null;
        if (parsed.action === 'account' && interaction.isStringSelectMenu()) {
            const account = interaction.values[0];
            if (account !== 'none' && !form.context.accounts.some((value) => value.id === account))
                throw new BotApiError(400, 'INVALID_ACCOUNT', '다시 계정을 선택해 주세요.');
            form.accountId = account === 'none' ? '' : account!;
        } else if (parsed.action === 'positions' && interaction.isStringSelectMenu()) {
            if (
                !interaction.values.length ||
                interaction.values.some((value) => !Object.hasOwn(POSITIONS, value))
            ) {
                throw new BotApiError(400, 'INVALID_POSITION', '희망 포지션을 선택해 주세요.');
            }
            form.positions = [...new Set(interaction.values)] as BotPosition[];
        } else if (parsed.action === 'previous') {
            form.accountPage = Math.max(0, form.accountPage - 1);
        } else if (parsed.action === 'next') {
            form.accountPage = Math.min(
                Math.floor((form.context.accounts.length - 1) / 24),
                form.accountPage + 1
            );
        } else if (parsed.action === 'withdraw') {
            form.confirmation = { action: 'withdraw' };
            forms.rotate(form);
        } else if (parsed.action === 'cancel') {
            form.confirmation = null;
            forms.rotate(form);
        } else if (
            (parsed.action === 'submit' && changed(form)) ||
            (parsed.action === 'confirm' && form.confirmation)
        ) {
            const action = form.confirmation?.action ?? 'update';
            forms.rotate(form);
            const saved = await saveRegistration(
                interaction,
                api,
                form,
                form.confirmation?.action === 'standby'
                    ? { ...form.confirmation, expectedScheduledAt: form.context.scheduledAt! }
                    : (form.confirmation ?? {
                          action: 'update',
                          riotAccountId: form.accountId || null,
                          positions: form.positions
                      })
            );
            if (!saved) return;
            if (action === 'standby') {
                await interaction.editReply(registrationResult(saved));
                return;
            }
            form.context = saved;
            form.confirmation = null;
            form.feedback = action === 'withdraw' ? '참가를 취소했어요.' : null;
            form.positions = saved.registration?.positions.slice() ?? [];
            form.accountId = saved.registration?.riotAccountId ?? '';
        }
        await interaction.editReply(renderForm(form));
    } finally {
        form.busy = false;
    }
}
