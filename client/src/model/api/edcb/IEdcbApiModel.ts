import type * as apid from '../../../../../api';

/**
 * EDCB 連携の API (/api/edcb/*)。管理者専用。
 * 形は api.d.ts (サーバの api.yml / ルートと一致)。
 * GET は取り込み計画と対応づけ予定を返すだけで DB を変更しない。
 */
export default interface IEdcbApiModel {
    /**
     * EDCB 連携の実効状態を取得する (読み取り専用)
     * configured = edcb.url が設定されているか、showReserves = 予約の表示、allowImport = 予約の取り込みの許可
     * @return Promise<apid.EdcbStatus>
     */
    getStatus(): Promise<apid.EdcbStatus>;
    /**
     * EDCB の予約取り込み計画を取得する (読み取り専用)
     * 503 = edcb.url 未設定または URL が http/https 以外、502 = EDCB との通信・応答パースに失敗
     * @return Promise<apid.EdcbReserves>
     */
    getReserves(): Promise<apid.EdcbReserves>;
    /**
     * 指定した EDCB 側予約 ID を取り込む。実行時に取得し直して計画を再計算し、
     * importable のものだけを手動予約として登録する。1 件の失敗で残りを止めない
     * @param ids: number[] EDCB 側予約 ID (重複は 1 回だけ処理される)
     * @return Promise<apid.EdcbReserveImportResult>
     */
    importReserves(ids: number[]): Promise<apid.EdcbReserveImportResult>;
    /**
     * EDCB 録画情報のドロップ対応づけ予定を取得する (読み取り専用)
     * @return Promise<apid.EdcbDrops>
     */
    getDrops(): Promise<apid.EdcbDrops>;
    /**
     * 対応づけ予定をドロップログとして保存する。実行時に取得し直す
     * @return Promise<apid.EdcbDropSyncResult>
     */
    syncDrops(): Promise<apid.EdcbDropSyncResult>;
    /**
     * EDCB の録画結果の一覧 (新しい順。状態・失敗の件数つき)。読み取り専用。
     * edcb.allowControl が false のときは 403、通信失敗は 502
     * @param option: { filter?: 'all' | 'problem' | 'error'; limit?: number; offset?: number }
     * @return Promise<apid.EdcbRecResults>
     */
    getControlResults(option?: { filter?: 'all' | 'problem' | 'error'; limit?: number; offset?: number }): Promise<apid.EdcbRecResults>;
    /**
     * EDCB の録画結果 1 件の詳細 (ドロップログと番組情報つき)。無ければ 404
     * @param id: number
     * @return Promise<apid.EdcbRecResultDetail>
     */
    getControlResult(id: number): Promise<apid.EdcbRecResultDetail>;
    /**
     * EDCB の自動予約 (EPG 自動予約と曜日指定の自動予約) の一覧。読み取り専用
     * @return Promise<apid.EdcbAutoAdds>
     */
    getControlAutoAdds(): Promise<apid.EdcbAutoAdds>;
    /**
     * EDCB と EPGStation の番組表の差を調べる (現在から hours 時間先までに始まる番組を局ごとに突き合わせる)。読み取り専用。
     * EDCB へ局を順に問い合わせるため、数十秒かかることがある
     * @param option: { hours?: number (1〜12、既定 3); channelId?: number }
     * @return Promise<apid.EdcbEpgDiff>
     */
    getControlEpgDiff(option?: { hours?: number; channelId?: number }): Promise<apid.EdcbEpgDiff>;
    /**
     * 自動予約の条件で選ばれる番組を、EDCB 自身の番組検索で調べる (保存前の編集を重ねられる。何も書かない)。
     * これから放送される番組を開始が早い順に最大 50 件と総数
     * @param option: apid.EdcbAutoAddPreviewOption
     * @return Promise<apid.EdcbAutoAddMatches>
     */
    previewControlAutoAddMatches(option: apid.EdcbAutoAddPreviewOption): Promise<apid.EdcbAutoAddMatches>;
    /**
     * ルールと EDCB の自動予約のコピーの下見 (コピーはしない)。変換できるか・できない理由・内容の要約。
     * ruleToEdcb は EPGStation のルール ID、edcbToRule は EDCB の自動予約 ID
     * @param direction: apid.EdcbRuleCopyDirection
     * @param id: number
     * @return Promise<apid.EdcbRuleCopyPreview>
     */
    previewControlRuleCopy(direction: apid.EdcbRuleCopyDirection, id: number): Promise<apid.EdcbRuleCopyPreview>;
    /**
     * ルールと EDCB の自動予約をコピーする。結果は常に 200 で、copied / failure で判断する。
     * 400 = 変換できない条件がある、409 = 同じ検索条件の自動予約がすでにある、403 = 未許可
     * @param option: apid.EdcbRuleCopyOption
     * @return Promise<apid.EdcbRuleCopyResult>
     */
    copyControlRule(option: apid.EdcbRuleCopyOption): Promise<apid.EdcbRuleCopyResult>;
    /**
     * EDCB の自動予約の有効/無効・優先度を変える。指定した項目だけ。404 = 無い、403 = 未許可
     * @param id: number
     * @param option: apid.EdcbAutoAddChgOption
     */
    chgControlAutoAdd(id: number, option: apid.EdcbAutoAddChgOption): Promise<void>;
    /**
     * EDCB の自動予約を削除する (この自動予約で作られた予約は残る)。404 = 無い
     * @param id: number
     */
    delControlAutoAdd(id: number): Promise<void>;
    /**
     * EDCB の録画結果の保護を変える。404 = 無い
     * @param id: number
     * @param option: apid.EdcbRecResultChgOption
     */
    chgControlResult(id: number, option: apid.EdcbRecResultChgOption): Promise<void>;
    /**
     * EDCB の録画結果を一覧から外す (録画ファイルは消さない)。404 = 無い、409 = 保護中
     * @param id: number
     */
    delControlResult(id: number): Promise<void>;
    /**
     * EDCB に EPG 取得の開始を要求する
     */
    requestControlEpgCap(): Promise<void>;
    /**
     * 予約を EDCB と EPGStation のあいだで引き継ぐ。結果は常に 200 で、takenOver / failure で判断する。
     * 403 = 未許可、404 = 予約が無い、400 = 番組を指定していない予約は EDCB へ引き継げない
     * @param option: apid.EdcbTakeoverOption
     * @return Promise<apid.EdcbTakeoverResult>
     */
    takeoverControlReserve(option: apid.EdcbTakeoverOption): Promise<apid.EdcbTakeoverResult>;
    /**
     * EDCB のチューナー別の予約の時間割 (現在から hours 時間先まで。1〜72、既定 24)。読み取り専用
     * @param hours: number
     * @return Promise<apid.EdcbTunerTimeline>
     */
    getControlTunerTimeline(hours?: number): Promise<apid.EdcbTunerTimeline>;
    /**
     * EDCB の動作状況 (通常 / 録画中 / EPG 取得中)・直近の通知 (チューナーのオープン失敗などのメッセージ)・
     * 起動中のチューナーの状態を取得する (読み取り専用)。edcb.allowControl が false のときは 403、通信失敗は 502
     * @return Promise<apid.EdcbActivity>
     */
    getControlActivity(): Promise<apid.EdcbActivity>;
    /**
     * EDCB の予約一覧を制御用形式で取得する (読み取り専用)。
     * edcb.allowControl が true でないときは 403、通信失敗は 502
     * @return Promise<apid.EdcbControlReserves>
     */
    getControlReserves(): Promise<apid.EdcbControlReserves>;
    /**
     * EDCB に予約を追加する。成功は 201 { reserveId | null }。
     * 404 = EDCB の番組表と不一致・局なし、409 = 予約済み、403 = 未許可、502 = 通信失敗
     * @param option: apid.EdcbControlReserveAddOption
     * @return Promise<apid.EdcbControlReserveAddResult>
     */
    addControlReserve(option: apid.EdcbControlReserveAddOption): Promise<apid.EdcbControlReserveAddResult>;
    /**
     * EDCB の予約を変更する。指定した項目だけを置き換える (他は変えない)
     * @param reserveId: number
     * @param option: apid.EdcbControlReserveChgOption
     * @return Promise<void>
     */
    chgControlReserve(reserveId: number, option: apid.EdcbControlReserveChgOption): Promise<void>;
    /**
     * EDCB の予約を削除する
     * @param reserveId: number
     * @return Promise<void>
     */
    delControlReserve(reserveId: number): Promise<void>;
}
