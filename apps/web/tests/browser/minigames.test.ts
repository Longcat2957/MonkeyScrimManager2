import assert from 'node:assert/strict';
import test from 'node:test';
import type { Locator } from 'playwright';
import { HTTP_IDS } from '../api/support/http.ts';
import { createBrowserFixture } from './support/browser.ts';

async function paste(field: Locator, text: string) {
    await field.evaluate((input, text) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', text);
        // Firefox는 합성 이벤트의 생성자에 전달한 클립보드 내용을 비운다.
        const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', { value: clipboardData });
        input.dispatchEvent(event);
    }, text);
}

test('동전을 던지면 공중에서 양면이 보이고 표시한 결과로 착지한다', async (t) => {
    const { page, url } = await createBrowserFixture(t, { width: 1440 });
    await page.goto(`${url}/g/${HTTP_IDS.guild}`);
    await page.getByRole('button', { name: '미니게임', exact: true }).click();
    const game = page.getByRole('region', { name: '코인토스' });
    const face = game.locator('.coin');
    await game.getByRole('button', { name: '던지기', exact: true }).click();
    const visible = await face.evaluate((coin) => {
        const [flight] = coin.getAnimations();
        flight.pause();
        const duration = Number(flight.effect!.getTiming().duration);
        const faces = new Set<string>();
        for (let frame = 1; frame < 40; frame++) {
            flight.currentTime = (duration * frame) / 40;
            const { x, y, width, height } = coin.getBoundingClientRect();
            const side = document.elementFromPoint(x + width / 2, y + height / 2);
            if (side?.parentElement === coin) faces.add(side.textContent!.trim());
        }
        flight.finish();
        return [...faces].sort();
    });
    assert.deepEqual(visible, ['H', 'T']);
    await game.getByRole('button', { name: '다시 던지기' }).waitFor();
    const landed = await face.evaluate((coin) => {
        const { x, y, width, height } = coin.getBoundingClientRect();
        return document.elementFromPoint(x + width / 2, y + height / 2)?.textContent?.trim();
    });
    assert.ok(landed === 'H' || landed === 'T');
    assert.match((await game.getByRole('status').textContent())!, landed === 'H' ? /앞면/ : /뒷면/);
});

