import { expect, expectInViewport, expectNoPageOverflow, longTitle, test } from './fixtures.mjs';

const now = Date.parse('2026-10-01T12:00:00+09:00');
const HOUR = 3600000;

const RESERVE_SECTION = '予約の取り込み';
const DROP_SECTION = 'ドロップ情報の同期';

/** 状態ごとの代表 1 件と、取り込み可が 2 件ある計画 */
const reservePlan = {
    reserves: [
        { reserveId: 1, title: longTitle, startAt: now + 2 * HOUR, endAt: now + 4 * HOUR, channelId: 100001, status: 'importable' },
        { reserveId: 2, title: '重複する番組', startAt: now + 2 * HOUR, endAt: now + 4 * HOUR, channelId: 100001, status: 'duplicate' },
        { reserveId: 3, title: '局が不明な番組', startAt: now + 2 * HOUR, endAt: now + 4 * HOUR, channelId: null, status: 'unknownChannel' },
        { reserveId: 4, title: '終了した番組', startAt: now - 4 * HOUR, endAt: now - 2 * HOUR, channelId: 100001, status: 'ended' },
        { reserveId: 5, title: '無効な番組', startAt: now + 2 * HOUR, endAt: now + 4 * HOUR, channelId: 100001, status: 'disabled' },
        { reserveId: 6, title: '二つ目の取り込み可', startAt: now + 6 * HOUR, endAt: now + 8 * HOUR, channelId: 100001, status: 'importable' },
    ],
};

const dropPlan = {
    drops: [
        { recordedId: 11, title: 'ドロップのある番組', drops: 12, scrambles: 3, edcbRecInfoId: 21, fileName: '20260901T1200000' },
        { recordedId: 12, title: 'ドロップのない番組', drops: 0, scrambles: 0, edcbRecInfoId: 22, fileName: '20260902T1300000' },
    ],
};

const importResult = {
    results: [
        { reserveId: 1, imported: true, addedReserveId: 101 },
        { reserveId: 6, imported: false, reason: '取り込み時に重複と判定されました' },
    ],
};

const syncResult = {
    results: [
        { recordedId: 11, synced: true, dropLogFileId: 31 },
        { recordedId: 12, synced: false, reason: 'すでにドロップログがあります' },
    ],
};

/** GET /api/edcb/status の既定 (表示も取り込みも許可された状態) */
const edcbStatus = { configured: true, showReserves: true, allowImport: true };

/** 局名解決のテスト用局 (予約計画の channelId: 100001 に対応) */
const testChannel = {
    id: 100001,
    serviceId: 1,
    networkId: 1,
    name: '試験用テレビ',
    halfWidthName: '試験用テレビ',
    hasLogoData: false,
    channelType: 'GR',
    channel: '1',
    type: 1,
};

/** 一覧と実行の応答を揃える (省略したものは既定の正常応答) */
const stubEdcb = (mockApi, options = {}) => {
    mockApi.set('GET /api/edcb/status', options.status ?? { json: edcbStatus });
    mockApi.set('GET /api/edcb/reserves', options.reserves ?? { json: reservePlan });
    mockApi.set('GET /api/edcb/drops', options.drops ?? { json: dropPlan });
    mockApi.set('POST /api/edcb/reserves/import', options.import ?? { json: importResult });
    mockApi.set('POST /api/edcb/drops/sync', options.sync ?? { json: syncResult });
};

/** /reserves ページを開くためのスタブ (画面ごとの既定と screen-audit.spec.mjs の予約まわりのスタブに合わせる) */
const stubReservesPage = (mockApi) => {
    mockApi.set('GET /api/reserves', { json: { reserves: [], total: 0 } });
    mockApi.set('GET /api/reserves/lists', { json: { normal: [], conflicts: [], skips: [], overlaps: [] } });
    mockApi.set('GET /api/reserves/cnts', { json: { normal: 0, conflicts: 0, skips: 0 } });
    mockApi.set('GET /api/schedules/toru-status', { json: { enabled: false } });
    mockApi.set('GET /api/schedules/toru-counts', { json: { counts: [] } });
    mockApi.set('GET /api/channels', { json: [testChannel] });
};

