import { inject, injectable } from 'inversify';
import IEdcbApiModel from '../../api/edcb/IEdcbApiModel';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IEdcbDropAutoSyncModel from './IEdcbDropAutoSyncModel';

/** 同期の間隔の下限 (分)。EDCB への問い合わせが短い間隔で続かないようにする */
export const EDCB_DROP_SYNC_MIN_INTERVAL_MIN = 5;
/** 同期の間隔の上限 (分) = 1 日 */
export const EDCB_DROP_SYNC_MAX_INTERVAL_MIN = 1440;

/**
 * edcb.dropSyncIntervalMin を実際に使う間隔 (分) にする。無効 (未設定・0・負・数値でない) は null
 */
export const resolveDropSyncIntervalMin = (value: unknown): number | null => {
    if (typeof value !== 'number' || Number.isFinite(value) === false || value < 1) {
        return null;
    }
    return Math.min(Math.max(Math.floor(value), EDCB_DROP_SYNC_MIN_INTERVAL_MIN), EDCB_DROP_SYNC_MAX_INTERVAL_MIN);
};

/**
 * EDCB のドロップ情報を定期的に EPGStation の録画へ同期する。
 *
 * - edcb.url が設定され、edcb.dropSyncIntervalMin が 1 以上のあいだだけ動く (既定は無効)。設定は毎回読み直す
 * - 同期の中身は手動の同期 (POST /api/edcb/drops/sync) と同じ。ファイル名が一致する録画にドロップ情報が無いときだけ
 *   書き、既にあるドロップ情報は上書きしない。EDCB へは読み取り (GET) しか送らない
 * - 失敗しても止めず、次の周期で再試行する。何か同期したとき・失敗したときだけログに出す
 */
@injectable()
export default class EdcbDropAutoSyncModel implements IEdcbDropAutoSyncModel {
    /** 起動直後の最初の同期までの待ち (ms)。他の起動処理を妨げない */
    public static readonly FIRST_DELAY_MS = 60 * 1000;
    /** 無効なあいだに設定を見に来る間隔 (ms) */
    public static readonly IDLE_CHECK_MS = 5 * 60 * 1000;

    private readonly log: ILogger;
    private readonly configuration: IConfiguration;
    private readonly edcbApi: IEdcbApiModel;
    private timer: NodeJS.Timeout | null = null;
    private stopped: boolean = true;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IEdcbApiModel') edcbApi: IEdcbApiModel,
    ) {
        this.log = logger.getLogger();
        this.configuration = configuration;
        this.edcbApi = edcbApi;
    }

    public start(): void {
        if (this.stopped === false) {
            return;
        }
        this.stopped = false;
        this.schedule(EdcbDropAutoSyncModel.FIRST_DELAY_MS);
    }

    public stop(): void {
        this.stopped = true;
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
    }

    private schedule(delayMs: number): void {
        if (this.stopped === true) {
            return;
        }
        this.timer = setTimeout(() => {
            void this.tick();
        }, delayMs);
        this.timer.unref?.();
    }

    /**
     * 1 回ぶんの実行。次の予約は設定を読み直した間隔で入れる
     */
    public async tick(): Promise<void> {
        this.timer = null;
        const edcb = this.configuration.getConfig().edcb;
        const intervalMin =
            typeof edcb?.url === 'string' && edcb.url.trim() !== ''
                ? resolveDropSyncIntervalMin(edcb.dropSyncIntervalMin)
                : null;
        if (intervalMin === null) {
            this.schedule(EdcbDropAutoSyncModel.IDLE_CHECK_MS);
            return;
        }

        try {
            const { results } = await this.edcbApi.syncDrops();
            const synced = results.filter(r => r.synced === true).length;
            const failed = results.filter(
                r =>
                    r.synced === false &&
                    r.reason !== 'DropLogFileAlreadyExists' &&
                    r.reason !== 'AlreadySyncedInThisRun',
            ).length;
            if (synced > 0 || failed > 0) {
                this.log.system.info(`edcb drop auto sync: synced=${synced} failed=${failed}`);
            }
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            this.log.system.error(`edcb drop auto sync failed: ${message}`);
        }
        this.schedule(intervalMin * 60 * 1000);
    }
}
