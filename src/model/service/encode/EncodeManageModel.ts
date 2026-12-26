import { NoEncodeSlotBeforeSpawn, EncodePreflightRejected } from './NoEncodeSlotBeforeSpawn';
import { randomUUID } from 'node:crypto';
import * as path from 'path';
import * as events from 'events';
import { inject, injectable } from 'inversify';
import { cloneDeep } from 'lodash';
import * as apid from '../../../../api';
import IEncodeEvent from '../../event/IEncodeEvent';
import IConfiguration from '../../IConfiguration';
import IExecutionManagementModel from '../../IExecutionManagementModel';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IEncodeManageModel, { EncodeInfoItem, EncodeQueueInfo, EncodeRecordedIdIndex } from './IEncodeManageModel';
import IEncodeQueueStoreModel from './IEncodeQueueStoreModel';
import { EncodeOption, EncoderModelProvider, IEncoderModel } from './IEncoderModel';

@injectable()
class EncodeManageModel implements IEncodeManageModel {
    private log: ILogger;
    private executeManagementModel: IExecutionManagementModel;
    private encoderModelProvider: EncoderModelProvider;
    private encodeEvent: IEncodeEvent;
    private queueStore: IEncodeQueueStoreModel;
    private concurrentEncodeNum: number;
    private waitQueue: IEncoderModel[] = [];
    private runningQueue: IEncoderModel[] = [];
    private idCnt: number = 1;
    private queueState: 'starting' | 'ready' | 'held' = 'starting';
    private claims = new Map<number, string>();
    private stopping = false;
    public stopAdmission(): void {
        this.stopping = true;
    }
    private onHold?: () => void;
    public onQueueHold(fn: () => void): void {
        this.onHold = fn;
    }
    private hold(reason: string): void {
        if (this.queueState === 'held') return;
        this.queueState = 'held';
        this.log.encode.error(`EncodeQueueHeld: ${reason}; inspect offline, never assume descendants stopped`);
        this.onHold?.();
        this.encodeEvent.emitUpdateEncodeProgress?.();
    }
    private restoring: Promise<void> | undefined;
    public isQueueHeld(): boolean {
        return this.queueState === 'held';
    }
    private assertQueueReady(): void {
        if (this.stopping || this.queueState !== 'ready') throw new Error('EncodeQueueUnavailable');
    }
    // プロセス枠不足によるリトライ回数を encodeId 単位で保持する
    private processShortageRetryCntMap: Map<apid.EncodeId, number> = new Map();

