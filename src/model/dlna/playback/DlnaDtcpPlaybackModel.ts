import { inject, injectable } from 'inversify';
import IConfiguration from '../../IConfiguration';
import ILoggerModel from '../../ILoggerModel';
import IDlnaSyncModel from '../sync/IDlnaSyncModel';
import IDlnaSidecarClient from '../sidecar/IDlnaSidecarClient';
import { DlnaSidecarError, DlnaSidecarPlaybackNotification, DlnaTimeRange } from '../sidecar/DlnaSidecarProtocol';
import IDlnaDtcpPlaybackModel, { DlnaDtcpPlaybackStartOption } from './IDlnaDtcpPlaybackModel';

/** 再生セッションの内部状態 (URL・トークンは持たない) */
interface PlaybackSession {
    /** sidecar の世代 (再起動で変わったら、そのセッションは sidecar と一緒に失われている) */
    generation: number;
    startedAt: number;
}

/**
 * DTCP-IP の再生セッションを管理する (Operator)。
 * 同時に動かせるのは MAX_SESSIONS 件まで。セッションは sidecar の通知で終わりを知り、
 * sidecar が落ちたら次の開始時に掃除する。
 */
@injectable()
export default class DlnaDtcpPlaybackModel implements IDlnaDtcpPlaybackModel {
    /** 同時に復号できる上限。復号は sidecar の 1 プロセスで行うため小さく保つ */
    public static readonly MAX_SESSIONS = 2;
    /** sidecar が受け口へ接続して復号を始めるまでの上限 (ミリ秒) */
    public static readonly START_TIMEOUT_MS = 20000;
    /** 停止要求の応答上限 (ミリ秒) */
    public static readonly STOP_TIMEOUT_MS = 5000;
    private static readonly ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    private static readonly TOKEN_PATTERN = /^[0-9a-f]{64}$/;
    private readonly sessions = new Map<string, PlaybackSession>();

    constructor(
        @inject('IConfiguration') private readonly configuration: IConfiguration,
        @inject('IDlnaSidecarClient') private readonly sidecar: IDlnaSidecarClient,
        @inject('IDlnaSyncModel') private readonly sync: IDlnaSyncModel,
        @inject('ILoggerModel') private readonly logger: ILoggerModel,
    ) {
        this.sidecar.on('playback', (notification: DlnaSidecarPlaybackNotification) => this.onPlayback(notification));
    }

    /**
     * 再生を開始する。機器・録画の解決、上限と重複の確認を行ったうえで sidecar に依頼する。
     * @param option: DlnaDtcpPlaybackStartOption
     * @return Promise<void>
     */
    public async start(option: DlnaDtcpPlaybackStartOption): Promise<void> {
        if (!DlnaDtcpPlaybackModel.isValidOption(option)) throw new Error('DlnaPlaybackInvalid');
        if (this.configuration.getConfig().dlna?.enabled !== true) throw new Error('DlnaDisabled');
        this.pruneSessions();
        if (this.sessions.has(option.playbackId)) throw new Error('DlnaPlaybackDuplicate');
        if (this.sessions.size >= DlnaDtcpPlaybackModel.MAX_SESSIONS) throw new Error('DlnaPlaybackBusy');

        // 上限の確認と枠の取得の間に await を挟まないよう、解決より先に枠を取る (同時開始で上限を超えない)
        this.sessions.set(option.playbackId, { generation: this.sidecar.restartCount, startedAt: Date.now() });
        try {
            const target = await this.sync.getPlaybackTarget(option.deviceId, option.itemId, option.resourceIndex);
            if (target.status !== 'dtcp') throw new Error('DlnaPlaybackUnavailable');
            await this.sidecar.call(
                'startPlayback',
                {
                    playbackId: option.playbackId,
                    location: target.location,
                    objectId: target.objectId,
                    resourceIndex: target.resourceIndex,
                    feedPort: option.feedPort,
                    feedToken: option.feedToken,
                    timeRange: option.timeRange ?? null,
                },
                { timeoutMs: DlnaDtcpPlaybackModel.START_TIMEOUT_MS },
            );
        } catch (error) {
            this.sessions.delete(option.playbackId);
            if (error instanceof Error && error.message === 'DlnaPlaybackUnavailable') throw error;
            // 例外の文言には sidecar の詳細が含まれうるため、コードだけをログへ出す
            const code = error instanceof DlnaSidecarError ? error.code : 'DLNA_PLAYBACK_FAILED';
            this.logger?.getLogger().system.warn(`DLNA の DTCP 再生を開始できなかった (${code})`);
            throw new Error('DlnaPlaybackUnavailable');
        }
    }

