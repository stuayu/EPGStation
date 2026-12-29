import { api, expect, test } from './fixtures.mjs';

const recordedId = 18;
const videoFileId = 1002;
const duration = 3600;
const sceneSearch = {
    version: 1,
    intervalSeconds: 10,
    frameWidth: 320,
    frameHeight: 180,
    columns: 10,
    rows: 36,
    frameCount: 360,
    timestamps: Array.from({ length: 360 }, (_, index) => index * 10),
    tileUrl: `/api/videos/${videoFileId}/scenes/tile`,
};

function configureHlsFixtures(mockApi, sceneResult) {
    const config = {
        ...api['GET /api/config'],
        isEnableTSRecordedStream: true,
        featureFlags: { ...api['GET /api/config'].featureFlags, nextUpPanel: false, dataBroadcasting: false },
        streamConfig: { recorded: { ts: { hls: ['1080p'] } } },
    };
    const recordedItem = {
        id: recordedId,
        channelId: 100001,
        channelName: '試験用テレビ',
        name: 'シーン検索のテスト番組',
        startAt: Date.parse('2026-10-01T10:00:00+09:00'),
        endAt: Date.parse('2026-10-01T11:00:00+09:00'),
        isRecording: false,
        isEncoding: false,
        videoFiles: [{ id: videoFileId, name: '試験番組.ts', filename: 'test.ts', type: 'ts', size: 1024 }],
    };

    mockApi.set('GET /api/config', { json: config });
    mockApi.set('GET /api/sns/accounts', { json: [] });
    mockApi.set(`GET /api/recorded/${recordedId}`, { json: recordedItem });
    mockApi.set(`GET /api/recorded/${recordedId}/next-up`, {
        json: { currentSeriesId: null, latest: [], series: [], hasMoreLatest: false, hasMoreSeries: false },
    });
    mockApi.set('GET /api/channels/100001/logo', { status: 404, json: { message: 'not found' } });
    mockApi.set(`GET /api/videos/${videoFileId}/duration`, { json: { duration } });
    mockApi.set(`GET /api/videos/${videoFileId}/chapters`, { json: { chapters: [] } });
    mockApi.set(`GET /api/videos/${videoFileId}/audio-tracks`, { json: { tracks: [] } });
    mockApi.set(`GET /api/videos/${videoFileId}/scenes`, { json: sceneResult });
    mockApi.set(`GET /api/videos/${videoFileId}/scenes/tile`, { body: '' });
    mockApi.set(`GET /api/videos/${videoFileId}/playback-options`, {
        json: {
            source: { codec: 'h264', scan: 'unknown', hdr: 'unknown', sourceClass: 'unknown', confidence: 'low' },
            recommended: { id: 'test-hls', resolvedId: 'test-hls', label: '試験用', reason: '', fallbackChain: [] },
            profiles: [],
            options: { hdr: [], correction: [] },
        },
    });
    mockApi.set(`GET /api/streams/recorded/${videoFileId}/hls`, { json: { streamId: 'scene-search-test' } });
    mockApi.set('GET /api/streams', { json: { items: [{ streamId: 'scene-search-test', isEnable: true }] } });
    mockApi.set('DELETE /api/streams/scene-search-test', { status: 204 });
}

test('録画 HLS のシーンタイルと一覧は番組全体の時間軸で動き、統計ボタンと重ならない', async ({ page, mockApi }) => {
    configureHlsFixtures(mockApi, sceneSearch);
    await page.route('**/streamfiles/streamscene-search-test.m3u8', route =>
        route.fulfill({ status: 200, contentType: 'application/vnd.apple.mpegurl', body: '#EXTM3U\n#EXT-X-ENDLIST\n' }),
    );
    await page.goto(
        `/#/recorded/streaming/${videoFileId}?recordedId=${recordedId}&streamingType=hls&mode=0&position=120`,
    );

    const toggle = page.getByRole('button', { name: 'シーン一覧を開く' });
    await expect(toggle).toBeVisible();
    await page.locator('.video-wrap').hover();
    await expect(page.getByRole('button', { name: '詳細統計', exact: true })).toBeVisible();

    for (const [width, height] of [
        [320, 720],
        [768, 900],
        [1280, 900],
    ]) {
        await page.setViewportSize({ width, height });
        const boxes = await page.evaluate(() => {
            const scene = document.querySelector('.dplayer-scene-toggle').getBoundingClientRect();
            const stats = document.querySelector('.playback-status-toggle').getBoundingClientRect();
            return {
                scene: { left: scene.left, right: scene.right, top: scene.top, bottom: scene.bottom },
                stats: { left: stats.left, right: stats.right, top: stats.top, bottom: stats.bottom },
            };
        });
        const overlaps =
            boxes.scene.left < boxes.stats.right &&
            boxes.scene.right > boxes.stats.left &&
            boxes.scene.top < boxes.stats.bottom &&
            boxes.scene.bottom > boxes.stats.top;
        expect(overlaps, `シーン一覧と詳細統計が ${width}px で重ならない`).toBe(false);
    }

    const bar = page.locator('.dplayer-bar-wrap');
    const barBox = await bar.boundingBox();
    expect(barBox).not.toBeNull();
    await page.mouse.move(barBox.x + barBox.width * 0.25, barBox.y + barBox.height / 2);
    await expect(page.locator('.dplayer-scene-preview')).toBeVisible();
    await expect(page.locator('.dplayer-scene-preview')).toHaveCSS('background-position', '0px -810px');

    await toggle.click();
    const sceneItem = page.getByRole('button', { name: '0:10 から再生', exact: true });
    await expect(sceneItem).toBeVisible();
    const restartedAtScene = page.waitForRequest(request => {
        const url = new URL(request.url());
        return url.pathname === `/api/streams/recorded/${videoFileId}/hls` && url.searchParams.get('ss') === '10';
    });
    await sceneItem.click();
    await restartedAtScene;
});

test('シーンタイルが無い録画ではシーン操作を表示しない', async ({ page, mockApi }) => {
    configureHlsFixtures(mockApi, null);
    await page.route('**/streamfiles/streamscene-search-test.m3u8', route =>
        route.fulfill({ status: 200, contentType: 'application/vnd.apple.mpegurl', body: '#EXTM3U\n#EXT-X-ENDLIST\n' }),
    );
    const scenesLoaded = page.waitForResponse(
        response => new URL(response.url()).pathname === `/api/videos/${videoFileId}/scenes`,
    );
    await page.goto(
        `/#/recorded/streaming/${videoFileId}?recordedId=${recordedId}&streamingType=hls&mode=0&position=120`,
    );
    await scenesLoaded;
    await expect(page.getByRole('button', { name: 'シーン一覧を開く' })).toHaveCount(0);
});
