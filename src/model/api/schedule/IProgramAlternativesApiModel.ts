import * as apid from '../../../../api';

export default interface IProgramAlternativesApiModel {
    /**
     * 指定した番組と同時放送 (同じ番組を別の局で流すこと) の番組を返す。
     * 判定はランキングと同じ (rankingBroadcastKey)。2 局以上そろったときだけ返し、そうでなければ空。
     * 番組表に無い番組 (録画済みなど) は空を返す。
     * @param programId 番組 ID
     * @param isHalfWidth 半角で返すか
     */
    get(programId: apid.ProgramId, isHalfWidth: boolean): Promise<apid.ProgramAlternativesResponse>;
}
