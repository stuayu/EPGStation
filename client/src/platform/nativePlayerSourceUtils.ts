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
    /** 変換 HLS (録画 HLS プロファイル) の mode */
    mode: number;
    videoCodec: string | null;
    decoders: readonly VideoDecoderInfo[] | null;
    noDecoderSeen: boolean;
    /**
     * 変換 HLS を開始できるか。省略時は mode が有効な整数なら true (呼び出し側が mode を渡すのは HLS が使えるとき)。
     * false のときは変換先が無いため、直接再生できない場合は unsupported にする
     */
    hlsAvailable?: boolean;
    /** 元ファイルのコンテナ (ffprobe の format_name 相当)。不明は null。iOS の無変換判定に使う */
    container?: string | null;
    /** 元ファイルの音声コーデック (ffprobe の codec_name 相当)。不明は null。iOS の無変換判定に使う */
    audioCodec?: string | null;
}

/**
 * iOS の録画を元ファイル (/api/videos/{id}) のまま AVPlayer へ渡してよいかの判定を有効にするか。
 * 現在の iOS ネイティブプラグイン (EpgsNativePlayer.load) は .m3u8 以外を UNSUPPORTED_CONTAINER で拒否するため false。
 * プラグインが元ファイルを扱えるようになったら true にする (判定関数 isIosDirectPlayableRecorded はこの値に関係なくテストする)。
 */
export const IOS_RECORDED_FILE_PLUGIN_SUPPORTED = false;

/**
 * ネイティブプレイヤーの再生方式を決める純粋関数。
 * iOS は HLS 固定。Android は MPEG-2 HW デコーダがあれば original、無ければ m2tsll。
 * NO_DECODER を受けた後は original を諦めて m2tsll にする (呼び出し側は 1 回だけ切り替える)。
 * @param input: NativeSourceInput 端末能力と配信対象
 * @return NativeSourceDecision 再生方式
 */
export function decideNativeSource(input: NativeSourceInput | RecordedNativeSourceInput): NativeSourceDecision {
    if (input.kind === 'recorded') return decideRecordedNativeSource(input);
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
 * 録画の再生方式を決める。フォールバック順は 直接再生 → ネイティブ用の変換 HLS → (呼び出し側が DPlayer へ) → 理由付き unsupported。
 * - iOS: 直接再生の条件を満たし、かつプラグインが元ファイルを扱える (IOS_RECORDED_FILE_PLUGIN_SUPPORTED) ときだけ元ファイル。それ以外は変換 HLS。
 * - Android: 対象コーデックの HW デコーダがあり NO_DECODER を受けていなければ元ファイル。無ければ変換 HLS。
 * - 変換 HLS が使えない (hlsAvailable が false) ときは unsupported (理由付き)。呼び出し側は DPlayer へ落とす。
 * @param input: RecordedNativeSourceInput 録画の端末能力と対象
 * @return NativeSourceDecision 再生方式
 */
function decideRecordedNativeSource(input: RecordedNativeSourceInput): NativeSourceDecision {
    if (!Number.isInteger(input.videoFileId) || input.videoFileId <= 0 || !Number.isInteger(input.mode) || input.mode < 0) {
        return { kind: 'unsupported', reason: 'videoFileId または mode が不正です' };
    }
    const hlsAvailable = input.hlsAvailable ?? true;
    const hlsDecision: NativeSourceDecision = { kind: 'recorded-hls', videoFileId: input.videoFileId, mode: input.mode };
    const directPath = `/api/videos/${input.videoFileId}`;

    if (input.os === 'ios') {
        const direct = isIosDirectPlayableRecorded({ container: input.container ?? null, videoCodec: input.videoCodec, audioCodec: input.audioCodec ?? null });
        if (IOS_RECORDED_FILE_PLUGIN_SUPPORTED && direct.ok) return { kind: 'recorded-file', path: directPath };
        if (hlsAvailable) return hlsDecision;

        return { kind: 'unsupported', reason: 'iOS で録画を再生する変換 HLS がありません' };
    }
    if (input.os === 'android') {
        if (!input.noDecoderSeen && hasRecordedHardwareDecoder(input.videoCodec, input.decoders)) {
            return { kind: 'recorded-file', path: directPath };
        }
        if (hlsAvailable) return hlsDecision;
        const cause = input.noDecoderSeen ? 'デコーダが映像を再生できず' : 'ハードウェアデコーダがなく';

        return { kind: 'unsupported', reason: `${cause}、変換 HLS もありません` };
    }

    return { kind: 'unsupported', reason: 'ネイティブプレイヤーは Android / iOS のアプリでだけ使えます' };
}

/**
 * iOS (AVPlayer) が元ファイルを直接再生できる見込みかを判定する。
 * 条件: コンテナが mp4 / m4v / mov 系、映像が H.264 または HEVC、音声が AAC。どれか不明なら ok にしない。
 * @param input.container: string | null コンテナ (format_name 形式のカンマ区切りも可)
 * @param input.videoCodec: string | null 映像コーデック
 * @param input.audioCodec: string | null 音声コーデック
 * @return { ok: boolean; reason: string } 判定結果と理由
 */
export function isIosDirectPlayableRecorded(input: { container: string | null; videoCodec: string | null; audioCodec: string | null }): { ok: boolean; reason: string } {
    if (input.container === null || input.container.trim() === '') return { ok: false, reason: 'コンテナが不明です' };
    const containers = input.container.toLowerCase().split(',').map(token => token.trim());
    if (!containers.some(token => ['mp4', 'm4v', 'mov'].includes(token))) return { ok: false, reason: 'コンテナが MP4 / MOV ではありません' };
    const video = input.videoCodec === null ? '' : input.videoCodec.trim().toLowerCase();
    if (video !== 'h264' && video !== 'hevc') return { ok: false, reason: '映像コーデックが H.264 / HEVC ではありません' };
    const audio = input.audioCodec === null ? '' : input.audioCodec.trim().toLowerCase();
    if (audio !== 'aac') return { ok: false, reason: '音声コーデックが AAC ではありません' };

    return { ok: true, reason: 'AVPlayer で直接再生できる見込みです' };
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
