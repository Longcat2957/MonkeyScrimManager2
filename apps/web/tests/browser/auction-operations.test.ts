import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium, type Locator, type Page } from 'playwright';
import { eq } from 'drizzle-orm';
import { auctionMotions } from '../../src/lib/features/scrims/auction-motion-catalog.ts';
import { createCaptainRace, FINISH_Y } from '../../src/lib/features/scrims/captain-pinball.ts';
import type { Database } from '../../src/lib/server/db/types.ts';
import * as schema from '../../src/lib/server/db/schema.ts';
import { createBracketDraft } from '../../src/lib/server/scrims/bracket.ts';
import { HTTP_IDS, assertAction } from '../api/support/http.ts';
import { prepareHttpAuctionFixture } from '../api/support/http-auction-fixtures.ts';
import { createHttpMatchResultFixture } from '../api/support/http-match-fixtures.ts';
import { assertNoOverflow, createBrowserFixture, sessionContext } from './support/browser.ts';
import { POSITIONS } from '../../src/lib/features/labels.ts';

const captures: Record<string, unknown>[] = [];

async function capture(page: Page, name: string) {
    const directory = process.env.MSM2_AUCTION_CAPTURE_DIR;
    if (!directory) return;
    await mkdir(directory, { recursive: true });
    const bytes = await page.screenshot({
        path: resolve(directory, name + '.png'),
        fullPage: true,
        animations: 'disabled'
    });
    captures.push({
        file: name + '.png',
        url: new URL(page.url()).pathname,
        viewport: page.viewportSize(),
        theme: await page.evaluate(() => document.documentElement.dataset.mode),
        sha256: createHash('sha256').update(bytes).digest('hex')
    });
    await writeFile(resolve(directory, 'auction-images.json'), JSON.stringify(captures, null, 4) + '\n');
}

// 공개 이름을 검증하는 후보는 같은 서버의 활성 사용자와 연결한다. 사용자 없는 과거 이름은 공개하지 않는다.
async function linkAuctionNames(
    db: Database,
    people: { id: string; displayName: string }[],
    auctionMotion: schema.GuildMember['auctionMotion'] = null
) {
    const users = people.map((person, index) => ({
        id: String(970000000000002100n + BigInt(index)),
        username: person.displayName
    }));
    await db.insert(schema.users).values(users);
    await db.insert(schema.guildMembers).values(
        users.map((user) => ({
            guildId: HTTP_IDS.guild,
            userId: user.id,
            auctionMotion,
            syncedAt: new Date()
        }))
    );
    for (const [index, person] of people.entries())
        await db
            .update(schema.scrimParticipants)
            .set({ userId: users[index]!.id })
            .where(eq(schema.scrimParticipants.id, person.id));
}

// 같은 난수열로 별도 경기를 완주해 결과 UI와 무관한 실제 도착 순서를 얻는다.
async function drawPinball(button: Locator, count: number, seed: number) {
    const rolls: number[] = [];
    const race = createCaptainRace(count, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const roll = seed / 2 ** 32;
        rolls.push(roll);
        return roll;
    });
    for (let step = 0; step < 66 * 60 && race.finishOrder.length < count; step++) race.step();
    assert.equal(race.finishOrder.length, count);
    const consumed = await button.evaluate((node, rolls) => {
        const original = Math.random;
        let index = 0;
        try {
            Math.random = () => rolls[index++]!;
            (node as HTMLButtonElement).click();
        } finally {
            Math.random = original;
        }
        return index;
    }, rolls);
    assert.equal(consumed, rolls.length);
    return race.finishOrder;
}

async function assertPinballTail(dialog: Locator, order: number[], teams: string[]) {
    const names = await dialog.locator('[data-marble-label] [data-display-name]').allTextContents();
    assert.equal(names.length, order.length);
    const crossed = await dialog
        .locator('[data-marble]')
        .evaluateAll(
            (nodes, finish) =>
                nodes.filter((node) => (node as SVGGElement).transform.baseVal.getItem(0).matrix.f >= finish)
                    .length,
            FINISH_Y
        );
    assert.equal(crossed, order.length);
    const expected = order.slice(-teams.length).map((index) => names[index]!);
    const rows = dialog.getByRole('list', { name: '도착 순서' }).getByRole('listitem');
    assert.equal(await rows.count(), teams.length);
    assert.deepEqual(await rows.locator('strong').allTextContents(), expected);
    for (const [i, team] of teams.entries()) {
        const rank = String(order.length - teams.length + i + 1).padStart(2, '0');
        await rows.nth(i).getByText(rank, { exact: true }).waitFor();
        await rows.nth(i).getByText(team, { exact: true }).waitFor();
    }
    return expected;
}

test('경매 시작은 바뀐 설정을 저장하고 같은 틀에서 진행판으로 넘어간다', async (t) => {
    const f = await createBrowserFixture(t, { width: 1440, userId: HTTP_IDS.manager });
    const a = await prepareHttpAuctionFixture(f);
    await linkAuctionNames(f.db, a.people);
    const { page } = f;
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(f.url + a.path, { waitUntil: 'networkidle' });
    const posts: string[] = [];
    page.on('request', (request) => {
        if (request.method() === 'POST') posts.push(new URL(request.url()).search);
    });
    const start = page.getByRole('button', { name: '경매 시작', exact: true });
    assert.equal(await start.isDisabled(), true);
    for (const person of a.people.slice(0, 2)) {
        await page
            .getByRole('button')
            .filter({ has: page.getByText(person.displayName, { exact: true }) })
            .click();
    }
    assert.equal(await start.isEnabled(), true);
    const heading = page.getByRole('heading', { name: '경매', exact: true });
    const team = page.locator(`[data-plate="${a.teams[0]!.id}"]`);
    const titleBefore = await heading.boundingBox();
    const before = await team.boundingBox();
    assert.ok(titleBefore && before);
    const carried = page.waitForFunction(() =>
        document
            .getAnimations()
            .some((animation) =>
                (animation.effect as KeyframeEffect | null)?.pseudoElement?.startsWith(
                    '::view-transition-group(carry-token-'
                )
            )
    );
    await start.press('Enter');
    const dialog = page.getByRole('dialog', { name: '경매 시작', exact: true });
    await dialog.getByText('바뀐 설정을 저장하고 경매를 시작할까요?', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: '확인', exact: true }).press('Enter');
    await page.getByText('후보 대기', { exact: true }).waitFor();
    assert.deepEqual(posts, ['?/setup', '?/start']);
    assert.deepEqual(await heading.boundingBox(), titleBefore);
    const after = await team.boundingBox();
    assert.ok(after);
    assert.equal(after.x, before.x);
    assert.equal(after.width, before.width);
    const [auction] = await f.db
        .select()
        .from(schema.auctions)
        .where(eq(schema.auctions.scrimId, a.scrim.id));
    assert.equal(auction?.status, 'in_progress');
    await carried;
    assert.deepEqual(f.errors, []);
});

