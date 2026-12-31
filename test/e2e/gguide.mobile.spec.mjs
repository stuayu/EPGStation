import { expect, test, expectNoPageOverflow } from './fixtures.mjs';

test('番組表からGガイド補完番組を開き、詳細と出典を表示し予約を出さない', async ({ page, mockApi }) => {
    const now = Date.parse('2026-12-30T09:10:00+09:00');
    await page.clock.setFixedTime(now);
    const channel = {
        id: 100101,
        serviceId: 101,
        networkId: 1,
        name: '試験放送',
        channelType: 'GR',
        type: 1,
        hasLogoData: false,
    };
    const program = {
        id: -3021977339831,
        channelId: channel.id,
        startAt: now + 600000,
        endAt: now + 4200000,
        name: '補完番組の表示テスト',
        source: 'gguide',
        extended: '番組の詳細本文 https://example.com/program',
        genre1: 1,
        isFree: false,
    };
    const responses = {
        'GET /api/channels': [channel],
        'GET /api/schedules': [{ channel, programs: [program] }],
        'GET /api/reserves/lists': { normal: [], conflicts: [], skips: [], overlaps: [] },
        'GET /api/reminders': { reminders: [] },
        'GET /api/schedules/toru-counts': { counts: [] },
        'GET /api/schedules/toru-status': { enabled: false },
        'GET /api/program-thumbnail': { image: null },
        'GET /api/edcb/status': { enabled: false, allowControl: false },
        [`GET /api/schedules/detail/${program.id}`]: {
            ...program,
            gGuide: {
                eid: '987654',
                gcn: '1201',
                ebisId: 'demo_public',
                longDesc: '放送の詳しい説明',
                talents: ['出演者A'],
            },
        },
    };
    for (const [key, json] of Object.entries(responses)) mockApi.set(key, { json });
    await page.goto('/#/guide');
    const cell = page.locator(`[data-program-id="${program.id}"]`).first();
    await expect(cell.locator('.source-badge')).toHaveText('Gガイド');
    await cell.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Gガイド', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /予約|録画設定/ })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: '番組詳細', exact: true })).toBeVisible();
    await expect(dialog.getByText('番組の詳細本文')).toHaveCount(0);
    await dialog.getByRole('button', { name: '番組詳細', exact: true }).click();
    await expect(dialog.getByText('番組の詳細本文')).toBeVisible();
    await expect(dialog.getByRole('link', { name: 'https://example.com/program' })).toHaveAttribute('href', 'https://example.com/program');
    await expect(dialog.getByText('放送の詳しい説明')).toBeVisible();
    await expect(dialog.getByText('出演者A')).toBeVisible();
    await expect(dialog.getByRole('link', { name: '番組表.Gガイド' })).toHaveAttribute(
        'href',
        'https://bangumi.org/tv_events/demo_public?gcn=1201&eid=987654',
    );
    await expectNoPageOverflow(page);
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    await expect(dialog).toHaveCount(0);
});
