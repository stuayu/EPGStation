/** 録画品質の共通型が統合されるまでの暫定定義。 */
export type RecordedQualityLevel =
    | 'verified-normal'
    | 'assumed-normal'
    | 'drop-detected'
    | 'scramble-detected'
    | 'incomplete'
    | 'unknown';

export interface SeriesRecordingCandidate {
    recordedId: number;
    source: 'local' | 'external';
    playable: boolean;
    online: boolean;
    dropLog: { errorCnt: number; dropCnt: number; scramblingCnt: number } | null;
    videoFiles: ReadonlyArray<{ type: string; width?: number | null; height?: number | null; bitRate?: number | null }>;
}

export type SelectedSeriesRecording<T extends SeriesRecordingCandidate> = T & {
    qualityLevel: RecordedQualityLevel;
    reasons: string[];
};

// TODO: RecordedQualityUtil へ置換。録画セッションの欠落情報はここでは評価できない。
function evaluateQuality(candidate: SeriesRecordingCandidate): RecordedQualityLevel {
    const log = candidate.dropLog;
    if (log === null) return candidate.source === 'external' ? 'assumed-normal' : 'unknown';
    if (log.scramblingCnt > 0 || log.errorCnt > 0) return 'scramble-detected';
    if (log.dropCnt > 0) return 'drop-detected';
    return 'verified-normal';
}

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
 * 再生可能な録画候補を品質と保存元、ファイル特性で並べる。
 * @param candidates 録画候補
 * @return 理由と暫定品質を付けた候補 (入力は変更しない)
 */
export function selectSeriesRecordings<T extends SeriesRecordingCandidate>(
    candidates: readonly T[],
): SelectedSeriesRecording<T>[] {
    return candidates
        .filter(candidate => candidate.playable && candidate.online && candidate.videoFiles.length > 0)
        .map(candidate => {
            const qualityLevel = evaluateQuality(candidate);
            const video = bestVideo(candidate);
            const reasons = [qualityReason[qualityLevel], candidate.source === 'local' ? 'ローカル録画' : '外部録画'];
            if (video.type === 'ts') reasons.push('オリジナル TS');
            if (video.width != null && video.height != null) reasons.push(`${video.width}×${video.height}`);
            if (video.bitRate != null) reasons.push(`ビットレート ${video.bitRate}`);
            return { ...candidate, qualityLevel, reasons };
        })
        .sort((a, b) => {
            const quality = qualityRank[b.qualityLevel] - qualityRank[a.qualityLevel];
            if (quality !== 0) return quality;
            if (a.source !== b.source) return a.source === 'local' ? -1 : 1;
            return compareNumbers(videoRank(bestVideo(a)), videoRank(bestVideo(b)));
        });
}
