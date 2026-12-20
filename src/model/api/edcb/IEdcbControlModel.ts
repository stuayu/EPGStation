import * as apid from '../../../../api';

/**
 * EDCB の予約制御 (追加・変更・削除) のビジネスロジック。
 * edcb.allowControl が true かつ edcb.ctrlUrl が設定されているときだけ
 * EDCB (CtrlCmd) へ接続する
 */
export default interface IEdcbControlModel {
    /**
     * EDCB の予約一覧を制御用形式で返す (読み取り)
     * @return Promise<apid.EdcbControlReserves>
     */
    getReserves(): Promise<apid.EdcbControlReserves>;
    /**
     * EDCB の動作状況 (録画中など)・直近の通知 (チューナーのオープン失敗などのメッセージ)・
     * 起動中のチューナーの状態 (ドロップ・スクランブル・信号レベル) を返す。読み取り専用
     * @return Promise<apid.EdcbActivity>
     */
    getActivity(): Promise<apid.EdcbActivity>;
    /**
     * EDCB の録画結果の一覧 (新しい順)。失敗・注意の件数も返す。読み取り専用
     * @param option: { filter?: 'all' | 'problem' | 'error'; limit?: number; offset?: number }
     * @return Promise<apid.EdcbRecResults>
     */
    getRecResults(option?: {
        filter?: 'all' | 'problem' | 'error';
        limit?: number;
        offset?: number;
    }): Promise<apid.EdcbRecResults>;
    /**
     * EDCB の録画結果 1 件の詳細 (ドロップログと番組情報を含む)。無ければ EdcbControlNotFound
     * @param id: number
     * @return Promise<apid.EdcbRecResultDetail>
     */
    getRecResult(id: number): Promise<apid.EdcbRecResultDetail>;
    /**
     * EDCB の自動予約 (EPG 自動予約と、曜日・時刻を指定する自動予約) の一覧。読み取り専用
     * @return Promise<apid.EdcbAutoAdds>
     */
    getAutoAdds(): Promise<apid.EdcbAutoAdds>;
    /**
     * 自動予約の条件で選ばれる番組を、EDCB 自身の番組検索で調べる (保存前の編集を重ねられる)。読み取り専用
     * @param option: apid.EdcbAutoAddPreviewOption
     */
    searchAutoAddPrograms(option: apid.EdcbAutoAddPreviewOption): Promise<apid.EdcbAutoAddMatches>;
    /**
     * EDCB と EPGStation の番組表の差を調べる (現在から hours 時間先までに始まる番組を局ごとに突き合わせる)。読み取り専用
     * @param option: { hours?: number (1〜12、既定 3); channelId?: number }
     */
    getEpgDiff(option?: { hours?: number; channelId?: number }): Promise<apid.EdcbEpgDiff>;
    /**
     * チューナー別の予約の時間割 (現在から hours 時間先まで。1〜72、既定 24)。読み取り専用
     * @param hours: number
     * @return Promise<apid.EdcbTunerTimeline>
     */
    getTunerTimeline(hours?: number): Promise<apid.EdcbTunerTimeline>;
    /**
     * 自動予約を変更する (有効/無効・優先度)。指定した項目だけ書き換える
     * @param id: number
     * @param option: apid.EdcbAutoAddChgOption
     */
    chgAutoAdd(id: number, option: apid.EdcbAutoAddChgOption): Promise<void>;
    /**
     * EDCB のサービス一覧 (onid / tsid / sid)。ルールの局を EDCB のサービスに引くのに使う。読み取り専用
     */
    getServiceList(): Promise<import('../../../util/EdcbRuleConvert').ConvService[]>;
    /**
     * 自動予約 1 件の検索条件と録画設定を変換用の形で返す (無ければ EdcbControlNotFound)。読み取り専用
     * @param id: number
     */
    getAutoAddKey(id: number): Promise<{
        key: import('../../../util/EdcbRuleConvert').ConvEdcbKey;
        priority: number;
        startMarginSec: number | null;
        endMarginSec: number | null;
        recEnabled: boolean;
    }>;
    /**
     * 自動予約を新しく追加する。同じ検索条件がすでにあれば EdcbControlConflict。作られた自動予約の ID を返す (引けなければ null)
     * @param spec: 変換した検索条件・優先度・マージン
     */
    addAutoAdd(spec: {
        key: import('../../../util/EdcbRuleConvert').ConvEdcbKey;
        priority: number;
        startMarginSec: number | null;
        endMarginSec: number | null;
    }): Promise<number | null>;
    /**
     * 自動予約を削除する (この自動予約で作られた予約は残る)
     * @param id: number
     */
    delAutoAdd(id: number): Promise<void>;
    /**
     * 録画結果の保護を変更する
     * @param id: number
     * @param option: apid.EdcbRecResultChgOption
     */
    chgRecResult(id: number, option: apid.EdcbRecResultChgOption): Promise<void>;
    /**
     * 録画結果を削除する (EDCB の一覧から外すだけ。録画ファイルは削除しない。保護中は 409)
     * @param id: number
     */
    delRecResult(id: number): Promise<void>;
    /**
     * EDCB に EPG 取得の開始を要求する
     */
    epgCapNow(): Promise<void>;
    /**
     * EDCB の更新通知の監視を始める (サービス起動時に呼ぶ)。制御が無効・未設定なら何もしない
     */
    startNotifyWatch(): void;
    /**
     * EDCB に予約を追加する。追加後、同じ局・同じイベントの予約 ID を引いて返す
     * (見つからなければ null)
     * @param option: apid.EdcbControlReserveAddOption
     * @return Promise<apid.EdcbControlReserveAddResult>
     */
    addReserve(option: apid.EdcbControlReserveAddOption): Promise<apid.EdcbControlReserveAddResult>;
    /**
     * EDCB の指定した予約を変更する。取得した予約オブジェクトをそのまま使い、
     * 指定された項目だけを書き換える
     * @param reserveId: number EDCB 側予約 ID
     * @param option: apid.EdcbControlReserveChgOption
     * @return Promise<void>
     */
    chgReserve(reserveId: number, option: apid.EdcbControlReserveChgOption): Promise<void>;
    /**
     * EDCB の指定した予約を削除する
     * @param reserveId: number EDCB 側予約 ID
     * @return Promise<void>
     */
    delReserve(reserveId: number): Promise<void>;
}
