import * as http from 'http';
import { inject, injectable } from 'inversify';
import { finished } from 'stream';
import * as apid from '../../../../api';
import * as mapid from '../../../../node_modules/mirakurun/api';
import Reserve from '../../../db/entities/Reserve';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IMirakurunClientModel from '../../IMirakurunClientModel';
import LongTimer from '../../../util/LongTimer';
import IRecordingStreamCreator from './IRecordingStreamCreator';
import { resolveRecordingTimingConfig } from './RecordingTimingConfig';
import { toMirakurunPriority } from '../reservation/ReservationPriorityUtil';
import RecordingSourceLeaseManager from './RecordingSourceLeaseManager';
import TunerCompatibilityUtil from '../../../util/TunerCompatibilityUtil';
import IBackendProvider from '../../backend/IBackendProvider';
import IBackendRouter from '../../backend/IBackendRouter';

interface TunerProgram {
    reserve: Reserve;
    stream: http.IncomingMessage | null;
}

interface TunerStatus {
    index: number;
    types: mapid.ChannelType[];
    programs: TunerProgram[];
}

interface StreamSession {
    stream: http.IncomingMessage;
    // 予約終了ハードタイマー。legacy program stream は Mirakurun 任せなので null のまま
    timer: LongTimer | null;
}

@injectable()
export default class RecordingStreamCreator implements IRecordingStreamCreator {
    private log: ILogger;
    private configuration: IConfiguration;
    private mirakurunClientModel: IMirakurunClientModel;
    private backendRouter: IBackendRouter;
    private tuners: TunerStatus[] = [];
    private cleanupTimer: NodeJS.Timeout | null = null;
    // tuner 割当が無い競合予約も含め、service stream の寿命を stream 実体単位で管理する
    private streamIndex: { [key: number]: StreamSession } = {};
    // stream 取得前に届いた endAt 変更 (EPG 追従による延長など) を覚えておく
    private pendingEndAt: { [key: number]: number } = {};
    // stream が切れても再接続先の tuner を保つ
    private reserveTunerIndex: { [key: number]: number | null } = {};
    private closeReasonIndex = new WeakMap<http.IncomingMessage, Exclude<IRecordingStreamCreator.CloseReason, null>>();
    private sourceLeaseManager: RecordingSourceLeaseManager;
    private streamLeaseReleases = new WeakMap<http.IncomingMessage, () => void>();

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IMirakurunClientModel')
        mirakurunClientModel: IMirakurunClientModel,
        @inject('IBackendRouter') backendRouter: IBackendRouter,
    ) {
        this.log = logger.getLogger();
        this.sourceLeaseManager = new RecordingSourceLeaseManager(message => this.log.system.info(message));
        this.configuration = configuration;
        this.mirakurunClientModel = mirakurunClientModel;
        this.backendRouter = backendRouter;
    }

    /**
     * tuner 情報セット
     * @param tuners: mapid.TunerDevice[]
     */
    public setTuner(tuners: mapid.TunerDevice[]): void {
        const previous = new Map(this.tuners.map(tuner => [tuner.index, tuner]));
        this.tuners = tuners.map(tuner => ({
            index: tuner.index,
            types: tuner.types,
            programs: previous.get(tuner.index)?.programs ?? [],
        }));

        // 念の為 30 分毎ににゴミを削除
        if (this.cleanupTimer !== null) clearInterval(this.cleanupTimer);
        this.cleanupTimer = setInterval(
            () => {
                const now = new Date().getTime();
                for (const tuner of this.tuners) {
                    tuner.programs = tuner.programs.filter(p => {
                        return now - p.reserve.endAt < 12 * 60 * 60 * 1000;
                    });
                }
            },
            30 * 60 * 1000,
        );
        this.cleanupTimer.unref?.();
    }

    /**
     * 現在ストリームを保持する予約のチューナー割当を返す。
     * @return { reserveId: number; tunerIndex: number }[]
     */
    public getActiveTunerAssignments(): { reserveId: number; tunerIndex: number }[] {
        return Object.keys(this.reserveTunerIndex)
            .map(reserveId => {
                const id = Number(reserveId);
                const tunerSlot = this.reserveTunerIndex[id];
                return {
                    reserveId: id,
                    tunerIndex:
                        tunerSlot === null || tunerSlot === undefined ? null : (this.tuners[tunerSlot]?.index ?? null),
                };
            })
            .filter(
                (assignment): assignment is { reserveId: number; tunerIndex: number } =>
                    assignment.tunerIndex !== null && this.streamIndex[assignment.reserveId] !== undefined,
            );
    }

    /**
     * 指定した reserveId の情報を削除する
     * @param reserveId: apid.ReserveId
     */
    private deleteReserve(reserveId: apid.ReserveId, expectedStream: http.IncomingMessage): void {
        this.streamLeaseReleases.get(expectedStream)?.();
        this.streamLeaseReleases.delete(expectedStream);
        const session = this.streamIndex[reserveId];
        if (session?.stream === expectedStream) {
            session.timer?.clear();
            delete this.streamIndex[reserveId];
            delete this.pendingEndAt[reserveId];
        }

        for (const tuner of this.tuners) {
            for (let i = tuner.programs.length - 1; i >= 0; i--) {
                if (tuner.programs[i].reserve.id === reserveId && tuner.programs[i].stream === expectedStream) {
                    tuner.programs.splice(i, 1);
                    this.log.system.debug(`delete stream: ${reserveId}`);
                }
            }
        }
    }

    /**
     * stream を生成する
     * @param reserve: Reserve
     * @return Promise<http.IncomingMessage>
     */
    public async create(reserve: Reserve, abortSignal?: AbortSignal): Promise<http.IncomingMessage> {
        if (reserve.isConflict === true && this.configuration.getConfig().reservation?.scheduler === 'legacy') {
            this.reserveTunerIndex[reserve.id] = null;
            // tuner の割当がないのでそのままストリームを取得
            const managedEnd = this.usesManagedEnd(reserve);
            const stream = await this.getStream(reserve, abortSignal);
            this.registerStream(reserve, stream, managedEnd);
            return stream;
        }

        const tunerId = await this.getTunerId(reserve);
        if (tunerId === null) {
            this.reserveTunerIndex[reserve.id] = null;
            // 割り当てられる tuner がなかった
            this.log.system.warn(`TunerAssignmentError programId: ${reserve.id}`);
            const managedEnd = this.usesManagedEnd(reserve);
            const stream = await this.getStream(reserve, abortSignal);
            this.registerStream(reserve, stream, managedEnd);
            return stream;
        }

        this.reserveTunerIndex[reserve.id] = tunerId;

        // stream 取得
        const managedEnd = this.usesManagedEnd(reserve);
        const stream = this.getStream(reserve, abortSignal);

        // create tuner program
        const tunerProgram: TunerProgram = {
            reserve: reserve,
            stream: null,
        };

        // tuner に追加
        this.tuners[tunerId].programs.push(tunerProgram);

        try {
            // stream 登録
            const s = await stream;
            tunerProgram.stream = s;
            this.registerStream(reserve, s, managedEnd);
        } catch (err: any) {
            const index = this.tuners[tunerId].programs.indexOf(tunerProgram);
            if (index !== -1) this.tuners[tunerId].programs.splice(index, 1);
            throw err;
        }

        return stream;
    }

    /** 同じ tuner 枠へ録画 stream を再接続する */
    public async reconnect(reserve: Reserve, abortSignal?: AbortSignal): Promise<http.IncomingMessage> {
        const tunerId = this.reserveTunerIndex[reserve.id];
        const managedEnd = this.usesManagedEnd(reserve);
        if (tunerId === null || tunerId === undefined) {
            const stream = await this.getStream(reserve, abortSignal);
            this.registerStream(reserve, stream, managedEnd);
            return stream;
        }

        const tuner = this.tuners[tunerId];
        if (tuner === undefined) throw new Error(`Recording tuner disappeared: ${tunerId}`);
        const tunerProgram: TunerProgram = { reserve, stream: null };
        tuner.programs.push(tunerProgram);
        try {
            const stream = await this.getStream(reserve, abortSignal);
            tunerProgram.stream = stream;
            this.registerStream(reserve, stream, managedEnd);
            return stream;
        } catch (err) {
            const index = tuner.programs.indexOf(tunerProgram);
            if (index !== -1) tuner.programs.splice(index, 1);
            throw err;
        }
    }

    /** 録画終了後に予約の tuner・timer 台帳を解放する */
    public release(reserveId: number): void {
        const session = this.streamIndex[reserveId];
        session?.timer?.clear();
        delete this.streamIndex[reserveId];
        delete this.pendingEndAt[reserveId];
        delete this.reserveTunerIndex[reserveId];
        for (const tuner of this.tuners) {
            tuner.programs = tuner.programs.filter(program => program.reserve.id !== reserveId);
        }
    }

    /**
     * 割当可能な tunerId を返す
     * @param reserve: ReserveProgram
     * @return Promise<number | null>
     */
    private async getTunerId(reserve: Reserve): Promise<number | null> {
        const config = this.configuration.getConfig();
        if (config.reservation?.scheduler !== 'legacy') {
            const plannedIndex = reserve.plannedTunerIndex;
            const index = this.tuners.findIndex(tuner => tuner.index === plannedIndex);
            const selected = this.tuners[index];
            if (
                selected !== undefined &&
                TunerCompatibilityUtil.isTunerCompatibleWithChannelType(selected.types, reserve.channelType)
            ) {
                if (
                    selected.programs.length === 0 ||
                    selected.programs.every(item => item.reserve.channel === reserve.channel)
                )
                    return index;

                // 既存の末尾欠け条件だけで明け渡し、開始済みの非 allowEndLack 録画を奪わない。
                const now = Date.now();
                const allowedEndLackMs = IRecordingStreamCreator.PREP_TIME;
                if (
                    selected.programs.every(
                        item => item.reserve.allowEndLack === true && item.reserve.endAt - now <= allowedEndLackMs,
                    )
                ) {
                    for (const item of selected.programs) {
                        if (item.stream !== null) this.closeStream(item.stream, 'tuner-handoff');
                    }
                    selected.programs = [];
                    return index;
                }
            }

            const fallbackIndex = await this.findFirstFitTuner(reserve);
            this.log.system.info(
                `planner tuner fallback: reserveId=${reserve.id}, plannedTunerIndex=${plannedIndex ?? 'null'}, tunerIndex=${fallbackIndex ?? 'none'}`,
            );
            return fallbackIndex;
        }

        return this.findFirstFitTuner(reserve);
    }

    private async findFirstFitTuner(reserve: Reserve): Promise<number | null> {
        // tuner に空きがないかチェック
        for (let i = 0; i < this.tuners.length; i++) {
            // tuner の放送波が一致 && 録画していない or channel が同一
            if (
                TunerCompatibilityUtil.isTunerCompatibleWithChannelType(this.tuners[i].types, reserve.channelType) &&
                (this.tuners[i].programs.length === 0 || this.tuners[i].programs[0].reserve.channel === reserve.channel)
            ) {
                return i;
            }
        }

        // 末尾を削ることで終了できる tuner を探す。
        // ここの閾値は「許容できる末尾欠け」であって張り付き時間ではない。
        // prepRecSec に連動させると、張り付きを延ばした分だけ実行中の
        // allowEndLack 録画の末尾を切り落としてしまう
        const now = new Date().getTime();
        const allowedEndLackMs = IRecordingStreamCreator.PREP_TIME;
        for (let i = 0; i < this.tuners.length; i++) {
            if (TunerCompatibilityUtil.isTunerCompatibleWithChannelType(this.tuners[i].types, reserve.channelType)) {
                let isOk = true;
                for (const p of this.tuners[i].programs) {
                    if (p.reserve.allowEndLack === false || p.reserve.endAt - now > allowedEndLackMs) {
                        isOk = false;
                        break;
                    }
                }

                // 末尾が削れない or 終了時刻が合わない
                if (isOk === false) {
                    continue;
                }

                // Mirakurun から最新の番組情報を取得して延長がないか確認
                const mirakurun = this.mirakurunClientModel.getClient();
                for (const p of this.tuners[i].programs) {
                    // 時刻指定予約はスキップ
                    if (p.reserve.programId === null) {
                        continue;
                    }

                    try {
                        const newProgram = await mirakurun.getProgram(p.reserve.programId);
                        if (newProgram.startAt + newProgram.duration - now > allowedEndLackMs) {
                            // 延長があった
                            isOk = false;
                            break;
                        }
                    } catch (err: any) {
                        this.log.system.warn(`tuner program get error: ${p.reserve.id}`);
                    }
                }

                // 延長があった
                if (isOk === false) {
                    continue;
                }

                // ストリーム停止
                for (const p of this.tuners[i].programs) {
                    if (p.stream !== null) {
                        this.closeStream(p.stream, 'tuner-handoff');
                    }
                }

                // program 削除
                this.tuners[i].programs = [];

                return i;
            }
        }

        // 割り当てられる tuner が無かった
        return null;
    }

    /**
     * ストリーム取得
     * @param reserve: ReserveProgram
     * @return Promise<http.IncomingMessage>
     */
    private getStream(reserve: Reserve, abortSignal?: AbortSignal): Promise<http.IncomingMessage> {
        const provider = this.backendRouter.selectPrimaryForStream(reserve.channelId, 'record');
        const config = this.configuration.getConfig();
        const priority = toMirakurunPriority(
            reserve.isConflict ? config.conflictPriority : config.recPriority,
            reserve.priority,
            config.streamingPriority,
            reserve.isConflict,
            config.recPriority,
        );
        this.log.system.info(
            `recording stream request: reserveId: ${reserve.id}, programId: ${reserve.programId ?? 'time-specified'},` +
                ` channelId: ${reserve.channelId}, priority: ${priority},` +
                ` mode: ${reserve.programId === null ? 'service' : (config.recording?.programStreamMode ?? 'service')}`,
        );

        if (reserve.programId === null) {
            // 時刻指定予約
            if (config.recording?.shareUpstreamStream !== false) {
                return this.getSharedServiceStream(reserve, provider, priority, abortSignal);
            }
            return this.getTimeSpecifiedStream(reserve, provider, priority, abortSignal);
        } else {
            // programId 予約も既定ではサービスストリームを使い、EIT 境界を Recorder 側で管理する。
            if (config.recording?.programStreamMode === 'program') {
                return provider.getProgramStream({
                    programId: reserve.programId,
                    decode: true,
                    priority: priority,
                    signal: abortSignal,
                    purpose: 'record',
                }) as Promise<http.IncomingMessage>;
            }
            if (config.recording?.shareUpstreamStream !== false) {
                return this.getSharedServiceStream(reserve, provider, priority, abortSignal);
            }
            return provider.getServiceStream({
                channelId: reserve.channelId,
                decode: true,
                priority: priority,
                signal: abortSignal,
                purpose: 'record',
            }) as Promise<http.IncomingMessage>;
        }
    }

    /** 同じ channel / priority / decode 条件の service stream lease を取得する */
    private async getSharedServiceStream(
        reserve: Reserve,
        provider: IBackendProvider,
        priority: number,
        abortSignal?: AbortSignal,
    ): Promise<http.IncomingMessage> {
        if (reserve.endAt < Date.now()) throw new Error('TimeSpecifiedStreamTimeoutError');
        const lease = await this.sourceLeaseManager.acquire(
            reserve.channelId,
            () =>
                provider.getServiceStream({
                    channelId: reserve.channelId,
                    decode: true,
                    priority,
                    purpose: 'record',
                }) as Promise<http.IncomingMessage>,
            `priority:${priority}:decode:true`,
            { reserveId: reserve.id, priority },
        );
        const branch = lease.stream as unknown as http.IncomingMessage;
        const release = (): void => {
            abortSignal?.removeEventListener('abort', release);
            lease.release();
        };
        this.streamLeaseReleases.set(branch, release);
        if (abortSignal?.aborted === true) release();
        else abortSignal?.addEventListener('abort', release, { once: true });
        return branch;
    }

    /**
     * 時刻指定予約の stream を返す
     * @param reserve: Reserve
     * @param provider: IBackendProvider
     * @return Promise<http.IncomingMessage>
     */
    private async getTimeSpecifiedStream(
        reserve: Reserve,
        provider: IBackendProvider,
        priority: number,
        abortSignal?: AbortSignal,
    ): Promise<http.IncomingMessage> {
        if (reserve.endAt < new Date().getTime()) {
            // 終了時刻が過ぎていないかチェック
            throw new Error('TimeSpecifiedStreamTimeoutError');
        }

        // mirakurun から channel stream を受け取る
        const channelStream = await provider
            .getServiceStream({ channelId: reserve.channelId, decode: true, priority: priority, signal: abortSignal, purpose: 'record' })
            .catch(err => {
                this.log.system.error(`stream get error ${reserve.channelId}`);
                this.log.system.error(err);
                throw err;
            });

        // EDCB と同様、録画開始前にチャンネルを開いた状態で EIT[p/f] を取得する。
        // ここで予約時刻まで待つと、RecordingStartGate が前番組の延長や早始まりを
        // 判定できる時間がなくなる。呼び出し側がデータを消費しながら開始を判定する。
        return channelStream as http.IncomingMessage;
    }

    /**
     * stream 停止
     * @param reserve: Reserve
     */
    private destroyStream(reserve: Reserve): void {
        const session = this.streamIndex[reserve.id];
        const stream = session?.stream ?? null;
        if (session !== undefined) {
            session.timer?.clear();
            session.timer = null;
        }

        if (stream !== null) {
            this.closeStream(stream, 'scheduled-end');
        }
    }

    /** 予約終了時刻 + margin のハードタイマーを設定する */
    private setEndTimer(reserve: Reserve, session: StreamSession): void {
        const delay = reserve.endAt - new Date().getTime() + this.getTiming(reserve).endMarginMs;
        // 数週間先の時刻指定予約でも setTimeout の 32bit 上限で即発火しないようにする。
        // timer は張り直すたびに作り直し、下の同一性チェックで古い発火を弾けるようにする
        session.timer?.clear();
        const timer = new LongTimer();
        session.timer = timer;
        timer.set(
            () => {
                // clear と同時に発火した古い timer が新しい session を閉じないようにする
                if (this.streamIndex[reserve.id] !== session || session.timer !== timer) return;
                this.destroyStream(reserve);
            },
            Math.max(0, delay),
        );
    }

    /** 取得した stream を寿命管理へ登録する */
    private registerStream(reserve: Reserve, stream: http.IncomingMessage, managedEnd: boolean): void {
        const oldSession = this.streamIndex[reserve.id];
        if (oldSession !== undefined && oldSession.stream !== stream) {
            oldSession.timer?.clear();
            this.closeStream(oldSession.stream, 'superseded');
        }
        const session: StreamSession = { stream, timer: null };
        this.streamIndex[reserve.id] = session;
        // legacy program stream は Mirakurun 自身が番組終了境界を管理する
        if (managedEnd) {
            // 準備中に EPG 追従で endAt が動いていたらそちらを使う
            const pending = this.pendingEndAt[reserve.id];
            const target =
                typeof pending === 'number' && pending !== reserve.endAt ? { ...reserve, endAt: pending } : reserve;
            if (target !== reserve) {
                this.log.system.info(`apply pending endAt: reserveId: ${reserve.id}, ${reserve.endAt} -> ${pending}`);
            }
            this.setEndTimer(target as Reserve, session);
        }
        delete this.pendingEndAt[reserve.id];
        finished(stream, {}, err => {
            // 予定終了で自ら destroy した場合は premature close になるため error 扱いしない
            if (err && this.closeReasonIndex.get(stream) === undefined) {
                this.log.system.error(`RecordingStreamCreator stream error: ${reserve.id}`);
                this.log.system.error(err);
            }
            this.deleteReserve(reserve.id, stream);
        });
    }

    /**
     * 時刻指定予約の endAt を変更する
     * @param reserve
     */
    public changeEndAt(reserve: Reserve): void {
        const session = this.streamIndex[reserve.id];
        if (session === undefined) {
            // 録画準備中で stream をまだ取得していない。create() に渡された古い Reserve で
            // 終了タイマーが張られないよう、新しい endAt を覚えておいて registerStream で使う
            // (呼び出し側を待たせると、張り付き 2 分の間ずっと予約更新が止まる)
            this.pendingEndAt[reserve.id] = reserve.endAt;

            return;
        }

        if (session.timer === null) {
            // legacy program stream は Mirakurun が終了境界を管理するので何もしない
            return;
        }

        // timer 再設定
        this.setEndTimer(reserve, session);
    }

    /**
     * stream が予約終了ハードタイマーで閉じられたかを返す
     * @param stream: http.IncomingMessage
     * @return IRecordingStreamCreator.CloseReason
     */
    public getCloseReason(stream: http.IncomingMessage): IRecordingStreamCreator.CloseReason {
        return this.closeReasonIndex.get(stream) ?? null;
    }

    /** stream の終了理由を記録する (最初の理由を保持) */
    public markClose(stream: http.IncomingMessage, reason: Exclude<IRecordingStreamCreator.CloseReason, null>): void {
        if (this.closeReasonIndex.has(stream) === false) this.closeReasonIndex.set(stream, reason);
    }

    /** 理由を記録して stream を破棄する */
    public closeStream(stream: http.IncomingMessage, reason: Exclude<IRecordingStreamCreator.CloseReason, null>): void {
        this.markClose(stream, reason);
        stream.destroy();
    }

    /**
     * 現在の config から録画タイミングを解決する
     * @return ReturnType<typeof resolveRecordingTimingConfig>
     */
    private getTiming(reserve?: Reserve): ReturnType<typeof resolveRecordingTimingConfig> {
        const config = this.configuration.getConfig();

        return resolveRecordingTimingConfig(
            config.recording,
            config.timeSpecifiedStartMargin,
            config.timeSpecifiedEndMargin,
            reserve,
        );
    }

    /** 現在設定で EPGStation が終了境界を管理する stream か */
    private usesManagedEnd(reserve: Reserve): boolean {
        return reserve.programId === null || this.configuration.getConfig().recording?.programStreamMode !== 'program';
    }
}
