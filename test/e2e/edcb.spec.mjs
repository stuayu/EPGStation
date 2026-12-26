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

/** GET /api/edcb/status の既定 (表示も取り込みも許可された状態。制御は既定で無効) */
const edcbStatus = { configured: true, showReserves: true, allowImport: true, allowControl: false };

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

// ---------------------------------------------------------------------------
// EDCB 予約の制御 (edcb.allowControl。予約画面の操作と番組ダイアログの操作)
// ---------------------------------------------------------------------------

/** 終了判定を回避するための十分先の日時 (実際の Date.now() より遠い) */
const FAR_FUTURE = Date.parse('2030-01-01T00:00:00+09:00');
/** 終了済みの行を作るための過去の日時 */
const PAST = Date.parse('2020-01-01T00:00:00+09:00');

/** 制御許可時の GET /api/edcb/status */
const controlStatus = { configured: true, showReserves: false, allowImport: false, allowControl: true };

/**
 * 制御用の予約一覧。終了済み (103) を挟み、無効 + 一部録画 (102) と有効 (101) を混ぜる。
 * 表示されるのは終了除きの 101・102 で、開始日時の昇順
 */
const controlReserves = {
    reserves: [
        { reserveId: 101, title: '制御できる番組', startAt: now + 2 * HOUR, endAt: FAR_FUTURE, stationName: '試験用テレビ', channelId: 100001, programId: 2001, enabled: true, priority: 2, tuijyuu: true, pittari: false, startMarginSec: null, endMarginSec: null, comment: '', overlapMode: 0 },
        { reserveId: 102, title: '無効な制御番組', startAt: now + 3 * HOUR, endAt: FAR_FUTURE, stationName: '試験用テレビ', channelId: 100001, programId: 2002, enabled: false, priority: 3, tuijyuu: false, pittari: true, startMarginSec: 60, endMarginSec: 60, comment: '', overlapMode: 1 },
        { reserveId: 103, title: '終了した制御番組', startAt: PAST - 2 * HOUR, endAt: PAST, stationName: '試験用テレビ', channelId: 100001, programId: 2003, enabled: true, priority: 2, tuijyuu: true, pittari: false, startMarginSec: null, endMarginSec: null, comment: '', overlapMode: 0 },
    ],
};

/** 予約画面の EDCB 制御の欄 (見出し「EDCB の予約」で絞る。表示専用の「(表示のみ)」とは別) */
const edcbControlOverview = page => page.locator('.v-card').filter({ has: page.locator('.v-card-title', { hasText: /^EDCB の予約$/ }) });

/**
 * 指定のメソッド・パスの要求を捕捉する (本文は postDataJSON)。削除は本文なしでもパスで拾う
 * @param page: Page
 * @param method: string
 * @param pathPrefix: string
 * @return { path: string; body: any }[]
 */
const captureRequests = (page, method, pathPrefix) => {
    const captured = [];
    page.on('request', request => {
        if (request.method() !== method) return;
        const url = new URL(request.url());
        if (url.pathname.startsWith(pathPrefix) === false) return;
        captured.push({ path: url.pathname, body: request.postDataJSON() });
    });

    return captured;
};

/** EDCB の動作状況 (何もしていない) */
const idleActivity = { watching: true, serverStatus: 'normal', events: [], tuners: [], recent: { errorCount: 0, warnCount: 0, items: [] } };

/** 録画中・失敗の通知・目立たない通知を含む動作状況 */
const busyActivity = {
    watching: true,
    serverStatus: 'recording',
    events: [
        { count: 12, kind: '録画の終了', time: now - 60000, message: 'チューナーのオープンに失敗しました', level: 'error', minor: false },
        { count: 11, kind: '予約情報の更新', time: now - 120000, message: '予約情報の更新', level: 'info', minor: true },
        { count: 10, kind: '録画の開始', time: now - 3600000, message: '録画開始 ニュース', level: 'info', minor: false },
    ],
    recent: {
        errorCount: 1,
        warnCount: 2,
        items: [
            { id: 9, title: '直近で失敗した番組', startAt: now - 3600000, endAt: now - 1800000, stationName: '試験用テレビ', fileName: 'x.ts', drops: 0, scrambles: 0, recStatus: 7, statusLabel: 'チューナー不足', comment: 'チューナー不足のため失敗しました', level: 'error', protect: false },
        ],
    },
    tuners: [
        { tunerId: 65537, tunerName: 'BonDriver_NetworkProxy_00_Fukushima.dll', recording: true, epgCap: false, drop: 12, scramble: 3, signalLevel: 23.4, reserveId: 101, title: '制御できる番組', stationName: '試験用テレビ', startAt: now - 600000, endAt: now + 3000000 },
    ],
};

