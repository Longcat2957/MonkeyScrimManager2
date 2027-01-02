import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { eq } from 'drizzle-orm';
import * as schema from '../../src/lib/server/db/schema.ts';
import { MMR_POSITIONS } from '../../src/lib/server/mmr/rules.ts';
import { createBracketDraft } from '../../src/lib/server/scrims/bracket.ts';
import { HTTP_IDS, assertAction } from '../api/support/http.ts';
import { prepareHttpAuctionFixture } from '../api/support/http-auction-fixtures.ts';
import { createBrowserFixture } from './support/browser.ts';

for (const width of [1440, 390])
    test(
        `모집 마감부터 2팀 편성·경기 시작까지 이동하고 같은 내전 메뉴를 유지한다: ${width}px`,
        { timeout: 60_000 },
        async (t) => {
            const f = await createBrowserFixture(t, { width, userId: HTTP_IDS.manager });
            await f.page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
            const users = await f.db
                .insert(schema.users)
                .values(
                    Array.from({ length: 10 }, (_, index) => ({
                        id: String(970000000000002000n + BigInt(index)),
                        username: `편성 참가자 ${index + 1}`
                    }))
                )
                .returning();
            await f.db.insert(schema.guildMembers).values(
                users.map((user) => ({
                    guildId: HTTP_IDS.guild,
                    userId: user.id,
                    syncedAt: new Date()
                }))
            );
            const [scrim] = await f.db
                .insert(schema.scrims)
                .values({
                    guildId: HTTP_IDS.guild,
                    title: '편성 확정 후 경기 시작',
                    status: 'recruit',
                    formationMethod: 'manual',
                    teamCount: 2,
                    mmrSeasonId: f.season.id
                })
                .returning();
            const participants = await f.db
                .insert(schema.scrimParticipants)
                .values(
                    users.map((user) => ({
                        scrimId: scrim!.id,
                        userId: user.id,
                        displayName: user.username
                    }))
                )
                .returning();
            await f.db.insert(schema.scrimParticipantRegistrations).values(
                participants.map((person) => ({
                    scrimParticipantId: person.id,
                    status: 'selected' as const
                }))
            );
            await f.db.insert(schema.scrimParticipantPreferences).values([
                { scrimParticipantId: participants[0]!.id, position: 'support', priority: 1 },
                { scrimParticipantId: participants[0]!.id, position: 'mid', priority: 2 },
                ...MMR_POSITIONS.map((position, index) => ({
                    scrimParticipantId: participants[1]!.id,
                    position,
                    priority: index + 1
                }))
            ]);
            const path = `/g/${HTTP_IDS.guild}/scrims/${scrim!.id}`;
            const manager = await f.session(HTTP_IDS.manager);
            const navigation = async (current: string) => {
                const local = f.page.getByRole('navigation', { name: '내전 단계', exact: true });
                // URL은 작업판의 DOM보다 먼저 바뀔 수 있다.
                await local.locator('[aria-current="page"]').getByText(current, { exact: true }).waitFor();
                assert.deepEqual(await local.getByRole('strong').allTextContents(), [
                    '모집·참가자',
                    '팀 편성',
                    '대진·경기',
                    '결과'
                ]);
                assert.equal(
                    await local.locator('[aria-current="page"]').getByRole('strong').innerText(),
                    current
                );
                if (width === 1440) {
                    const global = f.page.getByRole('navigation', { name: '서버 메뉴', exact: true });
                    await global.waitFor();
                    assert.equal(
                        await global.locator('[aria-current=page]').innerText(),
                        current === '결과' ? '경기 기록' : '내전'
                    );
                    assert.deepEqual(
                        (await global.getByRole('listitem').allTextContents()).map((label) => label.trim()),
                        ['서버 홈', '내전', '경기 기록', '통계', '관리']
                    );
                }
            };
            const accept = async (title: string) => {
                const dialog = f.page.getByRole('dialog', { name: title, exact: true });
                const cancel = dialog.getByRole('button', { name: '취소', exact: true });
                await cancel.waitFor();
                await f.page.waitForFunction(
                    (node) => node === document.activeElement,
                    await cancel.elementHandle()
                );
                await dialog.getByRole('button', { name: '확인', exact: true }).press('Enter');
            };
            await f.page.goto(f.url + path + '/bracket');
            await navigation('대진·경기');
            await f.page.goto(f.url + path, { waitUntil: 'networkidle' });
            await navigation('모집·참가자');
            const stages = f.page.getByRole('navigation', { name: '내전 단계' });
            await stages.locator('[aria-disabled=true]').getByText('편성 확정 후').waitFor();
            await stages.locator('[aria-disabled=true]').getByText('종료 후').waitFor();
            await f.page.getByRole('columnheader', { name: '희망 포지션', exact: true }).waitFor();
            assert.equal(await f.page.locator('[aria-label="선발 희망 포지션 분포"]').count(), 0);
            await f.page.getByRole('button', { name: '모집 마감', exact: true }).press('Enter');
            await accept('모집 마감');
            await f.page.waitForURL(f.url + path + '/manual');
            await navigation('팀 편성');
            assert.equal(await stages.getByText('완료한 단계', { exact: true }).count(), 1);
            await stages.getByText('편성 확정 후').waitFor();
            const pool = f.page.getByRole('region', { name: '미배정 10명' });
            await pool.waitFor();
            assert.equal(await pool.getByRole('button').count(), 10);
            assert.equal(
                await pool.evaluate(
                    (el) =>
                        el.scrollHeight <= el.clientHeight &&
                        el.querySelector('ul')!.scrollHeight <= el.querySelector('ul')!.clientHeight
                ),
                true
            );
            const firstSlot = f.page.getByRole('group', { name: /탑 자리$/ }).first();
            const slotPosition = () =>
                firstSlot.evaluate((el) => {
                    const rect = el.getBoundingClientRect();
                    return [rect.left + scrollX, rect.top + scrollY];
                });
            // 단계 이동 애니메이션의 가로 이동은 선수 선택에 따른 자리 이동과 구분한다.
            await f.page.locator('[data-scrim-board]').evaluate(async (board) => {
                await document.fonts.ready;
                await Promise.all(board.getAnimations().map((animation) => animation.finished));
            });
            const beforeSelection = await slotPosition();
            const selection = f.page.getByRole('region', { name: '수동 편성' }).locator('header').first();
            for (const name of [/주 포지션: 서폿/, /포지션 무관/]) {
                const source = pool.getByRole('button', { name });
                await source.press('Enter');
                await firstSlot.getByRole('button', { name: /여기에 배치/ }).focus();
                assert.deepEqual(await slotPosition(), beforeSelection);
                await selection.getByText(name).waitFor({ state: 'attached' });
                await f.page.keyboard.press('Escape');
                assert.equal(await source.evaluate((node) => node === document.activeElement), true);
            }
            const teams = await f.db
                .select()
                .from(schema.scrimTeams)
                .where(eq(schema.scrimTeams.scrimId, scrim!.id))
                .orderBy(schema.scrimTeams.ordinal);
            // 배치 자체는 기존 운영 action으로 준비하고 새 확정·이동 동작을 브라우저에서 검증한다.
            for (const [index, participant] of participants.entries()) {
                const [row] = await f.db.select().from(schema.scrims).where(eq(schema.scrims.id, scrim!.id));
                assertAction(
                    await f.action(
                        path + '/manual',
                        'move',
                        {
                            expectedRevision: String(row!.revision),
                            participantId: participant.id,
                            slot: `${teams[Math.floor(index / 5)]!.id}:${MMR_POSITIONS[index % 5]}`
                        },
                        manager.cookie
                    ),
                    204
                );
            }
            await f.page.reload();
            assert.equal(await f.page.getByText('모든 참가자를 배치했어요').isVisible(), width === 1440);
            const placed = firstSlot.getByRole('button', { name: /편성 참가자 1 MMR/ });
            await placed.press('Enter');
            await selection.getByTitle('주 포지션: 서폿').waitFor();
            await selection.getByTitle('미드', { exact: true }).waitFor();
            await selection.getByRole('button', { name: '선택 취소' }).click();
            assert.equal(await placed.evaluate((node) => node === document.activeElement), true);
            const format = f.page.getByRole('group', { name: '시리즈 경기 방식', exact: true });
            await format.getByRole('radio', { name: '3전 2선승', exact: true, checked: true }).waitFor();
            await format.getByRole('radio', { name: '5전 3선승', exact: true }).press('Space');
            await format.getByRole('radio', { name: '5전 3선승', exact: true, checked: true }).waitFor();
            const confirmTeams = f.page.getByRole('button', { name: '편성 확정', exact: true });
            await confirmTeams.press('Enter');
            await accept('편성 확정');
            await f.page.waitForURL(f.url + path + '/bracket');
            await navigation('대진·경기');
            await stages.getByRole('link', { name: /모집·참가자/ }).click();
            await stages.getByRole('link', { name: /대진·경기/ }).click();
            await stages.getByText('종료 후').waitFor();
            const reopen = f.page.getByRole('button', { name: '수동 편성 다시 열기', exact: true });
            await reopen.press('Enter');
            await accept('수동 편성 다시 열기');
            await f.page.waitForURL(f.url + path + '/manual');
            assert.equal(await confirmTeams.isEnabled(), true);
            await format.getByRole('radio', { name: '5전 3선승', exact: true }).press('Space');
            await confirmTeams.press('Enter');
            await accept('편성 확정');
            await f.page.waitForURL(f.url + path + '/bracket');
            const start = f.page.getByRole('button', { name: '내전 시작', exact: true });
            assert.equal(await start.isDisabled(), true);
            assert.equal((await f.db.select().from(schema.matches)).length, 0);
            const sideSelect = f.page.getByRole('combobox', { name: '결승 1세트 진영', exact: true });
            await f.page.getByRole('button', { name: /결승의 1세트 블루 팀을 골라/ }).click();
            assert.equal(await sideSelect.evaluate((node) => node === document.activeElement), true);
            await sideSelect.selectOption(teams[1]!.id);
            await f.page.reload({ waitUntil: 'networkidle' });
            assert.equal(await sideSelect.inputValue(), teams[1]!.id);
            assert.equal(
                await f.page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
                false
            );
            await start.press('Enter');
            const summary = f.page.getByRole('dialog', { name: '내전 시작', exact: true });
            await summary.getByText(`블루 ${teams[1]!.name} / 레드 ${teams[0]!.name} · 5전 3선승`).waitFor();
            await summary.getByRole('button', { name: '취소', exact: true }).click();
            assert.equal(await sideSelect.inputValue(), teams[1]!.id);
            await start.press('Enter');
            await accept('내전 시작');
            await f.page.waitForURL(new RegExp(`/g/${HTTP_IDS.guild}/matches/[^/]+$`));
            await navigation('대진·경기');
            const [match] = await f.db
                .select()
                .from(schema.matches)
                .where(eq(schema.matches.scrimId, scrim!.id));
            assert.equal(new URL(f.page.url()).pathname, `/g/${HTTP_IDS.guild}/matches/${match!.id}`);
            assert.equal(match!.bestOf, 5);
            const [side] = await f.db
                .select()
                .from(schema.matchSetSides)
                .where(eq(schema.matchSetSides.matchId, match!.id));
            assert.equal(side?.gameNumber, 1);
            assert.equal(side?.blueTeamSlot, 'b');
            const [lineup] = await f.db
                .select()
                .from(schema.matchLineups)
                .where(eq(schema.matchLineups.matchId, match!.id));
            assert.ok(lineup?.confirmedAt);
            assert.equal(await f.page.getByRole('button', { name: '라인업 확정', exact: true }).count(), 0);
            assert.equal(
                await f.page.getByRole('button', { name: 'ROFL 업로드', exact: true }).isVisible(),
                true
            );
            assert.equal(
                await f.page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
                false
            );
            // 완료 결과 주소는 현재 대진에 연결된 실제 경기로 한 번만 이동한다.
            await f.db
                .update(schema.matches)
                .set({ status: 'completed', winnerTeamId: match!.teamAId })
                .where(eq(schema.matches.id, match!.id));
            await f.db
                .update(schema.scrims)
                .set({ status: 'completed' })
                .where(eq(schema.scrims.id, scrim!.id));
            const redirect = await f.request(path + '/result');
            assert.equal(redirect.status, 307);
            assert.equal(
                new URL(redirect.headers.get('location')!, f.url + path + '/result').pathname,
                `/g/${HTTP_IDS.guild}/matches/${match!.id}`
            );
            const observation = f.requestObservations.find(
                (entry) => entry.requestId === redirect.headers.get('x-request-id')
            );
            assert.ok(observation);
            assert.equal(observation.code, null);
            await f.page.goto(f.url + path + '/result');
            await f.page.waitForURL(`${f.url}/g/${HTTP_IDS.guild}/matches/${match!.id}`);
            await navigation('결과');
            await stages.locator('[aria-disabled=true]').getByText('결과에서 확인').waitFor();
            assert.deepEqual(f.errors, []);
        }
    );

