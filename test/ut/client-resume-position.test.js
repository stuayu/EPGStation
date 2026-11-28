'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const fs = require('node:fs');

function loadTs(file) {
    const { outputText } = ts.transpileModule(fs.readFileSync(path.resolve(file), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const mod = { exports: {} };
    new Function('module', 'exports', 'require', outputText)(mod, mod.exports, () => ({}));
    return mod.exports;
}

const M = loadTs(path.resolve(__dirname, '../../client/src/components/video/ResumePositionUtil.ts'));

test('視聴 URL の position を秒として読み、不正な値は指定なしにする', () => {
    assert.equal(M.parseRequestedPlayPosition('90'), 90);
    assert.equal(M.parseRequestedPlayPosition('12.5'), 12.5);
    assert.equal(M.parseRequestedPlayPosition('0'), 0);
    assert.equal(M.parseRequestedPlayPosition(['30', '40']), 30);
    assert.equal(M.parseRequestedPlayPosition(undefined), null);
    assert.equal(M.parseRequestedPlayPosition(null), null);
    assert.equal(M.parseRequestedPlayPosition(''), null);
    assert.equal(M.parseRequestedPlayPosition('  '), null);
    assert.equal(M.parseRequestedPlayPosition('abc'), null);
    assert.equal(M.parseRequestedPlayPosition('-5'), null);
    assert.equal(M.parseRequestedPlayPosition('Infinity'), null);
    assert.equal(M.parseRequestedPlayPosition('NaN'), null);
});

test('要求位置は長さの範囲内だけ使い、長さが不明なら無視する', () => {
    assert.equal(M.isRequestedPlayPositionInRange(0, 1800), true);
    assert.equal(M.isRequestedPlayPositionInRange(1799.9, 1800), true);
    assert.equal(M.isRequestedPlayPositionInRange(1800, 1800), false);
    assert.equal(M.isRequestedPlayPositionInRange(-1, 1800), false);
    assert.equal(M.isRequestedPlayPositionInRange(10, NaN), false);
    assert.equal(M.isRequestedPlayPositionInRange(10, 0), false);
    assert.equal(M.isRequestedPlayPositionInRange(10, Infinity), false);
});

function loadContainerResumeMethods() {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/VideoContainer.vue'), 'utf8');
    const native = source.slice(source.indexOf('    private async prepareNativeResume()'), source.indexOf('    public onNativePlaybackPosition'));
    const web = source.slice(source.indexOf('    private async applyResumePosition()'), source.indexOf('    /**\n     * データ放送', source.indexOf('    private async applyResumePosition()')));
    const code = ts.transpileModule(`class Resume { ${native} ${web} }; module.exports = Resume;`, {
        compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const mod = { exports: {} };
    new Function('module', 'isRequestedPlayPositionInRange', code)(mod, M.isRequestedPlayPositionInRange);
    return mod.exports;
}

test('ストリーミングの明示位置は履歴より優先し、未指定時は履歴を復元する', async () => {
    const Resume = loadContainerResumeMethods();
    for (const type of ['RecordedHLS', 'RecordedStreaming']) {
        for (const [requested, expected] of [[0, 0], [35, 35], [undefined, 70]]) {
            const instance = new Resume();
            const seeks = [];
            Object.assign(instance, {
                videoParam: { type, ...(requested === undefined ? {} : { playPosition: requested }) },
                getVideo: () => ({ setCurrentTime: value => seeks.push(value), getDuration: () => 100 }),
                getVideoFileId: () => 1,
                videoApi: { getPlaybackPosition: async () => ({ status: 'watching', position: 70 }) },
            });
            await instance.applyResumePosition();
            assert.deepEqual(seeks, requested === undefined ? [expected] : []);
        }
    }
});

test('ネイティブ再生は明示された 0 秒を履歴より優先する', async () => {
    const Resume = loadContainerResumeMethods();
    const instance = new Resume();
    Object.assign(instance, {
        nativeRecordedSource: { videoFileId: 1 }, videoParam: { playPosition: 0 },
        videoApi: { getPlaybackPosition: async () => ({ status: 'watching', position: 70 }), getDuration: async () => 100 },
    });
    await instance.prepareNativeResume();
    assert.equal(instance.nativeInitialPosition, 0);
});
