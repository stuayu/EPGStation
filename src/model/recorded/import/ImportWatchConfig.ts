import IConfigFile from '../../IConfigFile';

/**
 * 取り込みフォルダーの自動監視の実効設定
 * config はホットリロードされるため、使う側は実行のたびにこの関数で解決し直す
 */
export interface ResolvedImportWatchConfig {
    // 自動監視を行うか (config.importWatch)
    enabled: boolean;
    // 定期走査の間隔 (秒)
    intervalSec: number;
    // ファイルの変更通知 (fs.watch) でも走査するか。通知が届かない共有フォルダーでは定期走査だけが頼り
    realtime: boolean;
    // 元ファイルが無くなったときの扱い。mark: 「ファイルなし」の印を付けて残す / delete: 猶予の後に登録を削除する
    onMissing: 'mark' | 'delete';
    // onMissing が delete のとき、無くなってから登録を削除するまでの猶予 (秒)
    missingGraceSec: number;
    // 取り込みフォルダーの設定から外れたときの扱い。keep: 「設定から外れた」の印を付けて残す / delete: 猶予の後に登録を削除する
    onDirRemoved: 'keep' | 'delete';
}

export const IMPORT_WATCH_MIN_INTERVAL_SEC = 30;
export const IMPORT_WATCH_MAX_INTERVAL_SEC = 86400;
export const IMPORT_WATCH_DEFAULT_INTERVAL_SEC = 300;
export const IMPORT_WATCH_MAX_GRACE_SEC = 30 * 86400;
export const IMPORT_WATCH_DEFAULT_GRACE_SEC = 3600;

const clampNumber = (value: unknown, min: number, max: number, fallback: number): number => {
    if (typeof value !== 'number' || Number.isFinite(value) === false) return fallback;

    return Math.min(max, Math.max(min, Math.floor(value)));
};

/**
 * config から取り込み監視の実効設定を決める。未指定・不正な値は既定値にし、数値は範囲に収める。
 * 猶予 (missingGraceSec) は、共有フォルダーの一時的な切断で登録を消してしまわないための安全装置なので、
 * 0 秒も許す (即時) が、上限は 30 日に収める
 * @param config: IConfigFile
 * @return ResolvedImportWatchConfig
 */
export function resolveImportWatchConfig(
    config: Pick<
        IConfigFile,
        | 'importWatch'
        | 'importWatchIntervalSec'
        | 'importWatchRealtime'
        | 'importWatchOnMissing'
        | 'importWatchMissingGraceSec'
        | 'importWatchOnDirRemoved'
    >,
): ResolvedImportWatchConfig {
    return {
        enabled: config.importWatch === true,
        intervalSec: clampNumber(
            config.importWatchIntervalSec,
            IMPORT_WATCH_MIN_INTERVAL_SEC,
            IMPORT_WATCH_MAX_INTERVAL_SEC,
            IMPORT_WATCH_DEFAULT_INTERVAL_SEC,
        ),
        realtime: config.importWatchRealtime !== false,
        onMissing: config.importWatchOnMissing === 'delete' ? 'delete' : 'mark',
        missingGraceSec: clampNumber(
            config.importWatchMissingGraceSec,
            0,
            IMPORT_WATCH_MAX_GRACE_SEC,
            IMPORT_WATCH_DEFAULT_GRACE_SEC,
        ),
        onDirRemoved: config.importWatchOnDirRemoved === 'delete' ? 'delete' : 'keep',
    };
}
