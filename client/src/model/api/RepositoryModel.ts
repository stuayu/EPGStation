import axios, { AxiosInstance, AxiosRequestConfig, AxiosResponse, CancelTokenSource } from 'axios';
import { injectable } from 'inversify';
import stringify from 'json-stable-stringify';
import ApiMutationNotifier from '../../util/ApiMutationNotifier';
import IRepositoryModel from './IRepositoryModel';
import OfflineApiCache, { createOfflineApiCacheKey, isOfflineApiCacheAllowed } from '../../util/OfflineApiCache';
import { isOfflineStartup, setOfflineApiCacheFallback, setOfflineApiCacheUnavailable } from '../../util/OfflineStartup';
import { isOfflineMutationBlocked } from '../../../../src/util/OfflineApiCacheUtil';
import { logApp } from '../../platform/AppLog';

type MethodType = 'GET' | 'DELETE' | 'POST' | 'PUT';

/**
 * RepositoryModel
 * axios のラッパー
 */
@injectable()
class RepositoryModel implements IRepositoryModel {
    private repo: AxiosInstance;
    private textRepo: AxiosInstance;
    private cancelSourceIndex: { [key: string]: CancelTokenSource } = {};
    private offlineFallbackActive = false;

    constructor() {
        this.repo = axios.create({
            baseURL: RepositoryModel.BASE_API,
            headers: {
                'Content-Type': 'application/json',
            },
            responseType: 'json',
        });

        this.textRepo = axios.create({
            baseURL: RepositoryModel.BASE_API,
            headers: {
                'Content-Type': 'text/plain',
            },
            responseType: 'text',
        });

        this.setUnauthorizedHandler(this.repo);
        this.setUnauthorizedHandler(this.textRepo);
    }

    /**
     * 状態を変える通信 (POST / PUT / DELETE) が成功したことを通知する。
     * サーバからの socket.io 通知が届かない環境でも、
     * 自分の操作結果だけは画面へ反映されるようにするための保険
     * @param url: string
     * @param result: Promise<AxiosResponse<any>>
     * @return Promise<AxiosResponse<any>>
     */
    private notifyMutation(url: string, result: Promise<AxiosResponse<any>>): Promise<AxiosResponse<any>> {
        if (ApiMutationNotifier.isTargetUrl(url) === false) {
            return result;
        }

        return result.then(response => {
            ApiMutationNotifier.notify();

            return response;
        });
    }

    /**
     * セッション切れ (401) を検知したら画面を読み込み直してログイン画面へ戻す。
     * 個々の画面が 401 を意識しなくて済むよう共通層で処理する
     */
    private setUnauthorizedHandler(instance: AxiosInstance): void {
        instance.interceptors.request.use(config => {
            (config as unknown as { __startedAt?: number }).__startedAt = Date.now();

            return config;
        });
        instance.interceptors.response.use(
            response => {
                // 遅い通信は、画面・再生が固まる原因の手がかりになる (本文・クエリは残さない)
                const startedAt = (response.config as unknown as { __startedAt?: number }).__startedAt;
                if (startedAt !== undefined && Date.now() - startedAt > 5000) logApp('warn', 'api', `slow ${String(response.config.method).toUpperCase()} ${String(response.config.url).split('?')[0]} ${Date.now() - startedAt}ms status=${response.status}`);

                return response;
            },
            error => {
                const url: string = error?.config?.url ?? '';
                if (!axios.isCancel(error)) {
                    const startedAt = (error?.config as { __startedAt?: number } | undefined)?.__startedAt;
                    logApp('warn', 'api', `failed ${String(error?.config?.method ?? '').toUpperCase()} ${url.split('?')[0]} status=${error?.response?.status ?? '-'} code=${error?.code ?? '-'}${startedAt === undefined ? '' : ` ${Date.now() - startedAt}ms`}`);
                }
                // 認証 API 自体の 401 (ログイン失敗) は呼び出し元へ返す。
                // それ以外はセッション切れ or ログインが必要な操作なのでログイン画面へ誘導する
                // (匿名利用が許可されている場合、単純な再読み込みでは同じ画面に戻って堂々巡りになる)
                if (error?.response?.status === 401 && url.startsWith('/auth') === false) {
                    window.location.replace(`${window.location.pathname}?login=1`);
                }

                return Promise.reject(error);
            },
        );
    }

