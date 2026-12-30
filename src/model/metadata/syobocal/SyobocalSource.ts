import { getCurrentVersion } from '../../../util/CurrentVersion';
import IMetadataEndpointResolver from '../IMetadataEndpointResolver';
import IProviderHttpClient, { ProviderHttpOption } from '../IProviderHttpClient';
import { assertSyobocalResponse, xmlItems } from './SyobocalXml';

export const SYOBOCAL_ORIGIN_URL = 'https://cal.syoboi.jp/db.php';

export type SyobocalRows = Array<Record<string, string>>;

// json: 番組暦ミラー / proxy: db.php だけを持つ代理 / incomplete: ミラーが取り込み途中 / down: 応答しない
type EndpointState = 'json' | 'proxy' | 'incomplete' | 'down';

type Json = Record<string, any>;

export interface SyobocalStation {
    chId: number;
    networkId: number;
    serviceId: number;
}

/**
 * しょぼいカレンダーのデータの取得元。行は db.php の XML と同じ項目名の文字列で返す。
 *
 * 取得元が番組暦ミラー (`/api/v1/meta.json` を持つ) なら、キャッシュの効く JSON を優先する。
 * JSON に対応する形が無い問い合わせは、ミラーの db.php を使う。
 * ミラーがサーバーエラー・接続失敗・想定外の応答を返したとき、または全件の取り込みが終わって
 * いないときは、本家 (cal.syoboi.jp) に問い合わせる
 */
export default class SyobocalSource {
    private static readonly STATE_TTL_MS = 5 * 60 * 1000;
    // 失敗と取り込み途中は早めに見直す
    private static readonly RETRY_TTL_MS = 60 * 1000;
    // ミラー側のキャッシュが古くても差分を取りこぼさないための重なり
    private static readonly CURSOR_MARGIN_MS = 24 * 60 * 60 * 1000;

    // 本家の 2026-10 の仕様: TitleLookup の TID は 100 件まで、TID=* で取れる項目は下記だけ、
    // Title パラメータによる検索は終了 (https://docs.cal.syoboi.jp/spec/db.php/)
    private static readonly TID_BATCH = 100;
    private static readonly LIST_FIELDS = ['TID', 'Title', 'LastUpdate'];
    // 作品名検索で使う一覧を持ち回る時間
    private static readonly TITLE_LIST_TTL_MS = 6 * 60 * 60 * 1000;
    // 差分の作品がこの件数までなら 1 件ずつ取る。超えたら区分ごとにまとめて取る
    private static readonly SINGLE_TITLE_LIMIT = 100;
    // 直近 4 週間の放送がこれより少ない局は対応表に加えない。放送予定の無い局を対応づけると、
    // 系列のキー局の放送予定で代用できなくなる
    private static readonly MIN_STATION_BROADCASTS = 10;

    private state: { base: string; value: EndpointState; expiresAt: number } | null = null;
    private titleList: { url: string; rows: SyobocalRows; expiresAt: number } | null = null;
    private mirrorTitleList: { root: string; titles: Json[]; expiresAt: number } | null = null;

    constructor(
        private http: IProviderHttpClient,
        private endpoints: IMetadataEndpointResolver,
        private warn: (message: string) => void = () => {},
    ) {}

    /**
     * ProgLookup 相当
     */
    public async programs(params: Record<string, string>, option?: ProviderHttpOption): Promise<SyobocalRows> {
        return await this.lookup('ProgLookup', 'ProgItem', params, option, root =>
            this.programsFromJson(root, params, option),
        );
    }

    /**
     * TitleLookup 相当
     */
    public async titles(params: Record<string, string>, option?: ProviderHttpOption): Promise<SyobocalRows> {
        return await this.lookup('TitleLookup', 'TitleItem', params, option, root =>
            this.titlesFromJson(root, params, option),
        );
    }