/** 制御モードの予約画面を開くためのスタブ (予約画面の既定 + EDCB 制御) */
const stubEdcbControlPage = (mockApi, { status = controlStatus, reserves = controlReserves } = {}) => {
    stubReservesPage(mockApi);
    mockApi.set('GET /api/edcb/status', { json: status });
    mockApi.set('GET /api/edcb/control/reserves', { json: reserves });
    mockApi.set('GET /api/edcb/control/activity', { json: idleActivity });
    mockApi.set('GET /api/edcb/control/tuners', { json: { now, hours: 1, tuners: [] } });
    mockApi.set('POST /api/edcb/control/reserves', { status: 201, json: { reserveId: 104 } });
    mockApi.set('PUT /api/edcb/control/reserves/101', { json: { code: 200 } });
    mockApi.set('PUT /api/edcb/control/reserves/102', { json: { code: 200 } });
    mockApi.set('DELETE /api/edcb/control/reserves/101', { json: { code: 200 } });
    mockApi.set('DELETE /api/edcb/control/reserves/102', { json: { code: 200 } });
};

test('予約画面の EDCB 制御: 無効化は {enabled:false} を PUTし、削除は確認後 DELETE、設定は変更項目だけ送る', async ({ page, mockApi }) => {
    stubEdcbControlPage(mockApi);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');

    const overview = edcbControlOverview(page);
    await expect(overview).toBeVisible();
    await expect(overview).toContainText('EDCB が録画します');

    // 終了済み (103) を除き開始日時の昇順で 2 件
    await expect(overview.locator('tbody tr')).toHaveCount(2);
    await expect(overview.locator('tbody tr').nth(0)).toContainText('制御できる番組');
    await expect(overview.locator('tbody tr').nth(1)).toContainText('無効な制御番組');

    // 無効な行は「無効」「一部録画」のチップと薄表示
    const disabledRow = overview.locator('tbody tr').filter({ hasText: '無効な制御番組' });
    await expect(disabledRow).toContainText('無効');
    await expect(disabledRow).toContainText('一部録画');

    const puts = captureRequests(page, 'PUT', '/api/edcb/control/reserves/');
    const deletes = captureRequests(page, 'DELETE', '/api/edcb/control/reserves/');

    // 無効化 → PUT の本文が { enabled: false }
    const enabledRow = overview.locator('tbody tr').filter({ hasText: '制御できる番組' });
    await enabledRow.getByRole('button', { name: '無効化' }).click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].path).toBe('/api/edcb/control/reserves/101');
    expect(puts[0].body).toEqual({ enabled: false });

    // 削除: キャンセルなら DELETE を送らない
    await enabledRow.getByRole('button', { name: '削除' }).click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'EDCB の予約を削除しますか?' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'キャンセル' }).click();
    await expect(confirm).toBeHidden();
    expect(deletes.length).toBe(0);

    // 削除: 確認後に DELETE
    await enabledRow.getByRole('button', { name: '削除' }).click();
    await confirm.getByRole('button', { name: '削除' }).click();
    await expect.poll(() => deletes.length).toBe(1);
    expect(deletes[0].path).toBe('/api/edcb/control/reserves/101');

    // 設定: 開始マージンだけ変えて保存 → 変更したマージンだけ送る (優先度・追従・ぴったりは送らない)
    await disabledRow.getByRole('button', { name: '設定' }).click();
    const setting = page.getByRole('dialog').filter({ hasText: 'EDCB の予約を設定' });
    await expect(setting).toBeVisible();
    await setting.locator('input[type="number"]').first().fill('90');
    await setting.getByRole('button', { name: '保存' }).click();
    await expect.poll(() => puts.length).toBe(2);
    expect(puts[1].path).toBe('/api/edcb/control/reserves/102');
    expect(puts[1].body).toEqual({ startMarginSec: 90, endMarginSec: 60 });
});

