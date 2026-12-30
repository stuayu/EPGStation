import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import * as apid from '../../../../../api';
import {
    ContinuationFileReadDependencies,
    ContinuationReadResources,
    VerifiedContinuationMetadata,
    verifyContinuationOpen,
    reserveContinuationReadSlot,
    disposeContinuationReadResources,
} from '../../ContinuationFileRead';
import { parseContinuationPlan, continuationOrdinal } from '../../../operator/recording/RecordingContinuationPlan';
import IHLSMemoryStoreModel, { PacedRecordingWindow } from '../util/IHLSMemoryStoreModel';
import PacedRecordedFragmentSequence from './PacedRecordedFragmentSequence';
import RecordedFragmentHLSSequence, {
    RecordedFragmentProducer,
    RecordedFragmentSequenceResult,
    waitAbort,
} from './RecordedFragmentHLSSequence';

export type VerifiedEncoderFactory = (
    source: Readable,
    metadata: Readonly<Pick<VerifiedContinuationMetadata, 'recordedId' | 'videoFileId' | 'size'>>,
    signal?: AbortSignal,
) => RecordedFragmentProducer | Promise<RecordedFragmentProducer>;

/** Internal isolated preflight: no production API. Outer recording reference spans all
 * fragments; each source FD is revalidated and separately referenced. Owner's encoder
 * contract requires clean child close and complete input consumption. Unknown stop or
 * acquisition response retains refs; never release on timeout alone. */
export default class VerifiedContinuationPreflight {
    public constructor(
        private readonly store: IHLSMemoryStoreModel,
        private readonly deps: ContinuationFileReadDependencies,
        private readonly deadlineMs = 120000,
        private readonly observedDigest?: (segmentNo: number, sha256: string) => void,
    ) {}

    public async run(
        streamId: apid.StreamId,
        sessionId: number,
        segments: number[],
        encoder: VerifiedEncoderFactory,
        signal?: AbortSignal,
    ): Promise<RecordedFragmentSequenceResult> {
        return await this.execute(false, streamId, sessionId, segments, encoder, signal);
    }

    /** Internal staged entry; does NOT bind any public route or enable recording reads.
     * Real files require the same POSIX, feature flag, snapshot, owner and pinned FD checks as run(). */
    public async runPaced(
        streamId: apid.StreamId,
        sessionId: number,
        segments: number[],
        encoder: VerifiedEncoderFactory,
        signal?: AbortSignal,
        sessionReady?: (control: Pick<PacedRecordingWindow, 'keep'>) => void,
    ): Promise<RecordedFragmentSequenceResult> {
        return await this.execute(true, streamId, sessionId, segments, encoder, signal, sessionReady);
    }

