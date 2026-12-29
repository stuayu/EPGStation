import { randomUUID } from 'node:crypto';
import express, { Request, Response, NextFunction } from 'express';
import IAuthModel from '../auth/IAuthModel';
import { SESSION_COOKIE_NAME } from '../auth/SessionCookie';
import { readCookie } from '../auth/SessionToken';
import IConfiguration from '../IConfiguration';
import DownloadShareStore from './DownloadShareStore';
import { decodeDownloadShareState } from './DownloadShareStateCodec';
import {
    DownloadShareTraffic,
    DownloadShareTransferMeter,
    shareChunkSize,
    validShareMbps,
} from './DownloadShareTraffic';
import { checkRoster, CheckedRoster, ClusterState } from '../db/DownloadShareClusterLoad';
import { DownloadShareLoadGuard, DownloadShareLoadState } from './DownloadShareLoadGuard';
import DownloadShareAuditLog, { ShareAuditInput } from './DownloadShareAuditLog';
import INotificationDispatcher from '../notification/INotificationDispatcher';
import DownloadShareManager, { IssueDownloadShareOptions } from './DownloadShareManager';
import { OpenDownloadShareFile } from './DownloadShareFile';
import {
    beginDownloadShareHttpTransfer,
    countDownloadShareRequest,
    PolicyDecision,
    downloadShareIpGroup,
    reserveDownloadShareBytes,
    revokeDownloadShare,
} from '../../util/DownloadSharePolicy';
import { normalizeDownloadShareIp, resolveDownloadShareClientIp } from '../../util/DownloadShareSecurityUtil';
import { parseByteRangeHeader } from '../../util/HttpRangeUtil';

const tokenPattern = /^[A-Za-z0-9_-]{43}$/u;
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const positive = (value: string): number =>
    /^\d+$/u.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0;
export const isDownloadShareEnabled = (
    authEnabled: boolean,
    authConfig: { allowAnonymous?: boolean; downloadShare?: { enabled?: boolean } } | undefined,
): boolean =>
    (authEnabled === false || authConfig?.allowAnonymous === false) && authConfig?.downloadShare?.enabled === true;

export const decideDownloadShareAdminActor = (
    authEnabled: boolean,
    payload: { uid: number; role: string } | null,
): { uid: number; role: string } | null => {
    if (!authEnabled) return { uid: 0, role: 'admin' };
    return payload === null ? null : { uid: payload.uid, role: payload.role };
};

const noStore = (res: Response): void => {
    res.set({
        'Cache-Control': 'private, no-store, no-cache, max-age=0, no-transform',
        'CDN-Cache-Control': 'no-store',
        'Cloudflare-CDN-Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
    });
};
const deny = (res: Response, status: number): void => {
    if (res.destroyed) return;
    if (res.headersSent) {
        res.destroy();
        return;
    }
    for (const name of ['Content-Length', 'Content-Range', 'Content-Disposition', 'Content-Type', 'Accept-Ranges']) {
        res.removeHeader(name);
    }
    res.status(status).end();
};
const decisionStatus = (decision: PolicyDecision | null): number =>
    decision !== null &&
    !decision.allowed &&
    (decision.reason === 'requestRate' || decision.reason === 'concurrency' || decision.reason === 'globalConcurrency')
        ? 429
        : 404;

const parseOptions = (value: unknown): IssueDownloadShareOptions | null => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const body = value as Record<string, unknown>;
    const keys = [
        'videoFileId',
        'ttlSeconds',
        'maxUniqueIps',
        'maxRequestsPerMinute',
        'maxTotalRequests',
        'maxDownloadStarts',
        'maxConcurrent',
        'maxTransferMultiplier',
        'maxMbps',
    ];
    if (
        !Object.keys(body).every(key => keys.includes(key)) ||
        !Object.entries(body).every(([key, v]) =>
            key === 'maxMbps' ? validShareMbps(v) : typeof v === 'number' && Number.isSafeInteger(v) && v > 0,
        ) ||
        typeof body.videoFileId !== 'number'
    )
        return null;
    return body as unknown as IssueDownloadShareOptions;
};

/** Dedicated router before the ordinary access logger: the bearer token never reaches
 * express-openapi or the standard request logger. No other API bypass is introduced. */
