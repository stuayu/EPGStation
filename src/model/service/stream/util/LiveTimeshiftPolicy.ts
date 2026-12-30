/**
 * Live HLS のディスク保持窓を解決するポリシー。
 * 設定 0 は従来の in-memory LL-HLS をそのまま使う。
 */
namespace LiveTimeshiftPolicy {
    export const MAX_MINUTES = 30;
    export const MIN_FREE_BYTES = 5 * 1024 * 1024 * 1024;
    export const SEGMENT_SECONDS = 3;
    export const MAX_SEGMENT_COUNT = 3600;

    export const resolveMinutes = (value: number | undefined): number => {
        if (typeof value !== 'number' || Number.isFinite(value) === false) return 0;
        return Math.max(0, Math.min(MAX_MINUTES, Math.floor(value)));
    };

    export const hasEnoughFreeSpace = (minutes: number, availableBytes: number | null): boolean =>
        minutes > 0 &&
        typeof availableBytes === 'number' &&
        Number.isFinite(availableBytes) &&
        availableBytes >= MIN_FREE_BYTES;

    export const listSize = (minutes: number, segmentSeconds = SEGMENT_SECONDS): number => {
        const resolvedMinutes = resolveMinutes(minutes);
        if (resolvedMinutes === 0 || Number.isFinite(segmentSeconds) === false || segmentSeconds <= 0) return 0;
        const count = Math.floor((resolvedMinutes * 60) / segmentSeconds);
        return count > 0 ? Math.min(count, MAX_SEGMENT_COUNT) : 0;
    };

    /**
     * 自動生成 fMP4 HLS または既存の disk HLS を有限の保持窓へ切り替える。
     * custom in-memory command は形式を推測して変更しない。
     */
    export const buildDiskCommand = (command: string, requestedMinutes: number | undefined): string | null => {
        const minutes = resolveMinutes(requestedMinutes);
        if (minutes === 0) return null;

        // 自動生成 HLS のみ、既知の末尾を有限の fMP4 HLS muxer へ置き換える。
        // fMP4 segment を保ち、HEVC を含む Safari / WebKit の再生形式を変えない。
        const generatedOutput = /-movflags empty_moov\+default_base_moof\+frag_keyframe(?: -y)? -f mp4 pipe:1$/u;
        if (generatedOutput.test(command)) {
            const size = listSize(minutes, SEGMENT_SECONDS);
            return command.replace(
                generatedOutput,
                `-y -f hls -hls_time ${SEGMENT_SECONDS} -hls_list_size ${size} -hls_allow_cache 1 -hls_segment_type fmp4 ` +
                    '-hls_fmp4_init_filename "stream%streamNum%-init.mp4" ' +
                    '-hls_segment_filename "%streamFileDir%/stream%streamNum%-%09d.m4s" ' +
                    '-hls_flags delete_segments+temp_file %OUTPUT%',
            );
        }

        // 既にディスク HLS を使う手書き cmd は segment duration を尊重し、playlist 上限と削除を有効にする。
        if (command.includes('%streamFileDir%') === false || command.includes('-hls_segment_filename') === false) {
            return null;
        }
        if (
            /(?:^|\s)-hls_playlist_type\s+(?:event|vod)(?:\s|$)/iu.test(command) ||
            /(?:^|\s)single_file(?:\+|\s|$)/u.test(command)
        ) {
            return null;
        }
        // 手書きの HEVC disk command は出力形式と init file の所有範囲を判定できないため変更しない。
        if (/(?:hevc|265|x265)/iu.test(command)) return null;
        const durationMatch = /(?:^|\s)-hls_time\s+(\d+(?:\.\d+)?)/u.exec(command);
        const segmentSeconds = durationMatch === null ? 2 : Number(durationMatch[1]);
        const size = listSize(minutes, segmentSeconds);
        if (size === 0) return null;
        if (/(?:^|\s)-hls_list_size\s+\d+/u.test(command) === false) return null;

        let diskCommand = command.replace(/((?:^|\s)-hls_list_size\s+)\d+/u, `$1${size}`);
        const flagsMatch = /(?:^|\s)-hls_flags\s+([^\s]+)/u.exec(diskCommand);
        if (flagsMatch === null) {
            diskCommand = diskCommand.replace(
                /(-hls_segment_filename\s+[^\s]+\s+)/u,
                `$1-hls_flags delete_segments+temp_file `,
            );
        } else {
            const flags = new Set(flagsMatch[1].split('+'));
            flags.add('delete_segments');
            flags.add('temp_file');
            diskCommand = diskCommand.replace(/(-hls_flags\s+)([^\s]+)/u, `$1${[...flags].join('+')}`);
        }
        return diskCommand;
    };
}

export default LiveTimeshiftPolicy;
