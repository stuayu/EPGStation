import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import { ContinuationFileReadDependencies } from '../ContinuationFileRead';
import { parseContinuationPlan } from '../../operator/recording/RecordingContinuationPlan';
import IStreamBaseModel, { RecordedStreamInfo } from '../stream/base/IStreamBaseModel';
import HLSMemoryStoreModel from '../stream/util/HLSMemoryStoreModel';
import VerifiedContinuationPreflight, { VerifiedEncoderFactory } from '../stream/llhls/VerifiedContinuationPreflight';
import { RecordedFragmentSequenceResult, waitAbort } from '../stream/llhls/RecordedFragmentHLSSequence';

export interface PreviewSelection {
    sessionId: number;
    recordedId: number;
    reserveId: number | null;
    videoFileId: number;
    channelId: number;
    segments: number[];
    sourceFingerprint: string;
}

export async function selectPreview(
    deps: ContinuationFileReadDependencies,
    sessionId: number,
    signal: AbortSignal,
): Promise<PreviewSelection> {
    const session = await waitAbort(deps.sessions.findById(sessionId), signal);
    if (
        !session ||
        session.id !== sessionId ||
        session.recordedId == null ||
        session.state !== 'FINISHED' ||
        session.endReason !== 'storage-segmented' ||
        !Number.isSafeInteger(session.channelId) ||
        session.channelId <= 0 ||
        !(session.channelId % 100000) ||
        session.channelId % 100000 > 65535
    )
        throw new Error('PreviewUnavailable');
    const rows = [
        ...(await waitAbort(deps.records.findRecordingContinuations(session.recordedId, sessionId), signal)),
    ].sort((a, b) => a.segmentNo - b.segmentNo);
    if (!rows.length || rows.length > 7) throw new Error('PreviewUnavailable');
    const first = parseContinuationPlan(rows[0].planJson);
    const segments = first.primaryDevice !== undefined && first.primaryInode !== undefined ? [1] : [];
    for (const [i, row] of rows.entries()) {
        const plan = parseContinuationPlan(row.planJson);
        if (
            row.state !== 'closed' ||
            row.segmentNo !== i + 2 ||
            row.recordedId !== session.recordedId ||
            row.sessionId !== sessionId ||
            plan.recordedId !== session.recordedId ||
            plan.sessionId !== sessionId ||
            plan.reserveId !== session.reserveId ||
            plan.videoFileId !== first.videoFileId
        )
            throw new Error('PreviewUnavailable');
        segments.push(row.segmentNo);
    }
    if (segments.length < 2) throw new Error('PreviewUnavailable');
    return {
        sessionId,
        recordedId: session.recordedId,
        reserveId: session.reserveId,
        channelId: session.channelId,
        videoFileId: first.videoFileId,
        segments,
        sourceFingerprint: createHash('sha256')
            .update(JSON.stringify(rows.map(r => [r.segmentNo, r.state, r.planJson, r.identityJson, r.observedSize])))
            .digest('hex'),
    };
}

/** AV-only preview of the selected broadcast service from an already validated descriptor;
 * no shell, arbitrary URL inputs, filesystem path argument, tuner or external network protocol. */
export const previewEncoder =
    (binary: string, selection: PreviewSelection): VerifiedEncoderFactory =>
    (input, meta, signal) => {
        const notOpened = () => {
            const finished = Promise.reject(new Error('PreviewSourceUnavailable'));
            void finished.catch(() => undefined);
            return {
                output: Readable.from([]),
                finished,
                stop: async () => {
                    input.destroy();
                },
            };
        };
        if (
            signal?.aborted ||
            typeof binary !== 'string' ||
            !binary ||
            meta.recordedId !== selection.recordedId ||
            meta.videoFileId !== selection.videoFileId
        )
            return notOpened();
        const program = String(selection.channelId % 100000);
        const launch = () =>
            spawn(
                binary,
                [
                    '-nostdin',
                    '-hide_banner',
                    '-loglevel',
                    'error',
                    '-threads',
                    '1',
                    '-protocol_whitelist',
                    'pipe',
                    '-f',
                    'mpegts',
                    '-i',
                    'pipe:0',
                    '-map',
                    '0:p:' + program + ':v:0',
                    '-map',
                    '0:p:' + program + ':a:0',
                    '-sn',
                    '-dn',
                    '-map_metadata',
                    '-1',
                    '-c:v',
                    'libx264',
                    '-threads',
                    '1',
                    '-preset',
                    'veryfast',
                    '-pix_fmt',
                    'yuv420p',
                    '-vf',
                    "scale=w='min(960,iw)':h=-2",
                    '-force_key_frames',
                    'expr:gte(t,n_forced*1)',
                    '-sc_threshold',
                    '0',
                    '-c:a',
                    'aac',
                    '-b:a',
                    '96k',
                    '-movflags',
                    '+frag_keyframe+empty_moov+default_base_moof',
                    '-f',
                    'mp4',
                    'pipe:1',
                ],
                { stdio: ['pipe', 'pipe', 'ignore'], shell: false },
            );
        let child: ReturnType<typeof launch>;
        try {
            child = launch();
        } catch {
            return notOpened();
        }
        let spawnError = false;
        child.once('error', () => {
            spawnError = true;
        });
        const closed = new Promise<void>((resolve, reject) =>
            child.once('close', code => {
                if (code === 0 && !spawnError) resolve();
                else reject(new Error('PreviewEncoderFailed'));
            }),
        );
        const fed = pipeline(input, child.stdin);
        const finished = Promise.all([closed, fed]).then(() => undefined);
        void finished.catch(() => undefined);
        return {
            output: child.stdout,
            finished,
            stop: async () => {
                input.destroy();
                child.stdin.destroy();
                if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
                const kill = setTimeout(() => {
                    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
                }, 1500);
                try {
                    await Promise.allSettled([closed, fed]);
                } finally {
                    clearTimeout(kill);
                }
            },
        };
    };

