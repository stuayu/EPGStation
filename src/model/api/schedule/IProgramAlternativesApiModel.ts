import * as apid from '../../../../api';

export default interface IProgramAlternativesApiModel {
    /**
     * 指定番組の同時放送と遅れネットの局候補を返す。
     * 同時放送は rankingBroadcastKey、遅れネットは保存済みシリーズ対応または正規化番組名・説明・長さで判定する。
     * 番組表に無い番組 (録画済みなど) は空を返す。
     * @param programId 番組 ID
     * @param isHalfWidth 半角で返すか
     */
    get(programId: apid.ProgramId, isHalfWidth: boolean): Promise<apid.ProgramAlternativesResponse>;
}
