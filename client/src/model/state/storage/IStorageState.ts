export interface StorageInfo {
    name: string;
    available: string;
    used: string;
    total: string;
    useRate: number;
    status?: 'available' | 'unavailable';
    unavailableReason?: 'mount' | 'probe';
    publicationPendingCount?: number;
    publicationReceiptCount?: number;
    publicationReclaimReceipt?: {
        id: number;
        recordedId: number;
        videoFileId: number;
        sha256: string;
        state: 'retained' | 'reclaiming' | 'reclaimed' | 'review-retained' | 'review-missing' | 'republished';
        reviewedAt?: number;
        republishReceiptId?: number;
        verifiedAt: number;
        size: number;
        inspection?: { source: 'matched' | 'missing' | 'changed' | 'unavailable'; destination: 'matched' | 'missing' | 'changed' | 'unavailable' };
    };
    reservedEstimatedSize?: number;
    firstShortfallReserveId?: number;
    firstShortfallReserveStartAt?: number;
    firstShortfallReserveName?: string;
}

export default interface IStorageState {
    clearData(): void;
    fetchData(): Promise<void>;
    getInfos(): StorageInfo[];
    getRetiredReferences(): { all: boolean; recordedIds: number[]; journalUnavailable?: boolean } | undefined;
}
