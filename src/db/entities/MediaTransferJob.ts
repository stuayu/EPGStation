import { BaseEntity, Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * レコーダーとの転送ジョブ (Move / ダビング受信)。Operator が管理し、ブラウザを閉じても継続する。
 * 状態は契約 (doc/next-gen/CONTRACTS.md §6) の集合。完了・失敗・取消後も行は残す (履歴)。
 * (deviceId, objectId) の未完了ジョブ 1 件の制約はアプリ側でトランザクション内に検査する (DB の部分一意は使わない)。
 */
@Entity({ name: 'media_transfer_job' })
@Index('IDX_media_transfer_job_state', ['state'])
@Index('IDX_media_transfer_job_device_object', ['deviceId', 'objectId'])
export default class MediaTransferJob extends BaseEntity {
    @PrimaryGeneratedColumn({ type: 'integer' }) id!: number;
    // 受信 (receive) ジョブは機器を特定できないため null
    @Column({ type: 'integer', nullable: true }) deviceId!: number | null;
    // ContentDirectory の objectId。受信ジョブは null
    @Column({ type: 'varchar', length: 191, nullable: true }) objectId!: string | null;
    // 1 始まりの resource 番号。null は既定 (原本)
    @Column({ type: 'integer', nullable: true }) resourceIndex!: number | null;
    @Column({ type: 'text' }) title!: string;
    // 'move' | 'copy' | 'receive' | 'stream' (stream は機器が配信するストリームの保存。Move ではない)
    @Column({ type: 'varchar', length: 16 }) mode!: 'move' | 'copy' | 'receive' | 'stream';
    // QUEUED / PREPARING / TRANSFERRING / VERIFYING / FINALIZING / COMPLETED / FAILED / CANCELLED / RECOVERY_REQUIRED
    @Column({ type: 'varchar', length: 32 }) state!: string;
    @Column({ type: 'bigint', nullable: true }) totalBytes!: number | null;
    @Column({ type: 'bigint', default: 0 }) transferredBytes: number = 0;
    @Column({ type: 'text', nullable: true }) outputPath!: string | null;
    @Column({ type: 'varchar', length: 64, nullable: true }) sha256!: string | null;
    // sidecar の transferId (EPGStation が採番する。受信は receiveId と同じ値)
    @Column({ type: 'varchar', length: 128, nullable: true }) sidecarTransferId!: string | null;
    // FINALIZE を送信済みか。true になった後は取消不可 (再開か手動解決だけ)
    @Column({ type: 'boolean', default: false }) finalizeSent: boolean = false;
    // 保護情報 {copyCount, known, source} (JSON 文字列)。開始前と完了後
    @Column({ type: 'text', nullable: true }) protectionBefore!: string | null;
    @Column({ type: 'text', nullable: true }) protectionAfter!: string | null;
    // 取り込みに使う番組情報の要約 (JSON 文字列: channelName / startAt / durationSec / description)
    @Column({ type: 'text', nullable: true }) meta!: string | null;
    @Column({ type: 'text', nullable: true }) error!: string | null;
    // 取り込み後の recorded id
    @Column({ type: 'integer', nullable: true }) recordedId!: number | null;
    @Column({ type: 'integer', default: 1 }) attempts: number = 1;
    @Column({ type: 'bigint' }) createdAt!: number;
    @Column({ type: 'bigint' }) updatedAt!: number;
    @Column({ type: 'bigint', nullable: true }) startedAt!: number | null;
    @Column({ type: 'bigint', nullable: true }) finishedAt!: number | null;
}
