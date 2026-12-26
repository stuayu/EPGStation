import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** 録画を削除しても保留原本の所在を失わない独立した復旧証跡。 */
@Entity()
export default class StorageRecoveryReceipt {
    @PrimaryGeneratedColumn({ type: 'integer' })
    public id!: number;

    @Column({ type: 'integer', unique: true })
    public videoFileId!: number;

    @Column({ type: 'integer' })
    public recordedId!: number;

    @Column({ type: 'bigint' })
    public verifiedAt!: number;

    @Column({ type: 'text' })
    public evidenceJson!: string;

    @Column({ type: 'varchar', length: 16, default: 'retained' })
    public reclaimState: string = 'retained';

    @Column({ type: 'bigint', nullable: true })
    public reclaimStartedAt: number | null = null;

    @Column({ type: 'bigint', nullable: true })
    public reclaimedAt: number | null = null;

    @Column({ type: 'bigint', nullable: true })
    public reviewedAt: number | null = null;
}
