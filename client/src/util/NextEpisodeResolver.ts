import type * as apid from '../../../api';
import { selectSeriesRecordings } from '../../../src/util/SeriesRecordingSelector';
import type { SeriesRecordingCandidate } from '../../../src/util/SeriesRecordingSelector';

type EpisodeGroup = apid.SeriesEpisodeGroup;
type EpisodeRecording = apid.SeriesEpisodeRecording;

/**
 * 次に再生する話数の最良候補
 */
export interface NextEpisodeTarget {
    recordedId: apid.RecordedId;
    episodeNumber: number;
    episodeTitle: string | null;
    videoFiles: EpisodeRecording['videoFiles'];
}

/**
 * 次の話数の解決結果
 * - unknown: 現在の録画の話数が判明しない。呼び出し側は従来の (放送開始時刻による) 判定へ戻す
 * - none: 話数は判明しているが、それより後の話数に再生できる候補が無い
 * - found: 次の話数の最良候補
 */
export type NextEpisodeResolution = { kind: 'unknown' } | { kind: 'none' } | { kind: 'found'; target: NextEpisodeTarget };

/**
 * 録画品質 (表示用の評価結果) から、SeriesRecordingSelector が使う dropLog を逆算する。
 * サーバは dropLog から qualityLevel を決めている (local の場合) ため、その逆写像になる。
 * 'incomplete' は dropLog からは表せない (サーバの評価でも local には現れない) ので
 * 'unknown' と同じく null にする。その場合は並びの順位が実際より少し低く見える。
 * @param qualityLevel: 話数候補 1 件の品質
 * @return dropLog 相当。不明なら null
 */
function dropLogFromQuality(qualityLevel: EpisodeRecording['qualityLevel']): SeriesRecordingCandidate['dropLog'] {
    switch (qualityLevel) {
        case 'verified-normal':
            return { errorCnt: 0, dropCnt: 0, scramblingCnt: 0 };
        case 'drop-detected':
            return { errorCnt: 0, dropCnt: 1, scramblingCnt: 0 };
        case 'scramble-detected':
            return { errorCnt: 1, dropCnt: 0, scramblingCnt: 0 };
        default:
            return null;
    }
}

/**
 * 話数の録画 1 件を SeriesRecordingSelector の入力へ変換する。
 * サーバは同じ選別器で並べ替えたうえで結果だけを返すため、ここで同じ入力を組み直せば同じ 1 位になる。
 * @param recording: 話数の録画 1 件
 * @return SeriesRecordingCandidate
 */
export function toSelectorCandidate(recording: EpisodeRecording): SeriesRecordingCandidate {
    return {
        recordedId: recording.recordedId,
        source: 'local',
        playable: recording.videoFiles.length > 0,
        online: true,
        dropLog: dropLogFromQuality(recording.qualityLevel),
        videoFiles: recording.videoFiles.map(file => ({ type: file.type, width: file.width, height: file.height, bitRate: file.bitRate })),
    };
}

/**
 * 話数 1 つの最良の録画候補 (SeriesRecordingSelector の 1 位) を返す。再生できる候補が無ければ null
 * @param episode: 話数グループ
 * @return 最良の録画、または null
 */
export function selectBestEpisodeRecording(episode: EpisodeGroup): EpisodeRecording | null {
    const rows = episode.broadcasts.flatMap(broadcast => broadcast.recordings);
    if (rows.length === 0) return null;
    const best = selectSeriesRecordings(rows.map(toSelectorCandidate))[0];
    if (typeof best === 'undefined') return null;

    return rows.find(row => row.recordedId === best.recordedId) ?? null;
}

/**
 * 話数の並び順を変える (表示用)。話数不明は並び順に関係なく末尾に回す
 * @param episodes: 話数グループ一覧
 * @param order: 'episodeAsc' は 1 話順、'episodeDesc' は最新話順
 * @return 並べ替えた新しい配列 (入力は変更しない)
 */
export function sortEpisodeGroups(episodes: readonly EpisodeGroup[], order: 'episodeAsc' | 'episodeDesc'): EpisodeGroup[] {
    return [...episodes].sort((a, b) => {
        if (a.number === null) return b.number === null ? 0 : 1;
        if (b.number === null) return -1;
        return order === 'episodeAsc' ? a.number - b.number : b.number - a.number;
    });
}

/**
 * 現在再生中の録画の次の話数を、話数単位で解決する。
 * - 現在の録画の話数 (number) が判明しなければ unknown (従来の判定へ戻す)
 * - 現在より大きい話数だけを対象にし、同じ話数の別録画は次話にしない
 * - 小さい話数から順に、再生できる候補を持つ最初の話数を選ぶ (候補の無い話数は飛ばす)
 * @param episodes: 話数グループ一覧 (シリーズ全体。ページ分割されていない全件)
 * @param currentRecordedId: 現在再生中の録画 ID
 * @return NextEpisodeResolution
 */
export function resolveNextEpisode(episodes: readonly EpisodeGroup[], currentRecordedId: apid.RecordedId): NextEpisodeResolution {
    const current = episodes.find(episode => episode.broadcasts.some(broadcast => broadcast.recordings.some(row => row.recordedId === currentRecordedId)));
    if (typeof current === 'undefined' || current.number === null) return { kind: 'unknown' };

    const currentNumber = current.number;
    const later = episodes
        .filter((episode): episode is EpisodeGroup & { number: number } => episode.number !== null && episode.number > currentNumber)
        .sort((a, b) => a.number - b.number);

    for (const episode of later) {
        const best = selectBestEpisodeRecording(episode);
        if (best === null) continue;

        return {
            kind: 'found',
            target: {
                recordedId: best.recordedId,
                episodeNumber: episode.number,
                episodeTitle: episode.title,
                videoFiles: best.videoFiles,
            },
        };
    }

    return { kind: 'none' };
}