    /**
     * get リクエスト
     * @param type: MethodType
     * @param url: string
     * @param config?: AxiosRequestConfig | undefined
     * @return Promise<AxiosResponse<any>>
     */
    public get(url: string, config?: AxiosRequestConfig | undefined): Promise<AxiosResponse<any>> {
        const key = this.setToken('GET', url, config);
        const fullUrl = this.repo.getUri({ ...config, url });
        const storedSettings = localStorage.getItem('settings');
        let cacheEnabled = true;
        try {
            cacheEnabled = storedSettings === null || JSON.parse(storedSettings)?.isEnableOfflineApiCache !== false;
        } catch {
            cacheEnabled = true;
        }
        const allowed = isOfflineApiCacheAllowed(fullUrl) && cacheEnabled;
        const cacheUser = localStorage.getItem('offlineApiCacheUser') ?? 'anonymous';
        const cacheKey = createOfflineApiCacheKey(fullUrl, cacheUser);
        const result = this.repo
            .get(url, config)
            .then(response => {
                this.offlineFallbackActive = false;
                setOfflineApiCacheFallback(false);
                setOfflineApiCacheUnavailable(false);
                window.dispatchEvent(new CustomEvent('offline-api-cache-restored'));
                if (allowed)
                    void OfflineApiCache.put({
                        key: cacheKey,
                        url: fullUrl,
                        user: cacheUser,
                        savedAt: Date.now(),
                        size: 0,
                        response: response.data,
                    }).catch(() => undefined);
                return response;
            })
            .catch(async error => {
                if (allowed && (isOfflineStartup() || error?.response === undefined) && axios.isCancel(error) === false) {
                    const cached = (await OfflineApiCache.get(cacheKey).catch(() => null)) ?? (await OfflineApiCache.getLatestMatching(fullUrl, cacheUser).catch(() => null));
                    if (cached !== null) {
                        this.offlineFallbackActive = true;
                        setOfflineApiCacheFallback(true, cached.savedAt);
                        setOfflineApiCacheUnavailable(false);
                        window.dispatchEvent(new CustomEvent('offline-api-cache-hit', { detail: { savedAt: cached.savedAt } }));
                        return {
                            data: cached.response,
                            status: 200,
                            statusText: 'Offline cache',
                            headers: {},
                            config: config ?? {},
                            request: undefined,
                            offlineCachedAt: cached.savedAt,
                        } as AxiosResponse<any>;
                    }
                    window.dispatchEvent(new CustomEvent('offline-api-cache-miss'));
                    setOfflineApiCacheUnavailable(true);
                }
                throw error;
            });
        delete this.cancelSourceIndex[key];

        return result;
    }

    /**
     * get リクエスト (テキスト)
     * @param type: MethodType
     * @param url: string
     * @param config?: AxiosRequestConfig | undefined
     * @return Promise<AxiosResponse<any>>
     */
    public getText(url: string, config?: AxiosRequestConfig | undefined): Promise<AxiosResponse<any>> {
        const key = this.setToken('GET', url, config);
        const result = this.textRepo.get(url, config);
        delete this.cancelSourceIndex[key];

        return result;
    }

    /**
     * delete リクエスト
     * @param type: MethodType
     * @param url: string
     * @param config?: AxiosRequestConfig | undefined
     * @return Promise<AxiosResponse<any>>
     */
    public delete(url: string, config?: AxiosRequestConfig | undefined): Promise<AxiosResponse<any>> {
        if (this.isMutationBlocked()) return this.rejectOfflineMutation();
        const key = this.setToken('DELETE', url, config);
        const result = this.notifyMutation(url, this.repo.delete(url, config));
        delete this.cancelSourceIndex[key];

        return result;
    }

    /**
     * put リクエスト
     * @param type: MethodType
     * @param url: string
     * @param config?: AxiosRequestConfig | undefined
     * @return Promise<AxiosResponse<any>>
     */
    public put(url: string, data?: any, config?: AxiosRequestConfig | undefined): Promise<AxiosResponse<any>> {
        if (this.isMutationBlocked()) return this.rejectOfflineMutation();
        const key = this.setToken('PUT', url, config);
        const result = this.notifyMutation(url, this.repo.put(url, data, config));
        delete this.cancelSourceIndex[key];

        return result;
    }

    /**
     * post リクエスト
     * @param type: MethodType
     * @param url: string
     * @param config?: AxiosRequestConfig | undefined
     * @return Promise<AxiosResponse<any>>
     */
    public post(url: string, data?: any, config?: AxiosRequestConfig | undefined): Promise<AxiosResponse<any>> {
        if (this.isMutationBlocked()) return this.rejectOfflineMutation();
        const key = this.setToken('POST', url, config);
        const result = this.notifyMutation(url, this.repo.post(url, data, config));
        delete this.cancelSourceIndex[key];

        return result;
    }

    private isMutationBlocked(): boolean {
        return isOfflineMutationBlocked(isOfflineStartup(), this.offlineFallbackActive);
    }

    private rejectOfflineMutation(): Promise<AxiosResponse<any>> {
        const error = new Error('オフラインのため操作できません');
        window.dispatchEvent(new CustomEvent('offline-api-mutation-blocked'));
        return Promise.reject(error);
    }

    /**
     * config に cancel token を追加
     * @param type: MethodType
     * @param url: string
     * @param config?: AxiosRequestConfig | undefined
     * @return string token source key
     */
    private setToken(type: MethodType, url: string, config?: AxiosRequestConfig | undefined): string {
        const sourceKey = this.getCancelTokenKey(type, url, config);
        const oldTokenSource = this.cancelSourceIndex[sourceKey];
        if (typeof oldTokenSource !== 'undefined') {
            // 前回の通信が完了していない場合は cancel
            oldTokenSource.cancel();
        }

        // token source 作成
        const tokenSource = axios.CancelToken.source();
        this.cancelSourceIndex[sourceKey] = tokenSource;

        // config に toke 追加
        if (typeof config === 'undefined') {
            config = {
                cancelToken: tokenSource.token,
            };
        } else {
            config.cancelToken = tokenSource.token;
        }

        return sourceKey;
    }

    /**
     * config に cancel token を追加
     * @param type: MethodType
     * @param url: string
     * @param config?: AxiosRequestConfig | undefined
     */
    private getCancelTokenKey(type: MethodType, url: string, config?: AxiosRequestConfig | undefined): string {
        let key = `${type}:${url}`;
        if (typeof config !== 'undefined') {
            key += `:${stringify(config)}}`;
        }

        return key;
    }
}

namespace RepositoryModel {
    export const BASE_API = './api';
}

export default RepositoryModel;
