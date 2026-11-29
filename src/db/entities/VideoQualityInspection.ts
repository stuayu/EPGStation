import { BaseEntity, Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * 動画ファイルごとの録画品質の自動検査結果 (video_quality_inspection)。
 * 品質検査バッチ (SERIES-05) が、どのファイルをいつ検査し、どう終わったかを保持する。
 * 状態・理由の値は src/model/series/SeriesQualityInspectionPolicy.ts で定義する。
 * fileSize / fileMtimeMs は検査したときのファイルの値で、変化していれば旧い結果は使わない
 */
@Entity({ name: 'video_quality_inspection' })
@Index('IDX_video_quality_inspection_video_file', ['videoFileId'], { unique: true })
@Index('IDX_video_quality_inspection_recorded', ['recordedId'])
@Index('IDX_video_quality_inspection_next', ['state', 'nextAttemptAt'])
export default class VideoQualityInspectionRecord extends BaseEntity {
    @PrimaryGeneratedColumn({ type: 'integer' }) id!: number;
    @Column({ type: 'integer' }) videoFileId!: number;
    @Column({ type: 'integer' }) recordedId!: number;
    // pending | running | inspected | transient-failed | storage-offline | analysis-failed | excluded
    @Column({ type: 'varchar', length: 32, default: 'pending' }) state: string = 'pending';
    // 直近の失敗理由 (timeout / ffprobe-error / missing-file / storage-offline など)。成功時は null
    @Column({ type: 'varchar', length: 32, nullable: true }) reason!: string | null;
    // 検査したときのファイルサイズ (byte) と更新時刻 (ms)。いずれかが変わったら再検査する
    @Column({ type: 'bigint', nullable: true }) fileSize!: number | null;
    @Column({ type: 'bigint', nullable: true }) fileMtimeMs!: number | null;
    // 判定ロジックの版 (QUALITY_INSPECTION_ANALYSIS_VERSION)。版が違う行は再検査する
    @Column({ type: 'integer', default: 0 }) analysisVersion: number = 0;
    // 検査結果の要約 (JSON 文字列)。inspection の各項目・コンテナ・コーデック・再生時間など
    @Column({ type: 'text', nullable: true }) summaryJson!: string | null;
    // 連続して成功しなかった試行回数 (成功で 0 に戻す)
    @Column({ type: 'integer', default: 0 }) attemptCount: number = 0;
    @Column({ type: 'bigint', nullable: true }) lastAttemptAt!: number | null;
    // 次に試行してよい時刻。これより前は失敗・保存先オフラインのファイルを再検査しない
    @Column({ type: 'bigint', nullable: true }) nextAttemptAt!: number | null;
    @Column({ type: 'bigint', nullable: true }) inspectedAt!: number | null;
    @Column({ type: 'bigint' }) createdAt!: number;
    @Column({ type: 'bigint' }) updatedAt!: number;
}
