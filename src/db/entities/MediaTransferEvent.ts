import { BaseEntity, Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import MediaTransferJob from './MediaTransferJob';

/** 転送ジョブの状態遷移と重要な出来事の履歴 */
@Entity({ name: 'media_transfer_event' })
@Index('IDX_media_transfer_event_job', ['jobId', 'id'])
export default class MediaTransferEvent extends BaseEntity {
    @PrimaryGeneratedColumn({ type: 'integer' }) id!: number;
    @Column({ type: 'integer' }) jobId!: number;
    @Column({ type: 'bigint' }) at!: number;
    @Column({ type: 'varchar', length: 32 }) state!: string;
    @Column({ type: 'text', nullable: true }) message!: string | null;

    @ManyToOne(() => MediaTransferJob, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'jobId' })
    public job?: MediaTransferJob;
}
