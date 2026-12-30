import { inject, injectable } from 'inversify';
import { constants, promises as fs } from 'fs';
import * as apid from '../../../../api';
import Recorded from '../../../db/entities/Recorded';
import RecordingAttempt from '../../../db/entities/RecordingAttempt';
import RecordingSession from '../../../db/entities/RecordingSession';
import VideoFile from '../../../db/entities/VideoFile';
import IConfiguration from '../../IConfiguration';
import { isFeatureEnabled } from '../../FeatureFlags';
import IProgramDB from '../../db/IProgramDB';
import IRecordingSessionDB from '../../db/IRecordingSessionDB';
import ISeriesBroadcastDB from '../../db/ISeriesBroadcastDB';
import ISeriesDB from '../../db/ISeriesDB';
import ISeriesTotalEpisodes from '../../series/ISeriesTotalEpisodes';
import {
    buildSeriesCollection,
    CollectionRecordingStatus,
    FutureProgramCandidate,
    pickReplacementCandidates,
    SeriesCollectionSlot,
} from '../../series/SeriesCollection';
import { evaluateRecordedQuality } from '../../../util/RecordedQualityUtil';
import { buildRecordedRecordingResultIndex } from '../recorded/RecordingResultIndex';
import IVideoUtil from '../video/IVideoUtil';
import ISeriesCollectionApiModel from './ISeriesCollectionApiModel';
import IVideoQualityInspectionDB, { QualityInspectionRows } from '../../db/IVideoQualityInspectionDB';
import { qualityEvidenceForRecorded } from '../../series/SeriesQualityInspectionPolicy';

/**
 * シリーズの収集状況 API (話数ごとのヒートマップ用)。
 * - 材料の取得は一括で行う (話数・放送回・録画・ファイル・録画結果はそれぞれ定数回のクエリ。録画 1 件ごとには問い合わせない)
 * - 判定本体は SeriesCollection.buildSeriesCollection() (純粋関数)
 * - 再放送候補は提案のみ。予約・取り込み・元録画の削除は行わない
 */
@injectable()
export default class SeriesCollectionApiModel implements ISeriesCollectionApiModel {
    // IN 句のバインド変数上限 (SQLite は既定 999) を超えないように分割する単位
    private static readonly CHUNK_SIZE = 200;
    // 保存先ファイルの存在確認の同時実行数 (SeriesEpisodesApiModel と同じ)
    private static readonly FILE_CHECK_CONCURRENCY = 16;

    constructor(
        @inject('IConfiguration') private config: IConfiguration,
        @inject('ISeriesDB') private seriesDB: ISeriesDB,
        @inject('ISeriesBroadcastDB') private broadcasts: ISeriesBroadcastDB,
        @inject('ISeriesTotalEpisodes') private totalEpisodes: ISeriesTotalEpisodes,
        @inject('IVideoUtil') private videoUtil: IVideoUtil,
        @inject('IRecordingSessionDB') private recordingSessions: IRecordingSessionDB,
        @inject('IProgramDB') private programDB: IProgramDB,
        @inject('IVideoQualityInspectionDB') private qualityInspections: IVideoQualityInspectionDB,
    ) {}

