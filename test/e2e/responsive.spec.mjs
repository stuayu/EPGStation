import { expect, expectInViewport, expectNoPageOverflow, longTitle, test } from './fixtures.mjs';

for (const width of [320, 360, 375, 390, 412, 600, 768, 960, 1280, 1920]) {
    test(`長い録画タイトルを扱える (${width}px)`, async ({ page, mockApi }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto('/#/recorded');
        const title = page.getByText(longTitle, { exact: true });
        await expectInViewport(title);
        await expect(page.getByText('二つ目の録画番組', { exact: true })).toBeVisible();
        await expectNoPageOverflow(page);
        const sort = page.getByRole('button', { name: 'トル数順に並べ替え' });
        await expectInViewport(sort);
        await sort.click();
        await expect(page.getByRole('button', { name: '録画日時順に並べ替え' })).toBeVisible();
    });
}

test('設定取得に失敗すると理由が表示され、再取得で復旧する', async ({ page, mockApi }) => {
    mockApi.set('GET /api/config', { status: 503, json: { message: 'Service unavailable' } });
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/#/settings');
    await expect(
        page.getByText('サーバーの設定情報を取得できていないため、サーバー設定への導線を表示できません。'),
    ).toBeVisible();
    const retry = page.getByRole('button', { name: '再取得' });
    await expectInViewport(retry);
    await expectNoPageOverflow(page);
    mockApi.delete('GET /api/config');
    await retry.click();
    await expect(page.getByRole('link', { name: 'サーバー設定を開く' })).toBeVisible();
    await expect(retry).toHaveCount(0);
});

test('UI-SETTINGS-DARK-DIRTY: ダークテーマで初回表示しても設定は未変更', async ({ page, mockApi }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/#/settings');
    await expect(page.getByRole('link', { name: 'サーバー設定を開く' })).toBeVisible();
    await expect(page.locator('.v-application')).toHaveClass(/v-theme--dark/);
    const warning = page.getByText('未保存の変更があります', { exact: false });
    await expect(warning).toHaveCount(0);
    await page.getByLabel('OSカラーテーマ', { exact: true }).click();
    await expect(warning).toHaveCount(1);
    await page.locator('.unsaved-bar').getByRole('button', { name: '保存', exact: true }).click();
    await expect(warning).toHaveCount(0);
    await page.reload();
    await expect(page.getByLabel('OSカラーテーマ', { exact: true })).not.toBeChecked();
    await expect(warning).toHaveCount(0);
});

test('狭い画面で端末設定をセクション単位で読める', async ({ page, mockApi }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/#/settings');
    const general = page.getByRole('region', { name: '全般', exact: true });
    await expect(general.getByRole('heading', { name: '全般', exact: true })).toBeVisible();
    await expect(general.getByText('オフライン用に番組表などを保存する')).toBeVisible();
    await expect(page.getByRole('region', { name: '再生', exact: true })).toBeVisible();
    await expectNoPageOverflow(page);
});


test('端末のオフラインデータ消去は確認画面から取り消せる', async ({ page, mockApi }) => {
    await page.goto('/#/settings');
    const section = page.getByRole('region', { name: '端末に保存した番組データ' });
    await section.getByRole('button', { name: '消去', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'オフライン用データを消去' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'キャンセル' }).click();
    await expect(dialog).not.toBeVisible();
});