/** 予約画面の EDCB 欄 (見出しで絞る) */
const edcbOverview = page => page.locator('.v-card').filter({ has: page.locator('.v-card-title', { hasText: 'EDCB の予約 (表示のみ)' }) });

/** 見出しで区画を絞る (2 つの v-card が同じ DOM に並ぶため行の指定は区画ごとにする) */
const section = (page, title) => page.locator('.v-card').filter({ has: page.locator('.v-card-title', { hasText: title }) });
const rows = (page, title) => section(page, title).locator('tbody tr');
const selectedRows = (page, title) => section(page, title).locator('tbody tr.is-selected');
const rowCheckbox = (page, title, index) => rows(page, title).nth(index).locator('input[type="checkbox"]');
/** 実行結果のパネル (スナックバーと同じ文言が出るため v-alert に絞る) */
const resultPanel = (page, text) => page.locator('.v-alert').filter({ hasText: text });

test('予約の一覧を読み取り、状態ごとのラベルと選べる行が出る', async ({ page, mockApi }) => {
    stubEdcb(mockApi);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');
    await expect(page.locator('.app-bar-title')).toHaveText('EDCB 連携');

    // 初期状態は何も選択しておらず、取り込み操作は押せない
    const importButton = page.getByRole('button', { name: /選択した 0 件を取り込む/ });
    await expect(importButton).toBeDisabled();
    await expect(rows(page, RESERVE_SECTION)).toHaveCount(0);

    await page.getByRole('button', { name: 'EDCB から読み込む' }).click();
    await expect(rows(page, RESERVE_SECTION)).toHaveCount(6);

    // 開始日時の昇順 (終了した予約が先頭)
    await expect(rows(page, RESERVE_SECTION).nth(0)).toContainText('終了した番組');
    await expect(rows(page, RESERVE_SECTION).nth(1)).toContainText(longTitle);

    // 状態のラベルが 5 種類とも出る
    const statusCell = index => rows(page, RESERVE_SECTION).nth(index).locator('td').last();
    await expect(statusCell(1)).toHaveText('取り込み可');
    await expect(statusCell(2)).toHaveText('重複');
    await expect(statusCell(3)).toHaveText('局が不明');
    await expect(statusCell(0)).toHaveText('終了');
    await expect(statusCell(4)).toHaveText('無効');

    // 選べるのは取り込み可の行だけ (終了=0, 取り込み可=1, 重複=2, 局が不明=3, 無効=4, 取り込み可=5)
    await expect(rowCheckbox(page, RESERVE_SECTION, 0)).toBeDisabled();
    await expect(rowCheckbox(page, RESERVE_SECTION, 1)).toBeEnabled();
    await expect(rowCheckbox(page, RESERVE_SECTION, 2)).toBeDisabled();
    await expect(rowCheckbox(page, RESERVE_SECTION, 3)).toBeDisabled();
    await expect(rowCheckbox(page, RESERVE_SECTION, 4)).toBeDisabled();
    await expect(rowCheckbox(page, RESERVE_SECTION, 5)).toBeEnabled();

    // 選べない行を押しても選択されない
    await rows(page, RESERVE_SECTION).nth(2).click();
    await expect(selectedRows(page, RESERVE_SECTION)).toHaveCount(0);
    await expect(importButton).toBeDisabled();

    // 選べる行を押すと選ばれる
    await rows(page, RESERVE_SECTION).nth(1).click();
    await expect(selectedRows(page, RESERVE_SECTION)).toHaveCount(1);
    await expect(page.getByRole('button', { name: /選択した 1 件を取り込む/ })).toBeEnabled();

    // 見出しのチェックボックスで取り込み可をまとめて選んだり外したりできる
    const headerCheckbox = section(page, RESERVE_SECTION).locator('thead input[type="checkbox"]');
    await headerCheckbox.click();
    await expect(selectedRows(page, RESERVE_SECTION)).toHaveCount(2);
    await expect(page.getByRole('button', { name: /選択した 2 件を取り込む/ })).toBeEnabled();
    await headerCheckbox.click();
    await expect(selectedRows(page, RESERVE_SECTION)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /選択した 0 件を取り込む/ })).toBeDisabled();
});