    /**
     * シリーズの話数ごとの収集状態を返す
     * @param seriesId: number
     * @param now: number 判定時刻 (ms)
     * @return Promise<apid.SeriesCollection | null> シリーズが無い場合は null
     */
    public async get(seriesId: number, now: number = Date.now()): Promise<apid.SeriesCollection | null> {
        if (!isFeatureEnabled(this.config.getConfig(), 'seriesLibrary'))
            throw new Error('SeriesLibraryFeatureIsDisabled');
        const series = await this.seriesDB.getSeries(seriesId);
        if (!series) return null;

        const rows = await this.seriesDB.listRecorded(seriesId);
        const recordedIds = [...new Set(rows.map(row => Number(row.recordedId)))];
        const [episodes, broadcasts, totals, recorded, results] = await Promise.all([
            this.seriesDB.listEpisodesBySeriesId(seriesId),
            this.broadcasts.listBySeriesId(seriesId),
            this.totalEpisodes.resolve(series).catch(() => undefined),
            this.findRecorded(recordedIds),
            this.findRecordingResults(recordedIds),
        ]);
        const recordingStatus = await this.buildRecordingStatus(recorded, results);

        const result = buildSeriesCollection({
            rows,
            episodes: episodes.map(episode => ({
                id: Number(episode.id),
                seasonNumber: Number(episode.seasonNumber),
                episodeNumber: episode.episodeNumber == null ? null : Number(episode.episodeNumber),
                airedAt: episode.airedAt == null ? null : Number(episode.airedAt),
            })),
            broadcasts: broadcasts.map(broadcast => ({
                episodeId: broadcast.episodeId == null ? null : Number(broadcast.episodeId),
                startAt: Number(broadcast.startAt),
            })),
            recordingStatus,
            totalEpisodesBySeason: totals,
            now,
        });

        // 品質異常の話数だけ再放送候補を探す。EPG への問い合わせは作品ごとに 1 回
        const needsReplacement = result.slots.some(slot => this.needsReplacement(slot));
        const programs = needsReplacement ? await this.findFuturePrograms(series.title) : [];
        return {
            seriesId: Number(series.id),
            title: series.title,
            ...(programs === null ? { replacementSearchFailed: true } : {}),
            totalEpisodes: totals?.[1] ?? null,
            truncated: result.truncated,
            summary: result.summary,
            episodes: result.slots.map(slot => ({
                seasonNumber: slot.seasonNumber,
                episodeNumber: slot.episodeNumber,
                episodeId: slot.episodeId,
                state: slot.state,
                recordedCount: slot.recordedCount,
                playableCount: slot.playableCount,
                bestRecordedId: slot.bestRecordedId,
                listIndex: slot.listIndex,
                reasons: slot.reasons,
                replacements:
                    this.needsReplacement(slot) && programs !== null && programs.length > 0
                        ? pickReplacementCandidates(
                              programs,
                              series.normalizedTitle,
                              slot.episodeNumber!,
                              now,
                              slot.seasonNumber ?? 1,
                          )
                        : [],
            })),
        };
    }

    private needsReplacement(slot: SeriesCollectionSlot): boolean {
        return slot.state === 'quality-issue' && slot.episodeNumber !== null;
    }

    /**
     * 録画詳細 (ファイル・ドロップログ・サムネイル) を CHUNK_SIZE 件ずつまとめて取る
     * @param recordedIds: number[]
     * @return Promise<Recorded[]>
     */
    private async findRecorded(recordedIds: number[]): Promise<Recorded[]> {
        const recorded: Recorded[] = [];
        for (const chunk of chunks(recordedIds, SeriesCollectionApiModel.CHUNK_SIZE)) {
            const details = await this.seriesDB.findEpisodeRecordingDetails(chunk);
            recorded.push(...details.recorded);
        }
        return recorded;
    }

    /**
     * 録画結果 (status と欠落秒数) を CHUNK_SIZE 件ずつ引く。セッションと attempt をそれぞれまとめて取る
     * @param recordedIds: number[]
     * @return Promise<Map<number, apid.RecordedRecordingResult>>
     */
    private async findRecordingResults(recordedIds: number[]): Promise<Map<number, apid.RecordedRecordingResult>> {
        const sessions: RecordingSession[] = [];
        for (const chunk of chunks(recordedIds, SeriesCollectionApiModel.CHUNK_SIZE)) {
            sessions.push(...(await this.recordingSessions.findByRecordedIds(chunk)));
        }
        if (sessions.length === 0) return new Map();
        const attempts: RecordingAttempt[] = [];
        const sessionIds = sessions.map(session => session.id);
        for (const chunk of chunks(sessionIds, SeriesCollectionApiModel.CHUNK_SIZE)) {
            attempts.push(...(await this.recordingSessions.findAttemptsBySessionIds(chunk)));
        }
        return buildRecordedRecordingResultIndex(sessions, attempts);
    }

