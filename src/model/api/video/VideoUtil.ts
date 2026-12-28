import { execFile } from 'child_process';
import { inject, injectable } from 'inversify';
import * as path from 'path';
import * as apid from '../../../../api';
import VideoFile from '../../../db/entities/VideoFile';
import ChapterFileUtil from '../../../util/ChapterFileUtil';
import FileUtil from '../../../util/FileUtil';
import { probeAacDualMono, probeSecondAudioStreamPresent } from '../../../util/OriginalHevcUtil';
import IVideoFileDB from '../../db/IVideoFileDB';
import IConfigFile from '../../IConfigFile';
import IConfiguration from '../../IConfiguration';
import IVideoUtil, { AudioTrackProbeOption, VideoDetailInfo, VideoInfo } from './IVideoUtil';

@injectable()
export default class VideoUtil implements IVideoUtil {
    // ffprobe の出力 (ストリーム情報込み) を受け取るバッファサイズ
    private static readonly FFPROBE_MAX_BUFFER = 10 * 1024 * 1024;
    // 壊れたファイルや応答しないストレージで ffprobe が終了しない場合の上限 (config で変更可)
    private static readonly DEFAULT_FFPROBE_TIMEOUT_MS = 30 * 1000;
    private static readonly MIN_FFPROBE_TIMEOUT_MS = 1000;
    private static readonly FFPROBE_KILL_SIGNAL = 'SIGKILL';
    // 本番の encoded TS で約 21.7 秒遅れて始まる ES を検出できた実測値 (ffprobe の単位はμ秒 / byte)。
    private static readonly AUDIO_TRACK_FFPROBE_ANALYZE_DURATION = 10 * 1000 * 1000;
    private static readonly AUDIO_TRACK_FFPROBE_SIZE = 20 * 1000 * 1000;
    // 完了済み・録画中とも同じ有限上限を使う。完了後もファイル全体を走査せず、録画中も末尾を待たない。
    private static readonly COMPLETE_AUDIO_TRACK_FFPROBE_LIMIT = {
        analyzeduration: VideoUtil.AUDIO_TRACK_FFPROBE_ANALYZE_DURATION.toString(10),
        probesize: VideoUtil.AUDIO_TRACK_FFPROBE_SIZE.toString(10),
    };
    private static readonly RECORDING_AUDIO_TRACK_FFPROBE_LIMIT = {
        analyzeduration: VideoUtil.AUDIO_TRACK_FFPROBE_ANALYZE_DURATION.toString(10),
        probesize: VideoUtil.AUDIO_TRACK_FFPROBE_SIZE.toString(10),
    };

    private config: IConfigFile;
    private configuration: IConfiguration;
    private videoFileDB: IVideoFileDB;
    private readonly aacDualMonoCache = new Map<string, Promise<boolean | undefined>>();
    private readonly secondAudioStreamCache = new Map<string, Promise<boolean>>();

    constructor(
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IVideoFileDB') videoFileDB: IVideoFileDB,
    ) {
        this.config = configuration.getConfig();
        this.configuration = configuration;
        this.videoFileDB = videoFileDB;
    }

    /**
     * 取り込みフォルダーの現在の値。GUI で変えたとき再起動なしで反映するため、設定のコピーではなく都度読む
     * (テストなどで getImportDirs を持たない設定は、構築時の値を使う)
     */
    private getImportDirs(): { name: string; path: string }[] {
        return typeof this.configuration.getImportDirs === 'function'
            ? this.configuration.getImportDirs()
            : (this.config.importDirs ?? []);
    }

    public async getFullFilePathFromId(videoFileId: apid.VideoFileId): Promise<string | null> {
        const video = await this.videoFileDB.findId(videoFileId);
        if (video === null) {
            return null;
        }

        const parentDir = this.getParentDirPath(video.parentDirectoryName);

        return parentDir === null ? null : path.join(parentDir, video.filePath);
    }

    public getFullFilePathFromVideoFile(videoFile: VideoFile): string | null {
        const parentDir = this.getParentDirPath(videoFile.parentDirectoryName);

        return parentDir === null ? null : path.join(parentDir, videoFile.filePath);
    }

