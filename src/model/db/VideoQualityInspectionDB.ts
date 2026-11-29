import { inject, injectable } from 'inversify';
import { SelectQueryBuilder } from 'typeorm';
import VideoFile from '../../db/entities/VideoFile';
import VideoQualityInspectionRecord from '../../db/entities/VideoQualityInspection';
import Recorded from '../../db/entities/Recorded';
import RecordedSeriesLink from '../../db/entities/RecordedSeriesLink';
import { QUALITY_INSPECTION_STATES } from '../series/SeriesQualityInspectionPolicy';
import IDBOperator from './IDBOperator';
import IVideoQualityInspectionDB, {
    QualityInspectionCandidateRow,
    QualityInspectionPatch,
    QualityInspectionScopeFilter,
} from './IVideoQualityInspectionDB';

/**
 * 動画ファイルごとの録画品質の自動検査結果 (video_quality_inspection) のデータアクセス層
 */
@injectable()
export default class VideoQualityInspectionDB implements IVideoQualityInspectionDB {
    // IN 句のバインド変数上限 (SQLite は既定 999) を超えないように分割する単位
    private static readonly CHUNK_SIZE = 200;

    constructor(@inject('IDBOperator') private op: IDBOperator) {}

    /**
     * 動画ファイル 1 件の検査行を引く
     * @param videoFileId: number
     * @return Promise<VideoQualityInspectionRecord | null>
     */
    public async findByVideoFileId(videoFileId: number): Promise<VideoQualityInspectionRecord | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(VideoQualityInspectionRecord).findOne({ where: { videoFileId } });
    }

    /**
     * 複数の動画ファイルの検査行を CHUNK_SIZE 件ずつまとめて引く
     * @param videoFileIds: number[]
     * @return Promise<VideoQualityInspectionRecord[]>
     */
    public async findByVideoFileIds(videoFileIds: number[]): Promise<VideoQualityInspectionRecord[]> {
        const ids = [...new Set(videoFileIds)];
        if (ids.length === 0) return [];
        const c = await this.op.getConnection();
        const repo = c.getRepository(VideoQualityInspectionRecord);
        const rows: VideoQualityInspectionRecord[] = [];
        for (let i = 0; i < ids.length; i += VideoQualityInspectionDB.CHUNK_SIZE) {
            const chunk = ids.slice(i, i + VideoQualityInspectionDB.CHUNK_SIZE);
            const found = await repo
                .createQueryBuilder('inspection')
                .where('inspection.videoFileId IN (:...ids)', { ids: chunk })
                .getMany();
            rows.push(...found);
        }
        return rows;
    }

    /**
     * 検査行を保存する。同時に作られた場合の一意制約違反は既存行を更新して吸収する。
     * patch の undefined の項目は既存の値を残す
     * @param videoFileId: number
     * @param recordedId: number
     * @param patch: QualityInspectionPatch
     * @param now: number
     * @return Promise<void>
     */
    public async save(
        videoFileId: number,
        recordedId: number,
        patch: QualityInspectionPatch,
        now: number,
    ): Promise<void> {
        const c = await this.op.getConnection();
        const repo = c.getRepository(VideoQualityInspectionRecord);
        const values: Partial<VideoQualityInspectionRecord> = {
            state: patch.state,
            reason: patch.reason,
            attemptCount: patch.attemptCount,
            lastAttemptAt: patch.lastAttemptAt,
            nextAttemptAt: patch.nextAttemptAt,
            updatedAt: now,
        };
        if (patch.inspectedAt !== undefined) values.inspectedAt = patch.inspectedAt;
        if (patch.analysisVersion !== undefined) values.analysisVersion = patch.analysisVersion;
        if (patch.fileSize !== undefined) values.fileSize = patch.fileSize;
        if (patch.fileMtimeMs !== undefined) values.fileMtimeMs = patch.fileMtimeMs;
        if (patch.summaryJson !== undefined) values.summaryJson = patch.summaryJson;

        const current = await repo.findOne({ where: { videoFileId } });
        if (current !== null) {
            await repo.update({ id: current.id }, { ...values, recordedId });
            return;
        }
        try {
            await repo.save(repo.create({ videoFileId, recordedId, ...values, createdAt: now }));
        } catch (err) {
            const existing = await repo.findOne({ where: { videoFileId } });
            if (existing === null) throw err;
            await repo.update({ id: existing.id }, { ...values, recordedId });
        }
    }

    /**
     * running のまま残った行を pending へ戻す
     * @param now: number
     * @return Promise<number>
     */
    public async resetRunning(now: number): Promise<number> {
        const c = await this.op.getConnection();
        const result = await c
            .getRepository(VideoQualityInspectionRecord)
            .createQueryBuilder()
            .update()
            .set({ state: 'pending', updatedAt: now })
            .where('state = :state', { state: 'running' })
            .execute();

        return result.affected ?? 0;
    }

    /**
     * 検査状態ごとの件数を返す
     * @return Promise<Record<string, number>>
     */
    public async countByState(): Promise<Record<string, number>> {
        const c = await this.op.getConnection();
        const rows = await c
            .getRepository(VideoQualityInspectionRecord)
            .createQueryBuilder('inspection')
            .select('inspection.state', 'state')
            .addSelect('COUNT(inspection.id)', 'count')
            .groupBy('inspection.state')
            .getRawMany<{ state: string; count: number | string }>();

        const result: Record<string, number> = {};
        for (const state of QUALITY_INSPECTION_STATES) result[state] = 0;
        for (const row of rows) result[row.state] = Number(row.count);

        return result;
    }

    /**
     * 検査候補の動画ファイルを id 昇順で取る。録画中の録画は含めない
     * @param afterVideoFileId: number
     * @param limit: number
     * @param scope: QualityInspectionScopeFilter
     * @return Promise<QualityInspectionCandidateRow[]>
     */
    public async findCandidates(
        afterVideoFileId: number,
        limit: number,
        scope: QualityInspectionScopeFilter,
    ): Promise<QualityInspectionCandidateRow[]> {
        const qb = (await this.createCandidateQuery(afterVideoFileId, scope))
            .select('videoFile.id', 'videoFileId')
            .addSelect('videoFile.recordedId', 'recordedId')
            .addSelect('videoFile.parentDirectoryName', 'parentDirectoryName')
            .addSelect('videoFile.filePath', 'filePath')
            .addSelect('videoFile.type', 'type')
            .addSelect('videoFile.size', 'size')
            .addSelect('recorded.startAt', 'recordedStartAt')
            .addSelect('recorded.endAt', 'recordedEndAt')
            .orderBy('videoFile.id', 'ASC')
            .limit(limit);
        const rows = await qb.getRawMany<{
            videoFileId: number | string;
            recordedId: number | string;
            parentDirectoryName: string;
            filePath: string;
            type: string;
            size: number | string;
            recordedStartAt: number | string | null;
            recordedEndAt: number | string | null;
        }>();

        return rows.map(row => ({
            videoFileId: Number(row.videoFileId),
            recordedId: Number(row.recordedId),
            parentDirectoryName: row.parentDirectoryName,
            filePath: row.filePath,
            type: row.type,
            size: Number(row.size),
            recordedStartAt: row.recordedStartAt === null ? null : Number(row.recordedStartAt),
            recordedEndAt: row.recordedEndAt === null ? null : Number(row.recordedEndAt),
        }));
    }

    /**
     * 検査候補の動画ファイル数を数える (findCandidates と同じ条件。id の下限は 0)
     * @param scope: QualityInspectionScopeFilter
     * @return Promise<number>
     */
    public async countCandidates(scope: QualityInspectionScopeFilter): Promise<number> {
        return await (await this.createCandidateQuery(0, scope)).getCount();
    }

    /**
     * 検査候補の共通条件を組む (録画が録画中でない・id より後・絞り込み範囲)
     * @param afterVideoFileId: number
     * @param scope: QualityInspectionScopeFilter
     * @return Promise<SelectQueryBuilder<VideoFile>>
     */
    private async createCandidateQuery(
        afterVideoFileId: number,
        scope: QualityInspectionScopeFilter,
    ): Promise<SelectQueryBuilder<VideoFile>> {
        const c = await this.op.getConnection();
        const qb = c
            .getRepository(VideoFile)
            .createQueryBuilder('videoFile')
            .innerJoin(Recorded, 'recorded', 'recorded.id = videoFile.recordedId')
            .where('videoFile.id > :afterVideoFileId', { afterVideoFileId })
            // 録画中の録画は検査しない (追記中のファイルを読まない)
            .andWhere('recorded.isRecording = :isRecording', { isRecording: false });

        if (scope.scope === 'recorded') {
            const ids = positiveIds(scope.recordedIds);
            if (ids.length === 0) qb.andWhere('1 = 0');
            else qb.andWhere('videoFile.recordedId IN (:...recordedIds)', { recordedIds: ids });
        } else if (scope.scope === 'series') {
            const ids = positiveIds(scope.seriesIds);
            if (ids.length === 0) {
                qb.andWhere('1 = 0');
            } else {
                // 指定シリーズにリンク済みの録画だけに絞る
                const sub = qb
                    .subQuery()
                    .select('seriesLink.recordedId')
                    .from(RecordedSeriesLink, 'seriesLink')
                    .where('seriesLink.seriesId IN (:...seriesIds)')
                    .getQuery();
                qb.andWhere(`videoFile.recordedId IN ${sub}`).setParameter('seriesIds', ids);
            }
        }

        return qb;
    }
}

/**
 * 正の整数の ID だけを重複なく残す
 * @param value: number[] | undefined
 * @return number[]
 */
function positiveIds(value: number[] | undefined): number[] {
    if (Array.isArray(value) === false) return [];

    return [...new Set(value.filter(x => typeof x === 'number' && Number.isInteger(x) && x > 0))];
}
