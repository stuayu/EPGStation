import { DlnaConfig } from '../dlna/DlnaConfig';
import {
    TransferMode,
    TransferProtection,
    TransferRejectCode,
    TransferState,
    TransferWarningCode,
} from './TransferTypes';

/**
 * 転送ジョブの判断規則。純粋関数だけを置く (I/O・DB・sidecar に触れない)。
 * 残りコピー回数の意味は sidecar の DlnaProtectionValue に従う: copyCount は「最後の Move を除いた残数」。
 * 0 = 残りコピー不可 (最後の Move のみ残る。移動すると録画が機器から消える)。null = 不明。
 */
namespace TransferPolicy {
    /** 保存先ファイル名の番組名部分の最大文字数 (コードポイント) */
    export const FILE_NAME_TITLE_MAX_LENGTH = 60;

    /**
     * 機器の Move 対応の三値 (metadata.moveSupport)。
     * unsupported だけを拒否の根拠にする。unknown (機器が広告しない・旧キャッシュ) は非対応とは限らないので拒否しない
     */
    export type MoveSupportStatus = 'supported' | 'unsupported' | 'unknown';

    /** 事前確認の入力 (1 件分) */
    export interface PreviewInput {
        mode: TransferMode;
        // ContentDirectory の item か (container は拒否)
        isItem: boolean;
        isProtected: boolean;
        // 機器の Move 対応 (metadata.moveSupport の三値)
        moveSupport: MoveSupportStatus;
        protection: TransferProtection | null;
        // 容量推定。不明は null
        totalBytes: number | null;
        // 保存先の判定結果 (振り替え後の候補を含めて評価した結果)
        space: 'ok' | 'insufficient' | 'unknown' | 'no-dir';
        // ストリーム保存を許可するか (StreamSavePolicy.canSaveStream の結果)。mode が stream のときだけ使う
        streamSaveAllowed?: boolean;
    }

    /** 事前確認の評価結果 */
    export interface PreviewResult {
        warnings: TransferWarningCode[];
        rejects: TransferRejectCode[];
    }

    /**
     * 残りコピー回数を読む。known が false の値は必ず不明 (null) として扱う
     * @param value: TransferProtection | null
     * @return number | null 不明は null
     */
    export const readCopyCount = (value: TransferProtection | null): number | null => {
        if (value === null || value.known !== true || typeof value.copyCount !== 'number') return null;

        return value.copyCount;
    };

