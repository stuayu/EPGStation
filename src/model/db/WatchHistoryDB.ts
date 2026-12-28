import { inject, injectable } from 'inversify';
import { In, Not } from 'typeorm';
import Recorded from '../../db/entities/Recorded';
import WatchHistory from '../../db/entities/WatchHistory';
import IDBOperator from './IDBOperator';
import IWatchHistoryDB, {
    FindWatchHistoryOption,
    RecordedViewCountRow,
    UpsertWatchHistoryOption,
} from './IWatchHistoryDB';
import { databaseColumns } from './databaseColumns';
@injectable()
export default class WatchHistoryDB implements IWatchHistoryDB {
    constructor(@inject('IDBOperator') private readonly op: IDBOperator) {}
    public async findByVideoFileId(videoFileId: number): Promise<WatchHistory | null> {
        const c = await this.op.getConnection();
        return await c.getRepository(WatchHistory).findOne({ where: { videoFileId } });
    }
    /**
     * 視聴位置を保存する。status が完了 (watched) なら視聴完了回数も数え、同じトランザクションで行う。
     * 完了回数は「完了していない行」の加算だけを WHERE で判定するため、同時の保存でも二重に数えない
     * @param o: UpsertWatchHistoryOption
     * @return Promise<WatchHistory> 保存後の行
     */
    public async upsert(o: UpsertWatchHistoryOption): Promise<WatchHistory> {
        const c = await this.op.getConnection();
        // find → save の read-modify-write だと UNIQUE 制約 (videoFileId) を持つ行への
        // 同時 PUT でレースが発生し 500 になるため、DB の upsert (ON CONFLICT / ON DUPLICATE KEY) で
        // 原子的に行う。userId は overwrite 対象から外し、既存行の値を保持する (新規行では null)
        await c.transaction(async manager => {
            if (o.status === 'watched') {
                // 既存行が完了していなければ 1 回分を数える (新規行は下の挿入で 1 になる)。
                // 並行する保存は、先に完了した側がコミットするまで待ち、その後の条件では一致しないため二重に数えない
                await manager
                    .getRepository(WatchHistory)
                    .increment({ videoFileId: o.videoFileId, status: Not('watched') }, 'viewCount', 1);
            }
            await manager
                .createQueryBuilder()
                .insert()
                .into(WatchHistory)
                .values({
                    videoFileId: o.videoFileId,
                    recordedId: o.recordedId,
                    userId: null,
                    position: o.position,
                    duration: o.duration,
                    status: o.status,
                    updatedAt: o.updatedAt,
                    viewCount: o.status === 'watched' ? 1 : 0,
                })
                .orUpdate(
                    databaseColumns(c, WatchHistory, ['recordedId', 'position', 'duration', 'status', 'updatedAt']),
                    databaseColumns(c, WatchHistory, ['videoFileId']),
                )
                // 挿入後に生成列を読み戻す既定動作 (updateEntity) を切る。ON CONFLICT で既存行の更新に
                // なった場合は挿入 id が無く、TypeORM が "Cannot update entity because entity id is not set
                // in the entity." で失敗して PUT が 500 になる (再生位置が一切保存されなかった)。
                // 戻り値は直後の findByVideoFileId() で読み直すので読み戻しは不要
                .updateEntity(false)
                .execute();
        });
        return (await this.findByVideoFileId(o.videoFileId))!;
    }
    public async findByVideoFileIds(ids: number[]): Promise<WatchHistory[]> {
        if (ids.length === 0) return [];
        const c = await this.op.getConnection();
        return await c.getRepository(WatchHistory).find({ where: { videoFileId: In(ids) } });
    }

    /**
     * 最後に視聴した順で視聴履歴を取得する
     * @param option: FindWatchHistoryOption
     * @return Promise<[WatchHistory[], number]> 履歴と総件数
     */
    public async findRecent(option: FindWatchHistoryOption): Promise<[WatchHistory[], number]> {
        const c = await this.op.getConnection();
        const queryBuilder = c
            .getRepository(WatchHistory)
            .createQueryBuilder('watch_history')
            .orderBy('watch_history.updatedAt', 'DESC')
            .offset(option.offset)
            .limit(option.limit);

        if (typeof option.status !== 'undefined') {
            queryBuilder.where('watch_history.status = :status', { status: option.status });
        }

        return await queryBuilder.getManyAndCount();
    }

    /**
     * 録画ごとの視聴完了回数を集計する。録画中の録画は除く (録画一覧と同じ条件)。
     * 回数が 0 の録画は含めない。並べ替えとページの切り出しは呼び出し側で全件に対して行う
     * @return Promise<RecordedViewCountRow[]>
     */
    public async findViewCountsByRecorded(): Promise<RecordedViewCountRow[]> {
        const c = await this.op.getConnection();
        const rows: { recordedId: number | string; viewCount: number | string; lastViewedAt: number | string }[] =
            await c
                .getRepository(WatchHistory)
                .createQueryBuilder('watch_history')
                .innerJoin(Recorded, 'recorded', 'recorded.id = watch_history.recordedId')
                .select('watch_history.recordedId', 'recordedId')
                .addSelect('SUM(watch_history.viewCount)', 'viewCount')
                .addSelect('MAX(watch_history.updatedAt)', 'lastViewedAt')
                .where('recorded.isRecording = :isRecording', { isRecording: false })
                .groupBy('watch_history.recordedId')
                .having('SUM(watch_history.viewCount) > 0')
                .getRawMany();

        // PostgreSQL の SUM / MAX は文字列で返るため数値へ揃える
        return rows.map(row => ({
            recordedId: Number(row.recordedId),
            viewCount: Number(row.viewCount),
            lastViewedAt: Number(row.lastViewedAt),
        }));
    }

    public async deleteByVideoFileId(videoFileId: number): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(WatchHistory).delete({ videoFileId });
    }

    public async deleteByRecordedId(recordedId: number): Promise<void> {
        const c = await this.op.getConnection();
        await c.getRepository(WatchHistory).delete({ recordedId });
    }
}
