import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    AmatsukazeCmAnalysis,
    buildAmatsukazeCmArgs,
    DEFAULT_FPS,
    Fps,
    JlsSegment,
    parseFps,
    parseJlsResult,
    parseTrimAvs,
    selectLogoFiles,
    trimsToCommercials,
} from '../../util/AmatsukazeCmUtil';
import AmatsukazeLogoGenerator from './AmatsukazeLogoGenerator';
import { ResolvedCmDetectionConfig, shouldGenerateLogo } from './CmDetectionConfig';

/** Amatsukaze の CM 解析の結果 */
export interface AmatsukazeCmResult extends AmatsukazeCmAnalysis {
    fps: Fps;
    // join_logo_scp の結果 (区間ごとの種別)。判定の根拠として証拠 JSON に残す
    segments: JlsSegment[];
    // 本編として残す範囲 (Trim AVS の元の文字列)
    trim: string;
    // 使ったロゴのファイル名
    logos: string[];
    // このとき録画からロゴを作ったか (ロゴが無い放送局で、初めて解析したとき)
    logoGenerated: boolean;
    // 解析にかかった時間 (ミリ秒)
    elapsedMs: number;
}

export interface AmatsukazeCmRequest {
    videoPath: string;
    // サービス ID (分からなければ null)
    serviceId: number | null;
    settings: ResolvedCmDetectionConfig['amatsukaze'];
    // 作業用ディレクトリを作る親。省略時は OS の一時ディレクトリ
    workRoot?: string;
}

/**
 * AmatsukazeCLI の CM 解析だけ (`--mode cm`) を実行し、結果 (CM の区間) を返す。
 * 動画も、動画のあるディレクトリも変更しない (作業用ファイルはすべて専用の一時ディレクトリに作り、終わったら消す)。
 * DI を伴わないクラス (子プロセスの起動を差し替えて、テストできるようにする)。
 */
export default class AmatsukazeCmDetector {
    // ロゴを作れなかったときの通知 (ログへ残す用。省略可)
    public onLogoGenerationFailed?: (err: unknown) => void;

    // 標準エラーとして保持する末尾の長さ (フレームレートの読み取りと、失敗時の理由の記録に使う)
    private static readonly OUTPUT_LIMIT = 2 * 1024 * 1024;

    constructor(
        private readonly spawnFn: typeof spawn = spawn,
        private readonly logoGenerator: AmatsukazeLogoGenerator = new AmatsukazeLogoGenerator(spawnFn),
    ) {}

    /**
     * @param request: AmatsukazeCmRequest
     * @return Promise<AmatsukazeCmResult>
     * @throws Error AmatsukazeIsNotConfigured / AmatsukazeCliNotFound / AmatsukazeJlsCommandNotFound /
     *         AmatsukazeCmTimeout / AmatsukazeCmFailed:<理由> / AmatsukazeCmResultNotFound
     */
    public async detect(request: AmatsukazeCmRequest): Promise<AmatsukazeCmResult> {
        const root = request.settings.root;
        if (root === null) {
            throw new Error('AmatsukazeIsNotConfigured');
        }
        const executable = path.join(root, 'exe_files', 'AmatsukazeCLI.exe');
        if (fs.existsSync(executable) === false) {
            throw new Error('AmatsukazeCliNotFound');
        }
        const jlsPath = path.join(root, 'JL', request.settings.jlsCommand);
        if (fs.existsSync(jlsPath) === false) {
            throw new Error('AmatsukazeJlsCommandNotFound');
        }
        // ロゴは、Amatsukaze のロゴフォルダー (読むだけ) と、EPGStation が録画から作ったロゴのフォルダーから探す
        const logoPaths: string[] = [];
        for (const dir of [request.settings.logoDir, request.settings.generatedLogoDir]) {
            if (dir === null) continue;
            for (const name of selectLogoFiles(await this.listFiles(dir), request.serviceId)) {
                logoPaths.push(path.join(dir, name));
            }
        }
        // ロゴが無い放送局は、録画からロゴを作る (ロゴがあると精度が大きく上がる。作れなければ、ロゴ無しで続ける)
        let logoGenerated = false;
        if (
            logoPaths.length === 0 &&
            request.serviceId !== null &&
            shouldGenerateLogo(request.settings.autoGenerateLogo, request.serviceId)
        ) {
            try {
                logoPaths.push(
                    await this.logoGenerator.generate({
                        root,
                        videoPath: request.videoPath,
                        serviceId: request.serviceId,
                        outDir: request.settings.generatedLogoDir,
                        timeoutMs: request.settings.timeoutMs,
                    }),
                );
                logoGenerated = true;
            } catch (err) {
                this.onLogoGenerationFailed?.(err);
            }
        }

        const workDir = await fs.promises.mkdtemp(path.join(request.workRoot ?? os.tmpdir(), 'epgstation-cm-'));
        const startedAt = Date.now();
        try {
            const command = buildAmatsukazeCmArgs({
                root,
                videoPath: request.videoPath,
                workDir,
                serviceId: request.serviceId,
                jlsCommand: request.settings.jlsCommand,
                logoPaths,
                extraArgs: request.settings.extraArgs,
            });
            const output = await this.run(command.executable, command.args, request.settings.timeoutMs);
            const result = await this.readResult(workDir, output);

            return {
                ...result,
                logos: logoPaths.map(logo => path.basename(logo)),
                logoGenerated,
                elapsedMs: Date.now() - startedAt,
            };
        } finally {
            // 作業用ファイル (デコードした音声・中間ファイルで数 GB になる) は、成功・失敗に関わらず消す
            await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
        }
    }

