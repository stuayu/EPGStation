import { SyobocalChannelMapEntry } from './SyobocalChannelMapData';
export default interface ISyobocalChannelMap {
    /**
     * networkId/serviceId からしょぼいカレンダーのマッピング情報を引く
     * @param networkId number
     * @param serviceId number
     * @return SyobocalChannelMapEntry | undefined
     */
    find(networkId: number, serviceId: number): SyobocalChannelMapEntry | undefined;
    /**
     * 番組暦ミラーの局の一覧を、期限が切れていれば取り直す。失敗しても例外にしない
     */
    prepare?(): Promise<void>;
}
