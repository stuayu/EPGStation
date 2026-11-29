import RecordedSeriesLink, { SeriesAirType } from '../../db/entities/RecordedSeriesLink';
import SeriesBroadcast from '../../db/entities/SeriesBroadcast';
import type { SaveSeriesLink } from './ISeriesDB';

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
     * 作品に紐づく放送回を全件返す (話数ごとの放送済み・放送予定の判定に使う。収集状況の表示用の読み取り)
     * @param seriesId: number
     * @return Promise<SeriesBroadcast[]>
     */
    listBySeriesId(seriesId: number): Promise<SeriesBroadcast[]>;

    /**
     * 放送局 + 放送開始時刻で放送回を保存する (無ければ作成、あれば内容を更新する)。
     * 手動確定 (manualLock) の放送回は内容を変えず、同期時刻だけを更新する
     * @param value: SyobocalBroadcastDraft 放送回の内容
     * @param now: number 処理時刻 (ms)
     * @return Promise<SeriesBroadcast> 保存後の放送回
     */
    upsertFromSyobocal(value: SyobocalBroadcastDraft, now: number): Promise<SeriesBroadcast>;

    /**
     * 録画リンクと放送回を 1 トランザクションで保存する (解決経路の本体)。
     * 放送回の所属 (seriesId または episodeId) が既存の放送回と食い違う場合は次のように扱う:
     *  - 既存の所属が手動確定なら書き換えない。手動確定 = 放送回の manualLock、または同じ放送回を指す
     *    別録画の手動リンク。この録画は放送回を指さない (broadcastId = null)
     *  - 手動確定でなければ放送回の所属と内容を新しい作品へ移す。その放送回を指していた別作品の録画リンクは
     *    放送回から外す (所属の合わない録画が放送回を指したまま残らないようにする)
     * 所属が同じ場合は内容を更新する (手動確定の放送回は内容を変えず同期時刻だけ更新する)
     * @param link: 録画リンク。broadcastId は上の判定結果で決めるため渡さない
     * @param broadcast: 放送回の内容 (seriesId / episodeId を含む)。null なら放送回を作らず録画は放送回を指さない
     * @param now: number 処理時刻 (ms)
     * @return Promise<RecordedSeriesLink> 保存後の録画リンク
     */
    saveLinkWithBroadcast(
        link: Omit<SaveSeriesLink, 'broadcastId'>,
        broadcast: SyobocalBroadcastDraft | null,
        now: number,
    ): Promise<RecordedSeriesLink>;

    /**
     * 放送局 + 放送開始時刻から放送回を引く (放送回コメントの修復で、既存の放送回かどうかを判定する)
     * @param channelId: number
     * @param startAt: number
     * @return Promise<SeriesBroadcast | null>
     */
    findByChannelAndStart(channelId: number, startAt: number): Promise<SeriesBroadcast | null>;
    /**
     * 放送回の内容を指定した値へ戻す (修復のロールバック用)。主キーは変えない
     * @param id: number
     * @param value: SeriesBroadcastSnapshot 戻す内容
     * @return Promise<void>
     */
    updateById(id: number, value: SeriesBroadcastSnapshot): Promise<void>;
    /**
     * 放送回を削除する (修復で新規作成した放送回を取り消すため)
     * @param id: number
     * @return Promise<void>
     */
    deleteById(id: number): Promise<void>;

    // --- バックアップ / リストア (DBTools 用) ---
    findAll(): Promise<SeriesBroadcast[]>;
    restore(items: SeriesBroadcast[]): Promise<void>;
}

// ロールバック用に退避する放送回の内容 (主キー・作成時刻・局・開始時刻は変えないので含めない)
export type SeriesBroadcastSnapshot = Pick<
    SeriesBroadcast,
    | 'seriesId'
    | 'episodeId'
    | 'endAt'
    | 'syobocalPid'
    | 'syobocalTid'
    | 'syobocalChId'
    | 'subTitle'
    | 'comment'
    | 'airType'
    | 'revision'
    | 'externalUpdatedAt'
    | 'lastSyncedAt'
    | 'confidence'
    | 'source'
    | 'updatedAt'
>;
