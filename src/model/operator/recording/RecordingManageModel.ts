import Reserve from '../../../db/entities/Reserve';
import { recordingFileReferences } from '../storage/RecordingFileReferences';
import { usesAutoEncodeOutbox, eligibleResult } from '../../service/encode/AutoEncodeHandoff';
import { parseContinuationPlan, continuationOrdinal, MAX_CONTINUATION_ORDINAL } from './RecordingContinuationPlan';
import { canResumeSegmentedReservation } from './SegmentedResumePolicy';
import { inspectRecordingContinuation } from './RecordingContinuationInspection';
import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import * as mapid from '../../../../node_modules/mirakurun/api';
import IRecordedDB from '../../db/IRecordedDB';
import IReserveDB from '../../db/IReserveDB';
import IRecordingEvent from '../../event/IRecordingEvent';
import { IReserveUpdateValues } from '../../event/IReserveEvent';
import IConfigFile from '../../IConfigFile';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IRecorderModel, { RecorderModelProvider } from './IRecorderModel';
import IRecordingManageModel from './IRecordingManageModel';
import IRecordingStreamCreator from './IRecordingStreamCreator';
import IRecordingUtilModel from './IRecordingUtilModel';
import IRecordingSessionDB from '../../db/IRecordingSessionDB';
import { RecordingSessionState } from './RecordingSessionState';
import * as fs from 'fs';
import * as path from 'path';
import { canResumeRecording, getAlignedRecordingSize } from './RecordingRecoveryPolicy';
import { resolveRecordingTimingConfig } from './RecordingTimingConfig';
import { assertStorageMount, resolveStorageDirectory } from '../storage/StorageMountGuard';
import { resolveStorageFallbackConfig } from './RecordedDirCapacity';

interface RecordingIndex {
    [key: number]: IRecorderModel;
}

