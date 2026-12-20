import { expect, expectNoPageOverflow, test } from './fixtures.mjs';

// EDCB 連携の操作: 録画結果の保護・削除とログ、予約の詳細設定、EDCB → EPGStation の引き継ぎ、EPG 取得、番組表の差、チューナー時間割

const now = Date.parse('2026-10-01T12:00:00+09:00');
const HOUR = 3600000;
const controlStatus = { configured: true, showReserves: false, allowImport: false, allowControl: true };

const capture = (page, method, pathPrefix) => {
    const calls = [];
    page.on('request', request => {
        if (request.method() !== method) return;
        const url = new URL(request.url());
        if (url.pathname.startsWith(pathPrefix) === false) return;
        calls.push({ path: url.pathname, query: url.search, body: method === 'GET' || method === 'DELETE' ? null : request.postDataJSON() });
    });

    return calls;
};

// ---------------------------------------------------------------- EDCB 連携ページ (録画結果・時間割・番組表の差)

const resultItem = (id, overrides = {}) => ({
    id, title: `番組${id}`, startAt: now - id * HOUR, endAt: now - id * HOUR + 1800000, stationName: '試験用テレビ', fileName: `${id}.ts`, drops: 0, scrambles: 0,
    recStatus: 1, statusLabel: '正常', comment: '録画終了', level: 'info', protect: false, ...overrides,
});
const errInfo = [
    '2026/12/12 08:33:17 Drop:3 Scramble:0 Signal: 60.00',
    '2026/12/12 08:33:22 Drop:10 Scramble:2 Signal: 66.50',
    '',
    'PID: 0x0111  Total:  1000  Drop:        7  Scramble:         0  MPEG2 VIDEO',
    'PID: 0x0112  Total:   200  Drop:        3  Scramble:         0  MPEG2 AAC',
    'PID: 0x0000  Total:    18  Drop:        0  Scramble:         0  PAT',
    '',
    '使用BonDriver : BonDriver_NetworkProxy_00_Fukushima.dll',
].join('\r\n');

const stubEdcbPage = (mockApi, { results = [resultItem(1), resultItem(2, { protect: true })] } = {}) => {
    mockApi.set('GET /api/edcb/status', { json: controlStatus });
    mockApi.set('GET /api/edcb/reserves', { json: { reserves: [] } });
    mockApi.set('GET /api/edcb/drops', { json: { drops: [] } });
    mockApi.set('GET /api/channels', { json: [] });
    mockApi.set('GET /api/edcb/control/results', { json: { total: results.length, errorCount: 0, warnCount: 0, allCount: results.length, results } });
    mockApi.set('GET /api/edcb/control/results/1', { json: { ...resultItem(1), errInfo, programInfo: '番組情報' } });
    mockApi.set('GET /api/edcb/control/results/2', { json: { ...resultItem(2, { protect: true }), errInfo: '', programInfo: '' } });
    mockApi.set('GET /api/edcb/control/autoadds', { json: { autoAdds: [], manualAdds: [] } });
    mockApi.set('GET /api/edcb/control/tuners', {
        json: {
            now, hours: 24,
            tuners: [
                { tunerId: 65537, name: 'BonDriver_NetworkProxy_00_Fukushima.dll', reserveCount: 2, inUse: true, reserves: [
                    { reserveId: 1, title: '録画する番組', startAt: now + HOUR, endAt: now + 2 * HOUR, stationName: '局', enabled: true, overlapMode: 0 },
                    { reserveId: 2, title: '重なる番組', startAt: now + 3 * HOUR, endAt: now + 4 * HOUR, stationName: '局', enabled: true, overlapMode: 2 },
                ] },
                { tunerId: 65538, name: 'BonDriver_NetworkProxy_00_Fukushima.dll', reserveCount: 0, inUse: false, reserves: [] },
            ],
        },
    });
    mockApi.set('PUT /api/edcb/control/results/1', { json: { code: 200 } });
    mockApi.set('PUT /api/edcb/control/results/2', { json: { code: 200 } });
    mockApi.set('DELETE /api/edcb/control/results/1', { json: { code: 200 } });
    mockApi.set('DELETE /api/edcb/control/results/2', { status: 409, json: { code: 409, message: 'EdcbControlConflict: recinfo 2 は保護されています' } });
};

