import * as apid from '../../../../api';

/**
 * EPGStation のルールと EDCB の自動予約のコピー (どちらの向きも)。検索条件は完全には対応しないため、
 * 変換できない条件があるときはコピーせず、下見 (preview) で理由を返す。コピー先を先に作り、成功してから
 * コピー元を無効にする (同じ番組が両方で録画される二重録画を避けるための任意の指定)
 */
export default interface IEdcbRuleSyncModel {
    /**
     * コピーの下見。コピーはせず、変換できるか・できない理由・コピー内容の要約を返す。読み取り専用
     * @param direction: apid.EdcbRuleCopyDirection
     * @param id: number コピー元の ID (ruleToEdcb は EPGStation のルール ID、edcbToRule は EDCB の自動予約 ID)
     * @return Promise<apid.EdcbRuleCopyPreview>
     */
    preview(direction: apid.EdcbRuleCopyDirection, id: number): Promise<apid.EdcbRuleCopyPreview>;
    /**
     * コピーする。変換できないものは 400。disableSource の指定があれば、コピーが済んだあとにコピー元を無効にする
     * (無効にできなかったらコピー先を削除して元に戻す。それにも失敗したら DuplicateRisk)
     * @param option: apid.EdcbRuleCopyOption
     * @return Promise<apid.EdcbRuleCopyResult>
     */
    copy(option: apid.EdcbRuleCopyOption): Promise<apid.EdcbRuleCopyResult>;
}
