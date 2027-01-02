'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
const client = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = client('typescript');

const source = file => fs.readFileSync(path.resolve(__dirname, '../../client/src', file), 'utf8');
function playerView(file, className, methodNames, deps = {}, sourceText = source(file)) {
    const script = sourceText.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const tree = ts.createSourceFile('view.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const declaration = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === className);
    const methods = methodNames.split(' ').map(name => {
        const member = declaration.members.find(node => node.name?.getText(tree) === name);
        assert.ok(member, `missing ${className}.${name}`);
        return member.getText(tree);
    });
    const js = ts.transpileModule(`class View { ${methods.join('\n')} } return new View();`, {
        compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    return new Function(...Object.keys(deps), js)(...Object.values(deps));
}

const turn = () => new Promise(resolve => setImmediate(resolve));
async function waitFor(predicate) {
    for (let i = 0; i < 200; i++) {
        if (predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('timed out waiting for startup metadata requests');
}

async function withDelayedMetadataServer(run) {
    const arrivals = [];
    const delays = { '/size': 100, '/chapters': 150, '/scenes': 200, '/audio': 120 };
    const server = http.createServer((request, response) => {
        const at = performance.now();
        arrivals.push({ path: request.url, at });
        setTimeout(() => {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end('{}');
        }, delays[request.url] ?? 20);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
        return await run({ baseUrl, arrivals });
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

function delayedApi(baseUrl) {
    const request = async path => {
        const response = await fetch(`${baseUrl}${path}`);
        if (!response.ok) throw new Error(`metadata request failed: ${path}`);
        return response.json();
    };
    return {
        getChapters: () => request('/chapters'),
        getSceneSearch: () => request('/scenes'),
        getAudioTracks: () => request('/audio'),
    };
}

function recordedStreaming(baseUrl, onPlayer, sourceText) {
    const view = playerView(
        'components/video/RecordedStreamingVideo.vue',
        'RecordedStreamingVideo',
        'mounted fetchChapters fetchSceneSearch fetchAudioTracks',
        {
            StreamQualityUtil: { getRecordedModeNames: () => [], normalizeMode: (_names, mode) => mode },
        },
        sourceText,
    );
    const api = delayedApi(baseUrl);
    Object.assign(view, {
        mountGeneration: 0,
        disposed: false,
        $refs: { container: {} },
        playPosition: 0,
        videoFileId: 9,
        streamingType: 'm2tsll',
        mode: 0,
        profile: null,
        source: null,
        videoState: {
            clear: async () => {},
            fetchInfo: async () => {},
            isRecording: () => false,
            getVideoFileType: () => null,
        },
        videoApiModel: api,
        updateVideoInfo: async () => {},
        fetchVideoFileSizeForDataBroadcasting: () => fetch(`${baseUrl}/size`).then(response => response.json()),
        isOriginalHevc: () => false,
        setChapters: value => {
            view.chapters = value;
        },
        initVideoSetting: onPlayer,
    });
    return view;
}

function recordedHls(baseUrl, onPlayer, sourceText) {
    const view = playerView(
        'components/video/RecordedHLSStreamingVideo.vue',
        'RecordedHLSStreamingVideo',
        'mounted fetchChaptersAndAudioTracks',
        {
            StreamQualityUtil: { getRecordedModeNames: () => [], normalizeMode: (_names, mode) => mode },
        },
        sourceText,
    );
    const api = delayedApi(baseUrl);
    Object.assign(view, {
        lifetime: new AbortController(),
        $refs: { container: {} },
        playPosition: 0,
        videoFileId: 9,
        profile: null,
        mode: 0,
        recordedId: 10,
        $nextTick: callback => {
            view.mountPromise = callback();
        },
        videoState: {
            clear: async () => {},
            fetchInfo: async () => {},
            isRecording: () => false,
            getVideoFileType: () => null,
            setOnStreamLost: () => {},
            start: async () => {},
            getStreamId: () => 1,
        },
        videoApiModel: api,
        updateVideoInfo: async () => {},
        fetchVideoFileSizeForDataBroadcasting: () => fetch(`${baseUrl}/size`).then(response => response.json()),
        resolveStreamAudioTrack: track => track,
        prepareStream: async ready => ready(),
        initVideoSetting: onPlayer,
        inStreamLane: work => work(),
        setChapters: value => {
            view.chapters = value;
        },
        snackbarState: { open: () => {} },
        onError: error => {
            throw error;
        },
    });
    return view;
}

test('録画の初期 metadata 要求は応答を待たずに 4 件とも発行し、そろってからプレイヤーを作る', async () => {
    await withDelayedMetadataServer(async ({ baseUrl, arrivals }) => {
        const mountStreaming = onPlayer => recordedStreaming(baseUrl, onPlayer).mounted();
        const mountHls = onPlayer => {
            const view = recordedHls(baseUrl, onPlayer);
            view.mounted();
            return turn().then(() => view.mountPromise);
        };
        for (const mount of [mountStreaming, mountHls]) {
            arrivals.length = 0;
            let created = 0;
            const mounting = mount(() => created++);
            // 最短の応答 (100ms) より前に 4 件そろえば、直列には待っていない
            await waitFor(() => arrivals.length === 4);
            assert.ok(arrivals.at(-1).at - arrivals[0].at < 100, JSON.stringify(arrivals));
            assert.equal(created, 0);
            await mounting;
            assert.equal(created, 1);
        }
    });
});

test('metadata 待ちの間に離脱した録画ではプレイヤーを作らない', async () => {
    await withDelayedMetadataServer(async ({ baseUrl, arrivals }) => {
        let playerCreates = 0;
        const live = recordedStreaming(baseUrl, () => playerCreates++);
        const mounting = live.mounted();
        await waitFor(() => arrivals.length === 4);
        live.disposed = true;
        live.mountGeneration++;
        await mounting;

        arrivals.length = 0;
        const hls = recordedHls(baseUrl, () => playerCreates++);
        hls.mounted();
        await turn();
        await waitFor(() => arrivals.length === 4);
        hls.lifetime.abort();
        await hls.mountPromise;
        assert.equal(playerCreates, 0);
    });
});

test('初期 metadata の個別失敗は既存 fallback を保ちプレイヤーを生成する', async t => {
    const originalError = console.error;
    t.after(() => {
        console.error = originalError;
    });
    console.error = () => {};
    await withDelayedMetadataServer(async ({ baseUrl }) => {
        const failedApi = {
            getChapters: async () => {
                throw new Error('chapters unavailable');
            },
            getSceneSearch: async () => {
                throw new Error('scenes unavailable');
            },
            getAudioTracks: async () => {
                throw new Error('audio unavailable');
            },
        };
        let liveCreated = 0;
        const live = recordedStreaming(baseUrl, () => liveCreated++);
        live.videoApiModel = failedApi;
        await live.mounted();
        assert.equal(liveCreated, 1);
        assert.equal(live.sceneSearch, null);
        assert.deepEqual(live.audioTracks, []);

        let hlsCreated = 0;
        const hls = recordedHls(baseUrl, () => hlsCreated++);
        hls.videoApiModel = failedApi;
        hls.mounted();
        await hls.mountPromise;
        assert.equal(hlsCreated, 1);
        assert.equal(hls.sceneSearch, null);
        assert.deepEqual(hls.audioTracks, []);
    });
});
