import { deviceName, expect, expectInViewport, expectNoPageOverflow, longFolder, test } from './fixtures.mjs';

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
