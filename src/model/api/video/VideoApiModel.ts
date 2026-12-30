import { fileTypeFromFile } from 'file-type';
import * as fs from 'node:fs/promises';
import { inject, injectable } from 'inversify';
import * as path from 'path';
import * as apid from '../../../../api';
import IRecordedDB from '../../db/IRecordedDB';
import IVideoFileDB from '../../db/IVideoFileDB';
import IVideoFileTsInfoDB from '../../db/IVideoFileTsInfoDB';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IIPCClient from '../../ipc/IIPCClient';
import IApiUtil from '../IApiUtil';
import IPlayList from '../IPlayList';
import IVideoFileAnalyzeModel from '../../video/IVideoFileAnalyzeModel';
import IVideoApiModel, {
    AnalyzeVideoFilesResult,
    ReanalyzeTsInfoResult,
    VideoFileMetadataResult,
    VideoFileMetadataStatus,
    VideoFilePathInfo,
} from './IVideoApiModel';
import IVideoUtil from './IVideoUtil';
import ISourceAnalyzer from '../../stream/capability/ISourceAnalyzer';
import { isOriginalMpeg2Source } from '../../../util/OriginalMpeg2Util';
import { classifyOriginalVideoSource } from '../../../util/OriginalVideoUtil';

@injectable()
export default class VideoApiModel implements IVideoApiModel {
    // 一括解析の既定件数 / 上限件数
    private static readonly ANALYZE_DEFAULT_LIMIT = 100;
    private static readonly ANALYZE_MAX_LIMIT = 1000;
    // 一括解析で失敗理由をログに残す件数 (16000 件規模でログを埋めないため)
    private static readonly ANALYZE_LOG_LIMIT = 3;

    private configuration: IConfiguration;
    private videoFileDB: IVideoFileDB;
    private videoFileTsInfoDB: IVideoFileTsInfoDB;
    private recordedDB: IRecordedDB;
    private apiUtil: IApiUtil;
    private videoUtil: IVideoUtil;
    private ipc: IIPCClient;
    private analyzeModel: IVideoFileAnalyzeModel;
    private log: ILogger | null;
    private sourceAnalyzer?: ISourceAnalyzer;

    constructor(
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IVideoFileDB') videoFileDB: IVideoFileDB,
        @inject('IVideoFileTsInfoDB') videoFileTsInfoDB: IVideoFileTsInfoDB,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('IApiUtil') apiUtil: IApiUtil,
        @inject('IVideoUtil') videoUtil: IVideoUtil,
        @inject('IIPCClient') ipc: IIPCClient,
        @inject('IVideoFileAnalyzeModel') analyzeModel: IVideoFileAnalyzeModel,
        @inject('ILoggerModel') logger?: ILoggerModel,
        @inject('ISourceAnalyzer') sourceAnalyzer?: ISourceAnalyzer,
    ) {
        this.configuration = configuration;
        this.videoFileDB = videoFileDB;
        this.videoFileTsInfoDB = videoFileTsInfoDB;
        this.recordedDB = recordedDB;
        this.apiUtil = apiUtil;
        this.videoUtil = videoUtil;
        this.ipc = ipc;
        this.analyzeModel = analyzeModel;
        this.log = typeof logger === 'undefined' ? null : logger.getLogger();
        this.sourceAnalyzer = sourceAnalyzer;
    }

    /**
     * 指定した video fie id のファイルパスを返す
     * @param videoFileId: apid.VideoFileId
     * @return Promise<VideoFilePathInfo | null>
     */
    public async getFullFilePath(videoFileId: apid.VideoFileId): Promise<VideoFilePathInfo | null> {
        const fullPath = await this.videoUtil.getFullFilePathFromId(videoFileId);

        return fullPath === null
            ? null
            : {
                  path: fullPath,
                  mime: await this.createMime(fullPath),
              };
    }

    /** MPEG-2 映像を含む録画 TS だけを端末変換用に返す。 */
    public async getOriginalMpeg2FilePath(videoFileId: apid.VideoFileId): Promise<VideoFilePathInfo | null> {
        const source = await this.getOriginalSource(videoFileId);
        if (source === null || isOriginalMpeg2Source(source) === false) return null;
        return this.getFullFilePath(videoFileId);
    }