    /**
     * 番組暦ミラーが持つ、放送予定のある局の対応。取得元がミラーでなければ null
     */
    public async stations(): Promise<SyobocalStation[] | null> {
        const base = await this.endpoints.resolve('syobocal');
        const root = SyobocalSource.isOrigin(base) ? null : SyobocalSource.mirrorRoot(base);
        if (root === null || (await this.endpointState(base, root)) !== 'json') return null;

        const body = await this.getJson(`${root}/api/v1/stations.json`, 'stations');
        if (body === null) return null;

        return (body.stations as Json[])
            .filter(
                x =>
                    typeof x.ch_id === 'number' &&
                    typeof x.network_id === 'number' &&
                    typeof x.service_id === 'number' &&
                    x.recent_broadcasts >= SyobocalSource.MIN_STATION_BROADCASTS,
            )
            .map(x => ({ chId: x.ch_id, networkId: x.network_id, serviceId: x.service_id }));
    }

    /**
     * しょぼいカレンダー (本家とミラー) への要求は、問い合わせ元を辿れるようにバージョンと配布元を名乗る
     */
    private get(url: string, option?: ProviderHttpOption): ReturnType<IProviderHttpClient['get']> {
        const userAgent = `EPGStation/${getCurrentVersion()} (+https://github.com/stuayu/EPGStation)`;

        return this.http.get(url, { ...option, headers: { ...option?.headers, 'user-agent': userAgent } });
    }

    private async lookup(
        command: string,
        item: string,
        params: Record<string, string>,
        option: ProviderHttpOption | undefined,
        fromJson: (root: string) => Promise<SyobocalRows | null>,
    ): Promise<SyobocalRows> {
        const base = await this.endpoints.resolve('syobocal');
        // 番組暦ミラーの db.php は、本家が終了した作品名検索にも応える
        const xml = async (url: string, opt?: ProviderHttpOption, mirror = false): Promise<SyobocalRows> => {
            const request = async (query: Record<string, string>): Promise<SyobocalRows> => {
                const search = new URLSearchParams({ Command: command, ...query });
                const response = await this.get(`${url}?${search.toString()}`, opt);
                // レート制限などで XML 以外が返った場合や Result/Code のエラーを、正常な「該当なし」と区別する
                assertSyobocalResponse(response.text, `${command}Response`);

                return xmlItems(response.text, item);
            };
            if (command !== 'TitleLookup') return await request(params);
            if (typeof params.Title !== 'undefined' && mirror === false) {
                return await this.searchTitles(url, params.Title, request);
            }
            const fields = (params.Fields ?? '').split(',');
            const listOnly = fields.every(x => SyobocalSource.LIST_FIELDS.includes(x));

            return params.TID === '*' && listOnly === false
                ? await this.allTitles(params, request)
                : await request(params);
        };
        if (SyobocalSource.isOrigin(base)) return await xml(base, option);

        const root = SyobocalSource.mirrorRoot(base);
        const state = root === null ? 'proxy' : await this.endpointState(base, root);
        if (state === 'json' || state === 'proxy') {
            try {
                const rows = state === 'json' ? await fromJson(root as string) : null;

                return rows ?? (await xml(base, { ...option, attempts: 1 }, state === 'json'));
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                this.warn(`syobocal: ${base} failed, falling back to ${SYOBOCAL_ORIGIN_URL}: ${message}`);
                this.remember(base, 'down');
            }
        }

        return await xml(SYOBOCAL_ORIGIN_URL, option);
    }

    /**
     * 全作品の詳細。一覧 (差分指定があれば更新分だけ) を取り、100 件ずつ詳細を引く
     */
    private async allTitles(
        params: Record<string, string>,
        request: (query: Record<string, string>) => Promise<SyobocalRows>,
    ): Promise<SyobocalRows> {
        const list: Record<string, string> = { TID: '*', Fields: SyobocalSource.LIST_FIELDS.join(',') };
        if (typeof params.LastUpdate !== 'undefined') list.LastUpdate = params.LastUpdate;
        const tids = (await request(list)).map(x => x.TID).filter(x => /^\d+$/u.test(x ?? ''));

        const rows: SyobocalRows = [];
        for (let i = 0; i < tids.length; i += SyobocalSource.TID_BATCH) {
            const query: Record<string, string> = { TID: tids.slice(i, i + SyobocalSource.TID_BATCH).join(',') };
            if (typeof params.Fields !== 'undefined') query.Fields = params.Fields;
            rows.push(...(await request(query)));
        }

        return rows;
    }

