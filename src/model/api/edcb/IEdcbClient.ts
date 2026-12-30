import { EdcbRecInfo, EdcbReserve } from '../../../util/EdcbXml';

export default interface IEdcbClient {
    /**
     * EDCB の予約リスト (/api/EnumReserveInfo) を取得してパースする
     * @return Promise<EdcbReserve[]>
     */
    getReserveInfos(): Promise<EdcbReserve[]>;
    /**
     * EDCB の録画情報 (/api/EnumRecInfo) を total までページ取得してパースする
     * @return Promise<EdcbRecInfo[]>
     */
    getRecInfos(): Promise<EdcbRecInfo[]>;
}
