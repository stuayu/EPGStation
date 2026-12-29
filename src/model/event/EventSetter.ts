import { inject, injectable } from 'inversify';
import * as apid from '../../../api';
import IRecordedDB from '../db/IRecordedDB';
import { shouldSaveRecordedHistory } from '../operator/recording/RecordedHistoryEndAt';
import IVideoFileDB from '../db/IVideoFileDB';
import IProgramDB from '../db/IProgramDB';
import IChannelDB from '../db/IChannelDB';
import IConfigFile from '../IConfigFile';
import IConfiguration from '../IConfiguration';
import { DirectEncodeMark } from '../service/encode/AutoEncodeHandoff';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import INotificationDispatcher from '../notification/INotificationDispatcher';
import IIPCServer from '../ipc/IIPCServer';
import IExternalCommandManageModel from '../operator/externalCommand/IExternalCommandManageModel';
import IRecordedManageModel from '../operator/recorded/IRecordedManageModel';
import IRecordedTagManadeModel from '../operator/recordedTag/IRecordedTagManadeModel';
import IRecordingManageModel from '../operator/recording/IRecordingManageModel';
import IReservationManageModel from '../operator/reservation/IReservationManageModel';
import IThumbnailManageModel from '../operator/thumbnail/IThumbnailManageModel';
import IOperatorEncodeEvent from './IOperatorEncodeEvent';
import IEPGUpdateEvent from './IEPGUpdateEvent';
import IEventSetter from './IEventSetter';
import IRecordedEvent from './IRecordedEvent';
import IRecordedTagEvent from './IRecordedTagEvent';
import IRecordingEvent from './IRecordingEvent';
import IReserveEvent from './IReserveEvent';
import IRuleEvent from './IRuleEvent';
import IThumbnailEvent from './IThumbnailEvent';
import ISeriesResolver from '../series/ISeriesResolver';
import { formatLogTimeRange } from '../../util/ProgramTimeLog';
import IEitPresentStore from '../service/stream/util/IEitPresentStore';
import { decideRecordingFinishPolicy, RecordingResultStatus } from '../../util/RecordingResult';
import IProgramReminderManageModel from '../operator/reminder/IProgramReminderManageModel';
import ICmDetectionManageModel from '../operator/cmDetection/ICmDetectionManageModel';
import ISeriesRepairManageModel from '../operator/series/ISeriesRepairManageModel';
import IVideoUtil from '../api/video/IVideoUtil';
import CaptionIndexJob, { isCaptionIndexableRecording } from '../recorded/caption/CaptionIndexJob';
import { initializeCaptionIndexDB, listCaptionRecordedIds } from '../recorded/caption/CaptionIndexDB';
import HeavyAnalysisManageModel from '../recorded/analysis/HeavyAnalysisManageModel';
import { isCompletedRecording } from '../recorded/RecordingEligibility';

@injectable()
export default class EventSetter implements IEventSetter {
    private log: ILogger;
    private epgUpdateEvent: IEPGUpdateEvent;
    private encodeEvent: IOperatorEncodeEvent;
    private ruleEvent: IRuleEvent;
    private reserveEvent: IReserveEvent;
    private recordedEvent: IRecordedEvent;
    private recordingEvent: IRecordingEvent;
    private recordedTagEvent: IRecordedTagEvent;
    private thumbnailEvent: IThumbnailEvent;
    private reservationManage: IReservationManageModel;
    private recordingManage: IRecordingManageModel;
    private recordedManage: IRecordedManageModel;
    private recordedTagManage: IRecordedTagManadeModel;
    private thumbnailManage: IThumbnailManageModel;
    private cmDetectionManage: ICmDetectionManageModel;
    private externalCommandManage: IExternalCommandManageModel;
    private ipc: IIPCServer;
    private config: IConfigFile;
    private notification: INotificationDispatcher;
    private seriesResolver: ISeriesResolver;
    private recordedDB: IRecordedDB;
    private videoFileDB: IVideoFileDB;
    private programDB: IProgramDB;
    private eitPresentStore: IEitPresentStore;
    private channelDB: IChannelDB;
    private programReminderManage: IProgramReminderManageModel;
    private seriesRepairManage: ISeriesRepairManageModel;
    private captionIndexJob: CaptionIndexJob;
    private heavyAnalysisManage?: HeavyAnalysisManageModel;

