import { expect, test } from './fixtures.mjs';

for (const [width, height, colorScheme] of [
    [390, 700, 'light'],
    [1280, 800, 'dark'],
]) {
    test(`設定画面の見た目を比較する (${width}px、${colorScheme})`, async ({ page, mockApi }) => {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.addInitScript(dark => {
            localStorage.setItem('settings', JSON.stringify({ isForceDarkTheme: dark }));
        }, colorScheme === 'dark');
        await page.goto('/#/settings');
        await expect(page.getByRole('link', { name: 'サーバー設定を開く' })).toBeVisible();
        await expect(page.getByText('未保存の変更があります', { exact: false })).toHaveCount(0);
        await expect(page.locator('.v-application')).toHaveClass(new RegExp(`v-theme--${colorScheme}`));
        // 比較の日本語フォールバックには同梱フォントを使用し、macOS のフォント差を減らす。
        await page.addStyleTag({
            content: `
            @font-face {
                font-family: "Snapshot Japanese";
                src: url("/fonts/bml/Kosugi-Regular.woff2") format("woff2");
            }
            :root { --v-font-body: "Roboto", "Snapshot Japanese", sans-serif; }
        `,
        });
        await page.evaluate(() => document.fonts.load('16px "Snapshot Japanese"', '設定'));
        await expect(page).toHaveScreenshot(`settings-${width}-${colorScheme}.png`, {
            animations: 'disabled',
            caret: 'hide',
            maxDiffPixelRatio: 0.005,
        });
    });
}