test('予約画面の EDCB 制御: allowControl:false では操作ボタンがない (表示専用)', async ({ page, mockApi }) => {
    stubReservesPage(mockApi);
    mockApi.set('GET /api/edcb/status', { json: { configured: true, showReserves: true, allowImport: true, allowControl: false } });
    mockApi.set('GET /api/edcb/reserves', { json: overviewReserves });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');

    // 表示専用の欄は出るが、操作ボタンはない
    const overview = edcbOverview(page);
    await expect(overview).toBeVisible();
    await expect(overview.getByRole('button', { name: '無効化' })).toHaveCount(0);
    await expect(overview.getByRole('button', { name: '有効化' })).toHaveCount(0);
    await expect(overview.getByRole('button', { name: '設定', exact: true })).toHaveCount(0);
    await expect(overview.getByRole('button', { name: '削除', exact: true })).toHaveCount(0);
    // 制御モードの見出しは出ない
    await expect(edcbControlOverview(page)).toHaveCount(0);
});

/** 番組ダイアログのテスト用の番組表 (1 局 1 番組) */
const guideSchedule = programId => [
    {
        channel: { id: 101, serviceId: 101, networkId: 1, name: '試験用チャンネル', channelType: 'GR', type: 0x01, hasLogoData: false },
        programs: [{ id: programId, channelId: 101, startAt: now + 30 * 60000, endAt: now + 90 * 60000, name: `番組 ${programId}`, genre1: 0, genre2: null }],
    },
];

/** 番組表を開き、番組ダイアログまで開くためのスタブと操作 */
const stubGuidePage = (mockApi, { status, reserves, schedule }) => {
    mockApi.set('GET /api/schedules', { json: schedule });
    mockApi.set('GET /api/reserves/lists', { json: { normal: [], conflicts: [], skips: [], overlaps: [] } });
    mockApi.set('GET /api/schedules/toru-status', { json: { enabled: false } });
    mockApi.set('GET /api/schedules/toru-counts', { json: { counts: [] } });
    mockApi.set('GET /api/reminders', { json: { reminders: [] } });
    mockApi.set('GET /api/edcb/status', { json: status });
    mockApi.set('GET /api/edcb/control/reserves', { json: reserves });
};

test('番組表: EDCB で予約済み (有効) の番組に印が付き、無効な予約や allowControl:false では付かない', async ({ page, mockApi }) => {
    await page.clock.install({ time: now });
    const schedule = [
        {
            channel: { id: 101, serviceId: 101, networkId: 1, name: '試験用チャンネル', channelType: 'GR', type: 0x01, hasLogoData: false },
            programs: [
                { id: 4001, channelId: 101, startAt: now + 30 * 60000, endAt: now + 60 * 60000, name: '有効に予約', genre1: 0, genre2: null },
                { id: 4002, channelId: 101, startAt: now + 60 * 60000, endAt: now + 90 * 60000, name: '無効な予約', genre1: 0, genre2: null },
                { id: 4003, channelId: 101, startAt: now + 90 * 60000, endAt: now + 120 * 60000, name: '予約なし', genre1: 0, genre2: null },
            ],
        },
    ];
    const reserveItem = (reserveId, programId, enabled) => ({ reserveId, title: `r${reserveId}`, startAt: now, endAt: now + 1, stationName: 'x', channelId: 101, programId, enabled, priority: 2, tuijyuu: true, pittari: false, startMarginSec: null, endMarginSec: null, comment: '', overlapMode: 0 });
    stubGuidePage(mockApi, { status: controlStatus, reserves: { reserves: [reserveItem(1, 4001, true), reserveItem(2, 4002, false)] }, schedule });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/guide');

    await expect(page.locator('[data-program-id="4001"]')).toHaveClass(/has-edcb/);
    await expect(page.locator('[data-program-id="4002"]')).not.toHaveClass(/has-edcb/);
    await expect(page.locator('[data-program-id="4003"]')).not.toHaveClass(/has-edcb/);
});