    public getParentDirPath(name: string): string | null {
        if (name === 'tmp' && typeof this.config.recordedTmp !== 'undefined') {
            return this.config.recordedTmp;
        }

        for (const r of this.config.recorded) {
            if (r.name === name) {
                return r.path;
            }
        }

        // register モードで取り込んだ外部ファイルの実体は importDirs 配下にある
        for (const d of this.getImportDirs()) {
            if (d.name === name) {
                return d.path;
            }
        }

        return null;
    }

    /**
     * ffprobe で動画の詳細メタデータ (尺・開始オフセット・コーデック・解像度・ビットレート) を取得する
     * @param filePath: string 解析対象のファイルパス
     * @return Promise<VideoDetailInfo>
     */
    public async getDetailedInfo(filePath: string): Promise<VideoDetailInfo> {
        const stdout = await this.execFfprobe(['-v', '0', '-show_format', '-show_streams', '-of', 'json', filePath]);
        const result = <any>JSON.parse(stdout);
        const streams: any[] = Array.isArray(result.streams) ? result.streams : [];
        const video = streams.find(s => s.codec_type === 'video');
        let firstFrameTransfer: string | null = null;
        try {
            const frameStdout = await this.execFfprobe([
                '-v',
                '0',
                '-select_streams',
                'v:0',
                '-show_frames',
                '-read_intervals',
                '%+#1',
                '-show_entries',
                'frame=media_type,stream_index,color_transfer',
                '-of',
                'json',
                filePath,
            ]);
            const frameResult = <any>JSON.parse(frameStdout);
            const frame = Array.isArray(frameResult.frames) ? frameResult.frames[0] : undefined;
            firstFrameTransfer = typeof frame?.color_transfer === 'string' ? frame.color_transfer : null;
        } catch (_err) {
            // 最初の packet が欠損・未初期化で frame probe できない素材は stream 値を使う。
        }
        const audio = streams.find(s => s.codec_type === 'audio');

        return {
            duration: VideoUtil.toNumber(result.format?.duration) ?? 0,
            size: VideoUtil.toNumber(result.format?.size) ?? 0,
            bitRate: VideoUtil.toNumber(result.format?.bit_rate) ?? 0,
            formatName: typeof result.format?.format_name === 'string' ? result.format.format_name : null,
            startTime: VideoUtil.toNumber(result.format?.start_time),
            videoCodec: typeof video?.codec_name === 'string' ? video.codec_name : null,
            audioCodec: typeof audio?.codec_name === 'string' ? audio.codec_name : null,
            width: VideoUtil.toNumber(video?.width),
            height: VideoUtil.toNumber(video?.height),
            pixFmt: typeof video?.pix_fmt === 'string' ? video.pix_fmt : null,
            profile: typeof video?.profile === 'string' ? video.profile : null,
            fieldOrder: typeof video?.field_order === 'string' ? video.field_order : null,
            avgFrameRate: typeof video?.avg_frame_rate === 'string' ? video.avg_frame_rate : null,
            rFrameRate: typeof video?.r_frame_rate === 'string' ? video.r_frame_rate : null,
            colorPrimaries: typeof video?.color_primaries === 'string' ? video.color_primaries : null,
            colorTransfer:
                firstFrameTransfer !== null
                    ? firstFrameTransfer
                    : typeof video?.color_transfer === 'string'
                      ? video.color_transfer
                      : null,
            colorSpace: typeof video?.color_space === 'string' ? video.color_space : null,
            bitsPerRawSample: video?.bits_per_raw_sample ?? null,
        };
    }

    /**
     * 録画中央付近の映像 codec を probe する。
     * PMT が途中で変わる録画を Original 対象へ誤分類しないため、全体走査は行わず短い区間だけ読む。
     * @param filePath: string 解析対象のファイルパス
     * @param seconds: number 読み始める秒数
     * @return Promise<string[]> 区間で見つかった映像 codec 名
     */
    public async getVideoCodecsAt(filePath: string, seconds: number): Promise<string[]> {
        const start = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
        const stdout = await this.execFfprobe([
            '-v',
            '0',
            '-read_intervals',
            `${start}%+5`,
            '-show_entries',
            'stream=codec_name',
            '-select_streams',
            'v',
            '-of',
            'default=nw=1:nk=1',
            filePath,
        ]);
        return stdout
            .split(/\r?\n/u)
            .map(value => value.trim().toLowerCase())
            .filter(value => value.length > 0);
    }

