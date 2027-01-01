const test = require('node:test');
const assert = require('node:assert/strict');
const { adaptCommandForUhd } = require('../../dist/util/UhdStreamUtil');

const live =
    '%TSREADEX% -x 18 -n -1 -a 13 -b 7 -c 5 -u 5 - | "QSVEncC.exe" --avhw --input-format mpegts -i - -c hevc --profile main --output-depth 8 ' +
    '--vbr 3000 --output-res -2x1080 --audio-copy --output-format mpegts -o - | %FFMPEG% -f mpegts -i pipe:0 -c:v copy -f mpegts pipe:1';

test('2K の放送はコマンドを変えない', () => {
    assert.equal(adaptCommandForUhd(live, { sourceClass: 'legacy-broadcast' }), live);
    assert.equal(adaptCommandForUhd(live, undefined), live);
});

test('4K は tsreadex を外し、HEVC を 10bit にして色を引き継ぐ', () => {
    const cmd = adaptCommandForUhd(live, { sourceClass: 'bs4k' });
    assert.ok(cmd.startsWith('"QSVEncC.exe" --avhw'), cmd);
    assert.match(cmd, /--profile main10 --output-depth 10 /u);
    assert.match(cmd, /--colormatrix auto --colorprim auto --transfer auto --output-format mpegts/u);
    assert.match(cmd, /\| %FFMPEG% -f mpegts -i pipe:0/u);
});

test('手書きのインターレース解除を外し、指定済みの色と H.264 の深度は変えない', () => {
    const cmd = adaptCommandForUhd(
        'NVEncC64 -i - --interlace tff --vpp-deinterlace normal -c h264 --profile main --output-depth 8 --colorprim bt709 --output-format mpegts -o -',
        { sourceClass: 'bs4k' },
    );
    assert.equal(
        cmd,
        'NVEncC64 -i - -c h264 --profile main --output-depth 8 --colorprim bt709 --output-format mpegts -o -',
    );
});

test('入力ファイルを読む tsreadex の段は残す', () => {
    const cmd = '%TSREADEX% -a 13 %INPUT% | %FFMPEG% -i pipe:0 -f mpegts pipe:1';
    assert.equal(adaptCommandForUhd(cmd, { sourceClass: 'bs4k' }), cmd);
});

test('引用符で囲んだ tsreadex を外しても引用符が残らない', () => {
    const cmd = adaptCommandForUhd('"%TSREADEX%" -a 13 - | %FFMPEG% -i pipe:0 pipe:1', { sourceClass: 'bs4k' });
    assert.equal(cmd, '%FFMPEG% -i pipe:0 pipe:1');
});
