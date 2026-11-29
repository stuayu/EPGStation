import { inject, injectable } from 'inversify';
import { promises as fs } from 'fs';
import * as path from 'path';
import type { RecordedQualityInspection } from '../../../api';
import VideoFile from '../../db/entities/VideoFile';
import IVideoUtil, { VideoDetailInfo } from '../api/video/IVideoUtil';
import type { QualityInspectionCandidateRow } from '../db/IVideoQualityInspectionDB';
import { QualityInspectionSummary } from '../series/SeriesQualityInspectionPolicy';
import IVideoQualityInspectModel, { QualityFileStat, QualityInspectOutcome } from './IVideoQualityInspectModel';

/**
 * 録画ファイルの軽量検査 (Stage 2) の実装。
 * stat はファイル内容を読まず、ffprobe は既存の IVideoUtil.getDetailedInfo (有限 timeout つき) をそのまま使う。
 * 範囲検査 (inspectedRangeClean) はしないので null のまま返す
 */
@injectable()
export default class VideoQualityInspectModel implements IVideoQualityInspectModel {
    // 検査範囲の再生時間が録画予定の何割に届けば「尺が妥当」とみなすか (TS の途中切れを見分ける下限)
    private static readonly MIN_DURATION_RATIO = 0.8;

    constructor(@inject('IVideoUtil') private videoUtil: IVideoUtil) {}

    /**
     * 保存先のディレクトリとファイルを stat で確かめる
     * @param file: QualityInspectionCandidateRow
     * @return Promise<QualityFileStat>
     */
    public async stat(file: QualityInspectionCandidateRow): Promise<QualityFileStat> {
        const filePath = this.resolvePath(file);
        if (filePath === null) return { kind: 'offline' };

        // 保存先のディレクトリ自体が見えないなら、ファイルの有無ではなく保存先の切断として扱う
        try {
            const dir = await fs.stat(path.dirname(filePath));
            if (!dir.isDirectory()) return { kind: 'offline' };
        } catch {
            return { kind: 'offline' };
        }

        try {
            const stat = await fs.stat(filePath);
            if (!stat.isFile()) return { kind: 'missing', path: filePath };
            return { kind: 'ok', path: filePath, size: stat.size, mtimeMs: Math.trunc(stat.mtimeMs) };
        } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing', path: filePath };
            return { kind: 'offline' };
        }
    }

    /**
     * ffprobe でファイルの形式・コーデック・再生時間を調べ、検査の材料を作る
     * @param file: QualityInspectionCandidateRow
     * @param stat: { path, size, mtimeMs }
     * @param expectedMs: number | null
     * @return Promise<QualityInspectOutcome>
     */
    public async inspect(
        file: QualityInspectionCandidateRow,
        stat: { path: string; size: number; mtimeMs: number },
        expectedMs: number | null,
    ): Promise<QualityInspectOutcome> {
        let info: VideoDetailInfo;
        try {
            info = await this.videoUtil.getDetailedInfo(stat.path);
        } catch (err) {
            if (VideoQualityInspectModel.isTimeout(err)) return { kind: 'transient-failed', reason: 'timeout' };
            return { kind: 'analysis-failed', reason: 'ffprobe-error' };
        }

        const durationMs = info.duration > 0 ? Math.round(info.duration * 1000) : null;
        // TS は録画の途中で切れると長さが足りなくなる。エンコード済みは CM 削除などで短くなるので比べない
        const durationPlausible =
            durationMs !== null &&
            (expectedMs === null ||
                expectedMs <= 0 ||
                file.type !== 'ts' ||
                durationMs >= expectedMs * VideoQualityInspectModel.MIN_DURATION_RATIO);
        const inspection: RecordedQualityInspection = {
            fileExists: true,
            containerParsed: typeof info.formatName === 'string' && info.formatName !== '',
            hasVideoOrAudio: info.videoCodec !== null || info.audioCodec !== null,
            durationPlausible,
            // Stage 2 は範囲を読まないので未検査 (null)。false (異常あり) を見つけたときだけ入れる拡張点
            inspectedRangeClean: null,
        };
        const summary: QualityInspectionSummary = {
            inspection,
            formatName: info.formatName ?? null,
            videoCodec: info.videoCodec,
            audioCodec: info.audioCodec,
            width: info.width,
            height: info.height,
            durationMs,
            sizeBytes: stat.size,
            sizeMatchesDb: stat.size === file.size,
        };

        return { kind: 'inspected', inspection, summary };
    }

    /**
     * 動画ファイルの絶対パスを解決する (設定から保存先が外れていれば null)
     * @param file: QualityInspectionCandidateRow
     * @return string | null
     */
    private resolvePath(file: QualityInspectionCandidateRow): string | null {
        // IVideoUtil.getFullFilePathFromVideoFile() が見るのは保存先名とファイルの相対パスだけ
        const videoFile = { parentDirectoryName: file.parentDirectoryName, filePath: file.filePath } as VideoFile;
        return this.videoUtil.getFullFilePathFromVideoFile(videoFile);
    }

    /**
     * ffprobe の時間切れかどうか
     * @param err: unknown
     * @return boolean
     */
    private static isTimeout(err: unknown): boolean {
        if (err instanceof Error && err.name === 'FfprobeTimeoutError') return true;
        const message = err instanceof Error ? err.message : String(err);
        return /timed out|timeout/iu.test(message);
    }
}
