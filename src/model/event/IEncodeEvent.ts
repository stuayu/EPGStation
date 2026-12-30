import * as apid from '../../../api';

export interface FinishEncodeInfo {
    recordedId: apid.RecordedId;
    videoFileId: apid.VideoFileId;
    parentDirName: string; // 親ディレクトリ名
    filePath: string | null; // 親ディレクトリ以下のファイルパス
    fullOutputPath: string | null; // 出力したファイルのフルパス
    mode: string; // エンコードモード名
    removeOriginal: boolean; // ts を削除するか
    /** Service内だけで使う参照リース。出力登録後に解放する。 */
    /** Local-only; not forwarded over IPC. Uncertain finish keeps the job claimed. */
    acknowledgeOutcome?: (ok: boolean) => void;
    canDeleteOriginal?: () => boolean;
    releaseReference?: () => Promise<void>;
}

export default interface IEncodeEvent {
    emitAddEncode(encodeId: apid.EncodeId): void;
    emitCancelEncode(encodeId: apid.EncodeId): void;
    emitFinishEncode(info: FinishEncodeInfo): void;
    emitErrorEncode(): void;
    emitUpdateEncodeProgress(): void;
    setAddEncode(callback: (encodeId: apid.EncodeId) => void): void;
    setCancelEncode(callback: (encodeId: apid.EncodeId) => void): void;
    setFinishEncode(callback: (info: FinishEncodeInfo) => void): void;
    setErrorEncode(callback: () => void): void;
    setUpdateEncodeProgress(callback: () => void): void;
}