    /**
     * 作品名の部分一致。検索 API が無いので一覧から探し、当たった作品だけ詳細を引く
     */
    private async searchTitles(
        url: string,
        title: string,
        request: (query: Record<string, string>) => Promise<SyobocalRows>,
    ): Promise<SyobocalRows> {
        const wanted = SyobocalSource.searchKey(title);
        if (wanted === '') return [];

        if (this.titleList === null || this.titleList.url !== url || this.titleList.expiresAt <= Date.now()) {
            const rows = await request({ TID: '*', Fields: SyobocalSource.LIST_FIELDS.join(',') });
            this.titleList = { url, rows, expiresAt: Date.now() + SyobocalSource.TITLE_LIST_TTL_MS };
        }
        // 短い作品名ほど検索語に近いので、上限で切るときに残す
        const tids = this.titleList.rows
            .filter(x => SyobocalSource.searchKey(x.Title ?? '').includes(wanted))
            .sort((a, b) => a.Title.length - b.Title.length)
            .slice(0, SyobocalSource.TID_BATCH)
            .map(x => x.TID);
        if (tids.length === 0) return [];

        return await request({ TID: tids.join(','), Fields: 'TID,Title,ShortTitle,TitleYomi,FirstYear' });
    }

    private static searchKey(value: string): string {
        return value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
    }

    private async endpointState(base: string, root: string): Promise<EndpointState> {
        if (this.state !== null && this.state.base === base && this.state.expiresAt > Date.now()) {
            return this.state.value;
        }

        let value: EndpointState;
        try {
            const response = await this.get(`${root}/api/v1/meta.json`, { attempts: 1 });
            const done = SyobocalSource.parse(response.text)?.full_sync_done;
            value = done === true ? 'json' : done === false ? 'incomplete' : 'proxy';
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.warn(`syobocal: ${base} is unavailable, using ${SYOBOCAL_ORIGIN_URL}: ${message}`);
            value = 'down';
        }
        this.remember(base, value);

        return value;
    }

    private remember(base: string, value: EndpointState): void {
        const ttl =
            value === 'down' || value === 'incomplete' ? SyobocalSource.RETRY_TTL_MS : SyobocalSource.STATE_TTL_MS;
        this.state = { base, value, expiresAt: Date.now() + ttl };
    }

    /**
     * JSON で答えられない問い合わせは null
     */
    private async programsFromJson(
        root: string,
        params: Record<string, string>,
        option?: ProviderHttpOption,
    ): Promise<SyobocalRows | null> {
        const { ChID, TID, Range } = params;
        const range = typeof Range === 'string' ? SyobocalSource.parseRange(Range) : null;
        if (typeof Range === 'string' && range === null) return null;

        let path: string;
        if (/^\d+$/u.test(TID ?? '')) {
            path = `titles/${TID}/programs.json`;
        } else if (typeof TID === 'undefined' && /^\d+$/u.test(ChID ?? '') && range?.day) {
            path = `channels/${ChID}/days/${range.day}.json`;
        } else {
            return null;
        }

        const body = await this.getJson(`${root}/api/v1/${path}`, 'programs', option);
        if (body === null) return [];

        return (body.programs as Json[])
            .filter(x => typeof ChID === 'undefined' || String(x.ch_id) === ChID)
            .filter(x => range === null || (Date.parse(x.start) < range.to && Date.parse(x.end) > range.from))
            .map(x =>
                SyobocalSource.row({
                    PID: x.pid,
                    TID: x.tid,
                    ChID: x.ch_id,
                    StTime: x.start,
                    EdTime: x.end,
                    Count: x.count,
                    SubTitle: x.subtitle,
                    ProgComment: x.comment,
                    Flag: x.flag,
                    Revision: x.revision,
                    LastUpdate: SyobocalSource.dateTime(x.last_update),
                }),
            );
    }

