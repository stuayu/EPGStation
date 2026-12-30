import { inject, injectable } from 'inversify';
import mirakurun from 'mirakurun';
import * as apid from '../../../../api';
import Channel from '../../../db/entities/Channel';
import IBroadcastAffiliation from '../../channel/IBroadcastAffiliation';
import IBroadcastRegion from '../../channel/IBroadcastRegion';
import IChannelDB from '../../db/IChannelDB';
import IMirakurunClientModel from '../../IMirakurunClientModel';
import BundledChannelLogo from './BundledChannelLogo';
import IChannelApiModel, { ChannelLogoPreference, IChannelApiModelError } from './IChannelApiModel';

@injectable()
class ChannelApiModel implements IChannelApiModel {
    private channelDB: IChannelDB;
    private mirakurunClient: mirakurun;
    private broadcastRegion: IBroadcastRegion;
    private broadcastAffiliation: IBroadcastAffiliation;
    private logoCache = new Map<apid.ChannelId, { expiresAt: number; value: Buffer | Error }>();
    private logoRequests = new Map<apid.ChannelId, Promise<Buffer>>();

    constructor(
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IMirakurunClientModel') mirakurunClientModel: IMirakurunClientModel,
        @inject('IBroadcastRegion') broadcastRegion: IBroadcastRegion,
        @inject('IBroadcastAffiliation') broadcastAffiliation: IBroadcastAffiliation,
    ) {
        this.channelDB = channelDB;
        this.mirakurunClient = mirakurunClientModel.getClient();
        this.broadcastRegion = broadcastRegion;
        this.broadcastAffiliation = broadcastAffiliation;
    }

    /**
     * チャンネル情報取得
     * @param channelId: apid.ChannelId
     * @return Promise<ChannelItem[]>
     */
    public async getChannels(channelId: apid.ChannelId): Promise<apid.ChannelItem[]> {
        await this.broadcastAffiliation.updateCache();

        let channels: Channel[] = [];
        if (!channelId) {
            channels = await this.channelDB.findAll(true);
        } else {
            const channel = await this.channelDB.findId(channelId);
            if (channel) {
                channels = [channel];
            }
        }

        return channels.map(c => {
            const result: apid.ChannelItem = {
                id: c.id,
                serviceId: c.serviceId,
                networkId: c.networkId,
                name: c.name,
                halfWidthName: c.halfWidthName,
                hasLogoData: c.hasLogoData || BundledChannelLogo.has(c),
                channelType: <any>c.channelType,
                channel: c.channel,
                type: c.type,
            };

            if (c.remoteControlKeyId !== null) {
                result.remoteControlKeyId = c.remoteControlKeyId;
            }

            // 地上波系は地域情報を付与する
            const region = this.broadcastRegion.getRegion({
                networkId: c.networkId,
                serviceId: c.serviceId,
                channelType: c.channelType,
            });
            if (region !== null) {
                result.region = region;
            }

            // 地上波系は BIT から収集した系列情報を付与する (未受信の局は局名から同梱データで補う)
            const affiliation = this.broadcastAffiliation.getAffiliation({
                networkId: c.networkId,
                channelType: c.channelType,
                name: c.halfWidthName ?? c.name,
            });
            if (affiliation !== null) {
                result.affiliation = affiliation;
            }

            return result;
        });
    }

    /**
     * logo 取得
     * @param channelId: apid.ChannelId
     * @param prefer: 受信したロゴと同梱ロゴのどちらを優先するか。優先側が無ければもう一方を返す
     * @return Promise<Buffer>
     */
    public async getLogo(channelId: apid.ChannelId, prefer: ChannelLogoPreference = 'received'): Promise<Buffer> {
        const channel = await this.channelDB.findId(channelId);

        if (channel === null) {
            throw new Error(IChannelApiModelError.NOT_FOUND);
        }

        if (prefer === 'bundled' || channel.hasLogoData === false) {
            const bundled = await BundledChannelLogo.read(channel);
            if (bundled !== null) {
                return bundled;
            }
            if (channel.hasLogoData === false) {
                throw new Error(IChannelApiModelError.NOT_FOUND);
            }
        }

        try {
            return await this.getReceivedLogo(channelId);
        } catch (err: unknown) {
            const bundled = await BundledChannelLogo.read(channel);
            if (bundled !== null) {
                return bundled;
            }

            throw err;
        }
    }

    private async getReceivedLogo(channelId: apid.ChannelId): Promise<Buffer> {
        const cached = this.logoCache.get(channelId);
        if (cached !== undefined) {
            this.logoCache.delete(channelId);
            if (cached.expiresAt > Date.now()) {
                this.logoCache.set(channelId, cached);
                if (cached.value instanceof Error) {
                    throw cached.value;
                }
                return cached.value;
            }
        }

        const pending = this.logoRequests.get(channelId);
        if (pending !== undefined) {
            return await pending;
        }

        const request = this.fetchLogo(channelId);
        this.logoRequests.set(channelId, request);
        try {
            return await request;
        } finally {
            this.logoRequests.delete(channelId);
        }
    }

    private async fetchLogo(channelId: apid.ChannelId): Promise<Buffer> {
        // hasLogoData が true でもチューナー側がロゴを持っていないことがある
        // (県外地上波のように、受信できていない放送局のロゴは Mirakurun が 404 を返す)。
        // これをサーバエラーとして返すと画面のコンソールがエラーで埋まるため、素直に 404 として扱う
        try {
            const logo = await this.mirakurunClient.getLogoImage(channelId);
            this.rememberLogo(channelId, logo, 6 * 60 * 60 * 1000);
            return logo;
        } catch (err: any) {
            if (err?.response?.status === 404 || err?.status === 404) {
                const error = new Error(IChannelApiModelError.NOT_FOUND);
                this.rememberLogo(channelId, error, 60 * 1000);
                throw error;
            }

            throw err;
        }
    }

    private rememberLogo(channelId: apid.ChannelId, value: Buffer | Error, ttl: number): void {
        this.logoCache.delete(channelId);
        this.logoCache.set(channelId, { value, expiresAt: Date.now() + ttl });
        if (this.logoCache.size > 300) {
            const oldest = this.logoCache.keys().next();
            if (!oldest.done) {
                this.logoCache.delete(oldest.value);
            }
        }
    }
}

export default ChannelApiModel;