    private async listFiles(dir: string): Promise<string[]> {
        try {
            return await fs.promises.readdir(dir);
        } catch {
            return [];
        }
    }

    /**
     * 作業用ディレクトリの解析結果 (trim0.avs / jls0.txt) を読む
     */
    private async readResult(
        workDir: string,
        output: string,
    ): Promise<Omit<AmatsukazeCmResult, 'logos' | 'logoGenerated' | 'elapsedMs'>> {
        const amtDir = (await fs.promises.readdir(workDir, { withFileTypes: true })).find(
            entry => entry.isDirectory() && entry.name.startsWith('amt'),
        );
        if (typeof amtDir === 'undefined') {
            throw new Error('AmatsukazeCmResultNotFound');
        }
        const dir = path.join(workDir, amtDir.name);
        const read = async (name: string): Promise<string | null> =>
            fs.promises.readFile(path.join(dir, name), 'utf8').catch(() => null);

        const trimText = await read('trim0.avs');
        const jlsText = await read('jls0.txt');
        if (trimText === null || jlsText === null) {
            throw new Error('AmatsukazeCmResultNotFound');
        }
        const segments = parseJlsResult(jlsText);
        const trims = parseTrimAvs(trimText);
        if (segments.length === 0) {
            throw new Error('AmatsukazeCmResultNotFound');
        }
        const totalFrames = Math.max(...segments.map(segment => segment.end)) + 1;
        const fps = parseFps(output) ?? { ...DEFAULT_FPS };
        const analysis = trimsToCommercials(trims, totalFrames, fps);

        return { ...analysis, fps, segments, trim: trimText.trim() };
    }

    /**
     * AmatsukazeCLI を起動して終わりを待つ。上限時間を超えたら、自分で起動したプロセスだけを止める。
     * @return Promise<string> 標準エラー出力の末尾 (CLI は経過を標準エラーへ出す)
     */
    private run(executable: string, args: string[], timeoutMs: number): Promise<string> {
        return new Promise((resolve, reject) => {
            const child = this.spawnFn(executable, args, { windowsHide: true });
            // 録画・エンコード・視聴を妨げないよう、優先度を下げる (CLI が起動する子プロセスも引き継ぐ)
            if (typeof child.pid === 'number') {
                try {
                    os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
                } catch {
                    // 優先度を変えられなくても解析は続ける
                }
            }
            let output = '';
            const append = (data: Buffer): void => {
                output += data.toString('latin1');
                if (output.length > AmatsukazeCmDetector.OUTPUT_LIMIT) {
                    output = output.slice(output.length - AmatsukazeCmDetector.OUTPUT_LIMIT);
                }
            };
            child.stdout?.on('data', append);
            child.stderr?.on('data', append);
            let timedOut = false;
            let failure: Error | undefined;
            const timer = setTimeout(() => {
                timedOut = true;
                child.kill('SIGKILL');
            }, timeoutMs);
            child.on('error', err => {
                failure ??= err;
            });
            child.on('close', code => {
                clearTimeout(timer);
                if (timedOut) {
                    reject(new Error('AmatsukazeCmTimeout'));
                } else if (failure !== undefined) {
                    reject(failure);
                } else if (code === 0) {
                    resolve(output);
                } else {
                    // 失敗の理由は AMT [error] の行にある
                    const reason = output
                        .split(/\r?\n/)
                        .filter(line => line.includes('[error]') || line.startsWith('Message:'))
                        .slice(-3)
                        .join(' / ');
                    reject(
                        new Error(`AmatsukazeCmFailed:exit ${code}${reason === '' ? '' : ` ${reason.slice(0, 300)}`}`),
                    );
                }
            });
        });
    }
}