async function seedLastLot(t: TestContext, width: number) {
    const f = await createBrowserFixture(t, { width, userId: HTTP_IDS.manager });
    const a = await prepareHttpAuctionFixture(f);
    await f.db
        .insert(schema.scrimParticipantPreferences)
        .values(
            a.people.map(({ id }) => ({ scrimParticipantId: id, position: 'mid' as const, priority: 1 }))
        );
    assertAction(await a.setup(), 200);
    assertAction(await a.action('start'), 200);
    for (let index = 0; index < 8; index++) {
        assertAction(await a.action('draw'), 200);
        if (index === 7) break;
        const [lot] = await f.db
            .select()
            .from(schema.auctionLots)
            .where(eq(schema.auctionLots.status, 'open'));
        assertAction(
            await a.action('assignCurrent', {
                lotId: lot!.id,
                teamId: a.teams[Math.floor(index / 4)]!.id
            }),
            200
        );
    }
    return { f, a };
}

test('마지막 낙찰 뒤에도 매물 열 자리에 경매 결과가 남고 팀 판이 대진으로 이어진다', async (t) => {
    const { f, a } = await seedLastLot(t, 1440);
    await f.page.emulateMedia({ reducedMotion: 'no-preference' });
    await f.page.goto(f.url + a.path, { waitUntil: 'networkidle' });
    const team = f.page.locator(`[data-plate="${a.teams[1]!.id}"]`);
    const before = await team.boundingBox();
    assert.ok(before);
    const carried = f.page.waitForFunction(() =>
        document
            .getAnimations()
            .some((animation) =>
                (animation.effect as KeyframeEffect | null)?.pseudoElement?.startsWith(
                    '::view-transition-group(carry-plate-'
                )
            )
    );
    await f.page.getByRole('textbox', { name: '2팀 입찰가', exact: true }).fill('1');
    await f.page.getByRole('button', { name: '낙찰 2팀', exact: true }).press('Enter');
    const result = f.page.getByRole('region', { name: '경매 결과', exact: true });
    await result.waitFor();
    const after = await team.boundingBox();
    assert.ok(after);
    assert.equal(after.x, before.x);
    assert.equal(after.y, before.y);
    assert.equal(after.width, before.width);
    await result.getByText('최고 낙찰', { exact: true }).waitFor();
    await result.getByText('1P', { exact: true }).waitFor();
    assert.deepEqual(await result.locator('dt').allTextContents(), ['낙찰', '수동 배치', '유찰']);
    assert.deepEqual(await result.locator('dd').allTextContents(), ['1', '7', '0']);
    await f.page.waitForURL(f.url + a.path.replace(/\/auction$/, '/bracket'));
    await carried;
    assert.deepEqual(f.errors, []);
});

