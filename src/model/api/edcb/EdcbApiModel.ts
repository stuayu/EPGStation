import { inject, injectable } from 'inversify';
import * as fs from 'fs';
import * as path from 'path';
import * as apid from '../../../../api';
import DropLogFile from '../../../db/entities/DropLogFile';
import { EdcbRecInfo } from '../../../util/EdcbXml';
import {
    ChannelKey,
    ExistingReserve,
    RecordedFileKey,
    getFileNameBasename,
    matchRecInfosByFileName,
    planReserveImport,
} from '../../../util/EdcbMatcher';
import FileUtil from '../../../util/FileUtil';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IChannelDB from '../../db/IChannelDB';
import IDropLogFileDB from '../../db/IDropLogFileDB';
import IProgramDB from '../../db/IProgramDB';
import IRecordedDB from '../../db/IRecordedDB';
import IReserveDB from '../../db/IReserveDB';
import IReserveApiModel from '../reserve/IReserveApiModel';
import IEdcbClient from './IEdcbClient';
import IEdcbApiModel from './IEdcbApiModel';
import { EDCB_IMPORT_NOT_ALLOWED } from './EdcbApiErrors';

/**
 * EDCB 連携のドロップログファイル名。保存先は既存のドロップログ出力先
 * (config.dropLog) で、RecorderModel と同じく DB にはベースネームだけが入る
 * @param recordedId: number 録画 ID
 * @return string ファイル名
 */
function buildEdcbDropLogFileName(recordedId: number): string {
    return `edcb-${recordedId}.log`;
}

/**
 * unix ミリ秒を日本時間 (UTC+9 固定) の日時文字列へ変換する。
 * Date.getUTC* を使うため実行環境のタイムゾーンに依存しない
 * @param millis: number unix ミリ秒
 * @return string 例: 2026-12-01 20:00:00 JST
 */
