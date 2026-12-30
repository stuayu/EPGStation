import { BaseEntity, Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ name: 'download_share_audit' })
@Index('IDX_download_share_audit_time', ['occurredAt', 'id'])
@Index('IDX_download_share_audit_share', ['shareId', 'occurredAt', 'id'])
export default class DownloadShareAudit extends BaseEntity {
    @PrimaryGeneratedColumn({ type: 'integer' })
    public id!: number;
    @Column({ type: 'bigint' })
    public occurredAt!: number;
    @Column({ type: 'varchar', length: 32 })
    public event!: string;
    @Column({ type: 'varchar', length: 36, nullable: true })
    public shareId!: string | null;
    @Column({ type: 'integer', nullable: true })
    public recordedId!: number | null;
    @Column({ type: 'integer', nullable: true })
    public actorId!: number | null;
    @Column({ type: 'varchar', length: 64, nullable: true })
    public ipGroup!: string | null;
    @Column({ type: 'varchar', length: 32, nullable: true })
    public reason!: string | null;
    @Column({ type: 'integer', nullable: true })
    public status!: number | null;
    @Column({ type: 'bigint', default: 0 })
    public bytes!: number;
}
