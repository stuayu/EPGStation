import path from 'path';

/**
 * captureStorageRoot からの相対パスを絶対パスへ解決する。
 * 絶対パス・空・NUL を含むもの・root の外へ出るもの (`..`) は null を返す。
 * DB に入る値は保存時にサーバが作るが、それでも解決時に必ず検査して配信のパストラバーサルを防ぐ。
 * 純粋関数 (fs には触らない)
 * @param root: string captureStorageRoot の絶対パス
 * @param relativePath: string
 * @return string | null
 */
export const resolveCaptureFilePath = (root: string, relativePath: string): string | null => {
    if (typeof relativePath !== 'string' || relativePath.length === 0) return null;
    if (relativePath.includes('\0') || path.isAbsolute(relativePath)) return null;

    const absoluteRoot = path.resolve(root);
    const absolute = path.resolve(absoluteRoot, relativePath);
    const relative = path.relative(absoluteRoot, absolute);
    if (relative.length === 0) return null;
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;

    return absolute;
};
