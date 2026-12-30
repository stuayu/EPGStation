'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EncoderModel = require('../../dist/model/service/encode/EncoderModel').default;

// エンコード結果が動画として成立しているかの判定を検証する。
// 保存先の空き容量が尽きた場合、外部エンコーダ (Amatsukaze / tsreplace など) は
// 書き込みに失敗しても終了コード 0 で終わることがある。ここで弾けないと
// 0 バイトのファイルが「エンコード済み」として登録され、removeOriginal が有効なら
// 元の録画 TS まで削除されてしまう。

const logger = {
    getLogger: () => ({
        system: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
        encode: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    }),
};

// DI する依存はどれも isValidOutputFile() からは呼ばれないため空実装でよい
const createEncoder = (overrides = []) => new EncoderModel(
    logger,
    {},
    {},
    { release: () => {} },
    {},
    {},
    {},
    {},
    {},
    {},
    ...overrides,
);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-encoder-'));
const writeFile = (name, size) => {
    const filePath = path.join(tmpDir, name);
    fs.writeFileSync(filePath, Buffer.alloc(size));

    return filePath;
};

test.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('0 バイトの出力は失敗として扱う (ディスクフル時の典型)', async () => {
    const encoder = createEncoder();

    assert.equal(await encoder.isValidOutputFile(writeFile('empty.ts', 0)), false);
});

test('数百バイトの出力も失敗として扱う (書き込み途中で切れたファイル)', async () => {
    const encoder = createEncoder();

    assert.equal(await encoder.isValidOutputFile(writeFile('truncated.ts', 565)), false);
});

test('出力ファイルが存在しない場合も失敗として扱う', async () => {
    const encoder = createEncoder();

    assert.equal(await encoder.isValidOutputFile(path.join(tmpDir, 'notfound.ts')), false);
});

test('下限を超えた出力は成功として扱う', async () => {
    const encoder = createEncoder();

    assert.equal(await encoder.isValidOutputFile(writeFile('ok.ts', EncoderModel.MIN_OUTPUT_FILE_SIZE)), true);
});

test('出力が元ファイルと同じ inode なら失敗扱いにしてそのファイルを削除しない', async () => {
    const source = writeFile('source.ts', EncoderModel.MIN_OUTPUT_FILE_SIZE);
    const reportedOutput = path.join(tmpDir, 'reported-output.ts');
    fs.linkSync(source, reportedOutput);

    const encoder = createEncoder([]);
    encoder.setOption({
        encodeId: 1,
        recordedId: 2,
        sourceVideoFileId: 3,
        parentDir: 'recorded',
        mode: 'test',
        removeOriginal: true,
    });
    encoder.inputFilePath = source;

    let completion = null;
    encoder.setOnFinish((isError, outputFilePath) => {
        completion = { isError, outputFilePath };
    });
    await encoder.childEndProcessing(0, null, reportedOutput);

    assert.deepEqual(completion, { isError: true, outputFilePath: reportedOutput });
    assert.equal(fs.readFileSync(source).length, EncoderModel.MIN_OUTPUT_FILE_SIZE);
    assert.equal(fs.readFileSync(reportedOutput).length, EncoderModel.MIN_OUTPUT_FILE_SIZE);
});

test('出力ファイルを作らないエンコード (null) は判定対象外', async () => {
    const encoder = createEncoder();

    assert.equal(await encoder.isValidOutputFile(null), true);
});

test('出力が元TS・ハードリンク・symlink・予約ディレクトリ外なら拒否する',async()=>{
    const encoder=createEncoder();
    const input=writeFile('input.ts',2048), output=writeFile('normal.mp4',2048);
    const alias=path.join(tmpDir,'hard.mp4'),link=path.join(tmpDir,'sym.mp4');
    fs.linkSync(input,alias);fs.symlinkSync(input,link);
    assert.equal(await encoder.isDistinctOutput(input,output,output),true);
    for(const file of [input,alias,link])assert.equal(await encoder.isDistinctOutput(input,file,output),false);
    assert.equal(await encoder.isDistinctOutput(input,output,path.join(tmpDir,'outside','reserved.mp4')),false);
});
test('同時エンコードは同じ出力名を予約せずdangling symlinkを上書きしない',async()=>{
    const Model=require('../../dist/model/service/encode/EncodeFileManageModel').default;
    const model=new Model();
    const source=writeFile('concurrent.ts',188);
    fs.symlinkSync(path.join(tmpDir,'absent'),path.join(tmpDir,'concurrent.mp4'));
    const files=await Promise.all(Array.from({length:8},()=>model.getFilePath(tmpDir,source,'.mp4')));
    assert.equal(new Set(files).size,8);
    assert.ok(files.every(file=>path.basename(file)!=='concurrent.mp4'));
    model.release(files[0]);
    assert.equal(await model.getFilePath(tmpDir,source,'.mp4'),files[0]);
});

const finish = async (code, reserved, input, reported) => {
    const encoder = createEncoder([]);
    encoder.setOption({ encodeId: 9, recordedId: 2, sourceVideoFileId: 3, parentDir: 'recorded', mode: 'test', removeOriginal: false });
    if (reported !== undefined) encoder.reportedOutputFilePath = reported;
    let completion = null;
    encoder.setOnFinish((isError, outputFilePath) => (completion = { isError, outputFilePath }));
    await encoder.childEndProcessing(code, null, reserved, input);
    return completion;
};

test('Windows でも失敗した予約出力は削除する (従来どおり)', async () => {
    const input = writeFile('win-input.ts', 2048);
    const output = writeFile('win-output.mp4', 2048);
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    try {
        assert.equal((await finish(1, output, input)).isError, true);
    } finally {
        Object.defineProperty(process, 'platform', platform);
    }
    assert.equal(fs.existsSync(output), false);
    assert.equal(fs.existsSync(input), true);
});

test('申告された出力先は、表記が違う同じディレクトリや予約出力の無いコマンドでも採用する', async () => {
    const input = writeFile('report-input.ts', 2048);
    const size = EncoderModel.MIN_OUTPUT_FILE_SIZE;
    const output = writeFile('report-output.mp4', size);
    const alias = path.join(tmpDir, 'alias-dir');
    fs.symlinkSync(tmpDir, alias);
    const viaAlias = path.join(alias, 'report-output.mp4');

    assert.equal((await finish(0, path.join(tmpDir, 'reserved.mp4'), input, viaAlias)).isError, false);
    assert.equal((await finish(0, null, input, output)).isError, false);
});

test('申告された出力は失敗しても削除しない', async () => {
    const input = writeFile('keep-input.ts', 2048);
    const reported = writeFile('keep-reported.mp4', 2048);
    assert.equal((await finish(1, path.join(tmpDir, 'keep-reserved.mp4'), input, reported)).isError, true);
    assert.equal(fs.existsSync(reported), true);
});
