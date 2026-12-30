/**
 * EDCB のドロップ情報の定期同期 (edcb.dropSyncIntervalMin が 1 以上のときだけ動く)
 */
export default interface IEdcbDropAutoSyncModel {
    /** 定期同期を始める。設定は実行のたびに読み直すので、無効なあいだは何もせず有効になるのを待つ */
    start(): void;
    /** 定期同期を止める */
    stop(): void;
}
