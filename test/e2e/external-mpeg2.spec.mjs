import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './fixtures.mjs';

/**
 * 外部録画 (DLNA) の MPEG-2 は、ブラウザが復号できず映像が黒くなる。
 * 機器が広告した映像コーデックが MPEG-2 のとき、端末側で H.264 へ変換して映像が描画されることを確かめる。
 * 変換結果の H.264 を MSE へ渡すため、H.264 に対応したブラウザ (Chrome) が要る。非対応なら skip する。
 * ffmpeg で MPEG-2 の MPEG-TS (約 6 秒) を作って配信する。ffmpeg が無ければ skip する。
 */
const makeTs = (videoCodec = 'mpeg2video', seconds = 6) => {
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
            `testsrc=duration=${seconds}:size=640x360:rate=30000/1001`,
            '-f',
            'lavfi',
            '-i',
            `sine=frequency=440:duration=${seconds}`,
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
    try { return result.status === 0 ? readFileSync(file) : null; }
    finally { rmSync(dir, { recursive: true, force: true }); }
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
    // 切替試験の開始条件を固定する。製品の既定値は変更しない。
    await page.addInitScript(() => localStorage.setItem('settings', JSON.stringify({ externalDlnaPlaybackMpeg2: 'direct' })));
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

const selectPlayback = async (page, name) => {
    await page.locator('.dplayer-setting-icon').click();
    await page.locator('.dplayer-setting-quality').click();
    await page.locator('.dplayer-setting-quality-item').filter({ hasText: name }).click();
};

const videoState = page =>
    page.evaluate(() => {
        const v = document.querySelector('.dplayer-video, video');
        return v === null
            ? null
            : { width: v.videoWidth, height: v.videoHeight, time: v.currentTime, ready: v.readyState };
    });

test('MPEG-2 の外部録画は、端末側で H.264 へ変換して映像が描画される', async ({ page, mockApi }) => {
    await page.addInitScript(() => {
        const events = [];
        window.__mpeg2TestEvents = events;
        const describe = v => ({time:v.currentTime, ready:v.readyState, paused:v.paused, network:v.networkState,
            buffered:Array.from({length:v.buffered.length},(_,i)=>[v.buffered.start(i),v.buffered.end(i)]),
            error:v.error?.message ?? null, ended:v.ended, muted:v.muted, rate:v.playbackRate});
        for(const type of ['loadstart','loadedmetadata','loadeddata','canplay','play','playing','pause','waiting','stalled','seeking','seeked','ended','error','emptied'])
            document.addEventListener(type,e=>{if(e.target instanceof HTMLVideoElement&&events.length<128)
                events.push({type,at:performance.now(),...describe(e.target)});},true);
    });
    await playable(page, 'MPEG-2', mockApi);
    await expect.poll(async () => (await videoState(page))?.width ?? 0, { timeout: 30000 }).toBeGreaterThan(0);
    const first = (await videoState(page)).time;
    try {
        await expect.poll(async () => (await videoState(page)).time, { timeout: 15000 }).toBeGreaterThan(first + 0.5);
    } catch(err) {
        const diagnostic=await page.evaluate(()=>{
            const v=document.querySelector('.dplayer-video, video');
            return {events:window.__mpeg2TestEvents,visibility:document.visibilityState,focus:document.hasFocus(),
                current:v?{paused:v.paused,time:v.currentTime,ready:v.readyState,network:v.networkState,
                    buffered:Array.from({length:v.buffered.length},(_,i)=>[v.buffered.start(i),v.buffered.end(i)]),
                    error:v.error?.message??null,ended:v.ended,quality:v.getVideoPlaybackQuality?.()}:null};
        });
        await test.info().attach('mpeg2-playback-diagnostics',{body:JSON.stringify(diagnostic,null,2),contentType:'application/json'});
        throw err;
    }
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

    await selectPlayback(page, 'サーバーで圧縮 M2TS-LL: 720p(M2TS-LL)');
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
    mockApi.set('GET /api/streams', { json: { items: [{ streamId: 7, isEnable: true }] } });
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

    await selectPlayback(page, 'サーバーで圧縮 HLS: 720p(HLS)');
    await expect.poll(() => calls.start.length, { timeout: 15000 }).toBe(1);
    expect(calls.start[0].searchParams.get('resource')).toBe('1');
    expect(calls.start[0].searchParams.get('profile')).toBe('recorded-ts-hls-720p-avc');
    await expect.poll(async () => (await videoState(page))?.height ?? 0, { timeout: 30000 }).toBe(360);
    // 保持 (5 秒ごと) を伝え続ける
    await expect.poll(() => calls.keep, { timeout: 15000 }).toBeGreaterThan(0);
    // 方式を戻すと、HLS の配信を止める
    await selectPlayback(page, 'そのまま再生 (端末で変換)');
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

test('closed continuation fragments play, seek and switch independently without joining',async({page,mockApi})=>{
    const ts=makeTs();
    test.skip(ts===null,'ffmpeg fixture unavailable');
    const now=Date.now();
    const session={id:44,recordedId:11,reserveId:33,channelId:100001,state:'FINISHED',scheduledStartAt:now-30000,
        scheduledEndAt:now,actualStartAt:now-30000,actualEndAt:now,resultStatus:'partial',endReason:'storage-segmented',
        retryCount:1,createdAt:now-30000,updatedAt:now,name:'Fragment playback',isTimeSpecified:true};
    const fragments=[2,3,4].map(segmentNo=>({segmentNo,state:segmentNo===3?'opened':'closed',destinationName:'backup',
        folder:'fragment-'+segmentNo,createdAt:now-10000,observedSize:segmentNo===3?undefined:ts.length}));
    mockApi.set('GET /api/recording-results',{json:{items:[session],total:1,offset:0,limit:30}});
    mockApi.set('GET /api/recording-results/44',{json:{session,attempts:[],continuation:fragments[2],
        continuations:fragments,continuationReadEnabled:true}});
    const reads=[];
    await page.route('**/api/recording-results/44/continuations/*',async route=>{
        const request=route.request(),segment=Number(new URL(request.url()).pathname.split('/').at(-1));
        reads.push({segment,method:request.method(),range:request.headers().range});
        if(segment===3){await route.fulfill({status:409,body:'unconfirmed'});return;}
        const raw=request.headers().range,match=raw&&/^bytes=(\d+)-(\d*)$/.exec(raw);
        const start=match?Number(match[1]):0,end=match&&match[2]?Math.min(Number(match[2]),ts.length-1):ts.length-1;
        if(start>=ts.length||end<start){await route.fulfill({status:416,headers:{'Content-Range':'bytes */'+ts.length}});return;}
        const headers={'Content-Length':String(end-start+1),'Accept-Ranges':'bytes','Content-Type':'video/mp2t'};
        if(match)headers['Content-Range']='bytes '+start+'-'+end+'/'+ts.length;
        await route.fulfill({status:match?206:200,headers,body:request.method()==='HEAD'?undefined:ts.subarray(start,end+1)});
    });
    await page.setViewportSize({width:390,height:800});
    await page.goto('/#/recording-results');
    test.skip(!(await page.evaluate(()=>typeof MediaSource!=='undefined'&&MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"'))),'H.264 MSE unavailable');
    await page.getByText('Fragment playback',{exact:true}).click();
    await expect(page.getByRole('button',{name:'断片 3 を再生 (MPEG-2)',exact:true})).toHaveCount(0);
    await expect(page.getByRole('link',{name:'断片 2 のTSを保存'})).toHaveAttribute('href','./api/recording-results/44/continuations/2?isDownload=true');
    await page.getByRole('button',{name:'断片 2 を再生 (MPEG-2)',exact:true}).click();
    const dialog=page.getByRole('dialog');
    await expect(dialog.getByText('独立断片 2 の再生',{exact:true})).toBeVisible();
    const video=dialog.locator('video');
    await expect.poll(()=>video.evaluate(v=>v.videoWidth),{timeout:30000}).toBe(640);
    await video.evaluate(v=>v.play());
    await expect.poll(()=>video.evaluate(v=>v.currentTime),{timeout:15000}).toBeGreaterThan(0.5);
    // Verify decoded pixels, not merely advancement of the clock.
    expect(await video.evaluate(v=>{const c=document.createElement('canvas');c.width=32;c.height=18;
        const ctx=c.getContext('2d');ctx.drawImage(v,0,0,32,18);
        return Math.max(...ctx.getImageData(0,0,32,18).data.filter((_,i)=>i%4!==3));})).toBeGreaterThan(30);
    await expect.poll(()=>video.evaluate(v=>Number.isFinite(v.duration)?v.duration:0),{timeout:15000}).toBeGreaterThan(5);
    await video.evaluate(v=>{v.currentTime=3;});
    await expect.poll(()=>video.evaluate(v=>v.currentTime),{timeout:15000}).toBeGreaterThan(3.1);
    await dialog.getByRole('button',{name:'次の断片',exact:true}).click();
    await expect(dialog.getByText('独立断片 4 の再生',{exact:true})).toBeVisible();
    await expect.poll(()=>dialog.locator('video').evaluate(v=>v.videoWidth),{timeout:30000}).toBe(640);
    await expect.poll(()=>reads.some(r=>r.segment===4)).toBe(true);
    expect(reads.some(r=>r.segment===3)).toBe(false);
    expect(reads.some(r=>r.segment===2&&r.range)).toBe(true);
    await dialog.getByRole('button',{name:'閉じる',exact:true}).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.dplayer-video')).toHaveCount(0);
});

test('fragment sequence starts with partial primary and stops at first unconfirmed ordinal',async({page,mockApi})=>{
    const ts=makeTs(),shortTs=makeTs('mpeg2video',3);
    test.skip(ts===null||shortTs===null,'ffmpeg fixture unavailable');
    const now=Date.now();
    const session={id:44,recordedId:11,reserveId:33,channelId:100001,state:'FINISHED',scheduledStartAt:now-30000,
        scheduledEndAt:now,actualStartAt:now-30000,actualEndAt:now,resultStatus:'partial',endReason:'storage-segmented',
        retryCount:1,createdAt:now-30000,updatedAt:now,name:'Sequence playback',isTimeSpecified:true};
    const fragments=[2,3,4].map(segmentNo=>({segmentNo,state:segmentNo===3?'opened':'closed',destinationName:'backup',
        folder:'fragment-'+segmentNo,createdAt:now-10000,observedSize:segmentNo===3?undefined:ts.length}));
    mockApi.set('GET /api/recording-results',{json:{items:[session],total:1,offset:0,limit:30}});
    mockApi.set('GET /api/recording-results/44',{json:{session,attempts:[],continuation:fragments[2],
        continuations:fragments,continuationReadEnabled:true,continuationPrimaryCandidate:true}});
    const reads=[];let failPrimary=false,shortPrimary=false;
    await page.route('**/api/recording-results/44/continuations/*',async route=>{
        const request=route.request(),segment=Number(new URL(request.url()).pathname.split('/').at(-1));
        reads.push(segment);
        if(segment===3||(failPrimary&&segment===1)){await route.fulfill({status:409,body:'unconfirmed'});return;}
        const media=shortPrimary&&segment===1?shortTs:ts;
        const raw=request.headers().range,match=raw&&/^bytes=(\d+)-(\d*)$/.exec(raw);
        const start=match?Number(match[1]):0,end=match&&match[2]?Math.min(Number(match[2]),media.length-1):media.length-1;
        if(start>=media.length||end<start){await route.fulfill({status:416,headers:{'Content-Range':'bytes */'+media.length}});return;}
        const headers={'Content-Length':String(end-start+1),'Accept-Ranges':'bytes','Content-Type':'video/mp2t'};
        if(match)headers['Content-Range']='bytes '+start+'-'+end+'/'+media.length;
        await route.fulfill({status:match?206:200,headers,body:request.method()==='HEAD'?undefined:media.subarray(start,end+1)});
    });
    await page.setViewportSize({width:390,height:800});
    await page.goto('/#/recording-results');
    test.skip(!(await page.evaluate(()=>typeof MediaSource!=='undefined'&&MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"'))),'H.264 MSE unavailable');
    await page.getByText('Sequence playback',{exact:true}).click();
    await page.getByRole('button',{name:'断片を順番に再生',exact:true}).click();
    const dialog=page.getByRole('dialog'),video=dialog.locator('video');
    await expect(dialog.getByText('主TS（部分録画）の再生',{exact:true})).toBeVisible();
    await expect.poll(()=>video.evaluate(v=>v.videoWidth),{timeout:30000}).toBe(640);
    await video.evaluate(v=>v.play());
    await expect.poll(()=>video.evaluate(v=>v.currentTime),{timeout:15000}).toBeGreaterThan(.5);
    await expect.poll(()=>video.evaluate(v=>Number.isFinite(v.duration)?v.duration:0),{timeout:15000}).toBeGreaterThan(5);
    await video.evaluate(v=>{v.currentTime=v.duration-0.8;});
    await expect(dialog.getByText('独立断片 2 の再生',{exact:true})).toBeVisible({timeout:15000});
    await expect.poll(()=>video.evaluate(v=>v.videoWidth),{timeout:30000}).toBe(640);
    await video.evaluate(v=>v.play());
    await expect.poll(()=>video.evaluate(v=>v.currentTime),{timeout:15000}).toBeGreaterThan(.5);
    await expect.poll(()=>video.evaluate(v=>Number.isFinite(v.duration)?v.duration:0),{timeout:15000}).toBeGreaterThan(5);
    await video.evaluate(v=>{v.currentTime=v.duration-0.8;});
    await expect(dialog.getByText(/次の断片は未確認のため停止しました/)).toBeVisible({timeout:15000});
    expect(reads.includes(1)).toBe(true);
    expect(reads.includes(2)).toBe(true);
    expect(reads.includes(3)).toBe(false);
    expect(reads.includes(4)).toBe(false);
    const timeline=dialog.getByLabel('計測済み断片の時間軸',{exact:true});
    await expect(timeline.getByText(/主TS 0:00–0:06/)).toBeVisible();
    await expect(timeline.getByText(/断片 2 0:06–0:12/)).toBeVisible();
    await expect(timeline.getByText(/未計測・欠落あり/)).toBeVisible();
    await timeline.getByRole('spinbutton',{name:'計測範囲の移動先（秒）'}).fill('1.5');
    await timeline.getByRole('button',{name:'移動して停止',exact:true}).click();
    await expect(dialog.getByText('主TS（部分録画）の再生',{exact:true})).toBeVisible();
    await expect.poll(()=>video.evaluate(v=>Math.abs(v.currentTime-1.5)),{timeout:15000}).toBeLessThan(0.2);
    expect(await video.evaluate(v=>v.paused)).toBe(true);
    await expect(dialog.getByText('移動先を確認しました。停止中です。',{exact:true})).toBeVisible();
    await timeline.getByRole('spinbutton',{name:'計測範囲の移動先（秒）'}).fill('8');
    await timeline.getByRole('button',{name:'移動して停止',exact:true}).click();
    await expect(dialog.getByText('独立断片 2 の再生',{exact:true})).toBeVisible();
    await expect.poll(()=>video.evaluate(v=>v.currentTime),{timeout:15000}).toBeGreaterThan(1.5);
    expect(await video.evaluate(v=>v.currentTime)).toBeLessThan(2.2);
    expect(await video.evaluate(v=>v.paused)).toBe(true);
    await expect(dialog.getByText('移動先を確認しました。停止中です。',{exact:true})).toBeVisible();
    await timeline.getByRole('spinbutton',{name:'計測範囲の移動先（秒）'}).fill('15');
    await expect(timeline.getByRole('button',{name:'移動して停止',exact:true})).toBeDisabled();
    await dialog.getByRole('button',{name:'次の断片',exact:true}).click();
    await expect(dialog.getByText('独立断片 4 の再生',{exact:true})).toBeVisible();
    await expect.poll(()=>video.evaluate(v=>v.videoWidth),{timeout:30000}).toBe(640);
    shortPrimary=true;
    await timeline.getByRole('spinbutton',{name:'計測範囲の移動先（秒）'}).fill('1.5');
    await timeline.getByRole('button',{name:'移動して停止',exact:true}).click();
    await expect(dialog.getByText(/再読込した断片の時間または移動先を確認できないため、移動を中止/)).toBeVisible({timeout:20000});
    expect(await video.evaluate(v=>v.paused)).toBe(true);
    await expect(timeline.getByRole('button',{name:'移動して停止',exact:true})).toBeDisabled();
    await expect(timeline.getByText(/現在位置未確定/)).toBeVisible();
    await dialog.getByRole('button',{name:'閉じる',exact:true}).click();
    await expect(dialog).toHaveCount(0);
    failPrimary=true;
    const previousReads=reads.length;
    await page.getByRole('button',{name:'断片を順番に再生',exact:true}).click();
    await expect(dialog.getByText(/取得・再生エラーのため自動再生を停止しました/)).toBeVisible({timeout:20000});
    expect(reads.slice(previousReads).every(n=>n===1)).toBe(true);
    await dialog.getByRole('button',{name:'閉じる',exact:true}).click();
    await expect(dialog).toHaveCount(0);
});
