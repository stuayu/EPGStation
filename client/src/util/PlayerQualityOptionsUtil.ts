import * as apid from '../../../api';
import { getPlaybackLabel } from './PlaybackLabelUtil';

/** ネイティブの画質メニュー 1 項目。profileId は選択表示の更新に使い、mode は配信の切替に使う */
export interface PlayerQualityOption {
    label: string;
    mode: number;
    description?: string;
    profileId: string;
}

/**
 * ネイティブ再生の画質一覧を組み立てる。mode は容器ごとに別の番号になるため (同じプロファイルでも hls と m2tsll で違う)、
 * 実際に読むコンテナ (iOS は hls、Android のライブは m2tsll) の mode を持つ利用可能なプロファイルだけを対象にする。
 * 表示名・一言説明は PlaybackLabelUtil を通す (独自の表記を作らない)。
 * 同じ mode は同じ配信になるため先頭の 1 件だけを残す (mode は一覧の中で一意になる)。
 * @param profiles 再生プロファイル一覧
 * @param source 配信元の情報 (ラベル生成用。省略可)
 * @param recommended おまかせの解決結果 (ラベル生成用。省略可)
 * @param container 読むコンテナ。既定は hls (iOS / 録画の変換 HLS)
 * @return PlayerQualityOption[]
 */
export const buildNativeQualityOptions = (
    profiles: readonly apid.PlaybackProfile[],
    source?: apid.SourceCapabilities,
    recommended?: apid.PlaybackOptions['recommended'],
    container: 'hls' | 'm2tsll' = 'hls',
): PlayerQualityOption[] => {
    const seen = new Set<number>();
    const options: PlayerQualityOption[] = [];
    for (const profile of profiles) {
        if (profile.available !== true) continue;
        const mode = profile.modes?.[container];
        if (typeof mode !== 'number' || Number.isSafeInteger(mode) === false || mode < 0 || seen.has(mode)) continue;
        seen.add(mode);
        const label = getPlaybackLabel(profile, source, recommended);
        options.push({ label: label.name, mode, description: label.summary, profileId: profile.id });
    }
    return options;
};

/**
 * 一覧の中で mode に対応するプロファイル ID を探す。一覧は buildNativeQualityOptions で mode 一意なので、
 * プロファイル一覧の全体から逆引きはせず、提示した項目だけを対象にする。
 * @param options buildNativeQualityOptions の結果
 * @param mode ネイティブから通知された mode
 * @return 一致する項目。無ければ null
 */
export const findNativeQualityOption = (options: readonly PlayerQualityOption[], mode: number): PlayerQualityOption | null =>
    options.find(option => option.mode === mode) ?? null;