    private async titlesFromJson(
        root: string,
        params: Record<string, string>,
        option?: ProviderHttpOption,
    ): Promise<SyobocalRows | null> {
        const { TID, Title, LastUpdate } = params;
        if (typeof Title !== 'undefined') return await this.searchTitlesFromJson(root, Title, option);
        if (TID === '*') return await this.allTitlesFromJson(root, LastUpdate, option);
        if (/^\d+$/u.test(TID ?? '') === false) return null;

        const body = await this.getJson(`${root}/api/v1/titles/${TID}.json`, 'title', option);

        return body === null ? [] : [SyobocalSource.titleRow(body)];
    }

    /**
     * 作品の一覧を手元で絞り込む。一覧に略称などが無い古いミラーでは null (db.php を使う)
     */
    private async searchTitlesFromJson(
        root: string,
        title: string,
        option?: ProviderHttpOption,
    ): Promise<SyobocalRows | null> {
        const wanted = SyobocalSource.searchKey(title);
        if (wanted === '') return [];

        if (
            this.mirrorTitleList === null ||
            this.mirrorTitleList.root !== root ||
            this.mirrorTitleList.expiresAt <= Date.now()
        ) {
            const titles = await this.getTitleList(root, option);
            if (titles.length > 0 && typeof titles[0].short_title !== 'string') return null;
            this.mirrorTitleList = { root, titles, expiresAt: Date.now() + SyobocalSource.TITLE_LIST_TTL_MS };
        }

        const matches = (value: unknown): boolean =>
            typeof value === 'string' && SyobocalSource.searchKey(value).includes(wanted);

        return (
            this.mirrorTitleList.titles
                .filter(x => matches(x.title) || matches(x.short_title))
                // 短い作品名ほど検索語に近いので、上限で切るときに残す
                .sort((a, b) => String(a.title).length - String(b.title).length)
                .slice(0, SyobocalSource.TID_BATCH)
                .map(x =>
                    SyobocalSource.row({
                        TID: x.tid,
                        Title: x.title,
                        ShortTitle: x.short_title,
                        TitleYomi: x.yomi,
                        FirstYear: x.first_year,
                    }),
                )
        );
    }

    private async getTitleList(root: string, option?: ProviderHttpOption): Promise<Json[]> {
        const body = await this.getJson(`${root}/api/v1/titles.json`, 'titles', option);
        if (body === null) throw new Error('SyobocalMirrorNotFound: titles.json');

        return body.titles as Json[];
    }

    /**
     * 差分の指定があり、変わった作品が少なければ 1 件ずつ取る。
     * それ以外は 500 件ごとの区分で取る
     */
    private async allTitlesFromJson(
        root: string,
        lastUpdate: string | undefined,
        option?: ProviderHttpOption,
    ): Promise<SyobocalRows | null> {
        let since: number | null = null;
        if (typeof lastUpdate === 'string') {
            const cursor = SyobocalSource.compactDate(lastUpdate.replace(/-$/u, ''));
            if (cursor === null) return null;
            since = cursor - SyobocalSource.CURSOR_MARGIN_MS;
        }
        const updated = (value: unknown): boolean =>
            since === null || (typeof value === 'string' && Date.parse(value) >= since);

        if (since !== null) {
            const changed = (await this.getTitleList(root, option)).filter(x => updated(x.last_update));
            if (changed.length <= SyobocalSource.SINGLE_TITLE_LIMIT) {
                const single: SyobocalRows = [];
                for (const { tid } of changed) {
                    const body = await this.getJson(`${root}/api/v1/titles/${Number(tid)}.json`, 'title', option);
                    // 一覧の取得後に消えた作品は飛ばす
                    if (body !== null) single.push(SyobocalSource.titleRow(body));
                }

                return single;
            }
        }

        const index = await this.getJson(`${root}/api/v1/titles/chunks.json`, 'chunks', option);
        if (index === null) throw new Error('SyobocalMirrorNotFound: titles/chunks.json');

        const rows: SyobocalRows = [];
        for (const chunk of (index.chunks as Json[]).filter(x => updated(x.last_update))) {
            const url = `${root}/api/v1/titles/chunks/${Number(chunk.chunk)}/details.json`;
            const body = await this.getJson(url, 'titles', option);
            if (body === null) throw new Error(`SyobocalMirrorNotFound: ${url}`);
            for (const title of body.titles as Json[]) {
                if (updated(title.last_update)) rows.push(SyobocalSource.titleRow(title));
            }
        }

        return rows;
    }

