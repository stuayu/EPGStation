import { inject, injectable } from 'inversify';
import { constants, promises as fs } from 'fs';
import * as apid from '../../../../api';
import IRecordingSessionDB from '../../db/IRecordingSessionDB';
import { buildRecordedRecordingResultIndex } from '../recorded/RecordingResultIndex';
import { evaluateRecordedQuality } from '../../../util/RecordedQualityUtil';
import { selectSeriesRecordings } from '../../../util/SeriesRecordingSelector';
import { isFeatureEnabled } from '../../FeatureFlags';
import IConfiguration from '../../IConfiguration';
import ISeriesDB from '../../db/ISeriesDB';
import ISeriesBroadcastDB from '../../db/ISeriesBroadcastDB';
import { resolveBroadcastComment } from '../../series/SeriesBroadcastComment';
import { resolveEpisodeDisplayTitle } from '../../series/SeriesEpisodeTitle';
import ISeriesEpisodesApiModel from './ISeriesEpisodesApiModel';
import IVideoUtil from '../video/IVideoUtil';
import VideoFile from '../../../db/entities/VideoFile';
import IEpisodeWatchStateDB from '../../db/IEpisodeWatchStateDB';
import { summarizeEpisodeWatch } from '../../series/EpisodeWatchStatus';

@injectable()
export default class SeriesEpisodesApiModel implements ISeriesEpisodesApiModel {
    constructor(
        @inject('IConfiguration') private config: IConfiguration,
        @inject('ISeriesDB') private db: ISeriesDB,
        @inject('ISeriesBroadcastDB') private broadcasts: ISeriesBroadcastDB,
        @inject('IVideoUtil') private videoUtil: IVideoUtil,
        @inject('IRecordingSessionDB') private recordingSessions: IRecordingSessionDB,
        @inject('IEpisodeWatchStateDB') private episodeWatch: IEpisodeWatchStateDB,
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
        const groups = new Map<number | null, typeof rows>();
        for (const row of rows) {
            const key = row.episodeNumber == null ? null : Number(row.episodeId);
            const list = groups.get(key) ?? [];
            list.push(row);
            groups.set(key, list);
        }
        const sorted = [...groups.entries()].sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : 0));
        const page = sorted.slice(offset, offset + limit);
        const pageRows = page.flatMap(([, values]) => values);
        const pageRecordedIds = pageRows.map(row => row.recordedId);
        const pageEpisodeIds = [...new Set(page.flatMap(([key]) => (key === null ? [] : [key])))];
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
        for (const recorded of details.recorded) {
            recorded.videoFiles = (recorded.videoFiles ?? []).filter(file => available.has(file.id));
        }
        const recordings = new Map(details.recorded.map(item => [Number(item.id), item]));
        const byBroadcast = new Map(broadcastItems.map(item => [Number(item.id), item]));
        const episodes: apid.SeriesEpisodeGroup[] = page.map(([key, items]) => {
            const candidates = selectSeriesRecordings(
                items.flatMap(row => {
                    const rec = recordings.get(Number(row.recordedId));
                    if (!rec) return [];
                    const quality = evaluateRecordedQuality({
                        dropLog: rec.dropLogFile ?? null,
                        recordingResult: recordingResults.get(rec.id) ?? null,
                        source: 'local',
                    });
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
            const broadcastGroups = new Map<number | null, apid.SeriesEpisodeBroadcast>();
            for (const row of items) {
                const selected = ranked.get(Number(row.recordedId));
                const rec = recordings.get(Number(row.recordedId));
                if (!selected || !rec) continue;
                const broadcast = row.broadcastId == null ? undefined : byBroadcast.get(Number(row.broadcastId));
                const id = broadcast?.id ?? null;
                let group = broadcastGroups.get(id);
                if (!group) {
                    group = {
                        broadcastId: id,
                        channelId: broadcast ? Number(broadcast.channelId) : null,
                        channelName: broadcast ? row.channelName : null,
                        startAt: broadcast ? Number(broadcast.startAt) : null,
                        airType: broadcast?.airType ?? 'unknown',
                        broadcastComment: broadcast ? resolveBroadcastComment(broadcast) : null,
                        // 放送回のサブタイトルを優先し、無ければ話数共通のタイトル
                        subTitle: resolveEpisodeDisplayTitle(row.broadcastSubTitle, row.episodeTitle),
                        recordings: [],
                    };
                    broadcastGroups.set(id, group);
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
            // 話数の見出しは最も再生される録画 (最良候補) の放送回のサブタイトルを優先する
            const bestRow = candidates[0]
                ? items.find(row => Number(row.recordedId) === candidates[0].recordedId)
                : undefined;
            const titleRow = bestRow ?? first;
            return {
                episodeId: key,
                number: key === null ? null : Number(first.episodeNumber),
                title:
                    key === null ? null : resolveEpisodeDisplayTitle(titleRow.broadcastSubTitle, titleRow.episodeTitle),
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
