import * as fs from 'fs';

/**
 * ディスクの空き容量取得。
 *
 * 以前はネイティブモジュール `diskusage-ng` を使っていたが、Node.js 標準の
 * `fs.statfs` (Node 18.15 / 19.6 以降) が Linux / macOS / **Windows** のいずれでも
 * 使えるためこちらへ寄せた。ネイティブビルドが不要になり、Windows で
 * node-gyp のビルド環境に左右されることもなくなる。
 *
 * Windows でも libuv が `GetDiskFreeSpaceEx` を呼ぶため、ドライブレター配下の
 * パスをそのまま渡せる (`D:\EPGStation\ts` など)。
 */
namespace DiskSpaceUtil {
    export interface DiskSpace {
        // 使用可能な空き容量 (byte)。非特権ユーザーが実際に書ける量
        available: number;
        // 全体の容量 (byte)
        total: number;
        // 使用中の容量 (byte)
        used: number;
    }

    /**
     * 指定パスが属するファイルシステムの容量を取得する
     * @param dirPath: string 対象のディレクトリパス
     * @return Promise<DiskSpace>
     * @throws パスが存在しない場合など (ENOENT)
     */
    export const get = async (dirPath: string): Promise<DiskSpace> => {
        const stat = await fs.promises.statfs(dirPath);

        // bsize はブロックサイズ。bavail は非特権ユーザーが使えるブロック数で、
        // bfree (予約分を含む空き) ではなく bavail を「空き」として扱う
        const total = stat.blocks * stat.bsize;
        const available = stat.bavail * stat.bsize;

        return {
            available: available,
            total: total,
            used: total - stat.bfree * stat.bsize,
        };
    };

    /**
     * 空き容量だけを取得する。取得できない場合は null を返す
     * @param dirPath: string
     * @return Promise<number | null> 空き容量 (byte)
     */
    const withinDeadline = async <T>(operation: Promise<T>, timeoutMs: number): Promise<T> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                operation,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new Error('DiskSpaceProbeTimeout')), timeoutMs);
                }),
            ]);
        } finally {
            if (timer !== undefined) clearTimeout(timer);
        }
    };

    // OSのstatfsを中断できない場合、同じパスへの未完了要求を増やさない。
    const pending = new Map<string, Promise<DiskSpace>>();
    export const getWithTimeout = async (dirPath: string, timeoutMs = 3000): Promise<DiskSpace> => {
        let operation = pending.get(dirPath);
        if (operation === undefined) {
            operation = get(dirPath).finally(() => pending.delete(dirPath));
            pending.set(dirPath, operation);
        }
        const result = await withinDeadline(operation, timeoutMs);
        if (
            !Number.isFinite(result.available) ||
            !Number.isFinite(result.total) ||
            !Number.isFinite(result.used) ||
            result.available < 0 ||
            result.total <= 0 ||
            result.used < 0 ||
            result.available > result.total ||
            result.used > result.total
        )
            throw new Error('DiskSpaceInvalid');
        return result;
    };

    export const getAvailable = async (dirPath: string, timeoutMs = 3000): Promise<number | null> => {
        try {
            return (await getWithTimeout(dirPath, timeoutMs)).available;
        } catch {
            return null;
        }
    };

    /** POSIX dev は同一filesystemの別名パスをまとめる手掛かり。Windowsのdev=0等は使用しない。 */
    export const getFilesystemKey = async (dirPath: string, timeoutMs = 3000): Promise<string | undefined> => {
        try {
            const stat = await withinDeadline(fs.promises.stat(dirPath, { bigint: true }), timeoutMs);
            return stat.dev > 0n ? `device:${stat.dev}` : undefined;
        } catch {
            return undefined;
        }
    };
}

export default DiskSpaceUtil;