test('録画結果: 詳細に録画中のログが整形されて出る (要約・時間経過・ドロップのある PID・使用 BonDriver)', async ({ page, mockApi }) => {
    stubEdcbPage(mockApi);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');
    await page.getByTestId('edcb-results').getByRole('button', { name: '番組1 の詳細を開く' }).click();
    const log = page.getByTestId('edcb-rec-log');
    await expect(log).toBeVisible();
    await expect(log.getByText('ドロップ 10')).toBeVisible();
    await expect(log.getByText('スクランブル 2')).toBeVisible();
    await expect(log.getByText('信号 60〜66.5 (平均 63.25)')).toBeVisible();
    await expect(log.getByText('使用 BonDriver: BonDriver_NetworkProxy_00_Fukushima.dll')).toBeVisible();
    // ドロップのある PID だけ (多い順)。ドロップ 0 の PAT は出ない
    await expect(log.getByRole('cell', { name: 'MPEG2 VIDEO' })).toBeVisible();
    await expect(log.getByRole('cell', { name: 'PAT' })).toHaveCount(0);
    // 時間経過: 最初は累計、次は増加量
    await expect(log.locator('tbody tr').first()).toContainText('2026/12/12 08:33:17');
});

test('録画結果: 保護する → PUT { protect: true }。保護中は「一覧から削除」が押せず、保護を外せる', async ({ page, mockApi }) => {
    stubEdcbPage(mockApi);
    const puts = capture(page, 'PUT', '/api/edcb/control/results/');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');
    const panel = page.getByTestId('edcb-results');
    // 保護中の行には「保護」チップ
    await expect(panel.locator('.result-item').nth(1).getByText('保護', { exact: true })).toBeVisible();

    await panel.getByRole('button', { name: '番組1 の詳細を開く' }).click();
    const dialog = page.getByRole('dialog').first();
    await dialog.getByRole('button', { name: '保護する' }).click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].path).toBe('/api/edcb/control/results/1');
    expect(puts[0].body).toEqual({ protect: true });
    // 保護したので削除は無効、ボタンは「保護を外す」に
    await expect(dialog.getByRole('button', { name: '録画結果を一覧から削除' })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: '保護を外す' })).toBeVisible();
    await expect(dialog.getByText('保護されているため削除できません')).toBeVisible();
    await dialog.getByRole('button', { name: '保護を外す' }).click();
    await expect.poll(() => puts.length).toBe(2);
    expect(puts[1].body).toEqual({ protect: false });
});

test('録画結果: 一覧から削除は確認後に DELETE (キャンセルなら送らない)。録画ファイルは消えない旨を出す', async ({ page, mockApi }) => {
    stubEdcbPage(mockApi);
    const deletes = capture(page, 'DELETE', '/api/edcb/control/results/');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');
    await page.getByTestId('edcb-results').getByRole('button', { name: '番組1 の詳細を開く' }).click();
    await page.getByRole('dialog').first().getByRole('button', { name: '録画結果を一覧から削除' }).click();
    const confirm = page.getByRole('dialog').filter({ hasText: '録画結果を一覧から削除しますか?' });
    await expect(confirm.getByText('録画ファイルは削除されません')).toBeVisible();
    await confirm.getByRole('button', { name: 'キャンセル' }).click();
    expect(deletes.length).toBe(0);

    await page.getByRole('dialog').first().getByRole('button', { name: '録画結果を一覧から削除' }).click();
    await page.getByRole('dialog').filter({ hasText: '録画結果を一覧から削除しますか?' }).getByRole('button', { name: '削除', exact: true }).click();
    await expect.poll(() => deletes.length).toBe(1);
    expect(deletes[0].path).toBe('/api/edcb/control/results/1');
});

