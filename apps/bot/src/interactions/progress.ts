import type {
    ButtonInteraction,
    ModalSubmitInteraction,
    StringSelectMenuInteraction,
    UserSelectMenuInteraction
} from 'discord.js';
import { notice } from '../messages/shared.js';

// 짧은 요청에서는 원본을 유지하고, 늦은 진행 안내가 완료 화면을 덮지 않도록 기다린다.
export async function withProgress<T>(
    interaction:
        | ButtonInteraction
        | ModalSubmitInteraction
        | StringSelectMenuInteraction
        | UserSelectMenuInteraction,
    message: string,
    task: () => Promise<T>
): Promise<T> {
    let updating: Promise<unknown> | undefined;
    const timer = setTimeout(() => {
        updating = interaction.editReply(notice(message)).catch(() => undefined);
    }, 1200);
    try {
        return await task();
    } finally {
        clearTimeout(timer);
        await updating;
    }
}