test('番組表: allowControl:false では EDCB の印を出さず、予約一覧も取りに行かない', async ({ page, mockApi }) => {
    await page.clock.install({ time: now });
    stubGuidePage(mockApi, { status: { configured: true, showReserves: true, allowImport: true, allowControl: false }, reserves: { reserves: [] }, schedule: guideSchedule(4010) });
    const requests = [];
    page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/edcb/control/reserves') requests.push(request.url());
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/guide');
    await expect(page.locator('[data-program-id="4010"]')).toBeVisible();
    await expect(page.locator('.has-edcb')).toHaveCount(0);
    expect(requests.length).toBe(0);
});

test('番組ダイアログ: allowControl で録画先を選べる。EDCB を選ぶと POST は {programId}', async ({ page, mockApi }) => {
    await page.clock.install({ time: now });
    stubGuidePage(mockApi, { status: controlStatus, reserves: { reserves: [] }, schedule: guideSchedule(3001) });
    mockApi.set('GET /api/reminders/program/3001', { json: { reminder: null } });
    mockApi.set('POST /api/edcb/control/reserves', { status: 201, json: { reserveId: 104 } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/guide');

    // 番組を押してダイアログを開く
    await page.locator('[data-program-id="3001"]').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // 録画先の選択が出て、既定は EPGStation (予約ボタンは「EPGStation で予約」)
    await expect(dialog.getByRole('button', { name: 'EPGStation で予約', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '録画先 EPGStation' })).toHaveClass(/v-btn--active/);
    // EDCB を選ぶと予約ボタンが「EDCB で予約」に変わる
    await dialog.getByRole('button', { name: '録画先 EDCB' }).click();
    const edcbAdd = dialog.getByRole('button', { name: 'EDCB で予約', exact: true });
    await expect(edcbAdd).toBeVisible();

    const posts = captureRequests(page, 'POST', '/api/edcb/control/reserves');
    await edcbAdd.click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0].body).toEqual({ programId: 3001 });
});

test('番組ダイアログ: 予約済みなら「EDCB で予約済み」と無効化・削除が出る', async ({ page, mockApi }) => {
    await page.clock.install({ time: now });
    stubGuidePage(mockApi, { status: controlStatus, reserves: controlReserves, schedule: guideSchedule(2001) });
    mockApi.set('GET /api/reminders/program/2001', { json: { reminder: null } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/guide');

    await page.locator('[data-program-id="2001"]').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // programId 2001 は予約済み (有効) → 「EDCB で予約済み」+ 無効化 + 削除
    await expect(dialog.getByText('EDCB で予約済み')).toBeVisible();
    await expect(dialog.getByRole('button', { name: '無効化' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'EDCB の予約を削除' })).toBeVisible();
    // EDCB を選ぶと、予約済みなので予約ボタンは押せない
    await dialog.getByRole('button', { name: '録画先 EDCB' }).click();
    await expect(dialog.getByRole('button', { name: 'EDCB で予約', exact: true })).toBeDisabled();
});

test('番組ダイアログ: 設定の既定の録画先が EDCB なら最初から EDCB が選ばれる', async ({ page, mockApi }) => {
    await page.addInitScript(() => {
        localStorage.setItem('settings', JSON.stringify({ defaultRecorder: 'edcb' }));
    });
    await page.clock.install({ time: now });
    stubGuidePage(mockApi, { status: controlStatus, reserves: { reserves: [] }, schedule: guideSchedule(3004) });
    mockApi.set('GET /api/reminders/program/3004', { json: { reminder: null } });
    mockApi.set('POST /api/edcb/control/reserves', { status: 201, json: { reserveId: 105 } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/guide');

    await page.locator('[data-program-id="3004"]').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: '録画先 EDCB' })).toHaveClass(/v-btn--active/);
    const posts = captureRequests(page, 'POST', '/api/edcb/control/reserves');
    await dialog.getByRole('button', { name: 'EDCB で予約', exact: true }).click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0].body).toEqual({ programId: 3004 });
});

