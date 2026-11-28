import * as apid from '../../../../api';
import AudioTrackUtil from '../../service/stream/util/AudioTrackUtil';

export interface AudioOnlyCommandOptions {
    input: 'live' | 'ts' | 'encoded';
    audioTrack?: apid.AudioTrackSpecifier;
    bitrate?: 64 | 96 | 128 | 192;
    audioBoost?: unknown;
    audioStreamCount?: number;
}

/**
 * 既存の音声選択規則を使い、音声 1 本の ADTS 出力コマンドを作る。
 * @param options: AudioOnlyCommandOptions 入力種別・音声トラック・ビットレート等
 * @return string 置換前のプレースホルダ (%FFMPEG% 等) を含む ffmpeg コマンド
 */
export function buildAudioOnlyCommand(options: AudioOnlyCommandOptions): string {
    const fileType = options.input === 'encoded' ? 'encoded' : 'ts';
    const input = options.input === 'encoded' ? '-ss %SS% -i %INPUT%' : '-i pipe:0';
    // 音声専用は tsreadex を通さない (音声 ES の選択は AudioTrackUtil の ES 数判定で足りる)
    const template = `%FFMPEG% %DUALMONOMODE% ${input} -vn -sn -dn %AUDIOSELECTMAP% %AUDIOCODEC% %AUDIOFILTER% -f adts pipe:1`;
    const cmd = AudioTrackUtil.replacePlaceholders(
        template,
        options.audioTrack,
        options.audioBoost ?? 1,
        fileType,
        false,
        options.audioStreamCount,
        false,
        true,
    );

    // ビットレート指定、音声フィルタ (pan / volume)、デュアルモノラル副音声のいずれかがあれば再エンコードする
    const hasBitrateOption = options.bitrate !== undefined;
    const hasAudioFilter = cmd.includes('-af ');
    const isDualMonoSub = cmd.includes('-dual_mono_mode sub');
    const needsEncode = hasBitrateOption || hasAudioFilter || isDualMonoSub;
    const audioCodec = needsEncode ? `-c:a aac -b:a ${options.bitrate ?? 128}k` : '-c:a copy';

    return cmd.replace('%AUDIOCODEC%', audioCodec);
}
