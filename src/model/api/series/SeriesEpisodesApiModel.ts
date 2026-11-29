import { inject, injectable } from 'inversify';
import { constants, promises as fs } from 'fs';
import * as apid from '../../../../api';
import IRecordingSessionDB from '../../db/IRecordingSessionDB';
import { buildRecordedRecordingResultIndex } from '../recorded/RecordingResultIndex';
import { evaluateRecordedQuality } from '../../../util/RecordedQualityUtil';
import type { RecordedQuality } from '../../../../api';
import IVideoQualityInspectionDB, { QualityInspectionRows } from '../../db/IVideoQualityInspectionDB';
import {
    QUALITY_INSPECTION_ANALYSIS_VERSION,
    QUALITY_UNKNOWN_REASON_CODES,
    qualityEvidenceForRecorded,
} from '../../series/SeriesQualityInspectionPolicy';
import { selectSeriesRecordings } from '../../../util/SeriesRecordingSelector';
import { isFeatureEnabled } from '../../FeatureFlags';
import IConfiguration from '../../IConfiguration';
import ISeriesDB, { SeriesRecordedRow } from '../../db/ISeriesDB';
import ISeriesBroadcastDB from '../../db/ISeriesBroadcastDB';
import { resolveBroadcastComment } from '../../series/SeriesBroadcastComment';
import { resolveEpisodeDisplayTitle } from '../../series/SeriesEpisodeTitle';
import ISeriesEpisodesApiModel from './ISeriesEpisodesApiModel';
import IVideoUtil from '../video/IVideoUtil';
import VideoFile from '../../../db/entities/VideoFile';
import IEpisodeWatchStateDB from '../../db/IEpisodeWatchStateDB';
import { summarizeEpisodeWatch } from '../../series/EpisodeWatchStatus';

/**
 * 録画品質が unknown のときの不足理由コード (qualityReasonCodes)。判定が unknown でなければ空配列
 * @param quality: RecordedQuality
 * @return apid.RecordedQualityReasonCode[]
 */
function qualityReasonCodesOf(quality: RecordedQuality): RecordedQuality['reasons'][number]['code'][] {
    if (quality.level !== 'unknown') return [];
    const codes = quality.reasons.map(reason => reason.code);
    return [...new Set(codes.filter(code => QUALITY_UNKNOWN_REASON_CODES.includes(code)))];
}

/**
 * 話数グループを作る途中の集計単位 (話数が確定したものと、話数不明の録画の束)
 */
interface EpisodeGroupBucket {
    key: string;
    episodeId: number | null;
    rows: SeriesRecordedRow[];
}

/**
 * 録画行の話数が確定しているときだけ話数 ID を返す。話数不明 (話数番号か話数 ID が無い) は null
 * @param row: SeriesRecordedRow 録画 1 件のシリーズ紐付け行
 * @return number | null 確定した話数 ID
 */
function confirmedEpisodeIdOf(row: SeriesRecordedRow): number | null {
    return row.episodeNumber == null || row.episodeId == null ? null : Number(row.episodeId);
}

/**
 * 話数グループの一意キーを決める。話数が確定していれば話数 ID (`e:`)。
 * 話数不明は同じ放送回を指す録画だけを束ね (`b:`)、放送回も無ければ録画ごとに分ける (`r:`)
 * @param row: SeriesRecordedRow 録画 1 件のシリーズ紐付け行
 * @return string グループキー
 */
function episodeGroupKeyOf(row: SeriesRecordedRow): string {
    const episodeId = confirmedEpisodeIdOf(row);
    if (episodeId !== null) return `e:${episodeId}`;
    return row.broadcastId == null ? `r:${row.recordedId}` : `b:${row.broadcastId}`;
}

@injectable()
export default class SeriesEpisodesApiModel implements ISeriesEpisodesApiModel {
    constructor(
        @inject('IConfiguration') private config: IConfiguration,
        @inject('ISeriesDB') private db: ISeriesDB,
        @inject('ISeriesBroadcastDB') private broadcasts: ISeriesBroadcastDB,
        @inject('IVideoUtil') private videoUtil: IVideoUtil,
        @inject('IRecordingSessionDB') private recordingSessions: IRecordingSessionDB,
        @inject('IEpisodeWatchStateDB') private episodeWatch: IEpisodeWatchStateDB,
        @inject('IVideoQualityInspectionDB') private qualityInspections: IVideoQualityInspectionDB,
    ) {}

