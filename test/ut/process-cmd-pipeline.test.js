const assert = require('node:assert/strict');
const { test } = require('node:test');
const ProcessUtil = require('../../dist/util/ProcessUtil').default;

const normalize = ProcessUtil.normalizeCmdPipelineExecutables;

test('パイプの各段の実行ファイルだけ区切りを直す', () => {
    assert.equal(
        normalize('"C:/q/QSVEncC.exe" -i - -o - | C:/ff/ffmpeg.exe -i pipe:0 -f mp4 pipe:1'),
        '"C:/q/QSVEncC.exe" -i - -o - | C:\\ff\\ffmpeg.exe -i pipe:0 -f mp4 pipe:1',
    );
    assert.equal(
        normalize('C:/t/tsreadex.exe -x 18 - |C:/ff/ffmpeg.exe -i C:/a.ts'),
        'C:\\t\\tsreadex.exe -x 18 - |C:\\ff\\ffmpeg.exe -i C:/a.ts',
    );
});

test('引用符内の | と引数のパス、区切りの無いコマンド名は変えない', () => {
    const cmd = 'ffmpeg -af "pan=stereo|c0=c0" -i C:/in/a.ts | tsreadex - > C:/out/b.ts';
    assert.equal(normalize(cmd), cmd);
});