test('番組ダイアログ: 既定が EDCB でも allowControl:false なら EPGStation の「予約」だけ', async ({ page, mockApi }) => {
    await page.addInitScript(() => {
        localStorage.setItem('settings', JSON.stringify({ defaultRecorder: 'edcb' }));
    });
    await page.clock.install({ time: now });
    stubGuidePage(mockApi, { status: { configured: true, showReserves: true, allowImport: true, allowControl: false }, reserves: { reserves: [] }, schedule: guideSchedule(3005) });
    mockApi.set('GET /api/reminders/program/3005', { json: { reminder: null } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/guide');

    await page.locator('[data-program-id="3005"]').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: '予約', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '録画先 EDCB' })).toHaveCount(0);
});

test('番組ダイアログ: allowControl:false では既存の「予約」ボタンのままで EDCB の操作がない', async ({ page, mockApi }) => {
    await page.clock.install({ time: now });
    stubGuidePage(mockApi, { status: { configured: true, showReserves: true, allowImport: true, allowControl: false }, reserves: { reserves: [] }, schedule: guideSchedule(3002) });
    mockApi.set('GET /api/reminders/program/3002', { json: { reminder: null } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/guide');

    await page.locator('[data-program-id="3002"]').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // 既存の「予約」ボタンは従来どおり (改名されない)
    await expect(dialog.getByRole('button', { name: '予約', exact: true })).toBeVisible();
    // EDCB の操作は出ない
    await expect(dialog.getByText('EDCB (別の録画ソフト) での予約')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'EDCB で予約' })).toHaveCount(0);
});

test('番組ダイアログ: EDCB 予約が 409 のときはスナックバーで理由を出す', async ({ page, mockApi }) => {
    await page.clock.install({ time: now });
    stubGuidePage(mockApi, { status: controlStatus, reserves: { reserves: [] }, schedule: guideSchedule(3003) });
    mockApi.set('GET /api/reminders/program/3003', { json: { reminder: null } });
    mockApi.set('POST /api/edcb/control/reserves', { status: 409, json: { code: 409, message: 'EdcbControlConflict: reserve 1' } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/guide');

    await page.locator('[data-program-id="3003"]').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '録画先 EDCB' }).click();
    await dialog.getByRole('button', { name: 'EDCB で予約', exact: true }).click();

    // 409 は「すでに EDCB で予約されています」
    await expect(page.locator('.snackbar .text')).toContainText('この番組はすでに EDCB で予約されています。');
});

