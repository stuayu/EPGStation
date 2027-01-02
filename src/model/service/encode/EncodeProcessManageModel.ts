import { NoEncodeSlotBeforeSpawn } from './NoEncodeSlotBeforeSpawn';
import { ChildProcess, spawn } from 'child_process';
import { inject, injectable } from 'inversify';
import ProcessUtil from '../../../util/ProcessUtil';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IEncodeProcessManageModel, { CreateProcessOption } from './IEncodeProcessManageModel';

interface ChildProcessInfo {
    child: ChildProcess;
    // 現在はプリエンプション (kill による枠の奪い合い) を行わないため
    // 比較には使用されない。option.priority をそのまま保持しているのみ。
    priority: number;
    processId: number;
}

@injectable()
class EncodeProcessManageModel implements IEncodeProcessManageModel {
    private log: ILogger;
    private maxEncode: number;
    private childs: ChildProcessInfo[] = [];
    private nextProcessId = 0;
    private readonly childTermination = new Map<ChildProcessInfo, Promise<void>>();
    private readonly externalSlots = new Set<symbol>();

    public reserveExternalSlot(): (() => void) | null {
        if (!Number.isSafeInteger(this.maxEncode) || this.childs.length + this.externalSlots.size >= this.maxEncode)
            return null;
        const slot = Symbol();
        this.externalSlots.add(slot);
        return (): void => {
            this.externalSlots.delete(slot);
        };
    }

    constructor(@inject('ILoggerModel') logeer: ILoggerModel, @inject('IConfiguration') configure: IConfiguration) {
        this.log = logeer.getLogger();
        this.maxEncode = configure.getConfig().encodeProcessNum;
    }

    /**
     * 同時起動数の上限を設定する。
     * 通常エンコードと視聴用ストリームは別インスタンスでこの値を持つ。
     * @param maxProcessNum: number 同時起動数の上限
     */
    public setMaxProcessNum(maxProcessNum: number): void {
        this.maxEncode = maxProcessNum;
    }

    /**
     * エンコードプロセスを生成する
     * プロセス数が上限に達しているときは、他のプロセスを kill して枠を空けることはせず、
     * 常に reject する (プリエンプションは行わない)。
     * これは配信用エンコードと録画エンコードが互いのプロセスを kill し合い、
     * 視聴中の配信や実行中のエンコード成果 (出力ファイル) を破壊してしまう問題を避けるための方針である。
     * 呼び出し側 (EncodeManageModel) は 'EncodeProcessManageModelCreateError' を
     * 枠不足エラーとして識別し、待ちキューに戻して再試行する。
     * @param option: CreateProcessOption
     * @return Promise<ChildProcess>
     */
    public create(option: CreateProcessOption): Promise<ChildProcess> {
        return new Promise<ChildProcess>((resolve, reject) => {
            if (this.childs.length + this.externalSlots.size >= this.maxEncode) {
                // プロセス数が上限に達しており、kill によるプリエンプションは行わないため
                // 枠が空くまでは生成できない
                reject(new NoEncodeSlotBeforeSpawn());
            } else {
                // create process
                try {
                    const child = this.buildProcess(option);
                    this.childs.unshift(child);
                    resolve(child.child);
                    this.log.encode.info(`create new encode process: ${child.processId}`);
                } catch (err: any) {
                    this.log.encode.error('create encode process failed');
                    this.log.encode.error(err);
                    reject(err);
                }
            }
        });
    }

    /**
     * 指定された processId のプロセスを殺して this.childs から削除する
     * @param processId: number
     * @param isRemoveOnly: boolean true の場合はプロセスを殺さない
     * @return Promise<void>
     */
    private async killChild(processId: number, isRemoveOnly: boolean = false): Promise<void> {
        const childInfo = this.childs.find(child => child.processId === processId);
        if (childInfo === undefined) {
            if (isRemoveOnly === false) throw new Error('EncodeProcessManageModelKillChildError');
            return;
        }

        if (isRemoveOnly === false) {
            this.log.encode.info(`kill child: ${processId}`);
            try {
                await this.terminateChild(childInfo);
            } catch (err: unknown) {
                this.log.encode.error(err);
                // 終了を確認できなかったプロセスは管理対象に残し、再起動や診断で追跡できるようにする。
                throw err;
            }
        }

        // kill() を待つ間に exit handler が先に配列から外しても、隣のプロセスを誤削除しない。
        const currentIndex = this.childs.indexOf(childInfo);
        if (currentIndex !== -1) this.childs.splice(currentIndex, 1);
    }

    /**
     * option で指定されたコマンドのプロセスを生成する
     * @param option: CreateProcessOption
     * @return ChildProcessInfo
     */
    /** 同じ子に対する stop と exit handler の木単位停止をまとめる。 */
    private async terminateChild(childInfo: ChildProcessInfo): Promise<void> {
        const current = this.childTermination.get(childInfo);
        if (current !== undefined) return current;

        const termination = ProcessUtil.kill(childInfo.child);
        this.childTermination.set(childInfo, termination);
        try {
            await termination;
        } finally {
            if (this.childTermination.get(childInfo) === termination) this.childTermination.delete(childInfo);
        }
    }

