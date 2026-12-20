/** ファイル名先頭の数字列を配信 ID として比較する。stream1 と stream10 を区別する。 */
export function belongsToHlsStream(fileName: string, streamId: number): boolean {
    return /^stream(\d+)/.exec(fileName)?.[1] === String(streamId);
}