    /**
     * 録画ごとの保存先の有無と品質を求める。保存先が切断・削除されているファイルは再生候補にしない
     * @param recorded 録画 (ファイル・ドロップログ付き)
     * @param results 録画 ID → 録画結果
     * @return Promise<Map<number, CollectionRecordingStatus>>
     */
    private async buildRecordingStatus(
        recorded: Recorded[],
        results: Map<number, apid.RecordedRecordingResult>,
    ): Promise<Map<number, CollectionRecordingStatus>> {
        const files = recorded.flatMap(item => item.videoFiles ?? []);
        const available = await this.findAvailableFileIds(files);
        // 検査行は対象の動画ファイルをまとめて 1 回で引く (録画ごとに問い合わせない)
        const inspectionRows: QualityInspectionRows = new Map(
            (await this.qualityInspections.findByVideoFileIds(files.map(file => Number(file.id)))).map(row => [
                Number(row.videoFileId),
                row,
            ]),
        );
        const statuses = new Map<number, CollectionRecordingStatus>();
        for (const item of recorded) {
            const recordedId = Number(item.id);
            const allFiles = item.videoFiles ?? [];
            const videoFiles = allFiles.filter(file => available.has(Number(file.id)));
            const evidence = qualityEvidenceForRecorded(allFiles, inspectionRows);
            const quality = evaluateRecordedQuality({
                dropLog: item.dropLogFile ?? null,
                recordingResult: results.get(recordedId) ?? null,
                source: 'local',
                inspection: evidence.inspection,
                // 保存先が切断・削除されていて、録画のファイルが 1 つも読めない
                storageOffline: allFiles.length > 0 && videoFiles.length === 0,
                analysisFailed: evidence.analysisFailed,
            });
            statuses.set(recordedId, {
                playable: videoFiles.length > 0,
                qualityLevel: quality.level,
                videoFiles: videoFiles.map(file => ({
                    type: file.type,
                    width: file.width,
                    height: file.height,
                    bitRate: file.bitRate,
                })),
            });
        }
        return statuses;
    }

    /**
     * 実在して読めるファイルの ID を集める (同時実行数を制限する)
     * @param files: VideoFile[]
     * @return Promise<Set<number>>
     */
    private async findAvailableFileIds(files: VideoFile[]): Promise<Set<number>> {
        const available = new Set<number>();
        const concurrency = SeriesCollectionApiModel.FILE_CHECK_CONCURRENCY;
        for (let i = 0; i < files.length; i += concurrency) {
            await Promise.all(
                files.slice(i, i + concurrency).map(async file => {
                    if (await this.isAvailable(file)) available.add(Number(file.id));
                }),
            );
        }
        return available;
    }

    private async isAvailable(file: VideoFile): Promise<boolean> {
        try {
            const filePath = this.videoUtil.getFullFilePathFromVideoFile(file);
            if (filePath === null) return false;
            const stat = await fs.stat(filePath);
            if (!stat.isFile()) return false;
            await fs.access(filePath, constants.R_OK);
            return true;
        } catch {
            return false;
        }
    }

    /**
     * 再放送候補を探すため、作品名で EPG の番組を 1 回だけ検索する (MissingEpisodeApiModel と同じ検索条件)
     * @param keyword: string 作品名
     * @return Promise<FutureProgramCandidate[] | null> 検索に失敗した場合は null
     */
    private async findFuturePrograms(keyword: string): Promise<FutureProgramCandidate[] | null> {
        const searchOption: apid.RuleSearchOption = {
            keyword,
            name: true,
            GR: true,
            BS: true,
            CS: true,
            SKY: true,
            BS4K: true,
            CS4K: true,
        };
        for (let i = 1; i <= 40; i++) (searchOption as Record<string, unknown>)[`NW${i}`] = true;
        try {
            // Gガイドの補完番組は録画予約に使えないため候補から外す
            const programs = (await this.programDB.findRule({ searchOption })).filter(p => p.source !== 'gguide');
            return programs.map(program => ({
                id: Number(program.id),
                channelId: Number(program.channelId),
                name: program.name,
                startAt: Number(program.startAt),
                endAt: Number(program.endAt),
            }));
        } catch {
            return null;
        }
    }
}

/**
 * 配列を指定件数ずつに分ける
 * @param values: T[]
 * @param size: number
 * @return T[][]
 */
function chunks<T>(values: T[], size: number): T[][] {
    const result: T[][] = [];
    for (let i = 0; i < values.length; i += size) result.push(values.slice(i, i + size));
    return result;
}