    private recordingUpdateQueue: Promise<void> = Promise.resolve();

    private isFirstreserveationUpdate: boolean = true;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IEPGUpdateEvent') epgUpdateEvent: IEPGUpdateEvent,
        @inject('IOperatorEncodeEvent') encodeEvent: IOperatorEncodeEvent,
        @inject('IRuleEvent') ruleEvent: IRuleEvent,
        @inject('IReserveEvent') reserveEvent: IReserveEvent,
        @inject('IRecordingEvent') recordingEvent: IRecordingEvent,
        @inject('IRecordedTagEvent') recordedTagEvent: IRecordedTagEvent,
        @inject('IRecordedEvent') recordedEvent: IRecordedEvent,
        @inject('IThumbnailEvent') thumbnailEvent: IThumbnailEvent,
        @inject('IReservationManageModel')
        reservationManage: IReservationManageModel,
        @inject('IRecordingManageModel') recordingManage: IRecordingManageModel,
        @inject('IRecordedManageModel') recordedManage: IRecordedManageModel,
        @inject('IRecordedTagManadeModel') recordedTagManage: IRecordedTagManadeModel,
        @inject('IThumbnailManageModel') thumbnailManage: IThumbnailManageModel,
        @inject('IExternalCommandManageModel') externalCommandManage: IExternalCommandManageModel,
        @inject('IIPCServer') ipc: IIPCServer,
        @inject('IConfiguration') configure: IConfiguration,
        @inject('INotificationDispatcher') notification: INotificationDispatcher,
        @inject('ISeriesResolver') seriesResolver: ISeriesResolver,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('IVideoFileDB') videoFileDB: IVideoFileDB,
        @inject('IProgramDB') programDB: IProgramDB,
        @inject('IEitPresentStore') eitPresentStore: IEitPresentStore,
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IProgramReminderManageModel') programReminderManage: IProgramReminderManageModel,
        @inject('ICmDetectionManageModel') cmDetectionManage: ICmDetectionManageModel,
        @inject('ISeriesRepairManageModel') seriesRepairManage: ISeriesRepairManageModel,
        @inject('IVideoUtil') videoUtil: IVideoUtil,
        @inject('HeavyAnalysisManageModel') heavyAnalysisManage?: HeavyAnalysisManageModel,
    ) {
        this.log = logger.getLogger();
        this.epgUpdateEvent = epgUpdateEvent;
        this.encodeEvent = encodeEvent;
        this.ruleEvent = ruleEvent;
        this.reserveEvent = reserveEvent;
        this.recordedEvent = recordedEvent;
        this.recordingEvent = recordingEvent;
        this.recordedTagEvent = recordedTagEvent;
        this.thumbnailEvent = thumbnailEvent;
        this.reservationManage = reservationManage;
        this.recordingManage = recordingManage;
        this.recordedManage = recordedManage;
        this.recordedTagManage = recordedTagManage;
        this.thumbnailManage = thumbnailManage;
        this.externalCommandManage = externalCommandManage;
        this.ipc = ipc;
        this.config = configure.getConfig();
        this.notification = notification;
        this.seriesResolver = seriesResolver;
        this.recordedDB = recordedDB;
        this.videoFileDB = videoFileDB;
        this.programDB = programDB;
        this.eitPresentStore = eitPresentStore;
        this.channelDB = channelDB;
        this.programReminderManage = programReminderManage;
        this.seriesRepairManage = seriesRepairManage;
        this.captionIndexJob = new CaptionIndexJob(this.config, videoFileDB, videoUtil, this.log, job =>
            this.thumbnailManage.enqueueAnalysisJob(job),
        );
        this.heavyAnalysisManage = heavyAnalysisManage;
        this.cmDetectionManage = cmDetectionManage;
    }

    /**
     * event をセットする
     */
    public set(): void {
        try {
            initializeCaptionIndexDB();
        } catch (err: unknown) {
            this.log.system.error(`caption index initialization failed: ${String(err)}`);
        }
        void this.cleanOrphanedCaptionIndexes();
        this.programReminderManage.start();
        this.eitPresentStore.onChange((channelId, event) => {
            void this.applyEitProgram(channelId, event);
        });
        // EPG 更新完了イベント
        // EIT[p/f] 相当の更新を視聴画面・番組表へ即時反映させる
        this.epgUpdateEvent.setOnAirProgramUpdated(channelIds => {
            // 画面への反映が止まったときにどこまで届いたか追えるようにする
            // (この後 Service 側でも配信結果と接続数をログに残す)
            this.log.system.info(`send onAirProgramUpdated to client: channels: [${channelIds.join(', ')}]`);
            this.ipc.notifyOnAirProgramClient(channelIds);

            // 予約の再スケジュールは epgUpdateIntervalTime 周期の updateAll 任せだと最大でその間隔だけ遅れる。
            // 放送中 / 直後に始まる番組の時刻変更は録画に直結するため、対象放送局の予約だけ即時に追従させる
            this.reservationManage.updateOnAirReserves(channelIds).catch(err => {
                this.log.system.error('update on air reserves error');
                this.log.system.error(err);
            });
        });

        // 番組情報の更新通知 (EIT[p/f] の窓の外で起きた変更も含む)
        this.epgUpdateEvent.setProgramUpdated(notice => {
            this.log.system.info(
                `send programUpdated to client: channels: [${notice.channelIds.join(', ')}] ` +
                    `range: ${formatLogTimeRange(notice.startAt, notice.endAt)} programs: ${notice.programIds.length}`,
            );

            // 番組表は表示中の時間帯と重なるときだけ取り直す (判断はクライアント側)
            this.ipc.notifyProgramUpdatedClient({
                channelIds: notice.channelIds,
                startAt: notice.startAt,
                endAt: notice.endAt,
            });

            // 変更のあった番組 id に一致する予約だけを追従させる。
            // updateOnAirReserves() の 15 分窓に入らない先の予約もこちらで拾える
            if (notice.programIds.length > 0) {
                this.reservationManage.updateReservesByProgramIds(notice.programIds).catch(err => {
                    this.log.system.error('update reserves by program ids error');
                    this.log.system.error(err);
                });
            }
        });

        this.epgUpdateEvent.setUpdated(async () => {
            await this.recordedManage.historyCleanup().catch(() => {});

            await this.reservationManage.updateAll(this.isFirstreserveationUpdate);
            this.isFirstreserveationUpdate = false;
        });

        // ルール追加イベント
        this.ruleEvent.setAdded(ruleId => {
            this.ipc.notifyClient();
            this.reservationManage.updateRule(ruleId);
        });

        // ルール更新イベント
        this.ruleEvent.setUpdated(ruleId => {
            this.ipc.notifyClient();
            this.reservationManage.updateRule(ruleId);
        });

        // ルール有効化イベント
        this.ruleEvent.setEnabled(ruleId => {
            this.ipc.notifyClient();
            this.reservationManage.updateRule(ruleId);
        });

        // ルール無効化イベント
        this.ruleEvent.setDisabled(ruleId => {
            this.ipc.notifyClient();
            this.reservationManage.updateRule(ruleId);
        });

        // ルール削除イベント
        this.ruleEvent.setDeleted(ruleId => {
            this.ipc.notifyClient();
            this.recordedManage.removeRuleId(ruleId).catch(err => {
                this.log.system.error(`failed to remove ruleId from recorded. ruleId: ${ruleId}`);
                this.log.system.error(err);
            });
            this.reservationManage.updateRule(ruleId).catch(err => {
                this.log.system.error(`failed to update rule. ruleId: ${ruleId}`);
                this.log.system.error(err);
            });
        });

        // 予約情報更新イベント
        this.reserveEvent.setUpdated(diff => {
            this.ipc.notifyClient();
            // 直前の差分が recorder の準備を終えてから次の差分を適用する。
            // provider の取得中に重複化の差分が追い越すと、古い予約の録画タイマーが復活する。
            this.recordingUpdateQueue = this.recordingUpdateQueue
                .then(async () => {
                    const { delete: deletes, ...timerDiff } = diff;
                    if (
                        (typeof timerDiff.insert !== 'undefined' && timerDiff.insert.length > 0) ||
                        (typeof timerDiff.update !== 'undefined' && timerDiff.update.length > 0)
                    ) {
                        await this.recordingManage.update(timerDiff).catch(err => {
                            this.log.system.error('recording reservation update error');
                            this.log.system.error(err);
                        });
                    }

                    // cancel() は録画中の終了待ちを含む。予約差分の順序を保つため、
                    // キュー内でキャンセル開始までは行い、完了待ちはキュー外へ出す。
                    for (const reserve of deletes ?? []) {
                        void this.recordingManage
                            .update({ ...diff, delete: [reserve], insert: undefined, update: undefined })
                            .catch(err => {
                                this.log.system.error('recording reservation update error');
                                this.log.system.error(err);
                            });
                    }
                })
                .catch(err => {
                    this.log.system.error('recording reservation update error');
                    this.log.system.error(err);
                });

            // コマンド実行
            this.externalCommandManage.addUpdateReseves(diff);
        });

        // 録画準備開始イベント
        this.recordingEvent.setStartPrepRecording(reserve => {
            this.ipc.notifyClient();
            this.externalCommandManage.addRecordingPrepStartCmd(reserve);
        });

        // 録画準備キャンセルイベント
        this.recordingEvent.setCancelPrepRecording(reserve => {
            this.ipc.notifyClient();
            this.externalCommandManage.addRecordingPrepRecFailedCmd(reserve);
        });

        // 録画準備失敗イベント
        this.recordingEvent.setPrepRecordingFailed(async (reserve, endReason, retryCount) => {
            this.ipc.notifyClient();
            this.reservationManage.cancel(reserve.id); // 予約から削除
            this.externalCommandManage.addRecordingPrepRecFailedCmd(reserve);
            const channel = await this.channelDB.findId(reserve.channelId);
            void this.notification.dispatch('recording.startFailed', {
                name: reserve.name,
                channelName: channel?.name ?? '',
                startAt: reserve.startAt,
                endReason,
                retryCount,
                reserveId: reserve.id,
                ruleId: reserve.ruleId,
            });
        });

        // 録画開始イベント
        this.recordingEvent.setStartRecording(async (reserve, recorded) => {
            // tag の追加
            if (reserve.tags !== null) {
                await this.setTag(recorded.id, reserve.tags).catch(err => {
                    this.log.system.fatal('setTag error');
                    this.log.system.fatal(err);
                });
            }

            this.ipc.notifyClient();
            this.externalCommandManage.addRecordingStartCmd(recorded);
            void this.notification.dispatch('recording.started', {
                recordedId: recorded.id,
                reserveId: reserve.id,
                name: recorded.name,
                channelId: recorded.channelId,
                startAt: recorded.startAt,
            });
        });

        // 録画失敗イベント
        this.recordingEvent.setRecordingFailed((reserve, recorded) => {
            this.ipc.notifyClient();
            if (recorded !== null) {
                if (typeof recorded.videoFiles !== 'undefined' && recorded.videoFiles.length > 0)
                    this.thumbnailManage.add(recorded.id);
                if (reserve.tags !== null) {
                    void this.setTag(recorded.id, reserve.tags).catch(err => {
                        this.log.system.fatal('setTag error');
                        this.log.system.fatal(err);
                    });
                }
                if (recorded.endReason !== 'storage-segmented')
                    this.externalCommandManage.addRecordingFailedCmd(recorded);
            }
            void this.notification.dispatch('recording.failed', {
                reserveId: reserve.id,
                recordedId: recorded?.id ?? null,
                name: recorded?.name ?? reserve.name,
            });
        });

        // 録画リトライオーバーイベント (録り逃し検出)
        this.recordingEvent.setRecordingRetryOver(reserve => {
            void this.notification.dispatch('recording.missed', {
                reserveId: reserve.id,
                name: reserve.name,
            });
            // 予約から削除
            this.reservationManage.cancel(reserve.id).catch(() => {});
        });

        // 録画完了
        this.recordingEvent.setFinishRecording(async (reserve, recorded, isNeedDeleteReservation) => {
            const policy = decideRecordingFinishPolicy(
                (recorded.recordingStatus as RecordingResultStatus | null) ?? null,
                recorded.endReason === 'storage-publish-failed' ||
                    recorded.endReason === 'storage-segmented' ||
                    recorded.videoFiles?.some(file => file.parentDirectoryName === 'tmp') === true,
            );
            if (policy.encode === false && recorded.recordingStatus === 'failed') return;
            if (isNeedDeleteReservation === true) {
                if (reserve.ruleId === null || (reserve.ruleId !== null && reserve.isEventRelay == true)) {
                    // 手動予約 or ルール予約によるイベントリレー予約を削除
                    await this.reservationManage.cancel(reserve.id).catch(() => {});
                    if (
                        reserve.ruleId === null &&
                        shouldSaveRecordedHistory(
                            reserve,
                            isNeedDeleteReservation,
                            (recorded.recordingStatus as RecordingResultStatus | null) ?? 'completed',
                        ) &&
                        reserve.shortName !== null
                    ) {
                        void this.reevaluateRulesAfterRecording(reserve.channelId, reserve.shortName);
                    }
                } else {
                    if (reserve.isEventRelay !== true && reserve.shortName !== null) {
                        void this.reevaluateRulesAfterRecording(reserve.channelId, reserve.shortName, reserve.ruleId);
                    } else {
                        // 重複を更新するために予約更新
                        void this.updateRuleAfterRecording(reserve.ruleId);
                    }
                }
            }

            if (
                policy.encode === true &&
                typeof recorded.videoFiles !== 'undefined' &&
                recorded.videoFiles.length > 0
            ) {
                // サムネイル作成
                this.thumbnailManage.add(recorded.id);
                if (isCaptionIndexableRecording(recorded)) this.captionIndexJob.enqueue(recorded.id);
                this.thumbnailManage.addSceneTile(recorded.id);
                this.heavyAnalysisManage?.enqueue('d1', recorded.id);
                this.heavyAnalysisManage?.enqueue('d2', recorded.id);
                for (const videoFile of recorded.videoFiles) this.cmDetectionManage.add(videoFile.id);

                // outbox で確定した依頼はここで再投入しない。参照台帳が使えないときだけ従来どおり依頼する。
                if ((recorded as DirectEncodeMark).directAutoEncode === true) {
                    // エンコード追加 1
                    if (reserve.encodeMode1 !== null) {
                        this.ipc.setDirectEncode({
                            recordedId: recorded.id,
                            sourceVideoFileId: recorded.videoFiles[0].id,
                            parentDir:
                                reserve.encodeParentDirectoryName1 === null
                                    ? this.config.recorded[0].name
                                    : reserve.encodeParentDirectoryName1,
                            directory: reserve.encodeDirectory1 === null ? undefined : reserve.encodeDirectory1,
                            mode: reserve.encodeMode1,
                            removeOriginal:
                                policy.removeOriginal === 'never' ? false : reserve.isDeleteOriginalAfterEncode,
                        });
                    }

                    // エンコード追加 2
                    if (reserve.encodeMode2 !== null) {
                        this.ipc.setDirectEncode({
                            recordedId: recorded.id,
                            sourceVideoFileId: recorded.videoFiles[0].id,
                            parentDir:
                                reserve.encodeParentDirectoryName2 === null
                                    ? this.config.recorded[0].name
                                    : reserve.encodeParentDirectoryName2,
                            directory: reserve.encodeDirectory2 === null ? undefined : reserve.encodeDirectory2,
                            mode: reserve.encodeMode2,
                            removeOriginal:
                                policy.removeOriginal === 'never' ? false : reserve.isDeleteOriginalAfterEncode,
                        });
                    }

                    // エンコード追加 3
                    if (reserve.encodeMode3 !== null) {
                        this.ipc.setDirectEncode({
                            recordedId: recorded.id,
                            sourceVideoFileId: recorded.videoFiles[0].id,
                            parentDir:
                                reserve.encodeParentDirectoryName3 === null
                                    ? this.config.recorded[0].name
                                    : reserve.encodeParentDirectoryName3,
                            directory: reserve.encodeDirectory3 === null ? undefined : reserve.encodeDirectory3,
                            mode: reserve.encodeMode3,
                            removeOriginal:
                                policy.removeOriginal === 'never' ? false : reserve.isDeleteOriginalAfterEncode,
                        });
                    }
                }
            }

            // tag の追加
            if (reserve.tags !== null) {
                await this.setTag(recorded.id, reserve.tags).catch(err => {
                    this.log.system.fatal('setTag error');
                    this.log.system.fatal(err);
                });
            }

            // シリーズ自動マッピング
            void this.seriesResolver
                .resolve({
                    recordedId: recorded.id,
                    title: recorded.name,
                    channelId: recorded.channelId,
                    startAt: recorded.startAt,
                    reserveId: reserve.id,
                })
                .then(() => this.queueSeriesRepair(recorded.id))
                .catch(err => {
                    this.log.system.error('series resolve failed');
                    this.log.system.error(err);
                });

            // コマンド実行
            if (policy.runFinishCommand === true)
                this.externalCommandManage.addRecordingFinishCmd(recorded, reserve.finishCommandName);
            if (policy.notification !== null) {
                void this.notification.dispatch(policy.notification, {
                    recordedId: recorded.id,
                    reserveId: reserve.id,
                    name: recorded.name,
                    channelId: recorded.channelId,
                    startAt: recorded.startAt,
                    endAt: recorded.endAt,
                });
            }

            this.ipc.notifyClient();
        });

        // イベントリレーによる予約依頼
        this.recordingEvent.setEventRelay(async programs => {
            for (const program of programs) {
                await this.reservationManage.addEventRelay(program.programId, program.parentReserve).catch(() => {});
            }
        });

        // サムネイル作成完了
        this.thumbnailEvent.setAdded((_videoFileId, _recordedId) => {
            this.ipc.notifyClient();
        });

        // サムネイル削除
        this.thumbnailEvent.setDeleted(() => {
            this.ipc.notifyClient();
        });

        // 録画削除
        this.recordedEvent.setDeleteRecorded(recorded => {
            this.captionIndexJob.remove(recorded.id);
            this.ipc.notifyClient();

            // cancel reserve
            if (recorded.isRecording === true && recorded.reserveId !== null) {
                this.reservationManage.cancel(recorded.reserveId);
            }
        });

        // video file サイズ更新
        this.recordedEvent.setUpdateVideoFileSize(async videoFileId => {
            this.ipc.notifyClient();
            const videoFile = await this.videoFileDB.findId(videoFileId);
            if (videoFile !== null) this.thumbnailManage.add(videoFile.recordedId);
        });

        // video file 追加
        this.recordedEvent.setAddVideoFile(async newVideoFileId => {
            this.ipc.notifyClient();
            const videoFile = await this.videoFileDB.findId(newVideoFileId);
            if (videoFile !== null) {
                this.thumbnailManage.add(videoFile.recordedId);
                // External registrations are followed by ADD_UPLOADED after TS metadata is saved.
                // Let that event enqueue once; local service splits and other local TS additions use this one.
                if (videoFile.type === 'ts' && videoFile.isExternalFile !== true) {
                    await this.enqueueImportedTsAnalysis(videoFile.recordedId);
                }
            }
        });

        // 録画済み番組新規追加
        this.recordedEvent.setCreateNewRecorded(() => {
            this.ipc.notifyClient();
        });

        // upload video file
        this.recordedEvent.setAddUploadedVideoFile(async (videoFileId, needsCreateThumbnail, recordedId) => {
            this.ipc.notifyClient();
            // CM 検出 (cmDetection が有効で、runOnImport が false でないとき。録画完了時と同じ検出を取り込みでも行う)
            this.cmDetectionManage.addImported(videoFileId);
            // サムネイル作成
            if (needsCreateThumbnail === true) {
                this.thumbnailManage.add(recordedId);
            }

            const videoFile = await this.videoFileDB.findId(videoFileId);
            if (videoFile?.type === 'ts') await this.enqueueImportedTsAnalysis(videoFile.recordedId ?? recordedId);

            // シリーズ自動マッピング
            // TS 解析 (放送局・番組名・開始時刻の確定) が済んだ後に発行されるイベントなので、
            // 録画完了時と同じくしょぼいカレンダーの放送予定照会・作品辞書を引ける
            void this.resolveSeriesForUploadedRecorded(recordedId);
        });

        // video file 削除
        this.recordedEvent.setDeleteVideoFile(_videoFileId => {
            this.ipc.notifyClient();
        });

        // タグ作成
        this.recordedTagEvent.setCreated(_tag => {
            this.ipc.notifyClient();
        });

        // タグ更新
        this.recordedTagEvent.setUpdated(_tagId => {
            this.ipc.notifyClient();
        });

        // タグ関連付け
        this.recordedTagEvent.setRelated((_tagId, _recordedId) => {
            this.ipc.notifyClient();
        });

        // タグ削除
        this.recordedTagEvent.setDeleted(_tagId => {
            this.ipc.notifyClient();
        });

        // タグ関連付け削除
        this.recordedTagEvent.setDeletedRelation((_tagId, _recordedId) => {
            this.ipc.notifyClient();
        });

        // 保護状態変更
        this.recordedEvent.setChangeProtect(() => {
            this.ipc.notifyClient();
        });

        // エンコード完了
        this.encodeEvent.setFinishEncode(info => {
            this.externalCommandManage.addEncodingFinishCmd(info);
        });
    }

    /** Queue analysis for TS sources added after a recording row exists (imports and service splits). */
    private async enqueueImportedTsAnalysis(recordedId: apid.RecordedId): Promise<void> {
        const recorded = await this.recordedDB.findId(recordedId);
        if (isCompletedRecording(recorded) === false) {
            return;
        }
        this.captionIndexJob.enqueue(recordedId);
        this.thumbnailManage.addSceneTile(recordedId);
        this.heavyAnalysisManage?.enqueue('d1', recordedId);
        this.heavyAnalysisManage?.enqueue('d2', recordedId);
    }

    /** Remove index rows whose recording was deleted while the operator was stopped. */
    private async cleanOrphanedCaptionIndexes(): Promise<void> {
        try {
            const ids = listCaptionRecordedIds();
            for (let offset = 0; offset < ids.length; offset += 500) {
                const chunk = ids.slice(offset, offset + 500);
                const existing = new Set((await this.recordedDB.findIds(chunk)).map(recorded => recorded.id));
                for (const id of chunk) {
                    if (existing.has(id) === false) this.captionIndexJob.remove(id);
                }
            }
        } catch (err: unknown) {
            this.log.system.error(`caption index cleanup failed: ${String(err)}`);
        }
    }

    private async reevaluateRulesAfterRecording(
        channelId: apid.ChannelId,
        shortName: string,
        alwaysRuleId?: apid.RuleId,
    ): Promise<void> {
        try {
            if (alwaysRuleId === undefined) {
                await this.reservationManage.updateRulesByChannelAndShortName(channelId, shortName);
            } else {
                await this.reservationManage.updateRulesByChannelAndShortName(channelId, shortName, [alwaysRuleId]);
            }
        } catch (err) {
            this.log.system.error('recording duplicate reevaluation error');
            this.log.system.error(err);
        }
    }

    private async updateRuleAfterRecording(ruleId: apid.RuleId): Promise<void> {
        try {
            await this.reservationManage.updateRule(ruleId);
        } catch (err) {
            this.log.system.error(`recording duplicate reevaluation error. ruleId: ${ruleId}`);
            this.log.system.error(err);
        }
    }

    /** EIT[p/f] の時刻をDBへ反映し、通常の番組更新と同じ通知・予約追従を行う */
    private async applyEitProgram(
        channelId: number,
        event: import('../api/schedule/EitOnAirResolver').EitOnAirRecord,
    ): Promise<void> {
        const program = await this.programDB.applyEitProgram(channelId, event);
        if (program === null) return;
        const programId = program.id;
        this.epgUpdateEvent.emitOnAirProgramUpdated([channelId]);
        this.ipc.notifyProgramUpdatedClient({
            channelIds: [channelId],
            startAt: program.startAt,
            endAt: program.endAt,
        });
        await this.reservationManage.updateReservesByProgramIds([programId]);
    }

    /**
     * アップロード / 取り込みで追加された録画をシリーズへ解決する
     * 録画完了時と違い予約が存在しないため、判定は TS 解析で確定した番組名・放送局・開始時刻だけで行う
     * @param recordedId: apid.RecordedId
     * @return Promise<void>
     */
    private async resolveSeriesForUploadedRecorded(recordedId: apid.RecordedId): Promise<void> {
        try {
            const recorded = await this.recordedDB.findId(recordedId);
            if (recorded === null) {
                return;
            }

            await this.seriesResolver.resolve({
                recordedId: recorded.id,
                title: recorded.name,
                channelId: recorded.channelId,
                startAt: recorded.startAt,
            });
            await this.queueSeriesRepair(recorded.id);
        } catch (err: any) {
            this.log.system.error('series resolve failed');
            this.log.system.error(err);
        }
    }

    /**
     * シリーズ判定を終えた録画が未紐付け・話数未確定のままなら、自動修復の次回の対象へ登録する。
     * 録画直後は負荷が高いので即時には実行しない。失敗しても録画完了の処理は妨げない
     * @param recordedId: apid.RecordedId
     * @return Promise<void>
     */
    private async queueSeriesRepair(recordedId: apid.RecordedId): Promise<void> {
        try {
            await this.seriesRepairManage.enqueueRecorded(recordedId);
        } catch (err: any) {
            this.log.system.warn(`series repair enqueue failed (recordedId=${recordedId})`);
            this.log.system.warn(err);
        }
    }

    /**
     * 指定した recordedId に tag 情報を関連付けさせる
     * @param recordedId: apid.RecordedId
     * @param tagsStr: string
     * @return Promise<void>
     */
    private async setTag(recordedId: apid.RecordedId, tagsStr: string): Promise<void> {
        let tags: apid.RecordedTagId[] = [];
        try {
            tags = JSON.parse(tagsStr);
        } catch (err: any) {
            this.log.system.error(`reserve tags parese error: ${tagsStr}`);
            this.log.system.error(err);

            return;
        }

        if (tags.length > 0) {
            for (const tagId of tags) {
                await this.recordedTagManage.setRelation(tagId, recordedId).catch(err => {
                    this.log.system.error(err);
                });
            }
        }
    }
}
