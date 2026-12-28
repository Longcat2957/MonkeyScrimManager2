import assert from 'node:assert/strict';
import test from 'node:test';
import { parseOptions, requests, scenes } from '../../studio/options.ts';
import { scoped } from '../../studio/environment.ts';

test('Studio 장면과 기기 조합은 미리 검증하고 중복 실행하지 않는다', () => {
    for (const scene of Object.keys(scenes)) assert.equal(parseOptions(['shot', scene]).scene, scene);
    const batch = requests([
        'shot',
        'admin-members,admin-motion-menu,admin-members',
        '--device',
        'mobile,mobile,1280x720',
        '--theme',
        'both'
    ]);
    assert.deepEqual(
        batch.map((o) => o.scene),
        ['admin-members', 'admin-motion-menu']
    );
    assert.deepEqual(
        batch[0]!.views.map(({ width, height, theme }) => [width, height, theme]),
        [
            [390, 844, 'light'],
            [390, 844, 'dark'],
            [1280, 720, 'light'],
            [1280, 720, 'dark']
        ]
    );
    assert.throws(() => requests(['shot', 'admin-members,typo']));
});

test('Studio 기본 검사는 두 기기와 두 테마, 전체 검사는 셸 경계 양쪽을 포함한다', () => {
    const quick = parseOptions(['check', 'admin-motion']);
    assert.deepEqual(
        quick.views.map((v) => [v.width, v.theme]),
        [
            [1440, 'light'],
            [1440, 'dark'],
            [390, 'light'],
            [390, 'dark']
        ]
    );
    const widths = (scene: string) =>
        parseOptions(['check', scene, '--profile', 'full', '--theme', 'dark']).views.map((v) => v.width);
    assert.deepEqual(widths('home'), [1440, 390, 320, 360, 1280, 767, 768]);
    assert.deepEqual(widths('docs'), widths('home'));
    assert.deepEqual(widths('pinball-20'), [1440, 390, 320, 360, 1280, 1023, 1024]);
});

test('이용 안내 촬영은 장면별 역할과 PC 화면 크기를 고정한다', () => {
    const guide = parseOptions(['guide', '--docker', '--reuse-build']);
    assert.equal(guide.command, 'guide');
    assert.ok(guide.docker && guide.reuse);
    assert.throws(() => parseOptions(['guide', 'docs']));
    assert.throws(() => parseOptions(['guide', '--role', 'visitor']));
    assert.throws(() => parseOptions(['guide', '--device', 'mobile']));
});

test('Studio는 외부 주소·임의 역할·서로 맞지 않는 촬영 조건을 거부한다', () => {
    for (const args of [
        ['open', 'https://example.org'],
        ['open', 'home', '--url', 'https://example.org'],
        ['shot', 'admin-members', '--role', 'root'],
        ['shot', 'admin-motion-menu', '--role', 'serviceAdmin'],
        ['shot', 'pinball-20', '--seed', '4294967296'],
        ['shot', 'pinball-10', '--seed', ''],
        ['shot', 'home', '--stage', 'ready'],
        ['shot', 'home', '--region', 'main', '--full-page'],
        ['video', 'home', '--audio'],
        ['video', 'pinball-10', '--duration', '1'],
        ['video', 'pinball-10', '--theme', 'both'],
        ['open', 'home', '--device', 'desktop,mobile'],
        ['check', 'bracket', '--profile', 'recovery'],
        ['doctor', '--role', 'visitor']
    ])
        assert.throws(() => parseOptions(args), args.join(' '));
});

test('Studio는 작업과 정리가 모두 실패해도 남은 자원을 역순으로 정리하고 원인을 보존한다', async () => {
    const closed: string[] = [];
    const task = new Error('작업 실패');
    const cleanup = new Error('정리 실패');
    await assert.rejects(
        scoped(async (scope) => {
            scope.after(async () => {
                closed.push('DB');
            });
            scope.after(async () => {
                closed.push('앱');
                throw cleanup;
            });
            scope.after(async () => {
                closed.push('브라우저');
            });
            throw task;
        }),
        (error) => {
            assert.ok(error instanceof AggregateError);
            assert.deepEqual(error.errors, [task, cleanup]);
            return true;
        }
    );
    assert.deepEqual(closed, ['브라우저', '앱', 'DB']);
});
