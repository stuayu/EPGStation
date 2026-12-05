import type { ExternalServiceList } from '../../../../../src/util/ExternalServiceUtil';
import type * as apid from '../../../../../api';
import { DlnaItemPageView, DlnaPlaybackAvailability } from './DlnaTypes';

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
     * 録画の再生可否と再生候補の版を取得する (管理者限定)。判定はサーバが行い、画面はその結果を表示する
     * @param deviceId: number
     * @param itemId: number 録画の item id (DlnaItemView.id)
     * @return Promise<DlnaPlaybackAvailability>
     */
    getPlaybackAvailability(deviceId: number, itemId: number): Promise<DlnaPlaybackAvailability>;
    /** 全サービスの録画に含まれるサービスの一覧 (再生するサービスを選ぶため)。調べられなければ空 */
    getServices(deviceId: number, itemId: number, resource: number): Promise<ExternalServiceList>;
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
    /**
     * 機器記述 URL を指定して機器を登録する (SSDP で見つからない機器用)。
     * 400 = URL が不正、502 = 機器記述を取得できない、503 = 通信用プロセスが利用できない
     * @param location: string 機器記述の URL
     * @return Promise<apid.DlnaRegisterDeviceResult>
     */
    registerDevice(location: string): Promise<apid.DlnaRegisterDeviceResult>;
}