    public async getChapters(filePath: string): Promise<apid.VideoChapter[]> {
        const probed = await this.getEmbeddedChapters(filePath);
        if (probed.chapters.length > 0) {
            return probed.chapters;
        }

        // MPEG-TS はチャプターを埋め込めないため、tsreplace 出力 (.ts のまま) などでは
        // 動画の横に置かれた `<動画ファイル名>.chapter.txt` を読む
        return await this.getSidecarChapters(filePath, probed.duration);
    }

    /**
     * ffprobe でファイルに埋め込まれたチャプターと動画全体の長さを取得する
     * @param filePath: string
     * @return Promise<{ chapters: apid.VideoChapter[]; duration?: number }>
     */
    private async getEmbeddedChapters(filePath: string): Promise<{ chapters: apid.VideoChapter[]; duration?: number }> {
        const stdout = await this.execFfprobe(['-v', '0', '-show_chapters', '-show_format', '-of', 'json', filePath]);
        const result = <any>JSON.parse(stdout);
        const chapters: any[] = Array.isArray(result.chapters) ? result.chapters : [];
        const duration = VideoUtil.toNumber(result.format?.duration);

        return {
            chapters: chapters.map((chapter, index) => {
                // start_time / end_time は秒の文字列。無い場合は time_base × start から計算する
                const timeBase = VideoUtil.parseTimeBase(chapter.time_base);
                const startAt =
                    VideoUtil.toNumber(chapter.start_time) ?? (VideoUtil.toNumber(chapter.start) ?? 0) * timeBase;
                const endAt = VideoUtil.toNumber(chapter.end_time) ?? (VideoUtil.toNumber(chapter.end) ?? 0) * timeBase;
                const title = chapter.tags?.title;

                return {
                    id: typeof chapter.id === 'number' ? chapter.id : index,
                    startAt: startAt,
                    endAt: endAt,
                    title: typeof title === 'string' && title.length > 0 ? title : null,
                };
            }),
            duration: duration === null ? undefined : duration,
        };
    }

    /**
     * 動画ファイルの横に置かれたチャプターファイルを読む
     * @param filePath: string 動画ファイルのパス
     * @param duration?: number 動画全体の長さ (秒)。最後のチャプターの終了位置に使う
     * @return Promise<apid.VideoChapter[]> ファイルが無い・読めない場合は空配列
     */
    private async getSidecarChapters(filePath: string, duration?: number): Promise<apid.VideoChapter[]> {
        const chapterFilePath = ChapterFileUtil.getChapterFilePath(filePath);

        try {
            const content = await FileUtil.readFile(chapterFilePath);

            return ChapterFileUtil.parse(content, duration);
        } catch (err: any) {
            // チャプターファイルが無いのは普通の状態なのでログには残さない
            return [];
        }
    }

    public async getAudioTracks(filePath: string, option?: AudioTrackProbeOption): Promise<apid.VideoAudioTrack[]> {
        const probeLimit =
            option?.isRecording === true
                ? VideoUtil.RECORDING_AUDIO_TRACK_FFPROBE_LIMIT
                : VideoUtil.COMPLETE_AUDIO_TRACK_FFPROBE_LIMIT;
        const stdout = await this.execFfprobe([
            '-analyzeduration',
            probeLimit.analyzeduration,
            '-probesize',
            probeLimit.probesize,
            '-v',
            '0',
            '-show_streams',
            '-show_format',
            '-select_streams',
            typeof option?.serviceId === 'number' ? `p:${option.serviceId}:a` : 'a',
            '-of',
            'json',
            filePath,
        ]);
        const result = <any>JSON.parse(stdout);
        const streams: any[] = Array.isArray(result.streams) ? result.streams : [];
        const dualMono = await this.probeAacDualMonoIfNeeded(
            filePath,
            streams,
            result.format?.duration,
            option?.serviceId,
        );

        return VideoUtil.buildAudioTracks(streams, dualMono);
    }