test(
    '팀장 핀볼은 제외한 참가자 없이 경기를 진행하고 재추첨해도 수동 팀장과 저장 전 초안을 보존한다',
    { timeout: 90_000 },
    async (t) => {
        const f = await createBrowserFixture(t, { width: 1440, userId: HTTP_IDS.manager });
        const a = await prepareHttpAuctionFixture(f, 4);
        const [standby] = await f.db
            .insert(schema.scrimParticipants)
            .values({ scrimId: a.scrim.id, displayName: '대기 참가자' })
            .returning();
        await f.db
            .insert(schema.scrimParticipantRegistrations)
            .values({ scrimParticipantId: standby!.id, status: 'standby' });
        await linkAuctionNames(f.db, [...a.people, standby!]);
        const { page } = f;
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.goto(f.url + a.path, { waitUntil: 'networkidle' });
        const posts: string[] = [];
        page.on('request', (request) => {
            if (request.method() === 'POST') posts.push(new URL(request.url()).search);
        });
        const revision = await a.revision();
        const team = (name: string) => page.getByRole('region', { name, exact: true });
        const candidate = (name: string) =>
            page.getByRole('button').filter({ has: page.getByText(name, { exact: true }) });
        const first = a.people[0]!.displayName;
        const fixed = a.people[1]!.displayName;
        // 중간 팀에만 수동 팀장을 남겨 첫 빈칸부터 순서대로 채우는지 확인한다.
        await candidate(first).click();
        await candidate(fixed).click();
        await candidate(first).click();
        const points = ['125', '246', '357', '468'];
        for (const [i, entry] of a.teams.entries()) {
            await team(entry.name).getByRole('textbox', { name: '시작 포인트' }).fill(points[i]!);
        }
        const draft = async (captains: string[]) => {
            for (const [i, entry] of a.teams.entries()) {
                await team(entry.name).getByText(captains[i]!, { exact: true }).waitFor();
                assert.equal(
                    await team(entry.name).getByRole('textbox', { name: '시작 포인트' }).inputValue(),
                    points[i]
                );
            }
        };
        const before = ['팀장 미지정', fixed, '팀장 미지정', '팀장 미지정'];
        const trigger = page.getByRole('button', { name: '핀볼 추첨', exact: true });
        const dialog = page.getByRole('dialog', { name: '팀장 핀볼 추첨', exact: true });
        const start = dialog.getByRole('button', { name: '추첨 시작', exact: true });
        const excluded = dialog.getByRole('checkbox', { name: first, exact: true });
        const camera = dialog.getByRole('combobox', { name: '중계 카메라' });
        const apply = dialog.getByRole('button', { name: '팀장 배정', exact: true });
        await trigger.press('Enter');
        await start.waitFor();
        assert.equal(await camera.count(), 0);
        assert.equal(await dialog.getByRole('checkbox').count(), 19);
        await dialog.getByText('추첨에서 제외할 참가자', { exact: true }).waitFor();
        await capture(page, 'captain-pinball-exclusions-desktop');
        await dialog.getByRole('combobox', { name: '경기장' }).selectOption('2D');
        const normalOrder = await drawPinball(start, 19, 29);
        await camera.waitFor();
        await dialog.getByText('마지막 3명 선발', { exact: true }).waitFor();
        await capture(page, 'captain-pinball-ready-desktop');
        const entrants = await camera.getByRole('option').allTextContents();
        assert.equal(await camera.locator('option:checked').textContent(), '자동 중계');
        assert.deepEqual(
            entrants
                .slice(1)
                .map((text) => text.replace(/^\d+ · /, ''))
                .sort(),
            a.people
                .map((person) => person.displayName)
                .filter((name) => name !== fixed)
                .sort()
        );
        await page.waitForFunction(
            () => {
                const viewport = document.querySelector<SVGRectElement>('dialog[open] [data-map-viewport]');
                return viewport && viewport.y.baseVal.value > viewport.height.baseVal.value;
            },
            undefined,
            { timeout: 66_000 }
        );
        const bib = normalOrder.at(-1)! + 1;
        await camera.selectOption({ label: entrants[bib]! });
        await dialog.getByRole('button', { name: '결과 바로 보기' }).waitFor();
        await page.waitForFunction(
            (bib) => {
                const board = document
                    .querySelector<HTMLDialogElement>('dialog[open]')
                    ?.querySelector<SVGSVGElement>('svg.board');
                const viewport = document.querySelector<SVGRectElement>('dialog[open] [data-map-viewport]');
                if (!board || !viewport) return false;
                const followed = board.querySelector<SVGGElement>(`[data-marble="${bib}"]`);
                if (!followed) return false;
                const y = followed.transform.baseVal.getItem(0).matrix.f;
                const top = viewport.y.baseVal.value;
                return (
                    y > board.viewBox.baseVal.height * 2 &&
                    top > 0 &&
                    y >= top &&
                    y <= top + viewport.height.baseVal.value
                );
            },
            bib,
            { timeout: 66_000 }
        );
        const runners = dialog.getByRole('list', { name: '현재 선발권 순위' }).locator('strong');
        const liveNames = await runners.allTextContents();
        assert.equal(new Set(liveNames).size, 3);
        assert.ok(liveNames.every((name) => a.people.some((person) => person.displayName === name)));
        await capture(page, 'captain-pinball-running-desktop');
        await apply.waitFor({ timeout: 66_000 });
        const openTeams = [0, 2, 3];
        const teamNames = openTeams.map((i) => a.teams[i]!.name);
        await assertPinballTail(dialog, normalOrder, teamNames);
        await apply.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await draft(before);
        assert.deepEqual(posts, []);
        assert.equal(await a.revision(), revision);

        await page.setViewportSize({ width: 390, height: 844 });
        await trigger.click();
        await excluded.check();
        await dialog.getByText('18명 출전 · 마지막 3명 선발', { exact: true }).waitFor();
        await start.press('Enter');
        await camera.waitFor();
        assert.equal(await camera.getByRole('option').count(), 19);
        assert.equal(await camera.getByRole('option', { name: new RegExp(`${first}$`) }).count(), 0);
        const racingNames = await dialog.locator('[data-marble-label] [data-display-name]').allTextContents();
        assert.deepEqual(
            racingNames.sort(),
            a.people
                .map((person) => person.displayName)
                .filter((name) => name !== first && name !== fixed)
                .sort()
        );
        await dialog.getByText('레이스 중', { exact: true }).waitFor();
        await dialog.getByRole('img', { name: '코스 미니맵' }).waitFor();
        await capture(page, 'captain-pinball-running-mobile');
        await dialog.getByRole('button', { name: '결과 바로 보기' }).click();
        await apply.waitFor();
        await dialog.getByRole('button', { name: '다시 추첨', exact: true }).click();
        await start.waitFor();
        assert.equal(await camera.count(), 0);
        assert.equal(await excluded.isChecked(), true);
        await start.press('Enter');
        await camera.waitFor();
        assert.equal(await camera.getByRole('option', { name: new RegExp(`${first}$`) }).count(), 0);
        assert.equal(await camera.locator('option:checked').textContent(), '자동 중계');
        await dialog.getByRole('button', { name: '닫기' }).click();
        await draft(before);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await trigger.press('Enter');
        const order = await drawPinball(start, 19, 31);
        await apply.waitFor();
        assert.equal(await camera.isVisible(), false);
        const selected = await assertPinballTail(dialog, order, teamNames);
        const after = [...before];
        for (const [i, team] of openTeams.entries()) after[team] = selected[i]!;
        assert.equal(new Set(after).size, a.teams.length);
        assert.ok(after.every((name) => a.people.some((person) => person.displayName === name)));
        assert.equal(await dialog.evaluate((node) => node.scrollWidth > node.clientWidth), false);
        await capture(page, 'captain-pinball-result-mobile');
        await apply.press('Enter');
        await dialog.waitFor({ state: 'hidden' });
        await draft(after);
        const redraw = page
            .getByRole('region', { name: '팀장 후보' })
            .getByRole('button', { name: '다시 추첨', exact: true });
        await redraw.click();
        await start.press('Enter');
        await apply.waitFor();
        await dialog.getByRole('button', { name: '닫기' }).click();
        await draft(after);

        // 추첨된 팀장을 해제하고 직접 다시 지정하면 다음 추첨에서 보호한다.
        await candidate(after[0]!).click();
        await candidate(after[0]!).click();
        await redraw.click();
        const redrawnOrder = await drawPinball(start, 18, 32);
        await apply.waitFor();
        const redrawn = await assertPinballTail(dialog, redrawnOrder, teamNames.slice(1));
        after[2] = redrawn[0]!;
        after[3] = redrawn[1]!;
        assert.equal(new Set(after).size, 4);
        await apply.click();
        await draft(after);
        assert.deepEqual(posts, []);
        assert.equal(await a.revision(), revision);

        const saved = page.waitForResponse((reply) => reply.url().endsWith('?/setup'));
        await page.getByRole('button', { name: '설정 저장', exact: true }).click();
        assert.equal((await saved).status(), 200);
        await page.getByRole('button', { name: '저장됨', exact: true }).waitFor();
        assert.equal(await trigger.isDisabled(), true);
        assert.deepEqual(posts, ['?/setup']);
        await page.reload({ waitUntil: 'networkidle' });
        await draft(after);
        assert.equal(await page.getByRole('button', { name: '경매 시작', exact: true }).isEnabled(), true);
        await candidate(after[3]!).click();
        await trigger.click();
        await dialog.getByRole('combobox', { name: '경기장' }).selectOption('2D');
        const lastOrder = await drawPinball(start, 17, 33);
        await apply.waitFor();
        const [last] = await assertPinballTail(dialog, lastOrder, [a.teams[3]!.name]);
        await apply.press('Enter');
        after[3] = last!;
        await draft(after);
        assert.deepEqual(posts, ['?/setup']);
        assert.deepEqual(f.errors, []);
    }
);

test(
    '10인 팀장 핀볼은 열 명의 말풍선을 구분하고 마지막 두 도착자를 배정한다',
    { timeout: 45_000 },
    async (t) => {
        const f = await createBrowserFixture(t, { width: 390, userId: HTTP_IDS.manager });
        const a = await prepareHttpAuctionFixture(f);
        await linkAuctionNames(f.db, a.people);
        const { page } = f;
        await page.setViewportSize({ width: 390, height: 844 });
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.goto(f.url + a.path, { waitUntil: 'networkidle' });
        await page.clock.install({ time: new Date('2030-01-02T12:00:00Z') });
        await page.clock.pauseAt(new Date('2030-01-02T12:00:01Z'));
        await page.getByRole('button', { name: '핀볼 추첨', exact: true }).press('Enter');
        const dialog = page.getByRole('dialog', { name: '팀장 핀볼 추첨' });
        const start = dialog.getByRole('button', { name: '추첨 시작', exact: true });
        const exclude = dialog.getByRole('checkbox');
        await start.waitFor();
        assert.equal(await exclude.count(), 10);
        for (let i = 0; i < 8; i++) await exclude.nth(i).press('Space');
        assert.equal(await start.isEnabled(), true);
        await exclude.nth(8).press('Space');
        assert.equal(await start.isDisabled(), true);
        await dialog.getByText('팀장 2명을 뽑으려면 1명이 더 필요해요.', { exact: true }).waitFor();
        for (let i = 0; i < 9; i++) await exclude.nth(i).press('Space');
        await dialog.getByRole('combobox', { name: '경기장' }).selectOption('2D');
        const order = await drawPinball(start, 10, 17);
        await dialog.getByText('마지막 2명 선발', { exact: true }).waitFor();
        await page.clock.runFor(1200);
        const labels = dialog.locator('[data-marble-label]:visible');
        const boxes = await labels.evaluateAll((nodes) =>
            nodes.map((node) => {
                const { left, right, top, bottom } = node.getBoundingClientRect();
                const name = node.querySelector('[data-display-name]')?.textContent;
                return { left, right, top, bottom, name };
            })
        );
        assert.deepEqual(
            boxes.map((box) => box.name?.trim()).sort(),
            a.people.map((person) => person.displayName).sort()
        );
        const rear = await dialog.locator('[data-marble]').evaluateAll((nodes) =>
            nodes
                .map((node, i) => ({ i, y: (node as SVGGElement).transform.baseVal.getItem(0).matrix.f }))
                .sort((a, b) => b.y - a.y)
                .slice(-2)
                .map(({ i }) => i)
        );
        const standings = dialog.getByRole('list', { name: '현재 선발권 순위' });
        assert.deepEqual(
            await standings.locator('strong').allTextContents(),
            rear.map((i) => boxes[i]!.name)
        );
        const board = await dialog.locator('svg.board').boundingBox();
        assert.ok(board);
        for (const [i, box] of boxes.entries()) {
            assert.ok(box.right > box.left && box.bottom > box.top);
            assert.ok(
                box.left >= board.x - 1 && box.right <= board.x + board.width + 1,
                `가로 범위: ${box.name}`
            );
            assert.ok(
                box.top >= board.y - 1 && box.bottom <= board.y + board.height + 1,
                `세로 범위: ${box.name}`
            );
            for (const other of boxes.slice(i + 1)) {
                assert.ok(
                    box.right <= other.left + 0.5 ||
                        other.right <= box.left + 0.5 ||
                        box.bottom <= other.top + 0.5 ||
                        other.bottom <= box.top + 0.5,
                    `${box.name} / ${other.name}`
                );
            }
        }
        await capture(page, 'captain-pinball-ten-names-mobile');
        await dialog.getByRole('button', { name: '결과 바로 보기' }).press('Enter');
        await page.clock.runFor(1000);
        await dialog.getByRole('heading', { name: '팀장 2명 선발' }).waitFor();
        const winners = await assertPinballTail(
            dialog,
            order,
            a.teams.map((team) => team.name)
        );
        await dialog.getByRole('button', { name: '팀장 배정' }).press('Enter');
        for (const [i, team] of a.teams.entries()) {
            await page
                .getByRole('region', { name: team.name, exact: true })
                .getByText(winners[i]!, { exact: true })
                .waitFor();
        }
        assert.deepEqual(f.errors, []);
    }
);

