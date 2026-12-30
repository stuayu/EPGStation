import * as fs from 'fs';
import { createHash } from 'crypto';
import { mkdirp } from 'mkdirp';
import * as path from 'path';

namespace FileUtil {
    /**
     * unlink
     * @param filePath: file path
     */
    export const unlink = (filePath: string): Promise<void> => {
        return new Promise<void>((reslove: () => void, reject: (error: Error) => void) => {
            fs.unlink(filePath, err => {
                if (err) {
                    reject(err);
                } else {
                    reslove();
                }
            });
        });
    };

    /**
     * access
     * @param filePath: file path
     * @param mode: mode
     */
    export const access = (filePath: string, mode: number | undefined): Promise<void> => {
        return new Promise<void>((reslove: () => void, reject: (error: Error) => void) => {
            fs.access(filePath, mode, err => {
                if (err) {
                    reject(err);
                } else {
                    reslove();
                }
            });
        });
    };

    /**
     * mkdir
     * @param dirPath: dir path
     */
    export const mkdir = async (dirPath: string): Promise<void> => {
        await mkdirp(dirPath);
    };

    /**
     * stat
     * @param filePath: file path
     * @return Promise<fs.Stats>
     */
    export const stat = (filePath: string): Promise<fs.Stats> => {
        return new Promise<fs.Stats>((reslove: (result: fs.Stats) => void, reject: (error: Error) => void) => {
            fs.stat(filePath, (err, stats) => {
                if (err) {
                    reject(err);
                } else {
                    reslove(stats);
                }
            });
        });
    };

    /**
     * ファイルサイズ取得
     * @param filePath: string
     * @return Promise<number?
     * @throws FileIsNotFound
     */
    export const getFileSize = async (filePath: string): Promise<number> => {
        try {
            return (await FileUtil.stat(filePath)).size;
        } catch (err: any) {
            throw new Error('FileIsNotFound');
        }
    };

