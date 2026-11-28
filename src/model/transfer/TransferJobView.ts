import MediaTransferJob from '../../db/entities/MediaTransferJob';
import { TransferJobView, TransferMode, TransferProtection, TransferState, TransferJobMeta } from './TransferTypes';

/**
 * DB の行を API 表現へ変換する純粋関数群。JSON 列が壊れていても例外にせず null として扱う。
 */

/**
 * 保護情報の JSON を読む
 * @param json: string | null
 * @return TransferProtection | null
 */
export const parseTransferProtection = (json: string | null): TransferProtection | null => {
    if (json === null) return null;
    try {
        const value = JSON.parse(json) as Partial<TransferProtection>;
        const known = value.known === true;

        return {
            copyCount: known && typeof value.copyCount === 'number' ? value.copyCount : null,
            known,
            source: known && typeof value.source === 'string' ? value.source : '',
        };
    } catch {
        return null;
    }
};

/**
 * 取り込み用の番組情報の JSON を読む
 * @param json: string | null
 * @return TransferJobMeta | null
 */
export const parseTransferMeta = (json: string | null): TransferJobMeta | null => {
    if (json === null) return null;
    try {
        const value = JSON.parse(json) as Partial<TransferJobMeta>;

        return {
            channelName: typeof value.channelName === 'string' ? value.channelName : null,
            startAt: typeof value.startAt === 'number' ? value.startAt : null,
            durationSec: typeof value.durationSec === 'number' ? value.durationSec : null,
            description: typeof value.description === 'string' ? value.description : null,
        };
    } catch {
        return null;
    }
};

/**
 * DB の行を API 表現へ変換する
 * @param row: MediaTransferJob
 * @return TransferJobView
 */
export const toTransferJobView = (row: MediaTransferJob): TransferJobView => {
    return {
        id: row.id,
        deviceId: row.deviceId,
        objectId: row.objectId,
        resourceIndex: row.resourceIndex,
        title: row.title,
        mode: row.mode as TransferMode,
        state: row.state as TransferState,
        totalBytes: row.totalBytes === null ? null : Number(row.totalBytes),
        transferredBytes: Number(row.transferredBytes),
        // 保存先の絶対パス。管理者 API だけが返すため、手動解決の判断材料として含める
        outputPath: row.outputPath,
        sha256: row.sha256,
        finalizeSent: row.finalizeSent === true,
        protectionBefore: parseTransferProtection(row.protectionBefore),
        protectionAfter: parseTransferProtection(row.protectionAfter),
        meta: parseTransferMeta(row.meta),
        error: row.error,
        recordedId: row.recordedId,
        attempts: row.attempts,
        createdAt: Number(row.createdAt),
        updatedAt: Number(row.updatedAt),
        startedAt: row.startedAt === null ? null : Number(row.startedAt),
        finishedAt: row.finishedAt === null ? null : Number(row.finishedAt),
    };
};
