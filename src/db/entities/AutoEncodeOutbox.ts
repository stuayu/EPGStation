import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

// Independent evidence: deleting a recording must not cascade a delivery tombstone.
@Entity()
@Index('auto_encode_dispatch', ['owner', 'state', 'recordedId'])
export default class AutoEncodeOutbox {
    @PrimaryColumn({ type: 'integer' }) public recordedId!: number;
    @Column({ type: 'varchar', length: 36, unique: true }) public delivery!: string;
    @Column({ type: 'varchar', length: 36, nullable: true }) public owner!: string | null;
    @Column({ type: 'varchar', length: 36, nullable: true }) public ledger!: string | null;
    @Column({ type: 'varchar', length: 12 }) public state!: 'pending' | 'accepted' | 'review' | 'retired';
    @Column({ type: 'varchar', length: 64 }) public digest!: string;
    @Column({ type: 'varchar', length: 90, nullable: true }) public reviewRecord!: string | null;
    @Column({ type: 'text' }) public payload!: string;
    @Column({ type: 'text', nullable: true }) public acceptedIds!: string | null;
}