    private buildProcess(option: CreateProcessOption): ChildProcessInfo {
        // パイプライン (例: tsreadex | ffmpeg) を含むコマンドはシェル経由で実行する
        // (Windows では cmd.exe、その他では /bin/sh が使われる)
        const useShell = ProcessUtil.hasShellPipeline(option.cmd);

        let cmds: ProcessUtil.Cmds | null = null;
        if (useShell === false) {
            try {
                cmds = ProcessUtil.parseCmdStr(option.cmd);
            } catch (err: any) {
                this.log.encode.error(`build process error: ${option.cmd}`);
                throw err;
            }
        }

        // input, output を置換
        let shellCmd = option.cmd;
        if (useShell === true) {
            // シェル経由ではコマンド文字列がそのままシェルに解釈されるため、
            // 空白・括弧を含む録画ファイルのパスは引用符で囲んでから埋め込む
            // (囲まないとコマンドが途中で切れ、ストリーミングのプロセス生成に失敗する)
            if (option.input !== null) {
                shellCmd = ProcessUtil.replaceShellPlaceholder(shellCmd, '%INPUT%', option.input);
            }
            if (option.output !== null) {
                shellCmd = ProcessUtil.replaceShellPlaceholder(shellCmd, '%OUTPUT%', option.output);
            }
        } else if (cmds !== null) {
            for (let i = 0; i < cmds.args.length; i++) {
                if (option.input !== null) {
                    cmds.args[i] = cmds.args[i].replace(/%INPUT%/g, option.input);
                }

                if (option.output !== null) {
                    cmds.args[i] = cmds.args[i].replace(/%OUTPUT%/g, option.output);
                }
            }
        }

        if (useShell === true && process.platform === 'win32') {
            shellCmd = ProcessUtil.normalizeCmdPipelineExecutables(shellCmd);
        }

        // ここで初めて %INPUT% / %OUTPUT% が実引数へ置換される。
        // 配信側で置換前 cmd をログに出すと、実際の spawn と異なる文字列になり
        // 原因調査を誤らせるため、生成直前の実コマンドだけを記録する。
        if (useShell === true) {
            this.log.encode.info(`spawn with shell: ${shellCmd}`);
        } else {
            const parsedCmds = cmds as ProcessUtil.Cmds;
            this.log.encode.info(
                `spawn: ${[parsedCmds.bin, ...parsedCmds.args].map(ProcessUtil.quoteShellArg).join(' ')}`,
            );
        }

        // プロセス生成
        let child: ChildProcess;
        if (useShell === true) {
            // POSIX では shell pipeline 全体を process group に入れ、終了時に全段へ signal を送る。
            // Windows では detached console を作らず、既存の shell 終了動作を維持する。
            const processGroupOption = process.platform === 'win32' ? {} : { detached: true };
            child =
                typeof option.spawnOption === 'undefined'
                    ? spawn(shellCmd, { ...processGroupOption, shell: true })
                    : spawn(shellCmd, { ...option.spawnOption, ...processGroupOption, shell: true });
            if (process.platform !== 'win32') ProcessUtil.trackProcessGroup(child);
        } else {
            const parsedCmds = cmds as ProcessUtil.Cmds;
            child =
                typeof option.spawnOption === 'undefined'
                    ? spawn(parsedCmds.bin, parsedCmds.args)
                    : spawn(parsedCmds.bin, parsedCmds.args, option.spawnOption);
        }
        const processId = ++this.nextProcessId;

        if (child.stdin !== null) {
            ProcessUtil.attachStdinErrorHandler(child.stdin, error => {
                this.log.encode.error('child stdin error');
                this.log.encode.error(error);
            });
        }

        // shell の正常終了でも、バックグラウンド子プロセスが残る場合は process group を止める。
        // 普通の単体プロセスは従来どおり exit 時に管理一覧から外す。
        child.on('error', () => {
            void this.killChild(processId, !(useShell === true && process.platform !== 'win32')).catch(err => {
                this.log.encode.error(err);
            });
        });
        child.on('exit', () => {
            void this.killChild(processId, !(useShell === true && process.platform !== 'win32')).catch(err => {
                this.log.encode.error(err);
            });
        });

        // 呼び出し側が後から stdout を pipe するストリーム配信では、ここで data listener を付けると
        // pipe 接続前の出力を捨ててしまう。通常のエンコードだけ既定の drain を行う。
        if (child.stdout !== null && option.drainStdout !== false) {
            child.stdout.on('data', () => {});
        }
        if (child.stderr !== null) {
            child.stderr.on('data', () => {});
        }

        // プロセスが即時終了していた場合の対処
        if (ProcessUtil.isExited(child) === true) {
            setTimeout(async () => {
                await this.killChild(processId, true).catch(err => {
                    this.log.encode.error(err);
                });
                child.removeAllListeners();
            }, 50);
        }

        return {
            child: child,
            priority: option.priority,
            processId: processId,
        };
    }
}

export default EncodeProcessManageModel;
