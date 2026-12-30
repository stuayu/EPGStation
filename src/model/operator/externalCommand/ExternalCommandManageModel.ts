import { spawn, SpawnOptions } from 'child_process';
import { withLocalRecordingReference } from '../storage/LocalRecordingReference';
import { inject, injectable } from 'inversify';
import * as path from 'path';
import Recorded from '../../../db/entities/Recorded';
import Reserve from '../../../db/entities/Reserve';
import ProcessUtil from '../../../util/ProcessUtil';
import IVideoUtil from '../../api/video/IVideoUtil';
import IChannelDB from '../../db/IChannelDB';
import IRecordedDB from '../../db/IRecordedDB';
import { OperatorFinishEncodeInfo } from '../../event/IOperatorEncodeEvent';
import { IReserveUpdateValues } from '../../event/IReserveEvent';
import IConfigFile from '../../IConfigFile';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import { IPromiseQueue } from '../../IPromiseQueue';
import IExternalCommandManageModel from './IExternalCommandManageModel';

export function recordingCommandIdentityEnv(
    reserveId: number | null | undefined,
    ruleId: number | null | undefined,
): {
    RESERVEID: string;
    RULEID: string;
} {
    return {
        RESERVEID: reserveId == null ? '' : String(reserveId),
        RULEID: ruleId == null ? '' : String(ruleId),
    };
}

export function resolveRecordingFinishCommand(
    finishCommandName: string | null | undefined,
    commands: IConfigFile['recordingFinishCommands'],
    defaultCommand: string | undefined,
): { command: string | undefined; isUnknownName: boolean } {
    if (finishCommandName == null) {
        return { command: defaultCommand, isUnknownName: false };
    }

    const selected = commands?.find(command => command.name === finishCommandName);
    return selected === undefined
        ? { command: defaultCommand, isUnknownName: true }
        : { command: selected.cmd, isUnknownName: false };
}