test('全選択と解除、取り込みの確認文言と結果が一覧の読み直しまで出る', async ({ page, mockApi }) => {
    stubEdcb(mockApi);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');
    await page.getByRole('button', { name: 'EDCB から読み込む' }).click();
    await expect(rows(page, RESERVE_SECTION)).toHaveCount(6);

    await page.getByRole('button', { name: 'すべて選択' }).click();
    // 取り込み可の 2 件だけ選ばれる
    await expect(selectedRows(page, RESERVE_SECTION)).toHaveCount(2);
    await expect(page.getByText('取り込み可 2 件 / 選択中 2 件')).toBeVisible();

    await page.getByRole('button', { name: /選択した 2 件を取り込む/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('選択した 2 件を EPGStation の手動予約として追加します。');
    await expect(dialog).toContainText('EDCB 側の予約は残るので、両方で録画されます。チューナー数と空き容量を確認してください。');

    await dialog.getByRole('button', { name: '取り込む' }).click();
    await expect(dialog).toBeHidden();

    // 成功・失敗の件数と失敗理由 (理由の一覧は開いてから確認する)
    await expect(resultPanel(page, '予約の取り込み: 成功 1 件 / 失敗 1 件')).toBeVisible();
    await page.getByRole('button', { name: /失敗の理由 \(1 件\)/ }).click();
    await expect(resultPanel(page, '取り込み時に重複と判定されました')).toBeVisible();
    await expect(resultPanel(page, 'EDCB 予約 6')).toBeVisible();

    // 一覧が読み直され、選択は初期状態へ戻る
    await expect(rows(page, RESERVE_SECTION)).toHaveCount(6);
    await expect(selectedRows(page, RESERVE_SECTION)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /選択した 0 件を取り込む/ })).toBeDisabled();

    // 選択を解除できる
    await page.getByRole('button', { name: 'すべて選択' }).click();
    await expect(selectedRows(page, RESERVE_SECTION)).toHaveCount(2);
    await page.getByRole('button', { name: '選択を解除' }).click();
    await expect(selectedRows(page, RESERVE_SECTION)).toHaveCount(0);
});

test('ドロップ情報の同期は確認ダイアログを経て結果を出す', async ({ page, mockApi }) => {
    stubEdcb(mockApi);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');

    const syncButton = page.getByRole('button', { name: /件を同期/ });
    await expect(syncButton).toBeDisabled();

    await page.getByRole('button', { name: '確認', exact: true }).click();
    await expect(rows(page, DROP_SECTION)).toHaveCount(2);
    await expect(rows(page, DROP_SECTION).nth(0)).toContainText('ドロップのある番組');
    await expect(rows(page, DROP_SECTION).nth(0).locator('td').nth(1)).toHaveText('12');
    await expect(rows(page, DROP_SECTION).nth(0).locator('td').nth(2)).toHaveText('3');
    await expect(rows(page, DROP_SECTION).nth(1).locator('td').nth(1)).toHaveText('0');
    await expect(page.getByText('対応づけ予定 2 件')).toBeVisible();
    await expect(syncButton).toBeEnabled();

    await syncButton.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('対応づけ予定 2 件をドロップログとして保存します。');
    await dialog.getByRole('button', { name: '同期する' }).click();
    await expect(dialog).toBeHidden();

    await expect(resultPanel(page, 'ドロップ情報の同期: 保存 1 件 / 未保存 1 件')).toBeVisible();
    await page.getByRole('button', { name: /未保存の理由 \(1 件\)/ }).click();
    await expect(resultPanel(page, 'すでにドロップログがあります')).toBeVisible();
    await expect(resultPanel(page, '録画 12')).toBeVisible();
    await expect(rows(page, DROP_SECTION)).toHaveCount(2);
});

