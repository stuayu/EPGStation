import { expect, expectNoPageOverflow, test } from './fixtures.mjs';

// 予約の引き継ぎ (番組ダイアログ: EPGStation → EDCB) とルールのコピー (ルール一覧: EPGStation → EDCB)

const now = Date.parse('2026-10-01T12:00:00+09:00');
const controlStatus = { configured: true, showReserves: false, allowImport: false, allowControl: true };
const offStatus = { configured: true, showReserves: true, allowImport: true, allowControl: false };

const capture = (page, method, path) => {
    const calls = [];
    page.on('request', request => {
        if (request.method() !== method) return;
        const url = new URL(request.url());
        if (url.pathname !== path) return;
        calls.push({ query: url.search, body: method === 'GET' ? null : request.postDataJSON() });
    });

    return calls;
};

const guideSchedule = programId => [
    {
        channel: { id: 101, serviceId: 101, networkId: 1, name: '試験用チャンネル', channelType: 'GR', type: 0x01, hasLogoData: false },
        programs: [{ id: programId, channelId: 101, startAt: now + 30 * 60000, endAt: now + 90 * 60000, name: `番組 ${programId}`, genre1: 0, genre2: null }],
    },
];

const stubGuide = (mockApi, { status, programId, reserve }) => {
    mockApi.set('GET /api/schedules', { json: guideSchedule(programId) });
    mockApi.set('GET /api/reserves/lists', { json: { normal: reserve === undefined ? [] : [reserve], conflicts: [], skips: [], overlaps: [] } });
    mockApi.set('GET /api/schedules/toru-status', { json: { enabled: false } });
    mockApi.set('GET /api/schedules/toru-counts', { json: { counts: [] } });
    mockApi.set('GET /api/reminders', { json: { reminders: [] } });
    mockApi.set('GET /api/reminders/program/' + programId, { json: { reminder: null } });
    mockApi.set('GET /api/edcb/status', { json: status });
    mockApi.set('GET /api/edcb/control/reserves', { json: { reserves: [] } });
};

const openProgram = async (page, programId) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/guide');
    await page.locator(`[data-program-id="${programId}"]`).click();
    const dialog = page.getByRole('dialog').first();
    await expect(dialog).toBeVisible();

    return dialog;
};

test('番組ダイアログ: EPGStation の手動予約を EDCB へ引き継ぐ (確認 → POST、成功の文)', async ({ page, mockApi }) => {
    await page.clock.install({ time: now });
    stubGuide(mockApi, { status: controlStatus, programId: 5001, reserve: { reserveId: 55, programId: 5001 } });
    mockApi.set('POST /api/edcb/control/takeover', { json: { takenOver: true, createdReserveId: 77, failure: null } });
    const posts = capture(page, 'POST', '/api/edcb/control/takeover');

    const dialog = await openProgram(page, 5001);
    await dialog.getByRole('button', { name: 'EDCB へ引き継ぐ' }).click();
    const confirm = page.getByTestId('takeover-dialog');
    await expect(confirm).toBeVisible();
    // キャンセルでは送らない
    await confirm.getByRole('button', { name: 'キャンセル' }).click();
    await expect(confirm).toBeHidden();
    expect(posts.length).toBe(0);

    await dialog.getByRole('button', { name: 'EDCB へ引き継ぐ' }).click();
    await page.getByTestId('takeover-dialog').getByRole('button', { name: '引き継ぐ' }).click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0].body).toEqual({ direction: 'toEdcb', reserveId: 55 });
    await expect(page.getByTestId('takeover-dialog').getByText('EDCB へ引き継ぎました')).toBeVisible();
});

test('番組ダイアログ: 引き継ぎが二重録画の恐れで終わったときは、手動で消す旨を強く出す', async ({ page, mockApi }) => {
    await page.clock.install({ time: now });
    stubGuide(mockApi, { status: controlStatus, programId: 5002, reserve: { reserveId: 56, programId: 5002 } });
    mockApi.set('POST /api/edcb/control/takeover', { json: { takenOver: false, createdReserveId: 78, failure: 'DuplicateRisk', reason: 'cancel failed' } });

    const dialog = await openProgram(page, 5002);
    await dialog.getByRole('button', { name: 'EDCB へ引き継ぐ' }).click();
    await page.getByTestId('takeover-dialog').getByRole('button', { name: '引き継ぐ' }).click();
    await expect(page.getByTestId('takeover-dialog').getByText('二重録画になります')).toBeVisible();
    await expect(page.getByTestId('takeover-dialog').locator('.v-alert--variant-tonal.text-error, .v-alert').first()).toBeVisible();
});

test('番組ダイアログ: 引き継ぎの失敗 (502) は理由を出し、予約はそのまま', async ({ page, mockApi }) => {
    await page.clock.install({ time: now });
    stubGuide(mockApi, { status: controlStatus, programId: 5003, reserve: { reserveId: 57, programId: 5003 } });
    mockApi.set('POST /api/edcb/control/takeover', { status: 502, json: { code: 502, message: 'EdcbRequestFailed: down' } });

    const dialog = await openProgram(page, 5003);
    await dialog.getByRole('button', { name: 'EDCB へ引き継ぐ' }).click();
    await page.getByTestId('takeover-dialog').getByRole('button', { name: '引き継ぐ' }).click();
    await expect(page.getByTestId('takeover-dialog').getByRole('status')).toBeVisible();
    await expect(page.getByTestId('takeover-dialog').getByRole('button', { name: '閉じる' })).toBeVisible();
});

