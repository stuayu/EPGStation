/**
 * データ放送 (BML) の現在時刻の出どころを決める。
 *
 * 録画では、再生位置から計算した放送時刻 (getBroadcastTime) を 250ms ごとに BML へ送る。
 * 一方、サーバーは録画ファイルを decodeTS へ全速で流し、TS 内の TDT/TOT から得た `currentTime` も
 * WebSocket で送ってくる。両方を BML へ渡すと、再生位置から計算した時刻と、ファイルを先読みした時刻が
 * 交互に届き、BML の時計 (時刻表示・日付) が飛び跳ねて崩れる。
 * そのため、録画で再生位置の時刻を送れるときは、サーバーが送る `currentTime` を捨てる (オフライン再生と同じ扱い)。
 * ライブは再生位置の時刻を持たないため、サーバーの `currentTime` をそのまま使う。
 * 再生位置の時刻が求まらない録画 (録画の開始時刻が不明) は、時計を止めないようサーバーの時刻を使う。
 *
 * @param messageType WebSocket で届いたメッセージの type
 * @param paramType データ放送の接続パラメータの type
 * @param playbackBroadcastTime 再生位置から計算した放送時刻 (UNIX ms)。求まらなければ null / undefined
 * @return サーバーの時刻メッセージを捨てるなら true
 */
export function shouldDropStreamClock(
    messageType: string,
    paramType: string,
    playbackBroadcastTime: number | null | undefined,
): boolean {
    if (messageType !== 'currentTime') return false;
    if (paramType !== 'epgStationRecorded') return false;

    return typeof playbackBroadcastTime === 'number' && Number.isFinite(playbackBroadcastTime);
}
