import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as apid from '../../../../../api';
import IHLSMemoryStoreModel from '../util/IHLSMemoryStoreModel';
import Fmp4Packager from './Fmp4Packager';
import Mp4CodecUtil from './Mp4CodecUtil';
import RecordedFragmentTimeline from './RecordedFragmentTimeline';
import { Fmp4PackagerSegment } from './IFmp4Packager';

/** Owner opens verified source FD and owns the encoder/recording reference.
 * finished resolves only after clean process close; stop resolves only when resources are closed. */
export interface RecordedFragmentProducer {
    output: Readable;
    finished: Promise<void>;
    stop: () => Promise<void>;
}
export type RecordedFragmentProducerFactory = (
    signal?: AbortSignal,
) => RecordedFragmentProducer | Promise<RecordedFragmentProducer>;
export interface RecordedFragmentSequenceResult {
    outcome: 'committed' | 'fallback';
    reason: string | null;
    fragments: number;
    segments: number;
    bytes: number;
    sourceCleanupConfirmed: boolean;
    storeCleanupConfirmed: boolean;
    /** Internal only, never serialize to a public API. True only on actual late stop confirmation. */
    lateCleanup?: Promise<boolean>;
}
type CompleteSegment = Pick<Fmp4PackagerSegment, 'data' | 'duration'>;
interface Fragment {
    init: Buffer;
    segments: CompleteSegment[];
}

/** Bounded preflight runtime, NOT a production playback API. It publishes only after
 * every fragment finishes cleanly. Existing streams are untouched on any failure.
 * Full-length recordings require a separately designed paced producer/reference lifecycle. */
export default class RecordedFragmentHLSSequence {
    public constructor(
        private readonly store: IHLSMemoryStoreModel,
        private readonly byteLimit = 32 * 1024 * 1024,
        private readonly segmentLimit = 160,
        private readonly deadlineMs = 120000,
    ) {}

