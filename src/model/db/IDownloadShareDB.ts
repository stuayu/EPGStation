import type { CheckedRoster, ClusterState } from './DownloadShareClusterLoad';
import DownloadShare from '../../db/entities/DownloadShare';
import { RevocationReason } from '../../util/DownloadSharePolicy';

export type NewDownloadShare = Pick<
    DownloadShare,
    | 'id'
    | 'tokenHash'
    | 'videoFileId'
    | 'recordedId'
    | 'createdBy'
    | 'fileFingerprint'
    | 'createdAt'
    | 'expiresAt'
    | 'limitsJson'
    | 'stateJson'
>;

export default interface IDownloadShareDB {
    loadClock(): Promise<number>;
    publishLoad(r: CheckedRoster, owner: string, state: ClusterState, stamp: number): Promise<void>;
    observeLoad(r: CheckedRoster): Promise<ClusterState>;
    revokeAndQueue(
        id: string,
        revision: number,
        stateJson: string,
        recordedId: number,
        now: number,
        reason: RevocationReason,
        plan: import('../notification/DownloadShareNotice').ShareNoticePlan,
    ): Promise<boolean>;
    sharedOccupancy(): Promise<number>;
    compareAndAdmit(
        id: string,
        revision: number,
        stateJson: string,
        previous: number,
        maximum: number,
    ): Promise<import('./DownloadShareAdmission').ShareAdmission>;
    reservePace(
        id: string,
        bytes: number,
        global: number,
        link: number,
    ): Promise<import('./DownloadSharePacing').PaceSlot>;
    create(value: NewDownloadShare): Promise<void>;
    findId(id: string): Promise<DownloadShare | null>;
    findHash(hash: string): Promise<DownloadShare | null>;
    list(limit: number, offset: number): Promise<DownloadShare[]>;
    compareAndSwap(
        id: string,
        revision: number,
        stateJson: string,
        revocation: { at: number; reason: RevocationReason } | null,
    ): Promise<boolean>;
    changeControl(action: 'stop' | 'resume', actorId: number, now: number, forceRevoke: boolean): Promise<number>;
    isActive(id: string, now: number): Promise<boolean>;
    isStopped(): Promise<boolean>;
    setStopped(stopped: boolean): Promise<void>;
    cleanupState(id: string, revision: number, stateJson: string): Promise<boolean>;
    revoke(id: string, now: number): Promise<number>;
    revokeRecorded(recordedId: number, now: number): Promise<number>;
    revokeAll(now: number): Promise<number>;
}
