export default interface IDlnaMediaServerManageModel {
    /**
     * config.dlnaMediaServer.enabled が true のときだけ待受を開始する。失敗は例外にせずログへ残す
     * @return Promise<void>
     */
    start(): Promise<void>;
    getActivity(): { live: number; recorded: number };
    /**
     * byebye を告知して待受を閉じる。未開始なら何もしない
     * @return Promise<void>
     */
    stop(): Promise<void>;
}
