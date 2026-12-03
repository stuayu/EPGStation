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
import {
    DLNA_SIDECAR_PROTOCOL_VERSION,
    DlnaDevice,
    DlnaResource,
    DlnaSidecarError,
} from '../sidecar/DlnaSidecarProtocol';
import { resolveDlnaCapability } from '../capability/DlnaCapability';
import { DlnaCacheMapper, readStoredCopyCount, toDeviceFields, toItemRow } from './DlnaCacheMapper';
import {
    DlnaResourceRoute,
    isPlaybackExcluded,
    resolvePlaybackAvailability,
    resolveResourceRoute,
    videoMimeFromProtocolInfo,
} from '../playback/DlnaPlaybackAvailability';
import { planDlnaItemUpserts } from './DlnaItemSyncPlanner';
import IDlnaSyncModel, {
    DlnaItemRefreshResult,
    DlnaRegisterDeviceResult,
    DlnaDiscoverResult,
    DlnaLastError,
    DlnaStatus,
    DlnaSyncResult,
    DlnaPlaybackAvailability,
    DlnaPlaybackResource,
    DlnaPlaybackTarget,
} from './IDlnaSyncModel';

/** 機器記述 URL の長さの上限 (sidecar の LOCATION_MAX_LENGTH と同じ) */
const DEVICE_LOCATION_MAX_LENGTH = 2048;

/**
 * 手動登録の機器記述 URL の形を確かめる。http / https で、ホストがあり、認証情報 (user:pass@) を含まないこと。
 * 私的アドレスかどうかの判断は sidecar (URL_NOT_ALLOWED) が全解決結果を見て行う。
 * @param location: unknown
 * @return boolean
 */
export const isValidDeviceLocation = (location: unknown): location is string => {
    if (typeof location !== 'string' || location.length === 0 || location.length > DEVICE_LOCATION_MAX_LENGTH)
        return false;
    try {
        const url = new URL(location);

        return (
            (url.protocol === 'http:' || url.protocol === 'https:') &&
            url.hostname !== '' &&
            url.username === '' &&
            url.password === ''
        );
    } catch {
        return false;
    }
};

