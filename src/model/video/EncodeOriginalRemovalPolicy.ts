export interface EncodeValidationMetadata {
    duration: number | null;
    size: number;
    videoCodec: string | null;
    audioCodec: string | null;
}

/** 切詰め・映像/音声の消失を検知した出力では元TSを残す。完全なデコード検証ではない。 */
export function canRemoveOriginalAfterEncode(
    source: EncodeValidationMetadata,
    output: EncodeValidationMetadata,
): boolean {
    if (
        source.duration === null ||
        output.duration === null ||
        !Number.isFinite(source.duration) ||
        !Number.isFinite(output.duration) ||
        source.duration <= 0 ||
        output.duration <= 0 ||
        !Number.isFinite(source.size) ||
        source.size <= 0 ||
        !Number.isFinite(output.size) ||
        output.size <= 0
    )
        return false;
    if (!source.videoCodec && !source.audioCodec) return false;
    if ((source.videoCodec && !output.videoCodec) || (source.audioCodec && !output.audioCodec)) return false;
    const toleranceSec = Math.min(5, Math.max(2, source.duration * 0.01));
    return output.duration + toleranceSec >= source.duration;
}
