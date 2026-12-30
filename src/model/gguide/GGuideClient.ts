import axios from 'axios';
import { createHash } from 'crypto';
import type IConfigFile from '../IConfigFile';
import { createGuideSkips, parseChannels, parseDetail, parseListings } from './GGuideParser';
import type { GuideChannel, GuideListing, GuideSkips } from './GGuideParser';
import type IChannelTypeIndex from '../db/IChannelTypeHash';

export type GuideConfig = NonNullable<IConfigFile['gGuide']>;
export interface GuideSnapshot {
    updatedAt: number;
    channels: GuideChannel[];
    listings: GuideListing[];
    modified: Record<string, string>;
}

interface Session {
    expires: number;
    headers: Record<string, string>;
    base: string;
}

export function getHex(value: string): Buffer {
    if (!/^(?:[a-f0-9]{2})+$/i.test(value)) throw new Error('InvalidHex');
    return Buffer.from(value, 'hex');
}

export function guideKey(seed: string, userKeySeed: string): string {
    return createHash('sha1')
        .update(getHex(seed + userKeySeed))
        .digest('hex');
}

export function guideDate(now: number): string {
    return new Date(now + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
}

function endpoint(value: string): string {
    const url = new URL(value);
    const local = url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname);
    if ((!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
        throw new Error('InvalidEndpoint');
    }
    return url.href.replace(/\/$/, '');
}

const agent = { 'User-Agent': 'Katana/310.102.1' };
const http = axios.create({
    timeout: 8000,
    maxRedirects: 0,
    maxContentLength: 16 * 1024 * 1024,
    headers: agent,
    validateStatus: status => status === 200,
});

export default class GGuideClient {
    private session?: Session;
    private pending?: Promise<Session>;
    private userId?: string;
    private endpoints?: { base: string; rovi: string };

    constructor(private readonly config: GuideConfig) {}

    private async resolveEndpoints() {
        if (this.endpoints) return this.endpoints;
        let { globeSTBAPIBaseURL: base, roviAPIBaseURL: rovi } = this.config;
        if (!base || !rovi) {
            const { data } = await http.get('https://stb.socketsapi.com/config/initRemotePlus');
            // 自動検出によって認証ヘッダの送信先を別ホストへ変更させない。
            if (!base && endpoint(data.globeSTBAPIBaseURL) === 'https://stb.socketsapi.com')
                base = 'https://stb.socketsapi.com';
            if (!rovi && endpoint(data.roviAPIBaseURL) === 'https://ktn.g-guide.jp') rovi = 'https://ktn.g-guide.jp';
        }
        if (!base || !rovi) throw new Error('InvalidEndpoint');
        this.endpoints = { base: endpoint(base), rovi: endpoint(rovi) };
        return this.endpoints;
    }

    private async authenticate(): Promise<Session> {
        const key = this.config.userKeySeed;
        if (!key || !/^[a-f0-9]{40}$/i.test(key)) throw new Error('MissingCredentials');
        const { base, rovi } = await this.resolveEndpoints();
        const userId = this.config.userId || this.userId || (await http.get(rovi + '/katana/getid')).data.userId;
        if (typeof userId !== 'string' || !userId) throw new Error('InvalidUserId');
        this.userId = userId;
        const headers = { 'X-KTN-USER-ID': userId };
        const { data } = await http.get(rovi + '/katana/getseed', { headers });
        const date = String(data.expires);
        if (
            !/^\d{14}$/.test(date) ||
            typeof data.vcode !== 'string' ||
            !data.vcode ||
            typeof data.seed !== 'string' ||
            !data.seed
        )
            throw new Error('InvalidSeed');
        const expires = Date.parse(date.replace(/(....)(..)(..)(..)(..)(..)/, '$1-$2-$3T$4:$5:$6+09:00'));
        if (!(expires > Date.now())) throw new Error('ExpiredSeed');
        this.session = {
            base,
            expires,
            headers: { ...headers, 'X-KTN-VCODE': data.vcode, 'X-KTN-KEY': guideKey(data.seed, key) },
        };
        return this.session;
    }

    private async request(path: string, params: Record<string, string>, modified?: string) {
        for (let attempt = 0; attempt < 2; attempt++) {
            if (!this.session || this.session.expires <= Date.now()) {
                this.pending ??= this.authenticate().finally(() => {
                    this.pending = undefined;
                });
                await this.pending;
            }
            const session = this.session!;
            const response = await http.get(session.base + '/epg/' + path, {
                params,
                headers: { ...session.headers, ...(modified ? { 'If-Modified-Since': modified } : {}) },
                validateStatus: status =>
                    status === 200 || (status === 304 && !!modified) || status === 401 || status === 403,
            });
            if (response.status !== 401 && response.status !== 403) return response;
            if (this.session === session) this.session = undefined;
        }
        throw new Error('AuthenticationFailed');
    }

    public async fetch(
        index: IChannelTypeIndex,
        previous?: GuideSnapshot,
        now = Date.now(),
        skips: GuideSkips = createGuideSkips(),
    ): Promise<GuideSnapshot> {
        const types = [...new Set(this.config.types ?? ['otd', 'bsd', 'cs1', 'cs2', 'b4k'])];
        if (
            !types.length ||
            types.some(type => !['otd', 'bsd', 'cs1', 'cs2', 'b4k', 'cmc', 'jcn'].includes(type)) ||
            (types.includes('cmc') && !this.config.operator)
        )
            throw new Error('InvalidTypes');
        const modified: Record<string, string> = {};
        const channels = new Map<string, GuideChannel>();
        for (const type of types) {
            const params: Record<string, string> = { type: type.toUpperCase() };
            if (type === 'cmc') params.operator = this.config.operator!;
            const response = await this.request('channelList', params, previous?.modified[type]);
            const list =
                response.status === 304
                    ? previous!.channels.filter(c => c.type === type)
                    : parseChannels(response.data, type, skips);
            if (!list.length) throw new Error('EmptyChannelList');
            modified[type] =
                response.status === 304
                    ? previous!.modified[type]
                    : response.headers['last-modified'] || new Date(now).toUTCString();
            for (const channel of list) {
                const known = channels.get(channel.gcn);
                if (known && (known.serviceId !== channel.serviceId || known.networkId !== channel.networkId)) {
                    // 同じ GCN が別のサービスを指す行は後着を採用しない
                    skips.channels++;
                    continue;
                }
                if (!known) channels.set(channel.gcn, channel);
                else if (known.type !== type) {
                    // 重複する種別は完全な応答を復元できないため次回再取得する。
                    delete modified[type];
                }
            }
        }
        const gcns = [...channels.values()].filter(c => index[c.networkId]?.[c.serviceId]).map(c => c.gcn);
        const listings: GuideListing[] = [];
        // URL 長と応答サイズを抑える。日付はリクエスト開始時の日本時間で固定する。
        for (let i = 0; i < gcns.length; i += 20) {
            const batch = gcns.slice(i, i + 20);
            const response = await this.request('searchListing', {
                date: guideDate(now),
                gcn: batch.join(','),
                fmt: 'json',
            });
            listings.push(...parseListings(response.data, batch, skips));
        }
        // 1 件も読めず欠落だけがある応答は形式の変化とみなし、前回のキャッシュを残す
        if (!listings.length && (skips.listings || skips.stations.length)) throw new Error('InvalidListing');
        // 日付が変わった直後の前日開始の放送中番組と、今回欠けた局の番組は前回分を残す。
        if (previous) {
            const missing = new Set(skips.stations);
            listings.push(
                ...previous.listings.filter(
                    row =>
                        now < row.endAt &&
                        channels.has(row.gcn) &&
                        (missing.has(row.gcn) || (row.startAt < now && guideDate(row.startAt) !== guideDate(now))),
                ),
            );
        }
        return { updatedAt: now, channels: [...channels.values()], modified, listings };
    }

    public async detail(gcn: string, type: string, eid: string, skips?: GuideSkips) {
        const response = await this.request('markupTalent', { gcn, type: type.toUpperCase(), eid, ct: 'kddi' });
        return parseDetail(response.data, skips);
    }
}
