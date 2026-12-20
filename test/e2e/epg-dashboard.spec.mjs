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

// EDCB の状況ウィジェット
const edcbWidgetLayout = {
    schemaVersion: 1,
    revision: 1,
    widgets: [
        {
            id: 'test-edcb-activity',
            type: 'edcbActivity',
            x: 0,
            y: 0,
            w: 12,
            h: 4,
            settings: { kind: 'edcbActivity', customTitle: '', limit: 5 },
            settingsSchemaVersion: 1,
        },
    ],
};
const edcbLayoutSettings = {
    ...layoutSettings,
    defaults: { ...layoutSettings.defaults, layouts: { mobile: edcbWidgetLayout, tablet: edcbWidgetLayout, desktop: edcbWidgetLayout } },
};
const edcbBusyActivity = {
    watching: true,
    serverStatus: 'recording',
    events: [
        { count: 12, kind: '録画の終了', time: initialTime - 60000, message: 'チューナーのオープンに失敗しました', level: 'error', minor: false },
        { count: 11, kind: '予約情報の更新', time: initialTime - 120000, message: '予約情報の更新', level: 'info', minor: true },
    ],
    recent: { errorCount: 2, warnCount: 0, items: [{ id: 9, title: '失敗した番組', startAt: initialTime - 3600000, endAt: initialTime - 1800000, stationName: '局', fileName: 'x.ts', drops: 0, scrambles: 0, recStatus: 12, statusLabel: '録画開始に失敗', comment: '録画開始処理に失敗しました', level: 'error', protect: false }] },
    tuners: [
        { tunerId: 65537, tunerName: 'BonDriver_X.dll', recording: true, epgCap: false, drop: 3, scramble: 0, signalLevel: 20, reserveId: 1, title: '録画中の番組', stationName: '試験局', startAt: initialTime - 1000, endAt: initialTime + 600000 },
    ],
};

const stubEdcbDashboard = mockApi => {
    mockApi.set('GET /api/dashboard', { json: emptyDashboard });
    mockApi.set('GET /api/dashboard/layouts', { json: edcbLayoutSettings });
    mockApi.set('GET /api/watch-history', { json: { records: [], total: 0 } });
};

test('ダッシュボードの EDCB の状況: 録画中・チューナー・失敗の通知を出し、目立たない通知は隠す', async ({ page, mockApi }) => {
    await page.clock.install({ time: initialTime });
    await page.setViewportSize({ width: 1280, height: 900 });
    stubEdcbDashboard(mockApi);
    mockApi.set('GET /api/edcb/status', { json: { configured: true, showReserves: false, allowImport: false, allowControl: true } });
    mockApi.set('GET /api/edcb/control/activity', { json: edcbBusyActivity });

    await page.goto('/#/');
    const widget = page.getByTestId('edcb-activity-widget');
    await expect(widget).toBeVisible();
    await expect(widget.getByText('録画中', { exact: true }).first()).toBeVisible();
    await expect(widget.getByText('録画中の番組 (試験局)')).toBeVisible();
    await expect(widget.getByText('ドロップ 3 / スクランブル 0 / 信号 20.0')).toBeVisible();
    await expect(widget.getByText('チューナーのオープンに失敗しました')).toBeVisible();
    await expect(widget.getByText('予約情報の更新', { exact: true })).toHaveCount(0);
    // 直近 24 時間の失敗の要約
    await expect(widget.getByTestId('edcb-recent-widget').getByText('直近 24 時間: 失敗 2')).toBeVisible();
    await expect(widget.getByTestId('edcb-recent-widget').getByText('失敗した番組')).toBeVisible();
});

test('ダッシュボードの EDCB の状況: EDCB の操作が許可されていなければ利用できない旨を出し、取りに行かない', async ({ page, mockApi }) => {
    await page.clock.install({ time: initialTime });
    await page.setViewportSize({ width: 1280, height: 900 });
    stubEdcbDashboard(mockApi);
    mockApi.set('GET /api/edcb/status', { json: { configured: true, showReserves: true, allowImport: false, allowControl: false } });
    const requests = [];
    page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/edcb/control/activity') requests.push(request.url());
    });

    await page.goto('/#/');
    await expect(page.getByText('EDCB の操作が許可されていません', { exact: false })).toBeVisible();
    expect(requests.length).toBe(0);
});
