/**
 * DTCP-IP 保護配信 (Source) の差し込み口。ContentDirectory は録画の DIDL を同期的に組み立てるため、
 * 登録 (track) は同期、実際の送信 (flush) は Browse の最後に 1 回だけ await する。
 */
export default interface IDlnaDtcpSource {
    /** 保護配信の準備ができていれば res の protocolInfo、できていなければ null (通常の res だけを出す) */
    getProtocolInfo(): string | null;
    /** ライブ (タイムスタンプ付き TS) の res の protocolInfo。準備ができていなければ null */
    getLiveProtocolInfo(): string | null;
    /** 録画 (192 バイトのタイムスタンプ付き TS) の res の protocolInfo。準備ができていなければ null */
    getRecordedProtocolInfo(): string | null;
    /** 暗号化配信の URL (準備ができているときだけ使う) */
    contentUrl(contentId: string): string;
    /** この Browse で公開する録画ファイルを登録対象にする。filePath はログへ出さない */
    track(contentId: string, filePath: string): void;
    /** ライブ映像を登録対象にする。upstreamUrl は EPGStation 自身の /live/{id}.ts (sidecar が読みに行って暗号化する) */
    trackLive(contentId: string, upstreamUrl: string): void;
    /** 録画を 192 バイトの TS に変換して配信する EPGStation 自身の /media/{id}.m2ts を登録対象にする (sidecar が Range 付きで読みに行って暗号化する) */
    trackMedia(contentId: string, upstreamUrl: string): void;
    /** 登録対象を sidecar へ送る。失敗しても例外にせず、後続の再生要求で 404 になるだけにする */
    flush(): Promise<void>;
}