    private async execute(
        paced: boolean,
        streamId: apid.StreamId,
        sessionId: number,
        segments: number[],
        encoder: VerifiedEncoderFactory,
        signal?: AbortSignal,
        sessionReady?: (control: Pick<PacedRecordingWindow, 'keep'>) => void,
    ): Promise<RecordedFragmentSequenceResult> {
        const failed = (reason: string, confirmed = true): RecordedFragmentSequenceResult => ({
            outcome: 'fallback',
            reason,
            fragments: 0,
            segments: 0,
            bytes: 0,
            sourceCleanupConfirmed: confirmed,
            storeCleanupConfirmed: true,
        });
        const fixedSegments = [...segments];
        if (
            !Number.isSafeInteger(sessionId) ||
            sessionId <= 0 ||
            fixedSegments.length < 2 ||
            fixedSegments.length > 8 ||
            ![1, 2].includes(fixedSegments[0]) ||
            fixedSegments.some((n, i) => !Number.isInteger(n) || n !== fixedSegments[0] + i || n > 8) ||
            this.deps.config().recording?.storageContinuationReadEnabled !== true ||
            process.platform === 'win32' ||
            signal?.aborted ||
            (paced && !this.store.openPacedRecording) ||
            !Number.isSafeInteger(this.deadlineMs) ||
            this.deadlineMs < 10 ||
            this.deadlineMs > 600000
        )
            return failed('continuation selection invalid');
        let outer: (() => Promise<void>) | undefined;
        let acquiring = false;
        const controller = new AbortController();
        const cancel = (): void => controller.abort();
        signal?.addEventListener('abort', cancel, { once: true });
        if (signal?.aborted) cancel();
        let deadline = setTimeout(cancel, this.deadlineMs);
        const localSignal = controller.signal;
        try {
            // DB only, no filesystem before resolving the owner. Revalidate every fragment again under reference.
            const session = await waitAbort(this.deps.sessions.findById(sessionId), localSignal);
            if (
                localSignal.aborted ||
                !session ||
                session.recordedId == null ||
                session.state !== 'FINISHED' ||
                session.endReason !== 'storage-segmented'
            )
                return failed('continuation session unconfirmed');
            const expectedRecorded = session.recordedId,
                expectedReserve = session.reserveId;
            const rows = await waitAbort(
                this.deps.records.findRecordingContinuations(expectedRecorded, sessionId),
                localSignal,
            );
            if (localSignal.aborted) return failed('cancelled');
            let ownerId: number | undefined;
            const snapshot = new Map<number, string>();
            for (const n of fixedSegments) {
                const row = rows.find(r => r.segmentNo === (n === 1 ? 2 : n));
                if (!row) return failed('continuation gap');
                const plan = parseContinuationPlan(row.planJson);
                if (
                    plan.recordedId !== expectedRecorded ||
                    plan.sessionId !== sessionId ||
                    plan.reserveId !== expectedReserve ||
                    continuationOrdinal(plan) !== (n === 1 ? 2 : n) ||
                    (ownerId !== undefined && plan.videoFileId !== ownerId)
                )
                    return failed('continuation owner mismatch');
                ownerId = plan.videoFileId;
                snapshot.set(
                    row.segmentNo,
                    JSON.stringify([row.state, row.planJson, row.identityJson, row.observedSize]),
                );
            }
            if (ownerId === undefined || localSignal.aborted) return failed('continuation owner missing');
            acquiring = true;
            const pendingOuter = this.deps.acquire(ownerId);
            try {
                outer = await waitAbort(pendingOuter, localSignal);
            } catch (error) {
                if (!localSignal.aborted) throw error;
                const lateCleanup = pendingOuter
                    .then(
                        async release => {
                            await release();
                            return true;
                        },
                        error => error instanceof Error && error.message === 'RecordingFileReferenceBusy',
                    )
                    .catch(() => false);
                return { ...failed('recording reference acquisition cancelled', false), lateCleanup };
            }
            acquiring = false;
            const expectedOwner = ownerId;
            const checkRows = async (recordedId: number, sid: number) => {
                if (recordedId !== expectedRecorded || sid !== sessionId)
                    throw new Error('continuation snapshot changed');
                const currentRows = await this.deps.records.findRecordingContinuations(recordedId, sid);
                for (const [ordinal, fingerprint] of snapshot) {
                    const row = currentRows.find(r => r.segmentNo === ordinal);
                    if (
                        !row ||
                        JSON.stringify([row.state, row.planJson, row.identityJson, row.observedSize]) !== fingerprint
                    )
                        throw new Error('continuation snapshot changed');
                }
                return currentRows;
            };
            let totalTsBytes = 0;
            const factories = fixedSegments.map(
                segmentNo =>
                    async (fragmentSignal?: AbortSignal): Promise<RecordedFragmentProducer> => {
                        const resources: ContinuationReadResources = {};
                        let slot: (() => void) | undefined;
                        let disposed: Promise<void> | undefined;
                        const dispose = (): Promise<void> => {
                            if (disposed === undefined)
                                disposed =
                                    slot === undefined
                                        ? Promise.resolve()
                                        : disposeContinuationReadResources(resources, slot);
                            return disposed;
                        };
                        let verified: VerifiedContinuationMetadata;
                        let acquisitionUnconfirmed = false;
                        try {
                            slot = reserveContinuationReadSlot();
                            const meta = await verifyContinuationOpen(
                                sessionId,
                                segmentNo,
                                {
                                    ...this.deps,
                                    sessions: {
                                        ...this.deps.sessions,
                                        findById: async id => {
                                            const current = await this.deps.sessions.findById(id);
                                            if (
                                                !current ||
                                                current.recordedId !== expectedRecorded ||
                                                current.reserveId !== expectedReserve ||
                                                current.state !== 'FINISHED' ||
                                                current.endReason !== 'storage-segmented'
                                            )
                                                throw new Error('continuation session changed');
                                            return current;
                                        },
                                    },
                                    records: {
                                        ...this.deps.records,
                                        findId: id => this.deps.records.findId(id),
                                        findRecordingContinuations: checkRows,
                                    },
                                    acquire: async videoId => {
                                        if (videoId !== expectedOwner) throw new Error('ContinuationReadUnconfirmed');
                                        try {
                                            return await this.deps.acquire(videoId);
                                        } catch (error) {
                                            acquisitionUnconfirmed = !(
                                                error instanceof Error && error.message === 'RecordingFileReferenceBusy'
                                            );
                                            throw error;
                                        }
                                    },
                                },
                                () => fragmentSignal?.aborted === true,
                                resources,
                            );
                            if (
                                !meta ||
                                meta.videoFileId !== expectedOwner ||
                                meta.recordedId !== expectedRecorded ||
                                fragmentSignal?.aborted ||
                                !resources.handle
                            )
                                throw new Error('continuation source unconfirmed');
                            totalTsBytes += meta.size;
                            if (!Number.isSafeInteger(totalTsBytes) || (!paced && totalTsBytes > 64 * 1024 * 1024))
                                throw new Error('TS preflight bound exceeded');
                            verified = meta;
                        } catch (error) {
                            // No child was opened. Explicit stopped producer lets sequence distinguish confirmed fd cleanup from failure.
                            let clean = !acquisitionUnconfirmed;
                            try {
                                await dispose();
                            } catch {
                                clean = false;
                            }
                            const rejected = Promise.reject(error);
                            void rejected.catch(() => undefined);
                            return {
                                output: Readable.from([]),
                                finished: rejected,
                                stop: async () => {
                                    if (!clean) throw new Error('continuation descriptor cleanup unconfirmed');
                                },
                            };
                        }

                        const handle = resources.handle!;
                        const hash =
                            this.observedDigest && verified.size <= 8 * 1024 * 1024 ? createHash('sha256') : undefined;
                        let consumed = 0;
                        const input = Readable.from(
                            (async function* () {
                                while (consumed < verified.size) {
                                    if (fragmentSignal?.aborted) throw new Error('continuation source cancelled');
                                    const buf = Buffer.allocUnsafe(Math.min(188 * 1024, verified.size - consumed));
                                    const { bytesRead } = await handle.read(buf, 0, buf.length, consumed);
                                    if (bytesRead <= 0) throw new Error('continuation source truncated');
                                    consumed += bytesRead;
                                    if (fragmentSignal?.aborted) throw new Error('continuation source cancelled');
                                    const chunk = buf.subarray(0, bytesRead);
                                    hash?.update(chunk);
                                    yield chunk;
                                }
                            })(),
                        );
                        // If encoder creation itself rejects, it may have spawned an unconfirmed child.
                        // Retain source & outer reference; do not claim it is safe to release.
                        const producer = await encoder(
                            input,
                            { recordedId: verified.recordedId, videoFileId: verified.videoFileId, size: verified.size },
                            fragmentSignal,
                        );
                        const finished = producer.finished.then(async () => {
                            if (!input.readableEnded || consumed !== verified.size)
                                throw new Error('continuation input not completely consumed');
                            await verified.assertUnchanged();
                            await checkRows(expectedRecorded, sessionId);
                            await dispose();
                            if (hash) this.observedDigest?.(segmentNo, hash.digest('hex'));
                        });
                        void finished.catch(() => undefined);
                        return {
                            output: producer.output,
                            finished,
                            stop: async () => {
                                input.destroy();
                                await producer.stop();
                                await dispose();
                            },
                        };
                    },
            );
            let window: PacedRecordingWindow | undefined, result: RecordedFragmentSequenceResult;
            if (!paced)
                result = await new RecordedFragmentHLSSequence(this.store).run(streamId, factories, localSignal);
            else {
                let sourceMayHaveStarted = false;
                try {
                    window = this.store.openPacedRecording!(streamId);
                    sessionReady?.({ keep: window.keep });
                    // The preflight's short acquisition deadline must not end an active viewer's session.
                    // Separate fixed lifetime plus the writer's progress/idle timeout bound both paths.
                    clearTimeout(deadline);
                    deadline = setTimeout(cancel, 6 * 60 * 60 * 1000);
                    sourceMayHaveStarted = true;
                    const pacedResult = await new PacedRecordedFragmentSequence(window).run(factories, localSignal);
                    result = {
                        outcome: pacedResult.ended ? 'committed' : 'fallback',
                        reason: pacedResult.reason,
                        fragments: pacedResult.generations,
                        segments: pacedResult.segments,
                        bytes: pacedResult.bytes,
                        sourceCleanupConfirmed: pacedResult.sourceCleanupConfirmed,
                        storeCleanupConfirmed: pacedResult.storeCleanupConfirmed,
                        lateCleanup: pacedResult.lateCleanup,
                    };
                } catch (error) {
                    // An occupied ID throws before any source is opened. Any other unknown lifecycle is retained.
                    window?.close();
                    result = failed(
                        error instanceof Error ? error.message : 'paced recording failed',
                        !sourceMayHaveStarted,
                    );
                } finally {
                    clearTimeout(deadline);
                    deadline = setTimeout(cancel, this.deadlineMs);
                }
            }
            if (result.sourceCleanupConfirmed) {
                const release = outer;
                outer = undefined; // ambiguous release must not be repeated
                const releasePromise = Promise.resolve().then(() => release());
                try {
                    await waitAbort(releasePromise, localSignal);
                } catch {
                    result.lateCleanup = releasePromise.then(
                        () => true,
                        () => false,
                    );
                    result.sourceCleanupConfirmed = false;
                    if (result.outcome === 'committed') {
                        try {
                            if (window) window.close();
                            else this.store.delete(streamId);
                        } catch {
                            result.storeCleanupConfirmed = false;
                        }
                        if (!window && this.store.has(streamId)) result.storeCleanupConfirmed = false;
                        result.outcome = 'fallback';
                        result.reason = 'recording reference release unconfirmed';
                    }
                }
            } else if (result.lateCleanup !== undefined) {
                const release = outer;
                outer = undefined;
                const late = result.lateCleanup;
                result.lateCleanup = late
                    .then(async confirmed => {
                        if (!confirmed) return false;
                        await release();
                        return true;
                    })
                    .catch(() => false);
            }
            return result;
        } catch (error) {
            // Unknown acquisition/encoder lifecycle must not be translated into a confirmed release.
            return failed(
                error instanceof Error ? error.message : 'continuation preflight failed',
                (!acquiring || (error instanceof Error && error.message === 'RecordingFileReferenceBusy')) &&
                    outer === undefined,
            );
        } finally {
            clearTimeout(deadline);
            signal?.removeEventListener('abort', cancel);
        }
    }
}
