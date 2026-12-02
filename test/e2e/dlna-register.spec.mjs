import { deviceName, expect, expectNoPageOverflow, test } from './fixtures.mjs';

const manualName = '2 階の寝室に置いた手動登録のレコーダー';
const manualDevice = {
    id: 2,
    udn: 'uuid:manual-recorder',
    friendlyName: manualName,
    manufacturer: '模擬メーカー',
    modelName: '手動レコーダー',
    modelNumber: null,
    firmware: null,
    location: 'http://192.168.0.20:8080/description.xml',
    profile: 'generic',
    capabilities: {},
    online: true,
    lastSeenAt: 1,
    lastSyncedAt: null,
    createdAt: 1,
    updatedAt: 1,
};

const openDialog = async page => {
    await page.goto('/#/recorded');
    await page.getByRole('tab', { name: '外部機器' }).click();
    await page.getByRole('button', { name: 'URL で機器を追加' }).click();
    return page.getByRole('dialog');
};

test('URL で機器を追加すると登録され、一覧に新しい機器が出る', async ({ page, mockApi }) => {
    const posts = [];
    page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/dlna/devices') {
            posts.push(request.postDataJSON());
        }
    });
    mockApi.set('POST /api/dlna/devices', { status: 201, json: { device: manualDevice, created: true } });
    const dialog = await openDialog(page);
    // 登録後の一覧取得で新しい機器が返る
    mockApi.set('GET /api/dlna/devices', { json: [manualDevice] });

    await dialog.getByLabel('機器記述の URL').fill('  http://192.168.0.20:8080/description.xml  ');
    await dialog.getByRole('button', { name: '追加', exact: true }).click();

    await expect(page.getByText(`機器「${manualName}」を登録しました`)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('.device-card').filter({ hasText: manualName })).toBeVisible();
    // 前後の空白を除いた URL を 1 回だけ送る
    expect(posts).toEqual([{ location: 'http://192.168.0.20:8080/description.xml' }]);
});

test('不正な URL は送らずに理由を表示し、ダイアログを閉じない', async ({ page, mockApi }) => {
    let posts = 0;
    page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/dlna/devices') posts++;
    });
    const dialog = await openDialog(page);
    const input = dialog.getByLabel('機器記述の URL');
    const add = dialog.getByRole('button', { name: '追加', exact: true });

    await add.click();
    await expect(dialog.getByText('機器記述の URL を入力してください')).toBeVisible();
    await input.fill('ftp://192.168.0.20/desc.xml');
    await add.click();
    await expect(dialog.getByText('URL は http:// または https:// で始めてください')).toBeVisible();
    await input.fill('http://user:pass@192.168.0.20/desc.xml');
    await add.click();
    await expect(dialog.getByText('URL にユーザー名・パスワードを含めないでください')).toBeVisible();
    await input.fill('これは URL ではありません');
    await add.click();
    await expect(dialog.getByText('URL の形式が正しくありません')).toBeVisible();

    expect(posts).toBe(0);
    await expect(page.getByRole('dialog')).toBeVisible();
    // キャンセルで閉じられる
    await dialog.getByRole('button', { name: 'キャンセル' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('サーバが登録を断ったら理由を入力欄の下に出し、機器一覧は変えない', async ({ page, mockApi }) => {
    const dialog = await openDialog(page);
    const input = dialog.getByLabel('機器記述の URL');
    const add = dialog.getByRole('button', { name: '追加', exact: true });
    await input.fill('http://192.168.0.20:8080/description.xml');

    for (const [status, text] of [
        [400, 'この URL は登録できません'],
        [502, '機器記述を取得できませんでした'],
        [503, 'DLNA の通信用プロセスが利用できません'],
        [500, '機器を登録できませんでした'],
    ]) {
        mockApi.set('POST /api/dlna/devices', { status, json: { code: status, message: 'x' } });
        await add.click();
        await expect(dialog.getByText(text)).toBeVisible();
        await expect(page.getByRole('dialog')).toBeVisible();
    }
    await dialog.getByRole('button', { name: 'キャンセル' }).click();
    await expect(page.locator('.device-card').filter({ hasText: deviceName })).toBeVisible();
    await expect(page.locator('.device-card')).toHaveCount(1);
});

test('320px でも追加ダイアログは画面に収まり、入力とボタンに触れられる', async ({ page, mockApi }) => {
    expect(mockApi).toBeDefined();
    await page.setViewportSize({ width: 320, height: 640 });
    const dialog = await openDialog(page);
    for (const locator of [dialog.getByLabel('機器記述の URL'), dialog.getByRole('button', { name: '追加', exact: true }), dialog.getByRole('button', { name: 'キャンセル' })]) {
        await expect(locator).toBeVisible();
        const box = await locator.boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(320);
    }
    await expectNoPageOverflow(page);
});
