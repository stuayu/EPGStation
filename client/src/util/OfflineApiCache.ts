export interface OfflineApiCacheRecord {
    key: string;
    url: string;
    timeInsensitiveUrl?: string;
    user: string;
    savedAt: number;
    accessedAt?: number;
    size: number;
    response: unknown;
}

import {
    createOfflineApiCacheKey,
    createOfflineApiCacheTimeInsensitiveUrl,
    findOfflineApiCacheRecord,
    isOfflineApiCacheAllowed,
    selectOfflineApiCacheEvictions,
    OFFLINE_API_CACHE_MAX_BYTES,
    OFFLINE_API_CACHE_MAX_ITEMS,
} from '../../../src/util/OfflineApiCacheUtil';
export {
    createOfflineApiCacheKey,
    createOfflineApiCacheTimeInsensitiveUrl,
    findOfflineApiCacheRecord,
    isOfflineApiCacheAllowed,
    selectOfflineApiCacheEvictions,
    OFFLINE_API_CACHE_MAX_BYTES,
    OFFLINE_API_CACHE_MAX_ITEMS,
};
import { runIndexedDbTransaction } from './IndexedDbTransaction';

const DB_NAME = 'epgstation-offline-api';
const STORE_NAME = 'responses';

const openDatabase = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME, { keyPath: 'key' });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

const withStore = async <T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore, done: (value: T) => void) => void,
): Promise<T> => {
    const db = await openDatabase();
    try {
        const tx = db.transaction(STORE_NAME, mode);
        return await runIndexedDbTransaction<T>(tx, done => run(tx.objectStore(STORE_NAME), done));
    } finally {
        db.close();
    }
};

export default class OfflineApiCache {
    public static async get(key: string): Promise<OfflineApiCacheRecord | null> {
        return withStore('readwrite', (store, done) => {
            const request = store.get(key);
            request.onsuccess = () => {
                const record = request.result as OfflineApiCacheRecord | undefined;
                if (!record) return done(null);
                record.accessedAt = Date.now();
                store.put(record);
                done(record);
            };
        });
    }

    public static async getLatestMatching(url: string, user: string): Promise<OfflineApiCacheRecord | null> {
        return withStore('readwrite', (store, done) => {
            const request = store.getAll();
            request.onsuccess = () => {
                const records = request.result as OfflineApiCacheRecord[];
                const matching = findOfflineApiCacheRecord(
                    url,
                    records.filter(record => record.user === user),
                );
                if (matching === null) return done(null);
                matching.accessedAt = Date.now();
                store.put(matching);
                done(matching);
            };
        });
    }

    public static async put(record: OfflineApiCacheRecord): Promise<void> {
        const size = new Blob([JSON.stringify(record.response)]).size;
        if (size > OFFLINE_API_CACHE_MAX_BYTES) return;
        const entry = { ...record, timeInsensitiveUrl: createOfflineApiCacheTimeInsensitiveUrl(record.url), size };
        const write = (retry: boolean): Promise<void> => withStore('readwrite', (store, done) => {
            const request = store.getAll();
            request.onsuccess = () => {
                const all = (request.result as OfflineApiCacheRecord[]).filter(item => item.key !== entry.key);
                const evictions = selectOfflineApiCacheEvictions(all, size);
                if (retry) {
                    const oldest = all
                        .filter(item => !evictions.includes(item.key))
                        .sort((a, b) => (a.accessedAt ?? a.savedAt) - (b.accessedAt ?? b.savedAt))[0];
                    if (oldest !== undefined) evictions.push(oldest.key);
                }
                for (const key of evictions) store.delete(key);
                store.put(entry);
                done(undefined);
            };
        });
        try {
            await write(false);
        } catch (error) {
            if (!(error instanceof DOMException) || error.name !== 'QuotaExceededError') throw error;
            await write(true);
        }
    }

    public static async clear(): Promise<void> {
        await withStore<void>('readwrite', (store, done) => {
            store.clear();
            done(undefined);
        });
    }
}
