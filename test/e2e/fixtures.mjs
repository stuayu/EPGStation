import { expect, test as base } from '@playwright/test';

const now = Date.parse('2026-10-01T12:00:00+09:00');
export const longTitle = '初めての秋を訪ねて、海辺の小さな町と山里を結ぶ旅路に出る特別番組・完全版 第一話';
export const longFolder = '秋から冬にかけて記録した各地の自然と伝統行事を映した特集・地域別録画保存フォルダ';
export const deviceName = '居間で家族が使う地上波・衛星放送の録画レコーダー';

const recorded = {
    records: [
        {
            id: 1,
            channelId: 100001,
            channelName: '試験用テレビ',
            name: longTitle,
            description: '長いタイトルと録画時間が同時に表示されることを確認します。',
            startAt: now - 3600000,
            endAt: now - 1800000,
            isRecording: false,
            isEncoding: false,
            isProtected: false,
        },
        {
            id: 2,
            channelId: 100001,
            channelName: '試験用テレビ',
            name: '二つ目の録画番組',
            startAt: now - 1800000,
            endAt: now,
            isRecording: false,
            isEncoding: false,
            isProtected: false,
        },
    ],
    total: 2,
};

const dlnaStatus = {
    enabled: true,
    state: 'running',
    sidecarRunning: true,
    protocolVersion: 1,
    pydtcpipVersion: null,
    restartCount: 0,
    discoverIntervalSec: 300,
    lastDiscoverAt: now,
    lastError: null,
    dtcpCredentialsConfigured: false,
    capability: {
        dtcpSink: false,
        dtcpSource: false,
        dtcpSinkReason: null,
        dtcpSourceReason: null,
    },
};

const devices = [
    {
        id: 1,
        udn: 'uuid:test-recorder',
        friendlyName: deviceName,
        manufacturer: '模擬メーカー',
        modelName: 'テストレコーダー',
        modelNumber: 'E2E-001',
        firmware: null,
        location: 'http://127.0.0.1/device.xml',
        profile: 'generic',
        capabilities: {},
        online: true,
        lastSeenAt: now,
        lastSyncedAt: now,
        createdAt: now,
        updatedAt: now,
    },
];

const folder = {
    id: 1,
    deviceId: 1,
    objectId: 'folder-1',
    parentId: '0',
    kind: 'container',
    title: longFolder,
    upnpClass: 'object.container',
    metadata: {},
    protection: null,
    resources: [],
    durationSec: null,
    startAt: null,
    channelName: null,
    updatedAt: now,
    lastSeenSyncId: 1,
    stale: false,
};

export const api = {
    'GET /api/auth': { enabled: false, initialized: true, user: null, allowAnonymous: false },
    'GET /api/auth/media-token': { token: null },
    'GET /api/config': {
        broadcast: { GR: true },
        socketIOPort: 0,
        useDedicatedSocketIOPort: false,
        encode: [],
        recorded: ['録画'],
        urlscheme: { m2ts: {}, video: {}, download: {} },
        isEnableTSLiveStream: false,
        isEnableTSRecordedStream: false,
        isEnableEncodedRecordedStream: false,
        featureFlags: { seriesLibrary: false, clientSettingsSync: false },
    },
    'GET /api/channels': [],
    'GET /api/status': { mirakurun: { isAlive: true, checkedAt: now } },
    'GET /api/update': {
        currentVersion: '2.18.0-e2e',
        currentIsPrerelease: false,
        latestStable: null,
        latestPrerelease: null,
        availableRelease: null,
        availableChannel: null,
        checkedAt: now,
        checkError: null,
        branch: null,
        currentCommit: null,
        canUpdate: false,
        job: { status: 'idle', tag: null, step: null, startedAt: null, finishedAt: null, error: null, logs: [] },
    },
    'GET /api/version': { version: '2.18.0-e2e' },
    'GET /api/settings/config': { effective: {}, file: {}, overlay: {}, provenance: {}, fields: [] },
    'GET /api/recorded': recorded,
    'GET /api/recorded/options': { channels: [], genres: [] },
    'GET /api/rules/keyword': { items: [] },
    'GET /api/dlna/status': dlnaStatus,
    'GET /api/dlna/devices': devices,
};

export const test = base.extend({
    mockApi: async ({ context, page, baseURL }, use) => {
        const unhandled = [];
        const pageErrors = [];
        const responses = new Map();
        page.on('pageerror', error => {
            // ResizeObserver の「通知を配信しきれなかった」は、仕様上は無害な警告 (WebKit は error イベントとして出す)。
            // 画面の動作には影響しないので、未処理例外としては数えない。それ以外の例外は従来どおり失敗にする。
            if (error.message === 'ResizeObserver loop completed with undelivered notifications.') return;
            pageErrors.push(error.message);
        });
        await context.routeWebSocket(/.*/, socket => socket.close());
        await context.route('**/*', async route => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.origin !== baseURL) return route.abort();
            // このスイートでは明示的な HTTP 操作を検証する。
            if (url.pathname.startsWith('/socket.io/')) return route.abort();
            if (!url.pathname.startsWith('/api/')) return route.continue();
            const key = `${request.method()} ${url.pathname}`;
            if (/^GET \/api\/dlna\/devices\/\d+\/items\/\d+\/stream$/.test(key)) return route.abort();
            if (responses.has(key)) return route.fulfill(responses.get(key));
            // 番組詳細を開くと呼ばれる同時放送の候補。指定がなければ候補なし
            if (/^GET \/api\/schedules\/\d+\/alternatives$/.test(key)) return route.fulfill({ json: { items: [] } });
            // 番組詳細を開くと呼ばれるサムネイル。指定がなければ画像なし
            if (key === 'GET /api/program-thumbnail') return route.fulfill({ json: { image: null, page: null } });
            if (key === 'GET /api/dlna/devices/1/items') {
                const items = url.searchParams.get('parentId') === '0' ? [folder] : [];
                return route.fulfill({ json: { total: items.length, items } });
            }
            if (Object.hasOwn(api, key)) return route.fulfill({ json: api[key] });
            unhandled.push(key);
            return route.fulfill({ status: 501, json: { message: 'Missing test fixture' } });
        });
        await use(responses);
        expect(pageErrors, 'JavaScript の未処理例外').toEqual([]);
        expect(unhandled, 'スタブ未定義の API 呼び出し').toEqual([]);
    },
});

export { expect };

export async function expectNoPageOverflow(page) {
    await expect
        .poll(() =>
            page.evaluate(() => {
                const documentViewport = document.documentElement;
                return documentViewport.scrollWidth - documentViewport.clientWidth;
            }),
        )
        .toBeLessThanOrEqual(1);
}

export async function expectInViewport(locator) {
    await expect(locator).toBeVisible();
    // 表示直後に一覧が描き直されると、掴んだ要素が DOM から外れてスクロールが失敗する。取り直して繰り返す
    await expect(async () => {
        await locator.scrollIntoViewIfNeeded({ timeout: 1000 });
        await expect(locator).toBeInViewport({ ratio: 0.99, timeout: 1000 });
    }).toPass({ timeout: 10000 });
}
