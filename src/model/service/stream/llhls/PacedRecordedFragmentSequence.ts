import { Readable } from 'node:stream';
import type { PacedRecordingWindow } from '../util/IHLSMemoryStoreModel';
import { RecordedFragmentProducer, RecordedFragmentProducerFactory, waitAbort } from './RecordedFragmentHLSSequence';
import RecordedFragmentTimeline from './RecordedFragmentTimeline';

interface Outcome {
    ended: boolean;
    reason: string | null;
    generations: number;
    segments: number;
    bytes: number;
    sourceCleanupConfirmed: boolean;
    storeCleanupConfirmed: boolean;
    lateCleanup?: Promise<boolean>;
}
const MiB = 1024 * 1024;

// Strict incremental subset of the muxer's output, rather than permitting unbounded
// Fmp4Packager slots/leading/trailing extras. No timestamps/metadata are silently dropped.
// mfra is a terminal file index; it is never exposed as a rebased media fragment.
async function* boxes(input: Readable): AsyncGenerator<{ type: string; data: Buffer }> {
    const header = Buffer.alloc(8);
    let used = 0,
        box: Buffer | null = null,
        type = '';
    for await (const chunk of input) {
        if (!Buffer.isBuffer(chunk) || chunk.length > MiB) throw new Error('invalid recorded input chunk');
        for (let i = 0; i < chunk.length;) {
            if (!box) {
                const take = Math.min(8 - used, chunk.length - i);
                chunk.copy(header, used, i, i + take);
                i += take;
                used += take;
                if (used < 8) continue;
                const size = header.readUInt32BE();
                type = header.toString('latin1', 4);
                const limit =
                    type === 'mdat'
                        ? 8 * MiB
                        : type === 'ftyp'
                          ? 65536
                          : ['moov', 'moof', 'mfra'].includes(type)
                            ? MiB
                            : 0;
                if (size < 9 || size > limit) throw new Error('unsupported paced box or size: ' + type);
                box = Buffer.allocUnsafe(size);
                header.copy(box);
            }
            const take = Math.min(box.length - used, chunk.length - i);
            chunk.copy(box, used, i, i + take);
            i += take;
            used += take;
            if (used === box.length) {
                const data = box;
                box = null;
                used = 0;
                yield { type, data };
            }
        }
    }
    if (used || box) throw new Error('truncated paced recording');
}

/** Internal release gate. Caller owns a fresh playback window; no public URL/start route,
 * database mutation, recording-path reopen or FFmpeg spawn is performed by this class.
 * When cleanup is ambiguous the caller must retain its recording reference. */
export default class PacedRecordedFragmentSequence {
    private used = false;
    public constructor(
        private readonly window: PacedRecordingWindow,
        private readonly idleMs = 30000,
        private readonly stopMs = 5000,
        private readonly viewerIdleMs = 90000,
    ) {}

