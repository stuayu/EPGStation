import { randomUUID } from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { CheckedRoster, ClusterState } from '../db/DownloadShareClusterLoad';
import { notifiableReason, ShareNoticePlan } from '../notification/DownloadShareNotice';
import DownloadShare from '../../db/entities/DownloadShare';
import IDownloadShareDB from '../db/IDownloadShareDB';
import {
    createDownloadShareToken,
    hashDownloadShareToken,
    verifyDownloadShareToken,
} from '../../util/DownloadShareSecurityUtil';
import {
    DownloadShareLimits,
    DownloadSharePolicyState,
    PolicyDecision,
    createDownloadSharePolicyState,
    validateDownloadShareLimits,
    checkDownloadShareStatus,
    commitDownloadShareBytes,
    endDownloadShareTransfer,
} from '../../util/DownloadSharePolicy';
import { decodeDownloadShareState, encodeDownloadShareState } from './DownloadShareStateCodec';

export interface CreateDownloadShare {
    videoFileId: number;
    recordedId: number;
    createdBy: number;
    fileFingerprint: string;
    limits: DownloadShareLimits;
}

export interface DownloadSharePublicRecord {
    id: string;
    videoFileId: number;
    recordedId: number;
    createdBy: number;
    createdAt: number;
    expiresAt: number;
    revokedAt: number | null;
    revokedReason: string | null;
    limits: DownloadShareLimits;
    uniqueIps: number;
    requestsInWindow: number;
    totalRequests: number;
    ipGroups: { ip: string; lastSeenAt: number }[];
    downloadStarts: number;
    sentBytes: number;
    reservedBytes: number;
    activeTransfers: number;
}

/** DB を権威とし、古い snapshot を使った更新を CAS で拒否する。HTTP 層は専用ルーターから接続する。 */
@injectable()
export default class DownloadShareStore {
    constructor(@inject('IDownloadShareDB') private readonly db: IDownloadShareDB) {}

    async issue(input: CreateDownloadShare, now: number): Promise<{ id: string; token: string }> {
        validateDownloadShareLimits(input.limits);
        for (const id of [input.videoFileId, input.recordedId]) {
            if (!Number.isSafeInteger(id) || id <= 0) throw new Error('InvalidDownloadShareTarget');
        }
        if (!Number.isSafeInteger(input.createdBy) || input.createdBy < 0)
            throw new Error('InvalidDownloadShareTarget');
        if (
            !/^[a-f0-9]{64}$/u.test(input.fileFingerprint) ||
            !Number.isSafeInteger(now) ||
            now < 0 ||
            input.limits.expiresAt <= now ||
            input.limits.expiresAt - now > 30 * 86400000
        ) {
            throw new Error('InvalidDownloadShareTarget');
        }
        const id = randomUUID();
        const token = createDownloadShareToken();
        await this.db.create({
            id,
            tokenHash: token.hash,
            videoFileId: input.videoFileId,
            recordedId: input.recordedId,
            createdBy: input.createdBy,
            fileFingerprint: input.fileFingerprint,
            createdAt: now,
            expiresAt: input.limits.expiresAt,
            limitsJson: JSON.stringify(input.limits),
            stateJson: encodeDownloadShareState(createDownloadSharePolicyState()),
        });
        return { id, token: token.value };
    }

    /** 有効な形式のトークンだけ検索する。失効・期限の判断は mutate で行う。 */
    async findToken(token: string): Promise<DownloadShare | null> {
        let hash: string;
        try {
            hash = hashDownloadShareToken(token);
        } catch {
            return null;
        }
        const row = await this.db.findHash(hash);
        return row !== null && verifyDownloadShareToken(token, row.tokenHash) ? row : null;
    }

    /** operation は副作用を持たない同期関数に限る。競合時は読み直し、再評価する。 */
    async mutate(
        id: string,
        now: number,
        operation: (state: DownloadSharePolicyState, limits: DownloadShareLimits) => PolicyDecision,
        notice?: () => Promise<ShareNoticePlan>,
        admissionMaximum?: number,
    ): Promise<PolicyDecision | null> {
        for (let attempt = 0; attempt < 16; attempt++) {
            const row = await this.db.findId(id);
            if (row === null) return null;
            const { limits, state } = decodeDownloadShareState(row);
            if (state.revoked !== null) return { allowed: false, reason: state.revoked, revoked: true };
            const status = checkDownloadShareStatus(state, limits, now);
            const before = state.active.size;
            const decision = status.allowed ? operation(state, limits) : status;
            if (admissionMaximum !== undefined && decision.allowed) {
                if (state.active.size !== before + 1) throw new Error('InvalidDownloadShareAdmissionChange');
                const outcome = await this.db.compareAndAdmit(
                    id,
                    Number(row.revision),
                    encodeDownloadShareState(state),
                    before,
                    admissionMaximum,
                );
                if (outcome === 'retry') continue;
                if (outcome === 'full') return { allowed: false, reason: 'globalConcurrency', revoked: false };
                return outcome === 'granted' ? decision : null;
            }
            const revocation = state.revoked === null ? null : { at: now, reason: state.revoked };
            const plan = revocation && notice && notifiableReason(revocation.reason) ? await notice() : null;
            const saved =
                plan?.targets.length && revocation
                    ? await this.db.revokeAndQueue(
                          id,
                          Number(row.revision),
                          encodeDownloadShareState(state),
                          row.recordedId,
                          now,
                          revocation.reason,
                          plan,
                      )
                    : await this.db.compareAndSwap(
                          id,
                          Number(row.revision),
                          encodeDownloadShareState(state),
                          revocation,
                      );
            if (saved) {
                return decision;
            }
            // Local time may be ahead of the DB. Refuse this request, but do not mistake a
            // not-yet-due expiry for 16 CAS conflicts and latch all Services off.
            if (revocation?.reason === 'expired') return { allowed: false, reason: 'expired', revoked: false };
        }
        throw new Error('DownloadShareConflict');
    }

