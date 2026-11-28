import type * as apid from '../../../../../api';
import { DlnaItemPageView } from './DlnaTypes';

/**
 * DLNA 機器の探索・一覧・同期の API (/api/dlna/*)。
 * DLNA 無効時は devices / items / discover / sync が 409 を返す (getStatus は常に応答する)
 */
export default interface IDlnaApiModel {
    /**
     * DLNA の状態を取得する (無効でも応答する)
     * @return Promise<apid.DlnaStatus>
     */
    getStatus(): Promise<apid.DlnaStatus>;
    /**
     * キャッシュ済みの機器一覧
     * @return Promise<apid.DlnaDevice[]>
     */
    getDevices(): Promise<apid.DlnaDevice[]>;
    /**
     * 機器のコンテンツを 1 ページ取得する
     * @param deviceId: number
     * @param parentId: string フォルダの objectId ('0' がルート)
     * @param offset: number
     * @param limit: number 1〜100
     * @return Promise<DlnaItemPageView>
     */
    getItems(deviceId: number, parentId: string, offset: number, limit: number): Promise<DlnaItemPageView>;
    /**
     * SSDP で機器を探索する
     * @return Promise<apid.DlnaDiscoverResult>
     */
    discover(): Promise<apid.DlnaDiscoverResult>;
    /**
     * 機器のコンテンツを同期する
     * @param deviceId: number
     * @return Promise<apid.DlnaSyncResult>
     */
    sync(deviceId: number): Promise<apid.DlnaSyncResult>;
}
