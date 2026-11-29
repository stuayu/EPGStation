import { inject, injectable } from 'inversify';
import * as fs from 'fs';
import * as path from 'path';
import ILoggerModel from '../ILoggerModel';
import ILogger from '../ILogger';
import ISeriesCommentRepairJournal, { RepairJournalEntry } from './ISeriesCommentRepairJournal';

/**
 * 放送回コメント修復の変更履歴を data/series-comment-repair/<runId>.jsonl へ 1 行 1 件で追記する。
 * 保存先は環境変数 EPGSTATION_COMMENT_REPAIR_JOURNAL_DIR で上書きできる (テスト・別ドライブ用)。
 * 1 行ずつ追記するので、途中で異常終了しても読めた行までは巻き戻せる
 */
@injectable()
export default class SeriesCommentRepairJournal implements ISeriesCommentRepairJournal {
    private log: ILogger;
    private dir: string;

    constructor(@inject('ILoggerModel') logger: ILoggerModel) {
        this.log = logger.getLogger();
        this.dir =
            process.env.EPGSTATION_COMMENT_REPAIR_JOURNAL_DIR ||
            path.join(__dirname, '..', '..', '..', 'data', SeriesCommentRepairJournal.DIR_NAME);
    }

    /**
     * 変更履歴を追記する
     * @param runId: string 実行 ID
     * @param entries: RepairJournalEntry[]
     * @return Promise<void>
     */
    public async append(runId: string, entries: RepairJournalEntry[]): Promise<void> {
        if (entries.length === 0) return;
        await fs.promises.mkdir(this.dir, { recursive: true });
        const lines = entries.map(entry => `${JSON.stringify(entry)}\n`).join('');
        await fs.promises.appendFile(this.filePath(runId), lines, 'utf8');
    }

    /**
     * 変更履歴を追記順で読む。壊れた行があれば例外にする (一部だけ巻き戻すと状態が中途半端になるため)
     * @param runId: string 実行 ID
     * @return Promise<RepairJournalEntry[]>
     */
    public async readAll(runId: string): Promise<RepairJournalEntry[]> {
        const file = this.filePath(runId);
        if (fs.existsSync(file) === false) return [];

        const text = await fs.promises.readFile(file, 'utf8');
        const entries: RepairJournalEntry[] = [];
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
            if (lines[i] === '') continue;
            try {
                entries.push(JSON.parse(lines[i]) as RepairJournalEntry);
            } catch {
                this.log.system.error(`series comment repair: broken journal line ${i + 1} in ${file}`);
                throw new Error('CommentRepairJournalIsBroken');
            }
        }

        return entries;
    }

    /**
     * 変更履歴を削除する。存在しなければ何もしない
     * @param runId: string 実行 ID
     * @return Promise<void>
     */
    public async remove(runId: string): Promise<void> {
        const file = this.filePath(runId);
        if (fs.existsSync(file) === false) return;
        await fs.promises.unlink(file);
    }

    /**
     * 実行 ID からファイルパスを作る。ファイル名に使えない文字は受け付けない
     * @param runId: string
     * @return string
     */
    private filePath(runId: string): string {
        if (/^[A-Za-z0-9_-]+$/u.test(runId) === false) throw new Error('InvalidCommentRepairRunId');

        return path.join(this.dir, `${runId}.jsonl`);
    }

    private static readonly DIR_NAME = 'series-comment-repair';
}
