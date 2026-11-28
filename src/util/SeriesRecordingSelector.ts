import type { RecordedQualityLevel } from '../../api';

/**
 * 話数の録画候補 1 件。品質はサーバが RecordedQualityUtil.evaluateRecordedQuality() で決めて渡す
 * (ドロップログ・録画セッションの欠落情報をここで再評価しない)。クライアントは API の qualityLevel をそのまま入れる
 */
export interface SeriesRecordingCandidate {
    recordedId: number;
    source: 'local' | 'external';
    playable: boolean;
    online: boolean;
    qualityLevel: RecordedQualityLevel;
    videoFiles: ReadonlyArray<{ type: string; width?: number | null; height?: number | null; bitRate?: number | null }>;
}

export type SelectedSeriesRecording<T extends SeriesRecordingCandidate> = T & {
    reasons: string[];
};

const qualityRank: Record<RecordedQualityLevel, number> = {
    'verified-normal': 5,
    'assumed-normal': 4,
    'drop-detected': 3,
    'scramble-detected': 2,
    incomplete: 1,
    unknown: 0,
};

const qualityReason: Record<RecordedQualityLevel, string> = {
    'verified-normal': 'ドロップログに異常なし',
    'assumed-normal': '異常情報なし',
    'drop-detected': 'ドロップあり',
    'scramble-detected': 'エラーまたはスクランブルあり',
    incomplete: '録画欠落あり',
    unknown: '品質不明',
};

type Video = SeriesRecordingCandidate['videoFiles'][number];
function videoRank(video: Video): [number, number, number] {
    const pixels = (video.width ?? 0) * (video.height ?? 0);
    return [video.type === 'ts' ? 1 : 0, pixels, video.bitRate ?? 0];
}

function compareNumbers(a: readonly number[], b: readonly number[]): number {
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return b[i] - a[i];
    }
    return 0;
}

function bestVideo(candidate: SeriesRecordingCandidate): Video {
    return [...candidate.videoFiles].sort((a, b) => compareNumbers(videoRank(a), videoRank(b)))[0];
}

/**
 * 再生可能な録画候補を品質 (qualityLevel) と保存元、ファイル特性で並べる。
 * @param candidates 録画候補 (qualityLevel は呼び出し側が評価済みのもの)
 * @return 理由を付けた候補 (入力は変更しない)
 */
export function selectSeriesRecordings<T extends SeriesRecordingCandidate>(
    candidates: readonly T[],
): SelectedSeriesRecording<T>[] {
    return candidates
        .filter(candidate => candidate.playable && candidate.online && candidate.videoFiles.length > 0)
        .map(candidate => {
            const video = bestVideo(candidate);
            const reasons = [
                qualityReason[candidate.qualityLevel],
                candidate.source === 'local' ? 'ローカル録画' : '外部録画',
            ];
            if (video.type === 'ts') reasons.push('オリジナル TS');
            if (video.width != null && video.height != null) reasons.push(`${video.width}×${video.height}`);
            if (video.bitRate != null) reasons.push(`ビットレート ${video.bitRate}`);
            return { ...candidate, reasons };
        })
        .sort((a, b) => {
            const quality = qualityRank[b.qualityLevel] - qualityRank[a.qualityLevel];
            if (quality !== 0) return quality;
            if (a.source !== b.source) return a.source === 'local' ? -1 : 1;
            return compareNumbers(videoRank(bestVideo(a)), videoRank(bestVideo(b)));
        });
}
