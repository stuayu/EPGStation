import { api, expect, test } from './fixtures.mjs';

const recordedId = 17;
const videoFileId = 1001;
const position = 12.345;

test('字幕検索結果から録画の視聴に必要な配信パラメータを引き継ぐ', async ({ page, mockApi }) => {
    const config = {
        ...api['GET /api/config'],
        isEnableTSRecordedStream: true,
        featureFlags: { ...api['GET /api/config'].featureFlags, dataBroadcasting: false, nextUpPanel: false },
        streamConfig: { recorded: { ts: { hls: ['1080p'] } } },
    };
    const recordedItem = {
        id: recordedId,
        channelId: 100001,
        channelName: '試験用テレビ',
        name: '字幕検索の試験番組',
        startAt: Date.parse('2026-10-01T10:00:00+09:00'),
        endAt: Date.parse('2026-10-01T11:00:00+09:00'),
        isRecording: false,
        videoFiles: [{ id: videoFileId, name: '試験番組.ts', filename: 'test.ts', type: 'ts', size: 1024 }],
    };

    mockApi.set('GET /api/config', { json: config });
    mockApi.set('GET /api/sns/accounts', { json: [] });
    mockApi.set('GET /api/tags', { json: { tags: [], total: 0 } });
    mockApi.set('GET /api/searches', { json: { items: [] } });
    mockApi.set('GET /api/recorded/captions', {
        json: [{ recordedId, positionMs: position * 1000, text: '検索語を含む字幕', source: 'subtitle' }],
    });
    mockApi.set(`GET /api/recorded/${recordedId}`, { json: recordedItem });
    mockApi.set('GET /api/channels/100001/logo', { status: 404, json: { message: 'not found' } });
    mockApi.set(`GET /api/videos/${videoFileId}/duration`, { json: { duration: 3600 } });
    mockApi.set(`GET /api/videos/${videoFileId}/chapters`, { json: { chapters: [] } });
    mockApi.set(`GET /api/videos/${videoFileId}/audio-tracks`, { json: { tracks: [] } });
    mockApi.set(`GET /api/videos/${videoFileId}/scenes`, { json: null });
    mockApi.set(`GET /api/recorded/${recordedId}/next-up`, {
        json: { currentSeriesId: null, latest: [], series: [], hasMoreLatest: false, hasMoreSeries: false },
    });
    mockApi.set(`GET /api/videos/${videoFileId}/playback-options`, {
        json: {
            source: { codec: 'h264', scan: 'unknown', hdr: 'unknown', sourceClass: 'unknown', confidence: 'low' },
            recommended: { id: 'test-hls', resolvedId: 'test-hls', label: '試験用', reason: '', fallbackChain: [] },
            profiles: [],
            options: { hdr: [], correction: [] },
        },
    });
    mockApi.set(`GET /api/streams/recorded/${videoFileId}/hls`, { json: { streamId: 'caption-search-test' } });
    mockApi.set('GET /api/streams', { json: { items: [{ streamId: 'caption-search-test', isEnable: true }] } });
    await page.route('**/streamfiles/streamcaption-search-test.m3u8', route =>
        route.fulfill({ status: 200, contentType: 'application/vnd.apple.mpegurl', body: '#EXTM3U\n#EXT-X-ENDLIST\n' }),
    );

    await page.goto('/#/recorded');
    await page
        .locator('.v-toolbar button')
        .filter({ has: page.locator('.mdi-magnify') })
        .first()
        .click();
    await page.getByLabel('キーワード', { exact: true }).fill('検索語');
    await page.getByLabel('字幕・文字起こし・テロップを検索', { exact: true }).check();
    await page.getByRole('button', { name: '検索', exact: true }).click();
    await page.getByText('検索語を含む字幕', { exact: true }).click();

    await expect(page).toHaveURL(/#\/recorded\/streaming\/1001\?/);
    const routeQuery = new URLSearchParams(new URL(page.url()).hash.split('?')[1]);
    expect(Object.fromEntries(routeQuery)).toEqual({
        recordedId: String(recordedId),
        streamingType: 'hls',
        mode: '0',
        position: String(position),
    });
});
