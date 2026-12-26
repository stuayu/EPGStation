import * as apid from '../../../../api';

export interface EncodeRecordedIdIndex {
    [recordedId: number]: {
        encodeId: apid.EncodeId;
        name: string;
    }[];
}

export interface EncodeQueueInfo {
    runningQueue: EncodeInfoItem[];
    waitQueue: EncodeInfoItem[];
}

export interface EncodeInfoItem {
    id: apid.EncodeId;
    mode: string;
    recordedId: apid.RecordedId;
    percent?: number;
    log?: string;
}

export default interface IEncodeManageModel {
    arm?(): Promise<void>;
    canTakeNew?(): boolean;
    identity?(): string | null;
    receipt?(delivery: string, digest: string): Promise<{ ids: number[]; active: boolean } | null>;
    admit?(delivery: string, digest: string, jobs: apid.AddEncodeProgramOption[]): Promise<number[]>;
    restore(): Promise<void>;
    stopAdmission?(): void;
    onQueueHold?(fn: () => void): void;
    isQueueHeld?(): boolean;
    push(addOption: apid.AddEncodeProgramOption): Promise<apid.EncodeId>;
    cancel(encodeId: apid.EncodeId): Promise<void>;
    getRecordedIndex(): EncodeRecordedIdIndex;
    cancelEncodeByRecordedId(recordedId: apid.RecordedId): Promise<void>;
    getEncodeInfo(): EncodeQueueInfo;
}
