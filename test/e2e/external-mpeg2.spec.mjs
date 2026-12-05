import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './fixtures.mjs';

/**
 * 外部録画 (DLNA) の MPEG-2 は、ブラウザが復号できず映像が黒くなる。
 * 機器が広告した映像コーデックが MPEG-2 のとき、端末側で H.264 へ変換して映像が描画されることを確かめる。
 * 変換結果の H.264 を MSE へ渡すため、H.264 に対応したブラウザ (Chrome) が要る。非対応なら skip する。
 * ffmpeg で MPEG-2 の MPEG-TS (約 6 秒) を作って配信する。ffmpeg が無ければ skip する。
 */
const makeTs = (videoCodec = 'mpeg2video') => {
    const dir = mkdtempSync(join(tmpdir(), 'epgs-mpeg2-'));
    const file = join(dir, 'mpeg2.ts');
    const result = spawnSync(
        'ffmpeg',
        [
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            'testsrc=duration=6:size=640x360:rate=30000/1001',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=440:duration=6',
            '-c:v',
            videoCodec,
            '-b:v',
            '3M',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-shortest',
            '-f',
            'mpegts',
            file,
        ],
        { encoding: 'utf8' },
    );
    return result.status === 0 ? readFileSync(file) : null;
};

const availability = codec => ({
    status: 'unconfirmed',
    reason: null,
    resources: [
        {
            index: 1,
            label: '1. MPEG-2 / 14.676 Mbps / 60i',
            isOriginal: true,
            isConverted: false,
            isMoveOnly: false,
            isDtcp: true,
            mimeType: 'video/vnd.dlna.mpeg-tts',
            durationMs: 6000,
            resolution: '640x360',
            videoCodec: codec,
            supportsTimeSeek: false,
        },
    ],
});

const playable = async (page, codec, mockApi) => {
    const ts = makeTs();
    test.skip(ts === null, 'ffmpeg で MPEG-2 の TS を作れない');
    mockApi.set('GET /api/dlna/devices/1/items/2/playback', { json: availability(codec) });
    // 既定では 1 サービスだけの録画 (サービスの選択は出さない)
    if (mockApi.has('GET /api/dlna/devices/1/items/2/services') === false) {
        mockApi.set('GET /api/dlna/devices/1/items/2/services', { json: { services: [], defaultServiceId: null } });
    }
    await page.route('**/api/dlna/devices/1/items/2/stream*', route =>
        route.fulfill({
            status: 200,
            contentType: 'video/vnd.dlna.mpeg-tts',
            headers: { 'Accept-Ranges': 'none' },
            body: ts,
        }),
    );
    await page.goto('/#/dlna/watch?deviceId=1&itemId=2&resource=1&title=%E6%A8%A1%E6%93%AC');
    const h264 = await page.evaluate(
        () => typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"'),
    );
    test.skip(h264 === false, 'このブラウザは H.264 の MSE に対応していない');
};

const videoState = page =>
    page.evaluate(() => {
        const v = document.querySelector('.dplayer-video, video');
        return v === null
            ? null
            : { width: v.videoWidth, height: v.videoHeight, time: v.currentTime, ready: v.readyState };
    });

test('MPEG-2 の外部録画は、端末側で H.264 へ変換して映像が描画される', async ({ page, mockApi }) => {
    await playable(page, 'MPEG-2', mockApi);
    await expect.poll(async () => (await videoState(page))?.width ?? 0, { timeout: 30000 }).toBeGreaterThan(0);
    const first = (await videoState(page)).time;
    await expect.poll(async () => (await videoState(page)).time, { timeout: 15000 }).toBeGreaterThan(first + 0.5);
    const state = await videoState(page);
    expect(state.width).toBe(640);
    expect(state.height).toBe(360);
});

test('サーバーで圧縮して再生を選ぶと、画質の配信 URL (M2TS-LL) へ切り替わり、圧縮後の映像が描画される', async ({
    page,
    mockApi,
}) => {
    const compressed = makeTs('libx264');
    test.skip(compressed === null, 'ffmpeg で H.264 の TS を作れない');
    mockApi.set('GET /api/config', {
        json: {
            isEnableTSRecordedStream: true,
            streamProfiles: {
                recorded: {
                    ts: [
                        { id: 'recorded-ts-m2tsll-720p-avc', name: '720p(M2TS-LL)', container: 'm2tsll' },
                        { id: 'recorded-ts-hls-720p-avc', name: '720p(HLS)', container: 'hls' },
                    ],
                },
            },
        },
    });
    const serverStreamRequests = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname.endsWith('/items/2/m2tsll')) serverStreamRequests.push(url);
    });
    await playable(page, 'MPEG-2', mockApi);
    await page.route('**/api/dlna/devices/1/items/2/m2tsll*', route =>
        route.fulfill({
            status: 200,
            contentType: 'video/mp2t',
            headers: { 'Accept-Ranges': 'none' },
            body: compressed,
        }),
    );
    await expect.poll(async () => (await videoState(page))?.width ?? 0, { timeout: 30000 }).toBeGreaterThan(0);

    await page.getByLabel('再生方式').click({ force: true });
    await page.getByRole('option', { name: 'サーバーで圧縮して再生 (M2TS-LL)' }).click();
    await expect.poll(() => serverStreamRequests.length, { timeout: 15000 }).toBeGreaterThan(0);
    expect(serverStreamRequests[0].searchParams.get('resource')).toBe('1');
    expect(serverStreamRequests[0].searchParams.get('profile')).toBe('recorded-ts-m2tsll-720p-avc');
    await expect.poll(async () => (await videoState(page))?.width ?? 0, { timeout: 30000 }).toBe(640);
});