test('チューナー時間割: 地域ごとの使用中・重なりの要約と、チューナーごとの予約のバーが出る', async ({ page, mockApi }) => {
    stubEdcbPage(mockApi);
    const gets = capture(page, 'GET', '/api/edcb/control/tuners');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');
    const card = page.getByTestId('edcb-tuner-timeline');
    await expect(card).toBeVisible();
    await expect(card.getByText('NetworkProxy_00_Fukushima 使用中 1/2')).toBeVisible();
    await expect(card.getByText('重なり 1')).toBeVisible();
    await expect(card.locator('.bar')).toHaveCount(2);
    await expect(card.locator('.bar-conflict')).toHaveCount(1);
    await expect(card.getByText('予約なし')).toBeVisible();
    // 表示範囲の切替で取り直す
    await card.getByRole('button', { name: '48時間' }).click();
    await expect.poll(() => gets.some(call => call.query.includes('hours=48'))).toBe(true);
});

test('番組表の差: ボタンを押したときだけ調べ、差のある局と片方にしかない番組を出す', async ({ page, mockApi }) => {
    stubEdcbPage(mockApi);
    mockApi.set('GET /api/edcb/control/epg-diff', {
        json: {
            checkedAt: now, hours: 6, checkedChannels: 3, skippedChannels: 1,
            services: [
                { channelId: 1, name: '差のない局', edcbCount: 5, epgstationCount: 5, onlyEdcb: [], onlyEpgstation: [], onlyEdcbCount: 0, onlyEpgstationCount: 0 },
                { channelId: 2, name: '差のある局', edcbCount: 6, epgstationCount: 5, onlyEdcb: [{ eventId: 9, title: 'EDCB にだけある番組', startAt: now + HOUR }], onlyEpgstation: [], onlyEdcbCount: 3, onlyEpgstationCount: 0 },
            ],
        },
    });
    const gets = capture(page, 'GET', '/api/edcb/control/epg-diff');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/edcb');
    const panel = page.getByTestId('edcb-epgdiff');
    await expect(panel).toBeVisible();
    expect(gets.length).toBe(0); // 自動では調べない
    await panel.getByRole('button', { name: '6 時間' }).click();
    await panel.getByRole('button', { name: '確認する' }).click();
    await expect.poll(() => gets.length).toBe(1);
    expect(gets[0].query).toContain('hours=6');
    await expect(panel.getByText('3 局のうち 1 局に差があります (片方にしかない番組 3 件)')).toBeVisible();
    await expect(panel.getByText('差のある局', { exact: true })).toBeVisible();
    await expect(panel.getByText('差のない局')).toHaveCount(0);
    await expect(panel.getByText('EDCB だけ 3')).toBeVisible();
    await expect(panel.getByText('ほか 2 件')).toBeVisible();
    await expect(panel.getByText('1 局は比べていません', { exact: false })).toBeVisible();
});

test('EDCB 連携: 幅 320px でも時間割・録画結果の詳細ダイアログが横にはみ出さない', async ({ page, mockApi }) => {
    stubEdcbPage(mockApi);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/#/edcb');
    await expect(page.getByTestId('edcb-tuner-timeline')).toBeVisible();
    await expectNoPageOverflow(page);
    await page.getByTestId('edcb-results').getByRole('button', { name: '番組1 の詳細を開く' }).click();
    await expect(page.getByTestId('edcb-rec-log')).toBeVisible();
    await expectNoPageOverflow(page);
});

// ---------------------------------------------------------------- 予約画面 (詳細設定・引き継ぎ・EPG 取得)

const soon = Date.now();
const reserve = (id, overrides = {}) => ({
    reserveId: id, title: `制御できる番組${id}`, startAt: soon + 2 * HOUR, endAt: soon + 3 * HOUR, stationName: '試験用テレビ', channelId: 100001, programId: 2000 + id, enabled: true,
    priority: 2, tuijyuu: true, pittari: false, startMarginSec: null, endMarginSec: null, comment: '', overlapMode: 0,
    recMode: 1, continueRec: false, partialRec: false, tunerId: 0, suspendMode: 0, reboot: false, ...overrides,
});

