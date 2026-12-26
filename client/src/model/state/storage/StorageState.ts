import { inject, injectable } from 'inversify';
import Util from '../../../util/Util';
import IStorageApiModel from '../../api/storage/IStorageApiModel';
import IStorageState, { StorageInfo } from './IStorageState';

@injectable()
export default class StorageState implements IStorageState {
    private storageApiModel: IStorageApiModel;

    private infos: StorageInfo[] = [];
    private retiredReferences: { all: boolean; recordedIds: number[]; journalUnavailable?: boolean } | undefined;

    constructor(@inject('IStorageApiModel') storageApiModel: IStorageApiModel) {
        this.storageApiModel = storageApiModel;
    }

    /**
     * 取得したストレージ情報をクリア
     */
    public clearData(): void {
        this.infos = [];
        this.retiredReferences = undefined;
    }

    /**
     * ストレージ情報の取得
     */
    public async fetchData(): Promise<void> {
        const storages = await this.storageApiModel.getInfo();

        this.retiredReferences = storages.retiredRecordingReferences;
        this.infos = storages.items.map(s => {
            return {
                name: s.name,
                status: s.status,
                unavailableReason: s.unavailableReason,
                publicationPendingCount: s.publicationPendingCount,
                publicationReceiptCount: s.publicationReceiptCount,
                publicationReclaimReceipt: s.publicationReclaimReceipt,
                available: Util.getFileSizeStr(s.available),
                used: Util.getFileSizeStr(s.used),
                total: Util.getFileSizeStr(s.total),
                useRate: s.total > 0 ? Math.floor((s.used / s.total) * 100) : 0,
                reservedEstimatedSize: s.reservedEstimatedSize,
                firstShortfallReserveId: s.firstShortfallReserveId,
                firstShortfallReserveStartAt: s.firstShortfallReserveStartAt,
                firstShortfallReserveName: s.firstShortfallReserveName,
            };
        });
    }

    /**
     * 取得したストレージ情報を返す
     * @return StorageInfo[]
     */
    public getRetiredReferences(): { all: boolean; recordedIds: number[]; journalUnavailable?: boolean } | undefined {
        return this.retiredReferences;
    }

    public getInfos(): StorageInfo[] {
        return this.infos;
    }
}
