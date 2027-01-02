import { ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

type WritableError = NodeJS.ErrnoException & { code?: string };

const processGroups = new WeakSet<ChildProcess>();

namespace ProcessUtil {
    const SIGINT_EXIT_WAIT_MS = 5_000;
    const SIGTERM_EXIT_WAIT_MS = 1_000;
    const SIGKILL_EXIT_WAIT_MS = 1_000;
    const MAX_PRE_SIGNAL_WAIT_MS = 60_000;

    /**
     * 子プロセス stdin の終了競合で発生する EPIPE を、プロセス全体の uncaughtException にしない。
     * @param stdin: 子プロセス stdin
     * @param onError: エラーを記録する処理 (EPIPE も含む。throw してはいけない)
     */
    export const attachStdinErrorHandler = (stdin: NodeJS.WritableStream, onError?: (error: Error) => void): void => {
        stdin.on('error', error => {
            const writableError = error as WritableError;
            onError?.(error);
            if (writableError.code === 'EPIPE') return;
        });
    };

    /** POSIX shell pipeline の子は独立 process group に属する。 */
    export const trackProcessGroup = (child: ChildProcess): void => {
        if (process.platform !== 'win32') processGroups.add(child);
    };

    /**
     * セットしたプロセスを前処理をしてから殺す
     * @param child: ChildProcess
     * @param wait: number default 500
     */
    export const kill = (child: ChildProcess, wait = 500, exitWait = 0): Promise<void> => {
        return new Promise<void>((resolve: () => void, reject: (err: Error) => void) => {
            try {
                const groupKillEnabled = processGroups.has(child) && process.platform !== 'win32';
                const hasExited = (): boolean =>
                    (child.exitCode !== null && typeof child.exitCode !== 'undefined') ||
                    (child.signalCode !== null && typeof child.signalCode !== 'undefined');
                const processGroupExists = (): boolean => {
                    if (!groupKillEnabled || child.pid === undefined) return !hasExited();
                    try {
                        process.kill(-child.pid, 0);
                        return true;
                    } catch (error) {
                        if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
                        if ((error as NodeJS.ErrnoException).code === 'EPERM') return true;
                        throw error;
                    }
                };
                const targetExists = (): boolean => (groupKillEnabled ? processGroupExists() : !hasExited());
                if (targetExists() === false) {
                    resolve();
                    return;
                }

                let settled = false;
                let timer: ReturnType<typeof setTimeout> | null = null;
                let lastSignalError: Error | null = null;
                const finish = (): void => {
                    if (settled === true) return;
                    settled = true;
                    if (timer !== null) clearTimeout(timer);
                    child.removeListener('exit', onExit);
                    resolve();
                };
                const fail = (error: Error): void => {
                    if (settled === true) return;
                    settled = true;
                    if (timer !== null) clearTimeout(timer);
                    child.removeListener('exit', onExit);
                    reject(error);
                };
                const onExit = (): void => {
                    if (targetExists() === false) finish();
                };
                child.once('exit', onExit);
                try {
                    if (child.stdin !== null) {
                        child.stdin.end();
                    }
                    if (child.stdout !== null) {
                        child.stdout.unpipe();
                        child.stdout.destroy();
                        child.stdout.removeAllListeners('data');
                    }
                    if (child.stderr !== null) {
                        child.stderr.unpipe();
                        child.stderr.destroy();
                        child.stderr.removeAllListeners('data');
                    }
                } catch (error) {
                    fail(error instanceof Error ? error : new Error(String(error)));
                    return;
                }

                const sendSignal = (signal: NodeJS.Signals, nextWait: number, next: () => void): void => {
                    if (settled === true) return;
                    try {
                        if (groupKillEnabled && child.pid !== undefined) process.kill(-child.pid, signal);
                        else child.kill(signal);
                    } catch (error) {
                        const errnoError = error as NodeJS.ErrnoException;
                        if (errnoError.code === 'ESRCH') {
                            if (targetExists() === false) finish();
                            else {
                                lastSignalError = errnoError;
                                timer = setTimeout(next, nextWait);
                            }
                            return;
                        }
                        lastSignalError = errnoError;
                    }
                    if (targetExists() === false) {
                        finish();
                        return;
                    }
                    timer = setTimeout(next, nextWait);
                };

                const sendSigKill = (): void => {
                    sendSignal('SIGKILL', SIGKILL_EXIT_WAIT_MS, () => {
                        if (targetExists() === false) {
                            finish();
                            return;
                        }
                        fail(lastSignalError ?? new Error('ChildProcessTerminationTimeout'));
                    });
                };
                const sendSigTerm = (): void => sendSignal('SIGTERM', SIGTERM_EXIT_WAIT_MS, sendSigKill);
                const sendSigInt = (): void => sendSignal('SIGINT', SIGINT_EXIT_WAIT_MS, sendSigTerm);

                const requestedWait = Math.max(0, wait) + Math.max(0, exitWait);
                if (settled === false) {
                    timer = setTimeout(sendSigInt, Math.min(requestedWait, MAX_PRE_SIGNAL_WAIT_MS));
                }
            } catch (err: any) {
                reject(err);
            }
        });
    };

    export interface Cmds {
        bin: string;
        args: string[];
    }

    export const ROOT_PATH = path.join(__dirname, '..', '..').replace(new RegExp(`\\${path.sep}$`), '');

    /**
     * 直接 spawn に渡す引数の外側引用符を取り除く。
     *
     * cmd はシェル経由と直接 spawn の両方で使われるため、設定例では
     * `?` などを守る引用符を残す。直接 spawn ではシェルが引用符を解釈しないので、
     * ffmpeg へ渡す前にここで外す。
     * @param arg: string
     * @return string
     */
    const stripOuterQuotes = (arg: string): string => {
        if (arg.length >= 2) {
            const first = arg[0];
            const last = arg[arg.length - 1];
            if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
                return arg.slice(1, -1);
            }
        }

        return arg;
    };

    /** コマンドラインを引用符内の空白を保ったまま分割する。 */
    const splitCommandLine = (cmd: string): string[] => {
        const result: string[] = [];
        let current = '';
        let quote: '"' | "'" | null = null;

        const push = (): void => {
            if (current.length > 0) result.push(current);
            current = '';
        };

        for (const char of cmd) {
            if (quote !== null) {
                current += char;
                if (char === quote) quote = null;
            } else if (char === '"' || char === "'") {
                current += char;
                quote = char;
            } else if (/\s/u.test(char)) {
                push();
            } else {
                current += char;
            }
        }
        push();

        return result;
    };

    /**
     * 渡された cmd 文字列を bin と args に分離する
     * @param cmd: string
     * @return ProcessUtil.Cmds
     */
    export const parseCmdStr = (cmd: string): ProcessUtil.Cmds => {
        let args = splitCommandLine(cmd);
        const first = args.shift();
        if (typeof first === 'undefined') {
            throw new Error('CmdParseError');
        }
        let bin: string = stripOuterQuotes(first);

        // %NODE% の replace
        bin = bin.replace(/%NODE%/g, process.argv[0]);

        // Windows の process.execPath のように、引用符なしでも空白を含む実パスが渡ることがある。
        // 先頭 token が見つからない場合だけ後続 token を実行ファイル名へ戻して探す。
        let binFound = false;
        for (let end = 0; end <= args.length; end++) {
            const candidate: string = [bin, ...args.slice(0, end)].join(' ');
            try {
                if (fs.statSync(candidate).isFile()) {
                    bin = candidate;
                    args = args.slice(end);
                    binFound = true;
                    break;
                }
            } catch (_error) {
                // 次の token までを実行ファイル名として試す
            }
        }
        if (binFound === false) throw new Error('CmdBinIsNotFound');

        args = args
            .map(arg => {
                // シェルを介さない spawn では引用符も引数の一部になるため除去
                return stripOuterQuotes(arg);
            })
            .map(arg => {
                // 引数内の %ROOT% を置換
                return arg.replace(/%ROOT%/g, ROOT_PATH);
            })
            .map(arg => {
                // 引数内の %SPACE% を半角スペースに置換
                return arg.replace(/%SPACE%/g, ' ');
            });

        return {
            bin: bin,
            args: args.filter(arg => {
                return arg.length > 0;
            }),
        };
    };

    /**
     * シェル (cmd.exe / /bin/sh) 経由で実行するコマンドへ埋め込む値を引用符で囲む。
     *
     * 録画ファイルのパスには空白・括弧・`&` などシェルの区切り文字がそのまま入るため
     * (例: `202608151635_アニメ 魔入りました!入間くん4(18)…_NHKEテレ1福島.hevc.ts`)、
     * 引用符無しで埋め込むと**コマンドが途中で切れて起動に失敗する**
     * @param value: string
     * @return string
     */
    export const quoteShellArg = (value: string): string => {
        if (process.platform === 'win32') {
            // Windows のファイル名に `"` は使えないため、そのまま囲うだけでよい
            return `"${value}"`;
        }

        // sh では `"` 内でも `$` / バッククォート / `\` が解釈されるためシングルクォートで囲む
        return `'${value.replace(/'/g, `'\\''`)}'`;
    };

    /**
     * シェル経由で実行するコマンド文字列のプレースホルダを、引用符で囲んだ値へ置換する。
     * 既に config.yml 側で `"%INPUT%"` のように引用符で囲まれている箇所は
     * 二重に囲わないよう値だけを差し込む
     * @param cmd: string
     * @param placeholder: string 置換対象 (例: '%INPUT%')
     * @param value: string
     * @return string
     */
    export const replaceShellPlaceholder = (cmd: string, placeholder: string, value: string): string => {
        let result = '';
        let index = 0;

        for (;;) {
            const found = cmd.indexOf(placeholder, index);
            if (found < 0) {
                result += cmd.slice(index);
                break;
            }

            const prev = cmd[found - 1];
            const next = cmd[found + placeholder.length];
            const isQuoted = (prev === '"' && next === '"') || (prev === "'" && next === "'");

            result += cmd.slice(index, found) + (isQuoted === true ? value : quoteShellArg(value));
            index = found + placeholder.length;
        }

        return result;
    };

    /**
     * コマンドにシェルパイプが含まれるか判定する。
     *
     * ffmpeg の pan フィルタなど、引用符内の `|` はシェルパイプではない。
     * 単純な `cmd.includes('|')` では音声フィルタをパイプラインと誤判定し、
     * ffmpeg の入力が 0 バイトになるため、引用符の外側だけを調べる。
     * @param cmd: string
     * @return boolean
     */
    export const hasShellPipeline = (cmd: string): boolean => {
        let quote: '"' | "'" | null = null;
        let escaped = false;

        for (const char of cmd) {
            if (escaped === true) {
                escaped = false;
                continue;
            }

            if (quote !== null) {
                if (char === '\\' && quote === '"') {
                    escaped = true;
                } else if (char === quote) {
                    quote = null;
                }
                continue;
            }

            if (char === '"' || char === "'") {
                quote = char;
            } else if (char === '|') {
                return true;
            }
        }

        return false;
    };

    /**
     * cmd.exe のパイプラインで実行できる形に、各段の実行ファイルの区切りを直す。
     *
     * パイプの段は `C:/tools/ffmpeg.exe` のような引用符なしのパスを `C:` というコマンドと解釈して
     * 起動に失敗する (単独で実行する場合は通る)。引用符で囲まれた実行ファイルと引数は変えない。
     * @param cmd: string
     * @return string
     */
    export const normalizeCmdPipelineExecutables = (cmd: string): string => {
        const chars = [...cmd];
        let quoted = false;
        let inExecutable = false;
        let stageStart = true;

        for (let i = 0; i < chars.length; i++) {
            const char = chars[i];
            if (stageStart === true && /\s/u.test(char) === false) {
                stageStart = false;
                inExecutable = char !== '"';
            }
            if (char === '"') {
                quoted = !quoted;
            } else if (quoted === false && char === '|') {
                stageStart = true;
                inExecutable = false;
            } else if (quoted === false && /[\s<>&]/u.test(char) === true) {
                inExecutable = false;
            } else if (inExecutable === true && char === '/') {
                chars[i] = '\\';
            }
        }

        return chars.join('');
    };

    /**
     * プロセスが終了しているか
     * @param child ChildProcess
     * @return boolean 終了していれば true を返す
     */
    export const isExited = (child: ChildProcess): boolean => {
        return child.exitCode !== null;
    };
}

export default ProcessUtil;
