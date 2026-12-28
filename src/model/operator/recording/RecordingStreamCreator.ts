import * as http from 'http';
import { inject, injectable } from 'inversify';
import { finished, Readable } from 'stream';
import * as apid from '../../../../api';
import * as mapid from '../../../../node_modules/mirakurun/api';
import Reserve from '../../../db/entities/Reserve';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IMirakurunClientModel from '../../IMirakurunClientModel';
import LongTimer from '../../../util/LongTimer';
import IRecordingStreamCreator, { RecordingStreamBackend } from './IRecordingStreamCreator';
import { resolveReservationRuntimeConfig } from '../reservation/ReservationRuntimeConfig';
import { resolveRecordingTimingConfig } from './RecordingTimingConfig';
import { resolveRecordingRetryConfig } from './RecordingRetryPolicy';
import BackendUrlRedactor from '../../backend/BackendUrlRedactor';
import { DEFAULT_BACKEND_ID } from '../../backend/IBackendProvider';
import { toMirakurunPriority } from '../reservation/ReservationPriorityUtil';
import RecordingSourceLeaseManager from './RecordingSourceLeaseManager';
import { waitForRecordingOpen } from './RecordingOpenDeadline';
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
    private tunerAllocationTail: Promise<void> = Promise.resolve();
    private pendingOpen = new Map<number, AbortController>();
    private cleanupTimer: NodeJS.Timeout | null = null;
    // tuner 割当が無い競合予約も含め、service stream の寿命を stream 実体単位で管理する
    private streamIndex: { [key: number]: StreamSession } = {};
    // stream 取得前に届いた endAt 変更 (EPG 追従による延長など) を覚えておく
    private pendingEndAt: { [key: number]: number } = {};
    // 配列位置ではなく Mirakurun の実 index を保持し、一覧変更後も再接続先を特定する
    private reserveTunerIndex: { [key: number]: number | null } = {};
    private closeReasonIndex = new WeakMap<http.IncomingMessage, Exclude<IRecordingStreamCreator.CloseReason, null>>();
    private sourceLeaseManager: RecordingSourceLeaseManager;
    private streamLeaseReleases = new WeakMap<http.IncomingMessage, () => void>();
    // 録画 stream を実際に出したバックエンドと、そこへ切り替えた理由
    private streamBackends = new WeakMap<http.IncomingMessage, RecordingStreamBackend>();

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
        const seen = new Set<number>();
        const next: TunerStatus[] = [];
        for (const tuner of tuners) {
            if (!Number.isSafeInteger(tuner.index) || tuner.index < 0 || seen.has(tuner.index)) {
                this.log.system.warn(`invalid or duplicate tuner index: ${tuner.index}`);
                continue;
            }
            seen.add(tuner.index);
            const old = previous.get(tuner.index);
            if (old !== undefined) {
                old.types = tuner.types;
                next.push(old);
            } else {
                next.push({ index: tuner.index, types: tuner.types, programs: [] });
            }
        }
        this.tuners = next;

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
                return { reserveId: id, tunerIndex: this.reserveTunerIndex[id] ?? null };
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
            // legacy 競合予約も取得世代の管理は共通にする。
            return this.openWithTunerAllocation(reserve, abortSignal, undefined, true);
        }

        return this.openWithTunerAllocation(reserve, abortSignal);
    }

    /** 同じ実 tuner index を優先するが、消失・競合時は再割当する。 */
    public async reconnect(reserve: Reserve, abortSignal?: AbortSignal): Promise<http.IncomingMessage> {
        return this.openWithTunerAllocation(reserve, abortSignal, this.reserveTunerIndex[reserve.id]);
    }

    /** チューナー割当は EPGStation 内の台帳。物理チューナーの強制指定ではない。 */
    private async openWithTunerAllocation(
        reserve: Reserve,
        abortSignal?: AbortSignal,
        preferredIndex?: number | null,
        skipAllocation = false,
    ): Promise<http.IncomingMessage> {
        this.pendingOpen.get(reserve.id)?.abort();
        const controller = new AbortController();
        this.pendingOpen.set(reserve.id, controller);
        const abort = (): void => controller.abort();
        if (abortSignal?.aborted) abort();
        else abortSignal?.addEventListener('abort', abort, { once: true });
        const ensureCurrent = (): void => {
            if (controller.signal.aborted) throw new Error('Recording stream open aborted');
        };
        let allocation: { tuner: TunerStatus; program: TunerProgram } | null = null;
        let opened = false;
        try {
            ensureCurrent();
            const managedEnd = this.usesManagedEnd(reserve);
            if (skipAllocation) this.reserveTunerIndex[reserve.id] = null;
            else allocation = await this.allocateTuner(reserve, preferredIndex, controller.signal);
            ensureCurrent();
            const stream = await this.getStream(reserve, controller.signal);
            if (controller.signal.aborted) {
                // 取消後に遅れて開いた上流・共有枝を登録しない。
                if (this.streamIndex[reserve.id]?.stream !== stream) {
                    this.closeStream(stream, 'obsolete');
                    this.streamLeaseReleases.get(stream)?.();
                    this.streamLeaseReleases.delete(stream);
                }
                ensureCurrent();
            }
            if (allocation !== null) allocation.program.stream = stream;
            this.registerStream(reserve, stream, managedEnd);
            opened = true;
            // 成功後も外部 abort を上流へ伝え、終了時にリスナーを解除する。
            finished(stream, {}, () => abortSignal?.removeEventListener('abort', abort));
            return stream;
        } catch (err) {
            if (allocation !== null) {
                const { tuner, program } = allocation;
                const index = tuner.programs.indexOf(program);
                if (index !== -1) tuner.programs.splice(index, 1);
            }
            throw err;
        } finally {
            if (!opened) abortSignal?.removeEventListener('abort', abort);
            if (this.pendingOpen.get(reserve.id) === controller) this.pendingOpen.delete(reserve.id);
        }
    }

    private canShareTuner(tuner: TunerStatus, reserve: Reserve): boolean {
        return (
            TunerCompatibilityUtil.isTunerCompatibleWithChannelType(tuner.types, reserve.channelType) &&
            tuner.programs.every(item => TunerCompatibilityUtil.isSamePhysicalChannel(item.reserve, reserve))
        );
    }

    /** 選択と台帳登録を直列化。上流 stream の取得完了は待たない。 */
    private async allocateTuner(
        reserve: Reserve,
        preferredIndex: number | null | undefined,
        abortSignal?: AbortSignal,
    ): Promise<{ tuner: TunerStatus; program: TunerProgram } | null> {
        const previous = this.tunerAllocationTail;
        let unlock!: () => void;
        this.tunerAllocationTail = new Promise<void>(resolve => {
            unlock = resolve;
        });
        await previous;
        try {
            if (abortSignal?.aborted) throw new Error('Recording tuner allocation aborted');
            let tuner = this.tuners.find(item => item.index === preferredIndex && this.canShareTuner(item, reserve));
            if (tuner === undefined) {
                const tunerId = await this.getTunerId(reserve, abortSignal);
                tuner = this.tuners.find(item => item.index === tunerId && this.canShareTuner(item, reserve));
            }
            if (abortSignal?.aborted) throw new Error('Recording tuner allocation aborted');
            if (tuner === undefined) {
                this.reserveTunerIndex[reserve.id] = null;
                this.log.system.warn(`TunerAssignmentError reserveId: ${reserve.id}`);
                return null;
            }
            const program: TunerProgram = { reserve, stream: null };
            tuner.programs.push(program);
            this.reserveTunerIndex[reserve.id] = tuner.index;
            return { tuner, program };
        } finally {
            unlock();
        }
    }

    /** 録画終了後に予約の tuner・timer 台帳を解放する */
    public release(reserveId: number): void {
        this.pendingOpen.get(reserveId)?.abort();
        this.pendingOpen.delete(reserveId);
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
    private async getTunerId(reserve: Reserve, abortSignal?: AbortSignal): Promise<number | null> {
        const config = this.configuration.getConfig();
        if (config.reservation?.scheduler !== 'legacy') {
            const plannedIndex = reserve.plannedTunerIndex;
            const selected = this.tuners.find(tuner => tuner.index === plannedIndex);
            if (selected !== undefined && this.canShareTuner(selected, reserve)) return selected.index;

            const fallbackIndex = await this.findFirstFitTuner(reserve, abortSignal, plannedIndex);
            this.log.system.info(
                `planner tuner fallback: reserveId=${reserve.id}, plannedTunerIndex=${plannedIndex ?? 'null'}, tunerIndex=${fallbackIndex ?? 'none'}`,
            );
            return fallbackIndex;
        }

        return this.findFirstFitTuner(reserve, abortSignal);
    }

    private async findFirstFitTuner(
        reserve: Reserve,
        abortSignal?: AbortSignal,
        preferredIndex?: number | null,
    ): Promise<number | null> {
        if (abortSignal?.aborted) return null;
        // 空き・同一 TS を優先し、他のチューナーが空いている間は録画の末尾を切らない。
        for (const tuner of this.tuners) {
            if (this.canShareTuner(tuner, reserve)) return tuner.index;
        }

        // すべての候補について合計 3 秒まで最新 EPG を待つ。台帳の割当ロックを無期限に保持しない。
        const deadline =
            Date.now() + resolveReservationRuntimeConfig(this.configuration.getConfig()).tunerHandoffEpgTimeoutMs;
        const candidates = [...this.tuners].sort(
            (a, b) => Number(b.index === preferredIndex) - Number(a.index === preferredIndex),
        );
        for (const tuner of candidates) {
            if (abortSignal?.aborted || Date.now() >= deadline) break;
            if (await this.tryHandoff(tuner, reserve, deadline, abortSignal)) return tuner.index;
        }
        return null;
    }

    /** 末尾欠けを明示許可され、かつ最新 EPG でも終了直前である場合だけ明け渡す。 */
    private async tryHandoff(
        tuner: TunerStatus,
        reserve: Reserve,
        deadline: number,
        abortSignal?: AbortSignal,
    ): Promise<boolean> {
        const maxLossMs = resolveReservationRuntimeConfig(this.configuration.getConfig()).tunerHandoffMaxTailLossMs;
        if (maxLossMs === 0) return false;
        const occupants = tuner.programs.map(program => ({
            program,
            reserve: program.reserve,
            startAt: program.reserve.startAt,
            endAt: program.reserve.endAt,
            programId: program.reserve.programId,
            stream: program.stream,
        }));
        const eligible = (): boolean =>
            !abortSignal?.aborted &&
            this.tuners.includes(tuner) &&
            TunerCompatibilityUtil.isTunerCompatibleWithChannelType(tuner.types, reserve.channelType) &&
            occupants.length > 0 &&
            tuner.programs.length === occupants.length &&
            occupants.every(
                (item, index) =>
                    tuner.programs[index] === item.program &&
                    item.program.reserve === item.reserve &&
                    item.program.reserve.startAt === item.startAt &&
                    item.program.reserve.endAt === item.endAt &&
                    item.program.reserve.programId === item.programId &&
                    item.program.stream === item.stream &&
                    item.stream !== null &&
                    item.reserve.allowEndLack === true &&
                    item.reserve.isTimeUndefined !== true &&
                    Number.isFinite(item.endAt) &&
                    item.endAt - Date.now() <= maxLossMs,
            );
        if (!eligible()) return false;
        for (const item of occupants) {
            // 時刻指定は予約時刻を正とする。番組指定は最新 EPG の確定終了時刻が必要。
            if (item.programId === null) continue;
            if (this.getStreamBackend(item.stream!)?.backendId !== DEFAULT_BACKEND_ID) return false;
            const remaining = deadline - Date.now();
            if (remaining <= 0 || !eligible()) return false;
            let timer: NodeJS.Timeout | undefined;
            try {
                const current = await Promise.race([
                    this.mirakurunClientModel.getClient().getProgram(item.programId),
                    new Promise<null>(resolve => {
                        timer = setTimeout(() => resolve(null), remaining);
                    }),
                ]);
                if (
                    current === null ||
                    current.id !== item.programId ||
                    !Number.isFinite(current.startAt) ||
                    !Number.isFinite(current.duration) ||
                    current.duration <= 1 ||
                    current.startAt !== item.startAt ||
                    current.startAt + current.duration !== item.endAt ||
                    current.startAt + current.duration - Date.now() > maxLossMs
                )
                    return false;
            } catch {
                this.log.system.warn(`tuner program get error: ${item.reserve.id}`);
                return false;
            } finally {
                if (timer !== undefined) clearTimeout(timer);
            }
        }
        // 待機中の予約延長・一覧更新・キャンセル後に古い情報で録画を止めない。
        if (!eligible()) return false;
        for (const item of occupants) this.closeStream(item.stream!, 'tuner-handoff');
        tuner.programs = [];
        return true;
    }

    /**
     * ストリーム取得
     * @param reserve: ReserveProgram
     * @return Promise<http.IncomingMessage>
     */
    private async getStream(reserve: Reserve, abortSignal?: AbortSignal): Promise<http.IncomingMessage> {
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

        if (reserve.recordAllServices === true) {
            // 全サービス予約は物理チャンネル stream 専用。サービス単位 lease とは共有しない。
            // programStreamMode=program は同時利用できないため、この予約では物理チャンネル要求を優先する。
            if (config.recording?.programStreamMode === 'program') {
                this.log.system.warn(`recordAllServices overrides programStreamMode for reserveId: ${reserve.id}`);
            }
            const providers = this.getRecordingCandidates(reserve.channelId).candidates;
            const failures: string[] = [];
            const shareUpstream = config.recording?.shareUpstreamStream !== false;
            for (const provider of providers) {
                if (provider.capabilities.channelStream !== true) {
                    failures.push(`${provider.id}: channelStream capability is false`);
                    continue;
                }
                try {
                    const stream = shareUpstream
                        ? await this.acquireSharedChannelBranch(reserve, provider, priority, abortSignal)
                        : await waitForRecordingOpen(
                              provider.getChannelStream({
                                  channelType: reserve.channelType as apid.ChannelType,
                                  channel: reserve.channel,
                                  decode: true,
                                  priority,
                                  signal: abortSignal,
                                  purpose: 'record',
                              }) as Promise<http.IncomingMessage>,
                              this.connectTimeoutMs(),
                              abortSignal,
                              late => this.closeStream(late, 'obsolete'),
                          );
                    if (shareUpstream === false) this.retainUpstream(stream, provider.id, abortSignal);
                    this.streamBackends.set(stream, {
                        backendId: provider.id,
                        failoverReason:
                            failures.length > 0
                                ? `recordAllServices fallback candidates: ${failures.join('; ')}`
                                : null,
                    });
                    return stream;
                } catch (err: unknown) {
                    const message = BackendUrlRedactor.redactText(err instanceof Error ? err.message : String(err));
                    failures.push(`${provider.id}: ${message}`);
                    // 明示的に未対応と分かる 404 のみサービス単位へ縮退する。
                    if (!/\b404\b|status(?:Code)?[=: ]+404/i.test(message)) throw err;
                }
            }
            const reason = failures.length > 0 ? failures.join('; ') : 'no recording backend';
            this.log.system.warn(
                `recordAllServices unavailable; falling back to main service: reserveId: ${reserve.id}, reason: ${reason}`,
            );
            const fallback =
                shareUpstream === true
                    ? await this.getSharedServiceStream(reserve, priority, abortSignal)
                    : await this.openWithFailover(
                          reserve,
                          (provider, firstDataTimeoutMs) =>
                              this.openServiceCandidate(reserve, provider, priority, abortSignal, firstDataTimeoutMs),
                          abortSignal,
                      );
            const previous = this.streamBackends.get(fallback);
            this.streamBackends.set(fallback, {
                backendId: previous?.backendId ?? DEFAULT_BACKEND_ID,
                failoverReason: `recordAllServices unavailable; recorded main service only: ${reason}`,
            });
            return fallback;
        }

        if (reserve.programId === null) {
            // 時刻指定予約
            if (config.recording?.shareUpstreamStream !== false) {
                return this.getSharedServiceStream(reserve, priority, abortSignal);
            }
            return this.getTimeSpecifiedStream(reserve, priority, abortSignal);
        } else {
            // programId 予約も既定ではサービスストリームを使い、EIT 境界を Recorder 側で管理する。
            if (config.recording?.programStreamMode === 'program') {
                // 番組単位の取得は既定の Mirakurun だけで行う (追加バックエンドは番組取得を持たない前提)
                const provider = this.backendRouter.selectPrimaryForStream(reserve.channelId, 'record');
                const stream = waitForRecordingOpen(
                    provider.getProgramStream({
                        programId: reserve.programId,
                        decode: true,
                        priority: priority,
                        signal: abortSignal,
                        purpose: 'record',
                    }) as Promise<http.IncomingMessage>,
                    this.connectTimeoutMs(),
                    abortSignal,
                    late => this.closeStream(late, 'obsolete'),
                );
                if (this.backendRouter.hasAdditionalBackends?.() !== true) return stream;
                return stream.then(result => {
                    this.retainUpstream(result, provider.id, abortSignal);
                    return result;
                });
            }
            if (config.recording?.shareUpstreamStream !== false) {
                return this.getSharedServiceStream(reserve, priority, abortSignal);
            }
            return this.openWithFailover(
                reserve,
                (provider, firstDataTimeoutMs) =>
                    this.openServiceCandidate(reserve, provider, priority, abortSignal, firstDataTimeoutMs),
                abortSignal,
            );
        }
    }

    /**
     * 録画の取得候補を返す。追加バックエンドが無い構成は従来どおり既定の 1 件 (failover は false)
     * @param channelId: apid.ChannelId
     * @return { candidates: IBackendProvider[]; failover: boolean }
     */
    private getRecordingCandidates(channelId: apid.ChannelId): { candidates: IBackendProvider[]; failover: boolean } {
        if (this.backendRouter.hasAdditionalBackends?.() !== true) {
            return { candidates: [this.backendRouter.selectPrimaryForStream(channelId, 'record')], failover: false };
        }

        return { candidates: this.backendRouter.selectForStream(channelId, 'record'), failover: true };
    }

    /**
     * 録画の取得候補を優先順に試す (Cold Standby)。
     * 接続失敗・HTTP エラー・firstDataTimeoutMs 内に TS が来ない候補は次へ進む。最後の候補の失敗は呼び出し側へ返す。
     * 追加バックエンドが無い場合は従来どおり既定の 1 件だけを、初回データを確かめず使う。
     * @param reserve: Reserve
     * @param open: (provider, firstDataTimeoutMs) => Promise<http.IncomingMessage> 1 候補から stream を開く。timeout が null なら初回データを確かめない
     * @return Promise<http.IncomingMessage>
     */
    private async openWithFailover(
        reserve: Reserve,
        open: (provider: IBackendProvider, firstDataTimeoutMs: number | null) => Promise<http.IncomingMessage>,
        abortSignal?: AbortSignal,
    ): Promise<http.IncomingMessage> {
        const { candidates, failover } = this.getRecordingCandidates(reserve.channelId);
        if (candidates.length === 0) {
            throw new Error(`BackendIsNotAvailable: channelId: ${reserve.channelId}, purpose: record`);
        }
        const firstDataTimeoutMs = resolveRecordingRetryConfig(
            this.configuration.getConfig().recording,
        ).firstDataTimeoutMs;
        const failures: string[] = [];
        const isAborted = (): boolean => abortSignal?.aborted === true;
        for (let index = 0; index < candidates.length; index++) {
            const provider = candidates[index];
            const isLast = index === candidates.length - 1;
            const owner = Symbol(provider.id);
            // 録画の中止後は別の候補を開かない (単独の既定は従来どおり呼び出し先に任せる)
            if (failover === true && isAborted()) break;
            // 既定の Mirakurun は useForRecording に関係なく先頭に置くため、遮断器の試行権は取らない
            if (
                failover === true &&
                provider.id !== DEFAULT_BACKEND_ID &&
                this.backendRouter.beginStreamAttempt(provider.id, owner) === false
            ) {
                continue;
            }
            // 最後の候補は初回データを確かめない (従来どおり RecorderModel の開始待ちに任せる)
            const timeoutMs = failover === true && isLast === false ? firstDataTimeoutMs : null;
            try {
                const stream = await waitForRecordingOpen(open(provider, timeoutMs), null, abortSignal, late => {
                    this.closeStream(late, 'obsolete');
                    this.streamLeaseReleases.get(late)?.();
                    this.streamLeaseReleases.delete(late);
                });
                if (isAborted()) {
                    this.closeStream(stream, 'obsolete');
                    this.streamLeaseReleases.get(stream)?.();
                    this.streamLeaseReleases.delete(stream);
                    throw new Error('Recording stream open aborted');
                }
                if (failover === true && this.streamLeaseReleases.has(stream) === false) {
                    this.retainUpstream(stream, provider.id, abortSignal);
                }
                // 試行権 (半開きの試験) を必ず結果で閉じる。最後の候補は初回データを確かめないため接続の成立を成功とみなす
                if (failover === true) this.backendRouter.reportStreamSuccess(provider.id);
                this.streamBackends.set(stream, {
                    backendId: provider.id,
                    failoverReason: failures.length === 0 ? null : failures.join('; '),
                });
                if (failures.length > 0) {
                    this.log.system.warn(
                        `recording backend failover: reserveId: ${reserve.id}, channelId: ${reserve.channelId}, to: ${provider.id}`,
                    );
                }
                return stream;
            } catch (err: unknown) {
                const message = BackendUrlRedactor.redactText(err instanceof Error ? err.message : String(err));
                // 録画の中止による失敗はバックエンドの障害ではないため、遮断器へ報告しない
                if (failover === true && isAborted() === false)
                    this.backendRouter.reportStreamFailure(provider.id, message);
                if (isLast === true || isAborted()) throw err;
                failures.push(`${provider.id}: ${message}`);
                this.log.system.warn(
                    `recording backend failover: reserveId: ${reserve.id}, ${provider.id} -> next candidate (${message})`,
                );
            } finally {
                if (failover && provider.id !== DEFAULT_BACKEND_ID) {
                    this.backendRouter.cancelStreamAttempt?.(provider.id, owner);
                }
            }
        }

        throw new Error(`BackendIsNotAvailable: channelId: ${reserve.channelId}, purpose: record`);
    }

    /**
     * 1 候補から非共有のサービスストリームを開く。timeout 指定時は初回データまで確かめる
     * @param reserve: Reserve
     * @param provider: IBackendProvider
     * @param priority: number
     * @param abortSignal: AbortSignal | undefined
     * @param firstDataTimeoutMs: number | null
     * @return Promise<http.IncomingMessage>
     */
    private async openServiceCandidate(
        reserve: Reserve,
        provider: IBackendProvider,
        priority: number,
        abortSignal: AbortSignal | undefined,
        firstDataTimeoutMs: number | null,
    ): Promise<http.IncomingMessage> {
        if (firstDataTimeoutMs === null) {
            return waitForRecordingOpen(
                provider.getServiceStream({
                    channelId: reserve.channelId,
                    decode: true,
                    priority: priority,
                    signal: abortSignal,
                    purpose: 'record',
                }) as Promise<http.IncomingMessage>,
                this.connectTimeoutMs(),
                abortSignal,
                late => this.closeStream(late, 'obsolete'),
            );
        }

        const controller = new AbortController();
        const onAbort = (): void => controller.abort();
        if (abortSignal?.aborted === true) controller.abort();
        else abortSignal?.addEventListener('abort', onAbort, { once: true });
        const startedAt = Date.now();
        const request = provider.getServiceStream({
            channelId: reserve.channelId,
            decode: true,
            priority: priority,
            signal: controller.signal,
            purpose: 'record',
        }) as Promise<http.IncomingMessage>;
        let stream: http.IncomingMessage;
        try {
            const timeout = Math.min(firstDataTimeoutMs, this.connectTimeoutMs() ?? firstDataTimeoutMs);
            stream = await waitForRecordingOpen(
                request,
                timeout,
                abortSignal,
                late => this.closeStream(late, 'obsolete'),
                `NoDataWithin${timeout}ms`,
            );
        } catch (err: unknown) {
            abortSignal?.removeEventListener('abort', onAbort);
            controller.abort();
            throw err;
        }
        // 成功した stream は録画側の中止 (abortSignal) で閉じられるように、リスナーを残す
        try {
            await this.waitForFirstChunk(
                stream,
                Math.max(0, firstDataTimeoutMs - (Date.now() - startedAt)),
                abortSignal,
            );
        } catch (err: unknown) {
            abortSignal?.removeEventListener('abort', onAbort);
            controller.abort();
            if (stream.destroyed === false) stream.destroy();
            throw err;
        }

        finished(stream, {}, () => abortSignal?.removeEventListener('abort', onAbort));
        return stream;
    }

    /** 接続待ちの期限。未指定なら null (期限なし) */
    private connectTimeoutMs(): number | null {
        const ms = resolveRecordingRetryConfig(this.configuration.getConfig().recording).connectTimeoutMs;
        return ms > 0 ? ms : null;
    }

    /**
     * stream の最初の chunk が届くまで待つ。届いた chunk は stream に戻し、読み手が従来どおり受け取れる状態にする
     * (データを消費せず、flowing を null に戻す)
     * @param stream: http.IncomingMessage
     * @param timeoutMs: number
     * @return Promise<void>
     */
    private waitForFirstChunk(stream: http.IncomingMessage, timeoutMs: number, signal?: AbortSignal): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            let timer: NodeJS.Timeout | null = null;
            const cleanup = (): void => {
                if (timer !== null) clearTimeout(timer);
                stream.removeListener('readable', onReadable);
                stream.removeListener('error', onFailed);
                stream.removeListener('close', onFailed);
                stream.removeListener('end', onFailed);
                signal?.removeEventListener('abort', onAbort);
            };
            const onReadable = (): void => {
                const chunk = stream.read() as Buffer | null;
                if (chunk === null) return;
                // 読み取りで消費した分を戻す。readable リスナーを外すと flowing は null に戻る
                stream.unshift(chunk);
                cleanup();
                resolve();
            };
            const onFailed = (): void => {
                cleanup();
                reject(new Error(`UpstreamClosedBeforeData`));
            };
            const onAbort = (): void => {
                cleanup();
                reject(new Error('Recording stream open aborted'));
            };
            if (signal?.aborted) {
                onAbort();
                return;
            }
            signal?.addEventListener('abort', onAbort, { once: true });
            stream.on('readable', onReadable);
            stream.once('error', onFailed);
            stream.once('close', onFailed);
            stream.once('end', onFailed);
            timer = setTimeout(() => {
                cleanup();
                reject(new Error(`NoDataWithin${timeoutMs}ms`));
            }, timeoutMs);
        });
    }

    /** 同じ channel / priority / decode / backend 条件の service stream lease を取得する */
    private async getSharedServiceStream(
        reserve: Reserve,
        priority: number,
        abortSignal?: AbortSignal,
    ): Promise<http.IncomingMessage> {
        if (reserve.endAt < Date.now()) throw new Error('TimeSpecifiedStreamTimeoutError');
        const branch = await this.openWithFailover(
            reserve,
            (provider, firstDataTimeoutMs) => this.acquireSharedBranch(reserve, provider, priority, firstDataTimeoutMs),
            abortSignal,
        );
        const release = (): void => {
            abortSignal?.removeEventListener('abort', release);
            this.streamLeaseReleases.get(branch)?.();
        };
        finished(branch, {}, release);
        // lease の解放は枝ごとに 1 回だけ行う (枝の登録時に決めた解放関数を使う)
        if (abortSignal?.aborted === true) release();
        else abortSignal?.addEventListener('abort', release, { once: true });
        return branch;
    }

    /**
     * 1 候補のバックエンドから共有上流の枝を取得する
     * @param reserve: Reserve
     * @param provider: IBackendProvider
     * @param priority: number
     * @param firstDataTimeoutMs: number | null
     * @return Promise<http.IncomingMessage>
     */
    private async acquireSharedBranch(
        reserve: Reserve,
        provider: IBackendProvider,
        priority: number,
        firstDataTimeoutMs: number | null,
    ): Promise<http.IncomingMessage> {
        // バックエンドごとに上流を分ける。別バックエンドの上流を同じ lease に混ぜない
        const lease = await this.sourceLeaseManager.acquire(
            reserve.channelId,
            () =>
                waitForRecordingOpen(
                    provider.getServiceStream({
                        channelId: reserve.channelId,
                        decode: true,
                        priority,
                        purpose: 'record',
                    }) as Promise<Readable>,
                    this.connectTimeoutMs(),
                    undefined,
                    late => late.destroy(),
                ),
            `priority:${priority}:decode:true:backend:${provider.id}`,
            { reserveId: reserve.id, priority },
            firstDataTimeoutMs,
            this.backendRouter.hasAdditionalBackends?.() === true
                ? stream => this.retainUpstream(stream, provider.id)
                : undefined,
        );
        const branch = lease.stream as unknown as http.IncomingMessage;
        this.streamLeaseReleases.set(branch, () => lease.release());
        this.streamBackends.set(branch, { backendId: provider.id, failoverReason: null });
        return branch;
    }

    /** 物理チャンネル単位の全サービス上流から予約用の枝を取得する。 */
    private async acquireSharedChannelBranch(
        reserve: Reserve,
        provider: IBackendProvider,
        priority: number,
        abortSignal?: AbortSignal,
    ): Promise<http.IncomingMessage> {
        const physicalChannel = {
            channelType: reserve.channelType as apid.ChannelType,
            channel: reserve.channel,
        };
        const lease = await this.sourceLeaseManager.acquire(
            reserve.channelId,
            () =>
                waitForRecordingOpen(
                    provider.getChannelStream({
                        ...physicalChannel,
                        decode: true,
                        priority,
                        purpose: 'record',
                    }) as Promise<Readable>,
                    this.connectTimeoutMs(),
                    undefined,
                    late => late.destroy(),
                ),
            // 同じ物理 multiplex でも backend / priority / decode の違う上流は混ぜない。
            // service ID は含めないため、互換条件が揃えばサービス違いの予約間で共有する。
            `priority:${priority}:decode:true:backend:${provider.id}`,
            { reserveId: reserve.id, priority },
            null,
            this.backendRouter.hasAdditionalBackends?.() === true
                ? stream => this.retainUpstream(stream, provider.id)
                : undefined,
            physicalChannel,
        );
        const branch = lease.stream as unknown as http.IncomingMessage;
        const release = (): void => {
            abortSignal?.removeEventListener('abort', release);
            lease.release();
        };
        this.streamLeaseReleases.set(branch, release);
        finished(branch, {}, release);
        if (abortSignal?.aborted === true) release();
        else abortSignal?.addEventListener('abort', release, { once: true });
        this.streamBackends.set(branch, { backendId: provider.id, failoverReason: null });
        return branch;
    }

    /** 実上流の寿命を 1 本単位で追跡する。 */
    private retainUpstream(stream: Readable, backendId: string, abortSignal?: AbortSignal): void {
        if (stream.destroyed === true || stream.readableEnded === true || abortSignal?.aborted === true) return;
        this.backendRouter.retainUpstream(backendId);
        let released = false;
        const release = (): void => {
            if (released === true) return;
            released = true;
            abortSignal?.removeEventListener('abort', release);
            stream.removeListener('end', release);
            stream.removeListener('close', release);
            stream.removeListener('error', release);
            this.backendRouter.releaseUpstream(backendId);
        };
        stream.once('end', release);
        stream.once('close', release);
        stream.once('error', release);
        abortSignal?.addEventListener('abort', release, { once: true });
    }

    /**
     * 時刻指定予約の stream を返す
     * @param reserve: Reserve
     * @param priority: number
     * @param abortSignal: AbortSignal | undefined
     * @return Promise<http.IncomingMessage>
     */
    private async getTimeSpecifiedStream(
        reserve: Reserve,
        priority: number,
        abortSignal?: AbortSignal,
    ): Promise<http.IncomingMessage> {
        if (reserve.endAt < new Date().getTime()) {
            // 終了時刻が過ぎていないかチェック
            throw new Error('TimeSpecifiedStreamTimeoutError');
        }

        // mirakurun から channel stream を受け取る
        const channelStream = await this.openWithFailover(
            reserve,
            (provider, firstDataTimeoutMs) =>
                this.openServiceCandidate(reserve, provider, priority, abortSignal, firstDataTimeoutMs).catch(err => {
                    this.log.system.error(`stream get error ${reserve.channelId}`);
                    this.log.system.error(err);
                    throw err;
                }),
            abortSignal,
        );

        // EDCB と同様、録画開始前にチャンネルを開いた状態で EIT[p/f] を取得する。
        // ここで予約時刻まで待つと、RecordingStartGate が前番組の延長や早始まりを
        // 判定できる時間がなくなる。呼び出し側がデータを消費しながら開始を判定する。
        return channelStream;
    }

    /**
     * 録画 stream を実際に出したバックエンドと切替理由を返す (不明なら null)
     * @param stream: http.IncomingMessage
     * @return RecordingStreamBackend | null
     */
    public getStreamBackend(stream: http.IncomingMessage): RecordingStreamBackend | null {
        return this.streamBackends.get(stream) ?? null;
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
        // 録画中の延長をハードタイマーだけでなく明け渡し判定の台帳にも反映する。
        for (const tuner of this.tuners) {
            for (const program of tuner.programs) {
                if (program.reserve.id === reserve.id) program.reserve = reserve;
            }
        }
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
