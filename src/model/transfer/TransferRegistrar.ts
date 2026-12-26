import * as crypto from 'crypto';
import * as fs from 'fs';
import { inject, injectable } from 'inversify';
import * as path from 'path';
import * as apid from '../../../api';
import IRecordedEvent from '../event/IRecordedEvent';
import IChannelDB from '../db/IChannelDB';
import IRecordedDB from '../db/IRecordedDB';
import IRecordedManageModel from '../operator/recorded/IRecordedManageModel';
import IVideoUtil from '../api/video/IVideoUtil';
import IConfigFile, { RecordedDirInfo } from '../IConfigFile';
import IConfiguration from '../IConfiguration';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import ITsInfoAnalyzer, { TsInfo } from '../recorded/ts/ITsInfoAnalyzer';
import StrUtil from '../../util/StrUtil';
import { getImportProgramId, matchImportDuplicate } from '../../util/ImportDuplicateMatcher';
import ITransferRegistrar, { TransferRegistrationInput, TransferRegistrationResult } from './ITransferRegistrar';
import { TransferError, TransferJobMeta } from './TransferTypes';
import { withLocalRecordingReference } from '../operator/storage/LocalRecordingReference';
import { assertStorageMount } from '../operator/storage/StorageMountGuard';

/**
 * 転送で保存したファイルを録画へ登録する。
 *
 * 既存の外部録画取り込み (RecordedManageModel.importExternalRecordedFiles) は importDirs 配下の
 * ファイルだけを受け付けるため、録画保存先へ直接書いたファイルはそのままでは通せない。
 * そこで取り込みの登録手順 (放送局の特定・強一致判定・録画作成・ビデオファイル追加) だけを同じ部品で行う。
 */
@injectable()
export default class TransferRegistrar implements ITransferRegistrar {
    // 強一致の開始時刻の許容差 (RecordedManageModel の取り込みと同じ値)
    public static readonly DUPLICATE_TOLERANCE_MS = 5 * 60 * 1000;
    // SHA-256 計算の読み出し単位
    private static readonly HASH_CHUNK_BYTES = 4 * 1024 * 1024;