    private listener: events.EventEmitter = new events.EventEmitter();

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configure: IConfiguration,
        @inject('IExecutionManagementModel') executeManagementModel: IExecutionManagementModel,
        @inject('EncoderModelProvider') encoderModelProvider: EncoderModelProvider,
        @inject('IEncodeEvent') encodeEvent: IEncodeEvent,
        @inject('IEncodeQueueStoreModel') queueStore: IEncodeQueueStoreModel,
    ) {
        this.log = logger.getLogger();
        this.executeManagementModel = executeManagementModel;
        this.concurrentEncodeNum = configure.getConfig().concurrentEncodeNum;
        this.encoderModelProvider = encoderModelProvider;
        this.encodeEvent = encodeEvent;
        this.queueStore = queueStore;

        this.listener.on(EncodeManageModel.NEEDS_CHECK_QUEUE_EVENT, this.checkQueue.bind(this));
    }

    /**
     * 保存されているエンコードキューを復元する
     * Service プロセスの起動時に一度だけ呼び出す
     *
     * 未着手のジョブを復元する。起動済みで中断したジョブは、子プロセスが残っている可能性があるため
     * 再実行せずに外す (元ファイルは残る)。旧形式で未処理のジョブがある場合は保留する
     * @return Promise<void>
     */
    public async restore(): Promise<void> {
        if (!this.restoring)
            this.restoring = this.loadBeforePublishing().catch(err => {
                // Ordinary GUI/recording remains available. Do not overwrite the original queue,
                // report an apparently idle background, or partially replay valid-looking items.
                this.hold('restore or unresolved claim');
                this.log.encode.error(err instanceof Error ? err.name : 'restore error');
            });
        await this.restoring;
    }

    private async loadBeforePublishing(): Promise<void> {
        const stored = await this.queueStore.load();
        if (stored === null) {
            this.queueState = 'ready';
            return;
        }
        const validId = (n: number): boolean => Number.isSafeInteger(n) && n > 0 && n < Number.MAX_SAFE_INTEGER;
        if (stored.format !== 2 || !stored.claims || typeof stored.claims !== 'object' || Array.isArray(stored.claims))
            throw new Error('EncodeQueueRequiresOperatorReview');
        if (!validId(stored.idCnt) || !Array.isArray(stored.items)) throw new Error('EncodeQueueFileIsBroken');
        const ids = new Set<number>();
        for (const item of stored.items) {
            if (
                !item ||
                !validId(item.encodeId) ||
                ids.has(item.encodeId) ||
                !validId(item.recordedId) ||
                !validId(item.sourceVideoFileId) ||
                typeof item.mode !== 'string' ||
                !item.mode ||
                typeof item.parentDir !== 'string' ||
                typeof item.removeOriginal !== 'boolean' ||
                (item.directory !== undefined && typeof item.directory !== 'string')
            )
                throw new Error('EncodeQueueFileIsBroken');
            ids.add(item.encodeId);
        }
        const claimed = Object.keys(stored.claims).map(Number);
        if (!claimed.every(id => ids.has(id))) throw new Error('EncodeQueueFileIsBroken');
        const interrupted = stored.items.filter(item => claimed.includes(item.encodeId));
        const items = stored.items
            .filter(item => !claimed.includes(item.encodeId))
            .map(item =>
                interrupted.some(other => other.sourceVideoFileId === item.sourceVideoFileId)
                    ? { ...item, removeOriginal: false }
                    : item,
            );
        if (items.length > 0 && this.concurrentEncodeNum <= 0) throw new Error('EncodeDisabledWithPendingJobs');
        const staged: IEncoderModel[] = [];
        let nextId = stored.idCnt;
        for (const item of items) {
            const encoder = await this.encoderModelProvider();
            encoder.setOption(item);
            staged.push(encoder);
        }
        for (const item of stored.items) nextId = Math.max(nextId, item.encodeId + 1);
        this.waitQueue = staged;
        this.idCnt = nextId;
        this.queueState = 'ready';
        if (interrupted.length) {
            for (const item of interrupted) {
                this.log.encode.error(
                    `interrupted encode is not restarted; check its output and add it again if needed. ` +
                        `encodeId: ${item.encodeId}, recordedId: ${item.recordedId}, mode: ${item.mode}`,
                );
            }
            await this.saveQueue();
        }
        if (staged.length) {
            this.log.encode.info(`restore encode queue: ${staged.length} items`);
            this.emitNeedsCheckQueue();
        }
    }

    // Called only inside the same execution lock as its in-memory transition.
    // Never dispatch on a rejected or ambiguous commit. Recovery re-reads disk.
    private async saveQueue(receipt?: { delivery: string; digest: string; ids: number[] }, arm = false): Promise<void> {
        this.assertQueueReady();
        const items = [...this.runningQueue, ...this.waitQueue].map(e => e.getEncodeOption());
        try {
            if (items.some(item => !item)) throw new Error('EncodeOptionMissing');
            await this.queueStore.save(
                {
                    format: 2,
                    idCnt: this.idCnt,
                    items: items as EncodeOption[],
                    claims: Object.fromEntries(this.claims),
                },
                receipt,
                arm,
            );
        } catch (err) {
            this.hold('durable write not confirmed');
            throw err;
        }
    }

    /**
     * エンコード情報を queue に積む
     * @param addOption: apid.AddEncodeProgramOption
     * @return apid.EncodeId
     */
    public async push(addOption: apid.AddEncodeProgramOption): Promise<apid.EncodeId> {
        this.assertQueueReady();
        if (this.concurrentEncodeNum <= 0) {
            throw new Error('CncurrentEncodeNumIsZero');
        }

        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(EncodeManageModel.ADD_ENCODE_PRIPORITY);

        let encodeId: apid.EncodeId;
        try {
            this.assertQueueReady();
            encodeId = await this.pushWithExecution(addOption);
        } finally {
            this.executeManagementModel.unLockExecution(exeId);
        }
        this.encodeEvent.emitAddEncode(encodeId);
        return encodeId;
    }

    private async pushWithExecution(addOption: apid.AddEncodeProgramOption): Promise<apid.EncodeId> {
        // encoder を生成する
        const encoder = await this.encoderModelProvider();
        const option = this.createEncodeOption(addOption);
        encoder.setOption(option);

        // queue に積む
        this.waitQueue.push(encoder);
        await this.saveQueue();
        this.emitNeedsCheckQueue();

        this.log.encode.info(`add new encode: ${option.encodeId}`);

        return option.encodeId;
    }

    public async arm(): Promise<void> {
        const lock = await this.executeManagementModel.getExecution(EncodeManageModel.ADD_ENCODE_PRIPORITY);
        try {
            this.assertQueueReady();
            if (!this.queueStore.armed) throw Error('AutoEncodeLedgerUnavailable');
            if (!this.queueStore.armed()) await this.saveQueue(undefined, true);
            if (!this.queueStore.armed()) throw Error('AutoEncodeLedgerUnavailable');
        } finally {
            this.executeManagementModel.unLockExecution(lock);
        }
    }
    public canTakeNew(): boolean {
        return (
            !this.stopping &&
            this.queueState === 'ready' &&
            this.concurrentEncodeNum > 0 &&
            this.waitQueue.length + this.runningQueue.length < 256
        );
    }
    public identity(): string | null {
        return this.queueStore.identity?.() ?? null;
    }
    public async receipt(delivery: string, digest: string): Promise<{ ids: number[]; active: boolean } | null> {
        if (!this.queueStore.lookup) throw Error('AutoEncodeLedgerUnavailable');
        return this.queueStore.lookup(delivery, digest);
    }
    public async admit(delivery: string, digest: string, jobs: apid.AddEncodeProgramOption[]): Promise<number[]> {
        if (!/^[a-f0-9-]{36}$/.test(delivery) || !/^[a-f0-9]{64}$/.test(digest) || !jobs.length || jobs.length > 3)
            throw Error('AutoEncodeInvalidDelivery');
        const exeId = await this.executeManagementModel.getExecution(EncodeManageModel.ADD_ENCODE_PRIPORITY);
        try {
            const seen = await this.receipt(delivery, digest);
            if (seen) return seen.ids;
            this.assertQueueReady();
            if (this.concurrentEncodeNum <= 0 || this.waitQueue.length + this.runningQueue.length + jobs.length > 256)
                throw Error('AutoEncodeBackpressure');
            const staged: IEncoderModel[] = [],
                ids: number[] = [];
            for (const job of jobs) {
                const encoder = await this.encoderModelProvider(),
                    option = this.createEncodeOption(job);
                encoder.setOption(option);
                staged.push(encoder);
                ids.push(option.encodeId);
            }
            this.assertQueueReady();
            this.waitQueue.push(...staged);
            await this.saveQueue({ delivery, digest, ids });
            this.emitNeedsCheckQueue();
            for (const id of ids) this.encodeEvent.emitAddEncode(id);
            return ids;
        } finally {
            this.executeManagementModel.unLockExecution(exeId);
        }
    }

    /**
     * エンコードオプションを生成する
     * @param baseOption: apid.AddEncodeProgramOption
     * @returns EncodeOption
     */
    private createEncodeOption(baseOption: apid.AddEncodeProgramOption): EncodeOption {
        // encoder のオプションを生成
        const encodeOption: EncodeOption = cloneDeep(baseOption) as any;
        const encodeId = this.idCnt;
        encodeOption.encodeId = encodeId;

        // idCnt をインクリメント
        if (!Number.isSafeInteger(this.idCnt) || this.idCnt >= Number.MAX_SAFE_INTEGER - 1)
            throw new Error('EncodeIdExhausted');
        this.idCnt++;

        return encodeOption;
    }

    /**
     * queue の状態をチェックする必要がある場合に呼ぶ
     */
    private emitNeedsCheckQueue(): void {
        if (!this.stopping && this.queueState === 'ready')
            this.listener.emit(EncodeManageModel.NEEDS_CHECK_QUEUE_EVENT);
    }

    /**
     * queue をチェックする
     * @return Promise<void>
     */
    private async checkQueue(): Promise<void> {
        // 実行権取得
        // 取得に失敗 (タイムアウト) した場合は queue を放置すると誰もチェックしなくなるため、
        // 一定時間後に再度チェックを行わせる
        let exeId: string;
        try {
            exeId = await this.executeManagementModel.getExecution(EncodeManageModel.CREATE_ENCODING_PROCESS_PRIPORITY);
        } catch (err: any) {
            this.log.encode.error('get execution error at checkQueue');
            this.log.encode.error(err);

            setTimeout(() => {
                this.emitNeedsCheckQueue();
            }, EncodeManageModel.CHECK_QUEUE_RETRY_INTERVAL);

            return;
        }

        // runningQueue がロック中 or 同時エンコード最大数に達している or waitQueue が空の場合はスルー
        if (
            this.stopping ||
            this.queueState !== 'ready' ||
            this.runningQueue.length >= this.concurrentEncodeNum ||
            this.waitQueue.length === 0
        ) {
            // 実行権開放
            this.executeManagementModel.unLockExecution(exeId);

            return;
        }

        // waitQueue から取り出す
        const encoder = this.waitQueue.shift();
        if (typeof encoder === 'undefined') {
            // 実行権開放
            this.executeManagementModel.unLockExecution(exeId);

            return;
        }

        // encodeOption が無い場合は何もしない
        const encodeOption = encoder.getEncodeOption();
        if (encodeOption === null) {
            // 実行権開放
            this.executeManagementModel.unLockExecution(exeId);
            this.log.encode.warn('encodeOption is null'); // encoder 生成時にセットされているはずなので警告を出す

            return;
        }

        // runningQueue に積む
        this.runningQueue.push(encoder);
        const claim = randomUUID();
        this.claims.set(encodeOption.encodeId, claim);
        try {
            await this.saveQueue();
        } catch {
            this.executeManagementModel.unLockExecution(exeId);
            return;
        }
        if (this.stopping) {
            this.executeManagementModel.unLockExecution(exeId);
            return;
        }

        // エンコード終了時の処理をセット
        // プロセス枠不足によるリトライ時は同一の encoder インスタンスを使い回すため、
        // 初回起動時 (= リトライ回数を保持していない) のみセットする。
        // encoder.setOnFinish() は内部で EventEmitter.once を使っており、
        // 呼び出す度にリスナーが積み増されてしまうため、多重登録を避ける必要がある。
        if (this.processShortageRetryCntMap.has(encodeOption.encodeId) === false) {
            encoder.setOnFinish((isError, outputFilePath, releaseReference) => {
                this.onFinish(isError, outputFilePath, encodeOption, releaseReference);
            });
        }

        // エンコードプロセス開始
        let isProcessShortageError = false;
        try {
            await encoder.start(
                () => !this.stopping && this.queueState === 'ready' && this.claims.get(encodeOption.encodeId) === claim,
            );
        } catch (err: any) {
            this.log.encode.error(`create encode process error: ${encoder.getEncodeId()}`);
            this.log.encode.error(err);

            if (err instanceof NoEncodeSlotBeforeSpawn) {
                // エンコードプロセスの枠不足が原因のエラー
                // (kill 可能な低優先度のプロセスが見つからなかった場合)
                // 設定ミスなどの恒久的なエラーではないため、破棄せずリトライする
                isProcessShortageError = true;
            } else {
                // 起動できなかったジョブは外し、後続のジョブを進める
                if (!(err instanceof EncodePreflightRejected)) {
                    this.log.encode.error(`encoder start failed: ${encodeOption.encodeId}`);
                }

                // エラー通知
                this.encodeEvent.emitErrorEncode();
                void this.finalize(encodeOption.encodeId).catch(() => this.hold('failed start could not retire'));
            }
        }

        // 実行権開放
        if (isProcessShortageError) {
            // Only the process manager's typed, pre-spawn admission rejection is retryable.
            try {
                await this.retryEncodeByProcessShortage(encoder, encodeOption);
            } catch {
                this.hold('retry transition unconfirmed');
            }
        }
        this.executeManagementModel.unLockExecution(exeId);
        if (!isProcessShortageError) {
            /**
             * checkQueue は 1 回の呼び出しで 1 件しか起動しないため、
             * 同時実行枠が複数空いている場合は続けてチェックを行わせる
             * (これを行わないと空き枠があるのに次のエンコードが開始されず、
             *  次の終了通知まで待たされてしまう)
             */
            this.emitNeedsCheckQueue();
        }
    }

    /**
     * プロセス枠不足でエンコード開始に失敗した encoder を waitQueue に戻し、
     * 一定時間後に再度キューのチェックを行わせる
     * リトライ回数が上限に達した場合は通常のエラーとして確定させる
     * @param encoder: IEncoderModel
     * @param encodeOption: EncodeOption
     */
    private async retryEncodeByProcessShortage(encoder: IEncoderModel, encodeOption: EncodeOption): Promise<void> {
        this.claims.delete(encodeOption.encodeId);
        // runningQueue から取り除く
        this.runningQueue = this.runningQueue.filter(q => {
            return q.getEncodeId() !== encodeOption.encodeId;
        });

        const retryCnt = (this.processShortageRetryCntMap.get(encodeOption.encodeId) || 0) + 1;

        if (retryCnt > EncodeManageModel.MAX_PROCESS_SHORTAGE_RETRY_CNT) {
            // リトライ上限に達したのでエラーとして確定させる
            this.log.encode.error(
                `encode process create error: process slot shortage retry limit exceeded, giving up. encodeId: ${encodeOption.encodeId}`,
            );
            this.log.encode.error(`枠不足でリトライ上限に達したため中止: ${encodeOption.encodeId}`);

            this.processShortageRetryCntMap.delete(encodeOption.encodeId);

            // エラー通知
            this.encodeEvent.emitErrorEncode();

            await this.saveQueue();
            process.nextTick(() => this.emitNeedsCheckQueue());
            return;
        }

        this.processShortageRetryCntMap.set(encodeOption.encodeId, retryCnt);

        this.log.encode.warn(
            `encode process create error: 
            process slot shortage. retry ${retryCnt}/${EncodeManageModel.MAX_PROCESS_SHORTAGE_RETRY_CNT} 
            after ${EncodeManageModel.PROCESS_SHORTAGE_RETRY_INTERVAL}ms. encodeId: ${encodeOption.encodeId}`,
        );

        // waitQueue の先頭に戻す (他のジョブに順番を追い越されないようにするため unshift する)
        this.waitQueue.unshift(encoder);
        await this.saveQueue();

        // 即時リトライするとプロセス枠が空くまでビジーループになるため、一定時間待ってから再チェックする
        setTimeout(() => {
            this.emitNeedsCheckQueue();
        }, EncodeManageModel.PROCESS_SHORTAGE_RETRY_INTERVAL);
    }

    /**
     * エンコード終了処理
     * @param isError: 異常終了か
     * @param outputFilePath: エンコードファイルパス
     * @param encodeOption: エンコードオプション
     */
    private onFinish(
        isError: boolean,
        outputFilePath: string | null,
        encodeOption: EncodeOption,
        releaseReference?: () => Promise<void>,
    ): void {
        if (this.stopping || this.queueState === 'held') {
            // Other jobs may still finish while the store is uncertain. Do not
            // authorize original deletion or claim that finalization was durable.
            void releaseReference?.().catch(err => this.log.encode.error(err));
            // 終了したジョブを実行中として数え続けない (保存済みの claim は残る)
            this.runningQueue = this.runningQueue.filter(q => q.getEncodeId() !== encodeOption.encodeId);
            return;
        }
        if (isError) {
            // 参照解放を確認できなくても、参照は台帳に残るため録画は削除されない。キューは進める。
            this.encodeEvent.emitErrorEncode();
            void Promise.resolve()
                .then(() => releaseReference?.())
                .catch(err => this.log.encode.error(err))
                .then(() => this.finalize(encodeOption.encodeId))
                .catch(() => this.hold('failed encode could not retire'));
        } else {
            // 終了通知 DB に登録を依頼
            const fileName = outputFilePath === null ? null : path.basename(outputFilePath);
            if (
                encodeOption.removeOriginal === true &&
                this.hasSamVideoFileIdItem(encodeOption.sourceVideoFileId, encodeOption.encodeId) === true
            ) {
                // queue に削除予定の videofile が存在するので、削除しないように false にする
                encodeOption.removeOriginal = false;
            }

            let acknowledged = false;
            this.encodeEvent.emitFinishEncode({
                recordedId: encodeOption.recordedId,
                videoFileId: encodeOption.sourceVideoFileId,
                parentDirName: encodeOption.parentDir,
                filePath:
                    outputFilePath === null || fileName === null
                        ? null
                        : typeof encodeOption.directory === 'undefined'
                          ? fileName
                          : path.join(encodeOption.directory, fileName),
                fullOutputPath: outputFilePath,
                mode: encodeOption.mode,
                removeOriginal: encodeOption.removeOriginal,
                releaseReference,
                canDeleteOriginal: () =>
                    !this.stopping &&
                    this.queueState === 'ready' &&
                    !this.hasSamVideoFileIdItem(encodeOption.sourceVideoFileId, encodeOption.encodeId),
                acknowledgeOutcome: ok => {
                    if (acknowledged) return;
                    acknowledged = true;
                    if (!ok) {
                        // 再実行はしないため、保留しても回復しない。元ファイルは削除していない。
                        this.log.encode.error(
                            `encode output registration not confirmed; check the output. ` +
                                `encodeId: ${encodeOption.encodeId}, recordedId: ${encodeOption.recordedId}`,
                        );
                    }
                    void this.finalize(encodeOption.encodeId).catch(() =>
                        this.hold('completion not durably confirmed'),
                    );
                },
            });
            return; // keep the durable claim until the registered finish consumer has finished
        }
    }

    /**
     * videoFileId で指定した video file id を持つ queue item が存在するか調べる
     * @param videoFileId: apid.VideoFileId
     * @param excludeEncodeId: apid.EncodeId 除外する encode id
     * @return boolean 存在するなら true を返す
     */
    private hasSamVideoFileIdItem(videoFileId: apid.VideoFileId, excludeEncodeId: apid.EncodeId): boolean {
        const runningItem = this.runningQueue.find(i => {
            const option = i.getEncodeOption();

            return option !== null && option.sourceVideoFileId === videoFileId && option.encodeId !== excludeEncodeId;
        });
        if (typeof runningItem !== 'undefined') {
            return true;
        }

        const waitItem = this.waitQueue.find(i => {
            const option = i.getEncodeOption();

            return option !== null && option.sourceVideoFileId === videoFileId && option.encodeId !== excludeEncodeId;
        });
        if (typeof waitItem !== 'undefined') {
            return true;
        }

        return false;
    }

    /**
     * 最終処理
     * @param encodeId: apid.EncodeId
     */
    private async finalize(encodeId: apid.EncodeId): Promise<void> {
        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(EncodeManageModel.CLEAR_QUEUE_PRIPORITY);

        try {
            this.assertQueueReady();
            this.claims.delete(encodeId);
            // runningQueue から encodeId の要素を削除する
            this.runningQueue = this.runningQueue.filter(q => {
                return q.getEncodeId() !== encodeId;
            });

            // プロセス枠不足のリトライ回数情報をクリアする
            this.processShortageRetryCntMap.delete(encodeId);

            // 完了した分を除いた queue を保存する
            await this.saveQueue();
        } finally {
            this.executeManagementModel.unLockExecution(exeId);
        }

        this.encodeEvent.emitUpdateEncodeProgress?.();
        process.nextTick(() => {
            this.emitNeedsCheckQueue();
        });
    }

    /**
     * 指定された encode id を queue から削除する
     * @param encodeId: apid.EncodeId
     */
    public async cancel(encodeId: apid.EncodeId): Promise<void> {
        this.assertQueueReady();
        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(EncodeManageModel.CANCEL_ENCODE_PRIPORITY);

        try {
            this.assertQueueReady();
            await this.cancelWithExecution(encodeId);
        } finally {
            this.executeManagementModel.unLockExecution(exeId);
        }
        // イベント発行
        this.encodeEvent.emitCancelEncode(encodeId);
    }

    private async cancelWithExecution(encodeId: apid.EncodeId): Promise<void> {
        this.log.encode.info(`cancel encode: ${encodeId}`);

        // runningQueue にあるので プロセスを殺す
        const runningQueueItem = this.getRunnginQueueItem(encodeId);
        if (typeof runningQueueItem !== 'undefined') {
            await runningQueueItem.cancel();
        } else {
            // waitQueue から削除
            // プロセス枠不足でリトライ待ちの状態で waitQueue に戻されているジョブも
            // ここで削除されるため、キャンセル後に復活することはない
            this.waitQueue = this.waitQueue.filter(q => {
                return q.getEncodeId() !== encodeId;
            });

            // プロセス枠不足のリトライ回数情報をクリアする
            this.processShortageRetryCntMap.delete(encodeId);

            // キャンセルした分を除いた queue を保存する
            await this.saveQueue();

            process.nextTick(() => {
                this.emitNeedsCheckQueue();
            });
        }
    }

    /**
     * 指定した encodeId を runningQueue から取り出す
     * @param encodeId: apid.EncodeId
     * @return IEncoderModel | undefined
     */
    private getRunnginQueueItem(encodeId: apid.EncodeId): IEncoderModel | undefined {
        return this.runningQueue.find(q => {
            return q.getEncodeId() === encodeId;
        });
    }

    /**
     * queu に積まれている要素の recorded id の索引を返す
     */
    public getRecordedIndex(): EncodeRecordedIdIndex {
        const index: EncodeRecordedIdIndex = {};

        for (const item of this.runningQueue) {
            const itemOption = item.getEncodeOption();
            if (itemOption === null) {
                continue;
            }

            if (typeof index[itemOption.recordedId] === 'undefined') {
                index[itemOption.recordedId] = [];
            }
            index[itemOption.recordedId].push({
                encodeId: itemOption.encodeId,
                name: itemOption.mode,
            });
        }

        for (const item of this.waitQueue) {
            const itemOption = item.getEncodeOption();
            if (itemOption === null) {
                continue;
            }

            if (typeof index[itemOption.recordedId] === 'undefined') {
                index[itemOption.recordedId] = [];
            }
            index[itemOption.recordedId].push({
                encodeId: itemOption.encodeId,
                name: itemOption.mode,
            });
        }

        return index;
    }

    /**
     * 指定した recordedId を持つエンコードをキャンセルする
     * @param recordedId: apid.RecordedId
     * @return Promise<void>
     */
    public async cancelEncodeByRecordedId(recordedId: apid.RecordedId): Promise<void> {
        this.assertQueueReady();
        const encodeIds: apid.EncodeId[] = [];

        // recordedId に該当する encodedId を取り出す
        // wait queue
        for (const item of this.waitQueue) {
            const itemOption = item.getEncodeOption();
            if (itemOption === null) {
                continue;
            }

            if (itemOption.recordedId === recordedId) {
                encodeIds.push(itemOption.encodeId);
            }
        }

        // running queue
        for (const item of this.runningQueue) {
            const itemOption = item.getEncodeOption();
            if (itemOption === null) {
                continue;
            }

            if (itemOption.recordedId === recordedId) {
                encodeIds.push(itemOption.encodeId);
            }
        }

        // 取り出した encodedId を元にキャンセル指示を出す
        let isError = false;
        for (const encodeId of encodeIds) {
            await this.cancel(encodeId).catch(err => {
                isError = true;
                this.log.encode.error(`cancel encode failed: ${encodeId}`);
                this.log.encode.error(err);
            });
        }

        // キャンセルに失敗した場合はエラーを履く
        if (isError !== false) {
            throw new Error('StopEncodeError');
        }
    }

    /**
     * queue に積まれているエンコード情報を返す
     * @return EncodeQueueInfo
     */
    public getEncodeInfo(): EncodeQueueInfo {
        const queueInfo: EncodeQueueInfo = {
            runningQueue: [],
            waitQueue: [],
        };

        // running queue
        for (const i of this.runningQueue) {
            const option = i.getEncodeOption();
            if (option === null) {
                continue;
            }

            const result: EncodeInfoItem = {
                id: option.encodeId,
                mode: option.mode,
                recordedId: option.recordedId,
            };

            const progress = i.getProgressInfo();
            if (progress !== null) {
                result.percent = progress.percent;
                result.log = progress.log;
            }

            queueInfo.runningQueue.push(result);
        }

        // wait queue
        for (const i of this.waitQueue) {
            const option = i.getEncodeOption();
            if (option === null) {
                continue;
            }

            queueInfo.waitQueue.push({
                id: option.encodeId,
                mode: option.mode,
                recordedId: option.recordedId,
            });
        }

        return queueInfo;
    }
}

namespace EncodeManageModel {
    export const UNLOCK_EVENT = 'unlockEvent';
    export const UNLOCK_TIMEOUT = 1000 * 60;
    export const CANCEL_ENCODE_PRIPORITY = 1;
    export const ADD_ENCODE_PRIPORITY = 2;
    export const CREATE_ENCODING_PROCESS_PRIPORITY = 2;
    export const CLEAR_QUEUE_PRIPORITY = 3;
    export const NEEDS_CHECK_QUEUE_EVENT = 'needsCheckQueue';
    export const ENCODE_PRIPORITY = 10;
    export const DEFAULT_TIMEOUT_RATE = 4.0;
    // プロセス枠不足でエンコード開始に失敗した際のリトライ間隔 (ms)
    export const PROCESS_SHORTAGE_RETRY_INTERVAL = 1000 * 30;
    // プロセス枠不足でエンコード開始に失敗した際の最大リトライ回数
    export const MAX_PROCESS_SHORTAGE_RETRY_CNT = 5;
    // 実行権の取得に失敗した際に queue を再チェックするまでの間隔 (ms)
    export const CHECK_QUEUE_RETRY_INTERVAL = 1000 * 10;
}

export default EncodeManageModel;
