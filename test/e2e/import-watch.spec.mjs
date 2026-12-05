import { expect, test } from './fixtures.mjs';

const now = Date.now();
const status = overrides => ({
    enabled: true,
    intervalSec: 300,
    realtime: true,
    onMissing: 'mark',
    missingGraceSec: 3600,
    onDirRemoved: 'keep',
    scanning: false,
    lastScanStartedAt: now - 130000,
    lastScanFinishedAt: now - 120000,
    lastScanDurationMs: 1500,
    lastScanImported: 2,
    lastScanFailed: 0,
    lastScanMarkedMissing: 1,
    lastScanMarkedDetached: 0,
    lastScanRestored: 0,
    lastScanDeleted: 0,
    lastScanError: null,
    nextScanAt: now + 180000,
    dirs: [
        { name: 'edcb', path: '/mnt/edcb/recorded', accessible: true, watching: true, candidateCount: 12, trackedCount: 10, missingCount: 1 },
        { name: 'nas', path: '/mnt/nas/tv', accessible: false, watching: false, candidateCount: null, trackedCount: 4, missingCount: 0 },
    ],
    ...overrides,
});
const item = (id, overrides = {}) => ({
    videoFileId: id,
    recordedId: 100 + id,
    dirName: 'edcb',
    filePath: `2026/${id}.ts`,
    name: `${id}`,
    size: 2147483648,
    status: null,
    statusAt: null,
    recordedName: `外部で録画した番組 ${id}`,
    channelId: 1,
    startAt: now,
    ...overrides,
});
const items = {
    items: [item(1, { status: 'missing', statusAt: now - 60000 }), item(2, { dirName: 'nas', status: 'detached', statusAt: now - 1000 }), item(3)],
    total: 3,
    counts: { all: 3, ok: 1, missing: 1, detached: 1 },
};

test('「取り込み」タブで、監視の状況・フォルダーの状態・取り込み済みの録画 (ファイルなし・設定から外れた) を確認できる', async ({ page, mockApi }) => {
    mockApi.set('GET /api/recorded/import/watch', { json: status() });
    mockApi.set('GET /api/recorded/import/items', { json: items });
    await page.goto('/#/recorded');
    await page.getByRole('tab', { name: '取り込み' }).click();

    const panel = page.getByTestId('import-watch');
    await expect(page.getByTestId('import-watch-summary')).toContainText('取り込み 2 件');
    await expect(page.getByTestId('import-watch-summary')).toContainText('ファイルなし 1 件');
    await expect(panel.locator('[data-dir="edcb"]')).toContainText('変更通知で監視中');
    await expect(panel.locator('[data-dir="nas"]')).toContainText('アクセスできない');
    await expect(page.getByTestId('import-watch-counts')).toContainText('全 3 件');
    await expect(page.getByTestId('import-item-1')).toContainText('ファイルなし');
    await expect(page.getByTestId('import-item-2')).toContainText('設定から外れた');
    await expect(page.getByTestId('import-item-3')).toContainText('2.0 GB');
    // 絞り込みは、サーバーへ状態を渡して取り直す
    const requested = page.waitForRequest(request => request.url().includes('/api/recorded/import/items') && request.url().includes('status=missing'));
    await page.getByTestId('import-watch-filter-status').click();
    await page.getByRole('option', { name: 'ファイルなし' }).click();
    await requested;
});

test('取り込みフォルダーが無いときは追加を促し、再走査は押せない', async ({ page, mockApi }) => {
    mockApi.set('GET /api/recorded/import/watch', { json: status({ enabled: false, lastScanFinishedAt: null, dirs: [] }) });
    mockApi.set('GET /api/recorded/import/items', { json: { items: [], total: 0, counts: { all: 0, ok: 0, missing: 0, detached: 0 } } });
    await page.goto('/#/recorded');
    await page.getByRole('tab', { name: '取り込み' }).click();

    await expect(page.getByTestId('import-watch-empty')).toBeVisible();
    await expect(page.getByTestId('import-watch-scan')).toBeDisabled();
    await expect(page.getByTestId('import-watch-no-items')).toBeVisible();
});

test('今すぐ再走査を押すと、サーバーへ依頼する', async ({ page, mockApi }) => {
    mockApi.set('GET /api/recorded/import/watch', { json: status() });
    mockApi.set('GET /api/recorded/import/items', { json: items });
    mockApi.set('POST /api/recorded/import/watch/scan', { json: { started: true } });
    await page.goto('/#/recorded');
    await page.getByRole('tab', { name: '取り込み' }).click();

    const posted = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/recorded/import/watch/scan');
    await page.getByTestId('import-watch-scan').click();
    await posted;
    await expect(page.getByText('再走査を始めました')).toBeVisible();
});

test('監視設定で、フォルダーと扱いを保存でき、外すフォルダーは警告する', async ({ page, mockApi }) => {
    mockApi.set('GET /api/recorded/import/watch', { json: status() });
    mockApi.set('GET /api/recorded/import/items', { json: items });
    mockApi.set('PUT /api/settings/system', { json: { settings: {}, requiresRestart: false, requiresRestartKeys: [] } });
    await page.goto('/#/recorded');
    await page.getByRole('tab', { name: '取り込み' }).click();
    await page.getByTestId('import-watch-open-settings').click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByTestId('import-watch-settings')).toBeVisible();
    // 2 行目 (nas) を外すと、設定から外したときの扱いが警告に出る
    await dialog.getByRole('button', { name: 'この行を削除' }).nth(1).click();
    await expect(dialog.getByText('nas を外します')).toBeVisible();

    let body;
    page.on('request', request => {
        if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/settings/system') body = request.postDataJSON();
    });
    await dialog.getByTestId('import-watch-save').click();
    await expect(page.getByText('保存しました')).toBeVisible();
    expect(body.config.importDirs).toEqual([{ name: 'edcb', path: '/mnt/edcb/recorded' }]);
    expect(body.config.importWatch).toBe(true);
    expect(body.config.importWatchOnMissing).toBe('mark');
    expect(body.config.importWatchOnDirRemoved).toBe('keep');
    expect(body.config.importWatchIntervalSec).toBe(300);
});

test('サーバーがフォルダーの設定を拒否したときは、理由を表示する', async ({ page, mockApi }) => {
    mockApi.set('GET /api/recorded/import/watch', { json: status() });
    mockApi.set('GET /api/recorded/import/items', { json: items });
    mockApi.set('PUT /api/settings/system', { status: 400, json: { message: 'ImportDirsInvalid:duplicated name: edcb' } });
    await page.goto('/#/recorded');
    await page.getByRole('tab', { name: '取り込み' }).click();
    await page.getByTestId('import-watch-open-settings').click();
    await page.getByRole('dialog').getByTestId('import-watch-save').click();

    await expect(page.getByText('フォルダーの設定が正しくありません: duplicated name: edcb')).toBeVisible();
});
