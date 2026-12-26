import * as path from 'node:path';
import IVideoUtil from '../../api/video/IVideoUtil';
import VideoFile from '../../../db/entities/VideoFile';

/** 同じ絶対パスを指す別DB行を検出。macOS/Windowsは大小文字も保守的に同一視する。 */
export function managedVideoPathKey(filePath: string): string {
    const value = path.resolve(filePath).normalize('NFC');
    return process.platform === 'darwin' || process.platform === 'win32' ? value.toLowerCase() : value;
}

/** DB取得失敗時は呼出側に例外を伝え、実ファイルの削除・移動を行わない。
 * realpath/物理inodeの全件照合ではない。NASへの大量のstatを避けるため字句パスに限定。
 */
export function assertUnsharedManagedPath(
    rows: readonly VideoFile[],
    videoUtil: IVideoUtil,
    filePath: string,
    ownId?: number,
): void {
    const key = managedVideoPathKey(filePath);
    for (const row of rows) {
        if (row.id === ownId) continue;
        const other = videoUtil.getFullFilePathFromVideoFile(row);
        if (other !== null && managedVideoPathKey(other) === key) throw new Error('RecordingFileSharedPath');
    }
}

/** 物理的な参照も確認する。単一のOS照会が停止した場合は後続を増殖させない。 */
let physicalCheckInFlight = false;
export async function assertUnsharedPhysicalPath(
    rows: readonly VideoFile[],
    videoUtil: IVideoUtil,
    filePath: string,
    ownId?: number,
    timeoutMs = 3000,
): Promise<void> {
    assertUnsharedManagedPath(rows, videoUtil, filePath, ownId);
    if (physicalCheckInFlight) throw new Error('RecordingFileIdentityCheckBusy');
    physicalCheckInFlight = true;
    let expired = false;
    let timer: NodeJS.Timeout | undefined;
    const task = (async () => {
        const fs = await import('node:fs/promises');
        let target;
        try {
            target = await fs.lstat(filePath);
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
            throw err;
        }
        if (!target.isFile() || target.nlink !== 1) throw new Error('RecordingFileSharedPath');
        const real = await fs.realpath(filePath);
        for (const row of rows) {
            if (expired) throw new Error('RecordingFileIdentityCheckTimeout');
            if (row.id === ownId) continue;
            const other = videoUtil.getFullFilePathFromVideoFile(row);
            if (other === null) continue; // detached external storage is not a currently resolvable reference
            try {
                const stat = await fs.stat(other);
                if (
                    (target.dev === stat.dev && target.ino === stat.ino) ||
                    managedVideoPathKey(await fs.realpath(other)) === managedVideoPathKey(real)
                )
                    throw new Error('RecordingFileSharedPath');
            } catch (err) {
                // 他の行の保存先が読めないだけでは削除や移動を止めない (字句の一致は上で確認済み)
                if ((err as Error).message === 'RecordingFileSharedPath') throw err;
            }
        }
        const latest = await fs.lstat(filePath);
        if (
            !latest.isFile() ||
            latest.dev !== target.dev ||
            latest.ino !== target.ino ||
            latest.nlink !== 1 ||
            latest.size !== target.size ||
            latest.mtimeMs !== target.mtimeMs ||
            latest.ctimeMs !== target.ctimeMs ||
            (await fs.realpath(filePath)) !== real
        )
            throw new Error('RecordingFileIdentityChanged');
    })().finally(() => {
        physicalCheckInFlight = false;
    });
    try {
        await Promise.race([
            task,
            new Promise<never>((_, reject) => {
                const ms = Number.isFinite(timeoutMs) ? Math.max(100, Math.min(30000, timeoutMs)) : 3000;
                timer = setTimeout(() => {
                    expired = true;
                    reject(new Error('RecordingFileIdentityCheckTimeout'));
                }, ms);
            }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}