    /** MPEG-2 / HEVC 映像を含む録画 TS を Range 配信用に返す。 */
    public async getOriginalFilePath(videoFileId: apid.VideoFileId): Promise<VideoFilePathInfo | null> {
        const source = await this.getOriginalSource(videoFileId);
        if (source === null || typeof classifyOriginalVideoSource(source) === 'undefined') return null;
        return this.getFullFilePath(videoFileId);
    }

    private async getOriginalSource(videoFileId: apid.VideoFileId): Promise<apid.SourceCapabilities | null> {
        const video = await this.videoFileDB.findId(videoFileId);
        // tsreplace / Amatsukaze の MPEG-2 TS も登録時は encoded になり得る。
        // transport は SourceAnalyzer で検証するため、type だけで元 TS を除外しない。
        if (video === null || (video.type !== 'ts' && video.type !== 'encoded') || this.sourceAnalyzer === undefined)
            return null;
        return await this.sourceAnalyzer.analyzeRecordedFile(videoFileId);
    }

    /**
     * 指定されたファイルパスからファイルの mime を返す
     * @param filePath: string ファイルパス
     * @return Promise<string>
     */
    private async createMime(filePath: string): Promise<string> {
        const mime = await fileTypeFromFile(filePath);
        if (typeof mime !== 'undefined') {
            return mime.mime;
        }

        switch (path.extname(filePath)) {
            case '.m2ts':
            case '.ts':
                return 'video/mp2t';
            default:
                throw new Error('MimeTypeError');
        }
    }

    /**
     * 指定した videoFileId の m3u8 形式プレイリスト文字列を取得する
     * @param host: string host
     * @param isSecure: boolean https 通信か
     * @param videoFileId: apid.VideoFileId
     * @return Promise<IPlayList | null>
     */
    public async getM3u8(host: string, isSecure: boolean, videoFileId: apid.VideoFileId): Promise<IPlayList | null> {
        const video = await this.videoFileDB.findId(videoFileId);
        if (video === null || typeof video.recordedId === 'undefined') {
            return null;
        }

        const recorded = await this.recordedDB.findId(video?.recordedId);
        if (recorded === null) {
            return null;
        }

        return {
            name: encodeURIComponent(path.basename(video.filePath) + '.m3u8'),
            playList: this.apiUtil.createM3U8PlayListStr({
                host: host,
                isSecure: isSecure,
                name: recorded.name,
                duration: Math.floor(recorded.duration / 1000),
                baseUrl: `/api/videos/${videoFileId}`,
            }),
        };
    }

    /**
     * 指定した video file id のファイルを削除
     * @param videoFileId: apid.VideoFileId
     * @return Promise<void>
     */
    public async deleteVideoFile(videoFileId: apid.VideoFileId): Promise<void> {
        await this.ipc.recorded.deleteVideoFile(videoFileId);
    }

    /**
     * 指定した video file id のファイルの動画長を取得する
     * @param videoFileId: apid.VideoFileId
     * @return Promise<number> 秒
     */
    public async getDuration(videoFileId: apid.VideoFileId): Promise<number> {
        const video = await this.videoFileDB.findId(videoFileId);
        if (video === null) {
            throw new Error('VideoFileIsUndefined');
        }

        // 解析済みなら DB の実測値を使う (ffprobe を毎回走らせない)
        if (video.analyzedAt !== null && typeof video.duration === 'number' && video.duration > 0) {
            return video.duration;
        }

        const metadata = await this.analyzeMetadata(videoFileId);

        return metadata.duration === null ? 0 : metadata.duration;
    }

    /**
     * 指定した video file id のファイルに埋め込まれたチャプターを返す
     * チャプターは DB に持っておらず、要求のたびに ffprobe で読み出す
     * (エンコード済みファイル 1 本あたり数十 ms で終わる軽い処理のため)
     * @param videoFileId: apid.VideoFileId
     * @return Promise<apid.VideoChapter[]> チャプターが無い場合は空配列
     */
    public async getChapters(videoFileId: apid.VideoFileId): Promise<apid.VideoChapter[]> {
        const filePath = await this.getExistingFilePath(videoFileId);

        return await this.videoUtil.getChapters(filePath);
    }