    async changeControl(
        action: 'stop' | 'resume',
        actorId: number,
        now: number,
        forceRevoke: boolean,
    ): Promise<number> {
        return this.db.changeControl(action, actorId, now, forceRevoke);
    }

    async loadClock() {
        return this.db.loadClock();
    }
    async publishLoad(r: CheckedRoster, owner: string, state: ClusterState, stamp: number) {
        await this.db.publishLoad(r, owner, state, stamp);
    }
    async observeLoad(r: CheckedRoster) {
        return this.db.observeLoad(r);
    }

    async sharedOccupancy(): Promise<number> {
        return this.db.sharedOccupancy();
    }

    async reservePace(id: string, bytes: number, global: number, link: number) {
        return this.db.reservePace(id, bytes, global, link);
    }

    async isStopped(): Promise<boolean> {
        return this.db.isStopped();
    }
    async setStopped(stopped: boolean): Promise<void> {
        await this.db.setStopped(stopped);
    }

    async isActive(id: string, now: number): Promise<boolean> {
        return this.db.isActive(id, now);
    }

    /** Settle even when the link has already been revoked. Reserved data is conservatively
     * charged if the write has been attempted, so disconnects cannot evade the quota. */
    async settle(id: string, sessionId: string, bytes: number, close: boolean): Promise<void> {
        for (let attempt = 0; attempt < 16; attempt++) {
            const row = await this.db.findId(id);
            if (row === null) return;
            const { state } = decodeDownloadShareState(row);
            if (!state.active.has(sessionId)) return;
            if (bytes > 0) commitDownloadShareBytes(state, sessionId, bytes);
            if (close) endDownloadShareTransfer(state, sessionId);
            if (await this.db.cleanupState(id, Number(row.revision), encodeDownloadShareState(state))) return;
        }
        throw new Error('DownloadShareConflict');
    }

    /** Remove stale IP groups and rolling request timestamps, including revoked links.
     * CAS ensures that cleanup cannot erase a concurrent request or restore a revoked link. */
    async pruneAccessWindows(now: number): Promise<void> {
        for (let offset = 0; ; offset += 100) {
            const rows = await this.db.list(100, offset);
            for (const row of rows) {
                const { limits, state } = decodeDownloadShareState(row);
                const before = encodeDownloadShareState(state);
                // Service startup, an old heartbeat and an absent PID are not evidence that
                // a peer stopped writing. Preserve every live/unknown reservation, including
                // legacy IDs. Only an irreversible link fence can retire it without the owner.
                // When a terminal fence wins the CAS, charge *all* outstanding payload exactly
                // once; an HTTP completion racing this update either wins first or sees no session.
                const wasRevoked = state.revoked !== null;
                if (state.active.size && !wasRevoked && now >= limits.expiresAt) {
                    state.revoked = 'expired';
                }
                if (state.revoked !== null) {
                    for (const [session, reserved] of state.active) {
                        commitDownloadShareBytes(state, session, reserved);
                        endDownloadShareTransfer(state, session);
                    }
                }
                for (const [ip, seen] of state.ipLastSeen) {
                    if (seen <= now - limits.ipWindowMs) state.ipLastSeen.delete(ip);
                }
                for (const [ip, seen] of state.rangeLastSeen) {
                    if (seen <= now - 600000) state.rangeLastSeen.delete(ip);
                }
                state.requests = state.requests.filter(time => time > now - limits.requestWindowMs);
                const after = encodeDownloadShareState(state);
                if (after === before) continue;
                if (!wasRevoked && state.revoked === 'expired') {
                    await this.db.compareAndSwap(row.id, Number(row.revision), after, { at: now, reason: 'expired' });
                } else {
                    await this.db.cleanupState(row.id, Number(row.revision), after);
                }
            }
            if (rows.length < 100) return;
        }
    }

    async list(limit: number, offset: number, now: number): Promise<DownloadSharePublicRecord[]> {
        return (await this.db.list(limit, offset)).map(row => {
            const { limits, state } = decodeDownloadShareState(row);
            return {
                id: row.id,
                videoFileId: row.videoFileId,
                recordedId: row.recordedId,
                createdBy: row.createdBy,
                createdAt: Number(row.createdAt),
                expiresAt: Number(row.expiresAt),
                revokedAt: row.revokedAt === null ? null : Number(row.revokedAt),
                revokedReason: row.revokedReason,
                limits,
                uniqueIps: [...state.ipLastSeen.values()].filter(v => v > now - limits.ipWindowMs).length,
                requestsInWindow: state.requests.filter(v => v > now - limits.requestWindowMs).length,
                totalRequests: state.totalRequests,
                ipGroups: [...state.ipLastSeen]
                    .filter(([, seen]) => seen > now - limits.ipWindowMs)
                    .map(([ip, lastSeenAt]) => ({ ip, lastSeenAt }))
                    .sort((a, b) => b.lastSeenAt - a.lastSeenAt),
                downloadStarts: state.downloadStarts,
                sentBytes: state.sentBytes,
                reservedBytes: state.reservedBytes,
                activeTransfers: state.active.size,
            };
        });
    }

    async revoke(id: string, now: number): Promise<number> {
        return this.db.revoke(id, now);
    }
    async revokeRecorded(recordedId: number, now: number): Promise<number> {
        return this.db.revokeRecorded(recordedId, now);
    }
    async revokeAll(now: number): Promise<number> {
        return this.db.revokeAll(now);
    }
}