    /** AAC の実デコード判定をファイル単位で共有する。判定不能はキャッシュして再試行を繰り返さない。 */
    private async probeAacDualMonoIfNeeded(
        filePath: string,
        streams: any[],
        durationValue: unknown,
        serviceId?: number,
    ): Promise<boolean | undefined> {
        if (
            streams.length !== 1 ||
            streams[0]?.codec_name !== 'aac' ||
            VideoUtil.toNumber(streams[0]?.channels) !== 2 ||
            typeof this.config.ffmpeg !== 'string' ||
            this.config.ffmpeg.length === 0
        ) {
            return undefined;
        }

        const cacheKey = serviceId === undefined ? filePath : `${filePath}\u0000service:${serviceId}`;
        let probe = this.aacDualMonoCache.get(cacheKey);
        if (probe === undefined) {
            const duration = VideoUtil.toNumber(durationValue);
            const positions = [0, Math.max(0, (duration ?? 0) / 2 - 1.5), Math.max(0, (duration ?? 0) - 3)].filter(
                (position, index, all) => all.indexOf(position) === index,
            );
            probe = probeAacDualMono(this.config.ffmpeg, filePath, positions, undefined, serviceId);
            this.aacDualMonoCache.set(cacheKey, probe);
        }

        return await probe;
    }

    /**
     * ffprobe の音声ストリーム情報から音声トラック一覧を組み立てる
     *
     * 地上波・BS/CS の二か国語放送は「1 つのステレオ ES の左右に主音声・副音声」を入れる
     * デュアルモノラルで送られる。ffprobe の 2ch / stereo だけでは通常のステレオと区別できないため、
     * **実 AAC を main/sub へ短時間デコードして両出力が異なる場合だけ**主音声・副音声へ展開する。
     * 判定不能・通常ステレオは音声 ES 1 本のまま返す。
     * 音声 ES が複数ある場合はそれぞれが独立した音声なので展開しない
     * @param streams: any[] ffprobe の音声ストリーム情報
     * @return apid.VideoAudioTrack[]
     */
    private static buildAudioTracks(streams: any[], dualMono: boolean | undefined): apid.VideoAudioTrack[] {
        const tracks: apid.VideoAudioTrack[] = [];

        for (let i = 0; i < streams.length; i++) {
            const stream = streams[i];
            const codec = typeof stream.codec_name === 'string' ? stream.codec_name : null;
            const language = typeof stream.tags?.language === 'string' ? stream.tags.language : null;
            const channels = VideoUtil.toNumber(stream.channels);
            const title = typeof stream.tags?.title === 'string' ? stream.tags.title : null;

            const base = {
                streamIndex: i,
                codec: codec,
                language: language,
                channels: channels,
            };

            if (streams.length === 1 && channels === 2 && dualMono === true) {
                tracks.push({
                    ...base,
                    track: 'main',
                    name: title ?? '主音声',
                    isDualMono: true,
                });
                tracks.push({
                    ...base,
                    track: 'sub',
                    name: '副音声 (デュアルモノラル)',
                    isDualMono: true,
                });

                continue;
            }

            tracks.push({
                ...base,
                track: i.toString(10),
                name: title ?? (i === 0 ? '主音声' : `音声 ${i + 1}`),
                isDualMono: false,
            });
        }

        return tracks;
    }

    /**
     * ffprobe の time_base ("1/1000" 形式) を秒へ換算する係数として解釈する
     * @param value: unknown
     * @return number 解釈できない場合は 0 (start_time 側が使われる想定)
     */
    private static parseTimeBase(value: unknown): number {
        if (typeof value !== 'string') {
            return 0;
        }

        const parts = value.split('/');
        if (parts.length !== 2) {
            return 0;
        }

        const numerator = parseFloat(parts[0]);
        const denominator = parseFloat(parts[1]);

        return isNaN(numerator) === true || isNaN(denominator) === true || denominator === 0
            ? 0
            : numerator / denominator;
    }

