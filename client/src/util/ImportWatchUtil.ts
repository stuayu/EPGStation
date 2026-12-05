/**
 * 取り込みフォルダーの監視 (録画済み画面の「取り込み」タブ) の表示用の純粋関数。
 * Capacitor などの依存を持たないので、Node の単体テストから直接読み込める。
 */

/** 状態の表示 (null は正常) */
export interface ImportStatusView {
    label: string;
    // v-chip の色
    color: 'success' | 'warning' | 'grey';
    // 利用者向けの説明
    description: string;
}

/**
 * 取り込み済みファイルの状態を、表示用の文言と色にする。
 * @param status: 'missing' | 'detached' | null
 * @return ImportStatusView
 */
export function describeImportStatus(status: 'missing' | 'detached' | null): ImportStatusView {
    if (status === 'missing') {
        return { label: 'ファイルなし', color: 'warning', description: '元のファイルが見つかりません (削除・移動された、または共有フォルダーが切れています)' };
    }
    if (status === 'detached') {
        return { label: '設定から外れた', color: 'grey', description: '取り込みフォルダーの設定から外れています。フォルダーを設定へ戻すと、再生できるようになります' };
    }

    return { label: '正常', color: 'success', description: '' };
}

/**
 * 時刻を「3 分前」「2 時間前」のような相対表示にする。
 * @param time: number | null 時刻 (UNIX 時刻・ミリ秒)
 * @param now: number 現在時刻
 * @return string 未実施なら '未実施'
 */
export function formatRelativeTime(time: number | null, now: number): string {
    if (time === null) return '未実施';
    const diff = Math.round((now - time) / 1000);
    if (diff < 0) {
        const ahead = -diff;
        if (ahead < 60) return `${ahead} 秒後`;
        if (ahead < 3600) return `${Math.round(ahead / 60)} 分後`;

        return `${Math.round(ahead / 3600)} 時間後`;
    }
    if (diff < 5) return 'たった今';
    if (diff < 60) return `${diff} 秒前`;
    if (diff < 3600) return `${Math.round(diff / 60)} 分前`;
    if (diff < 86400) return `${Math.round(diff / 3600)} 時間前`;

    return `${Math.round(diff / 86400)} 日前`;
}

/**
 * 秒数を「30 分」「1 時間」「2 日」のような表示にする。
 * @param seconds: number
 * @return string
 */
export function formatDurationSec(seconds: number): string {
    if (seconds <= 0) return 'すぐ';
    if (seconds < 60) return `${seconds} 秒`;
    if (seconds < 3600) return `${Math.round(seconds / 60)} 分`;
    if (seconds < 86400) return `${Math.round((seconds / 3600) * 10) / 10} 時間`;

    return `${Math.round((seconds / 86400) * 10) / 10} 日`;
}

/** 監視の状況 (必要な項目だけ) */
export interface ImportWatchSummaryInput {
    enabled: boolean;
    scanning: boolean;
    lastScanFinishedAt: number | null;
    lastScanDurationMs: number | null;
    lastScanImported: number;
    lastScanFailed: number;
    lastScanMarkedMissing: number;
    lastScanMarkedDetached: number;
    lastScanRestored: number;
    lastScanDeleted: number;
    lastScanError: string | null;
    nextScanAt: number | null;
}

/**
 * 直近の走査の結果を 1 行にする (変化があった項目だけを並べる)。
 * @param status: ImportWatchSummaryInput
 * @param now: number
 * @return string
 */
