import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** Independent immutable proof; retained after deletion of the recording.
 * One alternative publication per original receipt until chain support exists. */
@Entity()
export default class StorageRecoveryRepublishReceipt {
    @PrimaryGeneratedColumn({ type: 'integer' })
    public id!: number;

    @Column({ type: 'integer', unique: true })
    public receiptId!: number;

    @Column({ type: 'integer' })
    public recordedId!: number;

    @Column({ type: 'integer' })
    public videoFileId!: number;

    @Column({ type: 'bigint' })
    public verifiedAt!: number;

    @Column({ type: 'text' })
    public originalEvidenceJson!: string;

    @Column({ type: 'text' })
    public evidenceJson!: string;
}
