import { inject, injectable } from 'inversify';
import DownloadShareFile, { OpenDownloadShareFile } from './DownloadShareFile';
import DownloadShareStore from './DownloadShareStore';
import DownloadShare from '../../db/entities/DownloadShare';

export interface IssueDownloadShareOptions {
    videoFileId: number;
    ttlSeconds?: number;
    maxUniqueIps?: number;
    maxRequestsPerMinute?: number;
    maxTotalRequests?: number;
    maxDownloadStarts?: number;
    maxConcurrent?: number;
    maxTransferMultiplier?: number;
    maxMbps?: number;
}

/** トークン発行とファイル同一性検証。管理者チェックは HTTP ルート側で必須。 */
@injectable()
export default class DownloadShareManager {
    constructor(
        @inject('DownloadShareStore') private readonly store: DownloadShareStore,
        @inject('DownloadShareFile') private readonly files: DownloadShareFile,
    ) {}

    async issue(
        options: IssueDownloadShareOptions,
        userId: number,
        now: number,
    ): Promise<{
        id: string;
        token: string;
        expiresAt: number;
    }> {
        const ttl = options.ttlSeconds ?? 86400;
        const multiplier = options.maxTransferMultiplier ?? 5;
        if (
            !Number.isSafeInteger(ttl) ||
            ttl < 60 ||
            ttl > 30 * 86400 ||
            !Number.isSafeInteger(multiplier) ||
            multiplier < 1 ||
            multiplier > 100
        ) {
            throw new Error('InvalidDownloadShareLimits');
        }
        const file = await this.files.open(options.videoFileId);
        if (file === null) throw new Error('DownloadShareTargetUnavailable');
        try {
            const maxBytes = file.size * multiplier;
            if (!Number.isSafeInteger(maxBytes)) throw new Error('InvalidDownloadShareLimits');
            const expiresAt = now + ttl * 1000;
            const result = await this.store.issue(
                {
                    videoFileId: file.videoFileId,
                    recordedId: file.recordedId,
                    createdBy: userId,
                    fileFingerprint: file.fingerprint,
                    limits: {
                        expiresAt,
                        ipWindowMs: 86400000,
                        maxUniqueIps: options.maxUniqueIps ?? 5,
                        requestWindowMs: 60000,
                        maxRequests: options.maxRequestsPerMinute ?? 120,
                        maxTotalRequests: options.maxTotalRequests ?? 1000,
                        maxDownloadStarts: options.maxDownloadStarts ?? 10,
                        maxConcurrent: options.maxConcurrent ?? 4,
                        maxBytes,
                        maxMbps: options.maxMbps ?? 0,
                    },
                },
                now,
            );
            return { ...result, expiresAt };
        } finally {
            await file.close();
        }
    }

    /** 削除・置換・再登録等で同じ ID が別ファイルを指す場合は共有しない。 */
    async openSharedFile(row: DownloadShare): Promise<OpenDownloadShareFile | null> {
        const file = await this.files.open(row.videoFileId);
        if (file === null) return null;
        if (file.recordedId !== row.recordedId || file.fingerprint !== row.fileFingerprint) {
            await file.close();
            return null;
        }
        return file;
    }
}
