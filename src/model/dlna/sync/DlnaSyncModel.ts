import * as path from 'path';
import { inject, injectable } from 'inversify';
import ExternalDevice from '../../../db/entities/ExternalDevice';
import ExternalItem from '../../../db/entities/ExternalItem';
import IConfiguration from '../../IConfiguration';
import IDlnaDB from '../../db/IDlnaDB';
import ILoggerModel from '../../ILoggerModel';
import IDtcpCredentialProvider from '../credentials/IDtcpCredentialProvider';
import IExternalSeriesLinkModel from '../series/IExternalSeriesLinkModel';
import { DlnaConfig, resolveDlnaConfig } from '../DlnaConfig';
import IDlnaSidecarClient from '../sidecar/IDlnaSidecarClient';
import { DLNA_SIDECAR_PROTOCOL_VERSION, DlnaSidecarError } from '../sidecar/DlnaSidecarProtocol';
import { resolveDlnaCapability } from '../capability/DlnaCapability';
import { DlnaCacheMapper, toDeviceFields, toItemRow } from './DlnaCacheMapper';
import { planDlnaItemUpserts } from './DlnaItemSyncPlanner';
import IDlnaSyncModel, {
    DlnaDiscoverResult,
    DlnaLastError,
    DlnaStatus,
    DlnaSyncResult,
    DlnaPlaybackResource,
} from './IDlnaSyncModel';

/** Operator が所有する DLNA sidecar とキャッシュの同期。 */
@injectable()
export default class DlnaSyncModel implements IDlnaSyncModel {
    public static readonly PAGE_SIZE = 200;
    public static readonly MAX_ITEMS = 50000;
    public static readonly MAX_CONTAINERS = 5000;
    public static readonly MAX_DEPTH = 32;
    public static readonly MAX_DURATION_MS = 5 * 60 * 1000;
    private timer: ReturnType<typeof setInterval> | null = null;
    private discoverPromise: Promise<DlnaDiscoverResult> | null = null;
    private readonly syncs = new Map<number, Promise<DlnaSyncResult>>();
    private abort = new AbortController();
    private lastSyncId = 0;
    private lastDiscoverAt: number | null = null;
    private lastError: DlnaLastError | null = null;
    private credentialsConfigured = false;
    private started = false;

    constructor(
        @inject('IConfiguration') private readonly configuration: IConfiguration,
        @inject('IDlnaSidecarClient') private readonly sidecar: IDlnaSidecarClient,
        @inject('IDlnaDB') private readonly db: IDlnaDB,
        @inject('IDtcpCredentialProvider') private readonly credentials: IDtcpCredentialProvider,
        @inject('IExternalSeriesLinkModel') private readonly seriesLink: IExternalSeriesLinkModel,
        @inject('ILoggerModel') private readonly logger: ILoggerModel,
    ) {}

    private get config() {
        return resolveDlnaConfig(this.configuration.getConfig().dlna, {
            rootDir: path.resolve(__dirname, '../../../..'),
            platform: process.platform,
        });
    }

    public async start(): Promise<void> {
        const config = this.config;
        if (!config.enabled || this.started) return;
        this.started = true;
        this.abort = new AbortController();
        try {
            const env = await this.credentials.getActiveCredentialsEnv();
            this.credentialsConfigured = env !== null;
            this.sidecar.start({
                executable: config.pythonPath,
                args: ['-m', DlnaConfig.SIDECAR_MODULE],
                cwd: config.sidecarDir,
                env: { PYDTCPIP_CERTIFICATE: undefined, PYDTCPIP_PRIVATE_KEY: undefined, ...(env ?? {}) },
            });
            this.timer = setInterval(() => {
                void this.discoverNow().catch(() => {});
            }, config.discoverIntervalSec * 1000);
            this.timer.unref?.();
            void this.discoverNow().catch(() => {});
        } catch (error) {
            this.recordError(error);
            this.started = false;
        }
    }

    public async stop(): Promise<void> {
        if (this.timer !== null) clearInterval(this.timer);
        this.timer = null;
        this.abort.abort();
        if (this.started) await this.sidecar.stop();
        this.started = false;
    }

