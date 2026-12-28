import axios from 'axios';
import { URLSearchParams } from 'node:url';
import { injectable } from 'inversify';
import { ITorneClient, TorneClientOptions, TorneCredentials } from './ITorneClient';

const TORNE_ENDPOINT = 'https://syn.so-net.ne.jp/sen';
const REQUIRED_CREDENTIALS: readonly (keyof TorneCredentials)[] = [
    'username',
    'password',
    'mobileIdAuth',
    'userId',
    'deviceId',
    'version',
];

/**
 * Derived from KonomiTV server/app/utils/TorneClient.py at 0a302598fd92169c5b43fa7a5eda53c145f8e16b.
 * Copyright (c) 2021-2026 tsukumi. Licensed under the MIT License.
 * Authentication values are accepted only from administrator-provided configuration.
 */
@injectable()
export default class TorneClient implements ITorneClient {
    private readonly options: TorneClientOptions;

    public constructor(options: TorneClientOptions) {
        const credentials = options?.credentials;
        if (
            credentials === undefined ||
            REQUIRED_CREDENTIALS.some(key => typeof credentials[key] !== 'string' || credentials[key].length === 0)
        ) {
            throw new Error('Administrator-provided Torne credentials are required');
        }
        this.options = options;
    }

    /**
     * 地域指定でトル数応答を取得する。
     * @param regionId 地域識別子
     * @param startDate 集計開始日時
     * @param durationDays 取得日数
     * @return 生バイナリ応答
     */
    public async fetchRegion(regionId: number, startDate: Date, durationDays: number): Promise<Buffer> {
        const c = this.options.credentials;
        const form = new URLSearchParams({
            op: 'opGetToruCount',
            userid: c.userId,
            deviceid: c.deviceId,
            version: c.version,
            regionid: String(regionId),
            startdate: formatTorneDate(startDate),
            duration: String(durationDays),
        });
        let response;
        try {
            response = await axios.post(TORNE_ENDPOINT, form.toString(), {
                timeout: this.options.timeoutMs ?? 10_000,
                // The custom mobileIdAuth header is not part of follow-redirects' default
                // sensitive-header list. Never forward Torne credentials to a redirect host.
                maxRedirects: 0,
                responseType: 'arraybuffer',
                auth: { username: c.username, password: c.password },
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'User-Agent': 'torne 150 (Android)',
                    mobileIdAuth: c.mobileIdAuth,
                },
                maxContentLength: 64 * 1024 * 1024,
                maxBodyLength: 1024 * 1024,
            });
        } catch (error) {
            // Axios errors can retain request headers and form bodies. Do not let credentials escape via logs.
            // 種類だけを渡し、応答本文・ヘッダー・例外の文面は含めない。
            throw new TorneRequestFailure(classifyTorneRequestFailure(error));
        }
        return Buffer.from(response.data);
    }
}

/** Torne への要求が失敗した理由の種類。文面や応答本文は持たない */
export type TorneRequestFailureKind = 'auth' | 'timeout' | 'connection' | 'http';

export class TorneRequestFailure extends Error {
    public constructor(public readonly kind: TorneRequestFailureKind) {
        super('Torne count request failed');
        this.name = 'TorneRequestFailure';
    }
}

/**
 * 通信失敗の種類を決める。401 / 403 は認証の拒否、ほかの HTTP 応答は http、
 * 時間切れは timeout、それ以外 (接続不能など) は connection。
 * @param error axios などが投げた例外
 * @return 失敗の種類
 */
export function classifyTorneRequestFailure(error: unknown): TorneRequestFailureKind {
    if (!axios.isAxiosError(error)) return 'connection';
    const status = error.response?.status;
    if (status === 401 || status === 403) return 'auth';
    if (typeof status === 'number') return 'http';
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') return 'timeout';
    return 'connection';
}

function formatTorneDate(date: Date): string {
    const shifted = new Date(date.getTime() + 9 * 60 * 60 * 1000);
    const pad = (value: number): string => String(value).padStart(2, '0');
    const datePart = `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
    const timePart = `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`;
    return `${datePart}T${timePart}+0900`;
}