test(
    '경매 마지막 배치는 대진으로 이동하고 경기 시작 후 출전 포지션을 별도로 확정한다',
    { timeout: 60_000 },
    async (t) => {
        const { f, a } = await seedLastLot(t, 390);
        await f.page.goto(f.url + a.path);
        await f.page.waitForLoadState('networkidle');
        await f.page.getByRole('textbox', { name: '2팀 입찰가', exact: true }).fill('1');
        await f.page.getByRole('button', { name: '낙찰 2팀', exact: true }).press('Enter');
        const bracketPath = a.path.replace(/\/auction$/, '/bracket');
        await f.page.waitForURL(f.url + bracketPath);
        const [scrim] = await f.db.select().from(schema.scrims).where(eq(schema.scrims.id, a.scrim.id));
        assert.equal(scrim!.status, 'ready');
        assert.equal((await f.db.select().from(schema.matches)).length, 0);
        const reopen = f.page.getByRole('button', { name: '경매 다시 열기', exact: true });
        await reopen.press('Enter');
        const confirmation = f.page.getByRole('dialog', { name: '경매 다시 열기', exact: true });
        await confirmation.getByRole('button', { name: '취소', exact: true }).press('Enter');
        await reopen.press('Enter');
        await confirmation.getByRole('button', { name: '확인', exact: true }).press('Enter');
        await f.page.waitForURL(f.url + a.path);
        await f.page.getByRole('button', { name: '되돌리기', exact: true }).waitFor();
        await f.page.getByRole('button', { name: '경매 편성 확정', exact: true }).press('Enter');
        await f.page
            .getByRole('dialog', { name: '경매 편성 확정', exact: true })
            .getByRole('button', { name: '확인', exact: true })
            .press('Enter');
        await f.page.waitForURL(f.url + bracketPath);
        const blue = f.page.getByRole('group', { name: '결승 1세트 블루', exact: true });
        const red = f.page.getByRole('group', { name: '결승 1세트 레드', exact: true });
        const pool = f.page.getByRole('region', { name: '배치할 팀', exact: true });
        const start = f.page.getByRole('button', { name: '대진 확정·내전 시작', exact: true });
        const firstTeam = `[data-bracket-team="${a.teams[0]!.id}"]`;
        const secondTeam = `[data-bracket-team="${a.teams[1]!.id}"]`;
        // 선택과 다른 팀을 끌면 끄는 팀이 안내와 실제 배치의 기준이 된다.
        await pool.getByRole('button', { name: /^2팀/ }).click();
        const source = pool.getByRole('button', { name: /^1팀/ });
        await source.hover();
        await f.page.mouse.down();
        await blue.hover();
        await f.page.getByText('1팀 놓을 빈자리로 이동', { exact: true }).waitFor();
        await f.page.mouse.up();
        await blue.locator(firstTeam).waitFor();
        assert.equal(await start.isDisabled(), true);
        await pool.getByRole('button', { name: /^2팀/ }).press('Enter');
        await red.getByRole('button', { name: /여기에 배치/ }).press('Enter');
        await red.locator(secondTeam).dragTo(blue);
        await blue.locator(secondTeam).waitFor();
        await f.page.reload();
        await f.page
            .getByRole('group', { name: '결승 경기 방식', exact: true })
            .getByRole('radio', { name: '3전 2선승', exact: true, checked: true })
            .waitFor();
        await blue.locator(secondTeam).waitFor();
        await red.locator(firstTeam).waitFor();
        const group = f.page.getByRole('group', { name: '결승 경기 방식', exact: true });
        const format = group.getByRole('radio', { name: '3전 2선승', exact: true });
        const single = group.getByRole('radio', { name: '단판', exact: true });
        const changeFormat = async (key: string, expected: typeof format) => {
            const response = f.page.waitForResponse((res) => res.url().endsWith('?/bestOf'));
            await f.page.keyboard.press(key);
            assert.equal((await response).ok(), true);
            await f.page.waitForFunction(
                (el) =>
                    el instanceof HTMLInputElement &&
                    el === document.activeElement &&
                    el.checked &&
                    !el.disabled,
                await expected.elementHandle()
            );
        };
        await format.focus();
        await changeFormat('ArrowLeft', single);
        await changeFormat('ArrowRight', format);
        assert.equal(await f.page.getByRole('combobox', { name: '결승 1세트 진영' }).count(), 0);
        await start.press('Enter');
        const dialog = f.page.getByRole('dialog', { name: '대진 확정·내전 시작', exact: true });
        const cancel = dialog.getByRole('button', { name: '취소', exact: true });
        await cancel.waitFor();
        await f.page.waitForFunction((node) => node === document.activeElement, await cancel.elementHandle());
        await dialog.getByRole('button', { name: '확인', exact: true }).press('Enter');
        await f.page.waitForURL(new RegExp(`/g/${HTTP_IDS.guild}/matches/[^/]+$`));
        const [match] = await f.db
            .select()
            .from(schema.matches)
            .where(eq(schema.matches.scrimId, a.scrim.id));
        await f.page.waitForURL(`${f.url}/g/${HTTP_IDS.guild}/matches/${match!.id}`);
        assert.equal(match!.teamAId, a.teams[1]!.id);
        assert.equal(match!.teamBId, a.teams[0]!.id);
        assert.equal((await f.db.select().from(schema.matchSetSides))[0]?.blueTeamSlot, 'a');
        assert.equal((await f.db.select().from(schema.matchLineupPlayers)).length, 0);
        await f.page.getByRole('region', { name: '출전 라인업', exact: true }).waitFor();
        assert.equal(await f.page.getByRole('button', { name: '라인업 확정', exact: true }).count(), 1);
        const board = f.page.getByRole('region', { name: '출전 라인업', exact: true });
        const sides = board.getByRole('region');
        const team = sides.first();
        const bench = team.getByRole('group', { name: /미배정 선수$/ });
        const candidate = bench.getByRole('button').first();
        const top = team.getByRole('group', { name: / 탑$/ });
        const jungle = team.getByRole('group', { name: / 정글$/ });
        const assigned = (row: typeof top) => row.locator('button[draggable="true"]');
        assert.equal(await bench.getByTitle('주 포지션: 미드').count(), 5);
        await candidate.dragTo(top);
        await assigned(top).getByTitle('주 포지션: 미드').waitFor();
        await candidate.press('Enter');
        await jungle.getByRole('button', { name: '여기에 배치' }).press('Enter');
        await f.page.getByRole('button', { name: '진영 설정' }).click();
        await f.page.getByRole('combobox', { name: '예정 블루 팀' }).selectOption('b');
        await f.page.getByRole('button', { name: '진영 저장' }).click();
        await f.page.getByRole('button', { name: '진영 설정' }).waitFor();
        assert.equal(await board.getByText('2/10 배치').count(), 1);
        const topName = await assigned(top).innerText();
        const jungleName = await assigned(jungle).innerText();
        await f.page.setViewportSize({ width: 1440, height: 1000 });
        await assigned(top).dragTo(sides.last().getByRole('group', { name: / 탑$/ }));
        assert.equal(await assigned(top).innerText(), topName);
        await assigned(top).dragTo(jungle);
        assert.equal(await assigned(jungle).innerText(), topName);
        assert.equal(await assigned(top).innerText(), jungleName);
        await assigned(jungle).dragTo(bench);
        assert.equal(await assigned(jungle).count(), 0);
        assert.equal(await bench.getByRole('button').count(), 4);
        assert.deepEqual(f.errors, []);
    }
);

