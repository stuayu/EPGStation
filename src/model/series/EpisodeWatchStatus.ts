import { WatchStatus } from '../../db/entities/WatchHistory';

/**
 * 話数に紐付く 1 録画ファイル分の視聴履歴 (WatchHistory の行)
 */
export interface EpisodeFileWatchInput {
    recordedId: number;
    videoFileId: number;
    // ファイル単位の判定 (PlaybackPosition.normalizePlaybackPosition() の閾値 90% で決まっている)
    status: WatchStatus;
    position: number;
    duration: number;
    updatedAt: number;
}

/**
 * 話数単位の手動設定 (EpisodeWatchState の行)
 */
export interface EpisodeManualWatchInput {
    status: 'watched' | 'unwatched';
    updatedAt: number;
}

/**
 * 話数の視聴状態の集約結果
 */
export interface EpisodeWatchSummary {
    // 表示する最終的な視聴状態
    status: WatchStatus;
    // ファイル単位の履歴だけから決めた状態 (手動設定を含まない)
    autoStatus: WatchStatus;
    // status が手動設定で決まっているか
    manual: boolean;
    // 履歴または手動設定が 1 件でもあるか。無いときの status は 'unwatched' だが、
    // 一覧の表示は「未視聴」と「履歴なし」を分けるためこの値を使う
    hasState: boolean;
    // 最大進捗 (0〜1)。duration を持つ履歴が無ければ null
    progress: number | null;
    // 最大進捗のファイル (無ければ null)
    bestRecordedId: number | null;
    bestVideoFileId: number | null;
    position: number;
    duration: number;
    // 話数に関わる最新の更新時刻 (履歴と手動設定の最大)。何も無ければ null
    updatedAt: number | null;
}

/**
 * 話数の視聴状態を、その話数に紐付く全録画のファイル単位履歴と手動設定から求める純粋関数。
 *
 * - 自動判定 (autoStatus): いずれかのファイルが watched なら watched、無くて watching があれば watching、それ以外は unwatched。
 *   同じ話数の別局録画・エンコード済みファイルでも、どれか 1 本を最後まで見れば視聴済みになる
 * - 進捗: duration を持つファイルの position / duration の最大。最大のファイルを bestRecordedId に持つ
 * - 手動設定: 手動設定とファイル履歴のどちらか新しい方を採る。手動で「視聴済み」にした後に
 *   別の録画を再生し始めたら、その再生の結果 (視聴中など) が見えるようにするため。
 *   手動設定が後の操作ならそれが勝つ (「未視聴に戻す」を押した直後に再生結果で上書きされない)
 * @param files: EpisodeFileWatchInput[] 話数に紐付く録画ファイルの履歴
 * @param manual: EpisodeManualWatchInput | null 手動設定 (無ければ null)
 * @return EpisodeWatchSummary
 */
export function summarizeEpisodeWatch(
    files: EpisodeFileWatchInput[],
    manual: EpisodeManualWatchInput | null,
): EpisodeWatchSummary {
    const autoStatus: WatchStatus = files.some(f => f.status === 'watched')
        ? 'watched'
        : files.some(f => f.status === 'watching')
          ? 'watching'
          : 'unwatched';

    let best: { file: EpisodeFileWatchInput; ratio: number } | null = null;
    for (const file of files) {
        if (!(file.duration > 0)) continue;
        const ratio = Math.min(1, Math.max(0, file.position / file.duration));
        if (best === null || ratio > best.ratio || (ratio === best.ratio && file.updatedAt > best.file.updatedAt)) {
            best = { file, ratio };
        }
    }

    const latestFileAt = files.length === 0 ? null : Math.max(...files.map(f => f.updatedAt));
    const manualWins = manual !== null && (latestFileAt === null || manual.updatedAt >= latestFileAt);

    const timestamps = [latestFileAt, manual?.updatedAt ?? null].filter((v): v is number => v !== null);

    return {
        status: manualWins ? manual!.status : autoStatus,
        autoStatus,
        manual: manualWins,
        hasState: files.length > 0 || manual !== null,
        progress: best === null ? null : best.ratio,
        bestRecordedId: best?.file.recordedId ?? null,
        bestVideoFileId: best?.file.videoFileId ?? null,
        position: best?.file.position ?? 0,
        duration: best?.file.duration ?? 0,
        updatedAt: timestamps.length === 0 ? null : Math.max(...timestamps),
    };
}
