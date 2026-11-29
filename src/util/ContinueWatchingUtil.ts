import * as apid from '../../api';

/**
 * ダッシュボードに表示する視聴中の録画を選ぶ。削除済み・再生時間不明・同一録画の重複を除く。
 * @param records: 履歴一覧
 * @param limit: 最大件数
 * @return apid.WatchHistoryRecord[]
 */
export function selectContinueWatching(
    records: readonly apid.WatchHistoryRecord[],
    limit = 10,
): apid.WatchHistoryRecord[] {
    const seen = new Set<number>();
    const selected: apid.WatchHistoryRecord[] = [];
    for (const record of records) {
        if (
            record.status !== 'watching' ||
            record.recorded === null ||
            record.duration <= 0 ||
            seen.has(record.recordedId)
        )
            continue;
        seen.add(record.recordedId);
        selected.push(record);
        if (selected.length >= limit) break;
    }

    return selected;
}

/**
 * 視聴済み録画ごとの次話候補を、失敗を個別に無視しながら制限付き並列で解決する。
 * @param records: 最近の視聴履歴
 * @param excludedRecordedIds: 視聴中一覧に含まれる録画 ID
 * @param resolve: 履歴 1 件の候補を解決する関数
 * @param limit: 最大候補件数
 * @param concurrency: 最大並列数
 * @return 候補一覧
 */
export async function resolveNextWatchingItems<T extends { id: number; seriesId?: number }>(
    records: readonly apid.WatchHistoryRecord[],
    excludedRecordedIds: ReadonlySet<number>,
    resolve: (record: apid.WatchHistoryRecord) => Promise<T | null>,
    limit = 5,
    concurrency = 2,
): Promise<T[]> {
    const inputs: apid.WatchHistoryRecord[] = [];
    const seenInputs = new Set<number>();
    for (const record of records) {
        if (
            record.status !== 'watched' ||
            record.recorded === null ||
            excludedRecordedIds.has(record.recordedId) ||
            seenInputs.has(record.recordedId)
        )
            continue;
        seenInputs.add(record.recordedId);
        inputs.push(record);
        if (inputs.length >= 10) break;
    }

    const results: T[] = [];
    const seenResults = new Set<number>();
    const seenSeries = new Set<number>();
    const resolved = new Array<T | null>(inputs.length).fill(null);
    let cursor = 0;
    const worker = async (): Promise<void> => {
        while (true) {
            const index = cursor++;
            if (index >= inputs.length) return;
            try {
                resolved[index] = await resolve(inputs[index]);
            } catch {
                // 1 録画の next-up 失敗で他の候補を隠さない
            }
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, inputs.length)) }, () => worker()));

    // 完了順ではなく、最近見た履歴順で重複を除く。
    for (const item of resolved) {
        if (results.length >= limit) break;
        if (
            item !== null &&
            seenResults.has(item.id) === false &&
            (item.seriesId === undefined || seenSeries.has(item.seriesId) === false)
        ) {
            seenResults.add(item.id);
            if (item.seriesId !== undefined) seenSeries.add(item.seriesId);
            results.push(item);
        }
    }

    return results;
}

/**
 * 次話候補として表示してよいか。次の話数が視聴済み・視聴途中なら出さず、続きの一覧と同じ録画も出さない。
 * @param target: 次話の録画 ID と話数
 * @param episodeWatchStatus: 次の話数の視聴状態 (話数が見つからなければ undefined)
 * @param continueRecordedIds: 続きの一覧に出ている録画 ID
 * @return 表示してよければ true
 */
export function isShowableNextEpisode(
    target: { recordedId: number },
    episodeWatchStatus: apid.SeriesEpisodeGroup['watchStatus'] | undefined,
    continueRecordedIds: ReadonlySet<number>,
): boolean {
    if (episodeWatchStatus === 'watched' || episodeWatchStatus === 'watching') return false;

    return continueRecordedIds.has(target.recordedId) === false;
}