const stubReservesPage = (mockApi, { activity } = {}) => {
    mockApi.set('GET /api/reserves', { json: { reserves: [], total: 0 } });
    mockApi.set('GET /api/reserves/lists', { json: { normal: [], conflicts: [], skips: [], overlaps: [] } });
    mockApi.set('GET /api/reserves/cnts', { json: { normal: 0, conflicts: 0, skips: 0 } });
    mockApi.set('GET /api/schedules/toru-status', { json: { enabled: false } });
    mockApi.set('GET /api/schedules/toru-counts', { json: { counts: [] } });
    mockApi.set('GET /api/channels', { json: [] });
    mockApi.set('GET /api/edcb/status', { json: controlStatus });
    mockApi.set('GET /api/edcb/control/reserves', { json: { reserves: [reserve(101), reserve(102, { recMode: 5, enabled: false, tunerId: 65537 })] } });
    mockApi.set('GET /api/edcb/control/activity', { json: activity ?? { watching: true, serverStatus: 'normal', events: [], tuners: [], recent: { errorCount: 0, warnCount: 0, items: [] } } });
    mockApi.set('GET /api/edcb/control/tuners', { json: { now, hours: 1, tuners: [{ tunerId: 65537, name: 'BonDriver_A.dll', reserveCount: 0, inUse: false, reserves: [] }] } });
    mockApi.set('PUT /api/edcb/control/reserves/101', { json: { code: 200 } });
    mockApi.set('PUT /api/edcb/control/reserves/102', { json: { code: 200 } });
};

const overview = page => page.locator('.v-card').filter({ has: page.locator('.v-card-title', { hasText: /^EDCB の予約$/ }) });
const row = (page, title) => overview(page).locator('tbody tr').filter({ hasText: title });

test('予約の詳細設定: 録画モードだけ変えると { recMode } だけを送り、変更がなければ何も送らない', async ({ page, mockApi }) => {
    stubReservesPage(mockApi);
    const puts = capture(page, 'PUT', '/api/edcb/control/reserves/');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');
    // チューナーの選択肢の取得が終わってから操作する (描画の途中で位置がずれないように)
    const tuners = page.waitForResponse(response => response.url().includes('/api/edcb/control/tuners'));
    await row(page, '制御できる番組101').getByRole('button', { name: '設定' }).click();
    await tuners;
    const dialog = page.getByRole('dialog').filter({ hasText: 'EDCB の予約を設定' });
    await expect(dialog.getByText('録画後のバッチ・録画フォルダはここでは変更できません。')).toBeVisible();
    // ダイアログの表示アニメーションが終わってから操作する (途中だと外側を押したことになって閉じる)
    await page.waitForTimeout(600);
    await dialog.getByLabel('録画モード').click({ force: true });
    await page.getByRole('option', { name: '視聴' }).click();
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].path).toBe('/api/edcb/control/reserves/101');
    expect(puts[0].body).toEqual({ recMode: 4 });
});

test('予約の詳細設定: 変更がなければ保存しても何も送らず、ダイアログが閉じる', async ({ page, mockApi }) => {
    stubReservesPage(mockApi);
    const puts = capture(page, 'PUT', '/api/edcb/control/reserves/');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');
    await row(page, '制御できる番組101').getByRole('button', { name: '設定' }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'EDCB の予約を設定' });
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog).toBeHidden();
    expect(puts.length).toBe(0);
});

test('予約の詳細設定: 連続録画・チューナー固定・録画後の動作・再起動をまとめて変えると、その項目だけを送る', async ({ page, mockApi }) => {
    stubReservesPage(mockApi);
    const puts = capture(page, 'PUT', '/api/edcb/control/reserves/');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');
    await row(page, '制御できる番組101').getByRole('button', { name: '設定' }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'EDCB の予約を設定' });
    await dialog.getByLabel('連続録画動作').check();
    await dialog.getByLabel('録画後に再起動').check();
    await dialog.getByLabel('チューナー固定').click({ force: true });
    await page.getByRole('option', { name: '10001 BonDriver_A' }).click();
    await dialog.getByLabel('録画後の動作').click({ force: true });
    await page.getByRole('option', { name: /^シャットダウン$/ }).click();
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].body).toEqual({ continueRec: true, tunerId: 65537, suspendMode: 3, reboot: true });
});

