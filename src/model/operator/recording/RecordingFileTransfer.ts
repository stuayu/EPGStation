import * as fs from 'node:fs';
import * as path from 'node:path';
import FileUtil from '../../../util/FileUtil';

/** 元ファイルをDB確定まで保持する。既存の移動先は絶対に上書きしない。 */
export async function transferRecordingFile(
    source: string,
    destination: string,
    commitPath: () => Promise<void>,
    verifyDestination?: (file: fs.promises.FileHandle) => Promise<void>,
): Promise<void> {
    if (path.resolve(source) === path.resolve(destination)) {
        if (verifyDestination !== undefined) {
            const handle = await fs.promises.open(destination, 'r');
            try {
                await verifyDestination(handle);
            } finally {
                await handle.close();
            }
        }
        await commitPath();
        return;
    }
    const before = await fs.promises.lstat(source);
    if (!before.isFile()) throw new Error('RecordingSourceNotRegularFile');
    try {
        await FileUtil.linkNoReplace(source, destination);
    } catch (err) {
        // NAS はハードリンク不可を様々なコードで返す。コピーは一時ファイルから公開し、既存の移動先は上書きしない。
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
        await FileUtil.copyFileNoReplace(source, destination);
    }
    const targetBefore = await fs.promises.lstat(destination);
    if (!targetBefore.isFile()) throw new Error('RecordingDestinationNotRegularFile');
    const target = await fs.promises.open(
        destination,
        fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0),
    );
    try {
        const [after, original] = await Promise.all([target.stat(), fs.promises.lstat(source)]);
        if (
            !after.isFile() ||
            after.dev !== targetBefore.dev ||
            after.ino !== targetBefore.ino ||
            after.size !== before.size ||
            original.size !== before.size ||
            original.dev !== before.dev ||
            original.ino !== before.ino ||
            original.mtimeMs !== before.mtimeMs
        ) {
            throw new Error('RecordingFileChangedDuringTransfer');
        }
        await verifyDestination?.(target);
        await target.sync();
        const latest = await fs.promises.lstat(destination);
        if (
            !latest.isFile() ||
            latest.dev !== after.dev ||
            latest.ino !== after.ino ||
            latest.size !== after.size ||
            latest.mtimeMs !== after.mtimeMs
        )
            throw new Error('RecordingDestinationChanged');
    } finally {
        await target.close();
    }
    // DB応答が曖昧な場合も両方を残す。ロールバックで参照先を失わせない。
    await commitPath();
    const original = await fs.promises.lstat(source);
    if (
        original.dev !== before.dev ||
        original.ino !== before.ino ||
        original.size !== before.size ||
        original.mtimeMs !== before.mtimeMs
    ) {
        throw new Error('RecordingSourceChangedAfterCommit');
    }
    const latestTarget = await fs.promises.lstat(destination);
    if (
        !latestTarget.isFile() ||
        latestTarget.dev !== targetBefore.dev ||
        latestTarget.ino !== targetBefore.ino ||
        latestTarget.size !== targetBefore.size ||
        latestTarget.mtimeMs !== targetBefore.mtimeMs
    )
        throw new Error('RecordingDestinationChangedAfterCommit');
    await fs.promises.unlink(source);
}