test('サーバーで圧縮して再生 (HLS) を選ぶと、配信を開始して保持し、映像が描画され、画面を離れると停止する', async ({
    page,
    mockApi,
}) => {
    const dir = mkdtempSync(join(tmpdir(), 'epgs-hls-'));
    const made = spawnSync(
        'ffmpeg',
        [
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            'testsrc=duration=6:size=640x360:rate=30',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=440:duration=6',
            '-c:v',
            'libx264',
            '-pix_fmt',
            'yuv420p',
            '-g',
            '60',
            '-c:a',
            'aac',
            '-shortest',
            '-f',
            'hls',
            '-hls_time',
            '2',
            '-hls_playlist_type',
            'vod',
            join(dir, 'stream7.m3u8'),
        ],
        { encoding: 'utf8' },
    );
    test.skip(made.status !== 0, 'ffmpeg で HLS を作れない');
    mockApi.set('GET /api/config', {
        json: {
            isEnableTSRecordedStream: true,
            streamProfiles: {
                recorded: { ts: [{ id: 'recorded-ts-hls-720p-avc', name: '720p(HLS)', container: 'hls' }] },
            },
        },
    });
    const calls = { start: [], keep: 0, stop: 0 };
    mockApi.set('GET /api/dlna/devices/1/items/2/hls', { json: { streamId: 7 } });
    mockApi.set('PUT /api/streams/7/keep', { json: {} });
    mockApi.set('DELETE /api/streams/7', { json: {} });
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname.endsWith('/items/2/hls')) calls.start.push(url);
        if (url.pathname === '/api/streams/7/keep') calls.keep++;
        if (request.method() === 'DELETE' && url.pathname === '/api/streams/7') calls.stop++;
    });
    await playable(page, 'MPEG-2', mockApi);
    await page.route('**/streamfiles/*', route => {
        const name = new URL(route.request().url()).pathname.split('/').pop();
        const file = join(dir, name);
        if (!existsSync(file)) return route.fulfill({ status: 404 });
        return route.fulfill({
            status: 200,
            contentType: name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
            body: readFileSync(file),
        });
    });
    await expect.poll(async () => (await videoState(page))?.width ?? 0, { timeout: 30000 }).toBeGreaterThan(0);

    await page.getByLabel('再生方式').click({ force: true });
    await page.getByRole('option', { name: 'サーバーで圧縮して再生 (HLS)' }).click();
    await expect.poll(() => calls.start.length, { timeout: 15000 }).toBe(1);
    expect(calls.start[0].searchParams.get('resource')).toBe('1');
    expect(calls.start[0].searchParams.get('profile')).toBe('recorded-ts-hls-720p-avc');
    await expect.poll(async () => (await videoState(page))?.height ?? 0, { timeout: 30000 }).toBe(360);
    // 保持 (5 秒ごと) を伝え続ける
    await expect.poll(() => calls.keep, { timeout: 15000 }).toBeGreaterThan(0);
    // 方式を戻すと、HLS の配信を止める
    await page.getByLabel('再生方式').click({ force: true });
    await page.getByRole('option', { name: 'そのまま再生 (端末で変換)' }).click();
    await expect.poll(() => calls.stop, { timeout: 15000 }).toBeGreaterThan(0);
    // 方式を 1 回変えただけで、配信を二重に開始しない
    expect(calls.start).toHaveLength(1);
});

test('全サービスの録画は、ワンセグを避けた既定のサービスで再生し、サービスを選び直せる', async ({ page, mockApi }) => {
    mockApi.set('GET /api/dlna/devices/1/items/2/services', {
        json: {
            services: [
                {
                    serviceId: 1024,
                    name: '放送局 HD',
                    kind: 'video',
                    video: { codec: 'mpeg2video', width: 1440, height: 1080 },
                    audioCount: 2,
                },
                {
                    serviceId: 1032,
                    name: '放送局 ワンセグ',
                    kind: 'oneseg',
                    video: { codec: 'h264', width: 320, height: 180 },
                    audioCount: 1,
                },
            ],
            defaultServiceId: 1024,
        },
    });
    const streamRequests = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname.endsWith('/items/2/stream')) streamRequests.push(url);
    });
    await playable(page, 'MPEG-2', mockApi);
    // 既定は、ワンセグではない大きい映像のサービス
    await expect.poll(() => streamRequests.length, { timeout: 15000 }).toBeGreaterThan(0);
    expect(streamRequests[0].searchParams.get('service')).toBe('1024');
    await expect(page.getByLabel('サービス')).toBeVisible();

    await page.getByLabel('サービス').click({ force: true });
    await page.getByRole('option', { name: '放送局 ワンセグ (ワンセグ) 320x180' }).click();
    await expect.poll(() => streamRequests.at(-1)?.searchParams.get('service'), { timeout: 15000 }).toBe('1032');
    // 方式を変えても、選んだサービスを保つ (サーバー圧縮 M2TS-LL の配信 URL にも付く)
    expect(streamRequests.every(url => url.searchParams.get('resource') === '1')).toBe(true);
});

test('1 サービスだけの録画では、サービスの選択を出さず、service も付けない', async ({ page, mockApi }) => {
    const streamRequests = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname.endsWith('/items/2/stream')) streamRequests.push(url);
    });
    await playable(page, 'MPEG-2', mockApi);
    await expect.poll(() => streamRequests.length, { timeout: 15000 }).toBeGreaterThan(0);
    expect(streamRequests[0].searchParams.has('service')).toBe(false);
    await expect(page.getByLabel('サービス')).toHaveCount(0);
});
