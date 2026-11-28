import { SeriesAirType } from '../../db/entities/RecordedSeriesLink';
import SeriesBroadcast from '../../db/entities/SeriesBroadcast';

/**
 * しょぼいカレンダーの放送予定から組み立てた放送回 1 件分の内容
 */
export interface SyobocalBroadcastDraft {
    seriesId: number;
    // 話数が決まらない放送は null
    episodeId: number | null;
    // EPGStation の放送局 ID (放送回の一意キーの一部)
    channelId: number;
    // 放送開始時刻 (ms)。しょぼいカレンダーの StTime (放送回の一意キーの一部)
    startAt: number;
    endAt: number | null;
    syobocalPid: number | null;
    syobocalTid: number | null;
    syobocalChId: number | null;
    subTitle: string | null;
    comment: string | null;
    airType: SeriesAirType;
    revision: number | null;
    externalUpdatedAt: number | null;
    confidence: number;
}

export default interface ISeriesBroadcastDB {
    /**
     * ID を指定して放送回 1 件を取得する
     * @param id: number
     * @return Promise<SeriesBroadcast | null>
     */
    findById(id: number): Promise<SeriesBroadcast | null>;
    findByIds(ids: number[]): Promise<SeriesBroadcast[]>;

    /**
     * 放送局 + 放送開始時刻で放送回を保存する (無ければ作成、あれば内容を更新する)。
     * 手動確定 (manualLock) の放送回は内容を変えず、同期時刻だけを更新する
     * @param value: SyobocalBroadcastDraft 放送回の内容
     * @param now: number 処理時刻 (ms)
     * @return Promise<SeriesBroadcast> 保存後の放送回
     */
    upsertFromSyobocal(value: SyobocalBroadcastDraft, now: number): Promise<SeriesBroadcast>;

    // --- バックアップ / リストア (DBTools 用) ---
    findAll(): Promise<SeriesBroadcast[]>;
    restore(items: SeriesBroadcast[]): Promise<void>;
}
