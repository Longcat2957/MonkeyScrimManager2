import { randomBytes } from 'node:crypto';
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    LabelBuilder,
    MessageFlags,
    ModalBuilder,
    StringSelectMenuBuilder,
    TextInputBuilder,
    TextInputStyle
} from 'discord.js';
import type { ButtonInteraction, ChatInputCommandInteraction, ModalSubmitInteraction } from 'discord.js';
import type { BotCreateScrimInput, BotCreateScrimResult } from '../../../../shared/bot-api.js';
import { BotApiError, type BotApi } from '../api/client.js';
import { withProgress } from './progress.js';
import { formatKstMinute, scheduleFromKst } from '../commands/schedule.js';
import { label, linkRow, notice, scrimUrl, webUrl } from '../messages/shared.js';

interface CreationDraft {
    title: string;
    scheduledAt: string;
    teamCount: string;
    reserveCapacity: string;
    hardFearless: string;
}

export interface ScrimCreationForm {
    id: string;
    actorId: string;
    guildId: string;
    interactionId: string;
    expiresAt: number;
    draft: CreationDraft;
    busy: boolean;
    request: BotCreateScrimInput | null;
    result: BotCreateScrimResult | null;
}

export class ScrimCreationForms {
    private readonly forms = new Map<string, ScrimCreationForm>();
    constructor(
        private readonly now: () => number = Date.now,
        private readonly maximum = 1000
    ) {}

    create(actorId: string, guildId: string, interactionId: string): ScrimCreationForm {
        const now = this.now();
        for (const [id, form] of this.forms) if (form.expiresAt <= now) this.forms.delete(id);
        if (this.forms.size >= this.maximum) this.forms.delete(this.forms.keys().next().value!);
        const form: ScrimCreationForm = {
            id: randomBytes(12).toString('hex'),
            actorId,
            guildId,
            interactionId,
            expiresAt: now + 10 * 60_000,
            draft: {
                title: '',
                scheduledAt: formatKstMinute(now + 30 * 60_000),
                teamCount: '2',
                reserveCapacity: '0',
                hardFearless: 'false'
            },
            busy: false,
            request: null,
            result: null
        };
        this.forms.set(form.id, form);
        return form;
    }

    get(id: string, actorId: string, guildId: string | null): ScrimCreationForm | null {
        const form = this.forms.get(id);
        if (!form) return null;
        if (form.expiresAt <= this.now()) {
            this.forms.delete(id);
            return null;
        }
        return form.actorId === actorId && form.guildId === guildId ? form : null;
    }
}

function choice(id: string, title: string, current: string, options: { label: string; value: string }[]) {
    return new LabelBuilder().setLabel(title).setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
            .setCustomId(id)
            .setRequired(true)
            .setMinValues(1)
            .setMaxValues(1)
            .addOptions(options.map((option) => ({ ...option, default: option.value === current })))
    );
}

const creationTeamCounts = [2, 4] as const;

export function creationModal(form: ScrimCreationForm) {
    const title = new TextInputBuilder()
        .setCustomId('title')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMinLength(1)
        .setMaxLength(50)
        .setPlaceholder('예: 금요일 저녁 내전');
    if (form.draft.title) title.setValue(form.draft.title.slice(0, 50));
    const scheduledAt = new TextInputBuilder()
        .setCustomId('scheduledAt')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(16)
        .setPlaceholder('YYYY-MM-DD HH:mm');
    if (form.draft.scheduledAt) scheduledAt.setValue(form.draft.scheduledAt.slice(0, 16));
    return new ModalBuilder()
        .setCustomId('scrim-create:' + form.id)
        .setTitle('내전 모집 만들기')
        .addLabelComponents(
            new LabelBuilder().setLabel('내전 제목').setTextInputComponent(title),
            new LabelBuilder()
                .setLabel('예정 시각')
                .setDescription('한국 시각으로 입력해 주세요. 비워두면 일정 미정입니다.')
                .setTextInputComponent(scheduledAt),
            choice(
                'teamCount',
                '팀 수',
                form.draft.teamCount,
                creationTeamCounts.map((count) => ({
                    label: `${count}팀 · ${count * 5}명`,
                    value: String(count)
                }))
            ),
            choice(
                'reserveCapacity',
                '추가 신청 정원',
                form.draft.reserveCapacity,
                Array.from({ length: 11 }, (_, count) => ({
                    label: `추가 정원 ${count}명`,
                    value: String(count)
                }))
            ).setDescription(
                '전체 신청 정원은 선발 인원에 이 수를 더해요. 0명이어도 정원 안에서 늦게 합류할 수 있고, 빈 선발 자리는 일반 참가로 채워요.'
            ),
            choice('hardFearless', '하드 피어리스', form.draft.hardFearless, [
                { label: '사용 안 함', value: 'false' },
                { label: '사용', value: 'true' }
            ])
        );
}

