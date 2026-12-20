import { inject, injectable } from 'inversify';
import Recorded from '../../db/entities/Recorded';
import RecordedSeriesLink from '../../db/entities/RecordedSeriesLink';
import SeriesEpisode from '../../db/entities/SeriesEpisode';
import IRecordedDB from '../db/IRecordedDB';
import ISeriesBroadcastDB, { SyobocalBroadcastDraft } from '../db/ISeriesBroadcastDB';
import ISeriesDB from '../db/ISeriesDB';
import ILoggerModel from '../ILoggerModel';
import ILogger from '../ILogger';
import ISyobocalProgramLookup, { SyobocalProgramMatch } from '../metadata/syobocal/ISyobocalProgramLookup';
import IWorkDictionary from './IWorkDictionary';
import ISeriesRecordingRepairer, { SeriesRepairOutcome } from './ISeriesRecordingRepairer';
import ISeriesResolver, { SeriesResolveTrace } from './ISeriesResolver';
import { parseSeriesInfo } from './SeriesNormalizer';
import { hasOneExplicitEpisode, syobocalTitleProof } from './SyobocalEpisodeTitleProof';
import { classifyFailureReason, evaluateLinkCompleteness, SeriesRepairReason } from './SeriesRepairPolicy';
import { programConfidence } from './SeriesResolver';

// 補完の判定に使う話数の値 (SeriesEpisode の一部)
type EpisodeState = Pick<SeriesEpisode, 'id' | 'seriesId' | 'seasonNumber' | 'episodeNumber' | 'title'>;

/**
 * 録画 1 件の自動メタデータ補完 (SERIES-04)。
 *
 * 判定の情報源と優先順位 (既存の SeriesResolver の判定順と整合させる):
 *  1. 手動確定・手動紐付けは触らない (manualLock / matchMethod: manual)
 *  2. 未リンクの録画: SeriesResolver.resolve() を LLM 無し (skipLlm) で通す。確度の判定は既存の規則に従う
 *  3. リンク済みの録画: しょぼいカレンダーの放送予定 (局 + 開始時刻) を、確定済みの作品 TID が一致する場合だけ採る。
 *     別作品・別期の番組を時刻だけで採用しないため、TID の一致を条件にする
 *  4. 話数の番号: 放送予定の話数 > 録画タイトルの明示話数 (作品が確定しているので他の情報源と矛盾しない範囲で)
 *  5. サブタイトル・放送回: 作品辞書 (TID) 由来のみ。系列キー局の代用は別局の放送なので放送回に使わない
 *
 * 書き込みは欠落項目だけ。既存の seriesId / episodeId / broadcastId は変えない。
 * 書き込み直前に録画リンクを読み直し (CAS)、取得後に変わっていれば何も書かない。
 * 外部 API の失敗は例外ではなく transient-failed として返し、取得済みの値を null へ戻さない。
 */
