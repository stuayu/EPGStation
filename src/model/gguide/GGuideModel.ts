import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import { isAxiosError } from 'axios';
import { inject, injectable } from 'inversify';
import * as path from 'path';
import GGuideChannel from '../../db/entities/GGuideChannel';
import GGuideProgram from '../../db/entities/GGuideProgram';
import Program from '../../db/entities/Program';
import IConfiguration from '../IConfiguration';
import ILoggerModel from '../ILoggerModel';
import IChannelTypeIndex from '../db/IChannelTypeHash';
import IDBOperator from '../db/IDBOperator';
import ISecretCrypto from '../security/ISecretCrypto';
import GGuideClient, { GuideSnapshot, guideDate } from './GGuideClient';
import type { GGuideStatus } from '../../../api';
import { createGuideSkips, GuideSkips } from './GGuideParser';
import IGGuideModel from './IGGuideModel';

/** 認証ヘッダや URL を含む例外オブジェクトをログへ渡さず、原因の種別だけを取り出す */
function failureReason(error: unknown): string {
    if (isAxiosError(error)) return error.response ? `HTTP ${error.response.status}` : (error.code ?? 'NetworkError');
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code) return code;
    return error instanceof Error ? error.message : 'Unknown';
}

/** 番組詳細の応答を再取得せず使う時間。期限後も取得に失敗したときの代わりに残す */
const DETAIL_CACHE_MS = 5 * 60000;
const DETAIL_CACHE_SIZE = 200;

@injectable()
export default class GGuideModel implements IGGuideModel {
    private readonly client?: GGuideClient;
    private readonly enabled: boolean;
    private readonly file: string;
    private readonly interval: number;
    private current?: GuideSnapshot;
    private restoreTask?: Promise<void>;
    private retryAt = 0;
    private active?: Promise<boolean>;
    private readonly details = new Map<
        string,
        { expires: number; value: Awaited<ReturnType<GGuideClient['detail']>> }
    >();

    constructor(
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('ISecretCrypto') crypto: ISecretCrypto,
        @inject('IDBOperator') private readonly db: IDBOperator,
        @inject('ILoggerModel') private readonly logger?: ILoggerModel,
    ) {
        const config = { ...configuration.getConfig().gGuide };
        this.enabled = config.enabled === true;
        this.interval = Math.max(15, Number(config.intervalMinutes) || 360) * 60000;
        const scope = createHash('sha256')
            .update(JSON.stringify([config.types, config.operator, config.globeSTBAPIBaseURL, config.roviAPIBaseURL]))
            .digest('hex');
        const cacheDir = typeof config.cacheDir === 'string' && config.cacheDir ? config.cacheDir : 'data/gguide';
        this.file = path.resolve(cacheDir, scope + '.json');
        if (!this.enabled) return;
        try {
            for (const field of ['userId', 'userKeySeed', 'globeSTBAPIBaseURL', 'roviAPIBaseURL'] as const) {
                const value = config[field];
                if (value && crypto.isEncrypted(value)) config[field] = crypto.decrypt(value);
            }
            if (/^[a-f0-9]{40}$/i.test(config.userKeySeed ?? '')) this.client = new GGuideClient(config);
        } catch {
            // 復号できない場合は通信を開始せず status に設定不備を返す。
        }
    }

    public async snapshot(): Promise<GuideSnapshot | undefined> {
        if (!this.client) return undefined;
        this.restoreTask ??= this.restore();
        await this.restoreTask;
        return this.current;
    }

    private async restore(): Promise<void> {
        try {
            const value: GuideSnapshot = JSON.parse(await fs.readFile(this.file, 'utf8'));
            if (
                Number.isSafeInteger(value.updatedAt) &&
                value.updatedAt <= Date.now() &&
                Array.isArray(value.channels) &&
                value.channels.every(
                    c =>
                        typeof c.name === 'string' &&
                        typeof c.gcn === 'string' &&
                        Number.isInteger(c.networkId) &&
                        Number.isInteger(c.serviceId) &&
                        typeof c.type === 'string' &&
                        typeof c.serviceType === 'string' &&
                        [c.adult, c.shop, c.is4k, c.c4k].every(flag => typeof flag === 'boolean'),
                ) &&
                Array.isArray(value.listings) &&
                value.listings.every(
                    p =>
                        typeof p.gcn === 'string' &&
                        typeof p.title === 'string' &&
                        typeof p.eid === 'string' &&
                        (p.shortDesc === undefined || typeof p.shortDesc === 'string') &&
                        Number.isSafeInteger(p.startAt) &&
                        Number.isSafeInteger(p.endAt) &&
                        p.endAt > p.startAt,
                ) &&
                value.modified
            )
                this.current = value;
        } catch {
            // 初回または破損時は次の tick で新規取得する。
        }
    }