const expired = () => notice('작성 화면이 만료됐어요. /내전목록에서 생성 여부를 먼저 확인해 주세요.');

export async function openScrimCreation(
    interaction: ChatInputCommandInteraction | ButtonInteraction,
    forms: ScrimCreationForms
) {
    if (!interaction.guildId) {
        await interaction.reply({
            ...notice('서버 안에서 명령을 사용해 주세요.'),
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
        });
        return;
    }
    const form = forms.create(interaction.user.id, interaction.guildId, interaction.id);
    await interaction.showModal(creationModal(form));
}

export async function reopenScrimCreation(interaction: ButtonInteraction, forms: ScrimCreationForms) {
    const id = /^scrim-create:edit:([a-f0-9]{24})$/.exec(interaction.customId)?.[1];
    const form = id ? forms.get(id, interaction.user.id, interaction.guildId) : null;
    if (!form || form.request || form.busy) {
        await interaction.reply({
            ...expired(),
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
        });
        return;
    }
    await interaction.showModal(creationModal(form));
}

class CreationInputError extends Error {}

function creationInput(form: ScrimCreationForm) {
    const title = form.draft.title.trim();
    if (!title || title.length > 50) throw new CreationInputError('내전 제목은 1~50자로 입력해 주세요.');
    const teamCount = creationTeamCounts.find((count) => String(count) === form.draft.teamCount);
    if (
        teamCount === undefined ||
        !/^(?:[0-9]|10)$/.test(form.draft.reserveCapacity) ||
        !['true', 'false'].includes(form.draft.hardFearless)
    ) {
        throw new CreationInputError('팀 수·대기 인원·하드 피어리스 선택을 확인해 주세요.');
    }
    let scheduledAt: string | null;
    try {
        scheduledAt = scheduleFromKst(form.draft.scheduledAt);
    } catch (cause) {
        throw new CreationInputError(cause instanceof Error ? cause.message : '예정 시각을 확인해 주세요.');
    }
    return {
        title,
        scheduledAt,
        teamCount,
        reserveCapacity: Number(form.draft.reserveCapacity),
        hardFearless: form.draft.hardFearless === 'true'
    };
}

function creationButton(form: ScrimCreationForm, action: 'edit' | 'check', title: string) {
    return new ButtonBuilder()
        .setCustomId(`scrim-create:${action}:${form.id}`)
        .setLabel(title)
        .setStyle(ButtonStyle.Primary);
}

function creationNotice(message: string, button: ButtonBuilder) {
    const reply = notice(message);
    return {
        ...reply,
        components: [...reply.components, new ActionRowBuilder<ButtonBuilder>().addComponents(button)]
    };
}

function createdReply(form: ScrimCreationForm, origin: URL) {
    const { scrimId, isAdmin, publication } = form.result!;
    const links = linkRow('웹에서 내전 보기', scrimUrl(origin, form.guildId, scrimId));
    let status: string;
    switch (publication?.state) {
        case 'sent':
            status = `<#${publication.channelId}>에 모집 글을 게시했어요.`;
            links.addComponents(
                new ButtonBuilder()
                    .setStyle(ButtonStyle.Link)
                    .setLabel('모집 글 보기')
                    .setURL(
                        `https://discord.com/channels/${form.guildId}/${publication.channelId}/${publication.messageId}`
                    )
            );
            break;
        case 'unconfigured':
            if (!isAdmin) {
                status = '모집 채널이 없어 게시하지 않았어요. 운영자에게 모집 채널 설정을 요청해 주세요.';
                break;
            }
            status =
                '모집 채널이 없어 게시하지 않았어요. 서버 관리에서 채널을 지정하면 이 내전도 자동으로 게시돼요.';
            links.addComponents(
                new ButtonBuilder()
                    .setStyle(ButtonStyle.Link)
                    .setLabel('웹에서 서버 관리')
                    .setURL(webUrl(origin, `/g/${form.guildId}/admin`))
            );
            break;
        case 'blocked':
            status = isAdmin
                ? `<#${publication.channelId}> 게시에 실패했어요. /게시복구에서 원인을 확인해 주세요.`
                : '모집 글 게시에 실패했어요. 운영자에게 게시 복구를 요청해 주세요.';
            break;
        case 'uncertain':
            status = isAdmin
                ? `<#${publication.channelId}>에 글이 있는지 확인한 뒤 /게시복구에서 처리해 주세요.`
                : '모집 글이 게시됐는지 확인할 수 없어요. 운영자에게 확인을 요청해 주세요.';
            break;
        case 'queued':
            status = `<#${publication.channelId}>에 게시를 예약했어요.`;
            break;
        case 'inactive':
            status = '현재 예약된 모집 글이 없어요. 웹에서 내전 상태를 확인해 주세요.';
            break;
        default:
            status = '모집 글의 게시 상태를 확인하지 못했어요.';
    }
    if (publication?.state !== 'sent' && publication?.state !== 'inactive')
        links.addComponents(creationButton(form, 'check', '게시 상태 확인'));
    const reply = notice(`## ${label(form.draft.title, 50)}\n내전을 만들었어요. ${status}`);
    return { ...reply, components: [...reply.components, links] };
}

