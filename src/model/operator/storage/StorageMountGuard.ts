import * as fs from 'node:fs';
import * as path from 'node:path';
import IConfigFile, { RecordedDirInfo } from '../../IConfigFile';

export function validStorageMarker(value: unknown): boolean {
    return typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value) && value !== '.' && value !== '..';
}

export function storageError(code: string, message: string): NodeJS.ErrnoException {
    return Object.assign(new Error(message), { code });
}

export function isStorageFallbackError(error: unknown): boolean {
    return [
        'ENOSPC',
        'EDQUOT',
        'EIO',
        'ENODEV',
        'ENXIO',
        'ESTALE',
        'EROFS',
        'EACCES',
        'EPERM',
        'ENOENT',
        'ENOTDIR',
        'ETIMEDOUT',
        'ENETUNREACH',
        'EHOSTUNREACH',
        'STORAGE_MOUNT_UNAVAILABLE',
        'STORAGE_CAPACITY_UNAVAILABLE',
    ].includes((error as NodeJS.ErrnoException | null)?.code ?? '');
}

export function resolveStorageDirectory(config: IConfigFile, name: string): RecordedDirInfo | undefined {
    if (name === 'tmp' && typeof config.recordedTmp === 'string') {
        return { name: 'tmp', path: config.recordedTmp, mountMarker: config.recording?.storageTmpMountMarker };
    }
    return (config.recorded ?? []).find(dir => dir.name === name);
}

/** 未設定の保存先は従来通り。設定時はマーカーを自動生成せず、失敗時は使用禁止。 */
export async function assertStorageMount(
    dir: RecordedDirInfo,
    timeoutMs = 3000,
    opened?: fs.promises.FileHandle,
): Promise<void> {
    const marker = dir.mountMarker;
    if (marker == null || marker === '') return;
    if (!validStorageMarker(marker)) throw storageError('STORAGE_MOUNT_UNAVAILABLE', 'Invalid storage marker name');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            (async () => {
                const root = await fs.promises.stat(dir.path);
                const file = await fs.promises.lstat(path.join(dir.path, marker));
                if (!root.isDirectory() || !file.isFile() || file.isSymbolicLink() || root.dev !== file.dev) {
                    throw new Error('Invalid storage marker');
                }
                if (opened !== undefined) {
                    const target = await opened.stat();
                    if (!target.isFile() || target.dev !== root.dev) throw new Error('Storage device changed');
                }
            })(),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('Storage marker timeout')), timeoutMs);
            }),
        ]);
    } catch {
        throw storageError('STORAGE_MOUNT_UNAVAILABLE', `Storage mount not confirmed: ${dir.name}`);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}