@injectable()
export default class ExternalCommandManageModel implements IExternalCommandManageModel {
    private log: ILogger;
    private config: IConfigFile;
    private queue: IPromiseQueue;
    private channelDB: IChannelDB;
    private recordedDB: IRecordedDB;
    private videoUtil: IVideoUtil;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IPromiseQueue') queue: IPromiseQueue,
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('IVideoUtil') videoUtil: IVideoUtil,
    ) {
        this.log = logger.getLogger();
        this.config = configuration.getConfig();
        this.queue = queue;
        this.channelDB = channelDB;
        this.recordedDB = recordedDB;
        this.videoUtil = videoUtil;
    }

    /**
     * 予約情報更新時のコマンド実行を queue に追加する
     * @param diff: IReserveUpdateValues
     */
    public addUpdateReseves(diff: IReserveUpdateValues): void {
        if (
            typeof diff.insert !== 'undefined' &&
            diff.insert.length > 0 &&
            typeof this.config.reserveNewAddtionCommand !== 'undefined'
        ) {
            for (const r of diff.insert) {
                this.addReserve(this.config.reserveNewAddtionCommand, r);
            }
        }

        if (
            typeof diff.update !== 'undefined' &&
            diff.update.length > 0 &&
            typeof this.config.reserveUpdateCommand !== 'undefined'
        ) {
            for (const r of diff.update) {
                this.addReserve(this.config.reserveUpdateCommand, r);
            }
        }

        if (
            typeof diff.delete !== 'undefined' &&
            diff.delete.length > 0 &&
            typeof this.config.reservedeletedCommand !== 'undefined'
        ) {
            for (const r of diff.delete) {
                this.addReserve(this.config.reservedeletedCommand, r);
            }
        }
    }

    /**
     * 録画準備開始時のコマンド実行を queue に追加する
     * @param reserve: Reserve
     */
    public addRecordingPrepStartCmd(reserve: Reserve): void {
        if (typeof this.config.recordingPreStartCommand === 'undefined') {
            return;
        }

        this.addReserve(this.config.recordingPreStartCommand, reserve);
    }

    /**
     * 録画準備失敗時のコマンド実行を queue に追加する
     * @param reserve: Reserve
     */
    public addRecordingPrepRecFailedCmd(reserve: Reserve): void {
        if (typeof this.config.recordingPrepRecFailedCommand === 'undefined') {
            return;
        }

        this.addReserve(this.config.recordingPrepRecFailedCommand, reserve);
    }

    /**
     * 録画開始時のコマンド実行を queue に追加する
     * @param recorded: Recorded
     */
    public addRecordingStartCmd(recorded: Recorded): void {
        if (typeof this.config.recordingStartCommand === 'undefined') {
            return;
        }

        this.addRecorded(this.config.recordingStartCommand, recorded);
    }

    /**
     * 録画終了時のコマンド実行を queue に追加する
     * @param recorded: Recorded
     */
    public addRecordingFinishCmd(recorded: Recorded, finishCommandName: string | null = null): void {
        this.enqueueReferenced(recorded.id, async () => {
            try {
                const resolved = resolveRecordingFinishCommand(
                    finishCommandName,
                    this.config.recordingFinishCommands,
                    this.config.recordingFinishCommand,
                );
                if (resolved.isUnknownName === true) {
                    this.log.system.warn(
                        `recording finish command name is not registered: ${finishCommandName}. Using recordingFinishCommand.`,
                    );
                }
                if (typeof resolved.command !== 'undefined') {
                    await this.createRecordedCmd(resolved.command, recorded);
                }
            } catch (err) {
                this.log.system.error(`execute recording finish command error: recordedId=${recorded.id}`);
                this.log.system.error(err);
            }
        });
    }

    /**
     * 録画中にエラー発生時のコマンド実行を queue に追加する
     * @param recorded: Recorded
     */
    public addRecordingFailedCmd(recorded: Recorded): void {
        if (typeof this.config.recordingFailedCommand === 'undefined') {
            return;
        }

        this.addRecorded(this.config.recordingFailedCommand, recorded);
    }

    /**
     * エンコードのコマンド実行を queue に追加する
     * @param info: OperatorFinishEncodeInfo
     */
    public addEncodingFinishCmd(info: OperatorFinishEncodeInfo): void {
        this.log.system.info(`encodingFinishCommand: ${this.config.encodingFinishCommand}`);
        if (typeof this.config.encodingFinishCommand === 'undefined') {
            return;
        }

        this.addFinishEncode(this.config.encodingFinishCommand, info);
    }

    /**
     * 外部コマンド実行を queue に追加する
     * @param cmd: string コマンド
     * @param reserve: Reserve
     */
    private addReserve(cmd: string, reserve: Reserve): void {
        this.enqueueReferenced(null, () => {
            return this.createReserveCmd(cmd, reserve).catch(err => {
                this.log.system.error(`execute cmd error: ${cmd}`);
                this.log.system.error(err);
            });
        });
    }

    /**
     * 外部コマンド実行を queue に追加する
     * @param cmd: string コマンド
     * @param reserve: Recorded
     */
    private addRecorded(cmd: string, reserve: Recorded): void {
        this.enqueueReferenced(reserve.id, () => {
            return this.createRecordedCmd(cmd, reserve).catch(err => {
                this.log.system.error(`execute cmd error: ${cmd}`);
                this.log.system.error(err);
            });
        });
    }

    /**
     * 外部コマンド実行を queue に追加する
     * @param cmd: string コマンド
     * @param info OperatorFinishEncodeInfo
     */
    private addFinishEncode(cmd: string, info: OperatorFinishEncodeInfo): void {
        this.enqueueReferenced(info.recordedId, () => {
            return this.createFinishEncodeCmd(cmd, info).catch(err => {
                this.log.system.error(`execute cmd error: ${cmd}`);
                this.log.system.error(err);
            });
        });
    }

    /**
     * 外部コマンドを実行する
     * @param cmd: string
     * @param reserve: Reserve
     */
    private enqueueReferenced(recordedId: number | null, job: () => Promise<void>): void {
        // queue待ちの間も電源・削除抑止。処理が拒否された場合は実行せず明示ログ。
        void withLocalRecordingReference(recordedId, () => this.queue.add(job), { advisory: true }).catch(err => {
            this.log.system.error(`external command queue rejected: recordedId=${recordedId}: ${String(err)}`);
        });
    }

    private async createReserveCmd(cmd: string, reserve: Reserve): Promise<void> {
        this.log.system.info(`execute cmd: ${cmd}`);

        const cmds = ProcessUtil.parseCmdStr(cmd);

        const channel = await this.channelDB.findId(reserve.channelId);

        await this.runCommand(cmd, cmds, {
            stdio: 'ignore',
            env: {
                PATH: process.env['PATH'],
                ...recordingCommandIdentityEnv(reserve.id, reserve.ruleId),
                PROGRAMID: reserve.programId,
                CHANNELTYPE: reserve.channelType,
                CHANNELID: reserve.channelId,
                CHANNELNAME: channel === null ? null : channel.name,
                HALF_WIDTH_CHANNELNAME: channel === null ? null : channel.halfWidthName,
                STARTAT: reserve.startAt,
                ENDAT: reserve.endAt,
                DURATION: reserve.endAt - reserve.startAt,
                NAME: reserve.name,
                HALF_WIDTH_NAME: reserve.halfWidthName,
                DESCRIPTION: reserve.description,
                HALF_WIDTH_DESCRIPTION: reserve.halfWidthDescription,
                EXTENDED: reserve.extended,
                HALF_WIDTH_EXTENDED: reserve.halfWidthExtended,
            },
        });
    }

    /**
     * 外部コマンドを実行する
     * @param cmd: string
     * @param recorded: Recorded
     */
    private async createRecordedCmd(cmd: string, recorded: Recorded): Promise<void> {
        return withLocalRecordingReference(
            recorded.id,
            async () => {
                this.log.system.info(`execute cmd: ${cmd}`);

                if (recorded.endReason === 'storage-segmented') return;
                const cmds = ProcessUtil.parseCmdStr(cmd);

                const channel = await this.channelDB.findId(recorded.channelId);

                await this.runCommand(cmd, cmds, {
                    stdio: 'ignore',
                    env: {
                        PATH: process.env['PATH'],
                        RECORDEDID: recorded.id,
                        ...recordingCommandIdentityEnv(recorded.reserveId, recorded.ruleId),
                        PROGRAMID: recorded.programId,
                        CHANNELTYPE: channel === null ? null : channel.channelType,
                        CHANNELID: recorded.channelId,
                        CHANNELNAME: channel === null ? null : channel.name,
                        HALF_WIDTH_CHANNELNAME: channel === null ? null : channel.halfWidthName,
                        STARTAT: recorded.startAt,
                        ENDAT: recorded.endAt,
                        DURATION: recorded.endAt - recorded.startAt,
                        RECORDING_STATUS: recorded.recordingStatus ?? 'completed',
                        END_REASON: recorded.endReason ?? null,
                        TRANSPORT_GAP_CNT: String(
                            (recorded as Recorded & { transportGapCount?: number }).transportGapCount ?? 0,
                        ),
                        NAME: recorded.name,
                        HALF_WIDTH_NAME: recorded.halfWidthName,
                        DESCRIPTION: recorded.description,
                        HALF_WIDTH_DESCRIPTION: recorded.halfWidthDescription,
                        EXTENDED: recorded.extended,
                        HALF_WIDTH_EXTENDED: recorded.halfWidthExtended,
                        RECPATH:
                            typeof recorded.videoFiles === 'undefined' || recorded.videoFiles.length === 0
                                ? null
                                : await this.videoUtil.getFullFilePathFromId(recorded.videoFiles[0].id),
                        LOGPATH:
                            typeof recorded.dropLogFile === 'undefined' || recorded.dropLogFile === null
                                ? null
                                : path.join(this.config.dropLog, recorded.dropLogFile.filePath),
                        ERROR_CNT: recorded.dropLogFile?.errorCnt.toString(10) || null,
                        DROP_CNT: recorded.dropLogFile?.dropCnt.toString(10) || null,
                        SCRAMBLING_CNT: recorded.dropLogFile?.scramblingCnt.toString(10) || null,
                    },
                });
            },
            { advisory: true },
        );
    }

    /**
     * 外部コマンドを実行する
     * @param cmd string
     * @param info OperatorFinishEncodeInfo
     */
    private async createFinishEncodeCmd(cmd: string, info: OperatorFinishEncodeInfo): Promise<void> {
        return withLocalRecordingReference(
            info.recordedId,
            async () => {
                this.log.system.info(`execute cmd: ${cmd}`);

                const cmds = ProcessUtil.parseCmdStr(cmd);

                // 番組情報を取得する
                const recorded = await this.recordedDB.findId(info.recordedId);
                if (recorded === null) {
                    throw new Error('RecordedIsNotFound');
                }

                if (recorded.endReason === 'storage-segmented') return;

                // 局を取得する
                const channel = await this.channelDB.findId(recorded.channelId);
                if (channel === null) {
                    throw new Error('ChannelIsNotFound');
                }

                await this.runCommand(cmd, cmds, {
                    stdio: 'ignore',
                    env: {
                        PATH: process.env['PATH'],
                        RECORDEDID: info.recordedId,
                        ...recordingCommandIdentityEnv(recorded.reserveId, recorded.ruleId),
                        VIDEOFILEID: info.videoFileId === null ? '' : info.videoFileId,
                        OUTPUTPATH:
                            info.videoFileId === null
                                ? null
                                : await this.videoUtil.getFullFilePathFromId(info.videoFileId),
                        MODE: info.mode,
                        NAME: recorded.name,
                        HALF_WIDTH_NAME: recorded.halfWidthName,
                        DESCRIPTION: recorded.description || '',
                        HALF_WIDTH_DESCRIPTION: recorded.halfWidthDescription || '',
                        EXTENDED: recorded.extended || '',
                        HALF_WIDTH_EXTENDED: recorded.halfWidthExtended || '',
                        CHANNELID: typeof recorded.channelId === 'number' ? recorded.channelId.toString(10) : '',
                        CHANNELNAME: typeof channel.name === 'string' ? channel.name : '',
                        HALF_WIDTH_CHANNELNAME: typeof channel.halfWidthName === 'string' ? channel.halfWidthName : '',
                    },
                });
            },
            { advisory: true },
        );
    }
    /** spawn/error/closeを1回だけ処理。タイムアウト後もcloseが確認されるまで参照を解放しない。 */
    private async runCommand(
        cmd: string,
        parsed: ReturnType<typeof ProcessUtil.parseCmdStr>,
        options: Omit<SpawnOptions, 'env'> & { env: Record<string, unknown> },
    ): Promise<void> {
        const configured = this.config.recording?.externalCommandTimeoutSec;
        // 未設定は無期限 (従来どおり)
        const timeoutMs =
            typeof configured === 'number' && Number.isFinite(configured)
                ? Math.max(10, Math.min(86400, Math.round(configured))) * 1000
                : null;
        await new Promise<void>((resolve, reject) => {
            const env = Object.fromEntries(
                Object.entries(options.env)
                    .filter(([, v]) => v !== undefined)
                    .map(([k, v]) => [k, String(v)]),
            );
            const child = spawn(parsed.bin, parsed.args, { ...options, env });
            let killTimer: NodeJS.Timeout | undefined;
            let timedOut = false;
            let failure: Error | null = null;
            child.on('error', err => {
                failure = err;
            });
            const expire = (): void => {
                timedOut = true;
                try {
                    child.kill('SIGTERM');
                } catch {
                    /* close確認まで保持 */
                }
                killTimer = setTimeout(() => {
                    try {
                        child.kill('SIGKILL');
                    } catch {
                        /* close確認まで保持 */
                    }
                }, 5000);
            };
            const timer = timeoutMs === null ? undefined : setTimeout(expire, timeoutMs);
            child.once('close', (code, signal) => {
                clearTimeout(timer);
                if (killTimer !== undefined) clearTimeout(killTimer);
                if (failure !== null) reject(failure);
                else if (timedOut) reject(new Error('ExternalCommandTimeout'));
                else if (code !== 0) reject(new Error(`ExternalCommandExit: ${code ?? signal}`));
                else {
                    this.log.system.info(`finish: ${cmd}`);
                    resolve();
                }
            });
        });
    }
}