    /**
     * 保存済みメタデータの Move 対応を読む。新キー (moveSupport) が無い旧キャッシュや形の崩れたものは unknown。
     * 旧 boolean (isMoveSupported) からは推定しない (false を unsupported と読み替えない)
     * @param raw: unknown metadata.moveSupport の値
     * @return MoveSupportStatus
     */
    export const readMoveSupportStatus = (raw: unknown): MoveSupportStatus => {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw) === true) return 'unknown';
        const status = (raw as Record<string, unknown>).status;
        if (status === 'supported' || status === 'unsupported') return status;

        return 'unknown';
    };

    /**
     * 1 件の事前確認を評価する。拒否 (rejects) は作成できない理由、警告 (warnings) は確認が要る理由。
     * - copy: 残りコピー 0 は拒否 (コピー不可)。sidecar に copy は未実装のため COPY_NOT_IMPLEMENTED も返す
     * - move: 残り 0 は最後の Move として警告。不明は警告。Move 不可の機器は拒否
     * - 容量が足りないときだけ拒否。推定できないときは警告
     * @param input: PreviewInput
     * @return PreviewResult
     */
    export const evaluatePreview = (input: PreviewInput): PreviewResult => {
        const warnings: TransferWarningCode[] = [];
        const rejects: TransferRejectCode[] = [];

        if (input.isItem !== true) {
            rejects.push('NOT_AN_ITEM');

            return { warnings, rejects };
        }

        if (input.isProtected === true) warnings.push('PROTECTED_RECORDING');

        const copyCount = readCopyCount(input.protection);
        if (input.mode === 'copy') {
            rejects.push('COPY_NOT_IMPLEMENTED');
            if (copyCount === 0) rejects.push('COPY_NOT_ALLOWED');
            else if (copyCount === null) warnings.push('COPY_COUNT_UNKNOWN');
        } else if (input.mode === 'stream') {
            // 許可の条件は StreamSavePolicy に集約している。ここでは結果の真偽だけを見る。コピー回数は消費しないので見ない
            if (input.streamSaveAllowed !== true) rejects.push('STREAM_SAVE_NOT_ALLOWED');
        } else if (input.mode === 'move') {
            if (input.moveSupport === 'unsupported') rejects.push('MOVE_NOT_SUPPORTED');
            if (copyCount === null) warnings.push('COPY_COUNT_UNKNOWN');
            else if (copyCount === 0) warnings.push('LAST_MOVE');
        }

        if (input.totalBytes === null) warnings.push('SIZE_UNKNOWN');
        if (input.space === 'insufficient') rejects.push('INSUFFICIENT_SPACE');
        else if (input.space === 'no-dir') rejects.push('NO_RECORDED_DIR');
        else if (input.space === 'unknown') warnings.push('SPACE_UNKNOWN');

        return { warnings, rejects };
    };

    /** 再起動後に何もしない状態 (終了済み・手動解決待ち) */
    const TERMINAL_RECOVERY_STATES: readonly TransferState[] = [
        'COMPLETED',
        'FAILED',
        'CANCELLED',
        'RECOVERY_REQUIRED',
    ];

    /** 再起動後の復旧で取る動作 */
    export type RecoveryAction =
        // 機器へ何も送っていない。QUEUED へ戻して普通に実行する
        | 'requeue'
        // 転送を開始した可能性がある (finalize 前)。resumeMove で再開情報の有無を確かめる。無ければ再転送しない
        | 'resume'
        // FINALIZE を送った、または完了を確かめられない。機器のコピー回数を確認するまで再転送しない
        | 'recovery'
        // 受信ジョブが途中で切れた (再開の手段が無い)
        | 'fail'
        // 終了済み、または手動解決待ちのまま
        | 'keep';

    /**
     * 再起動時に未完了ジョブへ取る動作を決める。二重 Move を防ぐことを最優先にする。
     * @param job: { mode, state, finalizeSent, sidecarTransferId }
     * @return RecoveryAction
     */
    export const planRecovery = (job: {
        mode: TransferMode;
        state: TransferState;
        finalizeSent: boolean;
        sidecarTransferId: string | null;
    }): RecoveryAction => {
        if (job.mode === 'stream') {
            // ストリーム保存は何も消費しない。実行待ちは続け、途中で切れたものは失敗にする (やり直せる)
            return job.state === 'QUEUED' ? 'requeue' : TERMINAL_RECOVERY_STATES.includes(job.state) ? 'keep' : 'fail';
        }
        if (job.mode === 'receive') {
            if (job.state === 'RECOVERY_REQUIRED' || job.state === 'COMPLETED' || job.state === 'FAILED') return 'keep';
            if (job.state === 'CANCELLED') return 'keep';

            return job.finalizeSent === true ? 'recovery' : 'fail';
        }

        switch (job.state) {
            case 'QUEUED':
                return 'requeue';
            case 'PREPARING':
                // sidecarTransferId は startMove の直前に保存する。保存前なら機器へ何も送っていない
                return job.sidecarTransferId === null ? 'requeue' : 'resume';
            case 'TRANSFERRING':
                return job.finalizeSent === true ? 'recovery' : 'resume';
            case 'FINALIZING':
            case 'VERIFYING':
                return 'recovery';
            default:
                return 'keep';
        }
    };

    /**
     * 保存先ファイル名を作る。番組名を安全な文字だけにし、ジョブ id と試行番号で一意にする
     * (失敗後の retry が前回の .part と衝突しないように試行番号を含める)
     * @param title: string 番組名
     * @param jobId: number
     * @param attempt: number 1 始まり
     * @return string ファイル名 (拡張子 .ts)
     */
    export const buildOutputFileName = (title: string, jobId: number, attempt: number): string => {
        const base = sanitizeFileNameTitle(title);

        return `${base}-j${jobId}-a${attempt}.ts`;
    };

    /**
     * 番組名をファイル名に使える形にする。制御文字・Windows で禁止の記号を '_' に置き換え、長さを制限する
     * @param title: string
     * @return string 空になった場合は 'recording'
     */
    export const sanitizeFileNameTitle = (title: string): string => {
        const replaced = title
            // eslint-disable-next-line no-control-regex
            .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/gu, '_')
            .replace(/\s+/gu, ' ')
            .trim();
        // 先頭のドットは隠しファイルになるため除く。末尾のドット・空白は Windows で無視されるため除く
        const trimmed = replaced.replace(/^\.+/u, '').replace(/[. ]+$/u, '');
        const limited = Array.from(trimmed).slice(0, FILE_NAME_TITLE_MAX_LENGTH).join('');

        return limited === '' ? 'recording' : limited;
    };

    /**
     * 機器の記述 URL 群から LAN の IPv4 だけを取り出す (受信の allowedSources 用)。重複は除く
     * @param locations: string[] 機器の location
     * @return string[]
     */
    export const extractDeviceIPv4Addresses = (locations: string[]): string[] => {
        const hosts = new Set<string>();
        for (const location of locations) {
            let host: string;
            try {
                host = new URL(location).hostname;
            } catch {
                continue;
            }
            if (DlnaConfig.IPV4_PATTERN.test(host) === true) hosts.add(host);
        }

        return [...hosts];
    };

    /**
     * 進捗のバイト/秒を求める。時間が戻った・間隔が無い場合は 0
     * @param prevBytes: number
     * @param prevAt: number epoch ms
     * @param bytes: number
     * @param at: number epoch ms
     * @return number
     */
    export const calcBytesPerSec = (prevBytes: number, prevAt: number, bytes: number, at: number): number => {
        const elapsed = at - prevAt;
        if (elapsed <= 0 || bytes < prevBytes) return 0;

        return Math.round(((bytes - prevBytes) * 1000) / elapsed);
    };
}

export default TransferPolicy;
