import { REST, Routes } from 'discord.js';
import { readConfig } from '../config.js';
import { commands } from './definitions.js';
import { CommandSyncError, syncGlobalCommands } from './sync-global.js';

const config = readConfig();
const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--global'))
    throw new Error('지원하는 등록 옵션은 --global뿐입니다. 기본 대상은 DISCORD_TEST_GUILD_ID입니다.');
const global = args.includes('--global');
if (!config.applicationId) throw new Error('명령 등록에는 DISCORD_APPLICATION_ID가 필요합니다.');
if (!global && !config.testGuildId)
    throw new Error('테스트 서버 등록에는 DISCORD_TEST_GUILD_ID가 필요합니다.');
const rest = new REST({ version: '10', retries: 0, timeout: 10_000 }).setToken(config.token);
try {
    const application = (await rest.get(Routes.oauth2CurrentApplication())) as { id: string };
    if (application.id !== config.applicationId)
        throw new CommandSyncError('봇 토큰과 DISCORD_APPLICATION_ID가 다른 애플리케이션입니다.');
    if (global) {
        const changed = await syncGlobalCommands(rest, config.applicationId);
        console.log(changed ? '운영 전역 명령 등록 완료' : '운영 전역 명령 변경 없음');
    } else {
        const route = Routes.applicationGuildCommands(config.applicationId, config.testGuildId!);
        await rest.put(route, { body: commands.map((command) => command.toJSON()) });
        console.log('테스트 서버 명령 등록 완료');
    }
} catch (error) {
    console.error(
        error instanceof CommandSyncError
            ? error.message
            : '명령 조회 또는 등록에 실패했습니다. Discord 연결과 봇 설정을 확인해 주세요.'
    );
    process.exitCode = 1;
}