test('EDCB 未設定 (503) のとき config.yml の edcb.url を設定する案内を出す', async ({ page, mockApi }) => {
    stubEdcb(mockApi, {
        reserves: { status: 503, json: { code: 503, message: 'EdcbIsNotConfigured' } },
        drops: { status: 503, json: { code: 503, message: 'EdcbIsNotConfigured' } },
    });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/#/edcb');
    await page.getByRole('button', { name: 'EDCB から読み込む' }).click();

    await expect(page.getByText('EDCB 連携が未設定です')).toBeVisible();
    await expect(page.getByText(/edcb\.url に EDCB の WebAPI の URL/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'サーバー設定を開く' })).toBeVisible();
    await expectNoPageOverflow(page);

    // 設定を直せば同じ操作で復旧する
    stubEdcb(mockApi);
    await page.getByRole('button', { name: '再試行' }).click();
    await expect(rows(page, RESERVE_SECTION)).toHaveCount(6);
    await expect(page.getByText('EDCB 連携が未設定です')).toHaveCount(0);
});

test('通信失敗 (502) のときは未設定案内ではなく再試行の文言を出す', async ({ page, mockApi }) => {
    stubEdcb(mockApi, {
        reserves: { status: 502, json: { code: 502, message: 'EdcbRequestFailed: socket hang up' } },
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');
    await page.getByRole('button', { name: 'EDCB から読み込む' }).click();

    await expect(page.locator('.v-alert').filter({ hasText: 'EDCB との通信に失敗しました' })).toBeVisible();
    await expect(page.getByText('EDCB 連携が未設定です')).toHaveCount(0);
});

test('実行中は二重実行できない', async ({ page, mockApi }) => {
    stubEdcb(mockApi);
    // 実行中 state を見るためだけに応答を遅らせる (ページ側のルートが先に通る)
    await page.route('**/api/edcb/reserves/import', async route => {
        await new Promise(resolve => setTimeout(resolve, 500));
        await route.fulfill({ json: importResult });
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');

    const loadButton = page.getByRole('button', { name: 'EDCB から読み込む' });
    const dropsButton = page.getByRole('button', { name: '確認', exact: true });
    await loadButton.click();
    await expect(rows(page, RESERVE_SECTION)).toHaveCount(6);

    await page.getByRole('button', { name: 'すべて選択' }).click();
    await page.getByRole('button', { name: /選択した 2 件を取り込む/ }).click();
    const dialog = page.getByRole('dialog');
    const confirm = dialog.getByRole('button', { name: '取り込む' });
    await confirm.click();

    // 実行中は確認ボタンも両方の区画の操作も押せない
    await expect(confirm).toBeDisabled();
    await expect(loadButton).toBeDisabled();
    await expect(dropsButton).toBeDisabled();
    await expect(page.getByRole('button', { name: 'すべて選択' })).toBeDisabled();

    await expect(resultPanel(page, '予約の取り込み: 成功 1 件')).toBeVisible();
    await expect(loadButton).toBeEnabled();
    await expect(dropsButton).toBeEnabled();
    await expect(page.getByRole('button', { name: 'すべて選択' })).toBeEnabled();
});

for (const width of [320, 390, 768, 1280]) {
    test(`EDCB 連携の画面が幅 ${width}px で崩れない`, async ({ page, mockApi }) => {
        stubEdcb(mockApi);
        await page.setViewportSize({ width, height: 800 });
        await page.goto('/#/edcb');
        await page.getByRole('button', { name: 'EDCB から読み込む' }).click();
        await expect(rows(page, RESERVE_SECTION)).toHaveCount(6);
        await page.getByRole('button', { name: '確認', exact: true }).click();
        await expect(rows(page, DROP_SECTION)).toHaveCount(2);

        await expectInViewport(page.getByRole('button', { name: 'EDCB から読み込む' }));
        await expectInViewport(page.getByRole('button', { name: '確認', exact: true }));
        await expectNoPageOverflow(page);

        // 確認ダイアログも狭い幅で読める
        await page.getByRole('button', { name: 'すべて選択' }).click();
        await page.getByRole('button', { name: /件を取り込む/ }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText('チューナー数と空き容量を確認してください。');
        await expectInViewport(dialog.getByRole('button', { name: '取り込む' }));
        await expectNoPageOverflow(page);
    });
}

// ---------------------------------------------------------------------------
// allowImport / showReserves のゲート (GET /api/edcb/status)
// ---------------------------------------------------------------------------

test('allowImport:true では取り込みの操作と二重録画になる注意が出る', async ({ page, mockApi }) => {
    stubEdcb(mockApi);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');

    await expect(page.locator('.v-alert').filter({ hasText: '両方で二重録画になります' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'すべて選択' })).toBeVisible();
    await expect(page.getByRole('button', { name: /選択した 0 件を取り込む/ })).toBeVisible();
    await expect(page.locator('.v-alert').filter({ hasText: '予約の取り込みは無効です' })).toHaveCount(0);
});

test('allowImport:false では取り込みの操作がなく、無効の警告とプレビューだけが残る', async ({ page, mockApi }) => {
    stubEdcb(mockApi, { status: { json: { configured: true, showReserves: true, allowImport: false } } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');

    // 取り込みの操作が出ない
    await expect(page.getByRole('button', { name: 'すべて選択' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /件を取り込む/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '選択を解除' })).toHaveCount(0);

    // 代わりに無効の警告が出る
    const warning = page.locator('.v-alert').filter({ hasText: '予約の取り込みは無効です' });
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('EDCB の録画は連携ツールで EPGStation に登録されるため、取り込むと同じ番組が二重録画になります。');
    await expect(warning).toContainText('edcb.allowImport: true');
    // 許可時の二重録画の注意は出ない
    await expect(page.locator('.v-alert').filter({ hasText: '両方で二重録画になります' })).toHaveCount(0);

    // 予約一覧のプレビューは残り、選択のチェックボックスも出ない
    await page.getByRole('button', { name: 'EDCB から読み込む' }).click();
    await expect(rows(page, RESERVE_SECTION)).toHaveCount(6);
    await expect(section(page, RESERVE_SECTION).locator('thead input[type="checkbox"]')).toHaveCount(0);
    await expect(rows(page, RESERVE_SECTION).locator('input[type="checkbox"]')).toHaveCount(0);

    // 行を押しても確認ダイアログは出ない
    await rows(page, RESERVE_SECTION).nth(1).click();
    await expect(page.getByText('予約を取り込みますか?')).toHaveCount(0);
});

/** 予約画面の概要テスト用の計画 (開始日時の降順に混ぜ、終了を挟む) */
const overviewReserves = {
    reserves: [
        { reserveId: 21, title: '後の番組', startAt: now + 6 * HOUR, endAt: now + 8 * HOUR, channelId: 100001, status: 'importable' },
        { reserveId: 22, title: '終了した番組', startAt: now - 4 * HOUR, endAt: now - 2 * HOUR, channelId: 100001, status: 'ended' },
        { reserveId: 23, title: longTitle, startAt: now + 4 * HOUR, endAt: now + 6 * HOUR, channelId: 100001, status: 'duplicate' },
        { reserveId: 24, title: '一番早い番組', startAt: now + 2 * HOUR, endAt: now + 4 * HOUR, channelId: 100001, status: 'importable' },
        { reserveId: 25, title: '無効な番組', startAt: now + 3 * HOUR, endAt: now + 5 * HOUR, channelId: 100001, status: 'disabled' },
    ],
};

test('予約画面に EDCB の予約 (表示のみ) が出て ended を除き昇順に並ぶ', async ({ page, mockApi }) => {
    stubReservesPage(mockApi);
    stubEdcb(mockApi, { reserves: { json: overviewReserves } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');

    const overview = edcbOverview(page);
    await expect(overview).toBeVisible();
    await expect(overview).toContainText('EDCB が録画します。EPGStation では録画されません');

    // ended を除いた 4 件が開始日時の昇順 (同刻でなければ混在しない)
    await expect(overview.locator('tbody tr')).toHaveCount(4);
    await expect(overview.getByText('終了した番組')).toHaveCount(0);
    await expect(overview.locator('tbody tr').nth(0)).toContainText('一番早い番組');
    await expect(overview.locator('tbody tr').nth(1)).toContainText('無効な番組');
    await expect(overview.locator('tbody tr').nth(2)).toContainText(longTitle);
    await expect(overview.locator('tbody tr').nth(3)).toContainText('後の番組');

    // duplicate は「EPGStation でも予約済み」、disabled は「EDCB 側で無効」のチップ
    await expect(overview.getByText('EPGStation でも予約済み')).toBeVisible();
    await expect(overview.getByText('EDCB 側で無効')).toBeVisible();

    // 局名は EPGStation の局情報 (channelId 100001) から引く
    await expect(overview.locator('tbody tr').nth(0)).toContainText('試験用テレビ');

    // EDCB バッジが出る
    await expect(overview.locator('tbody tr').nth(0)).toContainText('EDCB');
});

test('予約が 20 件を超えると先頭 20 件と「すべて表示」ボタンが出る', async ({ page, mockApi }) => {
    const reserves = {
        reserves: Array.from({ length: 32 }, (_unused, index) => ({
            reserveId: index + 1,
            title: `番組 ${index + 1}`,
            startAt: now + (index + 1) * HOUR,
            endAt: now + (index + 2) * HOUR,
            channelId: 100001,
            status: 'importable',
        })),
    };
    stubReservesPage(mockApi);
    stubEdcb(mockApi, { reserves: { json: reserves } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');

    const overview = edcbOverview(page);
    await expect(overview.locator('tbody tr')).toHaveCount(20);
    const showAllButton = overview.getByRole('button', { name: 'すべて表示' });
    await expect(showAllButton).toBeVisible();
    await showAllButton.click();
    await expect(overview.locator('tbody tr')).toHaveCount(32);
    await expect(showAllButton).toHaveCount(0);
});

test('showReserves:false では予約画面に EDCB の欄が出ない', async ({ page, mockApi }) => {
    stubReservesPage(mockApi);
    stubEdcb(mockApi, { status: { json: { configured: true, showReserves: false, allowImport: true } } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');

    await expect(page.locator('.app-bar-title')).toHaveText('予約');
    await expect(page.getByText('EDCB の予約 (表示のみ)')).toHaveCount(0);
    await expect(edcbOverview(page)).toHaveCount(0);
});

test('管理者でない (403) では予約画面に EDCB の欄が出ずページも壊れない', async ({ page, mockApi }) => {
    stubReservesPage(mockApi);
    stubEdcb(mockApi, { status: { status: 403, json: { code: 403, message: 'Forbidden' } } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');

    await expect(page.locator('.app-bar-title')).toHaveText('予約');
    await expect(page.getByText('EDCB の予約 (表示のみ)')).toHaveCount(0);
    await expect(edcbOverview(page)).toHaveCount(0);
});

for (const width of [320, 390]) {
    test(`予約画面の EDCB の欄が幅 ${width}px で横スクロールしない`, async ({ page, mockApi }) => {
        stubReservesPage(mockApi);
        stubEdcb(mockApi, { reserves: { json: overviewReserves } });
        await page.setViewportSize({ width, height: 800 });
        await page.goto('/#/reserves');

        const overview = edcbOverview(page);
        await expect(overview).toBeVisible();
        await expect(overview.locator('tbody tr')).toHaveCount(4);
        await expectNoPageOverflow(page);
    });
}
