import { inject, injectable } from 'inversify';
import * as apid from '../../../../../api';
import { ToruCountCache } from '../../../util/ToruCountCache.mjs';
import IToruApiModel from '../../api/toru/IToruApiModel';
import { ToruCountItem, ToruStatusResponse } from '../../api/toru/ToruTypes';
import IToruState, { ToruChangeListener } from './IToruState';

/**
 * 番組表・検索・予約・録画・視聴が共有するトル数キャッシュ。
 * 同じ番組の取得は 1 回にまとめ、変更は listener へ番組 ID で通知する。
 */
@injectable()
export default class ToruState implements IToruState {
    /** 状態 (enabled など) の再取得間隔 */
    public static readonly STATUS_TTL_MS = 5 * 60 * 1000;
    /** 1 回の要求に載せる番組数の上限 (URL 長の安全側) */
    public static readonly MAX_IDS_PER_REQUEST = 500;
    /** 全件の取り直しを行う最短間隔 (復帰・再接続が続いても API を叩きすぎない) */
    public static readonly REFRESH_ALL_MIN_INTERVAL_MS = 10 * 60 * 1000;

    private apiModel: IToruApiModel;
    private cache: ToruCountCache = new ToruCountCache();
    private inFlight: Set<apid.ProgramId> = new Set<apid.ProgramId>();
    private listeners: Set<ToruChangeListener> = new Set<ToruChangeListener>();
    private status: ToruStatusResponse | null = null;
    private statusFetchedAt: number = 0;
    private statusPromise: Promise<ToruStatusResponse | null> | null = null;
    private refreshAllAt: number = 0;

    constructor(@inject('IToruApiModel') apiModel: IToruApiModel) {
        this.apiModel = apiModel;
    }

    /**
     * 番組 ID のトル数を取得する (未取得分のみ。取得中の番組は重複要求しない)
     * @param programIds: apid.ProgramId[]
     * @param option.force: boolean 取得済みも取り直す
     * @return Promise<void> 通信失敗時は throw する (キャッシュは変更しない)
     */
    public async fetchCounts(programIds: apid.ProgramId[], option: { force?: boolean } = {}): Promise<void> {
        if (this.isEnabled() === false) return;

        const now = Date.now();
        const candidates = option.force === true ? [...new Set(programIds)] : this.cache.missingIds(programIds, now);
        // Gガイドの負の補完 ID が混ざるとトル数 API はバッチ全体を拒否する。
        const targets = candidates.filter(id => id >= 0 && this.inFlight.has(id) === false);
        if (targets.length === 0) return;

        targets.forEach(id => this.inFlight.add(id));
        try {
            for (let i = 0; i < targets.length; i += ToruState.MAX_IDS_PER_REQUEST) {
                const chunk = targets.slice(i, i + ToruState.MAX_IDS_PER_REQUEST);
                const result = await this.apiModel.getCounts(chunk);
                this.cache.merge(result.items, chunk, Date.now());
                this.notify(chunk);
            }
        } finally {
            targets.forEach(id => this.inFlight.delete(id));
        }
    }

    /**
     * 取得済みトル数を返す
     * @param programId: apid.ProgramId
     * @return ToruCountItem | undefined
     */
    public getCount(programId: apid.ProgramId): ToruCountItem | undefined {
        return this.cache.get(programId) as ToruCountItem | undefined;
    }

    /**
     * 他 API (ランキング) で得たトル数を取り込む。照合不能は記録しない
     * @param items: ToruCountItem[]
     */
    public putCounts(items: ToruCountItem[]): void {
        if (items.length === 0) return;
        this.cache.merge(items, [], Date.now());
        this.notify(items.map(item => item.programId));
    }

    /**
     * 古い可能性があるか
     * @param programId: apid.ProgramId
     * @return boolean
     */
    public isStale(programId: apid.ProgramId): boolean {
        return this.cache.isStale(programId, Date.now());
    }

    /**
     * トル数機能が有効か (状態を未取得なら有効扱い)
     * @return boolean
     */
    public isEnabled(): boolean {
        return this.status === null || this.status.enabled !== false;
    }

    /**
     * トル数機能の状態を取得する
     * @param force: boolean
     * @return Promise<ToruStatusResponse | null> 失敗時は null (前回の値を残す)
     */
    public async fetchStatus(force: boolean = false): Promise<ToruStatusResponse | null> {
        // 失敗時も statusFetchedAt を進め、接続不能な環境で画面ごとに再試行し続けない
        if (force === false && Date.now() - this.statusFetchedAt < ToruState.STATUS_TTL_MS) {
            return this.status;
        }
        if (this.statusPromise !== null) return this.statusPromise;

        this.statusPromise = (async (): Promise<ToruStatusResponse | null> => {
            try {
                this.status = await this.apiModel.getStatus();
                this.statusFetchedAt = Date.now();
                if (this.status.enabled === false) {
                    // 無効化されたら保持している値は使わない
                    this.cache.clear();
                }
                return this.status;
            } catch (err) {
                this.statusFetchedAt = Date.now();
                console.error(err);
                return this.status;
            } finally {
                this.statusPromise = null;
            }
        })();
        return this.statusPromise;
    }

    /**
     * 再接続・アプリ復帰時の全件取り直し
     * @return Promise<void>
     */
    public async refreshAll(): Promise<void> {
        const now = Date.now();
        if (now - this.refreshAllAt < ToruState.REFRESH_ALL_MIN_INTERVAL_MS) return;
        const ids = this.cacheProgramIds();
        if (ids.length === 0) return;
        this.refreshAllAt = now;
        await this.fetchCounts(ids, { force: true });
    }

    /**
     * 変更通知を登録する
     * @param listener: ToruChangeListener
     */
    public addChangeListener(listener: ToruChangeListener): void {
        this.listeners.add(listener);
    }

    /**
     * 変更通知を解除する
     * @param listener: ToruChangeListener
     */
    public removeChangeListener(listener: ToruChangeListener): void {
        this.listeners.delete(listener);
    }

    /**
     * 取得済みの番組 ID 一覧 (再取得用)
     * @return apid.ProgramId[]
     */
    private cacheProgramIds(): apid.ProgramId[] {
        return this.cache.keys();
    }

    /**
     * 変更を登録者へ通知する。登録者の例外は他へ波及させない
     * @param programIds: apid.ProgramId[]
     */
    private notify(programIds: apid.ProgramId[]): void {
        for (const listener of this.listeners) {
            try {
                listener(programIds);
            } catch (err) {
                console.error(err);
            }
        }
    }
}
