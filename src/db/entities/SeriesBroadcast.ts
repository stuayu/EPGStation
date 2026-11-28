import { BaseEntity, Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { SeriesAirType } from './RecordedSeriesLink';

/**
 * 放送回 (放送局 + 放送開始時刻で決まる 1 回分の放送)。
 *
 * 放送回コメント (しょぼいカレンダーの ProgComment) や放送回サブタイトルは「放送局ごと・放送日時ごと」の
 * 情報であり、同じ話数でも放送局が違えば内容が違う (定刻放送 / 30分繰り下げ など)。
 * そのため SeriesEpisode (話数) へは持たせず、ここへ放送回単位で保存する。
 * 録画は RecordedSeriesLink.broadcastId でこの放送回を指す。
 *
 * 系列キー局の放送予定で代用した照合 (viaKeyStation / 遅れ放送) の内容は別の放送回のものなので、
 * ここへは保存しない (話数の推定にだけ使う)
 */
@Entity({ name: 'series_broadcast' })
@Index('IDX_series_broadcast_channel_start', ['channelId', 'startAt'], { unique: true })
@Index('IDX_series_broadcast_series', ['seriesId'])
@Index('IDX_series_broadcast_episode', ['episodeId'])
@Index('IDX_series_broadcast_pid', ['syobocalPid'])
export default class SeriesBroadcast extends BaseEntity {
    @PrimaryGeneratedColumn({ type: 'integer' }) id!: number;
    @Column({ type: 'integer' }) seriesId!: number;
    // 話数が決まらない放送 (特番など) は null
    @Column({ type: 'integer', nullable: true }) episodeId!: number | null;
    // 放送局 (EPGStation の channelId)。channelId は networkId * 100000 + serviceId で int を超えるため bigint
    @Column({ type: 'bigint' }) channelId!: number;
    // 放送開始時刻 (ms)。しょぼいカレンダーの StTime を使う
    @Column({ type: 'bigint' }) startAt!: number;
    @Column({ type: 'bigint', nullable: true }) endAt!: number | null;
    // しょぼいカレンダーの ProgItem 識別子 (PID)
    @Column({ type: 'integer', nullable: true }) syobocalPid!: number | null;
    @Column({ type: 'integer', nullable: true }) syobocalTid!: number | null;
    // 問い合わせに使った しょぼいカレンダーの放送局 ID (ChID)
    @Column({ type: 'integer', nullable: true }) syobocalChId!: number | null;
    // 放送回サブタイトル (この放送の内容)
    @Column({ type: 'text', nullable: true }) subTitle!: string | null;
    // 放送回コメント (ProgComment。「定刻放送」「30分繰り下げ」等)
    @Column({ type: 'text', nullable: true }) comment!: string | null;
    // 手動で書いた放送回コメント。manualLock が true のときだけ表示に使う
    @Column({ type: 'text', nullable: true }) manualComment!: string | null;
    @Column({ default: false }) manualLock: boolean = false;
    // 放送種別 (decideAirType と同じ値)。MySQL のマイグレーションは varchar(32) で作るため、エンティティも揃える
    @Column({ type: 'varchar', length: 32, default: 'unknown' }) airType: SeriesAirType = 'unknown';
    // しょぼいカレンダーの改訂番号 (取れない場合は null)
    @Column({ type: 'integer', nullable: true }) revision!: number | null;
    // しょぼいカレンダー側の最終更新時刻 (ms)
    @Column({ type: 'bigint', nullable: true }) externalUpdatedAt!: number | null;
    @Column({ type: 'bigint', nullable: true }) lastSyncedAt!: number | null;
    // この放送回を特定した確度 (RecordedSeriesLink.confidence と同じ尺度)
    @Column({ type: 'real', default: 0 }) confidence: number = 0;
    // 出所 ('syobocal': 放送予定から取得)
    @Column({ type: 'text', nullable: true }) source!: string | null;
    @Column({ type: 'bigint' }) createdAt!: number;
    @Column({ type: 'bigint' }) updatedAt!: number;
}
