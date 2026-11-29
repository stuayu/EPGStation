import { DEFAULT_BACKEND_ID } from './IBackendProvider';

/** config.backends の 1 件を検証・既定値補完した結果 */
export interface BackendConfigDescriptor {
    id: string;
    name: string;
    kind: 'mirakurun' | 'mirakc';
    url: string;
    apiPath: string | undefined;
    priority: number;
    useForLive: boolean;
    useForRecording: boolean;
    channels: number[] | null;
    maxConcurrent: number | null;
    enabled: boolean;
}

/** 検証結果。不正な項目は backends に入らず、errors に理由が入る */
export interface BackendConfigResolution {
    backends: BackendConfigDescriptor[];
    errors: string[];
}

/**
 * config.backends (配列) を検証し、既定値を補完する純粋関数群。
 * 既定の Mirakurun (mirakurunPath) はここでは扱わない (IBackendRegistry が常に先頭に持つ)。
 */
export default class BackendConfigResolver {
    /** priority を省略したときの値 (default の 0 より後ろに並ぶ) */
    public static readonly DEFAULT_PRIORITY = 10;
    private static readonly ID_PATTERN = /^[A-Za-z0-9-]+$/;

    /**
     * config.backends の値を検証する
     * @param value: unknown config.backends の値 (未設定なら undefined)
     * @return BackendConfigResolution
     */
    public static resolve(value: unknown): BackendConfigResolution {
        const result: BackendConfigResolution = { backends: [], errors: [] };
        if (value === undefined || value === null) return result;
        if (!Array.isArray(value)) {
            result.errors.push('backends は配列で指定する');

            return result;
        }

        const seen = new Set<string>();
        value.forEach((raw: unknown, index: number) => {
            const label = `backends[${index}]`;
            const errors: string[] = [];
            if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
                result.errors.push(`${label}: オブジェクトで指定する`);

                return;
            }
            const item = raw as Record<string, unknown>;

            const id = item.id;
            if (typeof id !== 'string' || !BackendConfigResolver.ID_PATTERN.test(id)) {
                errors.push('id は英数字とハイフンのみで指定する');
            } else if (id === DEFAULT_BACKEND_ID) {
                errors.push(`id に ${DEFAULT_BACKEND_ID} は使えない (既定の Mirakurun 用に予約)`);
            } else if (seen.has(id)) {
                errors.push(`id ${id} が重複している`);
            }

            const kind = item.kind;
            if (kind !== 'mirakurun' && kind !== 'mirakc') errors.push('kind は mirakurun か mirakc');

            const url = item.url;
            if (typeof url !== 'string' || !BackendConfigResolver.isValidEndpoint(url)) {
                errors.push('url は http(s)、http+unix、named pipe のいずれかで指定する');
            }

            const apiPath = item.apiPath;
            if (apiPath !== undefined && (typeof apiPath !== 'string' || !apiPath.startsWith('/'))) {
                errors.push('apiPath は / で始まる文字列にする');
            }

            const priority = item.priority ?? BackendConfigResolver.DEFAULT_PRIORITY;
            if (typeof priority !== 'number' || !Number.isInteger(priority)) {
                errors.push('priority は整数で指定する');
            }

            const useForLive = item.useForLive ?? true;
            if (typeof useForLive !== 'boolean') errors.push('useForLive は true / false');
            const useForRecording = item.useForRecording ?? false;
            if (typeof useForRecording !== 'boolean') errors.push('useForRecording は true / false');
            const enabled = item.enabled ?? true;
            if (typeof enabled !== 'boolean') errors.push('enabled は true / false');

            const channels = BackendConfigResolver.resolveChannels(item.channels, errors);
            const maxConcurrent = BackendConfigResolver.resolvePositiveInteger(
                item.maxConcurrent,
                'maxConcurrent',
                errors,
            );

            const name = item.name ?? (typeof id === 'string' ? id : '');
            if (typeof name !== 'string' || name === '') errors.push('name は空でない文字列にする');

            if (errors.length > 0) {
                result.errors.push(`${label}: ${errors.join(' / ')}`);

                return;
            }
            seen.add(id as string);
            result.backends.push({
                id: id as string,
                name: name as string,
                kind: kind as 'mirakurun' | 'mirakc',
                url: url as string,
                apiPath: apiPath as string | undefined,
                priority: priority as number,
                useForLive: useForLive as boolean,
                useForRecording: useForRecording as boolean,
                channels,
                maxConcurrent,
                enabled: enabled as boolean,
            });
        });

        return result;
    }

    /**
     * 接続先文字列が http(s) / http+unix / named pipe のいずれかか
     * @param url: string
     * @return boolean
     */
    public static isValidEndpoint(url: string): boolean {
        if (url === '') return false;
        if (/\\\\.\\pipe/.test(url)) return true;
        if (/(?:\/|\+)unix:/.test(url)) {
            return /^http\+unix:\/\/[^\/]+/.test(url) || /^http:\/\/unix:[^:]+/.test(url);
        }
        try {
            const protocol = new URL(url).protocol;

            return protocol === 'http:' || protocol === 'https:';
        } catch {
            return false;
        }
    }

    /**
     * channels (channelId の配列) を検証する。省略時は null (全チャンネル)
     * @param value: unknown
     * @param errors: string[] 検証失敗を積む
     * @return number[] | null
     */
    private static resolveChannels(value: unknown, errors: string[]): number[] | null {
        if (value === undefined || value === null) return null;
        if (
            !Array.isArray(value) ||
            value.some(item => typeof item !== 'number' || !Number.isInteger(item) || item <= 0)
        ) {
            errors.push('channels は正の整数 (channelId) の配列で指定する');

            return null;
        }

        return value as number[];
    }

    /**
     * 正の整数の省略可能な項目を検証する。省略時は null
     * @param value: unknown
     * @param name: string 項目名 (エラー表示用)
     * @param errors: string[]
     * @return number | null
     */
    private static resolvePositiveInteger(value: unknown, name: string, errors: string[]): number | null {
        if (value === undefined || value === null) return null;
        if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
            errors.push(`${name} は 1 以上の整数で指定する`);

            return null;
        }

        return value;
    }
}
