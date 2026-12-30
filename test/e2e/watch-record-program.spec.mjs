import { expect, expectNoPageOverflow, test } from './fixtures.mjs';

// ライブ視聴画面から「この番組を録画」で既存の番組詳細ダイアログを開く。
// 画面を移る操作 (詳細・編集・検索など) は視聴中の再生を止めるため出さないことも確かめる。
const now = Date.now();
const channel = {
    id: 1,
    serviceId: 1,
    networkId: 1,
    name: '試験用テレビ',
    hasLogoData: false,
    channelType: 'GR',
    type: 0,
};
const program = {
    id: 501,
    channelId: 1,
    startAt: now - 600000,
    endAt: now + 1200000,
    isFree: true,
    name: '視聴中の番組',
    description: '視聴画面から録画予約できる番組です。',
};

test.beforeEach(async ({ mockApi }) => {
    mockApi.set('GET /api/streams', {
        json: {
            items: [
                {
                    streamId: 1,
                    type: 'hls',
                    mode: 0,
                    isEnable: true,
                    channelId: 1,
                    name: program.name,
                    startAt: program.startAt,
                    endAt: program.endAt,
                    description: program.description,
                },
            ],
        },
    });
    mockApi.set('GET /api/schedules/1', { json: [{ channel, programs: [program] }] });
    mockApi.set('GET /api/reserves/lists', { json: { normal: [], conflicts: [], skips: [], overlaps: [] } });
    mockApi.set('GET /api/recording', { json: { records: [], total: 0 } });
    mockApi.set('GET /api/edcb/status', { json: { allowControl: false } });
    mockApi.set('GET /api/reminders', { json: [] });
    mockApi.set('GET /api/reminders/program/501', { json: null });
    // 映像・付随情報は使わない (映像の取得は失敗させ、再生の起動に依存しないようにする)
    mockApi.set('GET /api/channels/1/logo', { status: 404, json: { message: 'not found' } });
    mockApi.set('GET /api/sns/accounts', { json: [] });
    mockApi.set('GET /api/schedules/broadcasting', { json: [] });
    mockApi.set('GET /api/channels/1/audio-tracks', { status: 500, json: { message: 'stub' } });
    mockApi.set('GET /api/streams/live/1/playback-options', { status: 500, json: { message: 'stub' } });
    mockApi.set('GET /api/streams/live/1/hls', { status: 500, json: { message: 'stub' } });
    mockApi.set('GET /api/schedules/toru-status', { status: 500, json: { message: 'stub' } });
    mockApi.set('GET /api/schedules/toru-counts', { status: 500, json: { message: 'stub' } });
});

test('視聴画面の番組情報から番組詳細を開け、画面を移る操作は出ない', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/#/onair/watch?type=hls&channel=1&mode=0');

    const record = page.getByRole('button', { name: 'この番組を録画' });
    await expect(record).toBeVisible();
    await record.click();

    const dialog = page.locator('.epgs-program-card');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('視聴中の番組');
    await expect(dialog.getByRole('button', { name: '予約', exact: true })).toBeVisible();
    for (const name of ['詳細', 'ルール', '編集', 'シリーズ', '検索']) {
        await expect(dialog.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
});

test('360px でも録画の操作が画面からはみ出さない', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/#/onair/watch?type=hls&channel=1&mode=0');
    const record = page.getByRole('button', { name: 'この番組を録画' });
    await expect(record).toBeVisible();
    const box = await record.boundingBox();
    expect(box).not.toBeNull();
    expect(box.x + box.width).toBeLessThanOrEqual(360);

    await record.click();
    await expect(page.locator('.epgs-program-card')).toBeVisible();
    await expectNoPageOverflow(page);
});
