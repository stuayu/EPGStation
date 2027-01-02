/** ファイル名先頭の数字列を配信 ID として比較する。stream1 と stream10 を区別する。 */
export function belongsToHlsStream(fileName: string, streamId: number): boolean {
    return /^stream(\d+)/.exec(fileName)?.[1] === String(streamId);
}

/** HLS init maps belong to a stream but do not count as media segments for startup readiness. */
export function isHlsMediaSegment(fileName: string, streamId: number): boolean {
    return (
        belongsToHlsStream(fileName, streamId) && !/\.(?:m3u8|vtt)$/iu.test(fileName) && !/-init\.mp4$/iu.test(fileName)
    );
}

/** 配信が出力した HLS ファイル。保存先にある無関係なファイルは含めない。 */
export function isHlsStreamFile(fileName: string): boolean {
    return /^stream\d+(?:-[^/\\]*)?\.(?:m3u8|ts|m4s|mp4|vtt|tmp)(?:\.tmp)?$/iu.test(fileName);
}
