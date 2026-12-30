import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import IConfiguration from '../../IConfiguration';
import INotificationDispatcher from '../../notification/INotificationDispatcher';
import { buildEdcbRecNotifyPayload, pickNewEdcbRecFailures } from '../../../util/EdcbRecNotify';
import { ConvEdcbKey, ConvService, convertEdcbDatesToRuleTimes } from '../../../util/EdcbRuleConvert';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IChannelDB from '../../db/IChannelDB';
import IProgramDB from '../../db/IProgramDB';
import {
    buildAutoAddKeyRest,
    EdcbAutoAddKeySpec,
    buildAutoAddRawAndKey,
    EdcbAutoAddData,
    EDCB_AUTO_ADD_DISABLED_PREFIX,
    EDCB_NOTIFY_UPDATE_AUTOADD_EPG,
    EDCB_NOTIFY_UPDATE_AUTOADD_MANUAL,
    EDCB_NOTIFY_UPDATE_REC_INFO,
    EDCB_NOTIFY_UPDATE_RESERVE_INFO,
    EdcbRecFileInfo,
    EdcbEventInfo,
    EdcbNotifySrvInfo,
    joinEdcbNotKey,
    splitEdcbNotKey,
    EdcbReserveData,
    EdcbServiceEventInfo,
} from './ctrlcmd/CtrlCmdStructs';
import ICtrlCmdClient from './ctrlcmd/ICtrlCmdClient';
import {
    describeEdcbNotify,
    describeEdcbRecStatus,
    resolveEdcbServerStatus,
    EdcbServerStatus,
} from '../../../util/EdcbNotify';
import { EDCB_NOT_CONFIGURED, EDCB_REQUEST_FAILED } from './EdcbClient';
import {
    EDCB_CONTROL_BAD_REQUEST,
    EDCB_CONTROL_CONFLICT,
    EDCB_CONTROL_NOT_ALLOWED,
    EDCB_CONTROL_NOT_FOUND,
} from './EdcbApiErrors';
import IEdcbCtrlCmdClientProvider from './IEdcbCtrlCmdClientProvider';
import IEdcbControlModel from './IEdcbControlModel';
import { readServiceDataMode, writeServiceDataMode, reserveRevision } from './EdcbReserveRevision';

/** EDCB の番組表と突き合わせるときに許す開始時刻の差 (ms)。参照実装の探索窓と同じ 5 分 */
const EPG_MATCH_TOLERANCE_MS = 5 * 60 * 1000;
/** FILETIME (1601-01-01 からの 100ns 刻み) の Unix エポックからの差 */
const FILETIME_EPOCH_DIFF = 116444736000000000n;
/** FILETIME 換算に足す日本時間オフセット (ms) */
const JST_OFFSET_MS = 9 * 3600 * 1000;
/** 優先度の範囲 (閉区間) */
const PRIORITY_MIN = 1;
const PRIORITY_MAX = 5;
/** 録画マージンの範囲 (秒、閉区間) */
const MARGIN_MIN = -3600;
const MARGIN_MAX = 3600;
/** 追加時の既定の優先度・追従・ぴったり */
const DEFAULT_PRIORITY = 2;
const DEFAULT_TUIJYUU = true;
const DEFAULT_PITTARI = false;

/**
 * unix ミリ秒を FILETIME (1601-01-01 からの 100ns 刻み) に換算する。
 * 仕様: BigInt(unixMs + 9h) * 10000n + 116444736000000000n
 * @param unixMs: number unix ミリ秒
 * @return bigint FILETIME
 */
const toFileTime = (unixMs: number): bigint => BigInt(unixMs + JST_OFFSET_MS) * 10000n + FILETIME_EPOCH_DIFF;

/**
 * 局を表す 64 ビットキーを組み立てる (onid << 32 | tsid << 16 | sid)
 * @param onid: number
 * @param tsid: number
 * @param sid: number
 * @return bigint
 */
const toServiceKey = (onid: number, tsid: number, sid: number): bigint =>
    (BigInt(onid) << 32n) | (BigInt(tsid) << 16n) | BigInt(sid);

/**
 * 予約が現在有効か (有効な recMode は 0..4)
 * @param recMode: number
 * @return boolean
 */
const isRecModeEnabled = (recMode: number): boolean => recMode >= 0 && recMode <= 4;

/**
 * 録画モードを有効・無効に関わらず元の有効な値 (0..4) に直す。未知の値はそのまま返す
 * @param recMode: number
 * @return number
 */
const baseRecMode = (recMode: number): number =>
    recMode >= 5 && recMode <= 9 ? (ENABLE_REC_MODE[recMode] ?? recMode) : recMode;

/** 無効化の書き換え表 (有効な recMode → 無効な recMode) */
const DISABLE_REC_MODE: Readonly<Record<number, number>> = { 0: 9, 1: 5, 2: 6, 3: 7, 4: 8 };
/** 有効化の書き換え表 (無効な recMode → 元の有効な recMode) */
const ENABLE_REC_MODE: Readonly<Record<number, number>> = { 9: 0, 5: 1, 6: 2, 7: 3, 8: 4 };

/**
 * 整数値を閉区間 [min, max] で検証して返す。でなければ EdcbControlBadRequest
 * @param value: unknown
 * @param name: string エラーメッセージに載せる項目名
 * @param min: number
 * @param max: number
 * @return number
 */
const assertIntegerInRange = (value: unknown, name: string, min: number, max: number): number => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
        throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: ${name} は ${min} 〜 ${max} の整数で指定してください`);
    }

    return value;
};

/**
 * 真偽値を検証して返す。でなければ EdcbControlBadRequest
 * @param value: unknown
 * @param name: string
 * @return boolean
 */
const assertBoolean = (value: unknown, name: string): boolean => {
    if (typeof value !== 'boolean') {
        throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: ${name} は真偽値で指定してください`);
    }

    return value;
};

/**
 * マージンの指定を検証する。開始と終了は両方指定か両方なし。
 * 指定されていれば範囲検証した値を返す
 * @param option: { startMarginSec?: number; endMarginSec?: number }
 * @return { specified: boolean; startMarginSec: number; endMarginSec: number }
 */
const resolveMargins = (option: {
    startMarginSec?: number;
    endMarginSec?: number;
}): { specified: boolean; startMarginSec: number; endMarginSec: number } => {
    const hasStart = option.startMarginSec !== undefined;
    const hasEnd = option.endMarginSec !== undefined;
    if (hasStart !== hasEnd) {
        throw new Error(
            `${EDCB_CONTROL_BAD_REQUEST}: startMarginSec と endMarginSec は両方指定するか両方なしで指定してください`,
        );
    }
    if (hasStart === false) {
        return { specified: false, startMarginSec: 0, endMarginSec: 0 };
    }

    return {
        specified: true,
        startMarginSec: assertIntegerInRange(option.startMarginSec, 'startMarginSec', MARGIN_MIN, MARGIN_MAX),
        endMarginSec: assertIntegerInRange(option.endMarginSec, 'endMarginSec', MARGIN_MIN, MARGIN_MAX),
    };
};

/**
 * enumPgInfoEx の応答から、指定したイベント ID かつ番組開始時刻との差が
 * 許容範囲内のイベントを探す。無ければ null
 * @param serviceEventInfos: EdcbServiceEventInfo[]
 * @param eventId: number
 * @param programStartAt: number 番組の開始時刻 (unix ms)
 * @return EdcbEventInfo | null
 */
const findMatchedEvent = (
    serviceEventInfos: EdcbServiceEventInfo[],
    eventId: number,
    programStartAt: number,
): EdcbEventInfo | null => {
    for (const serviceEventInfo of serviceEventInfos) {
        for (const event of serviceEventInfo.eventList) {
            if (event.eid === eventId && Math.abs(event.startTime - programStartAt) <= EPG_MATCH_TOLERANCE_MS) {
                return event;
            }
        }
    }

    return null;
};

/**
 * 予約が指定の局・イベントか (重複判定と追加後の ID 探索で使う)
 * @param reserve: EdcbReserveData
 * @param onid: number
 * @param tsid: number
 * @param sid: number
 * @param eid: number
 * @return boolean
 */
const isSameReserveTarget = (reserve: EdcbReserveData, onid: number, tsid: number, sid: number, eid: number): boolean =>
    reserve.onid === onid && reserve.tsid === tsid && reserve.sid === sid && reserve.eid === eid;

/**
 * EDCB の予約制御 (追加・変更・削除) のビジネスロジック。
 * - edcb.allowControl が false のときは EDCB へ一切接続しない (既定は true。ctrlUrl が空なら無効) (拒否は EdcbControlNotAllowed)
 * - edcb.ctrlUrl は実行のたびに読み直す (プロバイダ経由。ホットリロード)
 * - 追加・変更・削除は 1 本の直列キューで実行する (同時実行による二重予約を防ぐ)
 * - 通信層 (CtrlCmdClient) の例外は EdcbRequestFailed: ... に包んで 502 へ振り分ける
 */
@injectable()
export default class EdcbControlModel implements IEdcbControlModel {
    private configuration: IConfiguration;
    private channelDB: IChannelDB;
    private programDB: IProgramDB;
    private clientProvider: IEdcbCtrlCmdClientProvider;
    private notification?: INotificationDispatcher;
    /** 録画結果の通知の基準 (これまでに見た最大の ID。null = まだ見ていない) */
    private recNotifyBaseline: number | null = null;
    private readonly log: ILogger;
    // 追加・変更・削除を直列化する (同時実行による二重予約を防ぐ)
    private writeQueue: Promise<unknown> = Promise.resolve();

