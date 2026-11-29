import type { VideoDecoderInfo } from './appDiagnosticsUtils';
import type { NativeOs } from './NativePlayer';

/** ネイティブプレイヤーが読む配信の決定結果 */
export type NativeSourceDecision =
    /** iOS: HLS (AVPlayer)。開始 API と変種プレイリストの待ちは呼び出し側で行う */
    | { kind: 'hls'; channelId: number; mode: number }
    /** Android: TS を直接読む。original は MPEG-2 HW 端末、m2tsll はそれ以外 */
    | { kind: 'ts'; container: 'original' | 'm2tsll'; path: string }
    | { kind: 'recorded-file'; path: string }
    | { kind: 'recorded-hls'; videoFileId: number; mode: number }
    /** 再生方式を決められない (Web、不正な channelId / mode) */
    | { kind: 'unsupported'; reason: string };

export interface NativeSourceInput {
    kind?: 'live';
    os: NativeOs;
    hasMpeg2Hw: boolean;
    channelId: number;
    mode: number;
    /** original で NO_DECODER を受けた後か。true なら m2tsll へ切り替える */
    noDecoderSeen: boolean;
    /** 論理視聴の再生セッション ID。付くのは配信 URL だけ (null / 省略なら付けない) */
    playbackSessionId?: string | null;
}

export interface RecordedNativeSourceInput {
    kind: 'recorded';
    os: NativeOs;
    videoFileId: number;
    mode: number;
    videoCodec: string | null;
    decoders: readonly VideoDecoderInfo[] | null;
    noDecoderSeen: boolean;
}

/**
 * ネイティブプレイヤーの再生方式を決める純粋関数。
 * iOS は HLS 固定。Android は MPEG-2 HW デコーダがあれば original、無ければ m2tsll。
 * NO_DECODER を受けた後は original を諦めて m2tsll にする (呼び出し側は 1 回だけ切り替える)。
 * @param input: NativeSourceInput 端末能力と配信対象
 * @return NativeSourceDecision 再生方式
 */
export function decideNativeSource(input: NativeSourceInput | RecordedNativeSourceInput): NativeSourceDecision {
    if (input.kind === 'recorded') {
        if (!Number.isInteger(input.videoFileId) || input.videoFileId <= 0 || !Number.isInteger(input.mode) || input.mode < 0) {
            return { kind: 'unsupported', reason: 'videoFileId または mode が不正です' };
        }
        if (input.os === 'ios') return { kind: 'recorded-hls', videoFileId: input.videoFileId, mode: input.mode };
        if (input.os === 'android' && !input.noDecoderSeen && hasRecordedHardwareDecoder(input.videoCodec, input.decoders)) {
            return { kind: 'recorded-file', path: `/api/videos/${input.videoFileId}` };
        }

        return { kind: 'unsupported', reason: '録画を再生できるハードウェアデコーダがありません' };
    }
    if (Number.isInteger(input.channelId) === false || input.channelId <= 0) {
        return { kind: 'unsupported', reason: 'channelId が不正です' };
    }
    if (Number.isInteger(input.mode) === false || input.mode < 0) {
        return { kind: 'unsupported', reason: 'mode が不正です' };
    }
    if (input.os === 'ios') {
        return { kind: 'hls', channelId: input.channelId, mode: input.mode };
    }
    if (input.os === 'android') {
        if (input.hasMpeg2Hw === true && input.noDecoderSeen === false) {
            return { kind: 'ts', container: 'original', path: withSessionQuery(`/api/streams/live/${input.channelId}/original`, input.playbackSessionId) };
        }

        return { kind: 'ts', container: 'm2tsll', path: withSessionQuery(`/api/streams/live/${input.channelId}/m2tsll?mode=${input.mode}`, input.playbackSessionId) };
    }

    return { kind: 'unsupported', reason: 'ネイティブプレイヤーは Android / iOS のアプリでだけ使えます' };
}

/**
 * 配信 URL へ playbackSessionId を付ける。Node API を使わない純粋関数だけの場所なので
 * util の共通関数を import せず、ここで完結させる (UT がこのファイル単体を読むため)。
 * @param path: string 配信パス
 * @param playbackSessionId: string | null | undefined 付与する ID (UUID v4 以外は付けない)
 * @return string
 */
function withSessionQuery(path: string, playbackSessionId: string | null | undefined): string {
    if (typeof playbackSessionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(playbackSessionId)) {
        return path;
    }

    return `${path}${path.includes('?') ? '&' : '?'}playbackSessionId=${encodeURIComponent(playbackSessionId)}`;
}

/** 録画の映像コーデックに一致する HW デコーダが明示されているか判定する。 */
export function hasRecordedHardwareDecoder(codec: string | null, decoders: readonly VideoDecoderInfo[] | null): boolean {
    if (codec === null || decoders === null) return false;
    const normalized = codec.trim().toLowerCase();
    const mimes = normalized === 'mpeg2video' ? ['video/mpeg2', 'video/mpeg'] : normalized === 'h264' ? ['video/avc'] : normalized === 'hevc' ? ['video/hevc'] : [];

    return decoders.some(decoder => decoder.hardwareAccelerated === true && mimes.includes(decoder.mime.trim().toLowerCase()));
}

/**
 * MPEG-2 の HW デコーダがあるかを判定する。hardwareAccelerated が true のものだけ数える。
 * 一覧を取得できなかった (null) ときは無いものとして扱う (推測で original を選ばない)。
 * @param decoders: readonly VideoDecoderInfo[] | null デコーダ一覧
 * @return boolean MPEG-2 の HW デコーダがあれば true
 */
export function hasMpeg2HardwareDecoder(decoders: readonly VideoDecoderInfo[] | null): boolean {
    if (decoders === null) return false;

    return decoders.some(decoder => {
        const mime = decoder.mime.trim().toLowerCase();

        return (mime === 'video/mpeg2' || mime === 'video/mpeg') && decoder.hardwareAccelerated === true;
    });
}

/**
 * 統計の 1 行表示を作る。取れない値は「取得不可」にし、推測値を入れない。
 * @param stats: { decoderName: string | null; width: number | null; height: number | null } 統計
 * @return string 例: 「デコーダ: c2.qti.hevc.decoder / 解像度: 1920x1080」
 */
export function formatNativeStatsLine(stats: { decoderName: string | null; width: number | null; height: number | null }): string {
    const decoder = stats.decoderName !== null && stats.decoderName !== '' ? stats.decoderName : '取得不可';
    const hasSize = stats.width !== null && stats.height !== null && stats.width > 0 && stats.height > 0;
    const resolution = hasSize ? `${stats.width}x${stats.height}` : '取得不可';

    return `デコーダ: ${decoder} / 解像度: ${resolution}`;
}

/**
 * メディアプレイリストに含まれる #EXTINF (セグメント) の数を数える。
 * iOS の AVPlayer は変種プレイリストに 2 本以上のセグメントが揃ってから読み込む必要がある。
 * @param playlist: string プレイリストの本文
 * @return number #EXTINF の数
 */
export function countHlsSegments(playlist: string): number {
    return playlist.split(/\r?\n/).filter(line => line.startsWith('#EXTINF')).length;
}