/** Private HLS store per authenticated generation. Generic /streamfiles never sees these bytes. */
export default class ContinuationPreviewStream implements IStreamBaseModel<never> {
    public readonly scopedControl = true;
    public readonly store: HLSMemoryStoreModel;
    private readonly cancel = new AbortController();
    private readonly log: ILogger;
    private expiry?: ReturnType<typeof setTimeout>;
    private job?: Promise<RecordedFragmentSequenceResult>;
    private result?: RecordedFragmentSequenceResult;
    private confirmedLate = false;
    private keepSource?: () => boolean;
    private exit?: () => void;
    private exitWanted = false;
    public stopped = false;
    public get completedSource(): boolean {
        return (
            this.result?.outcome === 'committed' &&
            this.result.sourceCleanupConfirmed &&
            this.result.storeCleanupConfirmed &&
            !this.stopped &&
            !this.cancel.signal.aborted
        );
    }
    public get ending(): AbortSignal {
        return this.cancel.signal;
    }
    private readonly digests = new Map<number, string>();
    public observedSourceDigest(n: number): string | undefined {
        return this.digests.get(n);
    }

    public constructor(
        logger: ILoggerModel,
        private readonly deps: ContinuationFileReadDependencies,
        private readonly selected: PreviewSelection,
        private readonly encoder: VerifiedEncoderFactory,
        private readonly onClosed: () => void,
        private readonly leaseMs = 45000,
        private readonly isolatedSeekEvidence = false,
    ) {
        this.store = new HLSMemoryStoreModel(logger);
        this.log = logger.getLogger();
    }

    public setOption(): void {
        throw new Error('PreviewFixedOptions');
    }
    public getStream(): Readable {
        throw new Error('PreviewHlsOnly');
    }
    public getInfo(): RecordedStreamInfo {
        return { type: 'RecordedHLS', videoFileId: this.selected.videoFileId, mode: 0, isEnable: !this.stopped };
    }
    public setExitStream(fn: () => void): void {
        this.exit = fn;
        if (this.exitWanted) queueMicrotask(fn);
    }
    private requestExit(): void {
        this.exitWanted = true;
        this.exit?.();
    }
    public keep(): void {
        if (this.cancel.signal.aborted || this.stopped) throw new Error('StreamIsUndefined');
        clearTimeout(this.expiry);
        this.expiry = setTimeout(() => {
            this.cancel.abort();
            this.requestExit();
        }, this.leaseMs);
        this.keepSource?.();
    }
    public async start(): Promise<void> {
        if (this.job || this.cancel.signal.aborted) throw new Error('PreviewUnavailable');
        this.keep();
        const selected = this.selected,
            deps = this.deps;
        const checked: ContinuationFileReadDependencies = {
            ...deps,
            sessions: {
                ...deps.sessions,
                findById: async id => {
                    const row = await deps.sessions.findById(id);
                    return row?.id === selected.sessionId &&
                        row.recordedId === selected.recordedId &&
                        row.reserveId === selected.reserveId &&
                        row.channelId === selected.channelId
                        ? row
                        : null;
                },
            } as typeof deps.sessions,
        };
        this.job = new VerifiedContinuationPreflight(
            this.store,
            checked,
            120000,
            this.isolatedSeekEvidence ? (n, hash) => this.digests.set(n, hash) : undefined,
        ).runPaced(0, selected.sessionId, selected.segments, this.encoder, this.cancel.signal, ctl => {
            this.keepSource = ctl.keep;
        });
        void this.job.then(
            result => {
                this.result = result;
                if (!result.sourceCleanupConfirmed && result.lateCleanup)
                    void result.lateCleanup.then(ok => {
                        if (ok) {
                            this.log.stream.debug('continuation preview: late close acknowledged');
                            this.confirmedLate = true;
                            this.requestExit();
                        } else
                            this.log.stream.warn('continuation preview: late close unconfirmed; reservation retained');
                    });
                if (result.outcome !== 'committed' && !this.cancel.signal.aborted) this.requestExit();
            },
            () => {
                this.requestExit();
            },
        );
    }
    public async ready(signal: AbortSignal): Promise<void> {
        while (!signal.aborted && !this.cancel.signal.aborted && !this.stopped && this.result?.outcome !== 'fallback') {
            if (this.store.isReady(0)) return;
            await delay(15, undefined, { signal });
        }
        throw new Error('PreviewUnavailable');
    }
    public cancelStartup(): void {
        this.cancel.abort();
    }
    public async stop(): Promise<void> {
        this.cancel.abort();
        clearTimeout(this.expiry);
        this.store.delete(0);
        const result = await this.job;
        if (result && !result.sourceCleanupConfirmed && !this.confirmedLate && result.lateCleanup) {
            // A normal STOP aborts the verifier's wait for outer release; allow the actual
            // acknowledgment a bounded grace. A timeout or rejection is never a substitute.
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
                this.confirmedLate = await Promise.race([
                    result.lateCleanup,
                    new Promise<boolean>(r => {
                        timer = setTimeout(() => r(false), 1500);
                    }),
                ]);
            } finally {
                clearTimeout(timer);
            }
        }
        if (result && ((!result.sourceCleanupConfirmed && !this.confirmedLate) || !result.storeCleanupConfirmed)) {
            this.log.stream.warn('continuation preview: close unconfirmed; reservation retained');
            throw new Error('PreviewCloseUnconfirmed');
        }
        if (!this.stopped) {
            this.stopped = true;
            this.onClosed();
        }
    }
}