    public async getStatus(): Promise<DlnaStatus> {
        const config = this.config;
        let protocolVersion: number | null = null;
        let pydtcpipVersion: string | null = null;
        if (config.enabled && this.sidecar.isRunning()) {
            try {
                const ping = await this.sidecar.call('ping', {}, { timeoutMs: 5000 });
                protocolVersion = ping.protocolVersion;
                pydtcpipVersion = ping.pydtcpipVersion;
                if (protocolVersion !== DLNA_SIDECAR_PROTOCOL_VERSION)
                    throw new Error('DLNA protocol version mismatch');
            } catch (error) {
                this.recordError(error);
            }
        }
        const sidecarRunning = config.enabled && this.sidecar.isRunning();
        return {
            enabled: config.enabled,
            state: !config.enabled
                ? 'disabled'
                : !this.started
                  ? this.lastError
                      ? 'error'
                      : 'stopped'
                  : !this.sidecar.isRunning()
                    ? 'starting'
                    : protocolVersion === DLNA_SIDECAR_PROTOCOL_VERSION
                      ? 'running'
                      : 'error',
            sidecarRunning,
            protocolVersion,
            pydtcpipVersion,
            restartCount: this.sidecar.restartCount,
            discoverIntervalSec: config.discoverIntervalSec,
            lastDiscoverAt: this.lastDiscoverAt,
            lastError: this.lastError,
            dtcpCredentialsConfigured: this.credentialsConfigured,
            // 送信用の認可済み実装はまだ無いため null (resolveDlnaCapability は未実装の理由を返す)
            capability: resolveDlnaCapability({
                sidecarRunning,
                dtcpCredentialsConfigured: this.credentialsConfigured,
                dtcpSourceProvider: null,
            }),
        };
    }

    public discoverNow(): Promise<DlnaDiscoverResult> {
        if (!this.config.enabled) return Promise.reject(new Error('DLNA_DISABLED'));
        if (this.discoverPromise !== null) return this.discoverPromise;
        const pending = this.doDiscover().finally(() => {
            this.discoverPromise = null;
        });
        this.discoverPromise = pending;
        return pending;
    }

    private async doDiscover(): Promise<DlnaDiscoverResult> {
        try {
            const config = this.config;
            if (config.interfaceInvalid) throw new Error('INVALID_INTERFACE');
            const result = await this.sidecar.call(
                'discover',
                { timeoutMs: 5000, interface: config.interface, port: 0, includeAnnouncements: false },
                { timeoutMs: 10000, signal: this.abort.signal },
            );
            if (result.devices.some(device => !device.udn || device.udn.length > DlnaCacheMapper.UDN_MAX_LENGTH))
                throw new Error('INVALID_UDN');
            const devices = new Map(result.devices.map(device => [device.udn, device]));
            const before = await this.db.findDevices();
            const foundIds: number[] = [];
            let updatedCount = 0;
            let describeFailedCount = 0;
            const now = Date.now();
            for (const discovered of devices.values()) {
                let device = discovered;
                try {
                    device = (
                        await this.sidecar.call(
                            'describe',
                            { location: discovered.location },
                            { timeoutMs: 10000, signal: this.abort.signal },
                        )
                    ).device;
                } catch {
                    describeFailedCount++;
                }
                if (this.abort.signal.aborted) throw new Error('STOPPED');
                if (device.udn !== discovered.udn || device.udn.length > DlnaCacheMapper.UDN_MAX_LENGTH)
                    throw new Error('INVALID_UDN');
                const fields = toDeviceFields(device);
                const existing = await this.db.findDeviceByUdn(fields.udn);
                const row = existing ?? new ExternalDevice();
                if (
                    !existing ||
                    !existing.online ||
                    Object.entries(fields).some(
                        ([key, value]) => (existing as unknown as Record<string, unknown>)[key] !== value,
                    )
                )
                    updatedCount++;
                Object.assign(row, fields, { online: true, lastSeenAt: now, updatedAt: now });
                if (!existing) Object.assign(row, { createdAt: now, lastSyncedAt: null, firmware: null });
                foundIds.push((await this.db.saveDevice(row)).id);
            }
            await this.db.markDevicesOfflineExcept(foundIds, now);
            this.lastDiscoverAt = now;
            this.lastError = null;
            return {
                foundCount: foundIds.length,
                updatedCount,
                offlineCount: before.filter(d => d.online && !foundIds.includes(d.id)).length,
                describeFailedCount,
                discoveredAt: now,
            };
        } catch (error) {
            this.recordError(error);
            throw error;
        }
    }

