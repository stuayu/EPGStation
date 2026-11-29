import { BaseEntity, Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * 録画ごとの自動メタデータ修復の状態 (series_repair_state)。
 * 話数・放送回の欠落を補完するバッチが、どの録画をいつ試し、どう終わったか (成功 / 一時失敗 / 判定不能 など) を保持する。
 * state / reason の値は src/model/series/SeriesRepairPolicy.ts で定義する
 */
@Entity({ name: 'series_repair_state' })
@Index('IDX_series_repair_state_recorded', ['recordedId'], { unique: true })
@Index('IDX_series_repair_state_next', ['state', 'nextAttemptAt'])
export default class SeriesRepairRecord extends BaseEntity {
    @PrimaryGeneratedColumn({ type: 'integer' }) id!: number;
    @Column({ type: 'integer' }) recordedId!: number;
    // pending | running | succeeded | transient-failed | no-data | manual-locked | excluded
    @Column({ type: 'varchar', length: 32, default: 'pending' }) state: string = 'pending';
    // 直近の失敗・判定不能の理由 (rate-limited / network / timeout / source-no-data など)。成功時は null
    @Column({ type: 'varchar', length: 32, nullable: true }) reason!: string | null;
    // 連続して成功しなかった試行回数 (成功で 0 に戻す)
    @Column({ type: 'integer', default: 0 }) attemptCount: number = 0;
    @Column({ type: 'bigint', nullable: true }) lastAttemptAt!: number | null;
    // 次に試行してよい時刻。これより前は一時失敗・判定不能の録画を再試行しない
    @Column({ type: 'bigint', nullable: true }) nextAttemptAt!: number | null;
    @Column({ type: 'bigint' }) createdAt!: number;
    @Column({ type: 'bigint' }) updatedAt!: number;
}
