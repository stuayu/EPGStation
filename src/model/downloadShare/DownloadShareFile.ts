import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { FileHandle, open, realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { inject, injectable } from 'inversify';
import IRecordedDB from '../db/IRecordedDB';
import IVideoFileDB from '../db/IVideoFileDB';
import IConfiguration from '../IConfiguration';
import type IIPCClient from '../ipc/IIPCClient';

export interface OpenDownloadShareFile {
    handle: Pick<FileHandle, 'read'>;
    /** Releases the Operator reference only after verified descriptor close. */
    close: () => Promise<void>;
    videoFileId: number;
    recordedId: number;
    size: number;
    name: string;
    fingerprint: string;
    unchanged: () => Promise<boolean>;
}

const inside = (root: string, file: string): boolean => {
    const relative = path.relative(root, file);
    return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};

/** 管理下の完了済みローカル録画のみ。外部機器・外部登録・一時領域は共有対象外。 */
@injectable()
export default class DownloadShareFile {
    constructor(
        @inject('IVideoFileDB') private readonly videos: IVideoFileDB,
        @inject('IRecordedDB') private readonly recordings: IRecordedDB,
        @inject('IConfiguration') private readonly configuration: IConfiguration,
        @inject('IIPCClient') private readonly ipc: Pick<IIPCClient, 'acquireRecordingFileReference'>,
    ) {}

    /** 同一の open fd を確認と配信に使うこと。呼び出し側が必ず close する。 */
    async open(videoFileId: number): Promise<OpenDownloadShareFile | null> {
        if (!Number.isSafeInteger(videoFileId) || videoFileId <= 0) return null;
        const release = await this.ipc.acquireRecordingFileReference(videoFileId);
        let handedOff = false;
        let closing: Promise<void> | undefined;
        let handle: FileHandle | undefined;
        const close = (): Promise<void> =>
            (closing ??= (async () => {
                // An uncertain descriptor close or IPC release must never be declared successful or retried blindly.
                if (handle) await handle.close();
                await release();
            })());
        try {
            const video = await this.videos.findId(videoFileId);
            if (
                video === null ||
                video.isExternalFile !== false ||
                video.importStatus != null ||
                (video.type !== 'ts' && video.type !== 'encoded') ||
                video.parentDirectoryName === 'tmp'
            )
                return null;
            const recorded = await this.recordings.findId(video.recordedId);
            if (recorded === null || recorded.isRecording !== false) return null;
            const configuredRoot = this.configuration
                .getConfig()
                .recorded.find(dir => dir.name === video.parentDirectoryName);
            if (!configuredRoot || path.isAbsolute(video.filePath)) return null;
            const candidate = path.resolve(configuredRoot.path, video.filePath);
            if (!inside(path.resolve(configuredRoot.path), candidate)) return null;
            const root = await realpath(configuredRoot.path);
            const actual = await realpath(candidate);
            if (!inside(root, actual)) return null;
            const before = await stat(actual, { bigint: true });
            if (!before.isFile() || before.size <= 0n || before.size > BigInt(Number.MAX_SAFE_INTEGER)) return null;
            // O_NOFOLLOW は OS によって未提供。open 後も fd と path の情報を照合する。
            handle = await open(actual, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
            const info = await handle.stat({ bigint: true });
            const actualAgain = await realpath(candidate);
            if (
                !info.isFile() ||
                actualAgain !== actual ||
                info.dev !== before.dev ||
                info.ino !== before.ino ||
                info.size !== before.size ||
                info.mtimeNs !== before.mtimeNs ||
                info.ctimeNs !== before.ctimeNs
            )
                return null;
            const fingerprint = createHash('sha256')
                .update(
                    JSON.stringify([
                        videoFileId,
                        recorded.id,
                        Number(recorded.startAt),
                        actual,
                        info.dev.toString(),
                        info.ino.toString(),
                        info.size.toString(),
                        info.mtimeNs.toString(),
                        info.ctimeNs.toString(),
                    ]),
                )
                .digest('hex');
            const openedHandle = handle;
            const result = {
                handle,
                close,
                videoFileId,
                recordedId: recorded.id,
                size: Number(info.size),
                name: path.basename(actual),
                fingerprint,
                unchanged: async (): Promise<boolean> => {
                    // Keep the inspected descriptor rather than reopening an attacker-controlled path.
                    const current = await openedHandle.stat({ bigint: true });
                    return (
                        current.isFile() &&
                        current.dev === info.dev &&
                        current.ino === info.ino &&
                        current.size === info.size &&
                        current.mtimeNs === info.mtimeNs &&
                        current.ctimeNs === info.ctimeNs
                    );
                },
            };
            handedOff = true;
            return result;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'EACCES') return null;
            throw error;
        } finally {
            if (!handedOff) await close();
        }
    }
}
