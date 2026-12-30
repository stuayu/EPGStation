import { BaseEntity, Column, Entity, Index, JoinColumn, OneToOne, PrimaryColumn } from 'typeorm';
import Program from './Program';

@Entity('gguide_program')
@Index(['channelId', 'startAt'], { unique: true })
export default class GGuideProgram extends BaseEntity {
    @PrimaryColumn('bigint')
    public programId!: number;

    @Column({ length: 32 })
    public gcn!: string;

    @Column({ length: 64 })
    public eid!: string;

    @Column('bigint')
    public channelId!: number;

    @Column('bigint')
    public startAt!: number;

    @OneToOne(() => Program, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'programId' })
    public program?: Program;
}