    private log: ILogger;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') private readonly configuration: IConfiguration,
        @inject('IRecordedManageModel') private readonly recordedManage: IRecordedManageModel,
        @inject('IRecordedDB') private readonly recordedDB: IRecordedDB,
        @inject('IChannelDB') private readonly channelDB: IChannelDB,
        @inject('ITsInfoAnalyzer') private readonly tsInfoAnalyzer: ITsInfoAnalyzer,
        @inject('IVideoUtil') private readonly videoUtil: IVideoUtil,
        @inject('IRecordedEvent') private readonly recordedEvent: IRecordedEvent,
    ) {
        this.log = logger.getLogger();
    }

    /**
     * ファイルを検証して録画へ登録する
     * @param input: TransferRegistrationInput
     * @return Promise<TransferRegistrationResult>
     */
    public async register(input: TransferRegistrationInput): Promise<TransferRegistrationResult> {
        return withLocalRecordingReference(null, () => this.registerInner(input));
    }

    private async registerInner(input: TransferRegistrationInput): Promise<TransferRegistrationResult> {
        const dir = this.findRecordedDirFor(input.filePath);
        if (dir === null) {
            throw new TransferError('OUTPUT_OUTSIDE_RECORDED_DIR', 409);
        }
        const relativePath = path.relative(path.resolve(dir.path), path.resolve(input.filePath));

        await assertStorageMount(dir);
        const root = await fs.promises.realpath(dir.path);
        const actualPath = await fs.promises.realpath(input.filePath);
        const actualRelative = path.relative(root, actualPath);
        if (
            !actualRelative ||
            actualRelative === '..' ||
            actualRelative.startsWith('..' + path.sep) ||
            path.isAbsolute(actualRelative)
        )
            throw new TransferError('OUTPUT_OUTSIDE_RECORDED_DIR', 409);
        const before = await fs.promises.lstat(input.filePath);
        const verified = await TransferRegistrar.verifyFile(input.filePath, input.expectedBytes, input.expectedSha256);

        const tsInfo = await this.analyzeTs(input.filePath);
        const channelId = await this.resolveChannelId(tsInfo, input.meta);
        if (channelId === null) {
            throw new TransferError('CHANNEL_UNRESOLVED', 409, 'channel could not be resolved');
        }

        const stats = await fs.promises.stat(input.filePath);
        const startAt = tsInfo?.eventStartAt ?? input.meta?.startAt ?? Math.floor(stats.mtimeMs);
        const durationSec = tsInfo?.eventDuration ?? input.meta?.durationSec ?? null;
        const durationMs =
            durationSec !== null && durationSec > 0
                ? durationSec * 1000
                : Math.max(1000, Math.round((await this.videoUtil.getInfo(input.filePath)).duration * 1000));
        const endAt = startAt + durationMs;
        const name = input.title !== '' ? input.title : (tsInfo?.eventName ?? path.parse(input.filePath).name);

        const candidates = await this.recordedDB.findDuplicateCandidates(
            channelId,
            startAt,
            TransferRegistrar.DUPLICATE_TOLERANCE_MS,
        );
        const match = matchImportDuplicate(
            { channelId, startAt, name, tsInfo },
            candidates,
            TransferRegistrar.DUPLICATE_TOLERANCE_MS,
        );

        let recordedId: apid.RecordedId;
        let isNewRecorded = false;
        if (match.matchedRecordedId !== null) {
            // 強い一致は番組行を増やさず、既存の録画へ保存先だけを追加する
            recordedId = match.matchedRecordedId;
        } else {
            const description = tsInfo?.eventDescription ?? input.meta?.description ?? undefined;
            const option: apid.CreateNewRecordedOption = { channelId, startAt, endAt, name };
            const programId = getImportProgramId(tsInfo);
            if (programId !== null) option.programId = programId;
            if (description !== undefined && description !== null) option.description = description;
            recordedId = await this.recordedManage.createNewRecorded(option);
            isNewRecorded = true;
        }

        let videoFileId: apid.VideoFileId;
        try {
            await assertStorageMount(dir);
            const latest = await fs.promises.lstat(input.filePath);
            if (
                !latest.isFile() ||
                latest.dev !== before.dev ||
                latest.ino !== before.ino ||
                latest.size !== verified.bytes ||
                latest.mtimeMs !== before.mtimeMs ||
                latest.ctimeMs !== before.ctimeMs ||
                (await fs.promises.realpath(input.filePath)) !== actualPath
            )
                throw new TransferError('VERIFY_FILE_CHANGED', 409);
            videoFileId = await this.recordedManage.addVideoFile({
                recordedId,
                parentDirectoryName: dir.name,
                filePath: relativePath,
                type: 'ts',
                name: path.basename(input.filePath),
                isExternalFile: false,
            });
        } catch (err: unknown) {
            // DB応答不明時に登録済みファイルを消さない。新規行も手動確認用に保持する。
            if (isNewRecorded === true)
                this.log.system.warn(`preserve transfer registration for review: ${recordedId}`);
            throw err;
        }
        this.recordedEvent.emitAddUploadedVideoFile(videoFileId, isNewRecorded, recordedId);

        this.log.system.info(
            `transfer registered: recordedId: ${recordedId} videoFileId: ${videoFileId} new: ${isNewRecorded}`,
        );

        return { recordedId, videoFileId, bytes: verified.bytes, sha256: verified.sha256 };
    }

    /**
     * 保存したファイルのサイズと SHA-256 を検証する。期待値が null の項目は計算結果だけを返す
     * @param filePath: string 絶対パス
     * @param expectedBytes: number | null
     * @param expectedSha256: string | null
     * @return Promise<{ bytes: number; sha256: string }>
     */
    public static async verifyFile(
        filePath: string,
        expectedBytes: number | null,
        expectedSha256: string | null,
    ): Promise<{ bytes: number; sha256: string }> {
        let stats: fs.Stats;
        try {
            stats = await fs.promises.lstat(filePath);
        } catch {
            throw new TransferError('FILE_MISSING', 409);
        }
        if (stats.isFile() === false || stats.size === 0) {
            throw new TransferError('EMPTY_FILE', 409);
        }
        if (expectedBytes !== null && expectedBytes !== stats.size) {
            throw new TransferError('VERIFY_SIZE_MISMATCH', 409);
        }

        const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
        const handle = await fs.promises.open(filePath, flags);
        let sha256: string;
        try {
            const opened = await handle.stat();
            const same = (stat: fs.Stats): boolean =>
                stat.isFile() &&
                stat.dev === stats.dev &&
                stat.ino === stats.ino &&
                stat.size === stats.size &&
                stat.mtimeMs === stats.mtimeMs &&
                stat.ctimeMs === stats.ctimeMs;
            if (!same(opened)) throw new TransferError('VERIFY_FILE_CHANGED', 409);
            const hash = crypto.createHash('sha256');
            for await (const chunk of handle.createReadStream({
                autoClose: false,
                highWaterMark: TransferRegistrar.HASH_CHUNK_BYTES,
            })) {
                hash.update(chunk);
            }
            if (!same(await handle.stat()) || !same(await fs.promises.lstat(filePath)))
                throw new TransferError('VERIFY_FILE_CHANGED', 409);
            sha256 = hash.digest('hex');
        } finally {
            await handle.close();
        }
        if (expectedSha256 !== null && expectedSha256.toLowerCase() !== sha256) {
            throw new TransferError('VERIFY_SHA256_MISMATCH', 409);
        }

        return { bytes: stats.size, sha256 };
    }

    /**
     * 絶対パスを含む録画保存先を探す
     * @param filePath: string
     * @return RecordedDirInfo | null
     */
    public findRecordedDirFor(filePath: string): RecordedDirInfo | null {
        const config: IConfigFile = this.configuration.getConfig();
        const target = path.resolve(filePath);
        for (const dir of config.recorded) {
            const root = path.resolve(dir.path);
            const relative = path.relative(root, target);
            if (relative !== '' && relative.startsWith('..') === false && path.isAbsolute(relative) === false) {
                return dir;
            }
        }

        return null;
    }

    /**
     * TS の PSI/SI を読む。TS でない・失敗した場合は null (番組情報は外部情報だけで補う)
     * @param filePath: string
     * @return Promise<TsInfo | null>
     */
    private async analyzeTs(filePath: string): Promise<TsInfo | null> {
        try {
            return await this.tsInfoAnalyzer.analyze(filePath);
        } catch (err: unknown) {
            this.log.system.warn(`transfer ts info analyze failed: ${path.basename(filePath)}`);

            return null;
        }
    }

    /**
     * 放送局を特定する。TS の network id / service id を優先し、無ければ外部情報の放送局名で探す
     * @param tsInfo: TsInfo | null
     * @param meta: TransferJobMeta | null
     * @return Promise<apid.ChannelId | null>
     */
    private async resolveChannelId(
        tsInfo: TsInfo | null,
        meta: TransferJobMeta | null,
    ): Promise<apid.ChannelId | null> {
        if (tsInfo !== null && tsInfo.networkId !== null && tsInfo.serviceId !== null) {
            const channel = await this.channelDB
                .findNetworkIdAndServiceId(tsInfo.networkId, tsInfo.serviceId)
                .catch(() => null);
            if (channel !== null) return channel.id;
        }
        if (meta?.channelName !== null && typeof meta?.channelName === 'string' && meta.channelName !== '') {
            const key = StrUtil.normalizeFuzzy(meta.channelName, true);
            const channels = await this.channelDB.findAll();
            const found = channels.find(
                channel =>
                    StrUtil.normalizeFuzzy(channel.name, true) === key ||
                    (channel.halfWidthName !== null && StrUtil.normalizeFuzzy(channel.halfWidthName, true) === key),
            );

            return found?.id ?? null;
        }

        return null;
    }
}