@injectable()
export default class SeriesRecordingRepairer implements ISeriesRecordingRepairer {
    private log: ILogger;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IRecordedDB') private recordedDB: IRecordedDB,
        @inject('ISeriesDB') private seriesDB: ISeriesDB,
        @inject('ISeriesBroadcastDB') private broadcastDB: ISeriesBroadcastDB,
        @inject('ISeriesResolver') private resolver: ISeriesResolver,
        @inject('ISyobocalProgramLookup') private programLookup: ISyobocalProgramLookup,
        @inject('IWorkDictionary') private workDictionary: IWorkDictionary,
    ) {
        this.log = logger.getLogger();
    }

    /**
     * 録画 1 件を補完する
     * @param recordedId: number
     * @return Promise<SeriesRepairOutcome>
     */
    public async repair(recordedId: number): Promise<SeriesRepairOutcome> {
        const recorded = await this.recordedDB.findId(recordedId);
        if (recorded === null) return { state: 'excluded', reason: 'missing' };

        const link = await this.seriesDB.findLink(recordedId);
        if (link !== null && (link.manualLock === true || link.matchMethod === 'manual')) {
            return { state: 'manual-locked', reason: 'manual' };
        }

        return link === null ? await this.resolveUnlinked(recorded) : await this.fillLinked(recorded, link);
    }

    /**
     * 未リンクの録画 (未確定キュー) を、既存の判定で LLM 無しに解決し直す
     * @param recorded: Recorded
     * @return Promise<SeriesRepairOutcome>
     */
    private async resolveUnlinked(recorded: Recorded): Promise<SeriesRepairOutcome> {
        const pending = await this.seriesDB.findPendingMatchByRecordedId(recorded.id);
        if (pending === null) return { state: 'no-data', reason: 'not-queued' };

        const trace: SeriesResolveTrace = [];
        try {
            await this.resolver.resolve(
                {
                    recordedId: recorded.id,
                    title: recorded.name,
                    channelId: recorded.channelId,
                    startAt: recorded.startAt,
                    skipLlm: true,
                },
                trace,
            );
        } catch (err) {
            return this.transient(err instanceof Error ? err.message : String(err));
        }

        const link = await this.seriesDB.findLink(recorded.id);
        if (link !== null) return await this.evaluate(link, null);

        const after = await this.seriesDB.findPendingMatchByRecordedId(recorded.id);
        if (after !== null && after.reason === 'source-unavailable') {
            return this.transient(trace.map(step => step.output).join(' / '));
        }
        if (after !== null) return { state: 'no-data', reason: 'ambiguous' };

        return { state: 'no-data', reason: 'source-no-data' };
    }

    /**
     * リンク済みの録画の欠落項目 (話数・サブタイトル・放送回) を補完する
     * @param recorded: Recorded
     * @param link: RecordedSeriesLink 読み取り時点の録画リンク
     * @return Promise<SeriesRepairOutcome>
     */
    private async fillLinked(recorded: Recorded, link: RecordedSeriesLink): Promise<SeriesRepairOutcome> {
        const series = await this.seriesDB.getSeries(link.seriesId);
        if (series === null) return { state: 'excluded', reason: 'missing' };

        // 1. 放送予定 (局 + 開始時刻)。確定済みの作品 TID と一致する場合だけ使う
        let lookup;
        try {
            lookup = await this.programLookup.lookup(recorded.channelId, recorded.startAt);
        } catch (err) {
            return this.transient(err instanceof Error ? err.message : String(err));
        }
        if (lookup.unavailable === true) return this.transient(lookup.detail);
        const program = lookup.match;
        const sameWork = program !== null && series.syobocalTid !== null && program.tid === series.syobocalTid;

        // 2. 話数 (未設定の場合だけ決める)
        const parsed = parseSeriesInfo(recorded.name);
        let episode: EpisodeState | null =
            link.episodeId === null ? null : await this.seriesDB.findEpisodeById(link.episodeId);
        let episodeId: number | null = null;
        if (link.episodeId === null) {
            const episodeNumber =
                sameWork && program !== null && program.count !== null ? program.count : parsed.episodeNumber;
            if (episodeNumber !== null) {
                const found =
                    (await this.seriesDB.findEpisode(series.id, parsed.seasonNumber, episodeNumber)) ??
                    (await this.seriesDB.createEpisode({
                        seriesId: series.id,
                        seasonNumber: parsed.seasonNumber,
                        episodeNumber,
                        episodeLabel: parsed.episodeLabel,
                        title: null,
                        airedAt: recorded.startAt,
                        createdAt: Date.now(),
                        updatedAt: Date.now(),
                    }));
                episode = found;
                episodeId = found.id;
            }
        }

        // 3. サブタイトル (作品辞書由来のみ。話数共通の値として埋める)
        if (
            episode !== null &&
            episode.title === null &&
            series.syobocalTid !== null &&
            episode.episodeNumber !== null
        ) {
            let subTitle: string | null;
            try {
                subTitle = await this.workDictionary.lookupEpisodeTitle(series.syobocalTid, episode.episodeNumber);
            } catch (err) {
                return this.transient(err instanceof Error ? err.message : String(err));
            }
            if (subTitle !== null && subTitle.trim() !== '') {
                const proof =
                    sameWork &&
                    program?.viaKeyStation !== true &&
                    program?.exactStart === true &&
                    program.count === episode.episodeNumber &&
                    episode.seriesId === series.id &&
                    parseSeriesInfo(series.title).seasonNumber === episode.seasonNumber &&
                    !parsed.isSpecial &&
                    hasOneExplicitEpisode(recorded.name) &&
                    parsed.episodeNumber === episode.episodeNumber
                        ? syobocalTitleProof(series.syobocalTid, episode.seasonNumber, episode.episodeNumber)
                        : null;
                const value =
                    proof === null ? { title: subTitle.trim() } : { title: subTitle.trim(), titleSyobocalKey: proof };
                await this.seriesDB.fillEpisodeMetadata(episode.id, value, Date.now());
                episode = (await this.seriesDB.findEpisodeById(episode.id)) ?? episode;
            }
        }

        // 4. 放送回 (自局の放送予定だけ。系列キー局の代用は別局の放送なので放送回にしない)
        const finalEpisodeId = episodeId ?? link.episodeId;
        const broadcast =
            link.broadcastId === null && sameWork && program !== null && program.viaKeyStation !== true
                ? SeriesRecordingRepairer.toBroadcastDraft(program, recorded.channelId, series.id, finalEpisodeId, link)
                : null;

        // 5. 書き込み (欠落項目がある場合だけ。書き込み直前の読み直しで変化を検出する)
        let broadcastSkipped = false;
        if (episodeId !== null || broadcast !== null) {
            const result = await this.broadcastDB.fillLinkMissing({
                recordedId: recorded.id,
                expected: link,
                episodeId,
                broadcast,
                now: Date.now(),
            });
            if (result.kind === 'conflict') {
                // 取得後に録画リンクが変わった (手動編集など)。今回は書かず、次回の判定で改めて見る
                this.log.system.warn(`series repair: skipped write (link changed) recordedId=${recorded.id}`);
                return { state: 'transient-failed', reason: 'write-conflict' };
            }
            broadcastSkipped = result.broadcastSkipped;
        }

        // 6. 補完後の状態を評価する
        const after = await this.seriesDB.findLink(recorded.id);
        if (after === null) return { state: 'excluded', reason: 'missing' };

        return await this.evaluate(after, broadcastSkipped ? 'broadcast-conflict' : null, program !== null);
    }

    /**
     * 補完後の録画リンクが揃っているかを判定する
     * @param link: RecordedSeriesLink
     * @param conflictReason: SeriesRepairReason | null 放送回の書き込みを見送った理由
     * @param hasProgram: boolean 放送予定が見つかっていたか (無ければ放送回の欠落は「情報源に無い」)
     * @return Promise<SeriesRepairOutcome>
     */
    private async evaluate(
        link: RecordedSeriesLink,
        conflictReason: SeriesRepairReason | null,
        hasProgram = true,
    ): Promise<SeriesRepairOutcome> {
        const series = await this.seriesDB.getSeries(link.seriesId);
        const episode: EpisodeState | null =
            link.episodeId === null ? null : await this.seriesDB.findEpisodeById(link.episodeId);
        const completeness = evaluateLinkCompleteness({
            link: { episodeId: link.episodeId, broadcastId: link.broadcastId },
            episode: episode === null ? null : { episodeNumber: episode.episodeNumber, title: episode.title },
            series: { syobocalTid: series?.syobocalTid ?? null },
        });
        if (completeness.complete) return { state: 'succeeded', reason: null };

        let reason: SeriesRepairReason = completeness.missing[0];
        if (reason === 'broadcast-missing' && (conflictReason !== null || hasProgram === false)) {
            reason = conflictReason ?? 'source-no-data';
        }

        return { state: 'no-data', reason: reason };
    }

    /**
     * 外部 API の失敗を一時失敗として返す (理由は説明文から分類する)
     * @param detail: string 失敗の説明
     * @return SeriesRepairOutcome
     */
    private transient(detail: string): SeriesRepairOutcome {
        this.log.system.warn(`series repair: transient failure (${detail})`);
        return { state: 'transient-failed', reason: classifyFailureReason(detail) };
    }

    /**
     * 放送予定から放送回の内容を組み立てる (resolver の linkToWork と同じ項目)
     * @return SyobocalBroadcastDraft
     */
    private static toBroadcastDraft(
        program: SyobocalProgramMatch,
        channelId: number,
        seriesId: number,
        episodeId: number | null,
        link: RecordedSeriesLink,
    ): SyobocalBroadcastDraft {
        return {
            seriesId,
            episodeId,
            channelId,
            startAt: program.startAt,
            endAt: program.endAt ?? null,
            syobocalPid: program.pid ?? null,
            syobocalTid: program.tid,
            syobocalChId: program.chId ?? null,
            subTitle: program.subTitle ?? null,
            comment: program.comment ?? null,
            airType: link.airType,
            revision: program.revision ?? null,
            externalUpdatedAt: program.externalUpdatedAt ?? null,
            confidence: programConfidence(program),
        };
    }
}