    /**
     * 予約一覧の短時間キャッシュ。番組ダイアログを開くたびや画面の再表示のたびに EDCB へ全予約を問い合わせないための
     * もの。同時に来た読み取りは 1 回の問い合わせを共有する。追加・変更・削除の前後で必ず破棄するので、
     * EPGStation からの操作は即座に反映される (EDCB 側で直接変えた予約は TTL ぶん遅れて見える)
     */
    public static readonly RESERVES_CACHE_TTL_MS = 10 * 1000;
    public reservesCacheTtlMs: number = EdcbControlModel.RESERVES_CACHE_TTL_MS;
    private reservesCache: { key: string; at: number; value: apid.EdcbControlReserves } | null = null;
    private reservesInflight: { key: string; promise: Promise<apid.EdcbControlReserves> } | null = null;
    /**
     * EDCB の「予約情報が更新された」通知 (CtrlCmd の通知取得。ロングポーリング) を監視して、
     * 変更があったときだけキャッシュを破棄する。監視が正常なあいだは TTL を長くできる
     * (EPGStation を通さない EDCB 側の変更もすぐ反映される)。通知が取れないあいだは短い TTL に戻る
     */
    public notifyWatchEnabled: boolean = true;
    public static readonly RESERVES_CACHE_WATCHED_TTL_MS = 5 * 60 * 1000;
    public static readonly NOTIFY_POLL_TIMEOUT_MS = 55 * 1000;
    public static readonly NOTIFY_INITIAL_TIMEOUT_MS = 10 * 1000;
    public static readonly NOTIFY_RETRY_DELAY_MS = 10 * 1000;
    /** 番組表の差の検証で一度に比べる局の上限と、EDCB へ一度に問い合わせる局数 */
    public static readonly EPG_DIFF_MAX_CHANNELS = 40;
    public static readonly EPG_DIFF_BATCH = 10;
    /** 画面に出す通知の保持件数 */
    public static readonly ACTIVITY_EVENT_LIMIT = 100;
    /** チューナーの状態の短時間キャッシュ (画面の定期更新が重なっても EDCB へ問い合わせ直さない) */
    public static readonly ACTIVITY_TUNER_TTL_MS = 3 * 1000;
    private notifyWatcher: { key: string; stopped: boolean; healthy: boolean } | null = null;
    /** 受け取った通知 (古い順)。画面の「EDCB の状況」に出す */
    private activityEvents: apid.EdcbActivityEvent[] = [];
    private serverStatus: EdcbServerStatus = 'unknown';
    /** 録画結果・自動予約の一覧のキャッシュ (EDCB の更新通知で破棄する。名前ごと) */
    public static readonly INFO_CACHE_WATCHED_TTL_MS = 10 * 60 * 1000;
    public static readonly INFO_CACHE_TTL_MS = 30 * 1000;
    private infoCache: Map<string, { key: string; at: number; value: unknown }> = new Map();
    private infoInflight: Map<string, { key: string; promise: Promise<unknown> }> = new Map();
    private tunersCache: { key: string; at: number; value: apid.EdcbActivityTuner[] } | null = null;
    /** 破棄のたびに増やす。破棄前に始まった問い合わせの結果でキャッシュを上書きしないため */
    private reservesCacheGeneration: number = 0;

    constructor(
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IProgramDB') programDB: IProgramDB,
        @inject('IEdcbCtrlCmdClientProvider') clientProvider: IEdcbCtrlCmdClientProvider,
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('INotificationDispatcher') notification?: INotificationDispatcher,
    ) {
        this.notification = notification;
        this.configuration = configuration;
        this.channelDB = channelDB;
        this.programDB = programDB;
        this.clientProvider = clientProvider;
        this.log = logger.getLogger();
    }

    /**
     * 制御が許可されているか確認する。未許可は EdcbControlNotAllowed、
     * 許可されているのに ctrlUrl が空は EdcbIsNotConfigured (どちらも接続する前に投げる)
     */
    private assertControlEnabled(): void {
        const edcb = this.configuration.getConfig().edcb;
        if (edcb?.allowControl === false) {
            throw new Error(EDCB_CONTROL_NOT_ALLOWED);
        }
        const ctrlUrl = edcb?.ctrlUrl;
        if (typeof ctrlUrl !== 'string' || ctrlUrl.trim() === '') {
            throw new Error(EDCB_NOT_CONFIGURED);
        }
    }

    /**
     * 直列キューに積んで実行する
     * @param task: () => Promise<T>
     * @return Promise<T>
     */
    private serialize<T>(task: () => Promise<T>): Promise<T> {
        const result = this.writeQueue.then(async () => {
            // 書き込みの前後でキャッシュを破棄する (失敗しても EDCB の状態は変わっている可能性があるため)
            this.invalidateReservesCache();
            this.invalidateInfoCache();
            try {
                return await task();
            } finally {
                this.invalidateReservesCache();
                this.invalidateInfoCache();
            }
        });
        this.writeQueue = result.catch(() => undefined);

        return result;
    }

    /**
     * クライアントを作って実行する。通信中の失敗は
     * EdcbRequestFailed: ... に包む (ハンドラは 502 へ振り分ける)
     * @param fn: (client: ICtrlCmdClient) => Promise<T>
     * @return Promise<T>
     */
    private async withClient<T>(fn: (client: ICtrlCmdClient) => Promise<T>): Promise<T> {
        const client = this.clientProvider.create();
        try {
            return await fn(client);
        } catch (err: unknown) {
            throw this.wrapCtrlCmdError(err);
        }
    }

    /**
     * 通信の失敗を EdcbRequestFailed に包む。自分で投げた拒否と生成時の設定エラーはそのまま
     * @param err: unknown
     * @return unknown
     */
    private wrapCtrlCmdError(err: unknown): unknown {
        const message = err instanceof Error ? err.message : String(err);
        // 自分で投げた拒否 (400 / 404 / 409) はそのまま返す
        if (
            [EDCB_CONTROL_BAD_REQUEST, EDCB_CONTROL_NOT_FOUND, EDCB_CONTROL_CONFLICT].some(prefix =>
                message.startsWith(`${prefix}:`),
            )
        ) {
            return err;
        }

        // 残りは接続拒否・切断・不正応答などの EDCB との通信失敗
        return new Error(`${EDCB_REQUEST_FAILED}: ${message}`);
    }

    /**
     * EDCB の予約一覧を制御用形式で返す。読み取り専用 (書き込みはない)
     * @return Promise<apid.EdcbControlReserves>
     */
    public async getReserves(): Promise<apid.EdcbControlReserves> {
        this.assertControlEnabled();

        const key = String(this.configuration.getConfig().edcb?.ctrlUrl ?? '').trim();
        this.ensureNotifyWatcher(key);
        const watched =
            this.notifyWatcher !== null && this.notifyWatcher.key === key && this.notifyWatcher.healthy === true;
        const ttl =
            watched === true
                ? Math.max(this.reservesCacheTtlMs, EdcbControlModel.RESERVES_CACHE_WATCHED_TTL_MS)
                : this.reservesCacheTtlMs;
        const cache = this.reservesCache;
        if (cache !== null && cache.key === key && Date.now() - cache.at < ttl) {
            return { reserves: [...cache.value.reserves] };
        }
        if (this.reservesInflight !== null && this.reservesInflight.key === key) {
            const shared = await this.reservesInflight.promise;

            return { reserves: [...shared.reserves] };
        }

        const generation = this.reservesCacheGeneration;
        const promise = this.fetchReserves();
        const inflight = { key, promise };
        this.reservesInflight = inflight;
        try {
            const value = await promise;
            if (generation === this.reservesCacheGeneration) {
                this.reservesCache = { key, at: Date.now(), value };
            }

            return { reserves: [...value.reserves] };
        } finally {
            if (this.reservesInflight === inflight) {
                this.reservesInflight = null;
            }
        }
    }

    /**
     * 通知の監視を始める (すでに同じ接続先で動いていれば何もしない)。失敗しても一覧の取得には影響しない
     * @param key: string 接続先 (ctrlUrl)
     */
    private ensureNotifyWatcher(key: string): void {
        if (this.notifyWatchEnabled === false) {
            return;
        }
        if (this.notifyWatcher !== null) {
            if (this.notifyWatcher.key === key && this.notifyWatcher.stopped === false) {
                return;
            }
            this.notifyWatcher.stopped = true; // 接続先が変わった。古い監視は次の待ち終わりで抜ける
        }
        const watcher = { key, stopped: false, healthy: false };
        this.notifyWatcher = watcher;
        void this.runNotifyWatcher(watcher);
    }

    /**
     * 通知を待ち続ける。予約情報の更新通知でキャッシュを破棄する。失敗したら破棄して再試行する。
     * 制御が無効になった・接続先が変わった・長く使われていないときは終わる
     * @param watcher: { key: string; stopped: boolean; healthy: boolean }
     */
    private async runNotifyWatcher(watcher: { key: string; stopped: boolean; healthy: boolean }): Promise<void> {
        let count: number | null = null;
        this.log.system.info('edcb control: notify watcher started');
        while (watcher.stopped === false) {
            const edcb = this.configuration.getConfig().edcb;
            if (edcb?.allowControl === false || String(edcb?.ctrlUrl ?? '').trim() !== watcher.key) {
                break;
            }
            try {
                const client = this.clientProvider.create();
                if (typeof client.getNotifySrvInfo !== 'function') {
                    break;
                }
                if (count === null) {
                    // 現在のカウンタに合わせる。このあとの更新だけを通知で受ける
                    const current = await client.getNotifySrvInfo(0, EdcbControlModel.NOTIFY_INITIAL_TIMEOUT_MS);
                    if (current === null) {
                        throw new Error('EDCB の通知の現在値を取得できなかった');
                    }
                    count = current.count;
                    if (current.notifyId === 100) {
                        this.serverStatus = resolveEdcbServerStatus(current.param1);
                    }
                    watcher.healthy = true;
                    this.invalidateReservesCache(); // 同期前に取った一覧は信用しない
                    this.invalidateInfoCache();
                    void this.notifyNewRecResults(); // 起動時の基準 (過去の結果は通知しない)
                    continue;
                }
                const info = await client.getNotifySrvInfo(count, EdcbControlModel.NOTIFY_POLL_TIMEOUT_MS);
                if (this.isWatcherStopped(watcher)) {
                    break;
                }
                if (info === null) {
                    continue; // 変更なしのまま待ち時間が過ぎた。続けて待つ
                }
                count = info.count;
                this.recordNotify(info);
                if (info.notifyId === EDCB_NOTIFY_UPDATE_RESERVE_INFO) {
                    this.invalidateReservesCache();
                    this.invalidateInfoCache('tunerReserve');
                } else if (info.notifyId === EDCB_NOTIFY_UPDATE_REC_INFO) {
                    this.invalidateInfoCache('recinfo');
                    void this.notifyNewRecResults();
                } else if (
                    info.notifyId === EDCB_NOTIFY_UPDATE_AUTOADD_EPG ||
                    info.notifyId === EDCB_NOTIFY_UPDATE_AUTOADD_MANUAL
                ) {
                    this.invalidateInfoCache('autoadd');
                }
            } catch (err: unknown) {
                if (watcher.healthy === true) {
                    const message = err instanceof Error ? err.message : String(err);
                    this.log.system.error(`edcb control: notify watcher failed (will retry): ${message}`);
                }
                watcher.healthy = false;
                count = null;
                this.invalidateReservesCache();
                this.invalidateInfoCache();
                await new Promise<void>(resolve => {
                    const timer = setTimeout(resolve, EdcbControlModel.NOTIFY_RETRY_DELAY_MS);
                    timer.unref?.();
                });
            }
        }
        watcher.healthy = false;
        watcher.stopped = true;
        if (this.notifyWatcher === watcher) {
            this.notifyWatcher = null;
        }
        this.log.system.info('edcb control: notify watcher stopped');
    }

