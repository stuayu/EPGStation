import { expect, test } from './fixtures.mjs';

const initialTime = Date.parse('2026-10-01T03:00:00.000Z');
const upcomingStart = initialTime + 30_000;
const upcomingEnd = upcomingStart + 30 * 60_000;

const emptyDashboard = {
    recording: { records: [], total: 0 },
    recentlyRecorded: { records: [], total: 0 },
    upcomingReserves: { reserves: [], total: 0 },
    reserveCounts: { normal: 0, conflicts: 0, skips: 0, overlaps: 0 },
};

const oneUpcomingWidget = {
    schemaVersion: 1,
    revision: 1,
    widgets: [
        {
            id: 'test-upcoming-programs',
            type: 'upcomingPrograms',
            x: 0,
            y: 0,
            w: 12,
            h: 4,
            settings: { kind: 'upcomingPrograms', customTitle: '', limit: 10, hours: 24, genre: -1, channelType: 'all' },
            settingsSchemaVersion: 1,
        },
    ],
};

const inheritedLayout = {
    mode: 'inherit',
    layout: null,
    baseDefaultRevision: 1,
    updatedAt: initialTime,
    revision: 0,
};

const layoutSettings = {
    authMode: 'anonymous',
    defaults: {
        revision: 1,
        layouts: { mobile: oneUpcomingWidget, tablet: oneUpcomingWidget, desktop: oneUpcomingWidget },
        updatedAt: initialTime,
        updatedBy: null,
    },
    personal: { mobile: inheritedLayout, tablet: inheritedLayout, desktop: inheritedLayout },
    effective: {},
};

const schedule = [
    {
        channel: {
            id: 101,
            serviceId: 101,
            networkId: 1,
            name: '試験用チャンネル',
            channelType: 'GR',
            type: 0x01,
            hasLogoData: false,
        },
        programs: [
            {
                id: 1001,
                channelId: 101,
                startAt: upcomingStart,
                endAt: upcomingEnd,
                name: '開始時刻をまたぐ放送予定',
                genre1: 0,
                genre2: null,
            },
        ],
    },
];

test('放送予定の表示は開始時刻を過ぎると消え、非表示中のポーリングを復帰時に補う', async ({ page, mockApi }) => {
    await page.clock.install({ time: initialTime });
    await page.setViewportSize({ width: 1280, height: 900 });

    mockApi.set('GET /api/dashboard', { json: emptyDashboard });
    mockApi.set('GET /api/dashboard/layouts', { json: layoutSettings });
    mockApi.set('GET /api/schedules', { json: schedule });
    mockApi.set('GET /api/schedules/toru-status', {
        json: { enabled: true, setupState: 'ready', regions: [21], updatedAt: initialTime, stale: false, refreshing: false, lastError: null },
    });
    mockApi.set('GET /api/schedules/toru-counts', { json: { counts: [] } });
    mockApi.set('GET /api/watch-history', { json: { records: [], total: 0 } });

    let scheduleRequestCount = 0;
    page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/schedules') scheduleRequestCount += 1;
    });

    await page.goto('/#/');
    await expect(page.getByText('開始時刻をまたぐ放送予定', { exact: true })).toBeVisible();
    await expect.poll(() => scheduleRequestCount).toBe(1);

    await page.evaluate(() => {
        let state = 'visible';
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
        window.setEpgTestVisibility = value => {
            state = value;
            document.dispatchEvent(new Event('visibilitychange'));
        };
        window.setEpgTestVisibility('hidden');
    });

    await page.clock.fastForward(60_001);
    await expect.poll(() => scheduleRequestCount).toBe(1);

    await page.evaluate(() => window.setEpgTestVisibility('visible'));
    await expect.poll(() => scheduleRequestCount).toBe(2);
    await expect(page.getByText('条件に合う放送予定の番組はありません', { exact: true })).toBeVisible();
    await expect(page.getByText('開始時刻をまたぐ放送予定', { exact: true })).toHaveCount(0);
});
