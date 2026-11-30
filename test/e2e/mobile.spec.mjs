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
