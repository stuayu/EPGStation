import { ImportStatus } from '../../db/IVideoFileDB';

/**
 * 取り込みフォルダー 1 件ぶんの監視状況
 */
export interface ImportWatchDirStatus {
    // importDirs の name
    name: string;
    // 実ディレクトリのパス
    path: string;
    // 直近の走査でディレクトリへアクセスできたか (共有フォルダーの切断などで false)
    accessible: boolean;
    // ファイルの変更通知 (fs.watch) で監視できているか。false のときは定期走査だけで追従する
    watching: boolean;
    // 直近の走査で見つかった取り込み候補の数 (未走査なら null)
    candidateCount: number | null;
    // 取り込み済み (追跡中) の外部ファイル数
    trackedCount: number;
    // そのうち、元ファイルが見つからないもの
    missingCount: number;
}

/**
 * 取り込みフォルダーの自動監視の状況 (Operator のメモリ上の状態)
 */
export interface ImportWatchStatus {
    // config.importWatch (自動監視を行うか)
    enabled: boolean;
    intervalSec: number;
    realtime: boolean;
    onMissing: 'mark' | 'delete';
    missingGraceSec: number;
    onDirRemoved: 'keep' | 'delete';
    // いま走査中か
    scanning: boolean;
    // 直近の走査の開始・終了・所要時間 (ミリ秒。未走査なら null)
    lastScanStartedAt: number | null;
    lastScanFinishedAt: number | null;
    lastScanDurationMs: number | null;
    // 直近の走査での取り込み・失敗の件数
    lastScanImported: number;
    lastScanFailed: number;
    // 直近の走査での状態の変更の件数 (ファイルなし・設定から外れた・正常へ戻した・削除)
    lastScanMarkedMissing: number;
    lastScanMarkedDetached: number;
    lastScanRestored: number;
    lastScanDeleted: number;
    // 直近の走査の失敗の理由 (無ければ null)
    lastScanError: string | null;
    // 次の定期走査の予定時刻 (自動監視が無効なら null)
    nextScanAt: number | null;
    dirs: ImportWatchDirStatus[];
}

/**
 * 取り込み済みの外部ファイル 1 件
 */
export interface ImportedItem {
    videoFileId: number;
    recordedId: number;
    // 親ディレクトリ名 (importDirs の name)
    dirName: string;
    // 親ディレクトリからの相対パス
    filePath: string;
    name: string;
    size: number;
    // 状態。null は正常
    status: ImportStatus | null;
    statusAt: number | null;
}

export default interface IImportWatchManageModel {
    /**
     * 取り込みフォルダーの監視を始める。設定は実行のたびに読み直すため、config.importWatch や
     * importDirs の変更は再起動なしで反映される (自動監視が無効なあいだは何もせず、有効になるのを待つ)
     */
    start(): void;

    /**
     * 監視を停止する (主にテスト用)
     */
    stop(): void;

    /**
     * 今すぐ 1 回走査する。自動監視が無効でも、取り込みフォルダーが設定されていれば走査する (手動の再走査)
     * @return Promise<boolean> 走査を始めたら true。すでに走査中なら false
     */
    scanNow(): Promise<boolean>;

    /**
     * 監視の状況を返す
     * @return Promise<ImportWatchStatus>
     */
    getStatus(): Promise<ImportWatchStatus>;
}
