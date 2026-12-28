/**
 * 地上波の仮想チャンネル番号 (upnp:channelNr)。REGZA は 10 で割って「地デジ0XY」と表示する。
 * X はリモコン番号、Y は枝番 (サービス ID の下位 3 ビット + 1。NHK 総合1 は 031、総合2 は 032)。
 * リモコン番号が無いときは付けない (誤った番号を出さない)
 * DLNA のサーバーとクライアントの番組表 (3 桁番号の表示) で同じ算出を使う
 */
export const terrestrialChannelNr = (channel: {
    id: number;
    remoteControlKeyId?: number | null;
}): number | undefined => {
    if (channel.remoteControlKeyId == null || channel.remoteControlKeyId < 1) return undefined;
    const branch = ((channel.id % 100000) % 8) + 1;
    return (channel.remoteControlKeyId * 10 + branch) * 10;
};

/**
 * 地上波の 3 桁番号 (例: 031、032) を返す。番号が無いときは null
 * @param channel: { id, remoteControlKeyId } 放送局
 * @return string | null
 */
export const formatTerrestrialChannelNumber = (channel: {
    id: number;
    remoteControlKeyId?: number | null;
}): string | null => {
    const nr = terrestrialChannelNr(channel);
    return nr === undefined ? null : String(nr / 10).padStart(3, '0');
};