    /**
     * 404 は「該当なし」として null。それ以外の失敗と想定外の形は例外にする
     * @param key: 'title' 以外は配列で持つ項目名
     */
    private async getJson(url: string, key: string, option?: ProviderHttpOption): Promise<Json | null> {
        const response = await this.get(url, { ...option, attempts: 1 });
        if (response.status === 404) return null;
        if (typeof response.status === 'number' && response.status !== 200) {
            throw new Error(`ProviderHttpStatus:${response.status}`);
        }
        const body = SyobocalSource.parse(response.text);
        const valid = key === 'title' ? typeof body?.tid === 'number' : Array.isArray(body?.[key]);
        if (body === null || valid === false) throw new Error(`SyobocalInvalidResponse: ${url}`);

        return body;
    }

    private static titleRow(x: Json): Record<string, string> {
        const subtitles = Array.isArray(x.subtitles)
            ? (x.subtitles as Json[]).map(s => `*${s.count}*${s.subtitle}`).join('\n')
            : '';

        return SyobocalSource.row({
            TID: x.tid,
            Title: x.title,
            ShortTitle: x.short_title,
            TitleYomi: x.yomi,
            TitleEN: x.en,
            Keywords: x.keywords,
            Cat: x.category,
            FirstYear: x.first_year,
            FirstMonth: x.first_month,
            Comment: x.comment,
            SubTitles: subtitles,
            LastUpdate: SyobocalSource.dateTime(x.last_update),
        });
    }

    private static row(values: Record<string, unknown>): Record<string, string> {
        const result: Record<string, string> = {};
        for (const [key, value] of Object.entries(values)) {
            if (value === null || typeof value === 'undefined') continue;
            result[key] = String(value).replace(/\r\n?/gu, '\n').trim();
        }

        return result;
    }

    private static parse(text: string): Json | null {
        try {
            const value: unknown = JSON.parse(text);

            return typeof value === 'object' && value !== null ? (value as Json) : null;
        } catch {
            return null;
        }
    }

    // "2026-12-24T08:00:00+09:00" を db.php の "2026-12-24 08:00:00" にする
    private static dateTime(value: unknown): string | null {
        return typeof value === 'string' ? value.slice(0, 19).replace('T', ' ') : null;
    }

    // "YYYYMMDD_HHMMSS" (JST)
    private static compactDate(value: string): number | null {
        const m = value.match(/^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})$/u);
        if (m === null) return null;
        const time = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+09:00`);

        return Number.isFinite(time) ? time : null;
    }

    /**
     * day は、範囲がちょうど放送日 1 日分 (5 時から翌 5 時) のときの日付
     */
    private static parseRange(value: string): { from: number; to: number; day: string | null } | null {
        const [a, b] = value.split('-');
        const from = SyobocalSource.compactDate(a ?? '');
        const to = SyobocalSource.compactDate(b ?? '');
        if (from === null || to === null) return null;
        const wholeDay = a.endsWith('_050000') && to - from === 24 * 60 * 60 * 1000;

        return { from, to, day: wholeDay ? `${a.slice(0, 4)}-${a.slice(4, 6)}-${a.slice(6, 8)}` : null };
    }

    private static isOrigin(base: string): boolean {
        try {
            return new URL(base).hostname === 'cal.syoboi.jp';
        } catch {
            return false;
        }
    }

    private static mirrorRoot(base: string): string | null {
        const matched = base.match(/^(https?:\/\/[^?#]+?)\/db(?:\.php)?$/u);

        return matched === null ? null : matched[1];
    }
}