    /**
     * 通知を画面向けに記録する (状態の変化は現在の状態も更新する)。失敗・異常はシステムログにも残す
     * @param info: EdcbNotifySrvInfo
     */
    private recordNotify(info: EdcbNotifySrvInfo): void {
        if (info.notifyId === 100) {
            this.serverStatus = resolveEdcbServerStatus(info.param1);
        }
        const described = describeEdcbNotify(info);
        this.activityEvents.push({
            count: info.count,
            kind: described.kind,
            time: info.time,
            message: described.message,
            level: described.level,
            minor: described.minor,
        });
        if (this.activityEvents.length > EdcbControlModel.ACTIVITY_EVENT_LIMIT) {
            this.activityEvents.splice(0, this.activityEvents.length - EdcbControlModel.ACTIVITY_EVENT_LIMIT);
        }
        if (described.level === 'error') {
            this.log.system.error(`edcb notify: ${described.kind}: ${described.message}`);
        }
    }

    /**
     * 通知の監視を始める (サービス起動時に呼ぶ)。制御が無効・未設定なら何もしない
     */
    public startNotifyWatch(): void {
        const edcb = this.configuration.getConfig().edcb;
        const key = String(edcb?.ctrlUrl ?? '').trim();
        if (edcb?.allowControl === false || key === '') {
            return;
        }
        this.ensureNotifyWatcher(key);
    }

    /**
     * EDCB の録画結果の一覧 (新しい順)。失敗・注意の件数も返す。読み取り専用
     * @param option: { filter?: 'all' | 'problem' | 'error'; limit?: number; offset?: number }
     * @return Promise<apid.EdcbRecResults>
     */
    public async getRecResults(
        option: { filter?: 'all' | 'problem' | 'error'; limit?: number; offset?: number } = {},
    ): Promise<apid.EdcbRecResults> {
        this.assertControlEnabled();
        const all = await this.getAllRecResults();

        const filter = option.filter ?? 'all';
        const filtered =
            filter === 'all'
                ? all
                : all.filter(item => (filter === 'error' ? item.level === 'error' : item.level !== 'info'));
        const limit = Math.min(Math.max(Math.trunc(option.limit ?? 50), 1), 500);
        const offset = Math.max(Math.trunc(option.offset ?? 0), 0);

        return {
            total: filtered.length,
            errorCount: all.filter(item => item.level === 'error').length,
            warnCount: all.filter(item => item.level === 'warn').length,
            allCount: all.length,
            results: filtered.slice(offset, offset + limit),
        };
    }

    /** 録画結果の全件 (新しい順)。キャッシュ越し */
    private getAllRecResults(): Promise<apid.EdcbRecResultItem[]> {
        return this.getInfoCached('recinfo', async () => {
            const list = await this.withClient(client => client.enumRecInfoBasic());

            return list.map(info => this.toRecResultItem(info)).sort((a, b) => b.startAt - a.startAt || b.id - a.id);
        });
    }

    /**
     * 録画結果に新しく増えた失敗・注意を、設定済みの通知先へ通知する。初回は基準を決めるだけで通知しない。
     * 失敗しても監視や一覧に影響しない
     */
    private async notifyNewRecResults(): Promise<void> {
        const edcb = this.configuration.getConfig().edcb;
        if (edcb?.notifyRecResults === false) {
            return;
        }
        try {
            const all = await this.getAllRecResults();
            const picked = pickNewEdcbRecFailures(all, this.recNotifyBaseline, Date.now());
            this.recNotifyBaseline = picked.nextBaseline;
            for (const item of picked.notable) {
                const type = item.level === 'error' ? 'edcb.recordingFailed' : 'edcb.recordingWarning';
                this.log.system.info(`edcb rec result notify: ${type} id=${item.id} ${item.statusLabel}`);
                if (typeof this.notification !== 'undefined') {
                    await this.notification.dispatch(type, buildEdcbRecNotifyPayload(item));
                }
            }
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            this.log.system.error(`edcb rec result notify failed: ${message}`);
        }
    }

    /**
     * チューナー別の予約の時間割 (現在から hours 時間先まで)。割り当てが無いチューナーも並べる。読み取り専用
     * @param hours: number 1〜72 (既定 24)
     * @return Promise<apid.EdcbTunerTimeline>
     */
    public async getTunerTimeline(hours: number = 24): Promise<apid.EdcbTunerTimeline> {
        this.assertControlEnabled();
        const span = Math.min(Math.max(Math.trunc(hours), 1), 72);
        const now = Date.now();
        const until = now + span * 3600 * 1000;

        const [assignments, processes, reserveList] = await Promise.all([
            this.getInfoCached('tunerReserve', () => this.withClient(client => client.enumTunerReserve())),
            this.withClient(client => client.enumTunerProcess()),
            this.getReserves(),
        ]);
        const reserveById = new Map(reserveList.reserves.map(reserve => [reserve.reserveId, reserve]));
        const inUse = new Set(processes.map(process => process.tunerId));

        return {
            now,
            hours: span,
            tuners: assignments.map(assignment => {
                const reserves = assignment.reserveIds
                    .map(id => reserveById.get(id))
                    .filter((reserve): reserve is apid.EdcbControlReserveItem => typeof reserve !== 'undefined')
                    .filter(reserve => reserve.endAt > now && reserve.startAt < until)
                    .sort((a, b) => a.startAt - b.startAt)
                    .map(reserve => ({
                        reserveId: reserve.reserveId,
                        title: reserve.title,
                        startAt: reserve.startAt,
                        endAt: reserve.endAt,
                        stationName: reserve.stationName,
                        enabled: reserve.enabled,
                        overlapMode: reserve.overlapMode,
                    }));

                return {
                    tunerId: assignment.tunerId,
                    name: assignment.tunerName,
                    reserveCount: assignment.reserveIds.length,
                    inUse: inUse.has(assignment.tunerId),
                    reserves,
                };
            }),
        };
    }

    /**
     * EDCB の録画結果 1 件の詳細 (ドロップログと番組情報を含む)。無ければ EdcbControlNotFound。読み取り専用
     * @param id: number
     * @return Promise<apid.EdcbRecResultDetail>
     */
    public async getRecResult(id: number): Promise<apid.EdcbRecResultDetail> {
        this.assertControlEnabled();
        if (Number.isInteger(id) === false || id < 0) {
            throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: id ${id}`);
        }
        const key = String(this.configuration.getConfig().edcb?.ctrlUrl ?? '').trim();
        this.ensureNotifyWatcher(key);
        let info: EdcbRecFileInfo;
        try {
            info = await this.withClient(client => client.getRecInfo(id));
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            // EDCB は存在しない ID に失敗 (ret != 1) を返す
            if (/ret=\d+/.test(message) === true) {
                throw new Error(`${EDCB_CONTROL_NOT_FOUND}: recinfo ${id}`);
            }
            throw err;
        }

        return { ...this.toRecResultItem(info), errInfo: info.errInfo, programInfo: info.programInfo };
    }

    private toRecResultItem(info: EdcbRecFileInfo): apid.EdcbRecResultItem {
        const status = describeEdcbRecStatus(info.recStatus, info.comment);
        const fileName = info.recFilePath.split(/[\\/]/).pop() ?? '';

        return {
            id: info.id,
            title: info.title,
            startAt: info.startTime,
            endAt: info.startTime + info.durationSec * 1000,
            stationName: info.serviceName,
            fileName,
            drops: Number(info.drops),
            scrambles: Number(info.scrambles),
            recStatus: info.recStatus,
            statusLabel: status.label,
            comment: info.comment,
            level: status.level,
            protect: info.protectFlag,
        };
    }

    /**
     * EDCB の自動予約 (EPG 自動予約と、曜日・時刻を指定する自動予約) の一覧。読み取り専用
     * @return Promise<apid.EdcbAutoAdds>
     */
    public async getAutoAdds(): Promise<apid.EdcbAutoAdds> {
        this.assertControlEnabled();

        return this.getInfoCached('autoadd', async () => {
            const [autoAdds, manualAdds] = await this.withClient(
                async client => [await client.enumAutoAdd(), await client.enumManualAdd()] as const,
            );
            const channelByService = new Map<string, number>();
            for (const channel of await this.channelDB.findAll()) {
                channelByService.set(`${channel.networkId}:${channel.serviceId}`, channel.id);
            }

            return {
                autoAdds: autoAdds.map(item => {
                    const channelIds: number[] = [];
                    for (const key of item.serviceKeys) {
                        const channelId = channelByService.get(
                            `${Number((key >> 32n) & 0xffffn)}:${Number(key & 0xffffn)}`,
                        );
                        if (typeof channelId === 'number') channelIds.push(channelId);
                    }
                    const converted = convertEdcbDatesToRuleTimes(item.dates);

                    return {
                        id: item.dataId,
                        keyword: item.andKey,
                        notKeyword: splitEdcbNotKey(item.notKey).exclude,
                        note: splitEdcbNotKey(item.notKey).note,
                        disabled: item.keyDisabled,
                        regExp: item.regExp,
                        titleOnly: item.titleOnly,
                        caseSensitive: item.caseSensitive,
                        aimai: item.aimai,
                        serviceCount: item.serviceKeys.length,
                        contentCount: item.contentCount,
                        dateCount: item.dateCount,
                        addCount: item.addCount,
                        priority: item.recSetting.priority,
                        recEnabled: isRecModeEnabled(item.recSetting.recMode),
                        channelIds,
                        unmappedServiceCount: item.serviceKeys.length - channelIds.length,
                        genres: item.contents.map(content => {
                            const lv1 = (content.contentNibble >> 8) & 0xff;
                            const lv2 = content.contentNibble & 0xff;

                            return lv2 === 0xff ? { genre: lv1 } : { genre: lv1, subGenre: lv2 };
                        }),
                        notContent: item.notContent,
                        times: converted.times,
                        timesComplex: converted.unsupported.length > 0,
                        notDate: item.notDate,
                        durationMinSec: item.durationMin * 60,
                        durationMaxSec: item.durationMax * 60,
                    };
                }),
                manualAdds: manualAdds.map(item => ({
                    id: item.dataId,
                    title: item.title,
                    stationName: item.stationName,
                    daysOfWeek: [0, 1, 2, 3, 4, 5, 6].filter(day => (item.dayOfWeekFlag & (1 << day)) !== 0),
                    startSec: item.startTime,
                    durationSec: item.durationSecond,
                    priority: item.recSetting.priority,
                    recEnabled: isRecModeEnabled(item.recSetting.recMode),
                })),
            };
        });
    }

    // -------------------------------------------------------------------------
    // 自動予約・録画結果・EPG 取得の操作 (書き込み。追加・変更・削除と同じ直列キューで実行する)
    // -------------------------------------------------------------------------

    /**
     * 書き込みの共通処理: 成否をシステムログに残す
     * @param label: string
     * @param task: () => Promise<void>
     */
    private async logged(label: string, task: () => Promise<void>): Promise<void> {
        try {
            await task();
            this.log.system.info(`edcb control ${label}`);
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            this.log.system.error(`edcb control ${label} failed: ${message}`);
            throw err;
        }
    }

    /**
     * 自動予約の検索条件の編集 (キーワード・除外・フラグ・局・ジャンル) の入力を検証する。編集する項目がなければ null
     */
    private validateAutoAddKeyEdit(option: apid.EdcbAutoAddChgOption): {
        keyword?: string;
        notKeyword?: string;
        note?: string;
        regExp?: boolean;
        titleOnly?: boolean;
        caseSensitive?: boolean;
        aimai?: boolean;
        channelIds?: number[];
        genres?: { genre: number; subGenre?: number }[];
    } | null {
        const edit: ReturnType<EdcbControlModel['validateAutoAddKeyEdit']> = {};
        const text = (value: unknown, name: string, max: number): string => {
            if (typeof value !== 'string' || value.length > max) {
                throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: ${name} は ${max} 文字以内の文字列で指定してください`);
            }