    public async getPlaybackResource(
        deviceId: number,
        itemId: number,
        resourceIndex: number,
    ): Promise<DlnaPlaybackResource> {
        try {
            const [device, item] = await Promise.all([this.db.findDeviceById(deviceId), this.db.findItemById(itemId)]);
            if (!device || !item || item.deviceId !== deviceId || item.kind !== 'item') return { status: 'notFound' };
            if (!device.online || item.stale) return { status: 'conflict' };
            // DLNA 無効・sidecar 停止は「機器・録画が利用できない」(409)。sidecar の呼び出し失敗だけ 502 にする
            if (!this.config.enabled || !this.sidecar.isRunning()) return { status: 'conflict' };
            const result = await this.sidecar.call('getMetadata', {
                location: device.location,
                objectId: item.objectId,
                withChapters: false,
            });
            const object = result?.object;
            if (!object || object.kind !== 'item' || !Array.isArray(object.resources)) return { status: 'notFound' };
            const resource = object.resources.find(value => value.index === resourceIndex);
            if (!resource) return { status: 'notFound' };
            if (
                object.isProtected !== false ||
                resource.isDtcp !== false ||
                typeof resource.protocolInfo !== 'string' ||
                /dtcp|application\/x-dtcp1/i.test(resource.protocolInfo)
            ) {
                return { status: 'protected' };
            }
            if (typeof resource.url !== 'string' || resource.url.length === 0) return { status: 'unavailable' };
            const mimeType = resource.protocolInfo.split(':')[2] || null;
            return {
                status: 'ok',
                url: resource.url,
                isDtcp: false,
                mimeType,
                sizeBytes: resource.sizeBytes ?? null,
                location: device.location,
            };
        } catch {
            // sidecar の例外には URL が含まれうるため、文言を外部へ渡さない。
            return { status: 'unavailable' };
        }
    }

    public syncDevice(deviceId: number): Promise<DlnaSyncResult> {
        if (!this.config.enabled) return Promise.reject(new Error('DLNA_DISABLED'));
        const existing = this.syncs.get(deviceId);
        if (existing) return existing;
        const pending = this.doSync(deviceId).finally(() => this.syncs.delete(deviceId));
        this.syncs.set(deviceId, pending);
        return pending;
    }