test(
    '390px 경매는 마지막 팀 입찰 중에도 현재 후보를 유지하고 조정 종료를 구분한다',
    { timeout: 60_000 },
    async (t) => {
        const f = await createBrowserFixture(t, { width: 390, userId: HTTP_IDS.manager });
        await f.page.setViewportSize({ width: 390, height: 844 });
        const a = await prepareHttpAuctionFixture(f);
        assertAction(await a.setup(), 200);
        assertAction(await a.action('start'), 200);
        await f.page.clock.install();
        await f.page.goto(f.url + a.path);
        await f.page.getByText('후보 대기', { exact: true }).waitFor();
        const footer = f.page.locator('footer').last();
        const beforeDraw = await footer.evaluate((node) => node.getBoundingClientRect().top + scrollY);
        await f.page.getByRole('button', { name: '다음 후보' }).click();
        const candidate = f.page.getByRole('group', { name: /^현재 매물 / });
        const bid = f.page.getByRole('textbox', { name: '2팀 입찰가', exact: true });
        await candidate.waitFor();
        assert.equal(await candidate.getAttribute('data-tier'), 'common');
        await f.page.locator('[data-staging]').waitFor({ state: 'detached' });
        assert.equal(await footer.evaluate((node) => node.getBoundingClientRect().top + scrollY), beforeDraw);
        await bid.evaluate((node) => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
        await bid.focus();
        const candidateBox = await candidate.boundingBox();
        const bidBox = await bid.boundingBox();
        assert.ok(candidateBox && bidBox);
        const header = await f.page.getByRole('banner').boundingBox();
        assert.ok(header && Math.abs(candidateBox.y - (header.y + header.height)) <= 1);
        assert.ok(bidBox.y >= candidateBox.y + candidateBox.height);
        const bidTitle = await f.page.getByText('2팀 입찰가', { exact: true }).boundingBox();
        assert.ok(bidTitle && bidTitle.y >= candidateBox.y + candidateBox.height);
        assert.equal(await candidate.count(), 1);
        const candidates = f.page.getByRole('button', { name: '후보 목록', exact: true });
        assert.equal(await candidates.count(), 1);
        assert.ok((await candidates.boundingBox())!.y > bidBox.y);
        const bar = candidate.getByRole('progressbar', { name: '남은 입찰 조정 시간' });
        const barBox = await bar.boundingBox();
        const surface = () => candidate.evaluate((node) => getComputedStyle(node).backgroundColor);
        const initialColor = await surface();
        await f.page.emulateMedia({ reducedMotion: 'no-preference' });
        const fill = bar.locator(':scope > div');
        const widthBefore = (await fill.boundingBox())!.width;
        await f.page.waitForFunction(
            (width) =>
                document.querySelector('[role="progressbar"] > div')!.getBoundingClientRect().width <
                width - 1,
            widthBefore
        );
        await f.page.emulateMedia({ reducedMotion: 'reduce' });
        await f.page.clock.fastForward(5000);
        assert.equal(await surface(), initialColor);
        const reducedWidth = (await fill.boundingBox())!.width;
        assert.ok(reducedWidth > 0 && reducedWidth < widthBefore);
        await f.page.clock.fastForward(9_200);
        const timer = candidate.getByText('0초', { exact: true });
        await timer.waitFor();
        assert.equal(await bar.getAttribute('aria-valuenow'), '0');
        assert.equal(await surface(), initialColor);
        const timerBox = await timer.boundingBox();
        assert.ok(timerBox && timerBox.y >= candidateBox.y);
        assert.ok(barBox && barBox.x + barBox.width <= timerBox.x);
        assert.ok(barBox.y >= timerBox.y && barBox.y + barBox.height <= timerBox.y + timerBox.height);
        assert.ok(timerBox.y + timerBox.height <= candidateBox.y + candidateBox.height);
        assert.equal(await candidate.count(), 1);
        await bid.fill('15');
        await f.page
            .getByRole('button', { name: '+10 2팀 입찰가 10포인트 올리기', exact: true })
            .press('Enter');
        assert.equal(await bid.inputValue(), '25');
        // 마지막으로 값이 실제로 바뀐 팀에만 '최근 입력'이 남고, 값을 지우면 해제된다.
        const recent = f.page.getByText('최근 입력', { exact: true }).filter({ visible: true });
        assert.equal(await recent.count(), 1);
        await f.page.getByRole('textbox', { name: '1팀 입찰가', exact: true }).fill('25');
        assert.equal(
            await f.page.getByRole('region', { name: /^1팀/ }).getByText('최근 입력').isVisible(),
            true
        );
        await f.page.getByRole('textbox', { name: '1팀 입찰가', exact: true }).fill('');
        assert.equal(await recent.count(), 0);
        await bid.fill('25');
        assert.equal(await bar.getAttribute('aria-valuenow'), '9');
        assert.equal(await f.page.getByRole('button', { name: '낙찰 2팀', exact: true }).isEnabled(), true);
        await capture(f.page, 'manager-candidate-mobile-primary');

        // 넓은 화면에서는 기존 후보 왼쪽·팀 오른쪽 구성을 유지한다.
        await f.page.setViewportSize({ width: 1440, height: 1000 });
        await f.page.evaluate(() => window.scrollTo(0, 0));
        const desktopCandidate = await candidate.boundingBox();
        const desktopBid = await bid.boundingBox();
        assert.ok(desktopCandidate && desktopBid);
        assert.ok(desktopCandidate.x + desktopCandidate.width < desktopBid.x);
        const pass = await f.page.getByRole('button', { name: '유찰', exact: true }).boundingBox();
        assert.ok(pass && Math.abs(pass.y - desktopCandidate.y - desktopCandidate.height) <= 12);
        assert.equal(await f.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        const point = (box: NonNullable<typeof desktopBid>) =>
            [box.x + box.width / 2, box.y + box.height / 2] as const;
        await f.page.mouse.move(...point(desktopCandidate));
        await f.page.mouse.down();
        const [x, y] = point(desktopBid);
        await f.page.mouse.move(x, y, { steps: 12 });
        await f.page.mouse.move(x + 1, y);
        const team = f.page.getByRole('region', { name: /^2팀/ });
        await f.page.waitForFunction(([node, color]) => getComputedStyle(node).backgroundColor === color, [
            await team.elementHandle(),
            initialColor
        ] as const);
        await f.page.mouse.up();
        await f.page.getByRole('list', { name: '2팀 팀원' }).getByText('수동', { exact: true }).waitFor();
        await f.page.getByRole('button', { name: '다음 후보' }).click();
        await bid.hover();
        await bid.click();
        await f.page.keyboard.type('30');
        assert.equal(await bid.inputValue(), '30');
        assert.deepEqual(f.errors, []);
    }
);

for (const width of [390, 1440]) {
    test(`후보 목록에서 대기자를 팀에 배치한다: ${width}px`, { timeout: 60_000 }, async (t) => {
        const f = await createBrowserFixture(t, { width, userId: HTTP_IDS.manager });
        const a = await prepareHttpAuctionFixture(f);
        assertAction(await a.setup(), 200);
        assertAction(await a.action('start'), 200);
        if (width === 1440) assertAction(await a.action('draw'), 200);
        await f.page.goto(f.url + a.path, { waitUntil: 'networkidle' });
        const bid = f.page.getByRole('textbox', { name: '2팀 입찰가', exact: true });
        if (width === 1440) await bid.fill('25');
        await f.page.getByRole('button', { name: '후보 목록', exact: true }).press('Enter');
        const dialog = f.page.getByRole('dialog', { name: '후보 목록' });
        await dialog
            .getByRole('button', { name: /^1팀 배치/ })
            .last()
            .press('Enter');
        await dialog.waitFor({ state: 'hidden' });
        await f.page.getByRole('list', { name: '1팀 팀원' }).getByText('수동', { exact: true }).waitFor();
        if (width === 1440) assert.equal(await bid.inputValue(), '25');
        else await f.page.getByText('후보 대기', { exact: true }).waitFor();
        assert.deepEqual(f.errors, []);
    });
}

test(
    '390px 대진의 선택 팀 안내는 아래 배치 자리에서도 보이고 Escape로 해제된다',
    { timeout: 60_000 },
    async (t) => {
        const f = await createBrowserFixture(t, { width: 390, userId: HTTP_IDS.manager });
        await f.page.setViewportSize({ width: 390, height: 844 });
        const [scrim] = await f.db
            .insert(schema.scrims)
            .values({
                guildId: HTTP_IDS.guild,
                title: '대진 선택 안내',
                status: 'ready',
                formationMethod: 'manual',
                teamCount: 4,
                mmrSeasonId: f.season.id
            })
            .returning();
        await f.db.insert(schema.scrimTeams).values(
            [1, 2, 3, 4].map((ordinal) => ({
                scrimId: scrim!.id,
                ordinal,
                name: `${ordinal}팀`
            }))
        );
        await f.db.transaction((tx) => createBracketDraft(tx, scrim!));
        await f.page.goto(`${f.url}/g/${HTTP_IDS.guild}/scrims/${scrim!.id}/bracket`);
        // 경기 방식의 클라이언트 선택 상태가 붙은 뒤 입력해 SSR과 초기화 사이의 경합을 피한다.
        await f.page
            .getByRole('group', { name: '준결승 경기 방식', exact: true })
            .getByRole('radio', { name: '3전 2선승', exact: true, checked: true })
            .waitFor();
        const firstTeam = f.page.getByRole('button', { name: '1팀', exact: true });
        const semiB = f.page.getByRole('article', { name: '준결승 B', exact: true });
        const before = await semiB.boundingBox();
        await firstTeam.press('Enter');
        await f.page.getByRole('button', { name: '1팀', exact: true, pressed: true }).waitFor();
        assert.equal((await semiB.boundingBox())?.y, before?.y);
        const target = f.page
            .getByRole('article', { name: '준결승 B', exact: true })
            .getByRole('button', { name: /1팀 배치 위치 준결승 B 두 번째 팀/ });
        await target.evaluate((node) => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
        await target.focus();
        const reminder = f.page.locator('[aria-live="polite"]').filter({ hasText: '1팀 선택됨' });
        const reminderBox = await reminder.boundingBox();
        const targetBox = await target.boundingBox();
        assert.ok(reminderBox && targetBox);
        const header = await f.page.getByRole('banner').boundingBox();
        assert.ok(header && Math.abs(reminderBox.y - (header.y + header.height)) <= 1);
        assert.ok(targetBox.y >= reminderBox.y + reminderBox.height);
        assert.equal(await f.page.getByRole('button', { name: '선택 취소', exact: true }).count(), 1);
        await capture(f.page, 'bracket-selection-mobile-primary');
        await target.press('Escape');
        assert.equal(await reminder.count(), 0);
        assert.equal(await firstTeam.evaluate((node) => node === document.activeElement), true);
        assert.equal(await f.page.getByRole('button', { name: /1팀 배치 위치/ }).count(), 0);
        await f.page.getByRole('button', { name: '2팀', exact: true }).press('Enter');
        await f.page.getByRole('button', { name: '2팀 놓을 빈자리로 이동' }).press('Enter');
        const empty = f.page.getByRole('button', { name: /2팀 배치 위치 준결승 A 첫 번째 팀/ });
        assert.equal(await empty.evaluate((node) => node === document.activeElement), true);
        const placePair = async () => {
            for (const name of ['2팀', '1팀']) {
                await f.page.getByRole('button', { name, exact: true }).press('Enter');
                await f.page
                    .getByRole('button', { name: /여기에 배치/ })
                    .first()
                    .press('Enter');
                await f.page
                    .getByRole('article', { name: '준결승 A' })
                    .getByRole('button', { name, exact: true })
                    .waitFor();
            }
        };
        await empty.press('Escape');
        await placePair();
        const side = f.page.getByRole('combobox', { name: '준결승 A 1세트 진영' });
        await side.selectOption({ index: 2 });
        const savedSide = await side.inputValue();
        await f.page.reload({ waitUntil: 'networkidle' });
        assert.equal(await side.inputValue(), savedSide);
        await firstTeam.press('Enter');
        await f.page.getByText('교체 시 목록으로').waitFor();
        await f.page.getByRole('button', { name: '초기화', exact: true }).press('Enter');
        await f.page.getByRole('dialog').getByRole('button', { name: '확인', exact: true }).press('Enter');
        await f.page
            .getByRole('region', { name: '배치할 팀' })
            .getByRole('button', { name: '1팀', exact: true })
            .waitFor();
        const firstInPool = f.page.getByRole('region', { name: '배치할 팀' }).getByRole('button').first();
        await f.page.waitForFunction(
            (el) => el === document.activeElement,
            await firstInPool.elementHandle()
        );
        assert.equal(await f.page.locator('[data-bracket-team][aria-pressed="true"]').count(), 0);
        await placePair();
        assert.equal(await side.inputValue(), '');
        assert.equal(await f.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        assert.deepEqual(f.errors, []);
    }
);

test('관리자는 첫 후보 추첨과 직전 작업 취소를 키보드로 실행한다: 1440px', { timeout: 60_000 }, async (t) => {
    const f = await createBrowserFixture(t, { width: 1440, userId: HTTP_IDS.manager });
    const a = await prepareHttpAuctionFixture(f);
    assertAction(await a.setup(), 200);
    assertAction(await a.action('start'), 200);
    await f.page.goto(f.url + a.path);
    const drawn = f.page.waitForResponse((response) => response.url().endsWith('?/draw'));
    const next = f.page.getByRole('button', { name: '다음 후보', exact: true });
    await next.focus();
    await next.press('Enter');
    assert.equal((await drawn).status(), 200);
    const undo = f.page.getByRole('button', { name: '되돌리기', exact: true });
    await undo.waitFor();
    await capture(f.page, 'manager-draw-desktop-primary');
    await undo.focus();
    await undo.press('Enter');
    const dialog = f.page.getByRole('dialog', { name: '마지막 작업 되돌리기', exact: true });
    await dialog.getByRole('button', { name: '확인', exact: true }).waitFor();
    await capture(f.page, 'manager-confirm-desktop-primary');
    const reverted = f.page.waitForResponse((response) => response.url().endsWith('?/revert'));
    await dialog.getByRole('button', { name: '확인', exact: true }).press('Enter');
    assert.equal((await reverted).status(), 200);
    await f.page.getByText('후보 대기', { exact: true }).waitFor();
    assert.equal(await undo.count(), 0);
    assert.equal((await f.db.select().from(schema.auctionQueueEntries)).length, 8);
    assert.equal(
        (await f.db.select().from(schema.auctionActions)).filter((action) => action.kind === 'revert').length,
        1
    );
    await capture(f.page, 'manager-undo-desktop-primary');
    // 낙찰 이후의 추첨만 취소해도 남은 영입을 초기화할 수 있어야 한다.
    for (let index = 0; index < 2; index++) {
        const response = f.page.waitForResponse((reply) => reply.url().endsWith('?/draw'));
        await next.click();
        assert.equal((await response).status(), 200);
        if (index === 0) {
            const stage = f.page.locator('[data-staging] canvas:not([popover])');
            assert.equal(await f.page.locator('canvas[popover]').count(), 0);
            const bid = f.page.getByRole('textbox', { name: '1팀 입찰가', exact: true });
            const timer = f.page.getByRole('progressbar', { name: '남은 입찰 조정 시간' });
            const stageBox = await stage.boundingBox();
            const timerBox = await timer.boundingBox();
            const bidBox = await bid.boundingBox();
            assert.ok(stageBox && timerBox && bidBox);
            assert.ok(stageBox.y >= timerBox.y + timerBox.height);
            assert.ok(stageBox.x + stageBox.width <= bidBox.x);
            await bid.pressSequentially('15');
            assert.equal(await stage.count(), 0);
            assert.equal(await bid.inputValue(), '15');
            const awarded = f.page.waitForResponse((reply) => reply.url().endsWith('?/award'));
            await f.page.getByRole('button', { name: '낙찰 1팀', exact: true }).click();
            assert.equal((await awarded).status(), 200);
            await f.page.getByText(/^85P\s*남음$/).waitFor();
            // 직전 영입은 다음 호명 전까지 명단 행에 남는다.
            await f.page.locator('[data-latest="auction"]').getByText('15P', { exact: true }).waitFor();
        } else await f.page.locator('[data-latest]').waitFor({ state: 'detached' });
    }
    await undo.click();
    const undoDraw = f.page.waitForResponse((reply) => reply.url().endsWith('?/revert'));
    await dialog.getByRole('button', { name: '확인', exact: true }).click();
    assert.equal((await undoDraw).status(), 200);
    await f.page.getByText('후보 대기', { exact: true }).waitFor();
    // 되돌린 뒤에는 이전 거래를 '방금' 기록으로 되살리지 않는다.
    await f.page.locator('[data-latest]').waitFor({ state: 'detached' });
    assert.equal(await f.page.getByRole('button', { name: '초기화', exact: true }).isEnabled(), true);
    assert.equal(await f.page.getByText(/^85P\s*남음$/).count(), 1);
    assert.equal(
        (await f.db.select().from(schema.auctionAcquisitions)).filter((entry) => !entry.voidedAt).length,
        1
    );
    await capture(f.page, 'manager-award-preserved-undo-desktop-primary');
    assert.equal(await f.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(f.errors, []);
});

for (const width of [1440, 390]) {
    test(
        `경매 준비부터 낙찰까지 희망과 다른 실출전 라인과 MMR을 유지한다: ${width}px`,
        { timeout: 60_000 },
        async (t) => {
            const browser = await chromium.launch();
            t.after(() => browser.close());
            const f = await createHttpMatchResultFixture(t);
            const auction = await prepareHttpAuctionFixture(f);
            for (const [index, person] of auction.people.entries()) {
                await f.db
                    .update(schema.scrimParticipants)
                    .set({ userId: f.identities[index]!.userId })
                    .where(eq(schema.scrimParticipants.id, person.id));
            }
            await f.db.insert(schema.scrimParticipantPreferences).values(
                auction.people.flatMap((person, index) => {
                    // 무관 신청자와 실제 포지션이 다른 희망자를 한 명부에서 비교한다.
                    const positions = index % 2 ? POSITIONS : [POSITIONS[(index + 1) % 5]!];
                    return positions.map(({ key }, order) => ({
                        scrimParticipantId: person.id,
                        position: key,
                        priority: order + 1
                    }));
                })
            );
            assertAction(await auction.setup(), 200);
            const context = await browser.newContext({
                viewport: { width, height: width === 390 ? 844 : 1000 }
            });
            await sessionContext(context, f, f.manager.cookie);
            const page = await context.newPage();
            page.setDefaultTimeout(8000);
            await page.goto(f.url + auction.path, { waitUntil: 'networkidle' });
            const setup = page.getByRole('region', { name: '팀 설정' });
            await setup.getByText('포지션 기록 없음', { exact: true }).first().waitFor();
            assert.equal(await setup.getByText('포지션 기록 없음', { exact: true }).count(), 2);
            const candidates = page.getByRole('region', { name: '팀장 후보' });
            assert.equal(await candidates.getByText('포지션 기록 없음', { exact: true }).count(), 10);
            assert.doesNotMatch(await candidates.innerText(), /희망 |MMR/);
            assert.doesNotMatch(await setup.innerText(), /희망 |MMR/);
            await assertNoOverflow(page, '포지션 기록 없음');
            await capture(page, 'lanes-empty-' + width);

            assertAction(await f.record(), 200);
            await page.reload({ waitUntil: 'networkidle' });
            await setup.getByText('주력 정글', { exact: true }).waitFor();
            await page
                .getByRole('button', { name: /주력 미드/ })
                .first()
                .waitFor();
            await assertNoOverflow(page, '경매 준비');
            await capture(page, 'lanes-setup-' + width);

            assertAction(await auction.action('start'), 200);
            assertAction(await auction.action('draw'), 200);
            const [lot] = await f.db
                .select()
                .from(schema.auctionLots)
                .where(eq(schema.auctionLots.status, 'open'));
            const index = auction.people.findIndex((person) => person.id === lot!.scrimParticipantId);
            const lane = POSITIONS[index % 5]!.text;
            const mmr = index < 5 ? '1,516' : '1,484';
            await page.reload({ waitUntil: 'networkidle' });
            const card = page.getByRole('group', { name: /^현재 매물 / });
            await card.getByText('주력 ' + lane, { exact: true }).waitFor();
            await card.getByText(mmr, { exact: true }).waitFor();
            await assertNoOverflow(page, '현재 후보');
            await capture(page, 'lanes-open-' + width);
            await page.getByRole('button', { name: '후보 목록', exact: true }).press('Enter');
            const dialog = page.getByRole('dialog', { name: '후보 목록' });
            await dialog
                .getByText('주력 ' + lane, { exact: true })
                .first()
                .waitFor();
            assert.equal(await dialog.getByText(/주력 /).count(), 8);
            await capture(page, 'lanes-list-' + width);
            await page.keyboard.press('Escape');
            await page.getByRole('button', { name: '상세 보기', exact: true }).press('Enter');
            await page.getByText('주력 포지션 ' + lane, { exact: true }).waitFor();
            await capture(page, 'lanes-detail-' + width);

            assertAction(
                await auction.action('award', { lotId: lot!.id, teamId: auction.teams[0]!.id, price: '3' }),
                200
            );
            await page.reload({ waitUntil: 'networkidle' });
            const signed = page
                .getByRole('list', { name: '1팀 팀원' })
                .getByRole('listitem')
                .filter({ hasText: '3P' });
            await signed.getByText('주력 ' + lane, { exact: true }).waitFor();
            assert.ok((await signed.innerText()).includes(mmr));
            await assertNoOverflow(page, '낙찰');
            await capture(page, 'lanes-sold-' + width);
        }
    );
}

test('연출 변경이 충돌하면 최신값을 보여 주고 같은 멤버에게 다시 지정할 수 있다', async (t) => {
    const f = await createBrowserFixture(t, { width: 320, userId: HTTP_IDS.manager });
    const { page } = f;
    const admin = '/g/' + HTTP_IDS.guild + '/admin';
    await page.goto(f.url + admin, { waitUntil: 'networkidle' });
    const manager = await f.session(HTTP_IDS.manager);
    assertAction(
        await f.action(
            admin,
            'auctionMotion',
            {
                userId: HTTP_IDS.member,
                expected: '',
                motion: 'capybara'
            },
            manager.cookie
        ),
        204
    );
    const row = page.getByRole('listitem').filter({ has: page.getByText(HTTP_IDS.member, { exact: true }) });
    const change = row.getByRole('button', { name: /경매 연출 바꾸기/ });
    await change.click();
    await page.getByRole('menuitem', { name: '다이아의 왕' }).click();
    await row.getByRole('alert').waitFor();
    assert.match(await change.innerText(), /카피바라/);
    await assertNoOverflow(page, '연출 충돌');
    await capture(page, 'motion-conflict');
    await page.setViewportSize({ width: 1024, height: 768 });
    await change.click();
    await page.getByRole('menuitem', { name: '다이아의 왕' }).click();
    await row.getByRole('button', { name: /현재 다이아의 왕/ }).waitFor();
    assert.equal(await row.getByRole('alert').count(), 0);
    await assertNoOverflow(page, '연출 재지정');
    await capture(page, 'motion-retry');
    assert.deepEqual(f.errors, []);
});

for (const width of [1440, 390]) {
    test(`멤버별 경매 연출을 지정하고 호명한 뒤 자동으로 되돌린다: ${width}px`, async (t) => {
        const f = await createBrowserFixture(t, { width, userId: HTTP_IDS.manager });
        const { page } = f;
        const a = await prepareHttpAuctionFixture(f);
        assertAction(await a.setup(), 200);
        assertAction(await a.action('start'), 200);
        // 추첨 결과를 고정하지 않고 실제 첫 후보를 테스트 멤버와 연결한다.
        const [first] = await f.db
            .select()
            .from(schema.auctionQueueEntries)
            .orderBy(schema.auctionQueueEntries.ordinal);
        await f.db
            .update(schema.scrimParticipants)
            .set({ userId: HTTP_IDS.member })
            .where(eq(schema.scrimParticipants.id, first!.scrimParticipantId));
        const admin = f.url + '/g/' + HTTP_IDS.guild + '/admin';
        const label = `HTTP 사용자 (${HTTP_IDS.member}) 경매 연출`;
        const trigger = (value: string) =>
            page.getByRole('button', { name: label + ' 바꾸기, 현재 ' + value, exact: true });
        const menu = page.getByRole('menu', { name: label, exact: true });
        await page.addInitScript(
            (mode) => localStorage.setItem('theme-mode', mode),
            width === 390 ? 'primary' : 'dark'
        );
        await page.goto(admin, { waitUntil: 'networkidle' });
        await trigger('자동').press('Enter');
        await menu.waitFor();
        assert.deepEqual(await menu.locator('[role="menuitem"] > span:first-child').allTextContents(), [
            '자동',
            ...auctionMotions.map(({ label }) => label)
        ]);
        await assertNoOverflow(page, '연출 선택');
        await capture(page, 'motion-menu-' + width);
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        assert.ok(await trigger('자동').evaluate((node) => node === document.activeElement));
        await trigger('자동').click();
        await menu.getByRole('menuitem', { name: '원숭이의 왕' }).press('Enter');
        await trigger('원숭이의 왕').waitFor();
        await assertNoOverflow(page, '연출 지정');
        await capture(page, 'motion-set-' + width);
        await page.goto(f.url + a.path, { waitUntil: 'networkidle' });
        await page.getByRole('button', { name: '다음 후보' }).click();
        const scene = page.locator('[data-tier="monkey-king"] [popover]:popover-open');
        await scene.waitFor();
        await capture(page, 'motion-lot-' + width);
        await page.keyboard.press('Escape');
        await scene.waitFor({ state: 'detached' });
        await page.goto(admin, { waitUntil: 'networkidle' });
        await trigger('원숭이의 왕').click();
        await menu.getByRole('menuitem', { name: /^자동/ }).click();
        await trigger('자동').waitFor();
        await page.getByRole('button', { name: '변경 이력', exact: true }).click();
        const changes = page.getByRole('listitem').filter({ hasText: '경매 연출 변경' });
        await changes.first().waitFor();
        assert.equal(await changes.count(), 2);
        assert.match(await changes.first().innerText(), /원숭이의 왕[\s\S]*자동/);
        await assertNoOverflow(page, '연출 변경 이력');
        await capture(page, 'motion-history-' + width);
        assert.deepEqual(f.errors, []);
    });
}

test('S급 호명이 끝날 때까지 진행자의 입찰 시간과 막대가 9초로 유지된다', async (t) => {
    const f = await createBrowserFixture(t, { width: 1440, userId: HTTP_IDS.manager });
    const a = await prepareHttpAuctionFixture(f);
    await linkAuctionNames(f.db, a.people, 's-class');
    assertAction(await a.setup(), 200);
    assertAction(await a.action('start'), 200);
    const { page } = f;
    await page.clock.install();
    await page.goto(f.url + a.path, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '다음 후보' }).click();
    const stage = page.locator('[data-staging]');
    const bar = page.getByRole('progressbar', { name: '남은 입찰 조정 시간' });
    const fill = bar.locator(':scope > div');
    await stage.getByText('S급', { exact: true }).waitFor();
    // 실제 카드 애니메이션과 별개로 진행자의 시계만 앞당긴다.
    await page.clock.fastForward(4500);
    assert.equal(await bar.getAttribute('aria-valuenow'), '9');
    assert.equal(await fill.evaluate((node) => node.getAnimations().length), 0);
    assert.equal((await fill.boundingBox())!.width, (await bar.boundingBox())!.width);
    await stage.waitFor({ state: 'detached' });
    assert.equal(await bar.getAttribute('aria-valuenow'), '9');
    assert.ok(await fill.evaluate((node) => node.getAnimations().length > 0));
    await page.clock.fastForward(1300);
    assert.equal(await bar.getAttribute('aria-valuenow'), '8');
    await page.clock.fastForward(8000);
    assert.equal(await bar.getAttribute('aria-valuenow'), '0');
    assert.deepEqual(f.errors, []);
});

test('카피바라 호명은 온천에서 선수 카드를 공개하고 첫 입력에 즉시 입찰로 넘어간다', async (t) => {
    const f = await createBrowserFixture(t, { width: 390, userId: HTTP_IDS.manager });
    const a = await prepareHttpAuctionFixture(f);
    await linkAuctionNames(f.db, a.people, 'capybara');
    assertAction(await a.setup(), 200);
    assertAction(await a.action('start'), 200);
    const { page } = f;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(f.url + a.path, { waitUntil: 'networkidle' });
    const next = page.getByRole('button', { name: '다음 후보' });
    await next.click();
    const card = page.locator('[data-tier="capybara"]');
    const cutaway = card.locator('[popover]:popover-open');
    await cutaway.waitFor();
    assert.equal(await cutaway.locator('canvas').count(), 2);
    assert.doesNotMatch(await cutaway.innerText(), /S급|아삭|쩝/);
    const duration = await cutaway.evaluate((screen) => {
        const clock = screen.getAnimations()[0]!;
        for (const animation of screen.getAnimations({ subtree: true })) animation.currentTime = 3200;
        return clock.effect!.getTiming().duration;
    });
    assert.equal(duration, 5000);
    assert.equal(
        await cutaway.locator('strong').innerText(),
        await card.locator('[data-player-name]').innerText()
    );
    assert.equal(await card.getByRole('progressbar').getAttribute('aria-valuenow'), '9');
    await assertNoOverflow(page, '카피바라 호명');
    const input = page.getByRole('textbox', { name: '1팀 입찰가', exact: true });
    await input.pressSequentially('25');
    await cutaway.waitFor({ state: 'detached' });
    assert.equal(await input.inputValue(), '25');
    await card.getByText('9초', { exact: true }).waitFor();
    const pass = page.getByRole('button', { name: '유찰', exact: true });
    await pass.click();
    await card.waitFor({ state: 'detached' });
    await next.click();
    await cutaway.waitFor();
    await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await page.keyboard.press('Escape');
    await cutaway.waitFor({ state: 'detached', timeout: 1000 });
    await card.getByText('9초', { exact: true }).waitFor();
    await pass.click();
    await card.waitFor({ state: 'detached' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await next.click();
    await card.waitFor();
    assert.equal(await card.locator('[popover]').count(), 0);
    await card.getByText('8초', { exact: true }).waitFor();
    assert.deepEqual(f.errors, []);
});

for (const { motion, title, vow } of [
    { motion: 'monkey-king', title: '원숭이의 왕', vow: '하늘도 나를 막을 수 없다.' },
    { motion: 'diamond-king', title: '다이아의 왕', vow: '추락이 아니다. 강림이다.' },
    { motion: 'woody', title: '우디', vow: '흔들릴 뿐, 물러서진 않는다.' },
    { motion: 'mejend', title: '메전드', vow: '메소로 주문좀 하겠습니다' }
] as const) {
    test(`${title} 연출은 호명된 선수를 공개하고 종료 후 9초부터 입찰 시간을 센다`, async (t) => {
        const f = await createBrowserFixture(t, { width: 1280, userId: HTTP_IDS.manager });
        const a = await prepareHttpAuctionFixture(f);
        await linkAuctionNames(f.db, a.people, motion);
        assertAction(await a.setup(), 200);
        assertAction(await a.action('start'), 200);
        const { page } = f;
        await page.setViewportSize({ width: 1280, height: 720 });
        await page.goto(f.url + a.path, { waitUntil: 'networkidle' });
        const next = page.getByRole('button', { name: '다음 후보' });
        const card = page.locator(`[data-tier="${motion}"]`);
        const stage = card.locator('[popover]:popover-open');
        await next.click();
        await stage.waitFor();
        assert.deepEqual(await stage.boundingBox(), { x: 0, y: 0, ...page.viewportSize() });
        const seconds = motion === 'mejend' ? 8 : 5;
        assert.equal(
            await stage.evaluate((node) => node.getAnimations()[0]!.effect!.getTiming().duration),
            seconds * 1000
        );
        await stage.locator('strong').waitFor();
        assert.equal(
            await stage.locator('strong').innerText(),
            await card.locator('[data-player-name]').innerText()
        );
        assert.equal(await stage.getByText(title, { exact: true }).count(), 1);
        assert.equal(await stage.getByText(vow, { exact: true }).count(), 1);
        const video = stage.locator('video');
        assert.ok(await video.evaluate((v: HTMLVideoElement) => v.muted && !v.paused && v.videoWidth > 0));
        const name = stage.locator('strong');
        // checkVisibility는 최상위 레이어 밖에서 숨긴 매물까지 검사하므로 팝오버 안의 불투명도만 비교한다.
        const opacity = (selector: string) =>
            stage.locator(selector).evaluate((el) => getComputedStyle(el).opacity);
        assert.equal(await opacity('.featured'), '0');
        assert.equal(await video.evaluate((el: HTMLVideoElement) => el.duration), seconds);
        if (motion === 'mejend') {
            await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) >= 5);
            assert.equal(await opacity('.featured'), '0');
            assert.equal(await card.getByRole('progressbar').getAttribute('aria-valuenow'), '9');
        }
        await page.waitForFunction(
            (time) => (document.querySelector('video')?.currentTime ?? 0) >= time,
            seconds - 1
        );
        assert.equal(await opacity('.featured'), '1');
        assert.equal(await opacity('.caption'), '1');
        assert.ok((await name.boundingBox())!.x > page.viewportSize()!.width / 2);
        await card.getByText('9초', { exact: true }).waitFor();
        await stage.waitFor({ state: 'detached' });
        assert.equal(await card.getByText(title, { exact: true }).count(), 0);
        assert.equal(await card.getByText(vow, { exact: true }).count(), 0);
        await card.getByText('8초', { exact: true }).waitFor();
        await page.getByRole('button', { name: '유찰', exact: true }).click();
        await card.waitFor({ state: 'detached' });
        await page.setViewportSize({ width: 390, height: 844 });
        await next.click();
        await stage.waitFor();
        await assertNoOverflow(page, `${title} 호명`);
        if (motion === 'woody' || motion === 'mejend') {
            const reveal = await stage.evaluate(
                (node, times) => {
                    const animations = node.getAnimations({ subtree: true });
                    for (const animation of animations) animation.pause();
                    return times.map((time) => {
                        for (const animation of animations) animation.currentTime = time;
                        return ['.featured', '.portrait', '.caption'].map(
                            (selector) => getComputedStyle(node.querySelector(selector)!).opacity !== '0'
                        );
                    });
                },
                motion === 'woody' ? [3400, 3600, 4000] : [6500, 7000]
            );
            assert.deepEqual(reveal, [
                ...(motion === 'woody' ? [[true, false, false]] : []),
                [true, true, false],
                [true, true, true]
            ]);
            assert.ok((await name.boundingBox())!.y > page.viewportSize()!.height / 2);
        }
        await page.keyboard.press('Escape');
        await stage.waitFor({ state: 'detached', timeout: 1000 });
        await card.getByText('9초', { exact: true }).waitFor();
        await page.getByRole('button', { name: '유찰', exact: true }).click();
        await card.waitFor({ state: 'detached' });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await next.click();
        await card.waitFor();
        assert.equal(await card.locator('[popover]').count(), 0);
        assert.deepEqual(f.errors, []);
    });

    test(`${title} 영상을 불러오지 못하면 매물과 입찰 시간을 바로 표시한다`, async (t) => {
        const f = await createBrowserFixture(t, { width: 1280, userId: HTTP_IDS.manager });
        const a = await prepareHttpAuctionFixture(f);
        await linkAuctionNames(f.db, a.people, motion);
        assertAction(await a.setup(), 200);
        assertAction(await a.action('start'), 200);
        const { page } = f;
        await page.goto(f.url + a.path, { waitUntil: 'networkidle' });
        await page.route('**/*.mp4', (route) => route.abort());
        const failed = page.waitForEvent('requestfailed', (request) => request.url().endsWith('.mp4'));
        await page.getByRole('button', { name: '다음 후보' }).click();
        await failed;
        const card = page.locator(`[data-tier="${motion}"]`);
        await card.getByText('8초', { exact: true }).waitFor({ timeout: 4000 });
        assert.equal(await card.locator('[popover]').count(), 0);
        const name = card.locator('[data-player-name]');
        assert.ok(await name.evaluate((el) => el.checkVisibility({ opacityProperty: true })));
        assert.deepEqual(f.errors, []);
    });
}

test('관전 중 전설부터 전체 화면을 쓰고 가격 등급명은 숨기며 동작 줄이기에서는 연출을 생략한다', async (t) => {
    const f = await createBrowserFixture(t, { width: 1440 });
    const a = await prepareHttpAuctionFixture(f);
    assertAction(await a.setup(), 200);
    assertAction(await a.action('start'), 200);
    const { page } = f;
    let average = 400;
    let assignedMotion: string | null = null;
    await page.route('**/auction/live', async (route) => {
        const response = await route.fetch({
            headers: { ...route.request().headers(), 'x-forwarded-proto': 'https' }
        });
        const data = await response.json();
        data.auction.openPriceHistory = { average, count: 1 };
        data.auction.openMotion = assignedMotion;
        await route.fulfill({ response, json: data });
    });
    await page.goto(f.url + a.path, { waitUntil: 'networkidle' });
    const refresh = page.getByRole('button', { name: '새로고침', exact: true });
    const scene = page.locator('[data-staging] canvas:not([popover])');
    const screen = page.locator('[data-staging] canvas[popover]');
    const entrance = () =>
        page.locator('[data-staging] .pass').evaluate((card) => {
            const effect = card.getAnimations()[0]!.effect as KeyframeEffect;
            const first = effect.getKeyframes()[0]!;
            return { duration: effect.getTiming().duration, transform: String(first.transform) };
        });
    const gradeNames = /일반|고급|희귀|레어|에픽|전설|울트라|S급/;
    assertAction(await a.action('draw'), 200);
    await refresh.click();
    await page.locator('[data-tier="ultra"]').waitFor();
    await scene.waitFor();
    const strike = await entrance();
    assert.equal(strike.duration, 4400);
    assert.match(strike.transform, /translateY\(-/);
    assert.doesNotMatch(await page.locator('[data-lot-card]').innerText(), gradeNames);
    assert.deepEqual(await screen.boundingBox(), { x: 0, y: 0, ...page.viewportSize() });
    assert.equal(await screen.evaluate((node) => getComputedStyle(node).pointerEvents), 'none');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await scene.waitFor({ state: 'detached' });
    assert.equal(await screen.count(), 0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.getByRole('button', { name: '상세 보기' }).click();
    await page.getByRole('button', { name: '상세 접기' }).click();
    await page.getByRole('button', { name: '상세 보기' }).waitFor();
    assert.equal(await scene.count(), 0);

    assertAction(await a.action('revert'), 200);
    await refresh.click();
    await page.getByText('후보 대기', { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assignedMotion = 's-class';
    assertAction(await a.action('draw'), 200);
    await refresh.click();
    const mirror = page.locator('[data-tier="s-class"]');
    await mirror.waitFor();
    await screen.waitFor();
    assert.equal(await screen.count(), 1);
    const title = mirror.getByText('S급', { exact: true });
    await title.waitFor();
    const bounds = await title.boundingBox();
    assert.ok(bounds && Math.abs(bounds.x + bounds.width / 2 - 195) < 1);
    assert.ok(Math.abs(bounds.y + bounds.height / 2 - 422) < 1);
    await assertNoOverflow(page, '역할 전용 연출');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await screen.waitFor({ state: 'detached' });
    assert.equal(await mirror.count(), 1);
    assert.doesNotMatch(await mirror.innerText(), gradeNames);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assertAction(await a.action('revert'), 200);
    await refresh.click();
    await page.getByText('후보 대기', { exact: true }).waitFor();
    assignedMotion = null;
    average = 225;
    assertAction(await a.action('draw'), 200);
    await refresh.click();
    await page.locator('[data-tier="epic"]').waitFor();
    await scene.waitFor();
    assert.equal(await screen.count(), 0);
    assert.doesNotMatch(await page.locator('[data-lot-card]').innerText(), gradeNames);
    assertAction(await a.action('revert'), 200);
    await refresh.click();
    await page.getByText('후보 대기', { exact: true }).waitFor();
    average = 300;
    assertAction(await a.action('draw'), 200);
    await refresh.click();
    await page.locator('[data-tier="legendary"]').waitFor();
    await screen.waitFor();
    const gates = await entrance();
    assert.equal(gates.duration, 3200);
    assert.match(gates.transform, /^scale\(0\./);
    await page.getByRole('button', { name: '상세 보기' }).click();
    await screen.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: '상세 접기' }).waitFor();
    assertAction(await a.action('revert'), 200);
    await refresh.click();
    await page.getByText('후보 대기', { exact: true }).waitFor();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assertAction(await a.action('draw'), 200);
    await refresh.click();
    await page.locator('[data-tier="legendary"]').waitFor();
    assert.equal(await scene.count(), 0);
    assert.equal(await screen.count(), 0);
    assert.doesNotMatch(await page.locator('[data-lot-card]').innerText(), gradeNames);
    await assertNoOverflow(page, '호명 카드');
    assert.deepEqual(f.errors, []);
});

test('공개 후보 상세는 프로필이 사라져도 낙찰가와 빈 이력을 표시한다', { timeout: 60_000 }, async (t) => {
    const f = await createBrowserFixture(t, { width: 390 });
    const draw = async () => {
        const auction = await prepareHttpAuctionFixture(f);
        assertAction(await auction.setup(), 200);
        assertAction(await auction.action('start'), 200);
        assertAction(await auction.action('draw'), 200);
        const [lot] = await f.db
            .select()
            .from(schema.auctionLots)
            .where(eq(schema.auctionLots.status, 'open'));
        assert.ok(lot);
        await f.db
            .update(schema.scrimParticipants)
            .set({ userId: HTTP_IDS.member })
            .where(eq(schema.scrimParticipants.id, lot.scrimParticipantId));
        return { auction, lot };
    };
    const past = await draw();
    const { teams, people, action } = past.auction;
    assertAction(await action('award', { lotId: past.lot.id, teamId: teams[0]!.id, price: '35' }), 200);
    const remaining = people.slice(2).filter((person) => person.id !== past.lot.scrimParticipantId);
    for (const [index, person] of remaining.entries()) {
        const team = teams[index < 3 ? 0 : 1]!;
        assertAction(await action('assign', { participantId: person.id, teamId: team.id }), 200);
    }

    const { auction, lot } = await draw();
    const { page } = f;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(f.url + auction.path, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '자동 갱신 끄기', exact: true }).click();
    const refresh = page.getByRole('button', { name: '새로고침', exact: true });
    const show = page.getByRole('button', { name: '상세 보기', exact: true });
    const hide = page.getByRole('button', { name: '상세 접기', exact: true });
    const detail = page.getByRole('region', { name: '후보 전적 상세', exact: true });
    const mmr = detail.getByRole('heading', { name: '포지션별 MMR', exact: true });
    const card = page.getByRole('group', { name: /^현재 매물 / });
    const frontHeight = await card.evaluate((node) => node.clientHeight);
    await show.press('Enter');
    await mmr.waitFor();
    await f.db.update(schema.scrims).set({ mmrSeasonId: null }).where(eq(schema.scrims.id, auction.scrim.id));
    await refresh.click();
    await mmr.waitFor({ state: 'hidden' });
    await detail.getByText('35P', { exact: true }).waitFor();
    await detail.getByText('(1회)', { exact: true }).waitFor();
    assert.equal(await hide.getAttribute('aria-expanded'), 'true');
    assert.equal(await card.evaluate((node) => node.clientHeight), frontHeight);
    await capture(page, 'guest-price-without-profile-mobile');

    await hide.press('Enter');
    await show.waitFor();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await f.db
        .update(schema.scrimParticipants)
        .set({ userId: null })
        .where(eq(schema.scrimParticipants.id, lot.scrimParticipantId));
    const refreshed = page.waitForResponse((response) => response.url().endsWith('/auction/live'));
    await refresh.click();
    assert.equal((await refreshed).status(), 200);
    await show.press('Enter');
    await detail.getByText('유상 낙찰 기록 없음', { exact: true }).waitFor();
    assert.equal(await detail.getByRole('heading').count(), 0);
    await capture(page, 'guest-no-price-without-profile-desktop');
    await hide.press('Enter');
    await show.waitFor();
    assert.deepEqual(f.errors, []);
});

test(
    '390px 공개 경매는 자동 갱신·실패 복구·일시 중지와 페이지 이탈을 읽기 전용으로 처리한다',
    { timeout: 90_000 },
    async (t) => {
        const f = await createBrowserFixture(t, { width: 390 });
        await f.page.setViewportSize({ width: 390, height: 844 });
        const a = await prepareHttpAuctionFixture(f);
        await linkAuctionNames(f.db, a.people);
        await f.page.clock.install();
        let requests = 0;
        let posts = 0;
        let failNext = false;
        let hold: Promise<void> | null = null;
        let release: (() => void) | undefined;
        f.page.on('request', (request) => {
            if (request.method() === 'POST') posts++;
            if (request.url().endsWith('/auction/live')) requests++;
        });
        await f.context.route('**/auction/live', async (route) => {
            if (hold) await hold;
            if (failNext) {
                failNext = false;
                await route.fulfill({
                    status: 503,
                    contentType: 'application/json',
                    body: '{"message":"fixture unavailable"}'
                });
            } else {
                // 의도적으로 중단한 지연 응답은 브라우저가 이미 취소했을 수 있다.
                await route.fallback().catch(() => {});
            }
        });
        const poll = async (milliseconds: number, status = 200) => {
            const response = f.page.waitForResponse((reply) => reply.url().endsWith('/auction/live'));
            await f.page.clock.fastForward(milliseconds);
            assert.equal((await response).status(), status);
        };
        await f.page.goto(f.url + a.path);
        await f.page.getByRole('button', { name: '새로고침', exact: true }).waitFor();
        assert.equal(await f.page.getByRole('button', { name: '경매 시작', exact: true }).count(), 0);
        assert.equal(await f.page.getByRole('button', { name: '핀볼 추첨', exact: true }).count(), 0);
        assertAction(await a.setup(), 200);
        assertAction(await a.action('start'), 200);
        assertAction(await a.action('draw'), 200);
        const [lot] = await f.db
            .select()
            .from(schema.auctionLots)
            .where(eq(schema.auctionLots.status, 'open'));
        const person = a.people.find((entry) => entry.id === lot!.scrimParticipantId)!;
        await poll(5_100);
        await f.page.getByRole('group', { name: '현재 매물 ' + person.displayName, exact: true }).waitFor();
        assertAction(await a.action('award', { lotId: lot!.id, teamId: a.teams[0]!.id, price: '15' }), 200);
        await poll(5_100);
        await f.page.getByText(/^85P\s*남음$/).waitFor();
        await capture(f.page, 'guest-snapshot-mobile-primary');
        failNext = true;
        await poll(5_100, 503);
        const error = f.page
            .getByRole('status')
            .filter({ hasText: '마지막으로 확인한 내용을 표시하고 있어요.' });
        await error.waitFor();
        assert.equal(await f.page.getByText(/^85P\s*남음$/).count(), 1);
        await capture(f.page, 'guest-error-mobile-primary');
        const failedCount = requests;
        await f.page.clock.fastForward(5_000);
        assert.equal(requests, failedCount);
        await poll(5_100);
        await error.waitFor({ state: 'hidden' });

        // 수동 조회가 끝없이 지연돼도 제한 시간 뒤 조작과 다음 자동 재시도를 복구한다.
        hold = new Promise<void>((resolve) => {
            release = resolve;
        });
        const stalled = f.page.waitForRequest((request) => request.url().endsWith('/auction/live'));
        const manualRefresh = f.page.getByRole('button', { name: '새로고침', exact: true });
        await manualRefresh.click();
        await stalled;
        assert.equal(await manualRefresh.isDisabled(), true);
        const stalledCount = requests;
        await f.page.clock.runFor(15_100);
        await error.waitFor();
        assert.equal(await manualRefresh.isEnabled(), true);
        assert.equal(requests, stalledCount);
        assert.equal(await f.page.getByText(/^85P\s*남음$/).count(), 1);
        hold = null;
        release!();
        await poll(10_100);
        await error.waitFor({ state: 'hidden' });

        hold = new Promise<void>((resolve) => {
            release = resolve;
        });
        const held = f.page.waitForRequest((request) => request.url().endsWith('/auction/live'));
        await f.page.clock.fastForward(5_100);
        await held;
        const heldCount = requests;
        await f.page.clock.fastForward(14_000);
        assert.equal(requests, heldCount);
        await f.page.getByRole('button', { name: '자동 갱신 끄기', exact: true }).click();
        hold = null;
        release!();
        await f.page.getByRole('button', { name: '자동 갱신 켜기', exact: true }).waitFor();
        await f.page.clock.fastForward(30_000);
        assert.equal(requests, heldCount);
        const manual = f.page.waitForResponse((reply) => reply.url().endsWith('/auction/live'));
        await f.page.getByRole('button', { name: '새로고침', exact: true }).click();
        assert.equal((await manual).status(), 200);
        const resumed = f.page.waitForResponse((reply) => reply.url().endsWith('/auction/live'));
        await f.page.getByRole('button', { name: '자동 갱신 켜기', exact: true }).press('Space');
        assert.equal((await resumed).status(), 200);

        await f.page.evaluate(() => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
            document.dispatchEvent(new Event('visibilitychange'));
        });
        const hiddenCount = requests;
        await f.page.clock.fastForward(30_000);
        assert.equal(requests, hiddenCount);
        const visible = f.page.waitForResponse((reply) => reply.url().endsWith('/auction/live'));
        await f.page.evaluate(() => {
            Reflect.deleteProperty(document, 'visibilityState');
            document.dispatchEvent(new Event('visibilitychange'));
        });
        assert.equal((await visible).status(), 200);
        await f.context.setOffline(true);
        const offlineCount = requests;
        await f.page.clock.fastForward(30_000);
        assert.equal(requests, offlineCount);
        const online = f.page.waitForResponse((reply) => reply.url().endsWith('/auction/live'));
        await f.context.setOffline(false);
        assert.equal((await online).status(), 200);

        await f.page.evaluate(() => localStorage.setItem('theme-mode', 'dark'));
        await f.page.reload();
        await f.page.getByText(/^85P\s*남음$/).waitFor();
        assert.equal(await f.page.evaluate(() => document.documentElement.dataset.mode), 'dark');
        await capture(f.page, 'guest-snapshot-mobile-dark');
        hold = new Promise<void>((resolve) => {
            release = resolve;
        });
        const leaving = f.page.waitForRequest((request) => request.url().endsWith('/auction/live'));
        await f.page.clock.fastForward(5_100);
        await leaving;
        await f.page.getByRole('link', { name: '문서', exact: true }).click();
        await f.page.waitForURL('**/docs');
        hold = null;
        release!();
        const leftCount = requests;
        await f.page.clock.fastForward(30_000);
        assert.equal(requests, leftCount);
        assert.equal(posts, 0);
        assert.equal(await f.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        assert.deepEqual(f.errors, []);
    }
);

test('3D 팀장 핀볼은 효과음과 BGM을 따로 기억하고 건너뛰면 재생을 끝낸다', { timeout: 45_000 }, async (t) => {
    const f = await createBrowserFixture(t, { width: 390, userId: HTTP_IDS.manager });
    const a = await prepareHttpAuctionFixture(f);
    await linkAuctionNames(f.db, a.people);
    const { page } = f;
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const files: string[] = [];
    page.on('request', (request) => {
        const extension = new URL(request.url()).pathname.match(/\.(mp3|wav)$/)?.[1];
        if (extension) files.push(extension);
    });
    await page.goto(f.url + a.path, { waitUntil: 'networkidle' });
    const trigger = page.getByRole('button', { name: '핀볼 추첨', exact: true });
    const dialog = page.getByRole('dialog', { name: '팀장 핀볼 추첨' });
    const effects = dialog.getByRole('switch', { name: '효과음' });
    const music = dialog.getByRole('switch', { name: 'BGM' });
    await trigger.click();
    await music.press('Space');
    await page.reload({ waitUntil: 'networkidle' });
    await trigger.click();
    assert.equal(await music.isChecked(), false);
    assert.equal(await effects.isChecked(), true);
    assert.deepEqual(files, []);

    // 실제 디코딩과 재생은 유지하고 시작한 소스와 오디오 컨텍스트만 관찰한다.
    const playback = await page.evaluateHandle(() => {
        const sources: AudioBufferSourceNode[] = [];
        const original = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function (...args) {
            original.apply(this, args);
            sources.push(this);
        };
        return sources;
    });
    await dialog.getByRole('button', { name: '추첨 시작' }).click();
    await page.waitForFunction((sources) => sources.some((s) => !s.loop), playback);
    assert.deepEqual(files, ['wav']);
    await effects.click();
    await music.click();
    await page.waitForFunction((sources) => sources.some((s) => s.loop && s.loopStart > 0), playback);
    assert.deepEqual(files, ['wav', 'mp3']);
    await capture(page, '3d-audio-mobile');
    await dialog.getByRole('button', { name: '결과 바로 보기' }).click();
    await dialog.getByRole('button', { name: '팀장 배정' }).waitFor();
    await page.waitForFunction((sources) => sources.every((s) => s.context.state === 'closed'), playback);
    await dialog.getByRole('button', { name: '다시 추첨' }).click();
    assert.equal(await effects.isChecked(), false);
    assert.equal(await music.isChecked(), true);
    await dialog.getByRole('combobox', { name: '경기장' }).selectOption('2D');
    assert.equal(await dialog.getByRole('switch').count(), 0);
    assert.deepEqual(f.errors, []);
});

test(
    '3D 팀장 핀볼은 같은 추첨을 개별 추적·평면 중계·건너뛰기에서도 일관되게 배정한다',
    { timeout: 90_000 },
    async (t) => {
        const f = await createBrowserFixture(t, { width: 1280, userId: HTTP_IDS.manager });
        const a = await prepareHttpAuctionFixture(f, 4);
        await linkAuctionNames(f.db, a.people);
        const { page } = f;
        // 유체화로 싱크홀을 막은 뒤 다른 구슬이 같은 함정에 빠지는 경기다.
        const seed = 4158848036;
        await page.setViewportSize({ width: 1280, height: 720 });
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const workers: string[] = [];
        page.on('worker', (w) => workers.push(w.url()));
        await page.goto(f.url + a.path, { waitUntil: 'networkidle' });
        assert.equal(workers.length, 0);
        await page.clock.install({ time: new Date('2030-01-02T12:00:00Z') });
        await page.clock.pauseAt(new Date('2030-01-02T12:00:01Z'));
        await page.evaluate((seed) => {
            const original = crypto.getRandomValues.bind(crypto);
            crypto.getRandomValues = (array) => {
                if (array instanceof Uint32Array && array.length === 1) {
                    array[0] = seed;
                    return array;
                }
                return original(array);
            };
        }, seed);
        const trigger = page.getByRole('button', { name: '핀볼 추첨', exact: true });
        const dialog = page.getByRole('dialog', { name: '팀장 핀볼 추첨' });
        const start = dialog.getByRole('button', { name: '추첨 시작' });
        const camera = dialog.getByRole('combobox', { name: '중계 카메라' });
        const apply = dialog.getByRole('button', { name: '팀장 배정' });
        const again = dialog.getByRole('button', { name: '다시 추첨' });
        const skip = dialog.getByRole('button', { name: '결과 바로 보기' });
        const result = dialog.getByRole('list', { name: '도착 순서' }).locator('strong');
        await trigger.press('Enter');
        await start.waitFor();
        await capture(page, '3d-exclude');
        assert.equal(await dialog.getByRole('combobox', { name: '경기장' }).inputValue(), '3D');
        await start.press('Enter');
        await dialog.getByText('출발선', { exact: true }).waitFor();
        assert.equal(workers.length, 1);
        const stage = dialog.locator('canvas').last();
        assert.ok((await stage.boundingBox())!.width >= 850);
        await capture(page, '3d-ready');
        const names = (await camera.getByRole('option').allTextContents())
            .slice(1)
            .map((text) => text.replace(/^\d+ · /, ''));
        assert.equal(names.length, 20);
        const { initPhysics, simulate } = await import('../../src/lib/features/scrims/pinball3d/physics.ts');
        await initPhysics();
        const race = simulate(names.length, seed);
        assert.equal(race.skill.kind, 'ghost');
        assert.equal(await dialog.getByText(/점멸·유체화·텔레포트/).count(), 1);
        const expected = race.order.slice(-4).map((id) => names[id]!);
        // 스킬과 접전 감속이 들어가도 물리 기록의 같은 장면을 검사한다.
        const { playback, RESPAWN } = await import('../../src/lib/features/scrims/pinball3d/replay.ts');
        const clock = playback(race, 4);
        let current = 0;
        async function advanceTo(time: number) {
            let ms = current;
            while (clock(Math.max(0, ms - 950) / 1000).time < time && ms < 70_000) ms += 10;
            assert.ok(ms > current && ms < 70_000);
            await page.clock.fastForward(ms - current);
            current = ms;
        }
        await advanceTo(2);
        await dialog.getByText('레이스 중', { exact: true }).waitFor();
        await capture(page, '3d-running');
        await advanceTo(7);
        await capture(page, '3d-jump');
        await advanceTo(10.35);
        await capture(page, '3d-bowl');
        await camera.selectOption({ index: race.order.at(-1)! + 1 });
        await advanceTo(12);
        await capture(page, '3d-follow');
        await camera.selectOption({ index: 0 });
        await page.setViewportSize({ width: 390, height: 844 });
        await advanceTo(14.9);
        assert.ok((await stage.boundingBox())!.width <= 390);
        assert.ok((await skip.boundingBox())!.y < 844);
        await capture(page, '3d-mobile');
        await advanceTo(race.skill.time - 0.04);
        await capture(page, '3d-skill-mobile');
        await page.setViewportSize({ width: 1280, height: 720 });
        await advanceTo(race.skill.time + 0.22);
        await capture(page, '3d-skill');
        const blocked = race.trapHits.find((hit) => hit.blocked)!;
        await advanceTo(blocked.time + 0.05);
        await capture(page, '3d-immune');
        const fall = race.trapHits.find(
            (hit) => hit.trap.kind === 'sinkhole' && !hit.blocked && hit.time > race.skill.time + 1
        )!;
        const [falling] = await camera.selectOption({ index: fall.id + 1 });
        await advanceTo(fall.time + RESPAWN + 0.2);
        assert.equal(await camera.inputValue(), falling);
        await capture(page, '3d-recovery');
        await camera.selectOption({ index: 0 });
        await advanceTo(race.finishes[race.order.at(-5)!]! - 0.06);
        await capture(page, '3d-finish');
        const canvas = dialog.locator('canvas').first();
        const lost = await canvas.evaluate((canvas) => {
            const ctx = (canvas as HTMLCanvasElement).getContext('webgl2');
            const extension = ctx?.getExtension('WEBGL_lose_context');
            extension?.loseContext();
            return !!extension;
        });
        if (lost) await dialog.getByRole('img', { name: /평면 중계/ }).waitFor();
        await page.clock.fastForward(210);
        await capture(page, '3d-flat');
        await page.clock.fastForward(40000);
        await apply.waitFor();
        assert.deepEqual(await result.allTextContents(), expected);
        assert.equal(await stage.count(), 0);
        assert.ok((await dialog.boundingBox())!.width < 600);
        await capture(page, '3d-result');
        await again.press('Enter');
        await start.press('Enter');
        await skip.press('Enter');
        await apply.waitFor();
        assert.deepEqual(await result.allTextContents(), expected);
        await again.press('Enter');
        // 처음부터 WebGL을 쓸 수 없어도 추첨은 같은 물리 기록으로 재생한다.
        await page.evaluate(() => {
            const canvas = HTMLCanvasElement.prototype;
            const original = canvas.getContext;
            canvas.getContext = new Proxy(original, {
                apply(fn, receiver, args) {
                    if (args[0] === 'webgl2') {
                        canvas.getContext = original;
                        return null;
                    }
                    return Reflect.apply(fn, receiver, args);
                }
            });
        });
        await start.press('Enter');
        await dialog.getByText('출발선', { exact: true }).waitFor();
        await dialog.getByRole('img', { name: /평면 중계/ }).waitFor();
        await camera.selectOption({ index: race.order[0]! + 1 });
        current = 0;
        await advanceTo(race.finishes[race.order[0]!]! + 0.15);
        assert.equal(await camera.inputValue(), '');
        await page.clock.fastForward(40000);
        await apply.waitFor();
        assert.deepEqual(await result.allTextContents(), expected);
        await again.press('Enter');
        const excluded = dialog.getByRole('checkbox').first();
        await excluded.press('Space');
        await page.evaluate(() => {
            // 작업자를 만들지 못하는 환경을 한 번 재현한 뒤 실제 생성자를 복원한다.
            const original = window.Worker;
            window.Worker = new Proxy(original, {
                construct() {
                    window.Worker = original;
                    throw new Error('작업자 초기화 불가');
                }
            });
        });
        await start.press('Enter');
        await dialog.getByRole('alert').waitFor();
        assert.ok(await excluded.isChecked());
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => (document.documentElement.dataset.mode = 'primary'));
        await capture(page, '3d-retry-mobile');
        await start.press('Enter');
        await dialog.getByText('출발선', { exact: true }).waitFor();
        assert.equal(await camera.getByRole('option').count(), 20);
        await capture(page, '3d-ready-mobile');
        await dialog.getByRole('button', { name: '닫기' }).press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        assert.ok(await trigger.evaluate((el) => el === document.activeElement));
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await trigger.press('Enter');
        await start.press('Enter');
        await apply.waitFor();
        assert.deepEqual(await result.allTextContents(), expected);
        await capture(page, '3d-result-mobile');
        await apply.press('Enter');
        for (const [i, team] of a.teams.entries())
            await page
                .getByRole('region', { name: team.name, exact: true })
                .getByText(expected[i]!, { exact: true })
                .waitFor();
        assert.deepEqual(f.errors, []);
    }
);
