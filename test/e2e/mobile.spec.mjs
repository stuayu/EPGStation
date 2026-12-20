import { deviceName, expect, expectInViewport, expectNoPageOverflow, longFolder, longTitle, test } from './fixtures.mjs';

test('長い外部機器名とフォルダを表示し、タッチ端末でも階層を往復できる', async ({ page, mockApi }) => {
    await page.goto('/#/recorded');
    const tab = page.getByRole('tab', { name: '外部機器' });
    await expectInViewport(tab);
    await tab.click();

    const card = page.locator('.device-card').filter({ hasText: deviceName });
    const title = card.getByText(deviceName, { exact: true });
    const manufacturer = card.getByText('模擬メーカー テストレコーダー', { exact: true });
    await expect(title).toBeVisible();
    await expect(manufacturer).toBeVisible();
    const titleBox = await title.boundingBox();
    const manufacturerBox = await manufacturer.boundingBox();
    expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(manufacturerBox.y + 1);
    await expectNoPageOverflow(page);

    const open = card.getByRole('button', { name: '開く', exact: true });
    await expectInViewport(open);
    await open.click();
    const folder = page.getByRole('button', { name: longFolder, exact: true });
    await expectInViewport(folder);
    await expectNoPageOverflow(page);
    const dimensions = await folder.evaluate(button => {
        const bounds = button.getBoundingClientRect();
        const title = button.querySelector('.folder-title').getBoundingClientRect();
        return { height: bounds.height, top: title.top - bounds.top, bottom: bounds.bottom - title.bottom };
    });
    expect(dimensions.top).toBeGreaterThanOrEqual(0);
    expect(dimensions.bottom).toBeGreaterThanOrEqual(0);
    await folder.click();
    await expect(page.getByText('この階層に録画・フォルダがありません')).toBeVisible();
    await page.getByRole('button', { name: '機器一覧へ戻る' }).click();
    await expect(open).toBeVisible();
});

test('スマホ幅の外部録画一覧は、チェックボックスの横で本文が十分な幅で折り返される', async ({ page, mockApi }) => {
    const now = Date.now();
    const item = {
        id: 1, deviceId: 1, objectId: 'item-1', parentId: 'folder-1', kind: 'item', title: '趣味の園芸 ダリア 猛暑を乗り切る新常識 字',
        upnpClass: 'object.item.videoItem', metadata: {}, protection: null, resources: [], durationSec: 1337, startAt: now,
        channelName: 'ＮＨＫＥテレ１福島', stale: false, updatedAt: now, lastSeenSyncId: 1,
    };
    mockApi.set('GET /api/dlna/devices/1/items', { json: { total: 1, items: [item] } });
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/#/recorded');
    await page.getByRole('tab', { name: '外部機器' }).click();
    await page.locator('.device-card').filter({ hasText: deviceName }).getByRole('button', { name: '開く', exact: true }).click();
    const content = page.locator('.mobile-recording-content');
    await expect(content).toBeVisible();
    const box = await content.boundingBox();
    const viewport = page.viewportSize();
    // 本文は画面幅の半分以上を使う (grid の列が崩れると 44px 幅になり、1 文字ずつ改行される)
    expect(box.width).toBeGreaterThan(viewport.width / 2);
    await expectNoPageOverflow(page);
});

test('タッチ端末でも EDCB 連携の予約の取り込みとドロップの同期を操作できる', async ({ page, mockApi }) => {
    const now = Date.parse('2026-10-01T12:00:00+09:00');
    mockApi.set('GET /api/edcb/status', { json: { configured: true, showReserves: true, allowImport: true, allowControl: false } });
    mockApi.set('GET /api/edcb/reserves', {
        json: {
            reserves: [
                { reserveId: 1, title: longTitle, startAt: now + 7200000, endAt: now + 14400000, channelId: 100001, status: 'importable' },
                { reserveId: 2, title: '重複する番組', startAt: now + 7200000, endAt: now + 14400000, channelId: 100001, status: 'duplicate' },
            ],
        },
    });
    mockApi.set('GET /api/edcb/drops', {
        json: { drops: [{ recordedId: 11, title: 'ドロップのある番組', drops: 12, scrambles: 3, edcbRecInfoId: 21, fileName: '20260901T1200000' }] },
    });
    mockApi.set('POST /api/edcb/reserves/import', { json: { results: [{ reserveId: 1, imported: true, addedReserveId: 101 }] } });
    mockApi.set('POST /api/edcb/drops/sync', { json: { results: [{ recordedId: 11, synced: true, dropLogFileId: 31 }] } });

    await page.goto('/#/edcb');
    await expect(page.locator('.app-bar-title')).toHaveText('EDCB 連携');

    // 予約の取り込み
    await page.getByRole('button', { name: 'EDCB から読み込む' }).click();
    await expect(page.locator('tbody tr')).toHaveCount(2);
    await expect(page.getByText(longTitle, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'すべて選択' }).click();
    await expect(page.locator('tbody tr.is-selected')).toHaveCount(1);
    await page.getByRole('button', { name: /選択した 1 件を取り込む/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('EDCB 側の予約は残るので、両方で録画されます。チューナー数と空き容量を確認してください。');
    await expectInViewport(dialog.getByRole('button', { name: '取り込む' }));
    await dialog.getByRole('button', { name: '取り込む' }).click();
    await expect(page.locator('.v-alert').filter({ hasText: '予約の取り込み: 成功 1 件 / 失敗 0 件' })).toBeVisible();
    await expectNoPageOverflow(page);

    // ドロップ情報の同期
    await page.getByRole('button', { name: '確認', exact: true }).click();
    await expect(page.getByText('ドロップのある番組')).toBeVisible();
    await page.getByRole('button', { name: /件を同期/ }).click();
    await expect(page.getByRole('dialog')).toContainText('対応づけ予定 1 件をドロップログとして保存します。');
    await page.getByRole('dialog').getByRole('button', { name: '同期する' }).click();
    await expect(page.locator('.v-alert').filter({ hasText: 'ドロップ情報の同期: 保存 1 件 / 未保存 0 件' })).toBeVisible();
    await expectNoPageOverflow(page);
});