@injectable()
class RecordingManageModel implements IRecordingManageModel {
    private log: ILogger;
    private config: IConfigFile;
    private provider: RecorderModelProvider;
    private streamCreator: IRecordingStreamCreator;
    private recordedDB: IRecordedDB;
    private reserveDB: IReserveDB;
    private recordingUtil: IRecordingUtilModel;
    private recordingSessionDB: IRecordingSessionDB;
    private recordingEvent: IRecordingEvent;
    private recordingIndex: RecordingIndex = {};
    private recordingFailureRetryCount: Map<number, number> = new Map();
    // 起動時の曖昧な分割録画は同じ予約の通常新規録画にも流さない。
    private continuationBlockedReserves = new Set<number>();
    private blockedContinuations(): Set<number> {
        return (this.continuationBlockedReserves ??= new Set<number>());
    }

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('RecorderModelProvider') provider: RecorderModelProvider,
        @inject('IRecordingEvent') recordingEvent: IRecordingEvent,
        @inject('IRecordingStreamCreator')
        streamCreator: IRecordingStreamCreator,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('IReserveDB') reserveDB: IReserveDB,
        @inject('IRecordingUtilModel') recordingUtil: IRecordingUtilModel,
        @inject('IRecordingSessionDB') recordingSessionDB: IRecordingSessionDB,
    ) {
        this.log = logger.getLogger();
        this.config = configuration.getConfig();
        this.provider = provider;
        this.recordingEvent = recordingEvent;
        this.streamCreator = streamCreator;
        this.recordedDB = recordedDB;
        this.reserveDB = reserveDB;
        this.recordingUtil = recordingUtil;
        this.recordingSessionDB = recordingSessionDB;

        this.setEvents(); // イベント設定
    }

    /**
     * 録画関連イベントに登録
     */
    private setEvents(): void {
        this.recordingEvent.setCancelPrepRecording(reserve => {
            this.deleteRecording(reserve.id);
        });

        this.recordingEvent.setPrepRecordingFailed(reserve => {
            this.deleteRecording(reserve.id);
        });

        this.recordingEvent.setRecordingFailed(async (reserve, recorded) => {
            this.deleteRecording(reserve.id);
            if (recorded?.endReason === 'storage-segmented') this.blockedContinuations().add(reserve.id);
            if (this.blockedContinuations().has(reserve.id)) return;
            const retryCount = this.recordingFailureRetryCount.get(reserve.id) ?? 0;
            if (retryCount < RecordingManageModel.MAX_RECORDING_FAILURE_RETRY) {
                this.recordingFailureRetryCount.set(reserve.id, retryCount + 1);
                // 録画を再設定
                const recorder = await this.provider();
                if (recorder.setTimer(reserve, false) === true) {
                    this.log.system.info(`readd recording: ${reserve.id}`);
                    this.recordingIndex[reserve.id] = recorder;
                } else {
                    this.log.system.error(`readd recording error: ${reserve.id}`);
                }
            } else {
                this.recordingFailureRetryCount.delete(reserve.id);
                // リトライ回数オーバー
                this.log.system.error(`recording retry over: ${reserve.id}`);
                this.recordingEvent.emitRecordingRetryOver(reserve);
            }
        });

        this.recordingEvent.setFinishRecording((reserve, recorded) => {
            if (recorded?.endReason === 'storage-segmented') this.blockedContinuations().add(reserve.id);
            this.deleteRecording(reserve.id);
            this.recordingFailureRetryCount.delete(reserve.id);
        });
    }

    /**
     * 録画終了時に呼ばれる
     * @param reserveId: Reserve Id
     */
    private deleteRecording(reserveId: apid.ReserveId): void {
        this.log.system.debug(`delete recording index: ${reserveId}`);
        delete this.recordingIndex[reserveId];
    }

    private static readonly MAX_RECORDING_FAILURE_RETRY = 2;

    /**
     * tuner 情報セット
     * @param tuners: mapid.TunerDevice[]
     */
    public setTuner(tuners: mapid.TunerDevice[]): void {
        this.streamCreator.setTuner(tuners);
    }

    /**
     * 起動時に録画中に停止してしまった録画情報を録画中から録画済みに移行させる
     * @return Promise<void>
     */
    public async cleanup(): Promise<void> {
        this.log.system.info('start recordings cleanup ');

        const retentionDays = this.config.recording?.resultRetentionDays ?? 90;
        if (retentionDays > 0) {
            const staleCutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
            await this.recordingSessionDB.deleteOrphanSessionsBefore(staleCutoff).catch(err => {
                this.log.system.warn('recording session orphan cleanup failed');
                this.log.system.warn(err);
            });
        }

        let closingKnown = true;
        const activeSessions = await Promise.all(
            [RecordingSessionState.RECORDING, RecordingSessionState.RECONNECTING].map(state =>
                this.recordingSessionDB
                    .findByState(state)
                    .catch(err => {
                        closingKnown = false;
                        this.log.system.warn('recording session recovery lookup failed');
                        this.log.system.warn(err);
                        return [];
                    })
                    .then(sessions => sessions.filter(session => session.state === state)),
            ),
        ).then(results => results.flat());
        const interruptedSessions = await Promise.all(
            [RecordingSessionState.PREPARING, RecordingSessionState.WAITING_BOUNDARY].map(state =>
                this.recordingSessionDB
                    .findByState(state)
                    .catch(err => {
                        closingKnown = false;
                        this.log.system.warn('recording preparation recovery lookup failed');
                        this.log.system.warn(err);
                        return [];
                    })
                    .then(sessions => sessions.filter(session => session.state === state)),
            ),
        ).then(results => results.flat());
        for (const session of interruptedSessions) {
            const attempts = await this.recordingSessionDB.findAttemptsBySessionId(session.id).catch(err => {
                this.log.system.warn(`recording preparation attempts lookup failed: ${session.id}`);
                this.log.system.warn(err);
                return [];
            });
            for (const attempt of attempts) {
                if (attempt.endedAt !== null && attempt.endedAt !== undefined) continue;
                await this.recordingSessionDB
                    .updateAttempt(attempt.id, { endedAt: Date.now(), closeReason: 'process-restart' })
                    .catch(err => {
                        this.log.system.warn(`recording preparation attempt update failed: ${attempt.id}`);
                        this.log.system.warn(err);
                    });
            }
            await this.recordingSessionDB
                .updateSession(session.id, {
                    state: RecordingSessionState.FINISHED,
                    resultStatus: 'canceled',
                    endReason: 'process-restart',
                    actualEndAt: Date.now(),
                    updatedAt: Date.now(),
                })
                .catch(err => {
                    this.log.system.warn(`recording preparation recovery update failed: ${session.id}`);
                    this.log.system.warn(err);
                });
        }
        const recoverySessions = new Map<number, number>();
        const deferredSessions = new Set<number>();
        const closing = await this.recordingSessionDB.findByState(RecordingSessionState.FINALIZING).catch(err => {
            closingKnown = false;
            this.log.system.warn(`finalizing sessions unavailable; preserve unresolved recordings: ${String(err)}`);
            return [];
        });
        for (const s of closing)
            if (s.state === RecordingSessionState.FINALIZING && s.recordedId !== null)
                recoverySessions.set(s.recordedId, s.id);
        const resumedRecordedIds = new Set<number>();
        const continuationLookupFailed = new Set<number>();
        for (const session of activeSessions) {
            if (session.recordedId !== null) recoverySessions.set(session.recordedId, session.id);
            let reserve, recorded;
            try {
                reserve = await this.reserveDB.findId(session.reserveId);
                recorded = session.recordedId === null ? null : await this.recordedDB.findId(session.recordedId);
            } catch (err) {
                if (session.recordedId !== null) continuationLookupFailed.add(session.recordedId);
                this.log.system.warn(`recording evidence unavailable; preserve session ${session.id}`);
                continue;
            }
            let segmented = recorded?.endReason === 'storage-segmented';
            let continuation = null;
            if (session.recordedId !== null) {
                try {
                    // DB索引があれば古い結果マーカーに依存せず旧TSを保護する。
                    continuation = await this.recordedDB.findRecordingContinuation(session.recordedId);
                    segmented = continuation !== null || segmented;
                } catch (err) {
                    continuationLookupFailed.add(session.recordedId);
                    this.blockedContinuations().add(session.reserveId);
                    this.log.system.warn(`continuation index unavailable: ${session.recordedId}: ${String(err)}`);
                    continue;
                }
            }
            if (segmented) {
                this.blockedContinuations().add(session.reserveId);
                if (
                    continuation !== null &&
                    recorded !== null &&
                    reserve !== null &&
                    canResumeSegmentedReservation(reserve, recorded, session, this.config)
                ) {
                    try {
                        const previous = parseContinuationPlan(continuation.planJson);
                        const video = recorded.videoFiles?.find(
                            v => v.id === previous.videoFileId && v.type === 'ts' && v.isExternalFile === false,
                        );
                        if (
                            video !== undefined &&
                            previous.primaryDevice !== undefined &&
                            previous.sessionId === session.id &&
                            previous.reserveId === reserve.id &&
                            previous.recordedId === recorded.id &&
                            continuationOrdinal(previous) < MAX_CONTINUATION_ORDINAL &&
                            ['opened', 'closed'].includes(continuation.state) &&
                            ['present', 'unconfirmed'].includes(
                                await inspectRecordingContinuation(
                                    continuation,
                                    this.config,
                                    this.config.recording?.storageProbeTimeoutMs,
                                ),
                            )
                        ) {
                            const attempts = await this.recordingSessionDB.findAttemptsBySessionId(session.id);
                            for (const attempt of attempts) {
                                if (attempt.endedAt !== null) continue;
                                await this.recordingSessionDB.updateAttempt(attempt.id, {
                                    endedAt: Date.now(),
                                    closeReason: 'process-restart',
                                });
                                attempt.endedAt = Date.now();
                                attempt.closeReason = 'process-restart';
                            }
                            const recorder = await this.provider();
                            recorded.endReason = 'storage-segmented';
                            if (
                                recorder.setResumeTimer(reserve, true, {
                                    session,
                                    attempts,
                                    recorded,
                                    videoFile: video,
                                    previousContinuation: previous,
                                })
                            ) {
                                this.recordingIndex[reserve.id] = recorder;
                                resumedRecordedIds.add(recorded.id);
                                continue;
                            }
                        }
                    } catch (err) {
                        this.log.system.warn(`segmented recording restart deferred: ${String(err)}`);
                    }
                }
            }
            const videoFile = segmented ? null : (recorded?.videoFiles?.[0] ?? null);
            const parentPath =
                videoFile === null
                    ? null
                    : videoFile.parentDirectoryName === 'tmp'
                      ? (this.config.recordedTmp ?? null)
                      : (this.config.recorded.find(dir => dir.name === videoFile.parentDirectoryName)?.path ?? null);
            const filePath =
                videoFile === null || parentPath === null ? null : path.join(parentPath, videoFile.filePath);
            let originalSize = 0;
            let alignedSize = 0;
            let fileExists = false;
            let fileMtimeMs: number | null = null;
            if (filePath !== null) {
                try {
                    const root =
                        videoFile === null
                            ? undefined
                            : resolveStorageDirectory(this.config, videoFile.parentDirectoryName);
                    if (root === undefined) throw new Error('RecordingStorageUnknown');
                    await assertStorageMount(root, resolveStorageFallbackConfig(this.config.recording).probeTimeoutMs);
                    const fileStat = await fs.promises.lstat(filePath);
                    if (!fileStat.isFile()) throw new Error('RecordingFileNotRegular');
                    originalSize = fileStat.size;
                    fileMtimeMs = Number.isFinite(fileStat.mtimeMs) ? fileStat.mtimeMs : null;
                    alignedSize = getAlignedRecordingSize(originalSize);
                    fileExists = true;
                } catch {
                    fileExists = false;
                }
            }
            const deadlineMarginMs = resolveRecordingTimingConfig(
                this.config.recording,
                this.config.timeSpecifiedStartMargin,
                this.config.timeSpecifiedEndMargin,
                reserve === null ? undefined : reserve,
            ).endMarginMs;
            const resumable =
                reserve !== null &&
                recorded !== null &&
                recorded.endReason !== 'storage-segmented' &&
                videoFile !== null &&
                canResumeRecording({
                    now: Date.now(),
                    endAt: reserve.endAt,
                    endMarginMs: deadlineMarginMs,
                    hasReserve: true,
                    fileExists,
                });
            if (
                resumable === true &&
                filePath !== null &&
                reserve !== null &&
                recorded !== null &&
                videoFile !== null
            ) {
                try {
                    const root = resolveStorageDirectory(this.config, videoFile.parentDirectoryName);
                    if (root === undefined) throw new Error('RecordingStorageUnknown');
                    await assertStorageMount(root, resolveStorageFallbackConfig(this.config.recording).probeTimeoutMs);
                    const handle = await fs.promises.open(filePath, 'r+');
                    try {
                        await assertStorageMount(
                            root,
                            resolveStorageFallbackConfig(this.config.recording).probeTimeoutMs,
                            handle,
                        );
                        const [opened, current] = await Promise.all([handle.stat(), fs.promises.lstat(filePath)]);
                        if (
                            !current.isFile() ||
                            opened.dev !== current.dev ||
                            opened.ino !== current.ino ||
                            opened.size !== originalSize ||
                            opened.mtimeMs !== fileMtimeMs
                        ) {
                            throw new Error('RecordingFileChangedBeforeRecovery');
                        }
                        await handle.truncate(alignedSize);
                    } finally {
                        await handle.close();
                    }
                    const attempts = await this.recordingSessionDB.findAttemptsBySessionId(session.id);
                    const previousAttempt = attempts.sort((a, b) => a.attemptNo - b.attemptNo).at(-1);
                    if (previousAttempt !== undefined) {
                        const attemptRecovery = {
                            endedAt: previousAttempt.endedAt ?? fileMtimeMs ?? session.updatedAt,
                            closeReason: previousAttempt.closeReason ?? 'process-restart',
                            fileOffsetEnd: originalSize,
                        };
                        await this.recordingSessionDB.updateAttempt(previousAttempt.id, {
                            ...attemptRecovery,
                        });
                        Object.assign(previousAttempt, attemptRecovery);
                    }
                    videoFile.size = alignedSize;
                    await this.recordingSessionDB.updateSession(session.id, {
                        state: RecordingSessionState.RECORDING,
                        updatedAt: Date.now(),
                    });
                    const recorder = await this.provider();
                    if (recorder.setResumeTimer(reserve, true, { session, attempts, recorded, videoFile })) {
                        this.recordingIndex[reserve.id] = recorder;
                        resumedRecordedIds.add(recorded.id);
                        this.log.system.info(
                            `resume recording: reserveId: ${reserve.id}, recordedId: ${recorded.id}, size: ${originalSize} -> ${alignedSize}`,
                        );
                        continue;
                    }
                } catch (err) {
                    this.log.system.warn(`recording resume setup failed: ${session.id}`);
                    this.log.system.warn(err);
                }
            }
            if (!segmented && reserve && recorded?.isRecording && this.usesOutbox(reserve)) {
                deferredSessions.add(recorded.id);
                continue; // retain the terminal session transition for the atomic finish below
            }
            await this.recordingSessionDB
                .updateSession(session.id, {
                    state: RecordingSessionState.FINISHED,
                    resultStatus: 'partial',
                    endReason: segmented ? 'storage-segmented' : 'process-restart',
                    actualEndAt: Date.now(),
                    updatedAt: Date.now(),
                })
                .catch(err => {
                    this.log.system.warn(`recording session recovery update failed: ${session.id}`);
                    this.log.system.warn(err);
                });
            if (session.recordedId !== null) {
                if (recorded !== null) {
                    await this.recordedDB
                        .updateRecordingResult(session.recordedId, {
                            recordingStatus: 'partial',
                            endReason: segmented ? 'storage-segmented' : 'process-restart',
                        })
                        .catch(err => {
                            this.log.system.warn(`recording result recovery update failed: ${session.recordedId}`);
                            this.log.system.warn(err);
                        });
                }
            }
        }

        // 録画中になっている番組を取り出す
        const [records] = await this.recordedDB.findAll(
            {
                isHalfWidth: false,
                isRecording: true,
            },
            {
                isNeedVideoFiles: true,
                isNeedThumbnails: false,
                isNeedsDropLog: false,
                isNeedTags: false,
            },
        );

        for (const r of records) {
            if (resumedRecordedIds.has(r.id) || continuationLookupFailed.has(r.id)) continue;
            if (!closingKnown && !recoverySessions.has(r.id)) {
                if (r.reserveId !== null) this.blockedContinuations().add(r.reserveId);
                continue;
            }
            let segmented: boolean;
            try {
                segmented =
                    (await this.recordedDB.findRecordingContinuation(r.id)) !== null ||
                    r.endReason === 'storage-segmented';
                if (segmented)
                    await this.recordedDB.updateRecordingResult(r.id, {
                        recordingStatus: 'partial',
                        endReason: 'storage-segmented',
                    });
            } catch (err) {
                this.log.system.warn(
                    `preserve recording after continuation index lookup/update failure: ${r.id}: ${String(err)}`,
                );
                continue;
            }
            if (segmented) {
                if (r.reserveId !== null) this.blockedContinuations().add(r.reserveId);
                await this.recordedDB.removeRecording(r.id);
                continue;
            }
            if (r.reserveId === null) {
                this.log.system.warn(`reserveId is null: ${r.id}`);
                await this.recordedDB.removeRecording(r.id);
                continue;
            }
            let reserve;
            try {
                reserve = await this.reserveDB.findId(r.reserveId);
            } catch (err) {
                this.log.system.error(`reserve lookup failed; retain unfinished row ${r.id}`);
                continue;
            }
            if (!reserve) {
                this.log.system.warn(`reserveId is not found: ${r.reserveId}; hold unfinished row for review`);
                continue;
            }

            // video file 処理
            if (typeof r.videoFiles !== 'undefined') {
                for (const videoFile of r.videoFiles) {
                    // recordedTmp が有効な場合は正規の場所に移動させる
                    if (videoFile.parentDirectoryName === 'tmp' && typeof this.config.recordedTmp !== 'undefined') {
                        await this.recordingUtil.movingFromTmp(reserve, videoFile.id).catch(err => {
                            this.log.system.fatal(`movingFromTmp error: ${videoFile.id}`);
                            this.log.system.fatal(err);
                        });
                    }

                    // update file size
                    await this.recordingUtil.updateVideoFileSize(videoFile.id).catch(err => {
                        this.log.system.error(`update file size error: ${videoFile.id}`);
                        this.log.system.error(err);
                    });
                }
            }

            // 終了処理
            const newRecorded = await this.recordedDB.findId(r.id);
            if (newRecorded !== null) {
                // Lost completion provenance never authorizes automatic original deletion.
                const status = deferredSessions.has(r.id) ? 'partial' : (newRecorded.recordingStatus ?? 'partial');
                const reason = deferredSessions.has(r.id)
                    ? 'process-restart'
                    : (newRecorded.endReason ?? 'process-restart');
                if (this.usesOutbox(reserve) && eligibleResult(status, reason)) {
                    const sources =
                        newRecorded.videoFiles?.filter(f => f.type === 'ts' && f.isExternalFile === false) ?? [];
                    try {
                        await this.recordedDB.finishWithAutoEncode({
                            recordedId: r.id,
                            sourceId: sources.length === 1 ? sources[0].id : null,
                            sessionId: recoverySessions.get(r.id) ?? null,
                            reserve,
                            status,
                            endReason: reason,
                            defaultDirectory: this.config.recorded[0].name,
                            recovered: true,
                        });
                    } catch (err) {
                        this.log.system.error(`retain unfinished recording/outbox for review: ${r.id}: ${String(err)}`);
                        continue;
                    }
                } else {
                    await this.recordedDB.removeRecording(r.id);
                }
                newRecorded.isRecording = false;
                if (this.usesOutbox(reserve) && eligibleResult(status, reason)) {
                    newRecorded.recordingStatus = status;
                    newRecorded.endReason = reason;
                }
                const wasPartialRecovery =
                    newRecorded.recordingStatus === 'partial' && newRecorded.endReason === 'process-restart';
                this.recordingEvent.emitFinishRecording(
                    reserve,
                    Object.assign(newRecorded, { directAutoEncode: !this.usesOutbox(reserve) }),
                    wasPartialRecovery === true && reserve.ruleId === null ? false : true,
                );
            }
        }

        this.log.system.info('finish recordings cleanup ');
    }

    /** 参照台帳が使えないときは、main と同じく通知からエンコードを依頼する */
    private usesOutbox(reserve: Reserve): boolean {
        return recordingFileReferences.isAvailable() && usesAutoEncodeOutbox(reserve, this.config);
    }

    /** 起動時に DB 上の有効予約を再走査してタイマーを張る */
    public async setupStartupTimers(): Promise<void> {
        const reserves = await this.reserveDB.findLists();
        // 過去の終了済み分割録画も含め、次回起動で通常録画を重複作成しない。
        try {
            for (const id of await this.recordedDB.findContinuationReserveIds()) this.blockedContinuations().add(id);
        } catch (err) {
            this.log.system.error(
                `startup continuation index lookup failed; automatic timer creation deferred: ${String(err)}`,
            );
            return;
        }
        const now = Date.now();
        for (const reserve of reserves) {
            if (reserve.isSkip === true || reserve.isOverlap === true || reserve.endAt <= now) continue;
            if (typeof this.recordingIndex[reserve.id] !== 'undefined' || this.blockedContinuations().has(reserve.id))
                continue;
            const recorder = await this.provider();
            if (recorder.setTimer(reserve, true) === true) {
                this.recordingIndex[reserve.id] = recorder;
            } else {
                this.log.system.warn(`startup recording timer setup failed: ${reserve.id}`);
            }
        }
    }

    /**
     * 予約情報の更新
     * @param diff: IReserveUpdateValues
     */
    public async update(diff: IReserveUpdateValues): Promise<void> {
        // 新規追加
        if (typeof diff.insert !== 'undefined') {
            for (const reserve of diff.insert) {
                // 除外, 重複しているものはタイマーをセットしない
                if (
                    reserve.isSkip === true ||
                    reserve.isOverlap === true ||
                    this.blockedContinuations().has(reserve.id)
                ) {
                    continue;
                }

                const recorder = await this.provider();
                if (recorder.setTimer(reserve, diff.isSuppressLog) === true) {
                    this.log.system.debug(`add recording: ${reserve.id}`);
                    this.recordingIndex[reserve.id] = recorder;
                } else {
                    this.log.system.error(`add recording error: ${reserve.id}`);
                }
            }
        }

        // 更新
        if (typeof diff.update !== 'undefined') {
            for (const reserve of diff.update) {
                const recorder = this.recordingIndex[reserve.id];
                if (typeof recorder === 'undefined') {
                    if (
                        reserve.isSkip === true ||
                        reserve.isOverlap === true ||
                        this.blockedContinuations().has(reserve.id)
                    ) {
                        continue;
                    }
                    // recorder がなかった
                    this.log.system.debug(`create new recorder: ${reserve.id}`);
                    const newRecorder = await this.provider();
                    if (newRecorder.setTimer(reserve, diff.isSuppressLog) === true) {
                        this.recordingIndex[reserve.id] = newRecorder;
                    }
                } else {
                    this.log.system.debug(`update recording: ${reserve.id}`);
                    await recorder.update(reserve, diff.isSuppressLog).catch(err => {
                        this.log.system.error(`update recording error: ${reserve.id}`);
                        this.log.system.error(err);
                    });
                    if (reserve.isSkip === true || reserve.isOverlap === true) {
                        this.deleteRecording(reserve.id);
                    }
                }
            }
        }

        // 削除
        if (typeof diff.delete !== 'undefined') {
            for (const reserve of diff.delete) {
                this.recordingFailureRetryCount.delete(reserve.id);
                this.blockedContinuations().delete(reserve.id);
                const recorder = this.recordingIndex[reserve.id];
                if (typeof recorder !== 'undefined') {
                    this.log.system.debug(`delete recording: ${reserve.id}`);
                    await this.cancel(reserve.id, false).catch(err => {
                        this.log.system.error(`delete recording error: ${reserve.id}`);
                        this.log.system.error(err);
                    });
                }
            }
        }
    }

    /**
     * 指定された reserve id がセットされているか
     * @param reserveId: ReserveId
     * @return boolean
     */
    public hasReserve(reserveId: apid.ReserveId): boolean {
        return typeof this.recordingIndex[reserveId] !== 'undefined';
    }

    /** 録画中・準備中の件数を返す */
    public getPowerCounts(): { recordingCount: number; recordingPreparationCount: number } {
        const states = Object.values(this.recordingIndex).map(recorder => recorder.getPowerState());
        return {
            recordingCount: states.filter(state => state === 'recording').length,
            recordingPreparationCount: states.filter(state => state === 'preparing').length,
        };
    }

    /**
     * 指定された reserve id の録画をキャンセルする
     * @param reserveId: ReserveId
     * @param isPlanToDelete: boolean 録画ファイルが削除される予定か
     * @return Promise<void>
     */
    public async cancel(reserveId: apid.ReserveId, isPlanToDelete: boolean): Promise<void> {
        this.recordingFailureRetryCount.delete(reserveId);
        const recording = this.recordingIndex[reserveId];
        if (typeof recording === 'undefined') {
            // 存在しないのでスルー
            return;
        }

        this.deleteRecording(reserveId);

        this.log.system.info(`cancel recording reserveId: ${reserveId}, isPlanToDelete: ${isPlanToDelete}`);
        return recording.cancel(isPlanToDelete);
    }

    /** 録画中のセッションを再開可能な状態で閉じる */
    public async shutdown(): Promise<void> {
        const results = await Promise.allSettled(
            Object.values(this.recordingIndex).map(recorder => recorder.shutdown()),
        );
        for (const result of results) {
            if (result.status === 'rejected') {
                this.log.system.error('recording shutdown error');
                this.log.system.error(result.reason);
            }
        }
    }

    /**
     * タイマーを再設定する
     */
    public resetTimer(): void {
        this.log.system.info('reset timer');

        for (const key in this.recordingIndex) {
            this.recordingIndex[key].resetTimer();
        }
    }
}

export default RecordingManageModel;
