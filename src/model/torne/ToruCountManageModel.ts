import * as fs from 'fs';
import * as path from 'path';
import { once } from 'events';
import { inject, injectable, optional } from 'inversify';
import { finished } from 'stream/promises';
import Channel from '../../db/entities/Channel';
import Program from '../../db/entities/Program';
import IConfiguration from '../IConfiguration';
import ISecretCrypto from '../security/ISecretCrypto';
import IChannelDB from '../db/IChannelDB';
import IProgramDB from '../db/IProgramDB';
import IEPGUpdateEvent from '../event/IEPGUpdateEvent';
import { IToruCountModel } from './IToruCountModel';
import IToruCountManageModel from './IToruCountManageModel';
import { ToruProgramIdentity } from './ToruCountTypes';
import { getTorneSetupState, TorneSetupState } from './TorneEnvironment';

@injectable()
export default class ToruCountManageModel implements IToruCountManageModel {
    private timer: NodeJS.Timeout | null = null;
    private started = false;
    private busy = false;
    private activeRefresh: Promise<boolean> | null = null;
    private lastManualAttemptAt: number | null = null;
    private lastError: string | null = null;
    private cachePath = path.resolve('data', 'toru-cache.json');
    private cacheMtime = 0;
    private readonly enabled: boolean;
    private readonly setupState: TorneSetupState;

    public constructor(
        @inject('IToruCountModel') private readonly model: IToruCountModel,
        @inject('IChannelDB') private readonly channelDB: IChannelDB,
        @inject('IProgramDB') private readonly programDB: IProgramDB,
        @inject('IEPGUpdateEvent') private readonly epgEvent: IEPGUpdateEvent,
        @inject('IConfiguration') @optional() configuration?: IConfiguration,
        @inject('ISecretCrypto') @optional() crypto?: ISecretCrypto,
    ) {
        this.setupState = getTorneSetupState(process.env, configuration?.getConfig().torne, crypto);
        this.enabled = this.setupState === 'ready';
        this.epgEvent.setUpdated(() => this.rematch());
    }

    public async start(): Promise<void> {
        if (this.started) return;
        this.started = true;
        if (!this.enabled) return;
        await this.restore();
        // schemaVersion 2 caches may predate regional popularity fields; rebuild from the preserved
        // regional records and current EPG without an external Torne request.
        await this.rematch();
        fs.watchFile(this.cachePath, { interval: 1000, persistent: false }, (current, previous) => {
            if (current.mtimeMs <= previous.mtimeMs || current.mtimeMs <= this.cacheMtime) return;
            void this.restore();
        });
        this.epgEvent.setUpdatedOnce(() => this.refresh(false));
        this.schedule(3 * HOUR);
    }

    public stop(): void {
        this.started = false;
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        fs.unwatchFile(this.cachePath);
    }

    public async refreshManually(): Promise<boolean> {
        if (!this.enabled) throw new Error('ToruFeatureDisabled');
        if (this.activeRefresh !== null) return this.activeRefresh;
        if (this.lastManualAttemptAt !== null && Date.now() - this.lastManualAttemptAt < 15 * MINUTE)
            throw new Error('ToruRefreshRateLimited');
        this.lastManualAttemptAt = Date.now();
        return this.refresh(true);
    }

    public status() {
        const snapshot = this.model.snapshot();
        const updatedAt = snapshot?.updatedAt ?? null;
        return {
            enabled: this.enabled,
            setupState: this.setupState,
            updatedAt,
            stale: updatedAt === null || Date.now() - updatedAt >= 6 * HOUR,
            regions: [...(snapshot?.regions ?? [])],
            refreshing: this.busy,
            lastError: this.lastError,
        };
    }

    private refresh(manual: boolean): Promise<boolean> {
        if (this.activeRefresh !== null) return this.activeRefresh;
        this.busy = true;
        this.activeRefresh = this.performRefresh(manual).finally(() => {
            this.busy = false;
            this.activeRefresh = null;
            if (this.started) this.schedule(this.lastError === null ? 3 * HOUR : 15 * MINUTE);
        });
        return this.activeRefresh;
    }