/** Operator が所有する DLNA sidecar とキャッシュの同期。 */
@injectable()
export default class DlnaSyncModel implements IDlnaSyncModel {
    public static readonly PAGE_SIZE = 200;
    public static readonly MAX_ITEMS = 50000;
    public static readonly MAX_CONTAINERS = 5000;
    public static readonly MAX_DEPTH = 32;
    public static readonly MAX_DURATION_MS = 5 * 60 * 1000;
    /** SSDP で見つからなかった機器に、機器記述で到達確認する期限 (ms)。待ちが探索全体を遅らせないよう短くする */
    public static readonly REACHABILITY_TIMEOUT_MS = 4000;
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
                const saved = await this.upsertDevice(device, now);
                if (saved.changed) updatedCount++;
                foundIds.push(saved.id);
            }
            // SSDP に応答しなかっただけで、機器記述に届く機器 (手動登録・一時的な応答欠落) はオフラインにしない
            foundIds.push(...(await this.findReachableMissingDevices(before, foundIds, now)));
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

    /**
     * 機器の情報を保存する。UDN が同じ機器は更新し、無ければ追加する。オンラインとして記録する。
     * @param device: DlnaDevice 機器記述から得た機器
     * @param now: number
     * @return Promise<{ id: number; created: boolean; changed: boolean }> changed は新規・オンライン復帰・内容変更
     */
    private async upsertDevice(
        device: DlnaDevice,
        now: number,
    ): Promise<{ id: number; created: boolean; changed: boolean }> {
        const fields = toDeviceFields(device);
        const existing = await this.db.findDeviceByUdn(fields.udn);
        const row = existing ?? new ExternalDevice();
        const changed =
            !existing ||
            !existing.online ||
            Object.entries(fields).some(
                ([key, value]) => (existing as unknown as Record<string, unknown>)[key] !== value,
            );
        Object.assign(row, fields, { online: true, lastSeenAt: now, updatedAt: now });
        if (!existing) Object.assign(row, { createdAt: now, lastSyncedAt: null, firmware: null });

        return { id: (await this.db.saveDevice(row)).id, created: !existing, changed };
    }

    /**
     * SSDP の探索で見つからなかったオンラインの機器のうち、機器記述に今も届くものを返す (最終応答時刻を更新する)。
     * 届かない・UDN が違う・停止中の機器は含めない。機器ごとの確認は並行して行い、短い期限で打ち切る。
     * @param before: ExternalDevice[] 探索前の機器
     * @param foundIds: number[] 探索で見つかった機器の id
     * @param now: number
     * @return Promise<number[]>
     */
    private async findReachableMissingDevices(
        before: ExternalDevice[],
        foundIds: number[],
        now: number,
    ): Promise<number[]> {
        const missing = before.filter(device => device.online && !foundIds.includes(device.id));
        const reachable = await Promise.all(
            missing.map(async device => {
                try {
                    const described = (
                        await this.sidecar.call(
                            'describe',
                            { location: device.location },
                            { timeoutMs: DlnaSyncModel.REACHABILITY_TIMEOUT_MS, signal: this.abort.signal },
                        )
                    ).device;
                    // 別の機器が同じ場所に来た場合は、同じ機器とみなさない
                    if (described.udn !== device.udn) return null;
                    device.lastSeenAt = now;
                    await this.db.saveDevice(device);

                    return device.id;
                } catch {
                    // 届かない機器はオフラインにする。sidecar の例外文言 (URL を含みうる) は残さない
                    return null;
                }
            }),
        );

        return reachable.filter((id): id is number => id !== null);
    }

    public async registerDevice(location: string): Promise<DlnaRegisterDeviceResult> {
        if (!this.config.enabled) throw new Error('DLNA_DISABLED');
        if (!this.isSidecarAvailable()) throw new Error('SIDECAR_UNAVAILABLE');
        if (!isValidDeviceLocation(location)) throw new Error('INVALID_LOCATION');
        let device: DlnaDevice;
        try {
            device = (
                await this.sidecar.call('describe', { location }, { timeoutMs: 10000, signal: this.abort.signal })
            ).device;
        } catch (error) {
            // 例外の文言には機器 URL が含まれうるため、コードだけを判断に使う
            if (error instanceof DlnaSidecarError && error.code === 'URL_NOT_ALLOWED')
                throw new Error('LOCATION_NOT_ALLOWED');
            throw new Error('DEVICE_UNREACHABLE');
        }
        if (!device.udn || device.udn.length > DlnaCacheMapper.UDN_MAX_LENGTH) throw new Error('INVALID_UDN');
        const saved = await this.upsertDevice(device, Date.now());

        return { deviceId: saved.id, created: saved.created };
    }

    /**
     * 録画の再生経路を決める。保護の有無では拒否しない (非保護は HTTP 中継、DTCP-IP は sidecar 経由の復号)。
     * move-only の版と存在しない版は notFound、機器・項目の状態は conflict、sidecar の失敗は unavailable。
     * @param deviceId: number
     * @param itemId: number
     * @param resourceIndex: number 1 始まり
     * @return Promise<DlnaPlaybackResource>
     */
    public async getPlaybackResource(
        deviceId: number,
        itemId: number,
        resourceIndex: number,
    ): Promise<DlnaPlaybackResource> {
        try {
            const lookup = await this.lookupPlayback(deviceId, itemId, resourceIndex);
            if (lookup.status !== 'found') return { status: lookup.status };
            const { device, resource, route } = lookup;
            // DTCP-IP の動画の型は CONTENTFORMAT の中にある。無ければ従来どおり 3 番目の項目 (配信側は video/* だけを使う)
            const mimeType =
                videoMimeFromProtocolInfo(resource.protocolInfo) ?? (resource.protocolInfo.split(':')[2] || null);
            if (route === 'dtcp') {
                return {
                    status: 'dtcp',
                    isDtcp: true,
                    resourceIndex: resource.index,
                    mimeType,
                    sizeBytes: resource.sizeBytes ?? null,
                };
            }
            if (typeof resource.url !== 'string' || resource.url.length === 0) return { status: 'unavailable' };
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

    /**
     * DTCP-IP の録画を sidecar で復号するための接続情報を返す (Operator 内部用。Service へは返さない)。
     * @param deviceId: number
     * @param itemId: number
     * @param resourceIndex: number 1 始まり
     * @return Promise<DlnaPlaybackTarget>
     */
    public async getPlaybackTarget(
        deviceId: number,
        itemId: number,
        resourceIndex: number,
    ): Promise<DlnaPlaybackTarget> {
        try {
            const lookup = await this.lookupPlayback(deviceId, itemId, resourceIndex);
            if (lookup.status !== 'found') return { status: lookup.status };
            if (lookup.route !== 'dtcp') return { status: 'notDtcp' };
            return {
                status: 'dtcp',
                location: lookup.device.location,
                objectId: lookup.item.objectId,
                resourceIndex: lookup.resource.index,
            };
        } catch {
            return { status: 'unavailable' };
        }
    }

    /**
     * 再生に使う版を機器・項目の状態と併せて解決する。sidecar への問い合わせは 1 回。
     * @param deviceId: number
     * @param itemId: number
     * @param resourceIndex: number
     * @return 見つかった版と経路、または応答の状態
     */
    private async lookupPlayback(
        deviceId: number,
        itemId: number,
        resourceIndex: number,
    ): Promise<
        | {
              status: 'found';
              device: ExternalDevice;
              item: ExternalItem;
              resource: DlnaResource;
              route: DlnaResourceRoute;
          }
        | { status: 'notFound' | 'conflict' | 'unavailable' }
    > {
        const rows = await this.findPlaybackRows(deviceId, itemId);
        if (rows === null) return { status: 'notFound' };
        if (!rows.device.online || rows.item.stale) return { status: 'conflict' };
        // DLNA 無効・sidecar 停止は「機器・録画が利用できない」(409)。sidecar の呼び出し失敗だけ 502 にする
        if (!this.isSidecarAvailable()) return { status: 'conflict' };
        const fetched = await this.fetchPlaybackMetadata(rows.device, rows.item);
        if (fetched.resources === null) return { status: 'unavailable' };
        if (!fetched.isItem) return { status: 'notFound' };
        const resource = fetched.resources.find(value => value.index === resourceIndex);
        if (!resource || isPlaybackExcluded(resource)) return { status: 'notFound' };
        const route = resolveResourceRoute(resource, this.credentialsConfigured);
        if (route === 'unsupported' || route === 'dtcp-no-credentials') return { status: 'conflict' };
        return { status: 'found', device: rows.device, item: rows.item, resource, route };
    }

    /**
     * 録画の再生可否と候補の版を返す。sidecar の応答が無いときは sidecar-unavailable になる。
     * @param deviceId: number
     * @param itemId: number
     * @return Promise<DlnaPlaybackAvailability | null> 機器・項目が無ければ null
     */
    public async getPlaybackAvailability(deviceId: number, itemId: number): Promise<DlnaPlaybackAvailability | null> {
        const rows = await this.findPlaybackRows(deviceId, itemId);
        if (rows === null) return null;
        const offline = !rows.device.online || rows.item.stale;
        // オフラインや停止中は sidecar に問い合わせず、その理由を返す
        const fetched =
            offline || !this.isSidecarAvailable()
                ? { isItem: true, resources: null }
                : await this.fetchPlaybackMetadata(rows.device, rows.item);
        return resolvePlaybackAvailability({
            deviceOnline: rows.device.online,
            itemStale: rows.item.stale,
            sidecarAvailable: this.isSidecarAvailable(),
            credentialsConfigured: this.credentialsConfigured,
            // API は管理者限定 (AuthGuard)。権限が無い場合は呼び出し前に 403 になるため、ここでは許可として渡す
            accessAllowed: true,
            metadata: fetched.resources === null ? null : { isItem: fetched.isItem, resources: fetched.resources },
        });
    }

    /** DLNA が有効で sidecar が動いているか */
    private isSidecarAvailable(): boolean {
        return this.config.enabled && this.sidecar.isRunning();
    }

    /**
     * 機器と項目の行を読む。組み合わせが合わない・フォルダの項目は null (notFound 扱い)。
     * @param deviceId: number
     * @param itemId: number
     * @return 機器と項目。該当しなければ null
     */
    private async findPlaybackRows(
        deviceId: number,
        itemId: number,
    ): Promise<{ device: ExternalDevice; item: ExternalItem } | null> {
        const [device, item] = await Promise.all([this.db.findDeviceById(deviceId), this.db.findItemById(itemId)]);
        if (!device || !item || item.deviceId !== deviceId || item.kind !== 'item') return null;
        return { device, item };
    }

    /**
     * sidecar へ録画の詳細を 1 回問い合わせる。sidecar が使えないか失敗したときは resources: null。
     * @param device: ExternalDevice
     * @param item: ExternalItem
     * @return 録画か否かと版の一覧
     */
    private async fetchPlaybackMetadata(
        device: ExternalDevice,
        item: ExternalItem,
    ): Promise<{ isItem: boolean; resources: DlnaResource[] | null }> {
        if (!this.isSidecarAvailable()) return { isItem: true, resources: null };
        try {
            const result = await this.sidecar.call('getMetadata', {
                location: device.location,
                objectId: item.objectId,
                withChapters: false,
            });
            const object = result?.object;
            if (!object || object.kind !== 'item' || !Array.isArray(object.resources)) {
                return { isItem: false, resources: null };
            }
            return { isItem: true, resources: object.resources };
        } catch {
            // sidecar の例外には URL が含まれうるため、文言は残さない
            return { isItem: true, resources: null };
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

    public async refreshItem(deviceId: number, objectId: string): Promise<DlnaItemRefreshResult> {
        const unavailable: DlnaItemRefreshResult = {
            status: 'unavailable',
            changed: false,
            copyCountBefore: null,
            copyCountAfter: null,
        };
        if (!this.config.enabled || !this.isSidecarAvailable()) return unavailable;
        const device = await this.db.findDeviceById(deviceId);
        const [existing] = await this.db.findItemsByObjectIds(deviceId, [objectId]);
        if (!device || !existing || existing.kind !== 'item') return unavailable;
        const copyCountBefore = readStoredCopyCount(existing.protection);
        let row: ReturnType<typeof toItemRow>;
        try {
            const result = await this.sidecar.call(
                'getMetadata',
                { location: device.location, objectId, withChapters: false },
                { timeoutMs: 30000, signal: this.abort.signal },
            );
            const object = result?.object;
            // 機器から消えた・録画でなくなった場合は書き換えない (stale の判定は機器同期の責務)
            if (!object || object.kind !== 'item') return { ...unavailable, copyCountBefore };
            row = toItemRow(deviceId, existing.parentId, object);
        } catch (error) {
            // sidecar の例外には URL が含まれうるため、文言は残さず、状態にはコードだけを残す
            this.recordError(error);
            return { ...unavailable, copyCountBefore };
        }
        if (row === null) return { ...unavailable, copyCountBefore };
        const copyCountAfter = readStoredCopyCount(row.protection);
        const plan = planDlnaItemUpserts([existing], [row]);
        if (plan.updates.length > 0) {
            await this.db.updateItems(
                plan.updates.map(({ id, row: updated }) =>
                    Object.assign(new ExternalItem(), updated, {
                        id,
                        lastSeenSyncId: existing.lastSeenSyncId,
                        stale: false,
                        updatedAt: Date.now(),
                    }),
                ),
            );
        }

        return { status: 'refreshed', changed: copyCountBefore !== copyCountAfter, copyCountBefore, copyCountAfter };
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
