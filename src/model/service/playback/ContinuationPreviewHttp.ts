import { previewConfigured } from './ContinuationPreviewConfig';
import type HLSMemoryStoreModel from '../stream/util/HLSMemoryStoreModel';
import type { CandidateMetrics } from './ContinuationSeekCandidate';
import type { SeekBuildMaterial } from './ContinuationSeekEvidence';
import express, { Request, Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import IAuthModel from '../../auth/IAuthModel';
import IEncodeProcessManageModel from '../encode/IEncodeProcessManageModel';
import { readCookie } from '../../auth/SessionToken';
import { SESSION_COOKIE_NAME } from '../../auth/SessionCookie';
import ILoggerModel from '../../ILoggerModel';
import { ContinuationFileReadDependencies } from '../ContinuationFileRead';
import IStreamManageModel from '../stream/manager/IStreamManageModel';
import IHLSMemoryStoreModel from '../stream/util/IHLSMemoryStoreModel';
import { waitAbort } from '../stream/llhls/RecordedFragmentHLSSequence';
import ContinuationPreviewStream, {
    previewEncoder,
    selectPreview,
    PreviewSelection,
} from './ContinuationPreviewStream';

interface Candidate {
    id: string;
    old: string;
    uid: number;
    key: string;
    nonce: string;
    expires: number;
    store: HLSMemoryStoreModel;
    timer: ReturnType<typeof setTimeout>;
    ready: boolean;
    metrics?: CandidateMetrics;
}
interface Entry {
    view?: HLSMemoryStoreModel;
    pending?: string;
    previous?: string;
    closing?: boolean;
    stopTask?: Promise<void>;
    selected?: PreviewSelection;
    trial?: AbortController;
    handed?: boolean;
    key: string;
    uid: number;
    id: string;
    stream?: ContinuationPreviewStream;
    index?: number;
    release?: () => void;
    cancel?: () => void;
}
type Serve = (req: Request, res: Response, store: IHLSMemoryStoreModel) => Promise<void>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const media = /^(?:stream0\.m3u8|stream0-init(?:-g[1-7])?\.mp4|stream0-(?:0|[1-9][0-9]{0,9})\.m4s)$/;

/** Dedicated cookie-only AV preview. Never accepts media/bearer URL tokens, never falls
 * back to legacy HLS or static disk, and reserves capacity before asynchronous work. */
export default class ContinuationPreviewHttp {
    private readonly candidates = new Map<string, Candidate>();
    private readonly entries = new Map<string, Entry>();
    private draining = false;
    private readonly pendingTrials = new Set<AbortController>();
    public constructor(
        private readonly base: string,
        private readonly auth: IAuthModel,
        private readonly deps: ContinuationFileReadDependencies,
        private readonly logger: ILoggerModel,
        private readonly manager: IStreamManageModel,
        private readonly pool: IEncodeProcessManageModel,
        private readonly serve: Serve,
        private readonly startMs = 15000,
        private readonly leaseMs = 45000,
        private readonly isolatedSeekEvidence = false,
        private readonly isolatedReadbackOrigin?: () => string,
    ) {}

    private enabled(): boolean {
        return !this.draining && this.auth.isEnabled() && previewConfigured(this.deps.config());
    }
    private async owner(req: Request): Promise<{ uid: number; key: string } | null> {
        const token = readCookie(req.headers.cookie, SESSION_COOKIE_NAME);
        if (!token) return null;
        const user = await waitAbort(Promise.resolve(this.auth.verifyFreshSession?.(token)), AbortSignal.timeout(3500));
        return user && Number.isSafeInteger(user.uid) && user.uid > 0
            ? { uid: user.uid, key: createHash('sha256').update(token).digest('hex') }
            : null;
    }
    /** Internal rehearsal only. Intentionally not registered on any Express router. Does
     * not offer new media, switch a stream, keep the old one alive, or stop it on failure. */
    public async rehearseSeek(req: Request, id: string, segmentNo: number, localTicks: number, signal: AbortSignal) {
        return this.checkedTrial(req, id, segmentNo, localTicks, signal);
    }
    private async checkedTrial(
        req: Request,
        id: string,
        segmentNo: number,
        localTicks: number,
        signal: AbortSignal,
        produce?: (e: Entry, m: SeekBuildMaterial, active: AbortSignal) => Promise<void>,
    ) {
        if (!this.isolatedSeekEvidence || !this.enabled() || !uuid.test(id) || req.aborted)
            throw Error('SeekTrialUnavailable');
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(this.startMs)]);
        const who = await waitAbort(this.owner(req), deadline),
            e = this.entries.get(id);
        if (
            !who ||
            !e ||
            !e.handed ||
            e.closing ||
            e.pending ||
            e.previous ||
            !e.selected ||
            !e.stream ||
            e.stream.stopped ||
            e.stream.ending.aborted ||
            who.uid !== e.uid ||
            who.key !== e.key ||
            e.trial
        )
            throw Error('SeekTrialUnavailable');
        const original = e.stream.observedSourceDigest(segmentNo);
        if (!original) throw Error('OriginalSourceNotObserved');
        let outstanding = false;
        const own = new AbortController(),
            activeSignal = AbortSignal.any([deadline, own.signal, e.stream.ending]);
        e.trial = own;
        this.pendingTrials.add(own);
        try {
            const { verifyPinnedSeekTrial } = await import('./ContinuationSeekEvidence');
            const proof = await verifyPinnedSeekTrial(
                this.deps,
                e.selected,
                segmentNo,
                id,
                localTicks,
                activeSignal,
                () => {
                    const release = this.pool.reserveExternalSlot?.();
                    if (!release) return null;
                    outstanding = true;
                    return () => {
                        release();
                        outstanding = false;
                    };
                },
                original,
                produce ? m => produce(e, m, activeSignal) : undefined,
            );
            const again = await waitAbort(this.owner(req), activeSignal);
            if (
                !again ||
                again.key !== e.key ||
                again.uid !== e.uid ||
                this.entries.get(id) !== e ||
                e.stream.stopped ||
                !this.enabled() ||
                activeSignal.aborted ||
                req.aborted
            )
                throw Error('SeekTrialUnavailable');
            return proof;
        } finally {
            if (!outstanding) {
                this.pendingTrials.delete(own);
                if (e.trial === own) e.trial = undefined;
            }
        }
    }
    private discard(id: string): void {
        const c = this.candidates.get(id);
        if (!c) return;
        this.candidates.delete(id);
        clearTimeout(c.timer);
        const old = this.entries.get(c.old);
        if (old?.pending === id) old.pending = undefined;
        c.store.delete(0);
    }
    /** Test-only two-phase handoff of a completed (no active decoder or FD) source.
     * No settings or URL can opt the regular Service into staging this candidate. */
    public async prepareSeek(req: Request, id: string, segmentNo: number, localTicks: number, signal: AbortSignal) {
        if (!this.isolatedReadbackOrigin || !this.isolatedSeekEvidence) throw Error('SeekCandidateUnavailable');
        let c: Candidate | undefined;
        try {
            await this.checkedTrial(req, id, segmentNo, localTicks, signal, async (e, m, active) => {
                if (
                    !e.stream?.completedSource ||
                    e.selected?.segments.at(-1) !== segmentNo ||
                    e.view ||
                    e.closing ||
                    e.pending ||
                    this.candidates.size >= 2
                )
                    throw Error('SeekCandidateUnavailable');
                const { buildCandidate, verifyFetchedCandidate } = await import('./ContinuationSeekCandidate');
                const { readPrivateCandidate } = await import('./ContinuationSeekReadback');
                const { store, oracle, digests } = await buildCandidate(m, this.logger, active);
                if (
                    active.aborted ||
                    !this.enabled() ||
                    this.entries.get(id) !== e ||
                    e.stream.ending.aborted ||
                    e.closing
                ) {
                    store.delete(0);
                    throw Error('SeekCandidateUnavailable');
                }
                const next = randomUUID(),
                    nonce = randomUUID();
                c = {
                    id: next,
                    old: id,
                    uid: e.uid,
                    key: e.key,
                    nonce,
                    expires: performance.now() + 15000,
                    store,
                    ready: false,
                    timer: setTimeout(() => this.discard(next), 15000),
                };
                this.candidates.set(next, c);
                e.pending = next;
                const cookie = readCookie(req.headers.cookie, SESSION_COOKIE_NAME);
                if (!cookie) throw Error('SeekCandidateUnavailable');
                const bytes = await readPrivateCandidate(
                    this.isolatedReadbackOrigin!(),
                    this.base,
                    next,
                    nonce,
                    SESSION_COOKIE_NAME + '=' + cookie,
                    store.getPlaylist(0)!,
                    digests,
                    active,
                );
                c.metrics = await verifyFetchedCandidate(bytes, oracle, active);
            });
            if (
                !c ||
                !c.metrics ||
                performance.now() >= c.expires ||
                this.candidates.get(c.id) !== c ||
                !this.enabled() ||
                this.entries.get(id)?.closing ||
                !this.entries.get(id)?.stream?.completedSource
            )
                throw Error('SeekCandidateUnavailable');
            c.ready = true;
            return { oldId: id, candidateId: c.id, metrics: c.metrics };
        } catch (error) {
            if (c) this.discard(c.id);
            throw error;
        }
    }
    public async commitSeek(req: Request, oldId: string, candidateId: string) {
        if (!this.isolatedReadbackOrigin || !this.isolatedSeekEvidence || !this.enabled() || req.aborted)
            throw Error('SeekCandidateUnavailable');
        const who = await this.owner(req);
        if (!who || !this.enabled() || req.aborted) throw Error('SeekCandidateUnavailable');
        const already = this.entries.get(candidateId);
        if (
            already?.previous === oldId &&
            already.key === who.key &&
            already.uid === who.uid &&
            !already.closing &&
            already.stream?.completedSource
        )
            return { id: candidateId };
        const c = this.candidates.get(candidateId),
            e = this.entries.get(oldId);
        if (
            !c?.ready ||
            performance.now() >= c.expires ||
            c.old !== oldId ||
            !e ||
            e.pending !== candidateId ||
            e.trial ||
            e.closing ||
            e.key !== who.key ||
            e.uid !== who.uid ||
            c.key !== who.key ||
            !e.stream?.completedSource ||
            !c.store.isReady(0)
        )
            throw Error('SeekCandidateUnavailable');
        // Both HLS windows already contain complete bytes and all source FDs/children
        // have closed. Transfer the existing non-preemptive manager reservation: its
        // lease/stop/drain still control the owner while stale UUIDs lose all controls.
        // No await across CAS. Client knows candidateId before commit (ack loss is safe).
        this.candidates.delete(candidateId);
        clearTimeout(c.timer);
        this.entries.delete(oldId);
        e.previous = oldId;
        e.id = candidateId;
        e.pending = undefined;
        e.view = c.store;
        this.entries.set(candidateId, e);
        e.stream.store.delete(0);
        return { id: candidateId };
    }
    /** Service shutdown only. Reject new admissions; do not affect ordinary streams or
     * force-release uncertain slots. A false result is not an acknowledgment. */
    public async shutdown(budgetMs = 7000): Promise<boolean> {
        this.draining = true;
        for (const id of this.candidates.keys()) this.discard(id);
        for (const running of this.pendingTrials) running.abort();
        const tasks: Promise<void>[] = [];
        for (const e of this.entries.values()) {
            e.cancel?.();
            e.trial?.abort();
            if (e.stream && e.index !== undefined) tasks.push(this.manager.stop(e.index, true, 'manual', e.stream));
        }
        void Promise.allSettled(tasks);
        const until = performance.now() + budgetMs;
        while ((this.entries.size || this.pendingTrials.size) && performance.now() < until)
            await new Promise<void>(resolve => setTimeout(resolve, 20));
        return this.entries.size === 0 && this.pendingTrials.size === 0;
    }
    public mount(app: express.Express): void {
        const r = express.Router({ caseSensitive: true, strict: true });
        const wrap =
            (fn: (req: Request, res: Response) => Promise<void>) =>
            (req: Request, res: Response): void => {
                void fn(req, res).catch(() => {
                    if (!res.headersSent && !res.destroyed) res.status(503).end();
                });
            };
        r.use((req, res, next) => {
            res.setHeader('Cache-Control', 'private, no-store');
            res.setHeader('Vary', 'Cookie');
            res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
            res.setHeader('Referrer-Policy', 'no-referrer');
            if (!this.enabled()) {
                res.status(404).end();
                return;
            }
            if (req.originalUrl.includes('?')) {
                res.status(400).end();
                return;
            }
            // Require same-origin browser intent on writes even when global API CORS is permissive.
            if (!['GET', 'HEAD'].includes(req.method)) {
                let different = false;
                if (req.headers.origin)
                    try {
                        const origin = new URL(req.headers.origin);
                        different = !['http:', 'https:'].includes(origin.protocol) || origin.host !== req.get('host');
                    } catch {
                        different = true;
                    }
                if (
                    req.get('X-EPG-Preview') !== '1' ||
                    different ||
                    (req.get('Sec-Fetch-Site') !== undefined && req.get('Sec-Fetch-Site') !== 'same-origin')
                ) {
                    res.status(403).end();
                    return;
                }
            }
            next();
        });

        r.post(
            '/start/:sessionId',
            wrap(async (req, res) => {
                const ctrl = new AbortController();
                let entry: Entry | undefined,
                    register: Promise<number> | undefined,
                    handed = false;
                const cancel = (): void => {
                    ctrl.abort();
                    entry?.stream?.cancelStartup();
                };
                res.once('close', cancel);
                const timeout = setTimeout(cancel, this.startMs);
                if (req.destroyed || res.destroyed) cancel();
                try {
                    const who = await waitAbort(this.owner(req), ctrl.signal);
                    if (!who) {
                        res.status(401).end();
                        return;
                    }
                    const raw = req.params.sessionId;
                    if (typeof raw !== 'string' || !/^[1-9][0-9]{0,14}$/.test(raw)) {
                        res.status(400).end();
                        return;
                    }
                    if (this.entries.size >= 2 || [...this.entries.values()].some(e => e.uid === who.uid)) {
                        res.status(429).end();
                        return;
                    }
                    const sessionId = Number(raw),
                        id = randomUUID(),
                        currentEntry: Entry = { ...who, id };
                    entry = currentEntry;
                    currentEntry.cancel = cancel;
                    this.entries.set(id, currentEntry);
                    let release: (() => void) | null | undefined;
                    const retire = (): void => {
                        currentEntry.trial?.abort();
                        if (currentEntry.pending) this.discard(currentEntry.pending);
                        currentEntry.view?.delete(0);
                        release?.();
                        release = undefined;
                        const key = currentEntry.id;
                        if (this.entries.get(key) === currentEntry) this.entries.delete(key);
                    };
                    const chosen = await selectPreview(this.deps, sessionId, ctrl.signal);
                    if (ctrl.signal.aborted || !this.enabled()) throw new Error('PreviewUnavailable');
                    currentEntry.selected = chosen;
                    release = this.pool.reserveExternalSlot?.();
                    if (!release) {
                        res.status(429).end();
                        return;
                    }
                    currentEntry.release = release;
                    const stream = new ContinuationPreviewStream(
                        this.logger,
                        this.deps,
                        chosen,
                        previewEncoder(this.deps.config().ffmpeg, chosen),
                        retire,
                        this.leaseMs,
                        this.isolatedSeekEvidence,
                    );
                    currentEntry.stream = stream;
                    // Never hold the manager lock while preparing media; a timed-out late registration cannot open a child.
                    register = this.manager.start(stream);
                    currentEntry.index = await waitAbort(register, ctrl.signal);
                    await stream.ready(ctrl.signal);
                    const current = await waitAbort(this.owner(req), ctrl.signal);
                    if (
                        ctrl.signal.aborted ||
                        !this.enabled() ||
                        !current ||
                        current.key !== currentEntry.key ||
                        stream.stopped
                    )
                        throw new Error('PreviewUnavailable');
                    res.status(201).json({
                        id,
                        firstSegment: chosen.segments[0],
                        seekOutsideWindow: false,
                        captions: false,
                    });
                    handed = true;
                    currentEntry.handed = true;
                } catch {
                    if (!res.headersSent && !res.destroyed) res.status(ctrl.signal.aborted ? 503 : 409).end();
                } finally {
                    clearTimeout(timeout);
                    res.removeListener('close', cancel);
                    if (!handed && entry) {
                        const cur = entry,
                            stream = cur.stream;
                        if (!stream) {
                            cur.release?.();
                            if (this.entries.get(cur.id) === cur) this.entries.delete(cur.id);
                        } else {
                            stream.cancelStartup();
                            const cleanup = register
                                ? register.then(
                                      index => this.manager.stop(index, false, 'client-close', stream),
                                      () => stream.stop(),
                                  )
                                : stream.stop();
                            void cleanup.catch(() => undefined); // uncertain closure continues to occupy its bounded slot
                        }
                    }
                }
            }),
        );
        const access = async (req: Request, res: Response): Promise<Entry | null> => {
            const who = await this.owner(req);
            if (res.destroyed || req.aborted) return null;
            if (!who) {
                res.status(401).end();
                return null;
            }
            const id = req.params.id;
            const entry = typeof id === 'string' && uuid.test(id) ? this.entries.get(id) : undefined;
            if (
                !this.enabled() ||
                !entry ||
                entry.uid !== who.uid ||
                entry.key !== who.key ||
                !entry.stream ||
                entry.index === undefined
            ) {
                res.status(404).end();
                return null;
            }
            return entry;
        };
        r.put(
            '/:id/keep',
            wrap(async (req, res) => {
                const e = await access(req, res);
                if (!e) return;
                if (this.entries.get(String(req.params.id)) !== e || e.closing) {
                    res.status(404).end();
                    return;
                }
                this.manager.keep(e.index!, e.stream!);
                res.status(204).end();
            }),
        );
        r.delete(
            '/:id',
            wrap(async (req, res) => {
                const e = await access(req, res);
                if (!e) return;
                if (this.entries.get(String(req.params.id)) !== e) {
                    res.status(404).end();
                    return;
                }
                e.closing = true;
                e.trial?.abort();
                const stop = (e.stopTask ??= this.manager.stop(e.index!, false, 'client-close', e.stream!));
                try {
                    await stop;
                } catch (err) {
                    if (!e.stream!.ending.aborted) e.closing = false;
                    throw err;
                } finally {
                    if (e.stopTask === stop) e.stopTask = undefined;
                }
                res.status(204).end();
            }),
        );
        r.get(
            '/:id/media/:filename',
            wrap(async (req, res) => {
                const staged = this.isolatedReadbackOrigin ? this.candidates.get(String(req.params.id)) : undefined;
                if (staged) {
                    const orig = this.entries.get(staged.old),
                        user = await this.owner(req);
                    if (
                        !user ||
                        !orig ||
                        performance.now() >= staged.expires ||
                        user.key !== staged.key ||
                        user.uid !== staged.uid ||
                        this.candidates.get(staged.id) !== staged ||
                        this.entries.get(staged.old) !== orig ||
                        orig.pending !== staged.id ||
                        orig.closing ||
                        !orig.stream?.completedSource ||
                        !this.enabled() ||
                        req.get('X-EPG-Seek-Readback') !== staged.nonce ||
                        typeof req.params.filename !== 'string' ||
                        !media.test(req.params.filename)
                    ) {
                        res.status(404).end();
                        return;
                    }
                    await this.serve(req, res, staged.store);
                    return;
                }
                const e = await access(req, res);
                if (!e) return;
                if (typeof req.params.filename !== 'string' || !media.test(req.params.filename)) {
                    res.status(404).end();
                    return;
                }
                if (this.entries.get(String(req.params.id)) !== e || e.closing) {
                    res.status(404).end();
                    return;
                }
                await this.serve(req, res, e.view ?? e.stream!.store);
            }),
        );
        r.use((_req, res) => {
            res.status(404).end();
        });
        app.use(this.base, r);
    }
}
