import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * AmatsukazeGenLogo で、録画 1 本から放送局のロゴ (lgd) を作る。
 * Amatsukaze の CM 解析は、ロゴがあると精度が大きく上がる (特にロゴ無しでは CM を取りこぼしやすい BS 局)。
 * 作ったロゴは EPGStation 専用のフォルダーへ置く (Amatsukaze のロゴフォルダーには置かない。
 * そこへ置くと、Amatsukaze のエンコードでもロゴ消しの対象になり、挙動が変わってしまうため)。
 * DI を伴わないクラス (子プロセスの起動を差し替えて、テストできるようにする)。
 */
export default class AmatsukazeLogoGenerator {
    constructor(private readonly spawnFn: typeof spawn = spawn) {}

    /**
     * ロゴのファイル名 (SID<サービス ID>-1.lgd)
     * @param serviceId: number
     * @return string
     */
    public static fileName(serviceId: number): string {
        return `SID${serviceId}-1.lgd`;
    }

    /**
     * ロゴを作って outDir へ置く。同じサービスのロゴがすでにあれば、作り直さずそのパスを返す。
     * @param option.root Amatsukaze のルート (exe_files の親)
     * @param option.videoPath ロゴを作る録画
     * @param option.serviceId サービス ID
     * @param option.outDir 作ったロゴを置くフォルダー (無ければ作る)
     * @param option.timeoutMs 上限時間 (ミリ秒)
     * @return Promise<string> 作ったロゴのパス
     * @throws Error AmatsukazeGenLogoNotFound / AmatsukazeGenLogoTimeout / AmatsukazeGenLogoFailed:<理由> / AmatsukazeGenLogoNoOutput
     */
    public async generate(option: {
        root: string;
        videoPath: string;
        serviceId: number;
        outDir: string;
        timeoutMs: number;
    }): Promise<string> {
        const executable = path.join(option.root, 'exe_files', 'AmatsukazeGenLogo.exe');
        if (fs.existsSync(executable) === false) {
            throw new Error('AmatsukazeGenLogoNotFound');
        }
        await fs.promises.mkdir(option.outDir, { recursive: true });
        const finalPath = path.join(option.outDir, AmatsukazeLogoGenerator.fileName(option.serviceId));
        if (fs.existsSync(finalPath)) {
            return finalPath;
        }

        // 途中の失敗で壊れたロゴを残さないよう、一時ファイルへ作って、できたら移す
        const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'epgstation-logo-'));
        try {
            const tempPath = path.join(workDir, 'logo.lgd');
            await this.run(executable, ['-i', option.videoPath, '-o', tempPath], option.timeoutMs);
            const stats = await fs.promises.stat(tempPath).catch(() => null);
            if (stats === null || stats.size === 0) {
                throw new Error('AmatsukazeGenLogoNoOutput');
            }
            await fs.promises.copyFile(tempPath, finalPath);

            return finalPath;
        } finally {
            await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
        }
    }

    private run(executable: string, args: string[], timeoutMs: number): Promise<void> {
        return new Promise((resolve, reject) => {
            const child = this.spawnFn(executable, args, { windowsHide: true });
            if (typeof child.pid === 'number') {
                try {
                    os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
                } catch {
                    // 優先度を変えられなくても続ける
                }
            }
            let tail = '';
            const append = (data: Buffer): void => {
                tail = (tail + data.toString('latin1')).slice(-2000);
            };
            child.stdout?.on('data', append);
            child.stderr?.on('data', append);
            let timedOut = false;
            const timer = setTimeout(() => {
                timedOut = true;
                child.kill();
            }, timeoutMs);
            child.on('error', err => {
                clearTimeout(timer);
                reject(err);
            });
            child.on('close', code => {
                clearTimeout(timer);
                if (timedOut) reject(new Error('AmatsukazeGenLogoTimeout'));
                else if (code === 0) resolve();
                else reject(new Error(`AmatsukazeGenLogoFailed:exit ${code} ${tail.slice(-200).replace(/\s+/g, ' ')}`));
            });
        });
    }
}