    public async run(factories: RecordedFragmentProducerFactory[], signal?: AbortSignal): Promise<Outcome> {
        if (this.used) throw new Error('paced recording already used');
        this.used = true;
        const result: Outcome = {
            ended: false,
            reason: null,
            generations: 0,
            segments: 0,
            bytes: 0,
            sourceCleanupConfirmed: true,
            storeCleanupConfirmed: true,
        };
        const local = new AbortController(),
            stop = (): void => local.abort();
        let timer: ReturnType<typeof setTimeout> | undefined, stopTimer: ReturnType<typeof setTimeout> | undefined;
        const progress = (): void => {
            clearTimeout(timer);
            timer = setTimeout(stop, this.idleMs);
        };
        let pending: Promise<RecordedFragmentProducer> | null = null,
            producer: RecordedFragmentProducer | null = null;
        let sourceError: Error | undefined;
        let reader: ReturnType<typeof boxes> | undefined;
        const interruptRead = (): void => {
            if (producer?.output instanceof Readable) producer.output.destroy();
        };
        local.signal.addEventListener('abort', interruptRead);
        signal?.addEventListener('abort', stop, { once: true });
        this.window.signal.addEventListener('abort', stop, { once: true });
        if (signal?.aborted || this.window.signal.aborted) stop();
        const timeline = new RecordedFragmentTimeline();
        const capacity = async (bytes = 0): Promise<void> => {
            // Intentional backpressure is not a stalled encoder. Viewer keep may extend this wait, not a blocked source read.
            clearTimeout(timer);
            await this.window.wait(local.signal, bytes, this.viewerIdleMs);
            progress();
        };
        try {
            if (
                factories.length < 2 ||
                factories.length > 8 ||
                !Number.isInteger(this.idleMs) ||
                this.idleMs < 10 ||
                this.idleMs > 120000 ||
                !Number.isInteger(this.stopMs) ||
                this.stopMs < 10 ||
                this.stopMs > 10000 ||
                !Number.isInteger(this.viewerIdleMs) ||
                this.viewerIdleMs < 10 ||
                this.viewerIdleMs > 300000
            )
                throw new Error('invalid paced recording limits');
            progress();
            for (const [generation, factory] of factories.entries()) {
                await capacity();
                pending = Promise.resolve().then(() => factory(local.signal));
                producer = await waitAbort(pending, local.signal);
                const completion = producer?.finished;
                if (completion && typeof completion.catch === 'function')
                    void completion.catch(error => {
                        sourceError = error instanceof Error ? error : new Error('paced producer failed');
                        stop();
                    });
                if (
                    !producer ||
                    !(producer.output instanceof Readable) ||
                    typeof completion?.catch !== 'function' ||
                    typeof producer.stop !== 'function'
                )
                    throw new Error('invalid paced producer');
                pending = null;
                let ftyp: Buffer | null = null,
                    init: Buffer | null = null,
                    moof: Buffer | null = null,
                    first = true,
                    trailer = false;
                reader = boxes(producer.output);
                while (true) {
                    // An unusual/non-cooperative Readable must not make the session's cancellation deadline inert.
                    const step = await waitAbort(reader.next(), local.signal);
                    if (step.done) break;
                    const box = step.value;
                    if (local.signal.aborted || trailer) throw new Error('cancelled or data after paced trailer');
                    if (!ftyp) {
                        if (box.type !== 'ftyp') throw new Error('missing paced ftyp');
                        ftyp = box.data;
                    } else if (!init) {
                        if (box.type !== 'moov' || box.data.length + ftyp.length > MiB)
                            throw new Error('invalid paced moov');
                        init = Buffer.concat([ftyp, box.data]);
                    } else if (moof) {
                        if (box.type !== 'mdat' || moof.length + box.data.length > 8 * MiB)
                            throw new Error('invalid paced media pair');
                        await capacity(moof.length + box.data.length);
                        const seg = timeline.appendOne(init, Buffer.concat([moof, box.data]), first);
                        this.window.append(first ? init : null, seg.data, seg.duration, generation);
                        first = false;
                        moof = null;
                        result.segments++;
                        result.bytes += seg.data.length;
                        progress();
                    } else if (box.type === 'moof') {
                        // Permit one bounded next header/moof (or trailer/EOF) before waiting. Last full window
                        // can finalize without a spurious fetch; never pull that next mdat while ahead is full.
                        await capacity();
                        moof = box.data;
                    } else if (box.type === 'mfra' && !first) trailer = true;
                    else throw new Error('unexpected paced media box');
                }
                reader = undefined;
                await waitAbort(completion, local.signal);
                if (local.signal.aborted || first || moof) throw new Error('incomplete paced generation');
                producer = null;
                result.generations++;
            }
            this.window.finish(result.generations - 1);
            result.ended = true;
        } catch (error) {
            // Losing the store must not skip source cancellation/closure.
            try {
                this.window.close();
            } catch {
                result.storeCleanupConfirmed = false;
            }
            result.reason = sourceError?.message ?? (error instanceof Error ? error.message : 'paced recording failed');
            stop();
            if (producer || pending) {
                result.sourceCleanupConfirmed = false;
                const readStopped =
                    reader?.return(undefined).then(
                        () => true,
                        () => false,
                    ) ?? Promise.resolve(true);
                const cleanup = Promise.resolve(producer ?? pending!)
                    .then(async p => {
                        if (!p || !(p.output instanceof Readable) || typeof p.stop !== 'function') return false;
                        if (p.finished) void p.finished.catch(() => undefined);
                        p.output.destroy();
                        await p.stop();
                        return await readStopped;
                    })
                    .catch(() => false);
                result.sourceCleanupConfirmed = await Promise.race([
                    cleanup,
                    new Promise<boolean>(resolve => {
                        stopTimer = setTimeout(() => resolve(false), this.stopMs);
                    }),
                ]);
                if (!result.sourceCleanupConfirmed) result.lateCleanup = cleanup;
            }
        } finally {
            clearTimeout(timer);
            clearTimeout(stopTimer);
            local.signal.removeEventListener('abort', interruptRead);
            signal?.removeEventListener('abort', stop);
            this.window.signal.removeEventListener('abort', stop);
        }
        return result;
    }
}
