import { Column, Entity, PrimaryColumn } from 'typeorm';

/** 独立した保全索引。録画情報の削除時にも証跡を消さない。 */
@Entity()
export default class RecordingContinuationIndex {
    @PrimaryColumn({ type: 'integer' })
    public recordedId!: number;
    @PrimaryColumn({ type: 'integer' })
    public segmentNo!: number;
    @Column({ type: 'integer' })
    public sessionId!: number;
    @Column({ type: 'varchar', length: 16 })
    public state!: 'planned' | 'opened' | 'closed';
    @Column({ type: 'text' })
    public planJson!: string;
    @Column({ type: 'text', nullable: true })
    public identityJson!: string | null;
    @Column({ type: 'bigint', nullable: true })
    public observedSize!: number | null;
    @Column({ type: 'bigint' })
    public updatedAt!: number;
}
