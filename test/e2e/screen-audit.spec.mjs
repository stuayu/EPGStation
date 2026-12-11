import { api, expect, expectNoPageOverflow, test } from './fixtures.mjs';

const records = { records: [], total: 0 };
const reserves = { reserves: [], total: 0 };
const reserveCounts = { normal: 0, conflicts: 0, skips: 0, overlaps: 0 };
const emptyLayout = { schemaVersion: 1, revision: 0, widgets: [] };
const endpoints = {
    'GET /api/dashboard': { recording: records, recentlyRecorded: records, upcomingReserves: reserves, reserveCounts },
    'GET /api/dashboard/layouts': {
        authMode: 'anonymous',
        defaults: { revision: 0, layouts: { mobile: emptyLayout, tablet: emptyLayout, desktop: emptyLayout } },
        effective: {},
    },
    'GET /api/reserves/lists': { normal: [], conflicts: [], skips: [], overlaps: [] },
    'GET /api/reminders': { reminders: [] },
    'GET /api/schedules': [],
    'GET /api/schedules/broadcasting': [],
    'GET /api/schedules/toru-counts': { counts: [] },
    'GET /api/schedules/toru-ranking': { items: [], total: 0 },
    'GET /api/schedules/toru-status': { enabled: false },
    'GET /api/reserves': { reserves: [], total: 0 },
    'GET /api/reserves/cnts': { normal: 0, conflicts: 0, skips: 0 },
    'GET /api/recording': { records: [], total: 0 },
    'GET /api/recording-presets': { items: [], total: 0 },
    'GET /api/recording-presets/default': null,
    'GET /api/rules': { rules: [], total: 0 },
    'POST /api/schedules/search': [],
    'GET /api/series': { items: [], total: 0 },
    'GET /api/series/seasons': [],
    'GET /api/watch-history': { records: [], total: 0 },
    'GET /api/storages': [],
    'GET /api/logs': [],
    'GET /api/tuners': [],
    'GET /api/sns/accounts': { items: [] },
    'GET /api/edcb/status': { configured: true, showReserves: true, allowImport: true, allowControl: false },
    'GET /api/edcb/reserves': { reserves: [] },
    'GET /api/edcb/drops': { drops: [] },
    'GET /api/settings/system': {},
    'GET /api/settings/system/syobocal/channels': [],
    'GET /api/settings/system/syobocal/titles': { titleCount: 0, lastUpdate: null },
    'GET /api/settings/system/annict/works': { workCount: 0, linkedToSyobocalCount: 0, lastUpdate: null },
    'GET /api/settings/system/history': [],
    'GET /api/settings/system/notifications/failures': [],
    'GET /api/videos/metadata': { total: 0, analyzed: 0, unanalyzed: 0 },
    'GET /api/videos/tsinfo': { total: 0, analyzed: 0, unanalyzed: 0 },
    'GET /api/videos/analyze': { status: 'idle' },
};

const screens = [
    ['/', /EPGStation|2\.18\.0/],
    ['/guide', /番組表/],
    ['/guide/setting', /番組表設定/],
    ['/onair', /放映中/],
    ['/recorded', /録画済み/],
    ['/recording', /録画中/],
    ['/reserves', /予約/],
    ['/rule', /ルール/],
    ['/search', /検索/],
    ['/series', /シリーズ/],
    ['/watch-history', /視聴履歴/],
    ['/ranking', /人気番組ランキング/],
    ['/settings', /^設定$/],
    ['/settings/system', /サーバー設定/],
    ['/settings/sns', /SNS 連携/],
    ['/storages', /ストレージ/],
    ['/logs', /ログ/],
    ['/edcb', /EDCB 連携/],
];

for (const width of [320, 768, 1280]) {
    test(`主要画面の起動と横幅を確認する (${width}px)`, async ({ page, mockApi }) => {
        // 1 テストで全画面を順に開くため、既定の 30 秒では CI で上限ぎりぎり (29〜31 秒) になる。画面数に比例させる
        test.setTimeout(10_000 + screens.length * 5_000);
        await page.setViewportSize({ width, height: 800 });
        for (const [path, heading] of screens) {
            await test.step(path, async () => {
                for (const [key, json] of Object.entries(endpoints)) mockApi.set(key, { json });
                if (path === '/series') {
                    mockApi.set('GET /api/config', { json: { ...api['GET /api/config'], featureFlags: { ...api['GET /api/config'].featureFlags, seriesLibrary: true } } });
                } else {
                    mockApi.delete('GET /api/config');
                }
                await page.goto(`/?audit=${encodeURIComponent(path)}#${path}`);
                await expect(page.locator('.app-bar-title').filter({ hasText: heading }).first()).toBeVisible();
                await expectNoPageOverflow(page);
            });
        }
    });
}

test('サーバー設定のセクションを見出しで識別でき、タブを切り替えられる', async ({ page, mockApi }) => {
    for (const [key, json] of Object.entries(endpoints)) mockApi.set(key, { json });
    await page.setViewportSize({ width: 320, height: 650 });
    await page.goto('/#/settings/system');
    const logging = page.getByRole('region', { name: 'ログレベル' });
    await expect(logging.getByRole('heading', { name: 'ログレベル' })).toBeVisible();
    await page.getByRole('tab', { name: '連携', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Annict 連携' })).toBeVisible();
    await expectNoPageOverflow(page);
});


test('モバイルで名前付きメニューボタンから設定へ移動できる', async ({ page, mockApi }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/#/recorded');
    const menu = page.getByRole('button', { name: 'メニューを開く' });
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await menu.click();
    await expect(page.getByRole('button', { name: 'メニューを閉じる' })).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('navigation', { name: 'メインメニュー' }).getByText('設定', { exact: true }).click();
    await expect(page).toHaveURL(/#\/settings(?:\?|$)/);
    await expect(page.getByRole('region', { name: '全般' })).toBeVisible();
});