export default class DownloadShareHttp {
    private readonly active = new Map<
        string,
        { shareId: string; recordedId: number; abort: () => void; meter: DownloadShareTransferMeter }
    >();
    private readonly traffic: DownloadShareTraffic;
    private readonly loadGuard: DownloadShareLoadGuard;
    private readonly epochOwner = randomUUID();
    private loadTimer: NodeJS.Timeout | null = null;
    private publishingLoad = false;
    private registeredRoster = '';
    private admitted = 0;
    private pending = 0;
    private faultStopped = false;
    private maintenanceRunning = false;
    private maintenanceTimer: NodeJS.Timeout | null = null;
    private adminQueue: Promise<unknown> = Promise.resolve();
    private readonly json = express.json({ limit: '8kb', strict: true });

    constructor(
        private readonly base: string,
        private readonly auth: IAuthModel,
        private readonly configuration: IConfiguration,
        private readonly store: DownloadShareStore,
        private readonly manager: DownloadShareManager,
        private readonly onError: () => void = () => {},
        private readonly audit?: DownloadShareAuditLog,
        private readonly notification?: Pick<INotificationDispatcher, 'prepareShareTargets'>,
        private readonly loadProbe?: () => Promise<boolean>,
    ) {
        this.loadGuard = new DownloadShareLoadGuard(loadProbe);
        this.traffic = new DownloadShareTraffic(store);
    }

    private enabled(): boolean {
        const config = this.configuration.getConfig();
        return isDownloadShareEnabled(this.auth.isEnabled(), config.auth);
    }

    /** 認証無効時は前段の認証を信頼する合成管理者を使う (ID 0 は共有記録の system actor)。 */
    private async adminActor(cookie: string | undefined): Promise<{ uid: number; role: string } | null> {
        const authEnabled = this.auth.isEnabled();
        const payload = authEnabled ? await this.auth.verify(readCookie(cookie, SESSION_COOKIE_NAME)) : null;
        return decideDownloadShareAdminActor(authEnabled, payload);
    }

    private trafficConfig() {
        const config = this.configuration.getConfig().auth?.downloadShare;
        const maxTotalMbps = config?.maxTotalMbps ?? 0;
        const maxTotalConcurrent = config?.maxTotalConcurrent ?? 16;
        const busyTotalMbps = config?.busyTotalMbps;
        if (
            !validShareMbps(maxTotalMbps) ||
            (busyTotalMbps !== undefined && (!validShareMbps(busyTotalMbps) || busyTotalMbps === 0)) ||
            !Number.isSafeInteger(maxTotalConcurrent) ||
            maxTotalConcurrent < 1 ||
            maxTotalConcurrent > 64
        )
            throw new Error('InvalidDownloadShareTraffic');
        const roster = checkRoster(config?.loadCluster, { maxTotalMbps, maxTotalConcurrent, busyTotalMbps });
        return { maxTotalMbps, maxTotalConcurrent, busyTotalMbps, roster };
    }

    private async effectiveRate(
        global: number,
        busy: number | undefined,
        roster: CheckedRoster | null,
    ): Promise<{ effectiveTotalMbps: number; loadState: DownloadShareLoadState }> {
        if (!roster) return this.loadGuard.rate(global, busy);
        const state = await this.store.observeLoad(roster).catch(() => 'unknown' as const);
        const cap = global === 0 ? busy! : Math.min(global, busy!);
        return { loadState: state, effectiveTotalMbps: state === 'idle' ? global : cap };
    }

    /** Sampling is independent of download traffic: a peer with only viewers still reports.
     * Bound freshness by DB time captured BEFORE probing, not when a delayed probe returns. */
    private async reportLoad(): Promise<void> {
        if (this.publishingLoad) return;
        this.publishingLoad = true;
        try {
            if (!this.enabled()) return;
            const roster = this.trafficConfig().roster;
            if (!roster) return;
            const key = roster.hash + ':' + roster.member;
            const stamp = await this.store.loadClock();
            if (this.registeredRoster !== key) {
                await this.store.publishLoad(roster, this.epochOwner, 'unknown', stamp);
                this.registeredRoster = key;
            }
            let state: ClusterState = 'unknown';
            try {
                const idle = await this.loadProbe?.();
                state = idle === true ? 'idle' : idle === false ? 'busy' : 'unknown';
            } catch {
                /* unknown */
            }
            if (!this.enabled() || this.trafficConfig().roster?.hash !== roster.hash) return;
            await this.store.publishLoad(roster, this.epochOwner, state, stamp);
        } catch {
            this.onError();
        } finally {
            this.publishingLoad = false;
        }
    }