    public async run(
        streamId: apid.StreamId,
        factories: RecordedFragmentProducerFactory[],
        signal?: AbortSignal,
    ): Promise<RecordedFragmentSequenceResult> {
        const result: RecordedFragmentSequenceResult = {
            outcome: 'fallback',
            reason: null,
            fragments: 0,
            segments: 0,
            bytes: 0,
            sourceCleanupConfirmed: true,
            storeCleanupConfirmed: true,
        };
        const fallback = (reason: string): RecordedFragmentSequenceResult => ({ ...result, reason });
        if (
            !Number.isSafeInteger(streamId) ||
            streamId < 0 ||
            factories.length < 2 ||
            factories.length > 8 ||
            !Number.isSafeInteger(this.byteLimit) ||
            this.byteLimit <= 0 ||
            this.byteLimit > 64 * 1024 * 1024 ||
            !Number.isSafeInteger(this.segmentLimit) ||
            this.segmentLimit <= 0 ||
            this.segmentLimit > 160 ||
            !Number.isSafeInteger(this.deadlineMs) ||
            this.deadlineMs < 10 ||
            this.deadlineMs > 600000
        )
            return fallback('invalid preflight bounds');
        const occupied = (): boolean =>
            this.store.has(streamId) ||
            this.store.has(streamId, 'v') ||
            this.store.has(streamId, 'a0') ||
            this.store.has(streamId, 'a1');
        if (occupied()) return fallback('stream already exists');
        const staged: Fragment[] = [];
        const timeline = new RecordedFragmentTimeline();
        let inputBytes = 0,
            outputBytes = 0,
            segments = 0;
        let created = false;
        let active: RecordedFragmentProducer | null = null;
        let opening = false;
        const controller = new AbortController();
        const cancel = (): void => controller.abort();
        signal?.addEventListener('abort', cancel, { once: true });
        if (signal?.aborted) cancel();
        const deadline = setTimeout(cancel, this.deadlineMs);
        const localSignal = controller.signal;
        try {
            for (const factory of factories) {
                if (localSignal.aborted) throw new Error('cancelled or preflight deadline');
                opening = true;
                const pending = Promise.resolve().then(() => factory(localSignal));
                try {
                    active = await waitAbort(pending, localSignal);
                } catch (error) {
                    // A late factory must not leak an encoder. Until owner confirms cleanup,
                    // the result remains unconfirmed and its recording reference must stay held.
                    if (localSignal.aborted)
                        result.lateCleanup = pending
                            .then(async producer => {
                                if (
                                    !producer ||
                                    !(producer.output instanceof Readable) ||
                                    typeof producer.stop !== 'function'
                                )
                                    return false;
                                if (producer.finished) void producer.finished.catch(() => undefined);
                                producer.output.destroy();
                                await producer.stop();
                                return true;
                            })
                            .catch(() => false);
                    throw error;
                }
                const producer = active;
                // A malformed factory may still return a rejecting completion promise. Observe it immediately.
                if (producer?.finished && typeof producer.finished.then === 'function')
                    void producer.finished.catch(() => undefined);
                if (
                    !producer ||
                    !(producer.output instanceof Readable) ||
                    typeof producer.stop !== 'function' ||
                    !producer.finished ||
                    typeof producer.finished.then !== 'function'
                )
                    throw new Error('invalid producer');
                opening = false;
                // Attach immediately so a process error can interrupt a blocked packager.
                const finished = producer.finished;
                let init: Buffer | null = null;
                const collected: CompleteSegment[] = [];
                const packager = new Fmp4Packager({ mode: 'recorded', partsPerSegment: 1, strictFinalization: true });
                const fail = (message: string): void => {
                    if (!packager.destroyed) packager.destroy(new Error(message));
                };
                packager.on('halted', () => fail('invalid or truncated fMP4'));
                packager.on('multiTrack', () => fail('multiple audio tracks unsupported'));
                packager.on('init', data => {
                    if (
                        init !== null ||
                        data.length <= 0 ||
                        data.length > 1024 * 1024 ||
                        Mp4CodecUtil.parseContinuationTracks(data) === null
                    ) {
                        fail('invalid fMP4 init');
                        return;
                    }
                    init = Buffer.from(data);
                    outputBytes += data.length;
                    if (outputBytes > this.byteLimit) fail('output memory bound exceeded');
                });
                packager.on('segment', segment => {
                    if (packager.destroyed) return;
                    if (
                        init === null ||
                        segment.data.length === 0 ||
                        segment.data.length > 8 * 1024 * 1024 ||
                        !Number.isFinite(segment.duration) ||
                        segment.duration <= 0 ||
                        segment.duration > 30
                    ) {
                        fail('invalid complete fMP4 segment');
                        return;
                    }
                    if (outputBytes + segment.data.length > this.byteLimit || segments + 1 > this.segmentLimit) {
                        fail('output memory bound exceeded');
                        return;
                    }
                    outputBytes += segment.data.length;
                    segments++;
                    collected.push({ data: segment.data, duration: segment.duration });
                });
                const limit = new Transform({
                    transform: (chunk: Buffer, _encoding, callback) => {
                        inputBytes += chunk.length;
                        if (inputBytes > this.byteLimit) callback(new Error('input memory bound exceeded'));
                        else callback(null, chunk);
                    },
                });
                const consumed = pipeline(producer.output, limit, packager, { signal: localSignal });
                await waitAbort(Promise.all([finished, consumed]), localSignal);
                active = null; // clean process and full stdout lifecycle proved
                if (localSignal.aborted || init === null || collected.length === 0)
                    throw new Error('incomplete fragment');
                const first = staged[0];
                if (first !== undefined) {
                    const before = Mp4CodecUtil.parseContinuationTracks(first.init);
                    const after = Mp4CodecUtil.parseContinuationTracks(init);
                    if (
                        before === null ||
                        after === null ||
                        before.length !== after.length ||
                        before.some(
                            (track, i) =>
                                track.trackId !== after[i].trackId ||
                                track.timescale !== after[i].timescale ||
                                track.codec !== after[i].codec ||
                                !track.stsd.equals(after[i].stsd),
                        )
                    )
                        throw new Error('incompatible fragment');
                }
                const rebased = timeline.append(
                    init,
                    collected.map(s => s.data),
                );
                collected.forEach((entry, i) => {
                    entry.data = rebased[i];
                });
                staged.push({ init, segments: collected });
                result.fragments = staged.length;
                result.segments = segments;
                result.bytes = outputBytes;
            }
            if (localSignal.aborted || occupied()) return fallback('cancelled or stream allocated during preflight');
            // No await between create and the entire publish. No externally observed partial playlist.
            this.store.create(streamId, 'recorded');
            created = true;
            for (const [index, fragment] of staged.entries()) {
                const generation = index === 0 ? 0 : this.store.beginRecordedDiscontinuity(streamId, fragment.init);
                if (generation !== index) throw new Error('discontinuity rejected');
                if (index === 0) this.store.setInit(streamId, fragment.init);
                for (const segment of fragment.segments)
                    this.store.addSegment(streamId, segment.data, segment.duration, undefined, generation);
            }
            this.store.markEnded(streamId, undefined, staged.length - 1);
            return { ...result, outcome: 'committed', reason: null };
        } catch (error) {
            if (created) {
                try {
                    this.store.delete(streamId);
                } catch {
                    result.storeCleanupConfirmed = false;
                }
                if (occupied()) result.storeCleanupConfirmed = false;
            }
            if (opening || active === undefined) result.sourceCleanupConfirmed = false;
            if (active !== null && active !== undefined) {
                try {
                    if (active.output instanceof Readable) active.output.destroy();
                    const stopping = active.stop();
                    try {
                        await waitForStop(stopping, 5000);
                    } catch {
                        result.sourceCleanupConfirmed = false;
                        result.lateCleanup = stopping.then(
                            () => true,
                            () => false,
                        );
                    }
                } catch {
                    result.sourceCleanupConfirmed = false;
                }
            }
            return fallback(error instanceof Error ? error.message : 'continuation preflight failed');
        } finally {
            clearTimeout(deadline);
            signal?.removeEventListener('abort', cancel);
        }
    }
}

async function waitForStop(stop: Promise<void>, timeoutMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            stop,
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error('producer stop unconfirmed')), timeoutMs);
            }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

export function waitAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const abort = (): void => {
            signal.removeEventListener('abort', abort);
            reject(new Error('cancelled or preflight deadline'));
        };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        void promise.then(
            value => {
                signal.removeEventListener('abort', abort);
                resolve(value);
            },
            error => {
                signal.removeEventListener('abort', abort);
                reject(error);
            },
        );
    });
}
