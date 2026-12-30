import { EncodeOption } from './IEncoderModel';

export interface StoredEncodeQueue {
    format: 2;
    idCnt: number;
    items: EncodeOption[];
    // A persisted claim exists before the first call into an encoder. Absence
    // from this map is meaningful only in a verified v2 transaction.
    receiptVersion?: 1;
    claims: { [encodeId: string]: string };
}

export default interface IEncodeQueueStoreModel {
    armed?(): boolean;
    identity?(): string | null;
    lookup?(delivery: string, digest: string): { ids: number[]; active: boolean } | null;
    save(
        queue: StoredEncodeQueue,
        receipt?: { delivery: string; digest: string; ids: number[] },
        arm?: boolean,
    ): Promise<void>;
    load(): Promise<StoredEncodeQueue | null>;
}