function pendingReply(form: ScrimCreationForm) {
    return creationNotice(
        form.result
            ? '내전은 생성됐어요. 게시 상태를 다시 확인해 주세요.'
            : '생성 여부를 확인하지 못했어요. 처음 입력한 내용으로 같은 요청을 다시 확인해 주세요.',
        creationButton(form, 'check', form.result ? '게시 상태 확인' : '생성 결과 확인')
    );
}

async function createOrCheck(form: ScrimCreationForm, api: BotApi, origin: URL) {
    try {
        form.request ??= {
            ...creationInput(form),
            actorId: form.actorId,
            interactionId: form.interactionId
        };
        form.result = await api.createScrim(form.guildId, form.request);
    } catch (error) {
        if (
            error instanceof CreationInputError ||
            (error instanceof BotApiError && error.status === 400 && !form.result)
        ) {
            form.request = null;
            return creationNotice(error.message, creationButton(form, 'edit', '입력 수정'));
        }
        if (error instanceof BotApiError && error.status < 500 && error.status !== 429) {
            if (error.code === 'NOT_FOUND') return notice('현재 서버 멤버만 내전 모집을 만들 수 있어요.');
            if (error.code === 'CONFLICT' && error.message.includes('시즌'))
                return notice(
                    '활성 시즌이 없어요. 서버 운영자가 /초기설정 또는 /시즌에서 시즌을 시작해야 해요.'
                );
            return notice(error.message);
        }
        return pendingReply(form);
    }
    return createdReply(form, origin);
}

export async function submitScrimCreation(
    interaction: ModalSubmitInteraction | ButtonInteraction,
    api: BotApi,
    origin: URL,
    forms: ScrimCreationForms
) {
    const check = interaction.isButton();
    if (check) await interaction.deferUpdate();
    else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const id = (check ? /^scrim-create:check:([a-f0-9]{24})$/ : /^scrim-create:([a-f0-9]{24})$/).exec(
        interaction.customId
    )?.[1];
    const form = id ? forms.get(id, interaction.user.id, interaction.guildId) : null;
    if (!form || (check && !form.request)) {
        await interaction.editReply(expired());
        return;
    }
    if (form.busy) {
        if (!check)
            await interaction.editReply(notice('내전 생성 결과를 확인하고 있어요. 잠시만 기다려 주세요.'));
        return;
    }
    if (!check && form.request) {
        await interaction.editReply(form.result ? createdReply(form, origin) : pendingReply(form));
        return;
    }
    form.busy = true;
    try {
        if (!check)
            form.draft = {
                title: interaction.fields.getTextInputValue('title'),
                scheduledAt: interaction.fields.getTextInputValue('scheduledAt'),
                teamCount: interaction.fields.getStringSelectValues('teamCount')[0] ?? '',
                reserveCapacity: interaction.fields.getStringSelectValues('reserveCapacity')[0] ?? '',
                hardFearless: interaction.fields.getStringSelectValues('hardFearless')[0] ?? ''
            };
        const run = () => createOrCheck(form, api, origin);
        const reply = check
            ? await withProgress(interaction, '내전 생성과 게시 상태를 확인하고 있어요.', run)
            : await run();
        await interaction.editReply(reply);
    } finally {
        form.busy = false;
    }
}
