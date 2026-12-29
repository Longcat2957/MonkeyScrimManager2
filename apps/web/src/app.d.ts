import type { errorSnapshot, RequestDiagnostics } from '#lib/server/operations/context.ts';
// SvelteKit 공통 타입 확장: https://svelte.dev/docs/kit/types#app.d.ts
import type { CaughtError } from '@sveltejs/kit/hooks';
import type { GuildContext, GuildSummary, SessionUser } from '#lib/features/guild/types.ts';
import type { ScrimContext } from '#lib/features/scrims/types.ts';
import type { MatchDetail } from '#lib/features/matches/types.ts';
import type { Actor, AuthSession } from '#lib/server/auth/types.ts';

declare global {
    namespace App {
        // interface Error {}
        interface Locals {
            requestId: string;
            verifiedGuildId?: string;
            diagnostics?: RequestDiagnostics;
            // null은 handle이 응답을 기다리는 동안, undefined는 그 경계 밖을 뜻한다.
            pendingRequestError?: {
                status: number;
                kind: CaughtError['kind'];
                info: ReturnType<typeof errorSnapshot>;
            } | null;
            actor: Actor | null;
            user: SessionUser | null;
            session: AuthSession | null;
        }
        // 레이아웃이 내려주는 공통 문맥이다. 헤더는 scrim → guild → 없음 순으로 범위를 정한다.
        interface PageData {
            user?: SessionUser | null;
            guilds?: GuildSummary[];
            pendingGuilds?: Promise<{ guilds: GuildSummary[]; guildListError: string | null }>;
            guild?: GuildContext | null;
            scrim?: ScrimContext | null;
            match?: MatchDetail;
        }
        // interface PageState {}
        // interface Platform {}
    }
}

export {};
