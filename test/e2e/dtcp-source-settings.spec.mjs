import { expect, expectNoPageOverflow, test } from './fixtures.mjs';

const route = '/api/settings/system/dtcp-source';
const available = {
    deviceAuthentication: [{ profileRef: 'test-auth', mode: 'shared' }],
    protectedOutput: [{ profileRef: 'test-output', mode: 'individual' }],
};
const auth = { id: 1, name: 'test-admin', role: 'admin' };
const fixture = (selection, options = available, hasUnavailableSelection = false) => ({
    enabled: false,
    sourceStatus: 'unavailable',
    selection,
    options,
    hasUnavailableSelection,
});
const blank = { deviceAuthentication: null, protectedOutput: null };

const open = async (page, mockApi, enabled = true, downloadShareEnabled = false) => {
    mockApi.set('GET /api/auth', {
        json: { enabled, initialized: true, user: enabled ? auth : null, allowAnonymous: false, downloadShareEnabled },
    });
    for (const [path, json] of [
        ['/api/auth/users', [auth]],
        ['/api/settings/system', {}],
        ['/api/settings/system/syobocal/channels', []],
        ['/api/settings/system/syobocal/titles', { workCount: 0, titleCount: 0, lastSyncAt: null }],
        ['/api/settings/system/annict/works', { workCount: 0, linkedToSyobocalCount: 0 }],
        ['/api/settings/system/history', []],
        ['/api/settings/system/notifications/failures', []],
        ['/api/videos/metadata', { total: 0, analyzed: 0, unanalyzed: 0 }],
        ['/api/videos/tsinfo', { total: 0, analyzed: 0, unanalyzed: 0 }],
        ['/api/videos/analyze', { status: 'idle' }],
        ['/api/dtcp/credentials', []],
    ])
        mockApi.set('GET ' + path, { json });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/#/settings/system');
    await page.getByRole('tab', { name: 'DLNA / DTCP-IP' }).click();
    return page.getByTestId('dtcp-source-profile-settings');
};

test('管理者が320px画面で用途ごとに登録済み参照を選択・保存・再表示できる', async ({ page, mockApi }) => {
    const selected = {
        deviceAuthentication: available.deviceAuthentication[0],
        protectedOutput: available.protectedOutput[0],
    };
    mockApi.set('GET ' + route, { json: fixture(blank) });
    mockApi.set('PUT ' + route, { json: fixture(selected) });
    const write = [];
    page.on('request', request => {
        if (request.method() === 'PUT' && new URL(request.url()).pathname === route) write.push(request.postDataJSON());
    });
    const section = await open(page, mockApi);
    await section.getByRole('combobox', { name: '機器認証用プロファイル' }).selectOption('shared/test-auth');
    await section.getByRole('combobox', { name: '保護送出用プロファイル' }).selectOption('individual/test-output');
    const save = section.getByRole('button', { name: '参照を保存' });
    await save.click();
    await expect(section.getByText('参照を保存しました。保護送出は無効のままです。')).toBeVisible();
    expect(write).toEqual([selected]);
    await expectNoPageOverflow(page);
    mockApi.set('GET ' + route, { json: fixture(selected) });
    await page.reload();
    await page.getByRole('tab', { name: 'DLNA / DTCP-IP' }).click();
    await expect(section.getByRole('combobox', { name: '機器認証用プロファイル' })).toHaveValue('shared/test-auth');
    await expect(section.getByRole('combobox', { name: '保護送出用プロファイル' })).toHaveValue(
        'individual/test-output',
    );
    await expect(section.getByRole('button', { name: '参照を保存' })).toBeDisabled();
    await expect(section.locator('input[type="password"]')).toHaveCount(0);
});

test('参照候補がないときは送出無効を表示して操作を無効にする', async ({ page, mockApi }) => {
    mockApi.set('GET ' + route, { json: fixture(blank, { deviceAuthentication: [], protectedOutput: [] }) });
    const section = await open(page, mockApi);
    await expect(section.getByText(/送出用のプロファイルがありません/)).toBeVisible();
    await expect(section.getByRole('button', { name: '参照を保存' })).toBeDisabled();
    await expect(section.locator('input[type="password"]')).toHaveCount(0);
    await expectNoPageOverflow(page);
});

test('アプリ内認証が無効でも参照を選択して保存でき、秘密入力欄は出さない', async ({ page, mockApi }) => {
    const selected = {
        deviceAuthentication: available.deviceAuthentication[0],
        protectedOutput: available.protectedOutput[0],
    };
    mockApi.set('GET ' + route, { json: fixture(blank) });
    mockApi.set('PUT ' + route, { json: fixture(selected) });
    const section = await open(page, mockApi, false);
    await expect(section.getByRole('combobox', { name: '機器認証用プロファイル' })).toBeEnabled();
    await section.getByRole('combobox', { name: '機器認証用プロファイル' }).selectOption('shared/test-auth');
    await section.getByRole('combobox', { name: '保護送出用プロファイル' }).selectOption('individual/test-output');
    await section.getByRole('button', { name: '参照を保存' }).click();
    await expect(section.getByText('参照を保存しました。保護送出は無効のままです。')).toBeVisible();
    await expect(section.locator('input[type="password"]')).toHaveCount(0);
});

test('認証無効でも録画共有の機能が有効なら設定タブを表示する', async ({ page, mockApi }) => {
    mockApi.set('GET ' + route, { json: fixture(blank) });
    await open(page, mockApi, false, true);
    await expect(page.getByRole('tab', { name: '録画共有' })).toBeVisible();
});
