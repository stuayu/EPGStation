import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource, IsNull, MoreThan, Not } from 'typeorm';
import * as apid from '../../../../api';
import AutoEncodeOutbox from '../../../db/entities/AutoEncodeOutbox';
import Recorded from '../../../db/entities/Recorded';
import Reserve from '../../../db/entities/Reserve';
import VideoFile from '../../../db/entities/VideoFile';
import RecordingSession from '../../../db/entities/RecordingSession';
import { RecordingResultStatus } from '../../../util/RecordingResult';

export const digestText = (s: string): string => createHash('sha256').update(s).digest('hex');
export const validUuid = (s: unknown): s is string =>
    typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const pos = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;
export interface Batch {
    version: 1;
    recordedId: number;
    sourceId: number;
    reserveId: number;
    sessionId: number | null;
    source: string;
    requestedRemoveOriginal: boolean;
    jobs: apid.AddEncodeProgramOption[];
}
export interface OutboxFinish {
    reserve: Reserve;
    recordedId: number;
    sourceId: number | null;
    sessionId: number | null;
    status: RecordingResultStatus | null;
    endReason: string | null;
    defaultDirectory: string;
    recovered: boolean;
    postCloseFrom?: string;
}
export const hasAutoModes = (r: Reserve): boolean => [r.encodeMode1, r.encodeMode2, r.encodeMode3].some(m => m != null);
/** 録画完了を outbox 経由で確定するか。同時エンコード数 0 は main と同じく依頼を作らない。 */
export const usesAutoEncodeOutbox = (r: Reserve, config: { concurrentEncodeNum?: number }): boolean =>
    hasAutoModes(r) && !(typeof config.concurrentEncodeNum === 'number' && config.concurrentEncodeNum <= 0);
/** outbox を使わない録画完了は、従来どおり通知からエンコードを依頼する。 */
export type DirectEncodeMark = { directAutoEncode?: boolean };
export const eligibleResult = (s: RecordingResultStatus | null, why: string | null): boolean =>
    (s === 'completed' || s === 'partial') &&
    !['write-error', 'storage-publish-failed', 'storage-segmented', 'canceled'].includes(why ?? '');

export function localAutoEncodeOwner(): string | null {
    // Same application installation as the Operator. Never route by hostname,
    // port, mere DB access or a path/PID heuristic. Verify the independent pair.
    const file = join(__dirname, '..', '..', '..', '..', 'data', 'recording-reference-journal.db');
    try {
        const stat = lstatSync(file),
            marker = lstatSync(file + '.identity');
        if (!stat.isFile() || stat.nlink !== 1 || !marker.isFile() || marker.nlink !== 1 || marker.size !== 37)
            return null;
        const id = readFileSync(file + '.identity', 'utf8').trim();
        if (!validUuid(id)) return null;
        const db = new (require('better-sqlite3'))(file, { readonly: true, fileMustExist: true, timeout: 1000 });
        try {
            const rows = db.prepare('SELECT id FROM recording_reference_meta LIMIT 2').all();
            return rows.length === 1 && rows[0].id === id ? id : null;
        } finally {
            db.close();
        }
    } catch {
        return null;
    }
}
const fingerprint = (r: Recorded, v: VideoFile): string =>
    digestText(
        JSON.stringify([
            r.id,
            r.reserveId,
            Number(r.startAt),
            Number(r.channelId),
            r.programId == null ? null : Number(r.programId),
            v.id,
            v.recordedId,
            v.parentDirectoryName,
            v.filePath,
            v.type,
            v.isExternalFile,
        ]),
    );
const jobsFor = (v: OutboxFinish, sourceId: number, removeOriginal: boolean): apid.AddEncodeProgramOption[] => {
    const r = v.reserve,
        jobs: apid.AddEncodeProgramOption[] = [];
    for (const k of [1, 2, 3] as const) {
        const mode = r[`encodeMode${k}`];
        if (mode == null) continue;
        const parentDir = r[`encodeParentDirectoryName${k}`] ?? v.defaultDirectory,
            directory = r[`encodeDirectory${k}`] ?? undefined;
        if (
            typeof mode !== 'string' ||
            !mode ||
            typeof parentDir !== 'string' ||
            !parentDir ||
            (directory !== undefined && typeof directory !== 'string')
        )
            throw Error('AutoEncodeInvalidOptions');
        jobs.push({
            recordedId: v.recordedId,
            sourceVideoFileId: sourceId,
            parentDir,
            directory,
            mode,
            removeOriginal,
        });
    }
    return jobs;
};