test('予約画面: EDCB の一覧の取得が遅いあいだは「読み込み中」を出し、取れたら一覧に変わる', async ({ page, mockApi }) => {
    stubEdcbControlPage(mockApi);
    await page.route('**/api/edcb/control/reserves', async route => {
        if (route.request().method() !== 'GET') return route.fallback();
        await new Promise(resolve => setTimeout(resolve, 1500));
        await route.fulfill({ json: controlReserves });
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');

    const overview = edcbControlOverview(page);
    await expect(overview.getByText('EDCB の予約を読み込み中')).toBeVisible();
    await expect(overview.locator('tbody tr')).toHaveCount(2);
    await expect(overview.getByText('EDCB の予約を読み込み中')).toHaveCount(0);
});

test('予約画面: EDCB の状況に、録画中の状態・チューナー・失敗の通知が出る (目立たない通知は隠す)', async ({ page, mockApi }) => {
    stubEdcbControlPage(mockApi);
    mockApi.set('GET /api/edcb/control/activity', { json: busyActivity });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');

    const card = page.getByTestId('edcb-activity');
    await expect(card).toBeVisible();
    await expect(card.getByText('録画中', { exact: true }).first()).toBeVisible();
    // チューナー: 名前 (.dll なし)・録画している番組・ドロップなどの品質
    await expect(card.getByText('BonDriver_NetworkProxy_00_Fukushima')).toBeVisible();
    await expect(card.getByText('制御できる番組 (試験用テレビ)')).toBeVisible();
    await expect(card.getByText('ドロップ 12 / スクランブル 3 / 信号 23.4')).toBeVisible();
    // 失敗の通知は出て、目立たない予約情報の更新は既定で隠す
    await expect(card.getByText('チューナーのオープンに失敗しました')).toBeVisible();
    await expect(card.getByText('録画開始 ニュース')).toBeVisible();
    await expect(card.getByText('予約情報の更新', { exact: true })).toHaveCount(0);
    // 直近 24 時間の録画結果の要約と、失敗した番組
    const recent = card.getByTestId('edcb-recent');
    await expect(recent.getByText('直近 24 時間: 失敗 1 / 注意 2')).toBeVisible();
    await expect(recent.getByText('直近で失敗した番組')).toBeVisible();
    // スイッチで出せる
    await card.getByLabel('予約情報の更新も表示').click();
    await expect(card.locator('.event-message', { hasText: '予約情報の更新' })).toBeVisible();
});

test('予約画面: EDCB の状況が取れなければ欄を出さず、予約の一覧は出る', async ({ page, mockApi }) => {
    stubEdcbControlPage(mockApi);
    mockApi.set('GET /api/edcb/control/activity', { status: 502, json: { code: 502, message: 'EdcbRequestFailed: x' } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');

    await expect(edcbControlOverview(page)).toBeVisible();
    await expect(page.getByTestId('edcb-activity')).toHaveCount(0);
});

test('予約画面: allowControl:false では EDCB の状況を出さない (取りにも行かない)', async ({ page, mockApi }) => {
    stubEdcbControlPage(mockApi, { status: { configured: true, showReserves: true, allowImport: true, allowControl: false } });
    const requests = [];
    page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/edcb/control/activity') requests.push(request.url());
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');
    await expect(page.getByTestId('edcb-activity')).toHaveCount(0);
    expect(requests.length).toBe(0);
});

test('予約画面: 狭い画面 (320px) でも EDCB の状況が横スクロールしない', async ({ page, mockApi }) => {
    stubEdcbControlPage(mockApi);
    mockApi.set('GET /api/edcb/control/activity', { json: busyActivity });
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/#/reserves');
    await expect(page.getByTestId('edcb-activity')).toBeVisible();
    await expectNoPageOverflow(page);
});

// EDCB の録画結果・自動予約 (EDCB 連携ページ。edcb.allowControl のとき)
const resultItems = [
    { id: 3, title: '失敗した番組', startAt: now - 2 * HOUR, endAt: now - 1.5 * HOUR, stationName: '試験用テレビ', fileName: 'a.ts', drops: 0, scrambles: 0, recStatus: 7, statusLabel: 'チューナー不足', comment: 'チューナー不足のため失敗しました', level: 'error', protect: false },
    { id: 2, title: '別フォルダの番組', startAt: now - 4 * HOUR, endAt: now - 3 * HOUR, stationName: '試験用テレビ', fileName: 'b.ts', drops: 1234, scrambles: 2, recStatus: 11, statusLabel: '別フォルダへ保存', comment: '録画終了（空き容量不足で別フォルダへの保存が発生）', level: 'warn', protect: false },
    { id: 1, title: '正常な番組', startAt: now - 6 * HOUR, endAt: now - 5 * HOUR, stationName: '試験用テレビ', fileName: 'c.ts', drops: 0, scrambles: 0, recStatus: 1, statusLabel: '正常', comment: '録画終了', level: 'info', protect: false },
];
const resultsAll = { total: 3, errorCount: 1, warnCount: 1, allCount: 3, results: resultItems };
const autoAdds = {
    autoAdds: [
        { id: 1, keyword: 'ニュース', notKeyword: '再放送|ダイジェスト', disabled: false, regExp: true, titleOnly: true, caseSensitive: false, aimai: false, serviceCount: 2, contentCount: 0, dateCount: 7, addCount: 5, priority: 2, recEnabled: true },
        { id: 2, keyword: '', notKeyword: '', disabled: true, regExp: false, titleOnly: false, caseSensitive: false, aimai: false, serviceCount: 0, contentCount: 1, dateCount: 0, addCount: 0, priority: 3, recEnabled: false },
    ],
    manualAdds: [{ id: 9, title: '定例の番組', stationName: '試験用テレビ', daysOfWeek: [1, 5], startSec: 25200, durationSec: 1800, priority: 2, recEnabled: true }],
};

const stubInfoPanels = mockApi => {
    stubEdcb(mockApi, { status: { json: controlStatus } });
    mockApi.set('GET /api/edcb/control/results', { json: resultsAll });
    mockApi.set('GET /api/edcb/control/results/3', { json: { ...resultItems[0], errInfo: '2026/12/12 08:33:17 Drop:0 Scramble:0 Signal: 67.00', programInfo: '番組の説明' } });
    mockApi.set('GET /api/edcb/control/autoadds', { json: autoAdds });
    mockApi.set('GET /api/edcb/control/tuners', { json: { now, hours: 24, tuners: [] } });
    mockApi.set('GET /api/channels', { json: [testChannel] });
};

test('EDCB 連携: 録画結果に状態・コメント・ドロップが出て、行を開くとログが出る', async ({ page, mockApi }) => {
    stubInfoPanels(mockApi);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');

    const panel = page.getByTestId('edcb-results');
    await expect(panel).toBeVisible();
    await expect(panel.getByText('失敗 1')).toBeVisible();
    await expect(panel.getByText('注意 1')).toBeVisible();
    await expect(panel.getByText('全 3 件')).toBeVisible();
    await expect(panel.getByText('チューナー不足のため失敗しました')).toBeVisible();
    await expect(panel.getByText('ドロップ 1,234 / スクランブル 2')).toBeVisible();
    await expect(panel.getByText('30分 ・').first()).toBeVisible();

    // 行を開く → 詳細 (録画中のログ・番組情報)
    await panel.getByRole('button', { name: '失敗した番組 の詳細を開く' }).click();
    const dialog = page.getByRole('dialog');
    // 録画中のログは整形して出る (原文は折りたたみ)
    await expect(dialog.getByTestId('edcb-rec-log').getByText('2026/12/12 08:33:17')).toBeVisible();
    await expect(dialog.getByTestId('edcb-rec-log').getByText('信号 67〜67 (平均 67)')).toBeVisible();
    await expect(dialog.getByText('番組の説明')).toBeVisible();
});

test('EDCB 連携: 録画結果の絞り込みは API の filter を変えて取り直す', async ({ page, mockApi }) => {
    stubInfoPanels(mockApi);
    const filters = [];
    await page.route('**/api/edcb/control/results?*', async route => {
        filters.push(new URL(route.request().url()).searchParams.get('filter'));
        await route.fulfill({ json: { ...resultsAll, total: 1, results: [resultItems[0]] } });
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');
    const panel = page.getByTestId('edcb-results');
    await expect(panel).toBeVisible();

    await panel.getByRole('button', { name: '失敗のみ' }).click();
    await expect.poll(() => filters.includes('error')).toBe(true);
    await expect(panel.getByText('別フォルダの番組')).toHaveCount(0);
});

test('EDCB 連携: 自動予約にキーワード・条件・無効の印・曜日指定の自動予約が出る', async ({ page, mockApi }) => {
    stubInfoPanels(mockApi);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');

    const panel = page.getByTestId('edcb-autoadds');
    await expect(panel).toBeVisible();
    await expect(panel.getByText('EPG 自動予約 2 件')).toBeVisible();
    await expect(panel.getByText('ニュース', { exact: true })).toBeVisible();
    await expect(panel.getByText('正規表現・番組名のみ')).toBeVisible();
    await expect(panel.getByText('(キーワードなし)')).toBeVisible();
    await expect(panel.getByText('無効', { exact: true })).toBeVisible();
    await expect(panel.getByText('月・金 07:00 (30分) 試験用テレビ')).toBeVisible();
    // 除外キーワードは折りたたみ
    await panel.getByText('除外キーワード (10 文字)').click();
    await expect(panel.getByText('再放送|ダイジェスト')).toBeVisible();
});

test('EDCB 連携: allowControl:false では録画結果・自動予約を出さず、取りにも行かない', async ({ page, mockApi }) => {
    stubEdcb(mockApi);
    const requests = [];
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path === '/api/edcb/control/results' || path === '/api/edcb/control/autoadds') requests.push(path);
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');
    await expect(page.getByTestId('edcb-results')).toHaveCount(0);
    await expect(page.getByTestId('edcb-autoadds')).toHaveCount(0);
    expect(requests.length).toBe(0);
});

test('EDCB 連携: 録画結果が取れなければ欄を出さず、ほかの機能は使える', async ({ page, mockApi }) => {
    stubInfoPanels(mockApi);
    mockApi.set('GET /api/edcb/control/results', { status: 502, json: { code: 502, message: 'EdcbRequestFailed: x' } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');
    await expect(page.getByTestId('edcb-autoadds')).toBeVisible();
    await expect(page.getByTestId('edcb-results')).toHaveCount(0);
});

test('EDCB 連携: 録画結果と自動予約が幅 320px で横スクロールしない', async ({ page, mockApi }) => {
    stubInfoPanels(mockApi);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/#/edcb');
    await expect(page.getByTestId('edcb-results')).toBeVisible();
    await expect(page.getByTestId('edcb-autoadds')).toBeVisible();
    await expectNoPageOverflow(page);
});

for (const width of [320, 390]) {
    test(`予約画面の EDCB 制御の欄が幅 ${width}px で横スクロールしない`, async ({ page, mockApi }) => {
        stubEdcbControlPage(mockApi);
        await page.setViewportSize({ width, height: 800 });
        await page.goto('/#/reserves');

        const overview = edcbControlOverview(page);
        await expect(overview).toBeVisible();
        await expect(overview.locator('tbody tr')).toHaveCount(2);
        // 操作ボタンが押せる幅の中に収まる
        await expectInViewport(overview.locator('tbody tr').first().getByRole('button', { name: '無効化' }));
        await expectNoPageOverflow(page);
    });
}

test('EDCB new reservation advanced options are sent atomically on mobile', async ({page,mockApi})=>{
    await page.clock.install({time:now});
    stubGuidePage(mockApi,{status:controlStatus,reserves:{reserves:[]},schedule:guideSchedule(3011)});
    mockApi.set('GET /api/reminders/program/3011',{json:{reminder:null}});
    mockApi.set('GET /api/edcb/control/tuners',{json:{now,hours:1,tuners:[{tunerId:123,name:'Test tuner',reserveCount:0,inUse:false,reserves:[]}]}});
    mockApi.set('POST /api/edcb/control/reserves',{status:201,json:{reserveId:106}});
    await page.setViewportSize({width:390,height:800});
    await page.goto('/#/guide');
    await page.locator('[data-program-id="3011"]').click();
    const dialog=page.getByRole('dialog');
    await dialog.getByRole('button',{name:'録画先 EDCB'}).click();
    await dialog.getByRole('button',{name:'EDCB 録画設定',exact:true}).click();
    await dialog.getByRole('combobox',{name:'EDCB 録画モード',exact:true}).press('ArrowDown');
    await page.getByRole('option',{name:'全サービス',exact:true}).click();
    await dialog.getByRole('checkbox',{name:'ワンセグも録画'}).check();
    await dialog.getByRole('button',{name:'チューナー一覧を取得'}).click();
    await expect(dialog.getByText('チューナー 1 件取得済み',{exact:true})).toBeVisible();
    await dialog.getByRole('combobox',{name:'EDCB チューナー',exact:true}).press('ArrowDown');
    await page.getByRole('option',{name:'Test tuner (#123)',exact:true}).click();
    await dialog.getByRole('checkbox',{name:'録画マージンを指定'}).check();
    await dialog.getByRole('spinbutton',{name:'EDCB 開始マージン (秒)'}).fill('15');
    await dialog.getByRole('spinbutton',{name:'EDCB 終了マージン (秒)'}).fill('30');
    const posts=captureRequests(page,'POST','/api/edcb/control/reserves');
    await dialog.getByRole('button',{name:'EDCB で予約',exact:true}).click();
    await expect.poll(()=>posts.length).toBe(1);
    expect(posts[0].body).toEqual({programId:3011,priority:2,recMode:0,serviceDataMode:'default',
        tuijyuu:true,pittari:false,continueRec:false,partialRec:true,tunerId:123,startMarginSec:15,endMarginSec:30});
});
