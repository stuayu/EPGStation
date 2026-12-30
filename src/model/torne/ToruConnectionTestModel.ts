import { inject, injectable } from 'inversify';
import IConfiguration from '../IConfiguration';
import ISecretCrypto from '../security/ISecretCrypto';
import { ITorneClient, TorneClientOptions, TorneCredentials } from './ITorneClient';
import IToruConnectionTestModel, { ToruConnectionTestResult } from './IToruConnectionTestModel';
import TorneClient, { TorneRequestFailure, TorneRequestFailureKind } from './TorneClient';
import ToruCountParser from './ToruCountParser';
import { getJstDayStart } from './ToruCountModel';
import { resolveTorneCredentialValue, TORNE_CREDENTIAL_KEYS } from './TorneEnvironment';

/** 試行の最小間隔 (ミリ秒)。15 分の手動更新制限とは別に、連続した試行だけを抑える */
export const TORU_CONNECTION_TEST_MIN_INTERVAL_MS = 60_000;
// 既存の更新と同じ地域。接続の確認だけに使うため 1 日分だけ取る
const TEST_REGION_ID = 23;
const TEST_TIMEOUT_MS = 10_000;
// 伏せ字の値。AppSettingApiModel.CONFIG_SECRET_PLACEHOLDER と同じ値で、画面が送り返す値を指す
const MASKED_VALUE = '********';

export type ClientFactory = (options: TorneClientOptions) => ITorneClient;

@injectable()
export default class ToruConnectionTestModel implements IToruConnectionTestModel {
    private lastStartedAt: number | null = null;
    private running = false;
    // テストでは偽のクライアントに差し替える。本番は実際の TorneClient を作る
    public clientFactory: ClientFactory = options => new TorneClient(options);

    public constructor(
        @inject('IConfiguration') private readonly configuration: IConfiguration,
        @inject('ISecretCrypto') private readonly crypto: ISecretCrypto,
    ) {}

    public async test(input: unknown): Promise<ToruConnectionTestResult> {
        const now = Date.now();
        if (
            this.running ||
            (this.lastStartedAt !== null && now - this.lastStartedAt < TORU_CONNECTION_TEST_MIN_INTERVAL_MS)
        ) {
            throw new Error('ToruConnectionTestRateLimited');
        }
        this.lastStartedAt = now;
        this.running = true;
        try {
            const credentials = this.resolveCredentials(input);
            if (credentials === null) throw new Error('ToruConnectionTestCredentialsMissing');
            return await this.attempt(credentials);
        } finally {
            this.running = false;
        }
    }

    /**
     * 入力値を項目ごとに解決する。
     * - 文字列の入力はそのまま使う (空文字は未入力として扱う)
     * - 未送信・伏せ字は保存済みの実効値で補う
     * 1 項目でも空なら null
     */
    private resolveCredentials(input: unknown): TorneCredentials | null {
        const body: Record<string, unknown> =
            typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
        const resolved: Partial<TorneCredentials> = {};
        for (const key of TORNE_CREDENTIAL_KEYS) {
            const raw = body[key];
            let value: string;
            if (raw === undefined || raw === MASKED_VALUE) {
                value = this.savedValue(key);
            } else if (typeof raw === 'string') {
                value = raw;
            } else {
                value = '';
            }
            if (value.trim().length === 0) return null;
            resolved[key] = value;
        }
        return resolved as TorneCredentials;
    }

    private savedValue(key: (typeof TORNE_CREDENTIAL_KEYS)[number]): string {
        try {
            return resolveTorneCredentialValue(key, process.env, this.configuration.getConfig().torne, this.crypto);
        } catch {
            // 復号できない保存値は未設定として扱う (値そのものは出さない)
            return '';
        }
    }

    private async attempt(credentials: TorneCredentials): Promise<ToruConnectionTestResult> {
        const client = this.clientFactory({ credentials, timeoutMs: TEST_TIMEOUT_MS });
        let payload: Buffer;
        try {
            payload = await client.fetchRegion(TEST_REGION_ID, getJstDayStart(new Date()), 1);
        } catch (error) {
            return failureResult(error instanceof TorneRequestFailure ? error.kind : 'connection');
        }
        try {
            new ToruCountParser().parse(payload);
        } catch {
            return { result: 'network_failed', reason: 'invalid_response' };
        }
        return { result: 'success', reason: 'ok' };
    }
}

function failureResult(kind: TorneRequestFailureKind): ToruConnectionTestResult {
    switch (kind) {
        case 'auth':
            return { result: 'auth_failed', reason: 'credentials_rejected' };
        case 'timeout':
            return { result: 'network_failed', reason: 'timeout' };
        case 'http':
            return { result: 'network_failed', reason: 'http_error' };
        default:
            return { result: 'network_failed', reason: 'connection_failed' };
    }
}
