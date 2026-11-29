import { inject, injectable } from 'inversify';
import * as apid from '../../../../../api';
import IRecordedApiModel from '../../api/recorded/IRecordedApiModel';
import ISeriesApiModel from '../../api/series/ISeriesApiModel';
import IVideoApiModel from '../../api/video/IVideoApiModel';
import IServerConfigModel from '../../serverConfig/IServerConfigModel';
import { ISettingStorageModel } from '../../storage/setting/ISettingStorageModel';
import { isFeatureEnabled } from '../../../util/FeatureFlags';
import { isShowableNextEpisode, resolveNextWatchingItems, selectContinueWatching } from '../../../util/ContinueWatchingUtil';
import { resolveNextEpisode } from '../../../util/NextEpisodeResolver';
import IDashboardContinueWatchingState, { DashboardNextEpisode } from './IDashboardContinueWatchingState';

/** 続きの取得を最短で行う間隔 (ms)。これより短い要求は捨てず末尾で 1 回にまとめる */
const FETCH_INTERVAL_MS = 5000;
/** 次話候補 (シリーズ検索) の再取得間隔 (ms) */
const NEXT_UP_INTERVAL_MS = 60000;
/** 全話取得の最大ページ数 (無限ループ防止) */
const MAX_EPISODE_PAGES = 10;
/** 全話取得の 1 ページの件数 */
const EPISODE_PAGE_SIZE = 100;

@injectable()
export default class DashboardContinueWatchingState implements IDashboardContinueWatchingState {
    private videoApi: IVideoApiModel;
    private recordedApi: IRecordedApiModel;
    private seriesApi: ISeriesApiModel;
    private serverConfig: IServerConfigModel;
    private settingStorage: ISettingStorageModel;
    private available = false;
    private continueWatching: apid.WatchHistoryRecord[] = [];
    private nextEpisodes: DashboardNextEpisode[] = [];
    private requestToken = 0;
    private lastFetchAt = 0;
    // 5 秒の間引きと次話の 60 秒間引きで共用する。待っている更新は 1 件だけ持つ
    private refreshTimer: ReturnType<typeof setTimeout> | null = null;
    private watchedFingerprint = '';
    private lastNextUpAt = 0;
    private isResolvingNextUp = false;
    private listeners = new Set<() => void>();

    constructor(
        @inject('IVideoApiModel') videoApi: IVideoApiModel,
        @inject('IRecordedApiModel') recordedApi: IRecordedApiModel,
        @inject('ISeriesApiModel') seriesApi: ISeriesApiModel,
        @inject('IServerConfigModel') serverConfig: IServerConfigModel,
        @inject('ISettingStorageModel') settingStorage: ISettingStorageModel,
    ) {
        this.videoApi = videoApi;
        this.recordedApi = recordedApi;
        this.seriesApi = seriesApi;
        this.serverConfig = serverConfig;
        this.settingStorage = settingStorage;
    }

    public isAvailable(): boolean {
        return this.available;
    }

    public getContinueWatching(): apid.WatchHistoryRecord[] {
        return this.continueWatching;
    }

    public getNextEpisodes(): DashboardNextEpisode[] {
        // 次話を見始めた直後は「続ける」にも出るため、再取得を待たずに除く
        const continueIds = new Set(this.continueWatching.map(record => record.recordedId));

        return this.nextEpisodes.filter(item => continueIds.has(item.recorded.id) === false);
    }

    /**
     * 続き・次話の表示が変わったときに呼ぶリスナーを登録する
     * @param listener: 更新時に呼ばれる関数
     */
    public subscribe(listener: () => void): void {
        this.listeners.add(listener);
    }

    /**
     * リスナーを外す
     * @param listener: subscribe と同じ関数
     */
    public unsubscribe(listener: () => void): void {
        this.listeners.delete(listener);
    }

    /**
     * 古い要求の応答を無効にし、待っている更新も消す (ダッシュボード離脱時に呼ぶ)
     */
    public invalidate(): void {
        this.requestToken++;
        this.clearRefreshTimer();
        this.lastFetchAt = 0;
        // 次話の取得途中で離れたときは、60 秒の制限を残さず次回に取り直す
        if (this.isResolvingNextUp === true) this.lastNextUpAt = 0;
        this.isResolvingNextUp = false;
    }

