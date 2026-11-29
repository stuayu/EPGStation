import ExternalDevice from '../../db/entities/ExternalDevice';
import ExternalItem from '../../db/entities/ExternalItem';

/** ContentDirectory の 1 件の一覧取得結果 */
export interface DlnaItemPage {
    items: ExternalItem[];
    total: number;
}

/**
 * DLNA 外部機器のキャッシュ (external_device / external_item) へのアクセス。
 * 行は機器が消えても消さない。削除は行わず、stale フラグと online フラグで表す。
 */
export default interface IDlnaDB {
    /** external_item の ID で取得する */
    findItemById(id: number): Promise<ExternalItem | null>;
    /**
     * id で機器を 1 件取得する
     * @param id: number
     * @return Promise<ExternalDevice | null>
     */
    findDeviceById(id: number): Promise<ExternalDevice | null>;

    /**
     * UDN で機器を 1 件取得する
     * @param udn: string
     * @return Promise<ExternalDevice | null>
     */
    findDeviceByUdn(udn: string): Promise<ExternalDevice | null>;

    /**
     * 機器の一覧を取得する (表示名順)
     * @return Promise<ExternalDevice[]>
     */
    findDevices(): Promise<ExternalDevice[]>;

    /**
     * 機器を新規追加、または既存行を更新する
     * @param device: ExternalDevice id が 0 以下または未設定なら追加する
     * @return Promise<ExternalDevice> 保存後の行
     */
    saveDevice(device: ExternalDevice): Promise<ExternalDevice>;

    /**
     * 今回見つからなかった機器の online を false にする (行は消さない)
     * @param foundDeviceIds: number[] 今回見つかった機器の id
     * @param now: number epoch ms
     * @return Promise<void>
     */
    markDevicesOfflineExcept(foundDeviceIds: number[], now: number): Promise<void>;

    /**
     * 機器の最終同期時刻を更新する
     * @param deviceId: number
     * @param now: number epoch ms
     * @return Promise<void>
     */
    updateDeviceSyncedAt(deviceId: number, now: number): Promise<void>;

    /**
     * 親フォルダ単位で ContentDirectory の一覧を取得する (フォルダを先、名前順)
     * @param deviceId: number
     * @param parentId: string
     * @param offset: number
     * @param limit: number
     * @return Promise<DlnaItemPage>
     */
    findItemPage(deviceId: number, parentId: string, offset: number, limit: number): Promise<DlnaItemPage>;

    /**
     * 機器内の objectId に一致する行を取得する (大量の id は分割して引く)
     * @param deviceId: number
     * @param objectIds: string[]
     * @return Promise<ExternalItem[]>
     */
    findItemsByObjectIds(deviceId: number, objectIds: string[]): Promise<ExternalItem[]>;

    /**
     * 行を新規に追加する (大量の行は分割して挿入する)
     * @param items: ExternalItem[]
     * @return Promise<void>
     */
    insertItems(items: ExternalItem[]): Promise<void>;

    /**
     * 既存行を内容ごと更新する (lastSeenSyncId / stale も含む)
     * @param items: ExternalItem[] id を持つ行
     * @return Promise<void>
     */
    updateItems(items: ExternalItem[]): Promise<void>;

    /**
     * 変更のない行について、同期 id と stale の解除だけを更新する
     * @param itemIds: number[]
     * @param syncId: number
     * @return Promise<void>
     */
    markItemsSeen(itemIds: number[], syncId: number): Promise<void>;

    /**
     * 全件同期が完了したときだけ呼ぶ。今回の同期 id で見えなかった行へ stale を立てる (削除はしない)
     * @param deviceId: number
     * @param syncId: number
     * @return Promise<void>
     */
    markItemsStaleExcept(deviceId: number, syncId: number): Promise<void>;

    /**
     * 機器内の行数 (フォルダ・録画の合計)
     * @param deviceId: number
     * @param stale: boolean | null null なら全件、true/false で絞る
     * @return Promise<number>
     */
    countItems(deviceId: number, stale: boolean | null): Promise<number>;
}
