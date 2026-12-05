import { ImportStatus } from '../../db/IVideoFileDB';
import { ResolvedImportWatchConfig } from './ImportWatchConfig';

/**
 * 取り込みフォルダーの自動監視で追跡している外部ファイル 1 件ぶんの入力
 */
export interface ReconcileFile {
    videoFileId: number;
    // 親ディレクトリ名 (importDirs の name)
    parentDirectoryName: string;
    importStatus: ImportStatus | null;
    importStatusAt: number | null;
    // 実ファイルが存在するか。親ディレクトリに触れなかった (accessible = false) ときは参照しない
    exists: boolean;
}

/**
 * 取り込みフォルダーの現在の状態
 */
export interface ReconcileDir {
    // 親ディレクトリが config.importDirs に設定されているか
    configured: boolean;
    // 親ディレクトリへ実際にアクセスできるか (共有フォルダーが切れていると false)
    accessible: boolean;
}

export type ReconcileAction =
    | { kind: 'none' }
    | { kind: 'clear' } // 正常へ戻す (ファイルが見つかった、設定へ戻った)
    | { kind: 'mark'; status: ImportStatus; at: number }
    | { kind: 'delete'; reason: 'missing' | 'dirRemoved' };

export interface ReconcilePlanItem {
    videoFileId: number;
    action: ReconcileAction;
}

/** 一括で「無い」と判定されたとき、フォルダーが切れているとみなす件数・割合の下限 */
export const RECONCILE_MASS_MISSING_MIN_COUNT = 5;
export const RECONCILE_MASS_MISSING_RATIO = 0.8;

/**
 * 追跡中の外部ファイルについて、状態の変更・登録の削除を決める (副作用なし)。
 *
 * 安全装置:
 * - 親ディレクトリへアクセスできない (共有フォルダーの切断など) あいだは、何もしない
 * - 1 つのフォルダーで一度に大半 (5 件以上かつ 80% 以上) のファイルが「無い」と判定されたときは、
 *   フォルダーの切断とみなして削除しない (印だけを付ける)
 * - 登録の削除は、onMissing / onDirRemoved が delete のときでも、印を付けてから猶予が過ぎたときだけ行う
 *   (config の一時的な読み違い・共有フォルダーの一時的な切断で、登録を失わないため)
 * 実ファイルは決して削除しない (登録だけを扱う)。
 * @param files: ReconcileFile[] 追跡中の外部ファイル
 * @param dirs: Map<string, ReconcileDir> 親ディレクトリ名ごとの状態 (無ければ configured = false 扱い)
 * @param config: ResolvedImportWatchConfig
 * @param now: number 現在時刻 (ミリ秒)
 * @return ReconcilePlanItem[] 変更のある項目だけ
 */
export function planImportReconcile(
    files: ReconcileFile[],
    dirs: Map<string, ReconcileDir>,
    config: ResolvedImportWatchConfig,
    now: number,
): ReconcilePlanItem[] {
    // フォルダーごとの「無い」の割合 (設定にあり、アクセスできるフォルダーだけ)
    const stats = new Map<string, { total: number; missing: number }>();
    for (const file of files) {
        const dir = dirs.get(file.parentDirectoryName);
        if (dir === undefined || dir.configured === false || dir.accessible === false) continue;
        const stat = stats.get(file.parentDirectoryName) ?? { total: 0, missing: 0 };
        stat.total++;
        if (file.exists === false) stat.missing++;
        stats.set(file.parentDirectoryName, stat);
    }
    const looksDisconnected = (name: string): boolean => {
        const stat = stats.get(name);

        return (
            stat !== undefined &&
            stat.total >= RECONCILE_MASS_MISSING_MIN_COUNT &&
            stat.missing / stat.total >= RECONCILE_MASS_MISSING_RATIO
        );
    };
    const graceElapsed = (since: number | null): boolean =>
        since !== null && now - since >= config.missingGraceSec * 1000;

    const plan: ReconcilePlanItem[] = [];
    for (const file of files) {
        const dir = dirs.get(file.parentDirectoryName);
        const configured = dir !== undefined && dir.configured === true;
        let action: ReconcileAction = { kind: 'none' };

        if (configured === false) {
            // 取り込みフォルダーの設定から外れた
            if (file.importStatus !== 'detached') {
                action = { kind: 'mark', status: 'detached', at: now };
            } else if (config.onDirRemoved === 'delete' && graceElapsed(file.importStatusAt)) {
                action = { kind: 'delete', reason: 'dirRemoved' };
            }
        } else if (dir.accessible === false) {
            // フォルダーに触れない間は判断しない
            action = { kind: 'none' };
        } else if (file.exists === true) {
            if (file.importStatus !== null) action = { kind: 'clear' };
        } else if (file.importStatus !== 'missing') {
            action = { kind: 'mark', status: 'missing', at: now };
        } else if (
            config.onMissing === 'delete' &&
            graceElapsed(file.importStatusAt) &&
            looksDisconnected(file.parentDirectoryName) === false
        ) {
            action = { kind: 'delete', reason: 'missing' };
        }

        if (action.kind !== 'none') plan.push({ videoFileId: file.videoFileId, action });
    }

    return plan;
}