    private async performRefresh(manual: boolean): Promise<boolean> {
        try {
            const [channels, programs] = await Promise.all([this.channelDB.findAll(), this.programDB.findAll()]);
            const channelTypes = new Map(
                channels.map(channel => [`${channel.networkId}:${channel.serviceId}`, channel.channelType]),
            );
            const identities = await toIdentities(
                programs.filter(program => program.source !== 'gguide'),
                channelTypes,
            );
            const ok = manual
                ? await this.model.refreshManually(channels.map(toChannel), identities)
                : await this.model.refresh(channels.map(toChannel), identities);
            if (ok) await this.persist();
            this.lastError = ok ? null : 'refresh failed';
            return ok;
        } catch {
            this.lastError = 'refresh failed';
            return false;
        }
    }

    private async rematch(): Promise<void> {
        const snapshot = this.model.snapshot();
        if (!snapshot) return;
        try {
            const [programs, channels] = await Promise.all([this.programDB.findAll(), this.channelDB.findAll()]);
            const channelTypes = new Map(
                channels.map(channel => [`${channel.networkId}:${channel.serviceId}`, channel.channelType]),
            );
            await this.model.rematch(
                await toIdentities(
                    programs.filter(program => program.source !== 'gguide'),
                    channelTypes,
                ),
            );
            await this.persist();
        } catch (_error) {
            // EPG refresh must not fail because Toru cache rematching failed.
        }
    }

    private schedule(delay: number): void {
        if (!this.started || !this.enabled) return;
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.refresh(false), Math.min(delay, 3 * HOUR));
        this.timer.unref?.();
    }

    private async restore(): Promise<void> {
        try {
            const json = await fs.promises.readFile(this.cachePath, 'utf8');
            const stat = await fs.promises.stat(this.cachePath);
            if (this.model.restoreCache(json)) {
                this.cacheMtime = stat.mtimeMs;
            }
        } catch (_error) {
            // Missing or invalid cache is a cold start; refresh will populate it.
        }
    }

    private async persist(): Promise<void> {
        if (this.model.snapshot() === null) return;
        await fs.promises.mkdir(path.dirname(this.cachePath), { recursive: true });
        const tempPath = `${this.cachePath}.${process.pid}.${Date.now()}.tmp`;
        const output = fs.createWriteStream(tempPath, { encoding: 'utf8', mode: 0o600 });
        try {
            for await (const chunk of this.model.serializeCacheChunks()) {
                if (output.write(chunk) === false) await once(output, 'drain');
            }
            output.end();
            await finished(output);
            await fs.promises.rename(tempPath, this.cachePath);
            this.cacheMtime = (await fs.promises.stat(this.cachePath)).mtimeMs;
        } finally {
            if (!output.destroyed) output.destroy();
            await fs.promises.rm(tempPath, { force: true }).catch(() => undefined);
        }
    }
}

function toChannel(channel: Channel) {
    return { type: channel.channelType, serviceId: channel.serviceId, networkId: channel.networkId, isWatchable: true };
}
function toIdentity(program: Program, channelType?: string): ToruProgramIdentity {
    return {
        id: String(program.id),
        networkId: program.networkId,
        serviceId: program.serviceId,
        eventId: program.eventId,
        startAt: program.startAt,
        endAt: program.endAt,
        channelType,
        name: program.name,
        description: program.description,
    };
}
async function toIdentities(
    programs: readonly Program[],
    channelTypes: ReadonlyMap<string, string>,
): Promise<ToruProgramIdentity[]> {
    const identities: ToruProgramIdentity[] = [];
    for (let index = 0; index < programs.length; index += 1) {
        const program = programs[index];
        identities.push(toIdentity(program, channelTypes.get(`${program.networkId}:${program.serviceId}`)));
        if (index > 0 && index % IDENTITY_YIELD_INTERVAL === 0)
            await new Promise<void>(resolve => setImmediate(resolve));
    }
    return identities;
}
const IDENTITY_YIELD_INTERVAL = 8192;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