// TypeORM's better-sqlite3 driver shares a single native handle among all
// QueryRunners for a DataSource. An outer unrelated transaction must never
// roll back a destination pin after a second ledger has admitted the jobs.
// Open a separate physical connection for each active batch/recording finish.
async function isolatedMailbox<T>(db: DataSource, fn: (connection: DataSource) => Promise<T>): Promise<T> {
    if (db.options.type !== 'better-sqlite3') return fn(db);
    if (db.options.database === ':memory:') throw Error('AutoEncodeRequiresDurableDatabase');
    const own = await new DataSource({
        ...db.options,
        synchronize: false,
        migrationsRun: false,
        dropSchema: false,
        logging: false,
        subscribers: [],
        timeout: 40,
    }).initialize();
    try {
        return await fn(own);
    } finally {
        await own.destroy();
    }
}

export async function persistAutoEncodeFinish(db: DataSource, v: OutboxFinish, owner: string | null): Promise<void> {
    if (!pos(v.recordedId) || !pos(v.reserve.id) || !hasAutoModes(v.reserve) || !eligibleResult(v.status, v.endReason))
        throw Error('AutoEncodeFinishEvidenceMissing');
    await isolatedMailbox(db, conn =>
        conn.transaction(async tx => {
            // Take the recording row first. Replaying an already committed result
            // must not change its immutable action, reset a claim or delete a receipt.
            const updated = await tx.update(
                Recorded,
                { id: v.recordedId, reserveId: v.reserve.id, isRecording: true },
                { isRecording: false, recordingStatus: v.status, endReason: v.endReason },
            );
            const r = await tx.findOneBy(Recorded, { id: v.recordedId });
            if (
                !r ||
                r.reserveId !== v.reserve.id ||
                r.isRecording ||
                r.recordingStatus !== v.status ||
                r.endReason !== v.endReason
            )
                throw Error('AutoEncodeRecordingChanged');
            const item =
                v.sourceId !== null ? await tx.findOneBy(VideoFile, { id: v.sourceId, recordedId: r.id }) : null;
            const valid =
                item !== null &&
                item.type === 'ts' &&
                item.isExternalFile === false &&
                item.parentDirectoryName !== 'tmp';
            // 中断された録画や不完全な録画の元ファイルは削除しない。
            const remove = !v.recovered && v.status === 'completed' && v.reserve.isDeleteOriginalAfterEncode === true;
            const batch: Batch = {
                version: 1,
                recordedId: r.id,
                sourceId: v.sourceId ?? 0,
                reserveId: v.reserve.id,
                sessionId: v.sessionId,
                source: item ? fingerprint(r, item) : '',
                requestedRemoveOriginal: remove,
                jobs: jobsFor(v, v.sourceId ?? 0, remove),
            };
            const payload = JSON.stringify(batch),
                digest = digestText(payload);
            if (Buffer.byteLength(payload) > 48000) throw Error('AutoEncodePayloadTooLarge');
            if (updated.affected !== 1) {
                const previous = await tx.findOneBy(AutoEncodeOutbox, { recordedId: r.id });
                // This is an acknowledgement of an existing terminal result only. Local identity
                // may temporarily disappear or recover between commit and response. Never rebind it.
                if (previous?.digest === digest && previous.payload === payload) return;
                throw Error('AutoEncodeFinishAlreadyChanged');
            }
            let uncertainSession = false;
            if (v.sessionId !== null) {
                const scope = { id: v.sessionId, reserveId: v.reserve.id };
                const where = { ...scope, recordedId: r.id };
                const session = await tx.findOneBy(RecordingSession, scope);
                if (!session) throw Error('AutoEncodeSessionChanged');
                // A failed first-data/link write does not prove an uninterrupted capture.
                // The ONLY live session for this reserve may be closed as review-only.
                if (
                    !v.recovered &&
                    v.postCloseFrom === session.state &&
                    ['PREPARING', 'WAITING_BOUNDARY', 'RECORDING', 'RECONNECTING', 'FINALIZING'].includes(
                        session.state,
                    ) &&
                    (session.recordedId === null || ['PREPARING', 'WAITING_BOUNDARY'].includes(session.state))
                ) {
                    if (session.recordedId !== null && session.recordedId !== r.id)
                        throw Error('AutoEncodeSessionChanged');
                    if (
                        (await tx.countBy(RecordingSession, { reserveId: v.reserve.id, state: Not('FINISHED') })) !==
                            1 ||
                        (await tx.countBy(RecordingSession, { recordedId: r.id, id: Not(v.sessionId) })) !== 0
                    )
                        throw Error('AutoEncodeSessionChanged');
                    const patched = await tx.update(
                        RecordingSession,
                        { ...scope, state: session.state, recordedId: session.recordedId ?? IsNull() },
                        { recordedId: r.id, state: 'FINALIZING', updatedAt: Date.now() },
                    );
                    if (patched.affected !== 1) throw Error('AutoEncodeSessionChanged');
                    session.recordedId = r.id;
                    session.state = 'FINALIZING';
                    uncertainSession = true;
                }
                if (session.recordedId !== r.id) throw Error('AutoEncodeSessionChanged');
                // The recorder already drained the sink. Repair only the exact previously observed
                // open state if its earlier transition failed. Never reopen a terminal session.
                if (
                    !v.recovered &&
                    session &&
                    session.state === v.postCloseFrom &&
                    ['RECORDING', 'RECONNECTING'].includes(session.state)
                ) {
                    const repaired = await tx.update(
                        RecordingSession,
                        { ...where, state: session.state },
                        { state: 'FINALIZING', updatedAt: Date.now() },
                    );
                    if (repaired.affected !== 1) throw Error('AutoEncodeSessionChanged');
                    session.state = 'FINALIZING';
                }
                if (
                    !session ||
                    (session.state !== 'FINALIZING' &&
                        !(v.recovered && ['RECORDING', 'RECONNECTING', 'FINISHED'].includes(session.state)))
                )
                    throw Error('AutoEncodeSessionChanged');
                const changed = await tx.update(
                    RecordingSession,
                    { id: session.id, state: session.state, recordedId: r.id, reserveId: v.reserve.id },
                    {
                        state: 'FINISHED',
                        actualEndAt: session.actualEndAt ?? Date.now(),
                        updatedAt: Date.now(),
                        resultStatus: v.status,
                        endReason: v.endReason,
                    },
                );
                if (changed.affected !== 1) throw Error('AutoEncodeSessionChanged');
            }
            await tx.insert(AutoEncodeOutbox, {
                recordedId: r.id,
                delivery: randomUUID(),
                owner: validUuid(owner) ? owner : null,
                ledger: null,
                state: valid && v.sessionId !== null && !uncertainSession && validUuid(owner) ? 'pending' : 'review',
                digest,
                payload,
                acceptedIds: null,
            });
        }),
    );
}

