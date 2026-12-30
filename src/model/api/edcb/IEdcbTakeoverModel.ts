import * as apid from '../../../../api';

/**
 * 録画先の引き継ぎ: 予約を EDCB と EPGStation のあいだで移す。元の予約を無効にする・削除することで
 * 同じ番組が両方で録画される (二重録画) のを避ける。どちらかの書き込みに失敗したら、できる限り元に戻して理由を返す
 */
export default interface IEdcbTakeoverModel {
    /**
     * EDCB の予約を EPGStation の手動予約として取り込み、EDCB 側の予約を無効にする。
     * 取り込みに失敗したら EDCB は変更しない。無効にできなかったら取り込んだ予約を取り消して元に戻す
     * @param reserveId: number EDCB 側の予約 ID
     * @return Promise<apid.EdcbTakeoverResult>
     */
    takeoverToEpgstation(reserveId: number): Promise<apid.EdcbTakeoverResult>;
    /**
     * EPGStation の予約を EDCB の予約として追加し、EPGStation 側の予約を取り消す。
     * 追加に失敗したら EPGStation は変更しない。取り消せなかったら追加した EDCB の予約を削除して元に戻す
     * @param reserveId: number EPGStation 側の予約 ID
     * @return Promise<apid.EdcbTakeoverResult>
     */
    takeoverToEdcb(reserveId: number): Promise<apid.EdcbTakeoverResult>;
}