    /**
     * 再生を止める。sidecar への取消は依頼だけで、結果は通知で知らせる。
     * @param playbackId: string
     * @return Promise<boolean>
     */
    public async stop(playbackId: string): Promise<boolean> {
        if (typeof playbackId !== 'string' || !DlnaDtcpPlaybackModel.ID_PATTERN.test(playbackId)) return false;
        if (!this.sessions.has(playbackId)) return false;
        this.sessions.delete(playbackId);
        try {
            const result = await this.sidecar.call(
                'stopPlayback',
                { playbackId },
                { timeoutMs: DlnaDtcpPlaybackModel.STOP_TIMEOUT_MS },
            );
            return result.stopped === true;
        } catch {
            return false;
        }
    }

    /**
     * 開始要求の形を検証する (値はログへ出さない)
     * @param option: DlnaDtcpPlaybackStartOption
     * @return boolean
     */
    private static isValidOption(option: DlnaDtcpPlaybackStartOption): boolean {
        if (option === null || typeof option !== 'object') return false;
        const positive = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 1;
        return (
            typeof option.playbackId === 'string' &&
            DlnaDtcpPlaybackModel.ID_PATTERN.test(option.playbackId) &&
            positive(option.deviceId) &&
            positive(option.itemId) &&
            positive(option.resourceIndex) &&
            Number.isSafeInteger(option.feedPort) &&
            option.feedPort >= 1 &&
            option.feedPort <= 65535 &&
            typeof option.feedToken === 'string' &&
            DlnaDtcpPlaybackModel.TOKEN_PATTERN.test(option.feedToken) &&
            DlnaDtcpPlaybackModel.isValidTimeRange(option.timeRange)
        );
    }

    /**
     * 時間範囲の形を検証する。省略・null は全体の再生で有効。
     * @param range: DlnaTimeRange | null | undefined
     * @return boolean
     */
    private static isValidTimeRange(range: DlnaTimeRange | null | undefined): boolean {
        if (range === undefined || range === null) return true;
        if (typeof range !== 'object') return false;
        if (!Number.isSafeInteger(range.startMs) || range.startMs < 0) return false;
        if (range.endMs === null) return true;

        return Number.isSafeInteger(range.endMs) && range.endMs > range.startMs;
    }

    /**
     * sidecar の終了通知でセッションを閉じる
     * @param playback: DlnaSidecarPlaybackNotification
     */
    private onPlayback(playback: DlnaSidecarPlaybackNotification): void {
        if (!this.sessions.delete(playback.playbackId)) return;
        // 終了の種類と送信量だけを残す (ID・URL・エラーの詳細は残さない)
        this.logger
            ?.getLogger()
            .system.info(`DLNA の DTCP 再生が終了した (${playback.state}, ${playback.bytes} bytes)`);
    }

    /**
     * sidecar が再起動した後や止まったままのセッションを外す。
     */
    private pruneSessions(): void {
        const running = this.sidecar.isRunning();
        for (const [playbackId, session] of this.sessions) {
            if (!running || session.generation !== this.sidecar.restartCount) this.sessions.delete(playbackId);
        }
    }
}