    /**
     * 話数単位で録画候補を取得する。
     * 録画品質は RecordedQualityUtil.evaluateRecordedQuality() で決め、並びも同じ結果で決める
     * @param seriesId: number
     * @param offset: number
     * @param limit: number
     * @param userId: 視聴状態の手動設定を引く利用者 (認証無効・匿名時は null)
     * @return Promise<apid.SeriesEpisodesResult | null> シリーズが無い場合は null
     */
    public async list(
        seriesId: number,
        offset: number,
        limit: number,
        userId: number | null = null,
    ): Promise<apid.SeriesEpisodesResult | null> {
        if (!isFeatureEnabled(this.config.getConfig(), 'seriesLibrary'))
            throw new Error('SeriesLibraryFeatureIsDisabled');
        if (!(await this.db.getSeries(seriesId))) return null;
        offset = Math.max(0, Math.floor(offset));
        limit = Math.min(100, Math.max(1, Math.floor(limit)));
        const rows = await this.db.listRecorded(seriesId);
        const groups = new Map<string, EpisodeGroupBucket>();
        for (const row of rows) {
            const key = episodeGroupKeyOf(row);
            let bucket = groups.get(key);
            if (!bucket) {
                bucket = { key, episodeId: confirmedEpisodeIdOf(row), rows: [] };
                groups.set(key, bucket);
            }
            bucket.rows.push(row);
        }
        // 話数が確定したグループを先に、話数不明のグループを後ろに置く (それぞれ listRecorded の並び順を保つ)
        const groupList = [...groups.values()];
        const sorted = [
            ...groupList.filter(bucket => bucket.episodeId !== null),
            ...groupList.filter(bucket => bucket.episodeId === null),
        ];
        const page = sorted.slice(offset, offset + limit);
        const pageRows = page.flatMap(bucket => bucket.rows);
        const pageRecordedIds = pageRows.map(row => row.recordedId);
        const pageEpisodeIds = [
            ...new Set(page.flatMap(bucket => (bucket.episodeId === null ? [] : [bucket.episodeId]))),
        ];
        const [details, broadcastItems, recordingResults, manualRows] = await Promise.all([
            this.db.findEpisodeRecordingDetails(pageRecordedIds),
            this.broadcasts.findByIds([
                ...new Set(pageRows.flatMap(row => (row.broadcastId == null ? [] : [row.broadcastId]))),
            ]),
            this.findRecordingResults(pageRecordedIds),
            this.episodeWatch.findManualStates(userId, pageEpisodeIds),
        ]);
        // 手動設定は話数ごとに最後に更新された行を採る (共有枠は同じ話数の行が複数残ることがある)
        const manualByEpisode = new Map<number, { status: 'watched' | 'unwatched'; updatedAt: number }>();
        for (const row of manualRows) {
            const id = Number(row.episodeId);
            const current = manualByEpisode.get(id);
            if (!current || Number(row.updatedAt) > current.updatedAt)
                manualByEpisode.set(id, { status: row.status, updatedAt: Number(row.updatedAt) });
        }
        // 保存先が切断・削除されているファイルを除き、同時アクセス数も制限する。
        const files = details.recorded.flatMap(recorded => recorded.videoFiles ?? []);
        const available = new Set<number>();
        for (let i = 0; i < files.length; i += 16) {
            await Promise.all(
                files.slice(i, i + 16).map(async file => {
                    if (await this.isAvailable(file)) available.add(file.id);
                }),
            );
        }
        // 判定材料: 検査行はページ分をまとめて 1 クエリで引く (録画ごとに問い合わせない)。
        // 保存先の切断 (録画の全ファイルが読めない) と検査は、絞り込む前の動画ファイルで数える
        const inspectionRows: QualityInspectionRows = new Map(
            (await this.qualityInspections.findByVideoFileIds(files.map(file => file.id))).map(row => [
                Number(row.videoFileId),
                row,
            ]),
        );
        const allFilesByRecorded = new Map(
            details.recorded.map(recorded => [Number(recorded.id), recorded.videoFiles ?? []]),
        );
        const storageOffline = new Set<number>();
        for (const [recordedId, all] of allFilesByRecorded) {
            if (all.length > 0 && all.every(file => !available.has(file.id))) storageOffline.add(recordedId);
        }
        for (const recorded of details.recorded) {
            recorded.videoFiles = (recorded.videoFiles ?? []).filter(file => available.has(file.id));
        }
        const recordings = new Map(details.recorded.map(item => [Number(item.id), item]));
        // 録画ごとの品質判定 (検査材料つき)。候補の並びと表示の両方がこの結果を使う
        const qualities = new Map<number, RecordedQuality>();
        for (const rec of details.recorded) {
            const evidence = qualityEvidenceForRecorded(
                allFilesByRecorded.get(Number(rec.id)) ?? [],
                inspectionRows,
                QUALITY_INSPECTION_ANALYSIS_VERSION,
            );
            qualities.set(
                Number(rec.id),
                evaluateRecordedQuality({
                    dropLog: rec.dropLogFile ?? null,
                    recordingResult: recordingResults.get(rec.id) ?? null,
                    source: 'local',
                    inspection: evidence.inspection,
                    storageOffline: storageOffline.has(Number(rec.id)),
                    analysisFailed: evidence.analysisFailed,
                }),
            );
        }
        const byBroadcast = new Map(broadcastItems.map(item => [Number(item.id), item]));
        const episodes: apid.SeriesEpisodeGroup[] = page.map(bucket => {
            const { episodeId: key, rows: items } = bucket;
            const candidates = selectSeriesRecordings(
                items.flatMap(row => {
                    const rec = recordings.get(Number(row.recordedId));
                    if (!rec) return [];
                    const quality = qualities.get(Number(rec.id))!;
                    return [
                        {
                            recordedId: rec.id,
                            source: 'local' as const,
                            playable: (rec.videoFiles?.length ?? 0) > 0,
                            online: true,
                            qualityLevel: quality.level,
                            videoFiles: rec.videoFiles ?? [],
                        },
                    ];
                }),
            );
            const ranked = new Map(candidates.map((candidate, index) => [candidate.recordedId, { candidate, index }]));
            const broadcastGroups = new Map<string, apid.SeriesEpisodeBroadcast>();
            for (const row of items) {
                const selected = ranked.get(Number(row.recordedId));
                const rec = recordings.get(Number(row.recordedId));
                if (!selected || !rec) continue;
                const broadcast = row.broadcastId == null ? undefined : byBroadcast.get(Number(row.broadcastId));
                // 放送回が無い録画は録画ごとに分ける (放送回不明を 1 グループへ束ねない)
                const broadcastGroupKey = broadcast ? `b:${broadcast.id}` : `r:${row.recordedId}`;
                let group = broadcastGroups.get(broadcastGroupKey);
                if (!group) {
                    group = broadcast
                        ? {
                              broadcastId: Number(broadcast.id),
                              broadcastGroupKey,
                              // 放送回があるときだけ放送予定由来の値。局名は放送回に無いため録画の値を使う
                              metadataStatus: 'confirmed',
                              channelId: Number(broadcast.channelId),
                              channelName: row.channelName || null,
                              startAt: Number(broadcast.startAt),
                              airType: broadcast.airType ?? 'unknown',
                              broadcastComment: resolveBroadcastComment(broadcast),
                              // 放送回のサブタイトルを優先し、無ければ話数共通のタイトル
                              subTitle: resolveEpisodeDisplayTitle(row.broadcastSubTitle, row.episodeTitle),
                              recordings: [],
                          }
                        : {
                              // 放送回が無い録画は録画由来の局・開始時刻だけを出し、放送予定で確認済みとは扱わない
                              broadcastId: null,
                              broadcastGroupKey,
                              metadataStatus: 'recording-only',
                              channelId: row.channelId == null ? null : Number(row.channelId),
                              channelName: row.channelName || null,
                              startAt: row.startAt == null ? null : Number(row.startAt),
                              airType: 'unknown',
                              broadcastComment: null,
                              // 放送回固有のサブタイトルは無いため、確定した話数の共通タイトルだけを使う
                              subTitle: resolveEpisodeDisplayTitle(null, row.episodeTitle),
                              recordings: [],
                          };
                    broadcastGroups.set(broadcastGroupKey, group);
                }
                group.recordings.push({
                    recordedId: rec.id,
                    videoFiles: (rec.videoFiles ?? []).map(f => ({
                        id: f.id,
                        type: f.type,
                        name: f.name,
                        size: Number(f.size),
                        width: f.width,
                        height: f.height,
                        bitRate: f.bitRate,
                    })),
                    qualityLevel: selected.candidate.qualityLevel,
                    ...(selected.candidate.qualityLevel === 'unknown'
                        ? { qualityReasonCodes: qualityReasonCodesOf(qualities.get(Number(rec.id))!) }
                        : {}),
                    source: 'local',
                    reasons: selected.candidate.reasons,
                });
            }
            for (const group of broadcastGroups.values())
                group.recordings.sort((a, b) => ranked.get(a.recordedId)!.index - ranked.get(b.recordedId)!.index);
            const ids = new Set(items.map(row => Number(row.recordedId)));
            // 話数の視聴状態は、話数に紐付く全録画のファイル単位履歴と手動設定から求める (EpisodeWatchStatus と同じ関数)
            const summary = summarizeEpisodeWatch(
                details.histories
                    .filter(h => ids.has(Number(h.recordedId)))
                    .map(h => ({
                        recordedId: Number(h.recordedId),
                        videoFileId: Number(h.videoFileId),
                        status: h.status,
                        position: Number(h.position),
                        duration: Number(h.duration),
                        updatedAt: Number(h.updatedAt),
                    })),
                key === null ? null : (manualByEpisode.get(key) ?? null),
            );
            const first = items[0];
            const best = candidates[0] && recordings.get(candidates[0].recordedId);
            // 話数の見出しは最も再生される録画 (最良候補) の放送回のサブタイトルだけを使う。
            // 話数共通のタイトルは同じ話数の行ならどれでも同じ値なので、最良候補に無くても確認済みのものを使う
            const bestRow = candidates[0]
                ? items.find(row => Number(row.recordedId) === candidates[0].recordedId)
                : undefined;
            const episodeCommonTitle =
                items.map(row => row.episodeTitle).find(title => resolveEpisodeDisplayTitle(null, title) !== null) ??
                null;
            return {
                episodeId: key,
                episodeGroupKey: bucket.key,
                number: key === null ? null : Number(first.episodeNumber),
                title: key === null ? null : resolveEpisodeDisplayTitle(bestRow?.broadcastSubTitle, episodeCommonTitle),
                comment: key === null ? null : first.episodeComment,
                thumbnail: best?.thumbnails?.[0] ? `./api/thumbnails/${best.thumbnails[0].id}` : null,
                watchStatus: summary.hasState ? summary.status : null,
                broadcasts: [...broadcastGroups.values()],
            };
        });
        return { total: sorted.length, offset, limit, episodes };
    }

    /**
     * 録画 ID ごとの録画結果 (status と欠落秒数) をまとめて引く。
     * セッションと attempt をそれぞれ 1 クエリで取るので、件数が増えても N+1 にならない
     * @param recordedIds: number[] 対象の録画 ID
     * @return Promise<Map<number, apid.RecordedRecordingResult>> 録画結果が確定している録画だけを含む
     */
    private async findRecordingResults(recordedIds: number[]): Promise<Map<number, apid.RecordedRecordingResult>> {
        if (recordedIds.length === 0) return new Map();
        const sessions = await this.recordingSessions.findByRecordedIds(recordedIds);
        if (sessions.length === 0) return new Map();
        const attempts = await this.recordingSessions.findAttemptsBySessionIds(sessions.map(session => session.id));

        return buildRecordedRecordingResultIndex(sessions, attempts);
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
}
