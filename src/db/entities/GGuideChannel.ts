import { BaseEntity, Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('gguide_channel')
export default class GGuideChannel extends BaseEntity {
    @PrimaryColumn({ type: 'varchar', length: 32 })
    public gcn!: string;

    @Column('integer')
    public networkId!: number;

    @Column('integer')
    public serviceId!: number;

    @Column('text')
    public name!: string;

    @Column({ type: 'varchar', nullable: true })
    public threeDigits!: string | null;

    @Column({ type: 'varchar', length: 32, nullable: true })
    public mainGcn!: string | null;

    @Column()
    public serviceType!: string;

    @Column()
    public type!: string;

    @Column()
    public adult!: boolean;

    @Column()
    public shop!: boolean;

    @Column()
    public is4k!: boolean;

    @Column()
    public c4k!: boolean;
}
