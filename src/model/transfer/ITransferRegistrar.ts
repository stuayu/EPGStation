import { TransferJobMeta } from './TransferTypes';

/** 転送で保存したファイルを録画として登録する入力 */
export interface TransferRegistrationInput {
    // 保存先の絶対パス (config.recorded のいずれかのディレクトリ配下であること)
    filePath: string;
    // 機器・sidecar が報告したバイト数と SHA-256。不明なら null (その場合は計算結果だけを検証する)
    expectedBytes: number | null;
    expectedSha256: string | null;
    // 録画名 (ジョブの title)
    title: string;
    // 外部録画の番組情報 (取れなかった項目は null / meta 自体が null)
    meta: TransferJobMeta | null;
}

/** 登録の結果 */
export interface TransferRegistrationResult {
    recordedId: number;
    videoFileId: number;
    bytes: number;
    sha256: string;
}

/**
 * 転送で得たファイルを録画 (recorded / video_file) として登録する。
 * 検証 (サイズ・SHA-256) → 放送局の特定 → 既存の強一致判定 → 新規作成または追加、の順に行う。
 */
export default interface ITransferRegistrar {
    /**
     * ファイルを検証して録画へ登録する
     * @param input: TransferRegistrationInput
     * @return Promise<TransferRegistrationResult>
     * @throws TransferError FILE_MISSING / EMPTY_FILE / VERIFY_SIZE_MISMATCH / VERIFY_SHA256_MISMATCH / OUTPUT_OUTSIDE_RECORDED_DIR / CHANNEL_UNRESOLVED
     */
    register(input: TransferRegistrationInput): Promise<TransferRegistrationResult>;
}