test('줄바꿈 명단을 붙여넣고 인원을 변경해도 입력과 한 판의 결과를 보존한다', async (t) => {
    const { page, url } = await createBrowserFixture(t, { width: 390 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`${url}/g/${HTTP_IDS.guild}`);
    await page.getByRole('button', { name: '메뉴', exact: true }).click();
    await page.getByRole('button', { name: '미니게임', exact: true }).click();
    await page.getByRole('button', { name: '사다리', exact: true }).click();
    const game = page.getByRole('region', { name: '사다리', exact: true });
    await game.getByLabel('참가 인원').selectOption('6');
    for (const side of ['참가자', '결과']) {
        const slots = await Promise.all(
            Array.from({ length: 6 }, (_, i) =>
                game.getByLabel(`${side} ${i + 1}`, { exact: true }).boundingBox()
            )
        );
        assert.ok(
            slots.every((slot, i) => slot && (i === 0 || slot.x >= slots[i - 1]!.x + slots[i - 1]!.width))
        );
    }
    await game.getByLabel('참가 인원').selectOption('3');
    const first = game.getByLabel('참가자 1', { exact: true });
    await paste(first, '철수\n영희\n민수\n지수');
    const size = game.getByLabel('참가 인원');
    assert.equal(await size.inputValue(), '4');
    await size.selectOption('2');
    await size.selectOption('4');
    const last = game.getByLabel('참가자 4', { exact: true });
    assert.equal(await last.inputValue(), '지수');
    await last.press('Enter');
    const prize = game.getByLabel('결과 1', { exact: true });
    assert.ok(await prize.evaluate((el) => el === document.activeElement));
    await prize.fill('블루');
    await game.getByRole('button', { name: '사다리 시작' }).click();
    await game.getByRole('button', { name: '지수' }).click();
    const result = await game.getByRole('status').innerText();
    await game.getByText('전체 결과 보기').click();
    const outcomes = await game.locator('dd').allTextContents();
    assert.deepEqual(outcomes.toSorted(), ['블루', '꽝', '꽝', '꽝'].toSorted());
    assert.equal(result, `지수의 결과: ${outcomes[3]}`);
    assert.equal(await game.locator('.checked').count(), 1);
    await game.getByRole('button', { name: '영희' }).click();
    assert.equal(await game.locator('.checked').count(), 2);
    assert.equal(await game.locator('.result-line.current dd').innerText(), outcomes[1]);
    assert.deepEqual(await game.locator('dd').allTextContents(), outcomes);
    await game.getByRole('button', { name: '다시 편집' }).click();
    assert.equal(await prize.inputValue(), '블루');
    assert.equal(await last.inputValue(), '지수');
});

test('룰렛은 명단을 한 번에 검증하며 긴 이름과 12칸에서도 당첨 행과 지침이 일치한다', async (t) => {
    const { page, url, errors } = await createBrowserFixture(t, { width: 390 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`${url}/g/${HTTP_IDS.guild}`);
    await page.getByRole('button', { name: '메뉴', exact: true }).click();
    await page.getByRole('button', { name: '미니게임', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '미니게임' });
    const tab = dialog.getByRole('button', { name: '룰렛', exact: true });
    await tab.click();
    const game = dialog.getByRole('region', { name: '룰렛', exact: true });
    const list = game.getByRole('list', { name: '룰렛 선택지' });
    const choices = list.getByRole('listitem');
    const field = game.getByRole('textbox');
    const wheel = game.locator('.wheel-box svg').first();
    const short = ['탑', '정글', '미드', '원딜', '서폿'];
    assert.deepEqual(await wheel.locator('text').allTextContents(), short);
    await list.getByText('탑', { exact: true }).click();
    assert.equal(await choices.count(), short.length);
    await paste(field, '너구리\tRaven\nraven');
    await game.getByRole('alert').waitFor();
    assert.equal(await choices.count(), 5);
    await paste(field, '가\n나\n다\n라\n마\n바\n사\n아');
    assert.match(await game.getByRole('alert').innerText(), /7개/);
    assert.equal(await choices.count(), 5);
    const extra = ['너구리', 'Raven', '이름이조금긴참가자', '해피', '나무', '여름', '신입'];
    await paste(field, extra.join('\r\n'));
    assert.equal(await choices.count(), 12);
    assert.equal(await field.isDisabled(), true);
    assert.equal(await game.getByRole('alert').count(), 0);
    const spin = game.getByRole('button', { name: '돌리기', exact: true });
    const bottom = await dialog.evaluate((d) => d.getBoundingClientRect().bottom);
    assert.ok(await spin.evaluate((b, bottom) => b.getBoundingClientRect().bottom <= bottom, bottom));
    assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth));
    await spin.press('Enter');
    const result = await game.getByRole('status').innerText();
    const index = await wheel.locator('text').evaluateAll((labels) => {
        const points = labels.map((label) => label.getBoundingClientRect().y);
        return points.indexOf(Math.min(...points));
    });
    const winner = [...short, ...extra][index]!;
    assert.ok(result.includes(winner));
    assert.ok((await list.locator('.chosen').innerText()).includes(winner));
    await dialog.getByRole('button', { name: '코인토스', exact: true }).click();
    await tab.click();
    assert.equal(await game.getByRole('status').innerText(), result);
    await game.getByRole('button', { name: winner + ' 제거', exact: true }).click();
    assert.equal(await choices.count(), 11);
    assert.equal(await field.isEnabled(), true);
    assert.equal(await list.locator('.chosen').count(), 0);
    while ((await choices.count()) > 0) await choices.first().getByRole('button').click();
    assert.ok(await spin.isDisabled());
    assert.match(await game.getByRole('status').innerText(), /2개/);
    await paste(field, '블루\t레드');
    assert.ok(await spin.isEnabled());
    assert.deepEqual(errors, []);
});

test('키보드로 연속 추첨해도 포커스와 동전 집계가 유지되고 룰렛 글자는 바르게 멈춘다', async (t) => {
    const { page, url, errors } = await createBrowserFixture(t, { width: 1280 });
    await page.goto(`${url}/g/${HTTP_IDS.guild}`);
    const trigger = page.getByRole('button', { name: '미니게임', exact: true });
    await trigger.press('Enter');
    const game = page.getByRole('region', { name: '코인토스' });
    const again = game.getByRole('button', { name: '다시 던지기' });
    await game.getByRole('button', { name: '던지기', exact: true }).press('Enter');
    await again.waitFor();
    assert.ok(await again.evaluate((b) => b === document.activeElement));
    await page.keyboard.press('Enter');
    await again.waitFor();
    const counts = await game.locator('.score strong').allTextContents();
    assert.equal(
        counts.reduce((sum, count) => sum + Number.parseInt(count, 10), 0),
        2
    );
    await page.getByRole('button', { name: '룰렛', exact: true }).press('Enter');
    const wheel = page.getByRole('region', { name: '룰렛' });
    await wheel.getByRole('button', { name: '돌리기', exact: true }).press('Enter');
    assert.ok(await wheel.getByRole('textbox').isDisabled());
    assert.ok(await wheel.getByRole('button', { name: '탑 제거' }).isDisabled());
    await wheel.getByRole('button', { name: '다시 돌리기' }).waitFor();
    assert.ok(
        await wheel.locator('svg text').evaluateAll((labels) =>
            labels.every((l) => {
                const matrix = (l as SVGTextElement).getScreenCTM()!;
                return Math.abs(matrix.b) < 0.001 && matrix.a > 0;
            })
        )
    );
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: '미니게임' }).waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate((b) => b === document.activeElement));
    assert.deepEqual(errors, []);
});