export interface BundleReceiver {
    identity(): string | null;
    arm(): Promise<void>;
    canTakeNew?(): boolean;
    /** エンコードを無効にしている (concurrentEncodeNum: 0)。 */
    disabled?(): boolean;
    receipt(delivery: string, digest: string): Promise<{ ids: number[]; active: boolean } | null>;
    admit(delivery: string, digest: string, jobs: apid.AddEncodeProgramOption[]): Promise<number[]>;
}
export async function drainAutoEncode(
    db: DataSource,
    owner: string,
    recv: BundleReceiver,
    alive: () => boolean,
    cursor = { pending: 0, accepted: 0 },
): Promise<number> {
    if (!validUuid(owner) || !alive()) return 0;
    if (recv.disabled?.() === true) {
        // main と同じく依頼を捨てる。元ファイルの保護も解く。
        await db.getRepository(AutoEncodeOutbox).update({ owner, state: Not('retired') }, { state: 'retired' });
        return 0;
    }
    // This initial read is only an optimization. Never admit/ack against it.
    if (
        !(await db.getRepository(AutoEncodeOutbox).existsBy([
            { owner, state: 'pending' },
            { owner, state: 'accepted' },
        ]))
    )
        return 0;
    return isolatedMailbox(db, conn => drainOwned(conn, owner, recv, alive, cursor));
}
async function drainOwned(
    db: DataSource,
    owner: string,
    recv: BundleReceiver,
    alive: () => boolean,
    cursor: { pending: number; accepted: number },
): Promise<number> {
    const ledger = recv.identity();
    if (!validUuid(owner) || !validUuid(ledger) || !alive()) return 0;
    const repo = db.getRepository(AutoEncodeOutbox);
    let n = 0;
    const pick = async (kind: 'pending' | 'accepted') => {
        const query = (after: number) =>
            repo.find({
                where:
                    kind === 'pending'
                        ? [
                              { state: kind, owner, ledger: IsNull(), recordedId: MoreThan(after) },
                              { state: kind, owner, ledger, recordedId: MoreThan(after) },
                          ]
                        : { state: kind, owner, ledger, recordedId: MoreThan(after) },
                order: { recordedId: 'ASC' },
                take: 8,
            });
        let found = await query(cursor[kind]);
        if (!found.length && cursor[kind]) found = await query(0);
        return found;
    };
    let failure: unknown;
    const rows = await pick('pending');
    for (const row of rows) {
        cursor.pending = row.recordedId;
        try {
            if (!alive() || recv.identity() !== ledger) break;
            const base = {
                recordedId: row.recordedId,
                delivery: row.delivery,
                digest: row.digest,
                owner,
                state: 'pending' as const,
            };
            if (row.ledger === null) {
                if (recv.canTakeNew?.() === false) continue;
                // A crash immediately after pinning must not allow the legacy queue-only
                // migration tool to replace even a never-used receiver generation.
                await recv.arm();
                if (!alive() || recv.identity() !== ledger) break;
                const claimed = await repo.update({ ...base, ledger: IsNull() }, { ledger });
                if (claimed.affected !== 1) continue;
            }
            const bound = { ...base, ledger };
            if (!validUuid(row.delivery) || digestText(row.payload) !== row.digest) {
                await repo.update(bound, { state: 'review' });
                continue;
            }
            const b = JSON.parse(row.payload) as Batch;
            let ids = (await recv.receipt(row.delivery, row.digest))?.ids;
            if (!ids) {
                const r = await db.manager.findOneBy(Recorded, { id: row.recordedId });
                const v = pos(b.sourceId)
                    ? await db.manager.findOneBy(VideoFile, { id: b.sourceId, recordedId: row.recordedId })
                    : null;
                if (
                    b.version !== 1 ||
                    b.recordedId !== row.recordedId ||
                    !r ||
                    r.isRecording ||
                    r.reserveId !== b.reserveId ||
                    !eligibleResult(r.recordingStatus ?? null, r.endReason ?? null) ||
                    !v ||
                    v.type !== 'ts' ||
                    v.isExternalFile ||
                    v.parentDirectoryName === 'tmp' ||
                    fingerprint(r, v) !== b.source ||
                    !Array.isArray(b.jobs) ||
                    b.jobs.length < 1 ||
                    b.jobs.length > 3 ||
                    b.jobs.some(
                        j =>
                            !j ||
                            j.recordedId !== r.id ||
                            j.sourceVideoFileId !== v.id ||
                            !j.mode ||
                            !j.parentDir ||
                            j.removeOriginal !== (b.requestedRemoveOriginal === true),
                    )
                ) {
                    await repo.update(bound, { state: 'review' });
                    continue;
                }
                if (!alive() || recv.identity() !== ledger) break;
                ids = await recv.admit(row.delivery, row.digest, b.jobs);
            }
            if (!alive() || recv.identity() !== ledger) break;
            if (ids.length !== b.jobs.length || !ids.every(pos) || new Set(ids).size !== ids.length)
                throw Error('AutoEncodeReceiptInvalid');
            const ack = await repo.update(bound, { state: 'accepted', acceptedIds: JSON.stringify(ids) });
            n += ack.affected ?? 0;
        } catch (err) {
            failure = err;
        }
    }
    if (alive() && recv.identity() === ledger) {
        const accepted = await pick('accepted');
        for (const a of accepted) {
            cursor.accepted = a.recordedId;
            if (!alive()) break;
            const receipt = await recv.receipt(a.delivery, a.digest);
            if (!receipt || JSON.stringify(receipt.ids) !== a.acceptedIds) continue;
            if (!receipt.active && alive() && recv.identity() === ledger)
                await repo.update(
                    {
                        recordedId: a.recordedId,
                        delivery: a.delivery,
                        digest: a.digest,
                        ledger,
                        owner,
                        state: 'accepted',
                    },
                    { state: 'retired' },
                );
        }
    }
    if (failure) throw failure;
    return n;
}
export async function autoEncodeBlocksDeletion(db: DataSource, recordedId?: number): Promise<boolean> {
    return (
        (await db
            .getRepository(AutoEncodeOutbox)
            .countBy({ ...(recordedId !== undefined ? { recordedId } : {}), state: Not('retired') })) !== 0
    );
}

