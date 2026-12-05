import * as path from 'path';
import IConfigFile from '../IConfigFile';

/**
 * CM チャプター検出の実効設定。config はホットリロードされるため、使う側は実行のたびに解決し直す。
 */
export type AutoGenerateLogoMode = 'auto' | 'always' | 'never';

/**
 * 録画から自動でロゴを作るか決める。
 * auto と always は、地上波・BS・CS を区別せず、サービス ID が分かる局すべてで作る。
 * 実測 (Amatsukaze 1.1.1.6) では、BS 局 (BS12・BS 日テレ) はロゴ無しだと CM を取りこぼし、ロゴを作ると検出できた。
 * 地上波 (ミヤギテレビ・仙台放送・TBC) はロゴ無しでも検出でき、作ったロゴで同じ結果か、番組によって CM 末尾を取りこぼす例があった。
 * 取りこぼした場合は never にするか、data/cm-logos のロゴを差し替える。
 * @param mode: AutoGenerateLogoMode
 * @param serviceId: number | null サービス ID (分からなければ作らない)
 * @return boolean
 */
export function shouldGenerateLogo(mode: AutoGenerateLogoMode, serviceId: number | null): boolean {
    if (serviceId === null || mode === 'never') return false;

    return true;
}

export interface ResolvedCmDetectionConfig {
    enabled: boolean;
    engine: 'silence' | 'amatsukaze';
    runOnImport: boolean;
    amatsukaze: {
        // Amatsukaze のルート。未設定なら null (amatsukaze 方式は使えない)
        root: string | null;
        jlsCommand: string;
        logoDir: string | null;
        // 録画から作ったロゴを置く EPGStation 専用のフォルダー (Amatsukaze のロゴフォルダーには置かない)
        generatedLogoDir: string;
        // ロゴの無い放送局のとき、録画から自動でロゴを作るか。auto: 地上波・BS・CS すべて / always: 常に (auto と同じ) / never: 作らない
        autoGenerateLogo: AutoGenerateLogoMode;
        timeoutMs: number;
        fallbackToSilence: boolean;
        extraArgs: string[];
    };
}

export const CM_AMATSUKAZE_DEFAULT_JLS = 'JL_標準.txt';
// 録画から作ったロゴの既定の置き場所 (EPGStation の data 配下)
export const CM_GENERATED_LOGO_DIR = path.join(__dirname, '..', '..', '..', 'data', 'cm-logos');
export const CM_AMATSUKAZE_MIN_TIMEOUT_MS = 60 * 1000;
export const CM_AMATSUKAZE_MAX_TIMEOUT_MS = 6 * 60 * 60 * 1000;
export const CM_AMATSUKAZE_DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

const clampTimeout = (value: unknown): number => {
    if (typeof value !== 'number' || Number.isFinite(value) === false) return CM_AMATSUKAZE_DEFAULT_TIMEOUT_MS;

    return Math.min(CM_AMATSUKAZE_MAX_TIMEOUT_MS, Math.max(CM_AMATSUKAZE_MIN_TIMEOUT_MS, Math.floor(value)));
};

/**
 * join_logo_scp のコマンドファイル名として安全か (JL ディレクトリの外を指せない単なるファイル名か)
 * @param name: string
 * @return boolean
 */
export function isSafeJlsCommandName(name: string): boolean {
    return (
        name !== '' && name === path.basename(name) && name !== '.' && name !== '..' && /^[^\\/:*?"<>|]+$/.test(name)
    );
}

/**
 * config から CM 検出の実効設定を決める。未指定・不正な値は既定値にする。
 * @param config: IConfigFile
 * @return ResolvedCmDetectionConfig
 */
export function resolveCmDetectionConfig(
    config: Pick<IConfigFile, 'cmDetection' | 'amatsukaze'>,
): ResolvedCmDetectionConfig {
    const cm = config.cmDetection ?? {};
    const amt = cm.amatsukaze ?? {};
    const rootValue =
        typeof amt.root === 'string' && amt.root.trim() !== '' ? amt.root.trim() : config.amatsukaze?.amatsukazeRoot;
    const root = typeof rootValue === 'string' && rootValue.trim() !== '' ? rootValue.trim() : null;
    const logoDir =
        typeof amt.logoDir === 'string' && amt.logoDir.trim() !== ''
            ? amt.logoDir.trim()
            : root === null
              ? null
              : path.join(root, 'logo');
    const jls =
        typeof amt.jlsCommand === 'string' && isSafeJlsCommandName(amt.jlsCommand.trim())
            ? amt.jlsCommand.trim()
            : CM_AMATSUKAZE_DEFAULT_JLS;

    return {
        enabled: cm.enabled === true,
        engine: cm.engine === 'amatsukaze' ? 'amatsukaze' : 'silence',
        runOnImport: cm.runOnImport !== false,
        amatsukaze: {
            root,
            jlsCommand: jls,
            logoDir,
            generatedLogoDir:
                typeof amt.generatedLogoDir === 'string' && amt.generatedLogoDir.trim() !== ''
                    ? amt.generatedLogoDir.trim()
                    : CM_GENERATED_LOGO_DIR,
            autoGenerateLogo:
                amt.autoGenerateLogo === 'always' || amt.autoGenerateLogo === 'never' ? amt.autoGenerateLogo : 'auto',
            timeoutMs: clampTimeout(amt.timeoutMs),
            fallbackToSilence: amt.fallbackToSilence !== false,
            extraArgs: Array.isArray(amt.extraArgs) ? amt.extraArgs.filter(arg => typeof arg === 'string') : [],
        },
    };
}