    /** Read the generated scene manifest for the recording that owns this video file. */
    public async getSceneSearch(videoFileId: apid.VideoFileId): Promise<apid.VideoSceneSearch | null> {
        const videoFile = await this.videoFileDB.findId(videoFileId);
        if (videoFile === null) throw new Error('VideoFileIsUndefined');
        const root = this.configuration.getConfig().thumbnailStorageRoot || this.configuration.getConfig().thumbnail;
        const manifestPath = path.join(root, `${videoFile.recordedId}.tile.json`);
        const tilePath = path.join(root, `${videoFile.recordedId}.tile.webp`);
        try {
            const [manifestText] = await Promise.all([fs.readFile(manifestPath, 'utf8'), fs.access(tilePath)]);
            const manifest = JSON.parse(manifestText) as Partial<apid.VideoSceneSearch>;
            if (
                manifest.version !== 1 ||
                manifest.intervalSeconds !== 10 ||
                manifest.frameWidth !== 320 ||
                manifest.frameHeight !== 180 ||
                !Number.isSafeInteger(manifest.columns) ||
                !Number.isSafeInteger(manifest.rows) ||
                !Number.isSafeInteger(manifest.frameCount) ||
                !Array.isArray(manifest.timestamps) ||
                manifest.timestamps.length !== manifest.frameCount ||
                manifest.timestamps.some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0)
            )
                return null;
            return { ...manifest, tileUrl: `/api/videos/${videoFileId}/scenes/tile` } as apid.VideoSceneSearch;
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
            throw err;
        }
    }

    /** Resolve the recording-owned WebP only after resolving videoFileId through the database. */
    public async getSceneTilePath(videoFileId: apid.VideoFileId): Promise<string | null> {
        const videoFile = await this.videoFileDB.findId(videoFileId);
        if (videoFile === null) throw new Error('VideoFileIsUndefined');
        const root = this.configuration.getConfig().thumbnailStorageRoot || this.configuration.getConfig().thumbnail;
        const tilePath = path.join(root, `${videoFile.recordedId}.tile.webp`);
        try {
            await fs.access(tilePath);
            return tilePath;
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
            throw err;
        }
    }

    /**
     * 指定した video file id のファイルの音声トラック一覧を返す
     * @param videoFileId: apid.VideoFileId
     * @return Promise<apid.VideoAudioTrack[]>
     */
    public async getAudioTracks(videoFileId: apid.VideoFileId): Promise<apid.VideoAudioTrack[]> {
        const video = await this.videoFileDB.findId(videoFileId);
        if (video === null) {
            throw new Error('VideoFileIsUndefined');
        }
        const filePath = await this.getExistingFilePath(videoFileId);
        const recorded = await this.recordedDB.findId(video.recordedId);
        const option = { isRecording: recorded?.isRecording === true } as { isRecording: boolean; serviceId?: number };
        if (video.type === 'ts' && recorded?.recordAllServices === true) {
            option.serviceId = recorded.recordedServiceId ?? undefined;
        }
        return await this.videoUtil.getAudioTracks(filePath, option);
    }

    /**
     * Operator プロセスへ CM 検出を依頼する。
     * @param videoFileId: apid.VideoFileId
     * @return Promise<void>
     */
    public async detectCm(videoFileId: apid.VideoFileId): Promise<void> {
        const video = await this.videoFileDB.findId(videoFileId);
        if (video === null) throw new Error('VideoFileIsUndefined');
        if (video.type !== 'ts') throw new Error('VideoFileIsNotTs');
        if (this.configuration.getConfig().cmDetection?.enabled !== true) throw new Error('CmDetectionDisabled');
        const chapters = await this.getChapters(videoFileId);
        if (chapters.length > 0) throw new Error('VideoFileAlreadyHasChapters');
        await this.ipc.cmDetection.add(videoFileId);
    }

    /**
     * video file id から実ファイルのパスを解決する
     * @param videoFileId: apid.VideoFileId
     * @return Promise<string>
     * @throws VideoFileIsUndefined ファイルが DB に無い、またはパスを解決できない
     */
    private async getExistingFilePath(videoFileId: apid.VideoFileId): Promise<string> {
        const filePath = await this.videoUtil.getFullFilePathFromId(videoFileId);
        if (filePath === null) {
            throw new Error('VideoFileIsUndefined');
        }

        return filePath;
    }

    /**
     * 指定した video file id のメタデータを返す。未解析ならその場で解析する
     * @param videoFileId: apid.VideoFileId
     * @return Promise<VideoFileMetadataResult>
     */
    public async getMetadata(videoFileId: apid.VideoFileId): Promise<VideoFileMetadataResult> {
        const video = await this.videoFileDB.findId(videoFileId);
        if (video === null) {
            throw new Error('VideoFileIsUndefined');
        }

        return video.analyzedAt === null
            ? await this.analyzeMetadata(videoFileId)
            : this.analyzeModel.toMetadataResult(video);
    }

    /**
     * 指定した video file id の実ファイルを ffprobe で解析して DB に保存する
     * 実処理は Operator (取り込み時) と共通の VideoFileAnalyzeModel に委譲する
     * @param videoFileId: apid.VideoFileId
     * @return Promise<VideoFileMetadataResult>
     */
    public async analyzeMetadata(videoFileId: apid.VideoFileId): Promise<VideoFileMetadataResult> {
        const metadata = await this.analyzeModel.analyzeMetadata(videoFileId);
        const videoFile = await this.videoFileDB.findId(videoFileId);
        if (videoFile !== null) {
            await this.ipc.thumbnail.add(videoFile.recordedId);
        }
        return metadata;
    }

    /**
     * 未解析の録画ファイルをまとめて解析する
     * @param limit: number | undefined 一度に解析する上限件数
     * @return Promise<AnalyzeVideoFilesResult>
     */
    public async analyzeAllMetadata(limit?: number): Promise<AnalyzeVideoFilesResult> {
        const max = Math.min(
            typeof limit === 'number' && limit > 0 ? Math.floor(limit) : VideoApiModel.ANALYZE_DEFAULT_LIMIT,
            VideoApiModel.ANALYZE_MAX_LIMIT,
        );

        const targets = await this.videoFileDB.findWithoutMetadata(max);

        let analyzed = 0;
        let failed = 0;
        for (const target of targets) {
            try {
                await this.analyzeMetadata(target.id);
                analyzed++;
            } catch (err: any) {
                // 1 件失敗しても残りは続行する (ファイル欠損・壊れた TS など)
                // 全件失敗する設定不備 (ffprobe のパス誤り・録画ディレクトリ名の不一致) に気付けるよう
                // 先頭数件だけ理由を残す
                failed++;
                if (failed <= VideoApiModel.ANALYZE_LOG_LIMIT) {
                    this.log?.system.warn(
                        `video file metadata analysis failed: videoFileId ${target.id}: ${err?.message ?? err}`,
                    );
                }
            }
        }

        return {
            analyzed: analyzed,
            failed: failed,
            remaining: await this.videoFileDB.countWithoutMetadata(),
        };
    }

    /**
     * TS (PSI/SI) の解析状況を返す
     * エンコード済みファイルには PSI/SI が無いため、TS ファイルのみを母数にする
     * @return Promise<VideoFileMetadataStatus>
     */
    public async getTsInfoStatus(): Promise<VideoFileMetadataStatus> {
        const total = await this.videoFileTsInfoDB.countAnalyzableVideoFiles();
        const unanalyzed = await this.videoFileTsInfoDB.countWithoutTsInfo();

        return {
            total: total,
            analyzed: total - unanalyzed,
            unanalyzed: unanalyzed,
        };
    }

    /**
     * まだ TS 解析していない録画ファイルをまとめて解析する
     * @param limit: number | undefined 一度に解析する上限件数
     * @return Promise<AnalyzeVideoFilesResult>
     */
    public async analyzeAllTsInfo(limit?: number): Promise<AnalyzeVideoFilesResult> {
        const max = Math.min(
            typeof limit === 'number' && limit > 0 ? Math.floor(limit) : VideoApiModel.ANALYZE_DEFAULT_LIMIT,
            VideoApiModel.ANALYZE_MAX_LIMIT,
        );

        const targets = await this.videoFileTsInfoDB.findWithoutTsInfo(max);

        let analyzed = 0;
        let failed = 0;
        for (const target of targets) {
            try {
                await this.analyzeModel.analyzeTsInfo(target.id);
                analyzed++;
            } catch (err: any) {
                // 1 件失敗しても残りは続行する (ファイル欠損・壊れた TS など)
                failed++;
                if (failed <= VideoApiModel.ANALYZE_LOG_LIMIT) {
                    this.log?.system.warn(`ts info analysis failed: videoFileId ${target.id}: ${err?.message ?? err}`);
                }
            }
        }

        return {
            analyzed: analyzed,
            failed: failed,
            remaining: await this.videoFileTsInfoDB.countWithoutTsInfo(),
        };
    }

    /**
     * TS ファイルを、解析済みかどうかに関わらず offset から順に強制的に再解析する。
     * 解析ロジック (例: PCR による録画開始時刻の補正) を更新した後、既存ファイルへ
     * 反映させたい場合に使う。呼び出し側は nextOffset が null になるまで呼び続ける
     * @param offset: number | undefined 開始位置 (省略時 0)
     * @param limit: number | undefined 一度に解析する上限件数
     * @return Promise<ReanalyzeTsInfoResult>
     */
    public async reanalyzeAllTsInfo(offset?: number, limit?: number): Promise<ReanalyzeTsInfoResult> {
        const max = Math.min(
            typeof limit === 'number' && limit > 0 ? Math.floor(limit) : VideoApiModel.ANALYZE_DEFAULT_LIMIT,
            VideoApiModel.ANALYZE_MAX_LIMIT,
        );
        const start = typeof offset === 'number' && offset > 0 ? Math.floor(offset) : 0;

        const targets = await this.videoFileTsInfoDB.findAllAnalyzable(max, start);

        let analyzed = 0;
        let failed = 0;
        for (const target of targets) {
            try {
                // 明示的な全件強制再解析なので、誤った番組情報を TS の内容で上書きする
                await this.analyzeModel.analyzeTsInfo(target.id, { overwriteProgramInfo: true });
                analyzed++;
            } catch (err: any) {
                // 1 件失敗しても残りは続行する (ファイル欠損・壊れた TS など)
                failed++;
                if (failed <= VideoApiModel.ANALYZE_LOG_LIMIT) {
                    this.log?.system.warn(
                        `ts info reanalysis failed: videoFileId ${target.id}: ${err?.message ?? err}`,
                    );
                }
            }
        }

        const total = await this.videoFileTsInfoDB.countAnalyzableVideoFiles();
        const nextOffset = start + targets.length;

        return {
            analyzed: analyzed,
            failed: failed,
            nextOffset: targets.length < max || nextOffset >= total ? null : nextOffset,
            total: total,
        };
    }

    /**
     * 録画ファイルのメタデータ解析状況を返す
     * @return Promise<VideoFileMetadataStatus>
     */
    public async getMetadataStatus(): Promise<VideoFileMetadataStatus> {
        const total = await this.videoFileDB.countAll();
        const unanalyzed = await this.videoFileDB.countWithoutMetadata();

        return {
            total: total,
            analyzed: total - unanalyzed,
            unanalyzed: unanalyzed,
        };
    }

    public async sendToKodi(
        host: string,
        isSecure: boolean,
        kodiName: string,
        videoFileId: apid.VideoFileId,
    ): Promise<void> {
        host = this.apiUtil.getHost(host);

        // kodiName で指定された kodi host を config から探す
        const config = this.configuration.getConfig();
        if (typeof config.kodiHosts === 'undefined') {
            throw new Error('KodiHostsIsUndefined');
        }
        const kodi = config.kodiHosts.find(k => {
            return k.name === kodiName;
        });
        if (typeof kodi === 'undefined') {
            throw new Error('KodiHostIsUndefined');
        }

        const videoFile = await this.videoFileDB.findId(videoFileId);
        if (videoFile === null) {
            throw new Error('VideoFileIsUndefined');
        }

        const source = `${isSecure ? 'https' : 'http'}://${host}/api/videos/${videoFileId}`;

        return this.apiUtil.sendToKodi(source, kodi);
    }
}