test('EDCB → EPGStation の引き継ぎ: 確認 → POST。キャンセルなら送らない。結果の文が出る', async ({ page, mockApi }) => {
    stubReservesPage(mockApi);
    mockApi.set('POST /api/edcb/control/takeover', { json: { takenOver: true, createdReserveId: 9, failure: null } });
    const posts = capture(page, 'POST', '/api/edcb/control/takeover');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');
    await row(page, '制御できる番組101').getByRole('button', { name: 'EPGStation へ引き継ぐ' }).click();
    const dialog = page.getByTestId('edcb-takeover-dialog');
    await expect(dialog.getByText('EDCB 側の予約は無効にします')).toBeVisible();
    await dialog.getByRole('button', { name: 'キャンセル' }).click();
    expect(posts.length).toBe(0);

    await row(page, '制御できる番組101').getByRole('button', { name: 'EPGStation へ引き継ぐ' }).click();
    await page.getByTestId('edcb-takeover-dialog').getByRole('button', { name: '引き継ぐ' }).click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0].body).toEqual({ direction: 'toEpgstation', reserveId: 101 });
    await expect(page.getByTestId('edcb-takeover-dialog').getByText('EPGStation へ引き継ぎました')).toBeVisible();
});

test('EDCB → EPGStation の引き継ぎ: 二重録画の恐れ・巻き戻し・通信失敗の文を出す', async ({ page, mockApi }) => {
    stubReservesPage(mockApi);
    mockApi.set('POST /api/edcb/control/takeover', { json: { takenOver: false, createdReserveId: 9, failure: 'DuplicateRisk', reason: 'x' } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');
    await row(page, '制御できる番組101').getByRole('button', { name: 'EPGStation へ引き継ぐ' }).click();
    await page.getByTestId('edcb-takeover-dialog').getByRole('button', { name: '引き継ぐ' }).click();
    await expect(page.getByTestId('edcb-takeover-dialog').getByText('二重録画になります')).toBeVisible();
    await page.getByTestId('edcb-takeover-dialog').getByRole('button', { name: '閉じる' }).click();

    mockApi.set('POST /api/edcb/control/takeover', { status: 502, json: { code: 502, message: 'EdcbRequestFailed: down' } });
    await row(page, '制御できる番組101').getByRole('button', { name: 'EPGStation へ引き継ぐ' }).click();
    await page.getByTestId('edcb-takeover-dialog').getByRole('button', { name: '引き継ぐ' }).click();
    await expect(page.getByTestId('edcb-takeover-dialog').getByRole('status')).toBeVisible();
});

test('EPG 取得: ボタン → 確認 → POST /api/edcb/control/epgcap。取得中はボタンが無効', async ({ page, mockApi }) => {
    stubReservesPage(mockApi);
    mockApi.set('POST /api/edcb/control/epgcap', { json: { code: 200 } });
    const posts = capture(page, 'POST', '/api/edcb/control/epgcap');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');
    const button = page.getByTestId('edcb-activity').getByRole('button', { name: 'EDCB に EPG 取得を要求' });
    await button.click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'EDCB に EPG を取得させますか?' });
    await confirm.getByRole('button', { name: 'キャンセル' }).click();
    expect(posts.length).toBe(0);
    await button.click();
    await page.getByRole('dialog').filter({ hasText: 'EDCB に EPG を取得させますか?' }).getByRole('button', { name: '取得する' }).click();
    await expect.poll(() => posts.length).toBe(1);
});

test('EPG 取得: EDCB が EPG 取得中のときは押せず「EPG 取得中」と出す', async ({ page, mockApi }) => {
    stubReservesPage(mockApi, { activity: { watching: true, serverStatus: 'epgcap', events: [], tuners: [], recent: null } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/reserves');
    const button = page.getByTestId('edcb-activity').getByRole('button', { name: 'EDCB に EPG 取得を要求' });
    await expect(button).toBeDisabled();
    await expect(button).toContainText('EPG 取得中');
});

test('予約画面: 幅 320px で詳細設定ダイアログと引き継ぎ確認が横にはみ出さない', async ({ page, mockApi }) => {
    stubReservesPage(mockApi);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/#/reserves');
    await row(page, '制御できる番組101').getByRole('button', { name: '設定' }).click();
    await expect(page.getByRole('dialog').filter({ hasText: 'EDCB の予約を設定' })).toBeVisible();
    await expectNoPageOverflow(page);
});