function formatJstDateTime(millis: number): string {
    const date = new Date(millis + 9 * 3600 * 1000);
    const pad = (value: number): string => String(value).padStart(2, '0');

    return (
        `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
        `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} JST`
    );
}

/**
 * EDCB の録画情報を記したドロップログ本文を作る。短い行列表記で、
 * 後から人が読んで EDCB 側の値を確認できるようにする
 * @param recordedId: number 対応づけた録画 ID
 * @param info: EdcbRecInfo EDCB 側録画情報
 * @return string ファイル本文
 */
function buildEdcbDropLogText(recordedId: number, info: EdcbRecInfo): string {
    const lines = [
        'EDCB 録画情報 (EDCB 連携のドロップログ同期による)',
        `edcbRecInfoId: ${info.id}`,
        `recordedId: ${recordedId}`,
        `title: ${info.title}`,
        `filePath: ${info.filePath}`,
        `startAt: ${formatJstDateTime(info.startAt)}`,
        `endAt: ${formatJstDateTime(info.endAt)}`,
        `networkId: ${info.networkId}`,
        `transportStreamId: ${info.transportStreamId}`,
        `serviceId: ${info.serviceId}`,
        `eventId: ${info.eventId === null ? '' : info.eventId}`,
        `drops: ${info.drops}`,
        `scrambles: ${info.scrambles}`,
        `recStatus: ${info.recStatus}`,
        `comment: ${info.comment}`,
    ];

    return `${lines.join('\n')}\n`;
}

/** planReserveImport の 1 件分 */
const PROGRAM_START_TOLERANCE_MS = 5 * 60 * 1000;

type ReservePlanItem = ReturnType<typeof planReserveImport>[number];

/** 対応づけ結果と、その録画エンティティ (保存時の dropLogFileId 判定に使う) */
interface DropMatch {
    info: EdcbRecInfo;
    recordedId: number;
    recorded: RecordedFileKey & { dropLogFileId: number | null };
}

@injectable()
export default class EdcbApiModel implements IEdcbApiModel {
    private configuration: IConfiguration;
    private edcbClient: IEdcbClient;
    private channelDB: IChannelDB;
    private reserveDB: IReserveDB;
    private programDB: IProgramDB;
    private recordedDB: IRecordedDB;
    private dropLogFileDB: IDropLogFileDB;
    private reserveApiModel: IReserveApiModel;
    private readonly log: ILogger;
    // 書き込みを直列化する (同時実行による二重登録を防ぐ)
    private writeQueue: Promise<unknown> = Promise.resolve();

    constructor(
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IEdcbClient') edcbClient: IEdcbClient,
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IReserveDB') reserveDB: IReserveDB,
        @inject('IProgramDB') programDB: IProgramDB,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('IDropLogFileDB') dropLogFileDB: IDropLogFileDB,
        @inject('IReserveApiModel') reserveApiModel: IReserveApiModel,
        @inject('ILoggerModel') logger: ILoggerModel,
    ) {
        this.configuration = configuration;
        this.edcbClient = edcbClient;
        this.channelDB = channelDB;
        this.reserveDB = reserveDB;
        this.programDB = programDB;
        this.recordedDB = recordedDB;
        this.dropLogFileDB = dropLogFileDB;
        this.reserveApiModel = reserveApiModel;
        this.log = logger.getLogger();
    }

    /**
     * EDCB 連携の実効状態を返す。設定は実行のたびに読み直す
     * (config はホットリロードされるため)。edcb.url が未設定でも
     * configured: false として正常に返す
     * @return Promise<apid.EdcbStatus>
     */
    public async getStatus(): Promise<apid.EdcbStatus> {
        const edcb = this.configuration.getConfig().edcb;
        const url = edcb?.url;

        return {
            // EdcbClient の解決と同じく、空文字と空白のみは未設定とみなす
            configured: typeof url === 'string' && url.trim() !== '',
            showReserves: edcb?.showReserves === true,
            allowImport: edcb?.allowImport === true,
            // 予約制御は allowControl が false でなく (既定 true) かつ ctrlUrl が非空のときだけ許可する
            allowControl:
                edcb?.allowControl !== false && typeof edcb?.ctrlUrl === 'string' && edcb.ctrlUrl.trim() !== '',
        };
    }

    /**
     * EDCB の予約と EPGStation の局・既存予約から取り込み計画を立てる。
     * 実行のたびに取得し直すため、呼び出しごとに最新状態で計画できる
     * @return Promise<ReservePlanItem[]>
     */
    private async buildReservePlan(): Promise<ReservePlanItem[]> {
        const reserves = await this.edcbClient.getReserveInfos();

        const channels = await this.channelDB.findAll();
        const channelKeys: ChannelKey[] = channels.map(channel => ({
            id: channel.id,
            networkId: channel.networkId,
            serviceId: channel.serviceId,
        }));

        const [existingReserves] = await this.reserveDB.findAll({ isHalfWidth: true });
        const existing: ExistingReserve[] = existingReserves.map(reserve => ({
            channelId: reserve.channelId,
            startAt: reserve.startAt,
            endAt: reserve.endAt,
        }));

        return planReserveImport(reserves, channelKeys, existing, Date.now());
    }

    /**
     * EDCB の予約取り込み計画を返す。DB は変更しない
     * @return Promise<apid.EdcbReserves>
     */
    public async getReserves(): Promise<apid.EdcbReserves> {
        const plan = await this.buildReservePlan();

        return {
            reserves: plan.map(item => ({
                reserveId: item.reserve.id,
                title: item.reserve.title,
                startAt: item.reserve.startAt,
                endAt: item.reserve.endAt,
                channelId: item.channelId,
                status: item.status,
            })),
        };
    }

    /**
     * 手動予約 1 件分を組み立てて既存の手動予約追加 (ReserveApiModel → IPC) で登録する。
     * eventId があり同じ局の番組が DB にあれば programId 指定、なければ時刻指定予約。
     * EDCB のマージンが null でなければ秒をそのまま引き継ぐ (予約オプションの
     * startMarginSec / endMarginSec も秒)。priority などは EPGStation の既定に委ねる
     * @param item: ReservePlanItem importable 確定の計画 1 件
     * @return Promise<apid.AddedReserve>
     */
    private async addReserve(item: ReservePlanItem): Promise<apid.AddedReserve> {
        const reserve = item.reserve;
        const option: apid.ManualReserveOption = {
            allowEndLack: true,
        };
        if (reserve.startMarginSec !== null) {
            option.startMarginSec = reserve.startMarginSec;
        }
        if (reserve.endMarginSec !== null) {
            option.endMarginSec = reserve.endMarginSec;
        }

        let programId: number | null = null;
        if (reserve.eventId !== null && item.channelId !== null) {
            const program = await this.programDB.findEventRelayProgram(
                reserve.networkId,
                reserve.serviceId,
                reserve.eventId,
            );
            // イベント ID は使い回されるため、開始時刻も合う番組だけを採用する
            if (program !== null && Math.abs(program.startAt - reserve.startAt) <= PROGRAM_START_TOLERANCE_MS) {
                programId = program.id;
            }
        }

        if (programId !== null) {
            option.programId = programId;
        } else {
            // importable なら channelId は必ず引けている
            option.timeSpecifiedOption = {
                name: reserve.title,
                channelId: item.channelId as number,
                startAt: reserve.startAt,
                endAt: reserve.endAt,
            };
        }

        return this.reserveApiModel.add(option);
    }

    /**
     * 指定した EDCB 予約 ID を実行時に取得し直して計画を再計算し、
     * importable のものだけを手動予約として登録する。1 件の失敗で残りを止めず、
     * ID ごとに成否と理由を返す。同じ ID の重複指定は 1 回だけ処理する
     * @param ids: number[] EDCB 側予約 ID
     * @return Promise<apid.EdcbReserveImportResult>
     */
    private serialize<T>(task: () => Promise<T>): Promise<T> {
        const result = this.writeQueue.then(task);
        this.writeQueue = result.catch(() => undefined);

        return result;
    }

    public importReserves(ids: number[]): Promise<apid.EdcbReserveImportResult> {
        return this.serialize(() => this.importReservesOnce(ids, false));
    }

    /**
     * 予約の引き継ぎ用の取り込み。allowImport の許可なしで取り込む (呼び出し側が EDCB の予約を無効にして二重録画を避ける
     * 前提のため)。API からは直接呼べない。引き継ぎ (EdcbTakeoverModel) だけが使う
     * @param ids: number[]
     * @return Promise<apid.EdcbReserveImportResult>
     */
    public takeoverImport(ids: number[]): Promise<apid.EdcbReserveImportResult> {
        return this.serialize(() => this.importReservesOnce(ids, true));
    }

    private async importReservesOnce(ids: number[], skipImportGate: boolean): Promise<apid.EdcbReserveImportResult> {
        // allowImport が true でない限り取り込みは拒否する (何も書かずに専用エラーで拒否)。
        // 既存ツールが EDCB の録画完了時にファイルを登録しているため、予約を取り込むと
        // 同じ番組が二重録画になる。引き継ぎ用として明示的に有効化した場合のみ許可する
        if (skipImportGate === false && this.configuration.getConfig().edcb?.allowImport !== true) {
            throw new Error(EDCB_IMPORT_NOT_ALLOWED);
        }

        const plan = await this.buildReservePlan();
        const planById = new Map<number, ReservePlanItem>();
        for (const item of plan) {
            planById.set(item.reserve.id, item);
        }

        const results: apid.EdcbReserveImportResultItem[] = [];
        const seen = new Set<number>();
        for (const id of ids) {
            if (seen.has(id) === true) {
                continue;
            }
            seen.add(id);

            const item = planById.get(id);
            if (item === undefined) {
                results.push({ reserveId: id, imported: false, reason: 'NotFound' });
                continue;
            }
            if (item.status !== 'importable') {
                results.push({ reserveId: id, imported: false, reason: item.status });
                continue;
            }

            try {
                const added = await this.addReserve(item);
                results.push({ reserveId: id, imported: true, addedReserveId: added.reserveId });
            } catch (err: unknown) {
                const message = err instanceof Error ? err.message : String(err);
                this.log.system.error(`edcb reserve import failed: reserveId=${id} ${message}`);
                results.push({ reserveId: id, imported: false, reason: message });
            }
        }

        return { results };
    }

    /**
     * EDCB の録画情報と登録済み動画ファイルをファイル名で対応づける。
     * DB は変更しない
     * @return Promise<DropMatch[]>
     */
    private async buildDropMatches(): Promise<DropMatch[]> {
        const infos = await this.edcbClient.getRecInfos();

        const [recorded] = await this.recordedDB.findAll(
            { isHalfWidth: true },
            { isNeedVideoFiles: true, isNeedThumbnails: false, isNeedsDropLog: false, isNeedTags: false },
        );

        const keys: RecordedFileKey[] = [];
        for (const item of recorded) {
            for (const videoFile of item.videoFiles ?? []) {
                keys.push({ id: item.id, fileName: getFileNameBasename(videoFile.filePath) });
            }
        }

        const recordedById = new Map(recorded.map(item => [item.id, item]));

        return matchRecInfosByFileName(infos, keys).map(match => ({
            info: match.info,
            recordedId: match.recordedId,
            recorded: {
                id: match.recordedId,
                fileName: getFileNameBasename(match.info.filePath),
                dropLogFileId: recordedById.get(match.recordedId)?.dropLogFileId ?? null,
            },
        }));
    }

    /**
     * 対応づけ予定を返す。DB は変更しない
     * @return Promise<apid.EdcbDrops>
     */
    public async getDrops(): Promise<apid.EdcbDrops> {
        const matches = await this.buildDropMatches();

        return {
            drops: matches
                .filter(match => match.recorded.dropLogFileId === null)
                .map(match => ({
                    recordedId: match.recordedId,
                    title: match.info.title,
                    drops: match.info.drops,
                    scrambles: match.info.scrambles,
                    edcbRecInfoId: match.info.id,
                    fileName: match.recorded.fileName,
                })),
        };
    }

    /**
     * ドロップログの出力先ディレクトリを保証して返す (不存在なら作成)
     * @return Promise<string> ディレクトリパス
     */
    private async ensureDropLogDir(): Promise<string> {
        const dir = this.configuration.getConfig().dropLog;
        try {
            await FileUtil.access(dir, fs.constants.R_OK | fs.constants.W_OK);
        } catch (err: unknown) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === 'ENOENT') {
                await FileUtil.mkdir(dir);
            } else {
                throw err;
            }
        }

        return dir;
    }

    /**
     * 対応づけ 1 件をドロップログとして保存する。
     * config.dropLog に edcb-{recordedId}.log (EDCB 情報の短いテキスト) を作り、
     * DropLogFile (errorCnt=0, dropCnt=drops, scramblingCnt=scrambles) を挿入して
     * 録画の dropLogFileId に紐づける。途中で失敗したら作ったファイルと行を戻す
     * @param recordedId: number 録画 ID
     * @param info: EdcbRecInfo EDCB 側録画情報
     * @return Promise<apid.DropLogFileId> 作成したドロップログ ID
     */
    private async saveDropLogFile(recordedId: number, info: EdcbRecInfo): Promise<apid.DropLogFileId> {
        const dir = await this.ensureDropLogDir();
        const fileName = buildEdcbDropLogFileName(recordedId);
        const filePath = path.join(dir, fileName);

        await FileUtil.writeFile(filePath, buildEdcbDropLogText(recordedId, info));

        const dropLogFile = new DropLogFile();
        dropLogFile.errorCnt = 0;
        dropLogFile.dropCnt = info.drops;
        dropLogFile.scramblingCnt = info.scrambles;
        dropLogFile.filePath = fileName;

        let dropLogFileId: apid.DropLogFileId;
        try {
            dropLogFileId = await this.dropLogFileDB.insertOnce(dropLogFile);
        } catch (err: unknown) {
            await this.rollbackFile(filePath);
            throw err;
        }

        try {
            await this.recordedDB.updateDropLogFileId(recordedId, dropLogFileId);
        } catch (err: unknown) {
            await this.rollbackDropLogFile(dropLogFileId, filePath);
            throw err;
        }

        return dropLogFileId;
    }

    /**
     * 保存の失敗時に作ったファイルを消す。消せなくても元のエラーを隠さない
     * @param filePath: string 作成したファイルのフルパス
     * @return Promise<void>
     */
    private async rollbackFile(filePath: string): Promise<void> {
        try {
            await FileUtil.unlink(filePath);
        } catch (err: unknown) {
            this.log.system.error(
                `edcb drop log file rollback failed: ${filePath} ${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    /**
     * 保存の失敗時に作ったドロップログ行とファイルを戻す。戻せなくても元のエラーを隠さない
     * @param dropLogFileId: number 挿入したドロップログ ID
     * @param filePath: string 作成したファイルのフルパス
     * @return Promise<void>
     */
    private async rollbackDropLogFile(dropLogFileId: number, filePath: string): Promise<void> {
        try {
            await this.dropLogFileDB.deleteOnce(dropLogFileId);
        } catch (err: unknown) {
            this.log.system.error(
                `edcb drop log row rollback failed: id=${dropLogFileId} ${err instanceof Error ? err.message : String(err)}`,
            );
        }
        await this.rollbackFile(filePath);
    }

    /**
     * 対応づけ予定を保存する。dropLogFileId が既にある録画は上書きせずスキップし、
     * 1 件の失敗で残りを止めず、録画 ID ごとに成否と理由を返す
     * @return Promise<apid.EdcbDropSyncResult>
     */
    public syncDrops(): Promise<apid.EdcbDropSyncResult> {
        return this.serialize(() => this.syncDropsOnce());
    }

    private async syncDropsOnce(): Promise<apid.EdcbDropSyncResult> {
        const matches = await this.buildDropMatches();

        const results: apid.EdcbDropSyncResultItem[] = [];
        const syncedRecordedIds = new Set<number>();
        for (const match of matches) {
            if (match.recorded.dropLogFileId !== null) {
                results.push({
                    recordedId: match.recordedId,
                    synced: false,
                    reason: 'DropLogFileAlreadyExists',
                });
                continue;
            }
            // 1 回の実行で同じ録画に複数の動画ファイルが当たっても、ドロップログは 1 件だけ作る
            if (syncedRecordedIds.has(match.recordedId) === true) {
                results.push({
                    recordedId: match.recordedId,
                    synced: false,
                    reason: 'AlreadySyncedInThisRun',
                });
                continue;
            }

            try {
                const dropLogFileId = await this.saveDropLogFile(match.recordedId, match.info);
                syncedRecordedIds.add(match.recordedId);
                results.push({ recordedId: match.recordedId, synced: true, dropLogFileId });
            } catch (err: unknown) {
                const message = err instanceof Error ? err.message : String(err);
                this.log.system.error(`edcb drop sync failed: recordedId=${match.recordedId} ${message}`);
                results.push({ recordedId: match.recordedId, synced: false, reason: message });
            }
        }

        return { results };
    }
}
