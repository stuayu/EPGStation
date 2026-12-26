import * as fs from 'node:fs';
import * as path from 'node:path';

const STAGED = /^\.(.+)\.deleting-(\d+)-(\d+)$/;
export function parseStagedFile(file: string): { original: string; recordedId: number } | null {
    const match = STAGED.exec(path.basename(file));
    if (match === null) return null;
    const recordedId = Number(match[2]);
    if (!Number.isSafeInteger(recordedId) || recordedId <= 0) return null;
    return { original: path.join(path.dirname(file), match[1]), recordedId };
}

function sameFile(a: fs.Stats, b: fs.Stats): boolean {
    return (
        a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs
    );
}

/** EEXISTを上書きしない。ハードリンク非対応なら安全側に失敗させる。 */
export async function stageDeletion(source: string, staged: string): Promise<boolean> {
    let before: fs.Stats;
    try {
        before = await fs.promises.lstat(source);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw err;
    }
    if (!before.isFile()) throw new Error('DeletionSourceNotRegularFile');
    await fs.promises.link(source, staged);
    const [original, target] = await Promise.all([fs.promises.lstat(source), fs.promises.lstat(staged)]);
    if (!sameFile(before, original) || !sameFile(before, target)) throw new Error('DeletionSourceChanged');
    // originalのunlinkが失敗しても、両方を残す。未確定のstageを勝手に消さない。
    await fs.promises.unlink(source);
    return true;
}

/** 復元先が別ファイルなら退避原本を保持する。 */
export async function restoreDeletion(staged: string, original: string): Promise<void> {
    const before = await fs.promises.lstat(staged);
    if (!before.isFile()) throw new Error('DeletionStageNotRegularFile');
    try {
        await fs.promises.link(staged, original);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const [source, target] = await Promise.all([fs.promises.lstat(staged), fs.promises.lstat(original)]);
    if (!sameFile(before, source) || !sameFile(before, target)) throw new Error('DeletionRestoreCollision');
    await fs.promises.unlink(staged);
}

/** 元パスが見えなくても退避原本が存在し得るならDB行を削除しない。 */
export async function hasStagedSibling(original: string): Promise<boolean> {
    try {
        const siblings = await fs.promises.readdir(path.dirname(original));
        return siblings.some(name => {
            const parsed = parseStagedFile(path.join(path.dirname(original), name));
            return parsed !== null && path.resolve(parsed.original) === path.resolve(original);
        });
    } catch {
        // NAS未接続や権限異常など、存在しないと断定できない。
        return true;
    }
}
