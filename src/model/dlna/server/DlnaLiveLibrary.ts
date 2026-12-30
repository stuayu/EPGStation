import { inject, injectable } from 'inversify';
import type { Readable } from 'stream';
import IRecordedDB from '../../db/IRecordedDB';
import IChannelDB from '../../db/IChannelDB';
import IVideoUtil from '../../api/video/IVideoUtil';
import IConfiguration from '../../IConfiguration';
import IBackendRouter from '../../backend/IBackendRouter';
import IBroadcastRegion from '../../channel/IBroadcastRegion';
import ChannelUtil from '../../../util/ChannelUtil';
import DlnaLibrary from './DlnaLibrary';
import { DlnaLiveChannel } from './IDlnaLibrary';

/** Local TV services only. No URL supplied by a control point ever enters the backend router. */
@injectable()
export default class DlnaLiveLibrary extends DlnaLibrary {
    // A backend which ignores cancellation must not accumulate abandoned tuner requests.
    private readonly opening = new Set<string>();
    constructor(
        @inject('IRecordedDB') recorded: IRecordedDB,
        @inject('IVideoUtil') video: IVideoUtil,
        @inject('IConfiguration') private readonly settings: IConfiguration,
        @inject('IChannelDB') private readonly channels: IChannelDB,
        @inject('IBroadcastRegion') private readonly regions: IBroadcastRegion,
        @inject('IBackendRouter') private readonly router: IBackendRouter,
    ) {
        super(recorded, video, settings);
    }

    public async findLiveChannels(): Promise<DlnaLiveChannel[]> {
        const rows = await this.channels.findAll(true);
        return rows
            .filter(row => ChannelUtil.isMediaService(row.type))
            .map(row => {
                const region = this.regions.getRegion(row);
                return {
                    id: Number(row.id),
                    name: row.name,
                    type: row.channelType,
                    remoteControlKeyId: row.remoteControlKeyId,
                    region: region === null ? '全国' : region.id === 'other' ? '地域未設定' : region.name,
                };
            })
            .filter(row => Number.isSafeInteger(row.id) && row.id > 0);
    }

    public async hasLiveChannel(channelId: number): Promise<boolean> {
        const row = await this.channels.findId(channelId);
        return row !== null && ChannelUtil.isMediaService(row.type);
    }

    /** Low-priority read of the original clear service, never a request to descramble or transcode. */
    public async openLive(channelId: number, signal: AbortSignal): Promise<Readable> {
        const cfg = this.settings.getConfig();
        const provider = this.router
            .selectForStream(channelId, 'live')
            .find(p => p.capabilities.live && (p.kind === 'mirakurun' || p.kind === 'mirakc'));
        if (signal.aborted || !provider || this.opening.has(provider.id)) throw new Error('Live unavailable');
        const priority = Math.min(cfg.streamingPriority, cfg.recPriority - 1, cfg.conflictPriority - 1);
        if (!Number.isSafeInteger(priority)) throw new Error('Invalid live priority');
        this.router.retainUpstream(provider.id);
        this.opening.add(provider.id);
        let released = false;
        const release = (): void => {
            if (!released) {
                released = true;
                this.router.releaseUpstream(provider.id);
            }
        };
        let onAbort = (): void => {};
        const aborted = new Promise<never>((_, reject) => {
            onAbort = () => {
                release();
                reject(new Error('Live cancelled'));
            };
            signal.addEventListener('abort', onAbort, { once: true });
        });
        // Tuner contention or an unsupported TV programme must not open the shared Web/recording circuit breaker.
        const opening = Promise.resolve()
            .then(() => {
                if (signal.aborted) throw new Error('Live cancelled');
                return provider.getServiceStream({ channelId, purpose: 'live', decode: false, priority, signal });
            })
            .then(stream => {
                stream.once('error', release);
                stream.once('close', release);
                stream.once('end', release);
                if (signal.aborted || stream.destroyed) {
                    stream.destroy();
                    throw new Error('Live cancelled');
                }
                return stream;
            })
            .finally(() => this.opening.delete(provider.id));
        try {
            return await Promise.race([opening, aborted]);
        } catch (err) {
            release();
            throw err;
        } finally {
            signal.removeEventListener('abort', onAbort);
        }
    }
}