export function summarizeLastScan(status: ImportWatchSummaryInput, now: number): string {
    if (status.scanning) return '走査中…';
    if (status.lastScanFinishedAt === null) return status.enabled ? 'まだ走査していません' : '自動監視は無効です (手動で再走査できます)';
    const parts: string[] = [];
    if (status.lastScanImported > 0) parts.push(`取り込み ${status.lastScanImported} 件`);
    if (status.lastScanFailed > 0) parts.push(`失敗 ${status.lastScanFailed} 件`);
    if (status.lastScanMarkedMissing > 0) parts.push(`ファイルなし ${status.lastScanMarkedMissing} 件`);
    if (status.lastScanMarkedDetached > 0) parts.push(`設定から外れた ${status.lastScanMarkedDetached} 件`);
    if (status.lastScanRestored > 0) parts.push(`正常に戻った ${status.lastScanRestored} 件`);
    if (status.lastScanDeleted > 0) parts.push(`登録を削除 ${status.lastScanDeleted} 件`);
    const duration = status.lastScanDurationMs === null ? '' : ` (${(status.lastScanDurationMs / 1000).toFixed(1)} 秒)`;
    const changes = parts.length === 0 ? '変化なし' : parts.join('、');
    const error = status.lastScanError === null ? '' : ` / エラー: ${status.lastScanError}`;

    return `${formatRelativeTime(status.lastScanFinishedAt, now)}に走査: ${changes}${duration}${error}`;
}

/** 取り込みフォルダー 1 件の表示用の状態 */
export interface ImportDirChip {
    text: string;
    color: 'success' | 'warning' | 'error' | 'grey';
}

/**
 * フォルダーごとの状態を、チップの文言にする。
 * @param dir: { accessible: boolean; watching: boolean; trackedCount: number; missingCount: number }
 * @param realtime: boolean 変更通知での監視を設定しているか
 * @return ImportDirChip[]
 */
export function describeImportDir(dir: { accessible: boolean; watching: boolean; trackedCount: number; missingCount: number }, realtime: boolean): ImportDirChip[] {
    const chips: ImportDirChip[] = [];
    chips.push(dir.accessible ? { text: 'アクセスできる', color: 'success' } : { text: 'アクセスできない (切断?)', color: 'error' });
    if (realtime) chips.push(dir.watching ? { text: '変更通知で監視中', color: 'success' } : { text: '定期走査のみ', color: 'grey' });
    chips.push({ text: `取り込み済み ${dir.trackedCount} 件`, color: 'grey' });
    if (dir.missingCount > 0) chips.push({ text: `ファイルなし ${dir.missingCount} 件`, color: 'warning' });

    return chips;
}

/** 一覧の絞り込み (状態) の選択肢 */
export const IMPORT_STATUS_FILTER_ITEMS: ReadonlyArray<{ title: string; value: 'all' | 'ok' | 'missing' | 'detached' }> = [
    { title: 'すべて', value: 'all' },
    { title: '正常', value: 'ok' },
    { title: 'ファイルなし', value: 'missing' },
    { title: '設定から外れた', value: 'detached' },
];

/** 設定の選択肢 */
export const IMPORT_ON_MISSING_ITEMS: ReadonlyArray<{ title: string; value: 'mark' | 'delete' }> = [
    { title: '「ファイルなし」の印を付けて残す', value: 'mark' },
    { title: '猶予の後に登録を削除する', value: 'delete' },
];
export const IMPORT_ON_DIR_REMOVED_ITEMS: ReadonlyArray<{ title: string; value: 'keep' | 'delete' }> = [
    { title: '「設定から外れた」の印を付けて残す', value: 'keep' },
    { title: '猶予の後に登録を削除する', value: 'delete' },
];

/**
 * 取り込みフォルダーの編集内容を、サーバーへ送る形へ整える (空の行を除き、前後の空白を取る)。
 * 検証 (名前の形式・重複・パス) はサーバーが行うので、ここでは行わない。
 * @param rows: Array<{ name: string; path: string }>
 * @return Array<{ name: string; path: string }>
 */
export function normalizeImportDirRows(rows: Array<{ name: string; path: string }>): Array<{ name: string; path: string }> {
    return rows.map(row => ({ name: row.name.trim(), path: row.path.trim() })).filter(row => row.name !== '' || row.path !== '');
}