test('4팀 대진은 준결승 두 경기를 시작해도 전체 대진에 남는다', { timeout: 60_000 }, async (t) => {
    const f = await createBrowserFixture(t, { width: 390, userId: HTTP_IDS.manager });
    const [scrim] = await f.db
        .insert(schema.scrims)
        .values({
            guildId: HTTP_IDS.guild,
            title: '준결승 두 경기 대진',
            status: 'ready',
            formationMethod: 'auction',
            teamCount: 4,
            mmrSeasonId: f.season.id
        })
        .returning();
    const teams = await f.db
        .insert(schema.scrimTeams)
        .values([1, 2, 3, 4].map((ordinal) => ({ scrimId: scrim!.id, ordinal, name: `${ordinal}팀` })))
        .returning();
    const users = await f.db
        .insert(schema.users)
        .values(
            Array.from({ length: 20 }, (_, index) => ({
                id: String(970000000000003000n + BigInt(index)),
                username:
                    index % 5 === 0
                        ? `BehindTheMinionWaveEveryGame${2000 + index}`
                        : `오늘도협곡에서만나요${index + 1}`
            }))
        )
        .returning();
    await f.db
        .insert(schema.guildMembers)
        .values(users.map((user) => ({ guildId: HTTP_IDS.guild, userId: user.id, syncedAt: new Date() })));
    const participants = await f.db
        .insert(schema.scrimParticipants)
        .values(
            users.map((user, index) => ({
                scrimId: scrim!.id,
                teamId: teams[Math.floor(index / 5)]!.id,
                userId: user.id,
                displayName: user.username
            }))
        )
        .returning();
    await f.db
        .insert(schema.scrimParticipantRegistrations)
        .values(
            participants.map((person) => ({ scrimParticipantId: person.id, status: 'selected' as const }))
        );
    await f.db.transaction((tx) => createBracketDraft(tx, scrim!));
    const path = `/g/${HTTP_IDS.guild}/scrims/${scrim!.id}/bracket`;
    const manager = await f.session(HTTP_IDS.manager);
    for (const [index, seat] of ['semi-1-a', 'semi-1-b', 'semi-2-a', 'semi-2-b'].entries()) {
        const [row] = await f.db.select().from(schema.scrims).where(eq(schema.scrims.id, scrim!.id));
        assertAction(
            await f.action(
                path,
                'place',
                { expectedRevision: String(row!.revision), seat, teamId: teams[index]!.id },
                manager.cookie
            ),
            204
        );
    }
    const [row] = await f.db.select().from(schema.scrims).where(eq(schema.scrims.id, scrim!.id));
    assertAction(
        await f.action(path, 'confirm', { expectedRevision: String(row!.revision) }, manager.cookie),
        204
    );
    // 초기 HTML의 링크를 라우터가 연결한 뒤 키보드로 대진에 진입한다.
    await f.page.goto(f.url + path.replace(/\/bracket$/, ''), { waitUntil: 'networkidle' });
    await f.page.getByRole('link', { name: '진영 선택·내전 시작', exact: true }).press('Enter');
    await f.page.waitForURL(f.url + path);
    assert.equal(await f.page.getByRole('group', { name: /^결승 1세트 (블루|레드)$/ }).count(), 0);
    const start = f.page.getByRole('button', { name: '내전 시작', exact: true });
    const semiBlue = f.page.getByRole('group', { name: '준결승 A 1세트 블루', exact: true });
    const semiRed = f.page.getByRole('group', { name: '준결승 A 1세트 레드', exact: true });
    const assertNamesVisible = async () => {
        const names = f.page
            .getByRole('article')
            .getByText(/^(?:오늘도협곡에서만나요|BehindTheMinionWaveEveryGame)\d+$/);
        assert.equal(await names.count(), 20);
        assert.deepEqual(
            await names.evaluateAll((items) =>
                items
                    .filter((el) => {
                        const bounds = el.getBoundingClientRect();
                        const button = el.closest('button, a')!.getBoundingClientRect();
                        return (
                            !el.clientHeight ||
                            el.scrollWidth > el.clientWidth ||
                            el.scrollHeight > el.clientHeight ||
                            bounds.right > button.right ||
                            bounds.bottom > button.bottom
                        );
                    })
                    .map((el) => el.textContent)
            ),
            []
        );
    };
    for (const width of [320, 390, 640, 1439, 1440, 1920]) {
        await f.page.setViewportSize({ width, height: 900 });
        const blueBox = await semiBlue.boundingBox();
        const redBox = await semiRed.boundingBox();
        assert.ok(blueBox && redBox && redBox.y >= blueBox.y + blueBox.height - 1);
        await assertNamesVisible();
    }
    await f.page.setViewportSize({ width: 390, height: 844 });
    await semiBlue.getByRole('button', { name: /^1팀/ }).press('Enter');
    await assertNamesVisible();
    await semiRed.getByRole('button', { name: /진영 교환/ }).press('Enter');
    await semiBlue.getByRole('button', { name: /^2팀/ }).waitFor();
    await start.press('Enter');
    const dialog = f.page.getByRole('dialog', { name: '내전 시작', exact: true });
    const cancel = dialog.getByRole('button', { name: '취소', exact: true });
    await cancel.waitFor();
    await f.page.waitForFunction((node) => node === document.activeElement, await cancel.elementHandle());
    await dialog.getByRole('button', { name: '확인', exact: true }).press('Enter');
    const semi = f.page.getByRole('article', { name: '준결승 A', exact: true });
    await semi.getByRole('link', { name: /^준결승 A 경기 상세/ }).waitFor();
    await f.page.getByRole('link', { name: /^준결승 B 경기 상세/ }).waitFor();
    await assertNamesVisible();
    assert.equal(new URL(f.page.url()).pathname, path);
    assert.equal(await f.page.getByRole('article', { name: '결승', exact: true }).isVisible(), true);
    assert.equal((await f.db.select().from(schema.matches)).length, 2);
    const nodes = await f.db.select().from(schema.scrimBracketNodes);
    assert.equal(nodes.length, 3);
    assert.equal(nodes.filter((node) => node.matchId === null).length, 1);
    await semi.getByRole('heading', { name: /준결승 A/ }).click();
    await f.page.waitForURL(new RegExp(`/g/${HTTP_IDS.guild}/matches/[^/]+$`));
    const parent = f.page.getByRole('link', { name: /대진·경기.*목록으로/ });
    await parent.click();
    await f.page.waitForURL(f.url + path);
    assert.equal(await semi.getByRole('link').count(), 1);
    assert.deepEqual(f.errors, []);
});
