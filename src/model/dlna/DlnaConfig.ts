import * as path from 'path';
import type IConfigFile from '../IConfigFile';

/** config.yml の dlna 項目 */
export type DlnaConfigInput = NonNullable<IConfigFile['dlna']>;

/** 解決済みの DLNA 設定 (既定値を埋め、範囲を丸めたもの) */
export interface ResolvedDlnaConfig {
    enabled: boolean;
    /** sidecar を起動する Python 実行ファイル */
    pythonPath: string;
    /** sidecar のディレクトリ (絶対パス) */
    sidecarDir: string;
    /** SSDP の探索間隔 (秒) */
    discoverIntervalSec: number;
    /** SSDP 検索に使う IPv4。無効・未指定なら null */
    interface: string | null;
    /** interface が指定されていたが IPv4 として不正だった */
    interfaceInvalid: boolean;
}

/** 解決時に必要な環境値 (テストで差し替えられるように引数で受ける) */
export interface DlnaConfigEnvironment {
    /** EPGStation のリポジトリ直下 (相対パスの基準) */
    rootDir: string;
    /** 実行中の OS (process.platform) */
    platform: NodeJS.Platform;
}

namespace DlnaConfig {
    /** 既定の探索間隔 (秒) */
    export const DEFAULT_DISCOVER_INTERVAL_SEC = 600;
    /** 探索間隔の下限 (秒)。これより短いと機器・LAN への負荷になる */
    export const MIN_DISCOVER_INTERVAL_SEC = 60;
    /** 探索間隔の上限 (秒)。1 日 */
    export const MAX_DISCOVER_INTERVAL_SEC = 86400;
    /** sidecar のソースの既定ディレクトリ (リポジトリ直下) */
    export const DEFAULT_SIDECAR_DIR_NAME = 'dlna-sidecar';
    /** sidecar を起動するモジュール名 (python -m) */
    export const SIDECAR_MODULE = 'epgstation_dlna_sidecar';

    /** IPv4 (4 つの 10 進数) の形式かどうか。範囲の検証は sidecar 側で行う */
    export const IPV4_PATTERN = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/u;
}

export { DlnaConfig };

/**
 * 既定の Python 実行ファイル名 (Windows は python、それ以外は python3)
 * @param platform: NodeJS.Platform
 * @return string
 */
export const defaultPythonPath = (platform: NodeJS.Platform): string => {
    return platform === 'win32' ? 'python' : 'python3';
};

/**
 * config.yml の dlna 項目を解決する純粋関数。I/O・ログを行わない。
 * 未指定の項目は既定値で埋め、探索間隔は範囲へ丸め、sidecarDir は rootDir 基準の絶対パスにする。
 * @param input: DlnaConfigInput | undefined config.yml の dlna 項目
 * @param environment: DlnaConfigEnvironment
 * @return ResolvedDlnaConfig
 */
export const resolveDlnaConfig = (
    input: DlnaConfigInput | undefined,
    environment: DlnaConfigEnvironment,
): ResolvedDlnaConfig => {
    const source = input ?? {};

    const pythonPath =
        typeof source.pythonPath === 'string' && source.pythonPath.trim() !== ''
            ? source.pythonPath.trim()
            : defaultPythonPath(environment.platform);

    const sidecarDir =
        typeof source.sidecarDir === 'string' && source.sidecarDir.trim() !== ''
            ? path.resolve(environment.rootDir, source.sidecarDir.trim())
            : path.join(environment.rootDir, DlnaConfig.DEFAULT_SIDECAR_DIR_NAME);

    const rawInterval =
        typeof source.discoverIntervalSec === 'number' && Number.isFinite(source.discoverIntervalSec)
            ? Math.floor(source.discoverIntervalSec)
            : DlnaConfig.DEFAULT_DISCOVER_INTERVAL_SEC;
    const discoverIntervalSec = Math.min(
        DlnaConfig.MAX_DISCOVER_INTERVAL_SEC,
        Math.max(DlnaConfig.MIN_DISCOVER_INTERVAL_SEC, rawInterval),
    );

    let networkInterface: string | null = null;
    let interfaceInvalid = false;
    if (typeof source.interface === 'string' && source.interface.trim() !== '') {
        const candidate = source.interface.trim();
        if (DlnaConfig.IPV4_PATTERN.test(candidate) === true) {
            networkInterface = candidate;
        } else {
            interfaceInvalid = true;
        }
    }

    return {
        enabled: source.enabled === true,
        pythonPath,
        sidecarDir,
        discoverIntervalSec,
        interface: networkInterface,
        interfaceInvalid,
    };
};