    /**
     * 指定されたディレクトのファイル一覧を返す
     * @param dirPath: string ディレクトパス
     * @return Promise<string[]> ファイル一覧
     */
    export const readDir = async (dirPath: string): Promise<string[]> => {
        return new Promise((resolve, reject) => {
            fs.readdir(dirPath, (err, files) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(files);
                }
            });
        });
    };

    /**
     * 指定したファイルを一括で読み取る
     * @param filePath: string
     * @return Promise<string>
     */
    export const readFile = async (filePath: string): Promise<string> => {
        return new Promise((resolve, reject) => {
            fs.readFile(filePath, 'utf-8', (err, data) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(data);
                }
            });
        });
    };

    /**
     * 指定したファイルに書き込む (新規作成 or 上書き)
     * @param filePath: string
     * @param data: string
     * @return Promise<void>
     */
    export const writeFile = async (filePath: string, data: string): Promise<void> => {
        return new Promise((resolve, reject) => {
            fs.writeFile(filePath, data, err => {
                if (err) {
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
    };

    /**
     * Promise file rename
     * @param src: source file path
     * @param dest: dest file path
     * @return Promise<void>
     */
    export const rename = (src: string, dest: string): Promise<void> => {
        return new Promise<void>((reslove, reject) => {
            fs.rename(src, dest, async err => {
                if (err) {
                    reject(err);
                } else {
                    reslove();
                }
            });
        });
    };

    const LINK_UNSUPPORTED_CODES = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

    const getFileHash = async (filePath: string): Promise<string> => {
        const hash = createHash('sha256');
        for await (const chunk of fs.createReadStream(filePath)) {
            hash.update(chunk);
        }
        return hash.digest('hex');
    };

    // ハードリンク非対応のボリューム用。EXCL で占有して検証後に確定するが、
    // プロセス強制終了時はコピー先に未完了ファイルが残る可能性がある。コピー元は先行削除しない。
    const copyToExclusiveDestination = async (src: string, dest: string): Promise<void> => {
        const srcStats = await FileUtil.stat(src);
        const destination = await fs.promises.open(dest, 'wx', srcStats.mode & 0o777);
        let initialError: unknown;

        const input = fs.createReadStream(src);
        const output = destination.createWriteStream({ autoClose: false });
        try {
            await new Promise<void>((resolve, reject) => {
                const onError = (error: Error): void => {
                    input.destroy();
                    output.destroy();
                    reject(error);
                };
                input.once('error', onError);
                output.once('error', onError);
                output.once('finish', resolve);
                input.pipe(output);
            });
            await destination.sync();
            if ((await getFileHash(src)) !== (await getFileHash(dest))) {
                throw new Error('DestinationVerificationFailed');
            }
            output.destroy();
            await destination.close();
        } catch (err) {
            initialError = err;
            const openStats = await destination.stat().catch(() => null);
            output.destroy();
            await destination.close().catch(() => {});
            const pathStats = await FileUtil.stat(dest).catch(() => null);
            if (
                openStats !== null &&
                pathStats !== null &&
                openStats.ino !== 0 &&
                openStats.dev === pathStats.dev &&
                openStats.ino === pathStats.ino
            ) {
                await FileUtil.unlink(dest).catch(() => {});
            }
            throw initialError;
        } finally {
            await destination.close().catch(() => {});
        }
    };

    /**
     * 既存のコピー先を上書きせず、コピー元を残してファイルをコピーする。
     * @param src コピー元
     * @param dest コピー先
     * @return Promise<void>
     */
    export const copyFileNoReplace = async (src: string, dest: string): Promise<void> => {
        if (path.resolve(src) === path.resolve(dest)) {
            throw new Error('SourceAndDestinationAreSame');
        }

        const sourceStats = await FileUtil.stat(src);
        const stagingDirectory = await fs.promises.mkdtemp(path.join(path.dirname(dest), '.epgstation-copy-'));
        const stagedPath = path.join(stagingDirectory, path.basename(dest));
        let operationError: unknown;

        try {
            await fs.promises.copyFile(src, stagedPath, fs.constants.COPYFILE_EXCL);
            const [sourceStatsAfterCopy, stagedStats] = await Promise.all([
                FileUtil.stat(src),
                FileUtil.stat(stagedPath),
            ]);
            if (
                sourceStatsAfterCopy.dev !== sourceStats.dev ||
                sourceStatsAfterCopy.ino !== sourceStats.ino ||
                sourceStatsAfterCopy.size !== sourceStats.size ||
                sourceStatsAfterCopy.mtimeMs !== sourceStats.mtimeMs ||
                stagedStats.size !== sourceStats.size
            ) {
                throw new Error('SourceChangedDuringCopy');
            }

            // link() claims the destination atomically and fails with EEXIST instead of replacing it.
            try {
                await fs.promises.link(stagedPath, dest);
            } catch (err: any) {
                if (LINK_UNSUPPORTED_CODES.has(err?.code)) {
                    await copyToExclusiveDestination(stagedPath, dest);
                } else {
                    throw err;
                }
            }
        } catch (err) {
            operationError = err;
        }

        await fs.promises.rm(stagingDirectory, { recursive: true, force: true }).catch(err => {
            operationError ??= err;
        });
        if (operationError !== undefined) throw operationError;
    };

    /**
     * 同一ファイルシステム内で、既存のコピー先を上書きせずにハードリンクを作る。
     * コピー元は残すため、呼び出し側はDB更新後など必要なタイミングで削除できる。
     * @param src コピー元
     * @param dest コピー先
     * @return Promise<void>
     */
    export const linkNoReplace = async (src: string, dest: string): Promise<void> => {
        if (path.resolve(src) === path.resolve(dest)) {
            throw new Error('SourceAndDestinationAreSame');
        }
        await fs.promises.link(src, dest);
    };

    /**
     * 同一ファイルシステム内で、既存のコピー先を上書きせずに移動する。
     * @param src 移動元
     * @param dest 移動先
     * @return Promise<void>
     */
    export const renameNoReplace = async (src: string, dest: string): Promise<void> => {
        if (path.resolve(src) === path.resolve(dest)) {
            throw new Error('SourceAndDestinationAreSame');
        }

        await FileUtil.linkNoReplace(src, dest);
        await FileUtil.unlink(src);
    };

    /**
     * Promise file copy
     * @param src: source file path
     * @param dest: dest file path
     * @return Promise<void>
     */
    export const copyFile = (src: string, dest: string): Promise<void> => {
        return new Promise<void>((resolve, reject) => {
            fs.copyFile(src, dest, err => {
                if (err) {
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
    };

    /**
     * Promise file copy and delete
     * @param src: source file path
     * @param dest: dest file path
     * @return Promise<void>
     */
    export const move = async (src: string, dest: string): Promise<void> => {
        await FileUtil.copyFileNoReplace(src, dest);
        await FileUtil.unlink(src);
    };

    /**
     * touch file
     * @param file: string
     * @return Promise<void>
     */
    export const touchFile = (file: string): Promise<void> => {
        return new Promise<void>((resolve: () => void, reject: (error: Error) => void) => {
            fs.writeFile(file, '', err => {
                if (err) {
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
    };

    /**
     * 指定したファイルに追加
     * @param file: string file path
     * @param str: string 追記内容
     * @return Promise<void>
     */
    export const appendFile = (file: string, str: string): Promise<void> => {
        return new Promise<void>((resolve, reject) => {
            fs.appendFile(file, str, err => {
                if (err) {
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
    };

    /**
     * FileList 定義
     */
    export interface FileList {
        files: string[];
        directories: string[];
    }

    /**
     * 指定したディレクトリ以下の file と directory 一覧を返す
     * @return Promise<FileUtil.FileList>
     */
    export const getFileList = (fileDir: string): Promise<FileUtil.FileList> => {
        return new Promise<FileUtil.FileList>((resolve: (result: FileList) => void, reject: (err: Error) => void) => {
            fs.readdir(fileDir, async (err, files) => {
                if (err) {
                    reject(err);
                } else {
                    const results: FileList = {
                        files: [],
                        directories: [],
                    };
                    for (const file of files) {
                        // 隠しディレクトリはスキップ
                        if (file.slice(0, 1) === '.') {
                            continue;
                        }

                        // get full path
                        const filePath = path.join(fileDir, file);

                        if (fs.statSync(filePath).isDirectory()) {
                            results.directories.push(filePath);
                            try {
                                // sub directory 探索
                                const subFiles = await FileUtil.getFileList(filePath);
                                Array.prototype.push.apply(results.files, subFiles.files);
                                Array.prototype.push.apply(results.directories, subFiles.directories);
                            } catch (err: any) {
                                // error
                            }
                        } else {
                            results.files.push(filePath);
                        }
                    }

                    resolve(results);
                }
            });
        });
    };

    /**
     * directory が空か
     * @param dir: string
     * @return Promise<boolean>
     */
    export const isEmptyDirectory = (dir: string): Promise<boolean> => {
        return new Promise<boolean>((resolve, reject) => {
            fs.readdir(dir, (err, files) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(files.length === 0);
                }
            });
        });
    };

    /**
     * ディレクトリを削除
     * @param dir: string
     * @return Promise<void>
     */
    export const rmdir = (dir: string): Promise<void> => {
        return new Promise<void>((resolve, reject) => {
            fs.rmdir(dir, err => {
                if (err) {
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
    };
}

export default FileUtil;
