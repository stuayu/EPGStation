import { expect, expectNoPageOverflow, test } from './fixtures.mjs';

const now = Date.parse('2026-12-01T12:00:00+09:00');
const job = (over = {}) => ({
    id: 1,
    deviceId: 1,
    objectId: 'rec1',
    resourceIndex: 1,
    title: '再開を試す番組',
    mode: 'move',
    state: 'RECOVERY_REQUIRED',
    totalBytes: 1000,
    transferredBytes: 1000,
    outputPath: null,
    sha256: null,
    finalizeSent: true,
    protectionBefore: null,
    protectionAfter: null,
    meta: null,
    error: 'IO_ERROR',
    recordedId: null,
    attempts: 1,
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    finishedAt: null,
    bytesPerSec: null,
    ...over,
});
const events = [{ id: 1, jobId: 1, at: now, state: 'RECOVERY_REQUIRED', message: '完了を確認できない' }];

const stubTransfers = (mockApi, current) => {
    mockApi.set('GET /api/transfers', { json: { total: 1, items: [current] } });
    mockApi.set('GET /api/transfers/1', { json: { job: current, events } });
    mockApi.set('GET /api/transfers/receive/status', { json: null });
};

const openDetail = async page => {
    await page.goto('/#/transfers');
    await page.getByText('再開を試す番組').first().click();
    return page.getByRole('dialog');
};

test('要確認のジョブは確認のうえ再開を依頼し、結果を通知する', async ({ page, mockApi }) => {
    stubTransfers(mockApi, job());
    const posts = [];
    page.on('request', request => {
        if (request.method() === 'POST' && /\/api\/transfers\/\d+\/resume$/.test(new URL(request.url()).pathname)) posts.push(request.url());
    });
    mockApi.set('POST /api/transfers/1/resume', { json: job() });
    const dialog = await openDetail(page);
    const resume = dialog.getByRole('button', { name: /再開/ });
    await expect(resume).toBeEnabled();

    // 確認を取り消せば何も送らない
    page.once('dialog', confirmation => confirmation.dismiss());
    await resume.click();
    await page.waitForTimeout(200);
    expect(posts).toHaveLength(0);

    page.once('dialog', confirmation => {
        expect(confirmation.message()).toContain('最終化');
        void confirmation.accept();
    });
    await resume.click();
    await expect(page.getByText('再開を開始しました')).toBeVisible();
    expect(posts).toHaveLength(1);
});

test('再開を断られたら原因を通知し、確認待ちのまま手動解決の手段を残す', async ({ page, mockApi }) => {
    stubTransfers(mockApi, job());
    const dialog = await openDetail(page);
    const resume = dialog.getByRole('button', { name: /再開/ });

    for (const [status, code, text] of [
        [409, 'RESUME_UNAVAILABLE', '再開に必要な情報が残っていません'],
        [409, 'DEVICE_BUSY', '同じ機器で別の転送が動いています'],
        [503, 'SIDECAR_UNAVAILABLE', 'DLNA の通信用プロセスが利用できない'],
    ]) {
        mockApi.set('POST /api/transfers/1/resume', { status, json: { code: status, message: code } });
        page.once('dialog', confirmation => void confirmation.accept());
        await resume.click();
        await expect(page.getByText(text)).toBeVisible();
    }
    await expect(dialog.getByRole('button', { name: '取り込む (完了扱い)' })).toBeEnabled();
    await expect(dialog.getByRole('button', { name: '失敗として閉じる' })).toBeEnabled();
});

test('要確認でないジョブと受信ジョブでは再開できず、理由を表示する', async ({ page, mockApi }) => {
    stubTransfers(mockApi, job({ state: 'FAILED', finalizeSent: false }));
    const failed = await openDetail(page);
    await expect(failed.getByRole('button', { name: /再開/ })).toBeDisabled();
    await expect(failed.getByText('再開: 要確認の状態のジョブだけ再開できます')).toBeVisible();
});

test('ダビング受信の要確認ジョブは再開できず、手動解決を案内する', async ({ page, mockApi }) => {
    stubTransfers(mockApi, job({ mode: 'receive', deviceId: null, objectId: null }));
    const dialog = await openDetail(page);
    await expect(dialog.getByRole('button', { name: /再開/ })).toBeDisabled();
    await expect(dialog.getByText(/再開: ダビング受信は再開できません/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: '失敗として閉じる' })).toBeEnabled();
});

test('320px でも詳細ダイアログの操作ボタンは画面内に収まる', async ({ page, mockApi }) => {
    stubTransfers(mockApi, job());
    await page.setViewportSize({ width: 320, height: 640 });
    const dialog = await openDetail(page);
    const resume = dialog.getByRole('button', { name: /再開/ });
    await resume.scrollIntoViewIfNeeded();
    await expect(resume).toBeVisible();
    const box = await resume.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    await expectNoPageOverflow(page);
});