    /** 取得処理は EPG の排他区間を占有しない。DB 反映は次の tick で行う。 */
    public refresh(index: IChannelTypeIndex, now: number): Promise<boolean> {
        if (!this.client || now < this.retryAt) return Promise.resolve(false);
        this.active ??= this.performRefresh(index, now).finally(() => {
            this.active = undefined;
        });
        return this.active;
    }

    private async persist(file: string, data: unknown): Promise<void> {
        await fs.mkdir(path.dirname(file), { recursive: true });
        const tmp = file + '.' + randomUUID();
        try {
            await fs.writeFile(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
            await fs.rename(tmp, file);
        } finally {
            await fs.rm(tmp, { force: true });
        }
    }

    private async performRefresh(index: IChannelTypeIndex, now: number): Promise<boolean> {
        const previous = await this.snapshot();
        if (previous && now - previous.updatedAt < this.interval && guideDate(now) === guideDate(previous.updatedAt))
            return false;
        const skips = createGuideSkips();
        try {
            const next = await this.client!.fetch(index, previous, now, skips);
            await this.persist(this.file, next);
            this.current = next;
        } catch (error) {
            this.logger?.getLogger().system.warn(`G-GUIDE refresh failed: ${failureReason(error)}`);
            this.retryAt = now + 15 * 60000;
            await this.persist(this.file + '.status', {
                lastSuccessAt: previous?.updatedAt,
                lastError: 'RefreshFailed',
            });
            return false;
        } finally {
            this.logSkips(skips);
        }
        await this.persist(this.file + '.status', { lastSuccessAt: now });
        return true;
    }

    private logSkips({ channels, listings, details, stations }: GuideSkips): void {
        if (!channels && !listings && !details && !stations.length) return;
        this.logger
            ?.getLogger()
            .system.warn(
                `G-GUIDE skipped invalid elements: channels=${channels} listings=${listings} ` +
                    `details=${details} missingStations=${stations.length}`,
            );
    }

    private async fetchDetail(gcn: string, type: string, eid: string) {
        const key = JSON.stringify([gcn, type, eid]);
        const cached = this.details.get(key);
        if (cached && Date.now() < cached.expires) return cached.value;
        const skips = createGuideSkips();
        try {
            const value = await this.client!.detail(gcn, type, eid, skips);
            this.logSkips(skips);
            this.details.delete(key);
            this.details.set(key, { expires: Date.now() + DETAIL_CACHE_MS, value });
            // Map は挿入順なので、先頭が最も古い
            if (this.details.size > DETAIL_CACHE_SIZE) this.details.delete(this.details.keys().next().value!);
            return value;
        } catch (error) {
            this.logger?.getLogger().system.warn(`G-GUIDE detail failed: ${failureReason(error)}`);
            return cached?.value;
        }
    }

    public async status(): Promise<GGuideStatus> {
        const result: GGuideStatus = { enabled: this.enabled, channelCount: 0, programCount: 0 };
        if (!this.enabled) return result;
        if (!this.client) return { ...result, lastError: 'Unconfigured' };
        const connection = await this.db.getConnection();
        result.channelCount = await connection.manager.count(GGuideChannel);
        result.programCount = await connection.manager.count(GGuideProgram);
        try {
            const status = JSON.parse(await fs.readFile(this.file + '.status', 'utf8'));
            if (Number.isSafeInteger(status.lastSuccessAt)) result.lastSuccessAt = status.lastSuccessAt;
            if (status.lastError === 'RefreshFailed') result.lastError = 'RefreshFailed';
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') result.lastError = 'StatusUnavailable';
        }
        return result;
    }

    public async detail(program: Pick<Program, 'id' | 'source'>) {
        if (!this.client || program.source !== 'gguide') return undefined;
        const connection = await this.db.getConnection();
        const mapping = await connection.manager.findOneBy(GGuideProgram, { programId: program.id });
        if (!mapping) return undefined;
        const { gcn, eid } = mapping;
        const channel = await connection.manager.findOneBy(GGuideChannel, { gcn });
        if (!channel) return { gcn, eid };
        // 取得できずキャッシュも無い場合も、番組と外部識別子は返す。
        return { gcn, eid, ...(await this.fetchDetail(gcn, channel.type, eid)) };
    }
}