/**
 * エンコード出力を確認した後の元ファイル削除の直前に呼ぶ。Service は同じ元ファイルを使う
 * 他のジョブが残っていると削除を要求しないため、受領済みの依頼に限りガードを解く。
 */
export async function releaseAutoEncodeSource(db: DataSource, recordedId: number, sourceId: number): Promise<void> {
    const repo = db.getRepository(AutoEncodeOutbox);
    const row = await repo.findOneBy({ recordedId, state: 'accepted' });
    if (row === null || (JSON.parse(row.payload) as Batch).sourceId !== sourceId) return;
    await repo.update({ recordedId, delivery: row.delivery, state: 'accepted' }, { state: 'retired' });
}
/** 利用者が録画や動画を削除するときは、その録画の依頼を破棄する。 */
export async function discardAutoEncode(db: DataSource, recordedId: number): Promise<void> {
    await db.getRepository(AutoEncodeOutbox).update({ recordedId, state: Not('retired') }, { state: 'retired' });
}

/** 録画完了を確定できなかった依頼を、実行しない要確認として残す。 */
export async function persistAutoEncodeReview(db: DataSource, v: OutboxFinish, owner: string | null): Promise<void> {
    const batch: Batch = {
        version: 1,
        recordedId: v.recordedId,
        sourceId: v.sourceId ?? 0,
        reserveId: v.reserve.id,
        sessionId: v.sessionId,
        source: '',
        requestedRemoveOriginal: false,
        jobs: jobsFor(v, v.sourceId ?? 0, false),
    };
    const payload = JSON.stringify(batch);
    await db.getRepository(AutoEncodeOutbox).insert({
        recordedId: v.recordedId,
        delivery: randomUUID(),
        owner: validUuid(owner) ? owner : null,
        ledger: null,
        state: 'review',
        digest: digestText(payload),
        payload,
        acceptedIds: null,
    });
}

const sourceOf = (payload: string): number => {
    try {
        return Number((JSON.parse(payload) as Batch).sourceId) || 0;
    } catch {
        return 0;
    }
};

/** この動画ファイルを消すと、残っている依頼が元ファイルを失うか。 */
export async function autoEncodeHoldsFile(db: DataSource, recordedId: number, videoFileId: number): Promise<boolean> {
    const rows = await db.getRepository(AutoEncodeOutbox).findBy({ recordedId, state: Not('retired') });
    return rows.some(row => [0, videoFileId].includes(sourceOf(row.payload)));
}
/** 利用者が動画を削除するとき、その動画を元にする依頼 (元が無い依頼を含む) だけを破棄する。 */
export async function discardAutoEncodeForFile(db: DataSource, recordedId: number, videoFileId: number): Promise<void> {
    if (await autoEncodeHoldsFile(db, recordedId, videoFileId)) await discardAutoEncode(db, recordedId);
}