    /**
     * ffprobe の出力を数値に変換する
     * @param value: unknown ffprobe の出力値
     * @return number | null 数値として扱えない場合は null
     */
    private static toNumber(value: unknown): number | null {
        if (typeof value === 'number') {
            return Number.isFinite(value) === false ? null : value;
        }

        if (typeof value !== 'string' || value.length === 0 || value === 'N/A') {
            return null;
        }

        const parsed = parseFloat(value);

        return Number.isFinite(parsed) === false ? null : parsed;
    }

    /**
     * 2 本目の音声 ES がファイルの冒頭・中央・末尾のすべてに存在するか (ファイル単位でキャッシュ)
     * @param filePath: string 対象ファイル
     * @return Promise<boolean>
     */
    public async hasStableSecondAudioStream(filePath: string): Promise<boolean> {
        if (typeof this.config.ffmpeg !== 'string' || this.config.ffmpeg.length === 0) return false;
        let probe = this.secondAudioStreamCache.get(filePath);
        if (probe === undefined) {
            probe = (async () => {
                const duration = (await this.getInfo(filePath).catch(() => null))?.duration ?? 0;
                const positions = [0, Math.max(0, duration / 2 - 1.5), Math.max(0, duration - 3)].filter(
                    (position, index, all) => all.indexOf(position) === index,
                );
                return probeSecondAudioStreamPresent(this.config.ffmpeg, filePath, positions);
            })();
            this.secondAudioStreamCache.set(filePath, probe);
        }

        return probe;
    }

    public async getInfo(filePath: string): Promise<VideoInfo> {
        const stdout = await this.execFfprobe(['-v', '0', '-show_format', '-of', 'json', filePath]);
        const result = <any>JSON.parse(stdout);

        const duration = VideoUtil.toNumber(result.format?.duration) ?? 0;
        const size = VideoUtil.toNumber(result.format?.size) ?? 0;
        const probedBitRate = VideoUtil.toNumber(result.format?.bit_rate) ?? 0;

        return {
            duration,
            size,
            bitRate: probedBitRate > 0 ? probedBitRate : duration > 0 && size > 0 ? (size * 8) / duration : 0,
        };
    }

    /**
     * ffprobe を有限時間で実行する
     * @param args: string[] ffprobe の引数
     * @return Promise<string> 標準出力
     */
    /**
     * ffprobe の上限時間 (ms) を取得する
     * 未指定・不正値は既定 30 秒へ、下限は 1 秒へ丸める
     * @return number
     */
    private getFfprobeTimeoutMs(): number {
        const configured = this.config.ffprobeTimeout;
        if (typeof configured !== 'number' || Number.isFinite(configured) === false || configured <= 0) {
            return VideoUtil.DEFAULT_FFPROBE_TIMEOUT_MS;
        }

        return Math.max(VideoUtil.MIN_FFPROBE_TIMEOUT_MS, Math.round(configured * 1000));
    }

    private execFfprobe(args: string[]): Promise<string> {
        const timeout = this.getFfprobeTimeoutMs();

        return new Promise<string>((resolve, reject) => {
            let closed = false;
            let result: { error: Error | null; stdout: string } | undefined;
            const finish = (): void => {
                if (!closed || result === undefined) return;
                if (result.error !== null) reject(result.error);
                else resolve(result.stdout);
            };
            const child = execFile(
                this.config.ffprobe,
                args,
                {
                    maxBuffer: VideoUtil.FFPROBE_MAX_BUFFER,
                    timeout: timeout,
                    killSignal: VideoUtil.FFPROBE_KILL_SIGNAL,
                },
                (err, stdout) => {
                    if (err) {
                        if (err.killed === true || err.code === 'ETIMEDOUT') {
                            const timeoutError = new Error(`ffprobe timed out after ${timeout} ms`);
                            timeoutError.name = 'FfprobeTimeoutError';
                            result = { error: timeoutError, stdout: '' };
                            finish();
                            return;
                        }

                        result = { error: err, stdout: '' };
                    } else {
                        result = { error: null, stdout };
                    }
                    finish();
                },
            );
            child.once('close', () => {
                closed = true;
                finish();
            });
        });
    }
}