test('番組ダイアログ: EDCB の操作が許可されていない・予約がない・ルールの予約では「EDCB へ引き継ぐ」を出さない', async ({ page, mockApi }) => {
    await page.clock.install({ time: now });
    stubGuide(mockApi, { status: offStatus, programId: 5004, reserve: { reserveId: 58, programId: 5004 } });
    const dialog = await openProgram(page, 5004);
    await expect(dialog.getByRole('button', { name: '削除' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'EDCB へ引き継ぐ' })).toHaveCount(0);
});

test('番組ダイアログ: ルールの予約には引き継ぎを出さない', async ({ page, mockApi }) => {
    await page.clock.install({ time: now });
    stubGuide(mockApi, { status: controlStatus, programId: 5005, reserve: { reserveId: 59, programId: 5005, ruleId: 3 } });
    const dialog = await openProgram(page, 5005);
    await expect(dialog.getByRole('button', { name: /除外|ルール/ }).first()).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'EDCB へ引き継ぐ' })).toHaveCount(0);
});

const ruleItem = {
    id: 3,
    isTimeSpecification: false,
    searchOption: { keyword: 'ニュース', name: true },
    reserveOption: { enable: true, allowEndLack: true, avoidDuplicate: false },
    reservesCnt: 2,
};

const stubRules = (mockApi, status) => {
    mockApi.set('GET /api/rules', { json: { rules: [ruleItem], total: 1 } });
    mockApi.set('GET /api/rules/keyword', { json: { items: [] } });
    mockApi.set('GET /api/channels', { json: [] });
    mockApi.set('GET /api/edcb/status', { json: status });
    mockApi.set('GET /api/edcb/control/autoadds', { json: { autoAdds: [], manualAdds: [] } });
};

const previewOk = { ok: true, unsupported: [], keyword: 'ニュース', notKeyword: '', serviceCount: 0, genreCount: 1, timeCount: 0, priority: 2, enabled: true };

test('ルール一覧: メニューの「EDCB へコピー」で下見を確認してコピーする (既定はルールを無効にする)', async ({ page, mockApi }) => {
    stubRules(mockApi, controlStatus);
    mockApi.set('GET /api/edcb/control/rule-copy', { json: previewOk });
    mockApi.set('POST /api/edcb/control/rule-copy', { json: { copied: true, createdId: 88, failure: null } });
    const previews = capture(page, 'GET', '/api/edcb/control/rule-copy');
    const posts = capture(page, 'POST', '/api/edcb/control/rule-copy');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');

    await page.locator('.menu-button').first().click();
    await page.getByTestId('rule-copy-to-edcb').click();
    const dialog = page.getByTestId('edcb-rule-copy-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('キーワード: ニュース')).toBeVisible();
    await expect(dialog.getByText('ジャンル: 1 件')).toBeVisible();
    expect(previews[0].query).toContain('direction=ruleToEdcb');
    expect(previews[0].query).toContain('id=3');

    await dialog.getByRole('button', { name: 'コピーする' }).click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0].body).toEqual({ direction: 'ruleToEdcb', id: 3, disableSource: true });
    await expect(dialog.getByText('EDCB の自動予約 としてコピーし、EPGStation のルール は無効にしました')).toBeVisible();
});

test('ルール一覧: コピー元を無効にしない指定では二重録画の注意が出る。変換できないルールはコピーできない', async ({ page, mockApi }) => {
    stubRules(mockApi, controlStatus);
    mockApi.set('GET /api/edcb/control/rule-copy', { json: previewOk });
    mockApi.set('POST /api/edcb/control/rule-copy', { json: { copied: true, createdId: 88, failure: null } });
    const posts = capture(page, 'POST', '/api/edcb/control/rule-copy');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');
    await page.locator('.menu-button').first().click();
    await page.getByTestId('rule-copy-to-edcb').click();
    const dialog = page.getByTestId('edcb-rule-copy-dialog');
    await dialog.getByLabel(/コピー元の.*を無効にする/).uncheck();
    await dialog.getByRole('button', { name: 'コピーする' }).click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0].body.disableSource).toBe(false);
    await expect(dialog.getByText('二重録画')).toBeVisible();

    // 変換できない下見
    mockApi.set('GET /api/edcb/control/rule-copy', { json: { ...previewOk, ok: false, unsupported: ['無料放送のみの指定'] } });
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await page.locator('.menu-button').first().click();
    await page.getByTestId('rule-copy-to-edcb').click();
    const bad = page.getByTestId('edcb-rule-copy-dialog');
    await expect(bad.getByText('コピーできない条件があります')).toBeVisible();
    await expect(bad.getByText('無料放送のみの指定')).toBeVisible();
    await expect(bad.getByRole('button', { name: 'コピーする' })).toBeDisabled();
});

test('ルール一覧: EDCB の操作が許可されていなければメニューに「EDCB へコピー」を出さない', async ({ page, mockApi }) => {
    stubRules(mockApi, offStatus);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');
    await page.locator('.menu-button').first().click();
    await expect(page.getByText('複製')).toBeVisible();
    await expect(page.getByTestId('rule-copy-to-edcb')).toHaveCount(0);
});

test('ルール一覧: コピーのダイアログが幅 320px で横にはみ出さない', async ({ page, mockApi }) => {
    stubRules(mockApi, controlStatus);
    mockApi.set('GET /api/edcb/control/rule-copy', { json: previewOk });
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/#/rule');
    await page.locator('.menu-button').first().click();
    await page.getByTestId('rule-copy-to-edcb').click();
    await expect(page.getByTestId('edcb-rule-copy-dialog')).toBeVisible();
    await expectNoPageOverflow(page);
});