    private async doSync(deviceId: number): Promise<DlnaSyncResult> {
        const device = await this.db.findDeviceById(deviceId);
        if (!device) throw new Error('DLNA_DEVICE_NOT_FOUND');
        const startedAt = Date.now();
        const syncId = Math.max(startedAt, this.lastSyncId + 1);
        this.lastSyncId = syncId;
        let seenCount = 0,
            addedCount = 0,
            updatedCount = 0,
            unchangedCount = 0;
        let reason: string | null = null;
        let status: DlnaSyncResult['status'] = 'completed';
        const queue = [{ id: '0', depth: 0 }];
        const visited = new Set<string>();
        const seenObjects = new Set<string>();
        try {
            while (queue.length > 0 && !reason) {
                const folder = queue.shift()!;
                if (visited.has(folder.id)) {
                    reason = 'DUPLICATE_CONTAINER';
                    break;
                }
                if (visited.size >= DlnaSyncModel.MAX_CONTAINERS) {
                    reason = 'CONTAINER_LIMIT';
                    break;
                }
                if (folder.depth > DlnaSyncModel.MAX_DEPTH) {
                    reason = 'DEPTH_LIMIT';
                    break;
                }
                visited.add(folder.id);
                let offset = 0;
                let updateId: number | null = null;
                for (;;) {
                    const remaining = DlnaSyncModel.MAX_DURATION_MS - (Date.now() - startedAt);
                    if (remaining <= 0) {
                        reason = 'TIMEOUT';
                        break;
                    }
                    const page = await this.sidecar.call(
                        'browse',
                        {
                            location: device.location,
                            objectId: folder.id,
                            start: offset,
                            count: DlnaSyncModel.PAGE_SIZE,
                        },
                        { timeoutMs: Math.min(remaining, 30000), signal: this.abort.signal },
                    );
                    if (
                        page.numberReturned !== page.objects.length ||
                        (page.objects.length === 0 && offset < page.totalMatches) ||
                        (offset > 0 && updateId !== null && page.updateId !== updateId)
                    ) {
                        reason = 'INVALID_PAGE';
                        break;
                    }
                    if (offset === 0) updateId = page.updateId;
                    if (
                        page.objects.some(object => seenObjects.has(object.objectId)) ||
                        new Set(page.objects.map(object => object.objectId)).size !== page.objects.length
                    ) {
                        reason = 'DUPLICATE_OBJECT';
                        break;
                    }
                    for (const object of page.objects) seenObjects.add(object.objectId);
                    const available = DlnaSyncModel.MAX_ITEMS - seenCount;
                    const objects = page.objects.slice(0, available);
                    const rows = objects.map(object => toItemRow(deviceId, folder.id, object));
                    if (rows.some(row => row === null)) {
                        reason = 'INVALID_OBJECT';
                        break;
                    }
                    const validRows = rows.filter((row): row is NonNullable<typeof row> => row !== null);
                    const plan = planDlnaItemUpserts(
                        await this.db.findItemsByObjectIds(
                            deviceId,
                            validRows.map(row => row.objectId),
                        ),
                        validRows,
                    );
                    const now = Date.now();
                    await this.db.insertItems(
                        plan.inserts.map(row =>
                            Object.assign(new ExternalItem(), row, {
                                lastSeenSyncId: syncId,
                                stale: false,
                                updatedAt: now,
                            }),
                        ),
                    );
                    await this.db.updateItems(
                        plan.updates.map(({ id, row }) =>
                            Object.assign(new ExternalItem(), row, {
                                id,
                                lastSeenSyncId: syncId,
                                stale: false,
                                updatedAt: now,
                            }),
                        ),
                    );
                    await this.db.markItemsSeen(plan.unchangedIds, syncId);
                    addedCount += plan.inserts.length;
                    updatedCount += plan.updates.length;
                    unchangedCount += plan.unchangedIds.length;
                    seenCount += objects.length;
                    for (const object of objects)
                        if (object.kind === 'container') queue.push({ id: object.objectId, depth: folder.depth + 1 });
                    offset += page.objects.length;
                    if (
                        objects.length < page.objects.length ||
                        (seenCount >= DlnaSyncModel.MAX_ITEMS && (offset < page.totalMatches || queue.length > 0))
                    ) {
                        reason = 'ITEM_LIMIT';
                        break;
                    }
                    if (offset >= page.totalMatches) break;
                }
            }
            if (reason) status = 'partial';
            else {
                await this.db.markItemsStaleExcept(deviceId, syncId);
                await this.db.updateDeviceSyncedAt(deviceId, Date.now());
            }
        } catch (error) {
            status = 'failed';
            reason = error instanceof DlnaSidecarError ? error.code : 'SYNC_FAILED';
            this.recordError(error);
        }
        if (status === 'completed' && this.seriesLink) {
            try {
                await this.seriesLink.linkDevice(deviceId);
            } catch {
                this.logger?.getLogger().system.warn(`DLNA シリーズ紐付けに失敗しました (deviceId=${deviceId})`);
            }
        }
        return {
            deviceId,
            status,
            reason,
            seenCount,
            addedCount,
            updatedCount,
            unchangedCount,
            staleCount: await this.db.countItems(deviceId, true),
            truncated: status === 'partial',
            durationMs: Date.now() - startedAt,
            syncedAt: Date.now(),
        };
    }

    private recordError(error: unknown): void {
        this.lastError = {
            code: error instanceof DlnaSidecarError ? error.code : 'DLNA_ERROR',
            message: 'DLNA 処理に失敗しました',
            occurredAt: Date.now(),
        };
    }
}
