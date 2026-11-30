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

test(
    '既知の失敗 UI-SETTINGS-DARK-DIRTY: 設定の初回表示で未保存表示が 1 件出る',
    {
        annotation: {
            type: 'known-failure',
            description: 'OS がダークテーマの場合、設定を変更する前に未保存の通知が 1 件表示される。期待は 0 件。',
        },
    },
    async ({ page, mockApi }) => {
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.goto('/#/settings');
        await expect(page.getByRole('link', { name: 'サーバー設定を開く' })).toBeVisible();
        await expect(page.locator('.v-application')).toHaveClass(/v-theme--dark/);

        const warning = page.getByText('未保存の変更があります (保存せずに移動すると破棄されます)', { exact: true });
        await expect(warning).toHaveCount(1);
        await expect(warning).toBeVisible();
    },
);