            return value;
        };
        if (option.keyword !== undefined) edit.keyword = text(option.keyword, 'keyword', 1000);
        if (option.notKeyword !== undefined) edit.notKeyword = text(option.notKeyword, 'notKeyword', 4000);
        if (option.note !== undefined) edit.note = text(option.note, 'note', 1000);
        if (option.regExp !== undefined) edit.regExp = assertBoolean(option.regExp, 'regExp');
        if (option.titleOnly !== undefined) edit.titleOnly = assertBoolean(option.titleOnly, 'titleOnly');
        if (option.caseSensitive !== undefined)
            edit.caseSensitive = assertBoolean(option.caseSensitive, 'caseSensitive');
        if (option.aimai !== undefined) edit.aimai = assertBoolean(option.aimai, 'aimai');
        if (option.channelIds !== undefined) {
            if (Array.isArray(option.channelIds) === false || option.channelIds.length > 500) {
                throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: channelIds は 500 件以内の配列で指定してください`);
            }
            edit.channelIds = option.channelIds.map(channelId =>
                assertIntegerInRange(channelId, 'channelIds', 0, Number.MAX_SAFE_INTEGER),
            );
        }
        if (option.genres !== undefined) {
            if (Array.isArray(option.genres) === false || option.genres.length > 100) {
                throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: genres は 100 件以内の配列で指定してください`);
            }
            edit.genres = option.genres.map(genre => {
                const lv1 = assertIntegerInRange(genre?.genre, 'genres.genre', 0, 15);
                const lv2 =
                    genre?.subGenre === undefined
                        ? undefined
                        : assertIntegerInRange(genre.subGenre, 'genres.subGenre', 0, 15);

                return lv2 === undefined ? { genre: lv1 } : { genre: lv1, subGenre: lv2 };
            });
        }

        return Object.keys(edit).length === 0 ? null : edit;
    }

    /**
     * 読んだ自動予約の検索条件に、編集の指定を重ねて、書き戻す検索条件を作る。映像・音声・日時・長さ・重複確認などは読んだ値のまま
     */
    private buildEditedKeySpec(
        item: EdcbAutoAddData,
        edit: NonNullable<ReturnType<EdcbControlModel['validateAutoAddKeyEdit']>>,
        enabled: boolean | undefined,
        services: { onid: number; tsid: number; sid: number }[],
        channels: { id: number; networkId: number; serviceId: number }[],
    ): EdcbAutoAddKeySpec {
        let serviceKeys = item.serviceKeys;
        if (edit.channelIds !== undefined) {
            serviceKeys = edit.channelIds.map(channelId => {
                const channel = channels.find(c => c.id === channelId);
                if (channel === undefined) {
                    throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: 局 ${channelId} が EPGStation にありません`);
                }
                const service = services.find(s => s.onid === channel.networkId && s.sid === channel.serviceId);
                if (service === undefined) {
                    throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: 局 ${channelId} が EDCB のサービス一覧にありません`);
                }

                return toServiceKey(service.onid, service.tsid, service.sid);
            });
        }
        const contents =
            edit.genres === undefined
                ? item.contents
                : edit.genres.map(genre => ({
                      contentNibble:
                          ((genre.genre & 0xff) << 8) |
                          (typeof genre.subGenre === 'number' ? genre.subGenre & 0xff : 0xff),
                      userNibble: 0xffff,
                  }));
        const spec: EdcbAutoAddKeySpec = {
            andKey: edit.keyword ?? item.andKey,
            notKey:
                edit.notKeyword === undefined && edit.note === undefined
                    ? item.notKey
                    : joinEdcbNotKey(
                          edit.note ?? splitEdcbNotKey(item.notKey).note,
                          edit.notKeyword ?? splitEdcbNotKey(item.notKey).exclude,
                      ),
            keyDisabled: enabled === undefined ? item.keyDisabled : enabled === false,
            caseSensitive: edit.caseSensitive ?? item.caseSensitive,
            regExp: edit.regExp ?? item.regExp,
            titleOnly: edit.titleOnly ?? item.titleOnly,
            contents,
            dates: item.dates,
            serviceKeys,
            aimai: edit.aimai ?? item.aimai,
            notContent: contents.length === 0 ? false : item.notContent,
            notDate: item.notDate,
            freeCa: item.freeCa,
            durationMin: item.durationMin,
            durationMax: item.durationMax,
            chkRecEnd: item.chkRecEnd,
            chkRecDay: item.chkRecDay,
            videoList: item.videoList,
            audioList: item.audioList,
        };
        if (spec.andKey === '' && spec.contents.length === 0 && spec.serviceKeys.length === 0) {
            throw new Error(
                `${EDCB_CONTROL_BAD_REQUEST}: 検索キーワードもジャンルも局も指定がない自動予約にはできません`,
            );
        }

        return spec;
    }

    /**
     * 自動予約を変更する (有効/無効・優先度)。指定した項目だけを書き換え、ほかの条件は読んだバイト列のまま書き戻す
     * @param id: number 自動予約の ID
     * @param option: apid.EdcbAutoAddChgOption
     * @return Promise<void>
     */
    public chgAutoAdd(id: number, option: apid.EdcbAutoAddChgOption): Promise<void> {
        return this.serialize(() =>
            this.logged(`autoadd changed: id=${id}`, async () => {
                this.assertControlEnabled();
                if (Object.values(option).every(value => value === undefined)) {
                    throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: 変更する項目がありません`);
                }
                const enabled = option.enabled === undefined ? undefined : assertBoolean(option.enabled, 'enabled');
                const priority =
                    option.priority === undefined
                        ? undefined
                        : assertIntegerInRange(option.priority, 'priority', PRIORITY_MIN, PRIORITY_MAX);
                const keyEdit = this.validateAutoAddKeyEdit(option);

                await this.withClient(async client => {
                    const item = (await client.enumAutoAdd()).find(auto => auto.dataId === id);
                    if (item === undefined) {
                        throw new Error(`${EDCB_CONTROL_NOT_FOUND}: autoadd ${id} が見つかりません`);
                    }
                    const next = { ...item, recSetting: { ...item.recSetting } };
                    let changed = false;
                    if (keyEdit !== null) {
                        // 検索条件の編集: 読んだ値から検索条件を組み立て直し、指定された項目だけを差し替える
                        const services = keyEdit.channelIds === undefined ? [] : await client.enumService();
                        const channels = keyEdit.channelIds === undefined ? [] : await this.channelDB.findAll();
                        const spec = this.buildEditedKeySpec(item, keyEdit, enabled, services, channels);
                        const rawAndKey = buildAutoAddRawAndKey(spec);
                        const rawKeyRest = buildAutoAddKeyRest(spec);
                        if (rawAndKey !== item.rawAndKey || Buffer.compare(rawKeyRest, item.rawKeyRest) !== 0) {
                            next.rawAndKey = rawAndKey;
                            next.rawKeyRest = rawKeyRest;
                            changed = true;
                        }
                    } else if (enabled !== undefined && enabled === item.keyDisabled) {
                        // 無効 = キーワードの先頭に印を付ける。有効に戻すときは印だけを外す
                        next.rawAndKey = enabled
                            ? item.rawAndKey.slice(EDCB_AUTO_ADD_DISABLED_PREFIX.length)
                            : `${EDCB_AUTO_ADD_DISABLED_PREFIX}${item.rawAndKey}`;
                        changed = true;
                    }
                    if (priority !== undefined && priority !== item.recSetting.priority) {
                        next.recSetting.priority = priority;
                        changed = true;
                    }
                    if (changed === true) {
                        await client.chgAutoAdd([next]);
                    }
                });
            }),
        );
    }

    /**
     * EDCB と EPGStation の番組表の差を調べる (現在から hours 時間先までに始まる番組を、局ごとにイベント ID と開始時刻で突き合わせる)。
     * EDCB の負荷を抑えるため、サービスを 10 局ずつ順に問い合わせ、一度に比べる局は channelIds を指定しなければ最大 `EPG_DIFF_MAX_CHANNELS` 局。
     * 読み取り専用
     * @param option: { hours?: number (1〜12、既定 3); channelId?: number (指定した局だけ) }
     * @return Promise<apid.EdcbEpgDiff>
     */
    public async getEpgDiff(option: { hours?: number; channelId?: number } = {}): Promise<apid.EdcbEpgDiff> {
        this.assertControlEnabled();
        const hours = Math.min(Math.max(Math.trunc(option.hours ?? 3), 1), 12);
        const start = Date.now();
        const end = start + hours * 3600 * 1000;

        const channels = (await this.channelDB.findAll()).filter(
            channel => typeof option.channelId === 'undefined' || channel.id === option.channelId,
        );
        const services = await this.withClient(client => client.enumService());
        const pairs = channels
            .map(channel => ({
                channel,
                service: services.find(s => s.onid === channel.networkId && s.sid === channel.serviceId),
            }))
            .filter(
                (pair): pair is { channel: (typeof channels)[number]; service: (typeof services)[number] } =>
                    typeof pair.service !== 'undefined',
            );
        const skippedChannels = channels.length - pairs.length;
        const targets = pairs.slice(0, EdcbControlModel.EPG_DIFF_MAX_CHANNELS);

        const results: apid.EdcbEpgDiffService[] = [];
        for (let i = 0; i < targets.length; i += EdcbControlModel.EPG_DIFF_BATCH) {
            const batch = targets.slice(i, i + EdcbControlModel.EPG_DIFF_BATCH);
            const request: bigint[] = [];
            for (const { channel, service } of batch) {
                request.push(
                    0n,
                    toServiceKey(channel.networkId, service.tsid, channel.serviceId),
                    toFileTime(start),
                    toFileTime(end),
                );
            }
            const edcbInfos = await this.withClient(client => client.enumPgInfoEx(request));

            for (const { channel, service } of batch) {
                const edcbEvents = edcbInfos
                    .filter(
                        info =>
                            info.serviceInfo.onid === channel.networkId && info.serviceInfo.sid === channel.serviceId,
                    )
                    .flatMap(info => info.eventList)
                    .filter(event => event.hasStartTime === true && event.startTime >= start && event.startTime < end);
                const programs = (
                    await this.programDB.findSchedule({
                        channelId: channel.id,
                        startAt: start,
                        endAt: end,
                        isHalfWidth: false,
                    })
                ).filter(program => program.source !== 'gguide' && program.startAt >= start && program.startAt < end);
                results.push(this.compareEpg(channel.id, service.serviceName || channel.name, edcbEvents, programs));
            }
        }

        return { checkedAt: Date.now(), hours, checkedChannels: targets.length, skippedChannels, services: results };
    }

    /**
     * 局 1 つぶんの番組表を突き合わせる。イベント ID が同じで開始時刻の差が 5 分以内なら同じ番組とみなす
     */
    private compareEpg(
        channelId: number,
        name: string,
        edcbEvents: EdcbEventInfo[],
        programs: { eventId: number; startAt: number; name: string }[],
    ): apid.EdcbEpgDiffService {
        const usedPrograms = new Set<number>();
        const onlyEdcb: apid.EdcbEpgDiffEvent[] = [];
        for (const event of edcbEvents) {
            const index = programs.findIndex(
                (program, i) =>
                    usedPrograms.has(i) === false &&
                    program.eventId === event.eid &&
                    Math.abs(program.startAt - event.startTime) <= EPG_MATCH_TOLERANCE_MS,
            );
            if (index >= 0) {
                usedPrograms.add(index);
            } else {
                onlyEdcb.push({ eventId: event.eid, title: event.shortEventName ?? '', startAt: event.startTime });
            }
        }
        const onlyEpgstation = programs
            .filter((_, i) => usedPrograms.has(i) === false)
            .map(program => ({ eventId: program.eventId, title: program.name, startAt: program.startAt }));

        return {
            channelId,
            name,
            edcbCount: edcbEvents.length,
            epgstationCount: programs.length,
            onlyEdcb: onlyEdcb.slice(0, 5),
            onlyEpgstation: onlyEpgstation.slice(0, 5),
            onlyEdcbCount: onlyEdcb.length,
            onlyEpgstationCount: onlyEpgstation.length,
        };
    }

    /**
     * EDCB のサービス一覧 (onid / tsid / sid)。ルールの局を EDCB のサービスに引くのに使う。読み取り専用 (キャッシュ越し)
     * @return Promise<ConvService[]>
     */
    public async getServiceList(): Promise<ConvService[]> {
        this.assertControlEnabled();

        return this.getInfoCached('services', async () => {
            const list = await this.withClient(client => client.enumService());

            return list.map(service => ({ onid: service.onid, tsid: service.tsid, sid: service.sid }));
        });
    }

    /**
     * 自動予約 1 件の検索条件と録画設定を、変換用の形で返す (無ければ EdcbControlNotFound)。読み取り専用
     * @param id: number
     * @return Promise<{ key: ConvEdcbKey; priority: number; startMarginSec: number | null; endMarginSec: number | null; recEnabled: boolean }>
     */
    public async getAutoAddKey(id: number): Promise<{
        key: ConvEdcbKey;
        priority: number;
        startMarginSec: number | null;
        endMarginSec: number | null;
        recEnabled: boolean;
    }> {
        this.assertControlEnabled();
        const item = (await this.withClient(client => client.enumAutoAdd())).find(auto => auto.dataId === id);
        if (item === undefined) {
            throw new Error(`${EDCB_CONTROL_NOT_FOUND}: autoadd ${id} が見つかりません`);
        }

        return {
            key: {
                andKey: item.andKey,
                notKey: item.notKey,
                keyDisabled: item.keyDisabled,
                caseSensitive: item.caseSensitive,
                regExp: item.regExp,
                titleOnly: item.titleOnly,
                contents: item.contents,
                dates: item.dates,
                serviceKeys: item.serviceKeys,
                aimai: item.aimai,
                notContent: item.notContent,
                notDate: item.notDate,
                freeCa: item.freeCa,
                durationMin: item.durationMin,
                durationMax: item.durationMax,
                chkRecEnd: item.chkRecEnd,
                chkRecDay: item.chkRecDay,
            },
            priority: item.recSetting.priority,
            startMarginSec: item.recSetting.useMarginFlag ? item.recSetting.startMargin : null,
            endMarginSec: item.recSetting.useMarginFlag ? item.recSetting.endMargin : null,
            recEnabled: isRecModeEnabled(item.recSetting.recMode),
        };
    }

    /**
     * 自動予約を新しく追加する (変換した検索条件から)。同じ検索条件がすでにあれば EdcbControlConflict。
     * 追加後に増えた自動予約の ID を引いて返す (引けなければ null)。作られた自動予約は EDCB がすぐ予約を作る
     * @param spec: { key: ConvEdcbKey; priority: number; startMarginSec: number | null; endMarginSec: number | null }
     * @return Promise<number | null> 作られた自動予約の ID
     */
    public addAutoAdd(spec: {
        key: ConvEdcbKey;
        priority: number;
        startMarginSec: number | null;
        endMarginSec: number | null;
    }): Promise<number | null> {
        return this.serialize(async () => {
            let created: number | null = null;
            await this.logged('autoadd added', async () => {
                this.assertControlEnabled();
                const priority = assertIntegerInRange(spec.priority, 'priority', PRIORITY_MIN, PRIORITY_MAX);
                if (spec.key.andKey === '' && spec.key.contents.length === 0 && spec.key.serviceKeys.length === 0) {
                    throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: 検索キーワードもジャンルも局も指定がありません`);
                }
                await this.withClient(async client => {
                    const before = await client.enumAutoAdd();
                    const rawAndKey = buildAutoAddRawAndKey(spec.key);
                    const same = before.find(
                        auto =>
                            auto.rawAndKey === rawAndKey &&
                            auto.notKey === spec.key.notKey &&
                            auto.regExp === spec.key.regExp &&
                            auto.titleOnly === spec.key.titleOnly &&
                            auto.serviceKeys.length === spec.key.serviceKeys.length &&
                            auto.serviceKeys.every((service, index) => service === spec.key.serviceKeys[index]),
                    );
                    if (same !== undefined) {
                        throw new Error(
                            `${EDCB_CONTROL_CONFLICT}: 同じ検索条件の自動予約 ${same.dataId} がすでにあります`,
                        );
                    }
                    const hasMargins = spec.startMarginSec !== null && spec.endMarginSec !== null;
                    const data: EdcbAutoAddData = {
                        dataId: 0,
                        andKey: spec.key.andKey,
                        notKey: spec.key.notKey,
                        keyDisabled: spec.key.keyDisabled,
                        caseSensitive: spec.key.caseSensitive,
                        regExp: spec.key.regExp,
                        titleOnly: spec.key.titleOnly,
                        serviceKeys: spec.key.serviceKeys,
                        contentCount: spec.key.contents.length,
                        dateCount: spec.key.dates.length,
                        aimai: spec.key.aimai,
                        contents: spec.key.contents,
                        dates: spec.key.dates,
                        videoList: [],
                        audioList: [],
                        notContent: spec.key.notContent,
                        notDate: spec.key.notDate,
                        freeCa: spec.key.freeCa,
                        durationMin: spec.key.durationMin,
                        durationMax: spec.key.durationMax,
                        chkRecEnd: spec.key.chkRecEnd,
                        chkRecDay: spec.key.chkRecDay,
                        recSetting: {
                            recMode: 1,
                            priority,
                            tuijyuuFlag: true,
                            serviceMode: 0,
                            pittariFlag: false,
                            batFilePath: '',
                            recFolderList: [],
                            suspendMode: 0,
                            rebootFlag: false,
                            useMarginFlag: hasMargins,
                            startMargin: hasMargins ? (spec.startMarginSec as number) : 0,
                            endMargin: hasMargins ? (spec.endMarginSec as number) : 0,
                            continueRecFlag: false,
                            partialRecFlag: 0,
                            tunerId: 0,
                            partialRecFolder: [],
                            rawTrailingBytes: Buffer.alloc(0),
                        },
                        addCount: 0,
                        rawAndKey,
                        rawKeyRest: buildAutoAddKeyRest(spec.key),
                        rawTrailingBytes: Buffer.alloc(0),
                    };
                    await client.addAutoAdd([data]);
                    const knownIds = new Set(before.map(auto => auto.dataId));
                    const after = await client.enumAutoAdd();
                    created = after.find(auto => knownIds.has(auto.dataId) === false)?.dataId ?? null;
                });
            });

            return created;
        });
    }

    /**
     * 自動予約の条件で選ばれる番組を、EDCB 自身の番組検索 (SearchPg) で調べる。id の自動予約の条件に、指定した編集 (保存前の変更) を
     * 重ねた条件で検索し、これから放送される番組を開始が早い順に最大 50 件返す。何も書かない (読み取り専用)。
     * 録画済みの確認 (重複の除外) は反映されない。無効にした自動予約も、条件で選ばれる番組を調べられる
     * @param option: apid.EdcbAutoAddPreviewOption
     * @return Promise<apid.EdcbAutoAddMatches>
     */
    public async searchAutoAddPrograms(option: apid.EdcbAutoAddPreviewOption): Promise<apid.EdcbAutoAddMatches> {
        this.assertControlEnabled();
        if (Number.isInteger(option.id) === false || option.id < 0) {
            throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: id ${option.id}`);
        }
        const keyEdit = this.validateAutoAddKeyEdit(option);

        return this.withClient(async client => {
            const item = (await client.enumAutoAdd()).find(auto => auto.dataId === option.id);
            if (item === undefined) {
                throw new Error(`${EDCB_CONTROL_NOT_FOUND}: autoadd ${option.id} が見つかりません`);
            }
            const services = await client.enumService();
            const channels = await this.channelDB.findAll();
            const spec = this.buildEditedKeySpec(item, keyEdit ?? {}, true, services, channels);
            const events = await client.searchPg(spec);

            const now = Date.now();
            const serviceName = new Map(
                services.map(service => [`${service.onid}:${service.sid}`, service.serviceName]),
            );
            const channelByService = new Map(
                channels.map(channel => [`${channel.networkId}:${channel.serviceId}`, channel.id]),
            );
            const upcoming = events
                .filter(event => event.hasStartTime === true && event.startTime + event.durationSec * 1000 > now)
                .sort((a, b) => a.startTime - b.startTime);

            return {
                total: upcoming.length,
                items: upcoming.slice(0, 50).map(event => ({
                    eventId: event.eid,
                    title: event.shortEventName ?? '',
                    startAt: event.startTime,
                    endAt: event.startTime + event.durationSec * 1000,
                    stationName: serviceName.get(`${event.onid}:${event.sid}`) ?? '',
                    channelId: channelByService.get(`${event.onid}:${event.sid}`) ?? null,
                })),
            };
        });
    }

    /**
     * 自動予約を削除する (無ければ EdcbControlNotFound)。この自動予約で作られた予約は残る
     * @param id: number
     * @return Promise<void>
     */
    public delAutoAdd(id: number): Promise<void> {
        return this.serialize(() =>
            this.logged(`autoadd deleted: id=${id}`, async () => {
                this.assertControlEnabled();
                await this.withClient(async client => {
                    if ((await client.enumAutoAdd()).some(auto => auto.dataId === id) === false) {
                        throw new Error(`${EDCB_CONTROL_NOT_FOUND}: autoadd ${id} が見つかりません`);
                    }
                    await client.delAutoAdd([id]);
                });
            }),
        );
    }

    /**
     * 録画済み情報を 1 件取る (無ければ EdcbControlNotFound)。EDCB は存在しない ID に失敗を返す
     * @param client: ICtrlCmdClient
     * @param id: number
     * @return Promise<EdcbRecFileInfo>
     */
    private async getRecInfoOrNotFound(client: ICtrlCmdClient, id: number): Promise<EdcbRecFileInfo> {
        if (Number.isInteger(id) === false || id < 0) {
            throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: id ${id}`);
        }
        try {
            return await client.getRecInfo(id);
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            if (/ret=\d+/.test(message) === true) {
                throw new Error(`${EDCB_CONTROL_NOT_FOUND}: recinfo ${id} が見つかりません`);
            }
            throw err;
        }
    }

    /**
     * 録画結果の保護を変更する。すでに同じ状態なら EDCB へ書かない
     * @param id: number
     * @param option: apid.EdcbRecResultChgOption
     * @return Promise<void>
     */
    public chgRecResult(id: number, option: apid.EdcbRecResultChgOption): Promise<void> {
        return this.serialize(() =>
            this.logged(`recinfo protect changed: id=${id}`, async () => {
                this.assertControlEnabled();
                const protect = assertBoolean(option.protect, 'protect');
                await this.withClient(async client => {
                    const info = await this.getRecInfoOrNotFound(client, id);
                    if (info.protectFlag !== protect) {
                        await client.chgProtectRecInfo([{ ...info, protectFlag: protect }]);
                    }
                });
            }),
        );
    }

    /**
     * 録画結果を削除する (EDCB が持つ一覧から外すだけで、録画ファイルは削除しない)。保護されているものは 409
     * @param id: number
     * @return Promise<void>
     */
    public delRecResult(id: number): Promise<void> {
        return this.serialize(() =>
            this.logged(`recinfo deleted: id=${id}`, async () => {
                this.assertControlEnabled();
                await this.withClient(async client => {
                    const info = await this.getRecInfoOrNotFound(client, id);
                    if (info.protectFlag === true) {
                        throw new Error(`${EDCB_CONTROL_CONFLICT}: recinfo ${id} は保護されています`);
                    }
                    await client.delRecInfo([id]);
                });
            }),
        );
    }

    /**
     * EDCB に EPG 取得の開始を要求する
     * @return Promise<void>
     */
    public epgCapNow(): Promise<void> {
        return this.serialize(() =>
            this.logged('epg capture requested', async () => {
                this.assertControlEnabled();
                await this.withClient(client => client.epgCapNow());
            }),
        );
    }

    /**
     * EDCB の動作状況 (録画中など)・直近の通知・起動中のチューナーの状態を返す。読み取り専用
     * @return Promise<apid.EdcbActivity>
     */
    public async getActivity(): Promise<apid.EdcbActivity> {
        this.assertControlEnabled();
        const key = String(this.configuration.getConfig().edcb?.ctrlUrl ?? '').trim();
        this.ensureNotifyWatcher(key);

        const tuners = await this.getActivityTuners(key);
        const watching =
            this.notifyWatcher !== null && this.notifyWatcher.key === key && this.notifyWatcher.healthy === true;

        // 起動中のチューナーがあるのに状態が通常のままなら、実際の状態を優先する
        let serverStatus = this.serverStatus;
        if (tuners.some(tuner => tuner.recording === true) === true) {
            serverStatus = 'recording';
        } else if (tuners.some(tuner => tuner.epgCap === true) === true && serverStatus === 'normal') {
            serverStatus = 'epgcap';
        }

        return {
            watching,
            serverStatus,
            events: [...this.activityEvents].reverse(),
            tuners,
            recent: await this.getRecentSummary(),
        };
    }

    /**
     * 録画結果の直近 24 時間の要約。取得できなくても動作状況の表示を止めないよう null を返す
     * @return Promise<apid.EdcbActivityRecent | null>
     */
    private async getRecentSummary(): Promise<apid.EdcbActivityRecent | null> {
        try {
            const since = Date.now() - 24 * 3600 * 1000;
            const recent = (await this.getAllRecResults()).filter(item => item.startAt >= since);
            const problems = recent.filter(item => item.level !== 'info');

            return {
                errorCount: recent.filter(item => item.level === 'error').length,
                warnCount: recent.filter(item => item.level === 'warn').length,
                items: problems.slice(0, 5),
            };
        } catch (err: unknown) {
            console.error(err);

            return null;
        }
    }

    /**
     * 起動中のチューナーの状態に、チューナー名と今録画している予約を付けて返す (短時間キャッシュ)
     * @param key: string 接続先
     * @return Promise<apid.EdcbActivityTuner[]>
     */
    private async getActivityTuners(key: string): Promise<apid.EdcbActivityTuner[]> {
        const cache = this.tunersCache;
        if (cache !== null && cache.key === key && Date.now() - cache.at < EdcbControlModel.ACTIVITY_TUNER_TTL_MS) {
            return cache.value;
        }

        const [processes, tunerReserves] = await this.withClient(async client => {
            const processList = await client.enumTunerProcess();
            // 起動中のものがなければ、割り当ての問い合わせは要らない
            const reserveList = processList.length > 0 ? await client.enumTunerReserve() : [];

            return [processList, reserveList] as const;
        });

        let reserves: apid.EdcbControlReserveItem[] = [];
        if (processes.length > 0) {
            reserves = (await this.getReserves()).reserves;
        }
        const now = Date.now();
        const tuners: apid.EdcbActivityTuner[] = processes.map(process => {
            const assignment = tunerReserves.find(item => item.tunerId === process.tunerId);
            const running =
                assignment === undefined
                    ? undefined
                    : reserves.find(
                          reserve =>
                              assignment.reserveIds.includes(reserve.reserveId) &&
                              reserve.enabled === true &&
                              reserve.startAt <= now &&
                              now < reserve.endAt,
                      );

            return {
                tunerId: process.tunerId,
                tunerName: assignment?.tunerName ?? null,
                recording: process.recFlag,
                epgCap: process.epgCapFlag,
                drop: Number(process.drop),
                scramble: Number(process.scramble),
                signalLevel: Math.round(process.signalLevel * 100) / 100,
                reserveId: running?.reserveId ?? null,
                title: running?.title ?? null,
                stationName: running?.stationName ?? null,
                startAt: running?.startAt ?? null,
                endAt: running?.endAt ?? null,
            };
        });
        this.tunersCache = { key, at: Date.now(), value: tuners };

        return tuners;
    }

    /** 待っているあいだに止められたか (非同期の待ちの前後で値が変わるため関数で読む) */
    private isWatcherStopped(watcher: { stopped: boolean }): boolean {
        return watcher.stopped;
    }

    /** 予約一覧のキャッシュと実行中の共有を破棄する */
    private invalidateReservesCache(): void {
        this.reservesCacheGeneration++;
        this.reservesCache = null;
        this.reservesInflight = null;
    }

    /** 録画結果・自動予約のキャッシュを破棄する (名前を省けばすべて) */
    private invalidateInfoCache(name?: string): void {
        if (typeof name === 'undefined') {
            this.infoCache.clear();
            this.infoInflight.clear();

            return;
        }
        this.infoCache.delete(name);
        this.infoInflight.delete(name);
    }

    /**
     * 名前つきのキャッシュ越しに取得する。通知の監視が正常なあいだは長く持ち、同時に来た取得は 1 回の問い合わせを共有する。
     * 失敗はキャッシュしない
     * @param name: string 'recinfo' | 'autoadd'
     * @param fetcher: () => Promise<T>
     * @return Promise<T>
     */
    private async getInfoCached<T>(name: string, fetcher: () => Promise<T>): Promise<T> {
        const key = String(this.configuration.getConfig().edcb?.ctrlUrl ?? '').trim();
        this.ensureNotifyWatcher(key);
        const watched =
            this.notifyWatcher !== null && this.notifyWatcher.key === key && this.notifyWatcher.healthy === true;
        const ttl = watched === true ? EdcbControlModel.INFO_CACHE_WATCHED_TTL_MS : EdcbControlModel.INFO_CACHE_TTL_MS;

        const cache = this.infoCache.get(name);
        if (typeof cache !== 'undefined' && cache.key === key && Date.now() - cache.at < ttl) {
            return cache.value as T;
        }
        const running = this.infoInflight.get(name);
        if (typeof running !== 'undefined' && running.key === key) {
            return (await running.promise) as T;
        }

        const promise = fetcher();
        const inflight = { key, promise };
        this.infoInflight.set(name, inflight);
        try {
            const value = await promise;
            // 取得中に破棄された (通知が来た) ものは保存しない
            if (this.infoInflight.get(name) === inflight) {
                this.infoCache.set(name, { key, at: Date.now(), value });
            }

            return value;
        } finally {
            if (this.infoInflight.get(name) === inflight) {
                this.infoInflight.delete(name);
            }
        }
    }

    /**
     * EDCB へ問い合わせて予約一覧を組み立てる (キャッシュなし)
     */
    private async fetchReserves(): Promise<apid.EdcbControlReserves> {
        const [reserves, channels] = await Promise.all([
            this.withClient(client => client.enumReserve()),
            this.channelDB.findAll(),
        ]);

        const channelByKey = new Map<string, apid.ChannelId>();
        for (const channel of channels) {
            channelByKey.set(`${channel.networkId}:${channel.serviceId}`, channel.id);
        }

        // 番組 ID は channelId * 100000 + eventId で決まる主キー。予約ごとに検索せず、候補の ID を 1 回の主キー検索でまとめて引く
        // (番組テーブルには networkId/serviceId/eventId の索引がなく、予約 300 件の個別検索は 30 秒近くかかった)
        const candidateIds = new Set<apid.ProgramId>();
        for (const reserve of reserves) {
            const channelId = channelByKey.get(`${reserve.onid}:${reserve.sid}`);
            if (typeof channelId !== 'undefined' && reserve.eid !== 65535) {
                candidateIds.add(channelId * 100000 + reserve.eid);
            }
        }
        const programById = new Map<apid.ProgramId, { startAt: apid.UnixtimeMS }>();
        for (const program of await this.programDB.findIds([...candidateIds])) {
            programById.set(program.id, program);
        }

        const items: apid.EdcbControlReserveItem[] = [];
        for (const reserve of reserves) {
            const channelId = channelByKey.get(`${reserve.onid}:${reserve.sid}`) ?? null;
            // イベント ID は使い回されるため、同じ局・同じイベント ID で開始時刻が近い番組だけを採用する
            let programId: apid.ProgramId | null = null;
            if (channelId !== null && reserve.eid !== 65535) {
                const id = channelId * 100000 + reserve.eid;
                const program = programById.get(id);
                if (
                    typeof program !== 'undefined' &&
                    Math.abs(program.startAt - reserve.startTime) <= EPG_MATCH_TOLERANCE_MS
                ) {
                    programId = id;
                }
            }

            items.push({
                reserveId: reserve.reserveId,
                title: reserve.title,
                startAt: reserve.startTime,
                endAt: reserve.startTime + reserve.durationSecond * 1000,
                stationName: reserve.stationName,
                channelId,
                programId,
                enabled: isRecModeEnabled(reserve.recSetting.recMode),
                priority: reserve.recSetting.priority,
                tuijyuu: reserve.recSetting.tuijyuuFlag,
                pittari: reserve.recSetting.pittariFlag,
                startMarginSec: reserve.recSetting.useMarginFlag ? reserve.recSetting.startMargin : null,
                endMarginSec: reserve.recSetting.useMarginFlag ? reserve.recSetting.endMargin : null,
                comment: reserve.comment,
                overlapMode: reserve.overlapMode,
                recMode: baseRecMode(reserve.recSetting.recMode),
                serviceDataMode: readServiceDataMode(reserve.recSetting.serviceMode),
                revision: reserveRevision(reserve),
                continueRec: reserve.recSetting.continueRecFlag,
                partialRec: reserve.recSetting.partialRecFlag !== 0,
                tunerId: reserve.recSetting.tunerId,
                suspendMode: reserve.recSetting.suspendMode,
                reboot: reserve.recSetting.rebootFlag,
            });
        }

        return { reserves: items };
    }

    /**
     * 追加を直列キューで実行し、成否をシステムログに残す
     * @param option: apid.EdcbControlReserveAddOption
     * @return Promise<apid.EdcbControlReserveAddResult>
     */
    public addReserve(option: apid.EdcbControlReserveAddOption): Promise<apid.EdcbControlReserveAddResult> {
        return this.serialize(() => this.addReserveOnce(option));
    }

    private async addReserveOnce(option: apid.EdcbControlReserveAddOption): Promise<apid.EdcbControlReserveAddResult> {
        try {
            const result = await this.addReserveInner(option);
            this.log.system.info(
                `edcb control reserve added: programId=${option.programId} reserveId=${result.reserveId}`,
            );

            return result;
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            this.log.system.error(`edcb control reserve add failed: programId=${option.programId} ${message}`);
            throw err;
        }
    }

    private async addReserveInner(option: apid.EdcbControlReserveAddOption): Promise<apid.EdcbControlReserveAddResult> {
        this.assertControlEnabled();

        // 入力の検証 (api.yml のスキーマでも検証するが、モデル側でも拒否する)
        if (typeof option.programId !== 'number' || !Number.isSafeInteger(option.programId) || option.programId < 1) {
            throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: programId は正の整数で指定してください`);
        }
        const priority =
            option.priority === undefined
                ? DEFAULT_PRIORITY
                : assertIntegerInRange(option.priority, 'priority', PRIORITY_MIN, PRIORITY_MAX);
        const tuijyuu = option.tuijyuu === undefined ? DEFAULT_TUIJYUU : assertBoolean(option.tuijyuu, 'tuijyuu');
        const pittari = option.pittari === undefined ? DEFAULT_PITTARI : assertBoolean(option.pittari, 'pittari');
        const margins = resolveMargins(option);
        const recMode = option.recMode === undefined ? 1 : assertIntegerInRange(option.recMode, 'recMode', 0, 4);
        const dataMode = option.serviceDataMode ?? 'default';
        if (!['default', 'none', 'caption', 'data', 'both'].includes(dataMode)) {
            throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: invalid serviceDataMode`);
        }
        const continueRec = option.continueRec === undefined ? false : assertBoolean(option.continueRec, 'continueRec');
        const partialRec = option.partialRec === undefined ? false : assertBoolean(option.partialRec, 'partialRec');
        const tunerId =
            option.tunerId === undefined ? 0 : assertIntegerInRange(option.tunerId, 'tunerId', 0, 0xffffffff);

        // 1. 番組を DB から引き、終了済みでなければ局を得る
        const program = await this.programDB.findId(option.programId);
        // Gガイドの補完番組は表示専用で、録画予約に使えるイベント ID が無い
        if (program === null || program.source === 'gguide') {
            throw new Error(`${EDCB_CONTROL_NOT_FOUND}: program ${option.programId} が見つかりません`);
        }
        if (program.endAt <= Date.now()) {
            throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: program ${option.programId} は既に終了しています`);
        }
        const channel = await this.channelDB.findId(program.channelId);
        if (channel === null) {
            throw new Error(`${EDCB_CONTROL_NOT_FOUND}: channel ${program.channelId} が見つかりません`);
        }

        return this.withClient(async client => {
            if (tunerId !== 0 && !(await client.enumTunerReserve()).some(tuner => tuner.tunerId === tunerId)) {
                throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: unknown tunerId ${tunerId}`);
            }
            // 2. EDCB のサービス一覧から tsid と局名を得る
            const services = await client.enumService();
            const service = services.find(s => s.onid === channel.networkId && s.sid === channel.serviceId);
            if (service === undefined) {
                throw new Error(
                    `${EDCB_CONTROL_NOT_FOUND}: EDCB に局がありません (onid=${channel.networkId} sid=${channel.serviceId})`,
                );
            }

            // 3. 番組開始の前後 5 分で番組表を検索し、同じイベント ID かつ開始時刻差 5 分以内のものを必須にする
            const events = await client.enumPgInfoEx([
                0n,
                toServiceKey(channel.networkId, service.tsid, channel.serviceId),
                toFileTime(program.startAt - EPG_MATCH_TOLERANCE_MS),
                toFileTime(program.startAt + EPG_MATCH_TOLERANCE_MS),
            ]);
            const matched = findMatchedEvent(events, program.eventId, program.startAt);
            if (matched === null) {
                throw new Error(
                    `${EDCB_CONTROL_NOT_FOUND}: EDCB の番組表と一致しません (programId=${option.programId} eventId=${program.eventId})`,
                );
            }

            // 4. 同じ局・同じイベントの予約が既にあれば拒否する
            const existing = await client.enumReserve();
            if (
                existing.some(reserve =>
                    isSameReserveTarget(reserve, channel.networkId, service.tsid, channel.serviceId, program.eventId),
                )
            ) {
                throw new Error(`${EDCB_CONTROL_CONFLICT}: program ${option.programId} は既に予約されています`);
            }

            // 5. 予約を組み立てて追加する (値は EDCB のイベントを優先し、無ければ番組の値)
            const startTime = matched.hasStartTime ? matched.startTime : program.startAt;
            const durationSecond = matched.hasDuration
                ? matched.durationSec
                : Math.max(Math.round((program.endAt - program.startAt) / 1000), 1);
            const data: EdcbReserveData = {
                title: matched.shortEventName ?? program.name,
                startTime,
                durationSecond,
                stationName: service.serviceName,
                onid: channel.networkId,
                tsid: service.tsid,
                sid: channel.serviceId,
                eid: program.eventId,
                comment: '',
                reserveId: 0,
                overlapMode: 0,
                startTimeEpg: startTime,
                recSetting: {
                    recMode,
                    priority,
                    tuijyuuFlag: tuijyuu,
                    serviceMode: writeServiceDataMode(0, dataMode),
                    pittariFlag: pittari,
                    batFilePath: '',
                    recFolderList: [],
                    suspendMode: 0,
                    rebootFlag: false,
                    useMarginFlag: margins.specified,
                    startMargin: margins.startMarginSec,
                    endMargin: margins.endMarginSec,
                    continueRecFlag: continueRec,
                    partialRecFlag: partialRec ? 1 : 0,
                    tunerId,
                    partialRecFolder: [],
                    rawTrailingBytes: Buffer.alloc(0),
                },
                recFileNameList: [],
                rawByteAfterReserveId: 0,
                rawStringAfterOverlapMode: '',
                rawIntAfterRecSetting: 0,
                rawTrailingInt: 0,
                rawTrailingBytes: Buffer.alloc(0),
            };
            await client.addReserve([data]);

            // 6. 追加後に同じ局・同じイベントの予約を探して ID を返す
            const after = await client.enumReserve();
            const added = after.find(reserve =>
                isSameReserveTarget(reserve, channel.networkId, service.tsid, channel.serviceId, program.eventId),
            );

            return { reserveId: added !== undefined ? added.reserveId : null };
        });
    }

    /**
     * 変更を直列キューで実行し、成否をシステムログに残す
     * @param reserveId: number EDCB 側予約 ID
     * @param option: apid.EdcbControlReserveChgOption
     * @return Promise<void>
     */
    public chgReserve(reserveId: number, option: apid.EdcbControlReserveChgOption): Promise<void> {
        return this.serialize(() => this.chgReserveOnce(reserveId, option));
    }

    private async chgReserveOnce(reserveId: number, option: apid.EdcbControlReserveChgOption): Promise<void> {
        try {
            await this.chgReserveInner(reserveId, option);
            this.log.system.info(`edcb control reserve changed: reserveId=${reserveId}`);
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            this.log.system.error(`edcb control reserve change failed: reserveId=${reserveId} ${message}`);
            throw err;
        }
    }

    private async chgReserveInner(reserveId: number, option: apid.EdcbControlReserveChgOption): Promise<void> {
        this.assertControlEnabled();

        // 入力の検証
        if (option.enabled !== undefined) {
            assertBoolean(option.enabled, 'enabled');
        }
        const priority =
            option.priority === undefined
                ? undefined
                : assertIntegerInRange(option.priority, 'priority', PRIORITY_MIN, PRIORITY_MAX);
        const tuijyuu = option.tuijyuu === undefined ? undefined : assertBoolean(option.tuijyuu, 'tuijyuu');
        const pittari = option.pittari === undefined ? undefined : assertBoolean(option.pittari, 'pittari');
        const useDefaultMargin =
            option.useDefaultMargin === undefined
                ? undefined
                : assertBoolean(option.useDefaultMargin, 'useDefaultMargin');
        const margins = resolveMargins(option);
        const recMode =
            option.recMode === undefined ? undefined : assertIntegerInRange(option.recMode, 'recMode', 0, 4);
        const continueRec =
            option.continueRec === undefined ? undefined : assertBoolean(option.continueRec, 'continueRec');
        const partialRec = option.partialRec === undefined ? undefined : assertBoolean(option.partialRec, 'partialRec');
        const tunerId =
            option.tunerId === undefined ? undefined : assertIntegerInRange(option.tunerId, 'tunerId', 0, 0xffffffff);
        const suspendMode =
            option.suspendMode === undefined
                ? undefined
                : assertIntegerInRange(option.suspendMode, 'suspendMode', 0, 4);
        const reboot = option.reboot === undefined ? undefined : assertBoolean(option.reboot, 'reboot');
        const dataMode = option.serviceDataMode;
        if (dataMode !== undefined && !['default', 'none', 'caption', 'data', 'both'].includes(dataMode)) {
            throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: invalid serviceDataMode`);
        }
        const revision = option.expectedRevision;
        if (revision !== undefined && (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision))) {
            throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: invalid expectedRevision`);
        }
        if (dataMode !== undefined && revision === undefined) {
            throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: expectedRevision required for serviceDataMode`);
        }

        await this.withClient(async client => {
            // チューナーを固定するときは、EDCB が把握しているチューナーの ID だけを許す (存在しない ID で録画が失敗するのを防ぐ)
            if (tunerId !== undefined && tunerId !== 0) {
                const known = (await client.enumTunerReserve()).some(tuner => tuner.tunerId === tunerId);
                if (known === false) {
                    throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: tunerId ${tunerId} は EDCB に無いチューナーです`);
                }
            }
            const reserves = await client.enumReserve();
            const reserve = reserves.find(item => item.reserveId === reserveId);
            if (reserve === undefined) {
                throw new Error(`${EDCB_CONTROL_NOT_FOUND}: reserve ${reserveId} が見つかりません`);
            }

            if (revision !== undefined && reserveRevision(reserve) !== revision) {
                throw new Error(`${EDCB_CONTROL_CONFLICT}: reserve revision changed`);
            }
            // 取得したオブジェクトをそのまま使い、指定された項目だけを書き換える
            const next: EdcbReserveData = { ...reserve, recSetting: { ...reserve.recSetting } };
            const recSetting = next.recSetting;

            if (option.enabled !== undefined) {
                const currentEnabled = isRecModeEnabled(recSetting.recMode);
                // 指定された enabled が現状と同じなら recMode は変えない
                if (option.enabled !== currentEnabled) {
                    const table = option.enabled ? ENABLE_REC_MODE : DISABLE_REC_MODE;
                    const mapped = table[recSetting.recMode];
                    // 表にない予期しない recMode は安全側に倒して変えない
                    if (mapped !== undefined) {
                        recSetting.recMode = mapped;
                    }
                }
            }
            if (recMode !== undefined) {
                // 有効・無効の状態は変えず、モードだけ変える (無効な予約は無効側の対応する値にする)
                recSetting.recMode =
                    isRecModeEnabled(recSetting.recMode) === true ? recMode : DISABLE_REC_MODE[recMode];
            }
            if (dataMode !== undefined) recSetting.serviceMode = writeServiceDataMode(recSetting.serviceMode, dataMode);
            if (continueRec !== undefined) {
                recSetting.continueRecFlag = continueRec;
            }
            if (partialRec !== undefined) {
                recSetting.partialRecFlag = partialRec ? 1 : 0;
            }
            if (tunerId !== undefined) {
                recSetting.tunerId = tunerId;
            }
            if (suspendMode !== undefined) {
                recSetting.suspendMode = suspendMode;
            }
            if (reboot !== undefined) {
                recSetting.rebootFlag = reboot;
            }
            if (priority !== undefined) {
                recSetting.priority = priority;
            }
            if (tuijyuu !== undefined) {
                recSetting.tuijyuuFlag = tuijyuu;
            }
            if (pittari !== undefined) {
                recSetting.pittariFlag = pittari;
            }
            if (useDefaultMargin === true) {
                recSetting.useMarginFlag = false;
            } else if (margins.specified) {
                recSetting.useMarginFlag = true;
                recSetting.startMargin = margins.startMarginSec;
                recSetting.endMargin = margins.endMarginSec;
            }

            if (revision === undefined) {
                // 旧クライアントの互換動作
                await client.chgReserve([next]);
                return;
            }
            const desired = reserveRevision(next);
            if (desired === revision) return;
            // CtrlCmdに原子的CASはない。直前確認で競合窓を狭め、更新後は再取得する。
            const latest = (await client.enumReserve()).find(item => item.reserveId === reserveId);
            if (latest === undefined || reserveRevision(latest) !== revision)
                throw new Error(`${EDCB_CONTROL_CONFLICT}: reserve revision changed before write`);
            let failure: unknown;
            try {
                await client.chgReserve([next]);
            } catch (err) {
                failure = err;
            }
            let confirmed: EdcbReserveData | undefined;
            try {
                confirmed = (await client.enumReserve()).find(item => item.reserveId === reserveId);
            } catch {
                throw new Error('EDCB reservation change not confirmed; reload before retry');
            }
            if (confirmed !== undefined && reserveRevision(confirmed) === desired) return;
            if (failure !== undefined) throw new Error('EDCB reservation change not confirmed; reload before retry');
            throw new Error(`${EDCB_CONTROL_CONFLICT}: reserve revision changed or write not confirmed`);
        });
    }

    /**
     * 削除を直列キューで実行し、成否をシステムログに残す
     * @param reserveId: number EDCB 側予約 ID
     * @return Promise<void>
     */
    public delReserve(reserveId: number): Promise<void> {
        return this.serialize(() => this.delReserveOnce(reserveId));
    }

    private async delReserveOnce(reserveId: number): Promise<void> {
        try {
            await this.delReserveInner(reserveId);
            this.log.system.info(`edcb control reserve deleted: reserveId=${reserveId}`);
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            this.log.system.error(`edcb control reserve delete failed: reserveId=${reserveId} ${message}`);
            throw err;
        }
    }

    private async delReserveInner(reserveId: number): Promise<void> {
        this.assertControlEnabled();

        await this.withClient(async client => {
            // 存在確認してから削除する
            const reserves = await client.enumReserve();
            if (!reserves.some(reserve => reserve.reserveId === reserveId)) {
                throw new Error(`${EDCB_CONTROL_NOT_FOUND}: reserve ${reserveId} が見つかりません`);
            }
            await client.delReserve([reserveId]);
        });
    }
}
