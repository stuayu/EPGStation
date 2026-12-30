import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import IEncodeEvent, { FinishEncodeInfo } from '../../event/IEncodeEvent';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IIPCClient from '../../ipc/IIPCClient';
import IVideoFileAnalyzeModel from '../../video/IVideoFileAnalyzeModel';
import ISocketIOManageModel from '../socketio/ISocketIOManageModel';
import IEncodeFinishModel from './IEncodeFinishModel';

import { canRemoveOriginalAfterEncode } from '../../video/EncodeOriginalRemovalPolicy';
export { canRemoveOriginalAfterEncode } from '../../video/EncodeOriginalRemovalPolicy';

@injectable()
export default class EncodeFinishModel implements IEncodeFinishModel {
    private log: ILogger;
    private socket: ISocketIOManageModel;
    private ipc: IIPCClient;
    private encodeEvent: IEncodeEvent;
    private videoFileAnalyzeModel: IVideoFileAnalyzeModel;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('ISocketIOManageModel') socket: ISocketIOManageModel,
        @inject('IIPCClient') ipc: IIPCClient,
        @inject('IEncodeEvent') encodeEvent: IEncodeEvent,
        @inject('IVideoFileAnalyzeModel') videoFileAnalyzeModel: IVideoFileAnalyzeModel,
    ) {
        this.log = logger.getLogger();
        this.socket = socket;
        this.ipc = ipc;
        this.encodeEvent = encodeEvent;
        this.videoFileAnalyzeModel = videoFileAnalyzeModel;
    }

    public set(): void {
        this.encodeEvent.setAddEncode(this.addEncode.bind(this));
        this.encodeEvent.setCancelEncode(this.cancelEncode.bind(this));
        this.encodeEvent.setFinishEncode(this.finishEncode.bind(this));
        this.encodeEvent.setErrorEncode(this.errorEncode.bind(this));
        this.encodeEvent.setUpdateEncodeProgress(this.updateEncodeProgress.bind(this));
    }

    /**
     * エンコード追加処理
     * @param encodeId
     */
    private addEncode(_encodeId: apid.EncodeId): void {
        this.socket.notifyClient();
    }

    /**
     * エンコードキャンセル処理
     * @param encodeId
     */
    private cancelEncode(_encodeId: apid.EncodeId): void {
        this.socket.notifyClient();
    }

    /**
     * エンコード終了処理
     * @param info: FinishEncodeInfo
     */
    private async finishEncode(info: FinishEncodeInfo): Promise<void> {
        let newVideoFileId: apid.VideoFileId | null = null;
        let safeToDelete = false;
        let confirmed = true;
        try {
            if (info.fullOutputPath === null || info.filePath === null) {
                // update file size
                await this.ipc.recorded.updateVideoFileSize(info.videoFileId);
            } else {
                // add encode file
                // video_file.type はストリーミングパイプラインの選択にも使われる ('ts' = 生の
                // 放送 TS を前提にしたパイプ入力・yadif 有りの変換経路、'encoded' = 既に処理済みで
                // シーク可能なファイルの経路)。tsreplace 系 (出力が .ts のまま PSI/SI を保持) も
                // 実体は「エンコード済みで seek 可能なファイル」なので、拡張子に関わらず
                // 常に 'encoded' として登録する (TS 解析の対象判定は拡張子で別途行う)
                const id = await this.ipc.recorded.addVideoFile({
                    recordedId: info.recordedId,
                    parentDirectoryName: info.parentDirName,
                    filePath: info.filePath,
                    type: 'encoded',
                    name: info.mode,
                });
                newVideoFileId = id;

                // addVideoFile() は DB 登録だけで、エンコード後の実ファイルは解析しない。
                // tsreplace 出力の startAt は TDT/TOT + PCR/PTS から「再生位置 0 秒の実時刻」を
                // 求める必要があるため、登録直後に TS/ffprobe 解析を実行する。
                // mp4/mkv 等は TS 解析が自動でスキップされ、ffprobe メタデータだけ保存される。
                await this.videoFileAnalyzeModel.analyzeAll(id);

                // 既存サムネイルを削除し、エンコード出力から同じ録画のサムネイルを生成する。
                try {
                    await this.ipc.thumbnail.replaceRecorded(info.recordedId, id);
                } catch (err: any) {
                    // サムネイル更新の失敗は出力ファイルの登録・解析を取り消さない。
                    this.log.encode.error('replace encode thumbnail failed');
                    this.log.encode.error(err);
                }
                if (info.removeOriginal && id !== info.videoFileId) {
                    const source = await this.videoFileAnalyzeModel.analyzeMetadata(info.videoFileId);
                    const output = await this.videoFileAnalyzeModel.analyzeMetadata(id);
                    safeToDelete =
                        source.videoFileId === info.videoFileId &&
                        output.videoFileId === id &&
                        canRemoveOriginalAfterEncode(source, output);
                }
            }
        } catch (err: any) {
            confirmed = false;
            this.log.encode.error('finish encode error');
            this.log.encode.error(err);
            // 失敗時は元ファイルに触れず完了通知も出さない。参照は解放し、結果は未確認として返す。
            try {
                await info.releaseReference?.();
            } catch (releaseErr) {
                this.log.encode.warn(`reference release not confirmed: ${String(releaseErr)}`);
            }
            this.socket.notifyClient();
            this.encodeEvent.emitErrorEncode();
            info.acknowledgeOutcome?.(false);
            return;
        }

        try {
            await info.releaseReference?.();
        } catch (err) {
            confirmed = false;
            safeToDelete = false;
            this.log.encode.warn(`original retained: reference release not confirmed: ${String(err)}`);
        }

        if (
            info.removeOriginal === true &&
            info.canDeleteOriginal?.() !== false &&
            safeToDelete &&
            newVideoFileId !== null
        ) {
            try {
                await this.ipc.recorded.deleteEncodedOriginal(info.videoFileId, newVideoFileId);
            } catch (err) {
                confirmed = false;
                this.log.encode.warn(`original deletion not acknowledged; inspect before retry: ${String(err)}`);
            }
        } else if (info.removeOriginal === true) {
            this.log.encode.warn('original retained: output registration or validation not confirmed');
        }

        this.socket.notifyClient();

        // Operator にイベントを転送
        await this.ipc.encodeEvent.emitFinishEncode({
            recordedId: info.recordedId,
            videoFileId: newVideoFileId,
            mode: info.mode,
        });
        info.acknowledgeOutcome?.(confirmed);
    }

    /**
     * エンコード失敗処理
     */
    private errorEncode(): void {
        this.socket.notifyClient();
    }

    /**
     * エンコード進捗情報更新
     */
    private updateEncodeProgress(): void {
        this.socket.notifyUpdateEncodeProgress();
    }
}