    /**
     * 視聴履歴と次話候補を取得する。続きの一覧は取得できた時点で通知し、次話の解決を待たせない。
     * 直前の取得から 5 秒以内の要求は捨てず、5 秒後に 1 回だけ実行する。
     */
    public async fetchData(): Promise<void> {
        const now = Date.now();
        if (now - this.lastFetchAt < FETCH_INTERVAL_MS) {
            this.scheduleRefresh(FETCH_INTERVAL_MS - (now - this.lastFetchAt));
            return;
        }
        this.clearRefreshTimer();
        this.lastFetchAt = now;
        const token = ++this.requestToken;
        const config = this.serverConfig.getConfig();
        this.available = isFeatureEnabled(config, 'watchHistory') === true;
        if (this.available === false) return;

        const isHalfWidth = this.settingStorage.getSavedValue().isHalfWidthDisplayed;
        try {
            const watching = await this.videoApi.getWatchHistories({ status: 'watching', limit: 10, isHalfWidth });
            if (token !== this.requestToken) return;
            this.continueWatching = selectContinueWatching(watching.records);
            this.notify();

            if (isFeatureEnabled(config, 'seriesLibrary') === false) {
                this.nextEpisodes = [];
                this.available = true;
                this.notify();
                return;
            }

            let watched: apid.WatchHistoryRecords;
            try {
                watched = await this.videoApi.getWatchHistories({ status: 'watched', limit: 10, isHalfWidth });
            } catch (error: any) {
                if (token !== this.requestToken) return;
                if (error?.response?.status === 404) {
                    this.disableByNotFound();
                }
                // それ以外の失敗は直前の次話表示を保持する
                return;
            }
            if (token !== this.requestToken) return;

            const fingerprint = watched.records
                .slice(0, 10)
                .map(record => `${record.recordedId}:${record.updatedAt}`)
                .join(',');
            if (fingerprint === this.watchedFingerprint) return;

            const sinceLastNextUp = Date.now() - this.lastNextUpAt;
            if (sinceLastNextUp < NEXT_UP_INTERVAL_MS) {
                // 変化は捨てず、次話の再取得が許される時刻に 1 回だけ取り直す
                this.scheduleRefresh(NEXT_UP_INTERVAL_MS - sinceLastNextUp);
                return;
            }
            this.lastNextUpAt = Date.now();
            this.isResolvingNextUp = true;
            let failed = 0;

            const continueIds = new Set(this.continueWatching.map(record => record.recordedId));
            const episodesBySeries = new Map<number, Promise<apid.SeriesEpisodeGroup[]>>();
            const resolve = async (record: apid.WatchHistoryRecord): Promise<(DashboardNextEpisode & { id: number; seriesId: number }) | null> => {
                if (record.recorded === null || record.recorded.series === undefined) return null;
                const nextUp = await this.recordedApi.getNextUp(record.recordedId, isHalfWidth, { target: 'series', limit: 100 });
                if (nextUp === null || nextUp.currentSeriesId === null) return null;
                const seriesId = nextUp.currentSeriesId;

                let request = episodesBySeries.get(seriesId);
                if (request === undefined) {
                    request = this.fetchAllEpisodes(seriesId);
                    episodesBySeries.set(seriesId, request);
                }
                const groups = await request;

                // 話数は全件で判定する。次の話数の視聴状態を見るため、未視聴だけに絞ってから解決しない
                const resolution = resolveNextEpisode(groups, record.recordedId);
                if (resolution.kind !== 'found') return null;
                const nextGroup = groups.find(episode => episode.number === resolution.target.episodeNumber);
                if (isShowableNextEpisode(resolution.target, nextGroup?.watchStatus, continueIds) === false) return null;

                const item =
                    nextUp.series.find(candidate => candidate.id === resolution.target.recordedId) ?? (await this.recordedApi.get(resolution.target.recordedId, isHalfWidth));
                const candidate = resolution.target.videoFiles[0];
                const videoFile = item.videoFiles?.find(file => file.id === candidate?.id) ?? item.videoFiles?.[0];
                if (videoFile === undefined) return null;
                const title = resolution.target.episodeTitle;
                return {
                    id: item.id,
                    seriesId,
                    recorded: item,
                    videoFile,
                    label: `第${resolution.target.episodeNumber}話${title ? ` ${title}` : ''}`,
                };
            };
            const nextEpisodes = await resolveNextWatchingItems(watched.records, continueIds, async record => {
                try {
                    return await resolve(record);
                } catch (err) {
                    failed++;
                    throw err;
                }
            });
            if (token !== this.requestToken) return;
            this.isResolvingNextUp = false;
            // 失敗が混ざった結果で前回の表示を空にせず、60 秒後に 1 回取り直す
            if (failed === 0 || nextEpisodes.length > 0) this.nextEpisodes = nextEpisodes;
            if (failed === 0) this.watchedFingerprint = fingerprint;
            else this.scheduleRefresh(NEXT_UP_INTERVAL_MS);
            this.available = true;
            this.notify();
        } catch (error: any) {
            if (token !== this.requestToken) return;
            if (error?.response?.status === 404) {
                this.disableByNotFound();
            }
            // 失敗時は直前の表示を保持する
        }
    }

    /**
     * シリーズの全話を取得する。ページ数は MAX_EPISODE_PAGES までに制限する
     * @param seriesId: シリーズ ID
     * @return 話数グループ一覧
     */
    private async fetchAllEpisodes(seriesId: number): Promise<apid.SeriesEpisodeGroup[]> {
        const groups: apid.SeriesEpisodeGroup[] = [];
        let offset = 0;
        for (let pageIndex = 0; pageIndex < MAX_EPISODE_PAGES; pageIndex++) {
            const page = await this.seriesApi.getEpisodes(seriesId, offset, EPISODE_PAGE_SIZE);
            groups.push(...page.episodes);
            if (page.episodes.length < EPISODE_PAGE_SIZE) break;
            offset += page.episodes.length;
        }
        return groups;
    }

    /**
     * 機能が無効 (404) と判明したときに表示を消す
     */
    private disableByNotFound(): void {
        this.available = false;
        this.continueWatching = [];
        this.nextEpisodes = [];
        this.notify();
    }

    /**
     * 次の fetchData を指定 ms 後に 1 回だけ予約する (既存の予約は置き換える)
     * @param delay: 待ち時間 (ms)
     */
    private scheduleRefresh(delay: number): void {
        this.clearRefreshTimer();
        this.refreshTimer = setTimeout(() => {
            this.refreshTimer = null;
            void this.fetchData();
        }, delay);
    }

    private clearRefreshTimer(): void {
        if (this.refreshTimer !== null) {
            clearTimeout(this.refreshTimer);
            this.refreshTimer = null;
        }
    }

    /**
     * 登録済みのリスナーへ更新を知らせる。リスナーの例外は他へ波及させない
     */
    private notify(): void {
        for (const listener of [...this.listeners]) {
            try {
                listener();
            } catch (error) {
                console.error(error);
            }
        }
    }
}