    public stopMaintenance(): void {
        if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);
        if (this.loadTimer) clearInterval(this.loadTimer);
        this.maintenanceTimer = null;
        this.loadTimer = null;
        // Never delete a durable owner/observation merely because a timer stopped.
    }

    /** Explicit route registration also keeps the generated OpenAPI contract test meaningful.
     * Prevalidate raw URL so Express's parameter decoder cannot log a malformed secret. */
    public mount(app: express.Express): void {
        const prefix = this.base + '/download';
        app.use((req, res, next) => {
            const raw = req.url.split('?')[0];
            if (
                raw.toLowerCase() !== prefix.toLowerCase() &&
                !raw.toLowerCase().startsWith(prefix.toLowerCase() + '/')
            ) {
                next();
                return;
            }
            if (
                !raw.startsWith(prefix + '/') ||
                (raw.startsWith(prefix + '/share/') &&
                    (!tokenPattern.test(raw.slice((prefix + '/share/').length)) || req.url !== raw)) ||
                raw.includes('%')
            ) {
                noStore(res);
                deny(res, 404);
                return;
            }
            next();
        });
        app.head(prefix + '/share/:shareToken', this.handle);
        app.get(prefix + '/share/:shareToken', this.handle);
        app.get(prefix + '/admin', this.handle);
        app.get(prefix + '/admin/audit', this.handle);
        app.post(prefix + '/admin', this.handle);
        app.post(prefix + '/admin/stop', this.handle);
        app.post(prefix + '/admin/resume', this.handle);
        app.post(prefix + '/admin/revoke-all', this.handle);
        app.post(prefix + '/admin/revoke/:shareId', this.handle);
        app.post(prefix + '/admin/recorded/:recordedId', this.handle);
        app.use(this.handle);
    }

    /** Mounted with app.use(handler), never via a decoded wildcard. */
    public handle = (req: Request, res: Response, next: NextFunction): void => {
        const pathname = req.url.split('?')[0];
        const prefix = this.base + '/download';
        if (pathname !== prefix && !pathname.startsWith(prefix + '/')) {
            next();
            return;
        }
        noStore(res);
        const suffix = pathname.slice(prefix.length);
        if (!this.enabled()) {
            deny(res, 404);
            return;
        }
        const work = async (): Promise<void> => {
            if (suffix.startsWith('/share/')) {
                const token = suffix.slice('/share/'.length);
                if (
                    (req.method !== 'GET' && req.method !== 'HEAD') ||
                    !tokenPattern.test(token) ||
                    req.url !== pathname
                ) {
                    deny(res, 404);
                    return;
                }
                if (this.pending >= 64) {
                    deny(res, 429);
                    return;
                }
                this.pending++;
                try {
                    await this.download(req, res, token);
                } finally {
                    this.pending--;
                }
                return;
            }
            if (suffix === '/admin' || suffix.startsWith('/admin/')) {
                await this.admin(req, res, suffix.slice('/admin'.length));
                return;
            }
            deny(res, 404);
        };
        void work().catch(() => {
            this.onError();
            deny(res, 503);
        });
    };

    /** Started only by ServiceServer.start, never by request fixtures or constructor.
     * The maintenance worker is independent of traffic, even after sharing is disabled. */
    public startMaintenance(): void {
        if (this.maintenanceTimer !== null) return;
        if (this.configuration.getConfig().auth?.downloadShare?.loadCluster !== undefined && this.enabled()) {
            this.loadTimer = setInterval(() => {
                void this.reportLoad();
            }, 1000);
            this.loadTimer.unref();
            void this.reportLoad();
        }
        const run = async (): Promise<void> => {
            if (this.maintenanceRunning) return;
            this.maintenanceRunning = true;
            try {
                const now = Date.now();
                await this.store.pruneAccessWindows(now);
                await this.audit?.prune(now);
            } catch {
                this.onError();
            } finally {
                this.maintenanceRunning = false;
            }
        };
        this.maintenanceTimer = setInterval(
            () => {
                void run();
            },
            60 * 60 * 1000,
        );
        this.maintenanceTimer.unref();
        void run();
    }

    private async auditEvent(event: ShareAuditInput): Promise<void> {
        try {
            await this.audit?.append(event);
        } catch {
            this.onError();
        }
    }

    private readonly shareNoticePlan = async () => {
        const share = this.configuration.getConfig().auth?.downloadShare;
        if (!this.enabled() || share?.notifyOnAutoRevoke !== true) return { targets: [] };
        if (!this.notification) throw Error('DownloadShareNotificationPlannerUnavailable');
        return this.notification.prepareShareTargets();
    };

    /** A failed atomic policy update must not leave existing streams running.
     * A persisted stop also protects other readers of the same database. */
    private async failClosed(): Promise<void> {
        this.faultStopped = true;
        this.abortMatching(() => true);
        try {
            await this.store.setStopped(true);
        } catch {
            this.onError();
        }
    }

    private async policyUpdate(
        ...args: Parameters<DownloadShareStore['mutate']>
    ): ReturnType<DownloadShareStore['mutate']> {
        try {
            return await this.store.mutate(...args);
        } catch (error) {
            await this.failClosed();
            throw error;
        }
    }

    private async admin(req: Request, res: Response, suffix: string): Promise<void> {
        const payload = await this.adminActor(req.headers.cookie);
        if (payload === null) {
            deny(res, 401);
            return;
        }
        if (payload.role !== 'admin') {
            deny(res, 403);
            return;
        }
        if (req.method === 'GET' && (suffix === '' || suffix === '/audit')) {
            const query = new URL(req.url, 'http://localhost').searchParams;
            const limit = query.has('limit') ? positive(query.get('limit') ?? '') : 100;
            const offsetString = query.get('offset') ?? '0';
            const offset = /^\d+$/u.test(offsetString) ? Number(offsetString) : -1;
            if (limit < 1 || limit > 100 || offset < 0 || !Number.isSafeInteger(offset)) {
                deny(res, 400);
                return;
            }
            if (suffix === '/audit') {
                const shareId = query.get('shareId') ?? undefined;
                if (!this.audit) {
                    deny(res, 503);
                    return;
                }
                if (offset > 100000 || (shareId !== undefined && !idPattern.test(shareId))) {
                    deny(res, 400);
                    return;
                }
                res.json({ events: await this.audit.list(limit, offset, Date.now(), shareId) });
                return;
            }
            const { roster, ...traffic } = this.trafficConfig();
            res.json({
                stopped: this.faultStopped || (await this.store.isStopped()),
                shares: await this.store.list(limit, offset, Date.now()),
                traffic: {
                    ...traffic,
                    ...(await this.effectiveRate(traffic.maxTotalMbps, traffic.busyTotalMbps, roster)),
                    loadScope: roster ? 'cluster' : 'service',
                    occupiedSlots: await this.store.sharedOccupancy(),
                    transfers: [...this.active.values()].map(item => item.meter.snapshot()),
                },
            });
            return;
        }
        // SameSite=Lax plus a required non-simple header; this router never allows CORS.
        if (req.method !== 'POST' || req.get('X-EPGStation-Share-Action') !== '1' || !req.is('application/json')) {
            deny(res, 403);
            return;
        }
        await new Promise<void>((resolve, reject) => {
            this.json(req, res, err => (err ? reject(new Error('InvalidDownloadShareBody')) : resolve()));
        }).catch(() => {
            deny(res, 400);
        });
        if (res.writableEnded || res.destroyed) return;
        // Serializes management operations for the supported single Service process.
        const run = this.adminQueue.then(async () => {
            // Queued commands must still be authorized when admitted, not just when received.
            if (!this.enabled()) {
                deny(res, 404);
                return;
            }
            const current = await this.adminActor(req.headers.cookie);
            if (!this.enabled()) {
                deny(res, 404);
                return;
            }
            if (current === null || current.role !== 'admin' || current.uid !== payload.uid) {
                deny(res, current === null ? 401 : 403);
                return;
            }
            if (suffix === '') {
                if (this.faultStopped || (await this.store.isStopped())) {
                    deny(res, 409);
                    return;
                }
                const options = parseOptions(req.body);
                if (!options) {
                    deny(res, 400);
                    return;
                }
                try {
                    const result = await this.manager.issue(options, payload.uid, Date.now());
                    res.status(201).json({
                        id: result.id,
                        expiresAt: result.expiresAt,
                        path: this.base + '/download/share/' + result.token,
                    });
                } catch (error) {
                    const code = error instanceof Error ? error.message : '';
                    if (code === 'InvalidDownloadShareLimits' || code === 'InvalidDownloadShareTarget') deny(res, 400);
                    else if (code === 'DownloadShareTargetUnavailable') deny(res, 404);
                    else if (code.includes('DownloadShareStopped')) deny(res, 409);
                    else throw error;
                }
                return;
            }
            const now = Date.now();
            let revoked: number;
            let event: ShareAuditInput;
            if (suffix === '/stop' || suffix === '/resume') {
                const stopping = suffix === '/stop',
                    faultBefore = this.faultStopped;
                if (stopping) {
                    this.faultStopped = true;
                    this.abortMatching(() => true);
                }
                // On failure the outer handler leaves the process fail-stopped and attempts
                // to persist the safety latch separately. Never return uncommitted success.
                revoked = await this.store.changeControl(stopping ? 'stop' : 'resume', current.uid, now, faultBefore);
                if (!stopping) this.faultStopped = false;
                res.json({ revoked, stopped: stopping });
                return;
            } else if (suffix === '/revoke-all') {
                event = { event: 'revokeAll' };
                revoked = await this.store.revokeAll(now);
                this.abortMatching(() => true);
            } else if (suffix.startsWith('/recorded/')) {
                const id = positive(suffix.slice('/recorded/'.length));
                if (!id) {
                    deny(res, 400);
                    return;
                }
                event = { event: 'revokeRecorded', recordedId: id };
                revoked = await this.store.revokeRecorded(id, now);
                this.abortMatching(item => item.recordedId === id);
            } else if (suffix.startsWith('/revoke/')) {
                const id = suffix.slice('/revoke/'.length);
                if (!idPattern.test(id)) {
                    deny(res, 400);
                    return;
                }
                event = { event: 'revoke', shareId: id };
                revoked = await this.store.revoke(id, now);
                this.abortMatching(item => item.shareId === id);
            } else {
                deny(res, 404);
                return;
            }
            await this.auditEvent({ ...event, actorId: payload.uid });
            res.json({ revoked, stopped: this.faultStopped || (await this.store.isStopped()) });
        });
        this.adminQueue = run.catch(() => {});
        try {
            await run;
        } catch (error) {
            await this.failClosed();
            throw error;
        }
    }

    private abortMatching(
        predicate: (item: { shareId: string; recordedId: number }) => boolean,
        excludeSession?: string,
    ): void {
        for (const [session, item] of this.active) if (session !== excludeSession && predicate(item)) item.abort();
    }

    private denyDecision(
        res: Response,
        shareId: string,
        decision: PolicyDecision | null,
        excludeSession?: string,
    ): void {
        if (decision !== null && !decision.allowed && decision.revoked) {
            this.abortMatching(item => item.shareId === shareId, excludeSession);
        }
        deny(res, decisionStatus(decision));
    }

    private clientIp(req: Request): string | null {
        const peer = req.socket.remoteAddress;
        const normalized = peer ? normalizeDownloadShareIp(peer) : null;
        const configured = this.configuration.getConfig().auth?.downloadShare?.trustedProxyIps;
        const trusted =
            normalized !== null &&
            Array.isArray(configured) &&
            configured.some(ip => normalizeDownloadShareIp(ip) === normalized);
        // A trusted proxy must provide the header: do not silently count all clients as the proxy.
        const forwarded = req.headers['cf-connecting-ip'];
        if (trusted && forwarded === undefined) return null;
        return resolveDownloadShareClientIp(peer, forwarded, trusted);
    }

    private async download(req: Request, res: Response, token: string): Promise<void> {
        if (this.faultStopped || (await this.store.isStopped())) {
            deny(res, 404);
            return;
        }
        const ip = this.clientIp(req);
        if (!ip) {
            deny(res, 400);
            return;
        }
        const row = await this.store.findToken(token);
        if (!row) {
            deny(res, 404);
            return;
        }
        // Do not amplify arbitrary probes or repeated uses of already revoked tokens into audit rows.
        if (row.revokedAt !== null) {
            deny(res, 404);
            return;
        }
        const event: ShareAuditInput = {
            event: req.method === 'HEAD' ? 'HEAD' : 'GET',
            shareId: row.id,
            recordedId: row.recordedId,
            ipGroup: downloadShareIpGroup(ip) ?? undefined,
            bytes: 0,
        };
        try {
            const now = Date.now();
            const onRevoked = this.shareNoticePlan;
            const counted = await this.policyUpdate(
                row.id,
                now,
                (s, p) => countDownloadShareRequest(s, p, now, ip),
                onRevoked,
            );
            if (!counted?.allowed) {
                if (counted) event.reason = counted.reason;
                this.denyDecision(res, row.id, counted);
                return;
            }
            const file = await this.manager.openSharedFile(row);
            if (!file) {
                event.reason = 'fileUnavailable';
                const decision = await this.policyUpdate(
                    row.id,
                    Date.now(),
                    state => revokeDownloadShare(state, 'fileChanged'),
                    onRevoked,
                );
                this.denyDecision(res, row.id, decision);
                return;
            }
            try {
                await this.serveFile(
                    req,
                    res,
                    row.id,
                    file,
                    ip,
                    event,
                    onRevoked,
                    decodeDownloadShareState(row).limits.maxMbps ?? 0,
                );
            } finally {
                await file.close();
            }
        } catch (error) {
            event.reason = 'error';
            throw error;
        } finally {
            event.status = res.headersSent || res.writableEnded ? res.statusCode : undefined;
            if (res.destroyed && !res.writableFinished && !event.reason) event.reason = 'disconnected';
            await this.auditEvent(event);
        }
    }

    private async serveFile(
        req: Request,
        res: Response,
        id: string,
        file: OpenDownloadShareFile,
        ip: string,
        event: ShareAuditInput,
        onRevoked: typeof this.shareNoticePlan,
        linkMbps: number,
    ): Promise<void> {
        if (this.faultStopped || !this.enabled() || !(await this.store.isActive(id, Date.now()))) {
            deny(res, 404);
            return;
        }
        const range = Array.isArray(req.headers.range)
            ? { kind: 'unsatisfiable' as const }
            : parseByteRangeHeader(req.headers.range, file.size);
        if (range.kind === 'unsatisfiable') {
            res.set('Content-Range', 'bytes */' + file.size);
            res.status(416).end();
            return;
        }
        const start = range.kind === 'valid' ? range.range.start : 0;
        const end = range.kind === 'valid' ? range.range.end : file.size - 1;
        const headers = (): void => {
            res.status(range.kind === 'valid' ? 206 : 200);
            res.set({
                'Content-Type': 'application/octet-stream',
                'Content-Disposition':
                    "attachment; filename*=UTF-8''" +
                    encodeURIComponent(file.name).replace(/['()*]/gu, c => '%' + c.charCodeAt(0).toString(16)),
                'Accept-Ranges': 'bytes',
                'Content-Length': String(end - start + 1),
            });
            if (range.kind === 'valid') res.set('Content-Range', 'bytes ' + start + '-' + end + '/' + file.size);
        };
        if (this.faultStopped || !this.enabled() || !(await this.store.isActive(id, Date.now()))) {
            deny(res, 404);
            return;
        }
        if (req.method === 'HEAD') {
            headers();
            res.end();
            return;
        }
        const config = this.trafficConfig();
        if (this.admitted >= config.maxTotalConcurrent) {
            event.reason = 'globalConcurrency';
            deny(res, 429);
            return;
        }
        // Acquire synchronously before any DB await, so parallel links cannot oversubscribe.
        this.admitted++;
        try {
            await this.transfer(
                res,
                id,
                file,
                ip,
                event,
                onRevoked,
                linkMbps,
                config.maxTotalMbps,
                config.maxTotalConcurrent,
                config.busyTotalMbps,
                config.roster,
                start,
                end,
                range.kind === 'valid',
                headers,
            );
        } finally {
            this.admitted--;
        }
    }

    private async transfer(
        res: Response,
        id: string,
        file: OpenDownloadShareFile,
        ip: string,
        event: ShareAuditInput,
        onRevoked: typeof this.shareNoticePlan,
        linkMbps: number,
        globalMbps: number,
        maxTotalConcurrent: number,
        busyMbps: number | undefined,
        roster: CheckedRoster | null,
        start: number,
        end: number,
        isRange: boolean,
        headers: () => void,
    ): Promise<void> {
        const session = randomUUID();
        const now = Date.now();
        const begun = await this.policyUpdate(
            id,
            now,
            (s, p) => beginDownloadShareHttpTransfer(s, p, now, session, ip, isRange),
            onRevoked,
            maxTotalConcurrent,
        );
        if (!begun?.allowed) {
            if (begun) event.reason = begun.reason;
            this.denyDecision(res, id, begun);
            return;
        }
        const controller = new AbortController();
        let canceled = res.destroyed;
        if (canceled) controller.abort();
        const meter = new DownloadShareTransferMeter(session, id, start, end);
        let checking = false;
        const abort = (): void => {
            canceled = true;
            controller.abort();
            if (!res.destroyed) res.destroy();
        };
        const closed = (): void => {
            canceled = true;
            controller.abort();
        };
        res.on('close', closed);
        this.active.set(session, { shareId: id, recordedId: file.recordedId, abort, meter });
        const timer = setInterval(() => {
            if (checking || canceled) return;
            checking = true;
            void (async () => {
                if (this.faultStopped || !this.enabled() || !(await this.store.isActive(id, Date.now()))) abort();
            })()
                .catch(() => {
                    this.onError();
                    abort();
                })
                .finally(() => {
                    checking = false;
                });
        }, 1000);
        timer.unref();
        try {
            const buffer = Buffer.allocUnsafe(shareChunkSize(globalMbps, linkMbps));
            let position = start;
            while (position <= end && !canceled) {
                if (this.faultStopped || !this.enabled() || !(await this.store.isActive(id, Date.now()))) {
                    deny(res, 404);
                    break;
                }
                const rate = (await this.effectiveRate(globalMbps, busyMbps, roster)).effectiveTotalMbps;
                const length = Math.min(
                    buffer.length,
                    shareChunkSize(rate, linkMbps),
                    roster ? shareChunkSize(busyMbps!, linkMbps) : buffer.length,
                    end - position + 1,
                );
                await this.traffic.acquire(
                    id,
                    length,
                    rate,
                    linkMbps,
                    controller.signal,
                    roster
                        ? async () => (await this.effectiveRate(globalMbps, busyMbps, roster)).effectiveTotalMbps
                        : undefined,
                );
                if (canceled) break;
                const read = await file.handle.read(buffer, 0, length, position);
                if (read.bytesRead !== length || !(await file.unchanged())) {
                    event.reason = 'fileChanged';
                    const decision = await this.policyUpdate(
                        id,
                        Date.now(),
                        state => revokeDownloadShare(state, 'fileChanged'),
                        onRevoked,
                    );
                    this.denyDecision(res, id, decision, session);
                    break;
                }
                if (canceled) break;
                const at = Date.now();
                const permitted = await this.policyUpdate(
                    id,
                    at,
                    (s, p) => reserveDownloadShareBytes(s, p, at, session, length),
                    onRevoked,
                );
                if (!permitted?.allowed) {
                    if (permitted) event.reason = permitted.reason;
                    this.denyDecision(res, id, permitted, session);
                    break;
                }
                if (canceled) break;
                if (this.faultStopped || !this.enabled() || !(await this.store.isActive(id, Date.now()))) {
                    deny(res, 404);
                    break;
                }
                if (canceled) break;
                if (!res.headersSent) headers();
                // Charge bytes conservatively once handed to the socket, even if the peer disconnects.
                // The callback/close wait ensures buffer reuse only after the preceding write.
                try {
                    await new Promise<void>((resolve, reject) => {
                        const onClose = (): void => {
                            res.off('close', onClose);
                            reject(new Error('DownloadShareClosed'));
                        };
                        res.once('close', onClose);
                        try {
                            res.write(buffer.subarray(0, length), err => {
                                res.off('close', onClose);
                                if (err) reject(err);
                                else resolve();
                            });
                        } catch (error) {
                            res.off('close', onClose);
                            reject(error);
                        }
                    });
                } finally {
                    event.bytes = (event.bytes ?? 0) + length;
                    meter.add(length);
                    await this.store.settle(id, session, length, false);
                }
                position += length;
            }
            if (!canceled && position > end) res.end();
        } catch (error) {
            if (!canceled) throw error;
        } finally {
            clearInterval(timer);
            res.off('close', closed);
            this.active.delete(session);
            await this.store.settle(id, session, 0, true);
        }
    }
}
