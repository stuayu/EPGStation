import axios from 'axios';
import { inject, injectable } from 'inversify';
import { EdcbRecInfo, EdcbReserve, parseEdcbRecInfos, parseEdcbReserves } from '../../../util/EdcbXml';
import IConfiguration from '../../IConfiguration';
import IEdcbClient from './IEdcbClient';

/** EDCB への 1 リクエストのタイムアウト (ms) */
const EDCB_REQUEST_TIMEOUT_MS = 30_000;
/** EDCB 応答のサイズ上限 (64MiB) */
const EDCB_MAX_CONTENT_LENGTH = 64 * 1024 * 1024;
/** EnumRecInfo の 1 ページあたりの件数 */
const EDCB_REC_INFO_PAGE_COUNT = 500;

export const EDCB_NOT_CONFIGURED = 'EdcbIsNotConfigured';
export const EDCB_URL_INVALID = 'EdcbUrlIsInvalid';
export const EDCB_REQUEST_FAILED = 'EdcbRequestFailed';
export const EDCB_PAGINATION_INCOMPLETE = 'EdcbRecInfoPaginationIncomplete';

/**
 * axios エラーから応答への出し用の短い理由を取り出す。
 * HTTP ステータス > エラーコード (タイムアウト等) > メッセージの順で使う。
 * @param err: unknown axios が投げたエラー
 * @return string 理由
 */
function describeAxiosError(err: unknown): string {
    if (err !== null && typeof err === 'object') {
        const response = (err as { response?: { status?: unknown } }).response;
        if (response !== undefined && typeof response.status === 'number') {
            return `HTTP ${response.status}`;
        }
        const code = (err as { code?: unknown }).code;
        if (typeof code === 'string' && code !== '') {
            return code;
        }
    }

    return err instanceof Error ? err.message : String(err);
}

/**
 * EDCB WebAPI への読み取り専用クライアント。
 * GET だけを使う (POST はしない)。設定の edcb.url は実行のたびに読み直す
 * (config はホットリロードされるため)。
 */
@injectable()
export default class EdcbClient implements IEdcbClient {
    private configuration: IConfiguration;

    constructor(@inject('IConfiguration') configuration: IConfiguration) {
        this.configuration = configuration;
    }

    /**
     * 設定からベース URL を解決する。未設定は EdcbIsNotConfigured、
     * http/https 以外・パース不能は EdcbUrlIsInvalid を投げる。
     * @return string 末尾スラッシュを除いたベース URL
     * @throws Error
     */
    private resolveBaseUrl(): string {
        const raw = this.configuration.getConfig().edcb?.url;
        if (typeof raw !== 'string' || raw.trim() === '') {
            throw new Error(EDCB_NOT_CONFIGURED);
        }

        const trimmed = raw.trim();
        let parsed: URL;
        try {
            parsed = new URL(trimmed);
        } catch (_err) {
            throw new Error(EDCB_URL_INVALID);
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error(EDCB_URL_INVALID);
        }

        return trimmed.replace(/\/+$/u, '');
    }

    /**
     * EDCB へ GET を 1 回発行して応答 XML 文字列を返す。
     * タイムアウト 30 秒・応答上限 64MiB・リダイレクトは追わない (maxRedirects: 0)。
     * @param pathAndQuery: string ベース URL からの相対パスとクエリ
     * @return Promise<string> 応答本文 (UTF-8)
     * @throws Error EdcbRequestFailed: ... (通信失敗・2xx 以外)
     */
    private async getXml(pathAndQuery: string): Promise<string> {
        const baseUrl = this.resolveBaseUrl();

        let response;
        try {
            response = await axios.get(`${baseUrl}${pathAndQuery}`, {
                timeout: EDCB_REQUEST_TIMEOUT_MS,
                maxRedirects: 0,
                responseType: 'arraybuffer',
                maxContentLength: EDCB_MAX_CONTENT_LENGTH,
            });
        } catch (err: unknown) {
            throw new Error(`${EDCB_REQUEST_FAILED}: ${describeAxiosError(err)}`);
        }

        return Buffer.from(response.data).toString('utf-8');
    }

    /**
     * 予約リスト (/api/EnumReserveInfo) を取得してパースする
     * @return Promise<EdcbReserve[]>
     */
    public async getReserveInfos(): Promise<EdcbReserve[]> {
        const xml = await this.getXml('/api/EnumReserveInfo');

        return parseEdcbReserves(xml).items;
    }

    /**
     * 録画情報 (/api/EnumRecInfo?index=N&count=500) を total まで繰り返して
     * 全件取得し、パースして返す。ページが空のまま total に届かなければ
     * EdcbRecInfoPaginationIncomplete を投げる (途中打ち切りを 0 件と誤魔化さない)。
     * @return Promise<EdcbRecInfo[]>
     */
    public async getRecInfos(): Promise<EdcbRecInfo[]> {
        const items: EdcbRecInfo[] = [];
        let index = 0;
        for (;;) {
            const xml = await this.getXml(`/api/EnumRecInfo?index=${index}&count=${EDCB_REC_INFO_PAGE_COUNT}`);
            const page = parseEdcbRecInfos(xml);
            items.push(...page.items);
            if (items.length >= page.total) {
                return items;
            }
            if (page.items.length === 0) {
                throw new Error(EDCB_PAGINATION_INCOMPLETE);
            }
            index += page.items.length;
        }
    }
}
