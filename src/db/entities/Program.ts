import { BaseEntity, Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity()
@Index('IDX_program_startAt', ['startAt'])
@Index('IDX_program_endAt', ['endAt'])
@Index('IDX_program_channelId_endAt', ['channelId', 'endAt'])
export default class Program extends BaseEntity {
    @PrimaryColumn({
        type: 'bigint',
        unique: true,
    })
    public id!: number;

    // NULL は従来のチューナー由来。外部番組の識別子は専用の対応表で管理する。
    @Column({ type: 'varchar', length: 16, nullable: true })
    public source!: string | null;

    @Column({
        type: 'bigint',
    })
    public updateTime!: number;

    @Column({
        type: 'bigint',
    })
    public channelId!: number;

    @Column({
        type: 'bigint',
    })
    public eventId!: number;

    @Column({
        type: 'integer',
    })
    public serviceId!: number;

    @Column({
        type: 'integer',
    })
    public networkId!: number;

    @Column({
        type: 'bigint',
    })
    public startAt!: number;

    @Column({
        type: 'bigint',
    })
    public endAt!: number;

    @Column({ type: 'bigint', nullable: true })
    public eitReceivedAt!: number | null;

    @Column({ type: 'bigint', nullable: true })
    public eitStartAt!: number | null;

    @Column({ type: 'bigint', nullable: true })
    public eitEndAt!: number | null;

    @Column({ type: 'boolean', default: false })
    public eitDurationUndefined!: boolean;

    @Column({
        type: 'integer',
        select: false,
    })
    public startHour!: number;

    @Column({
        type: 'integer',
        select: false,
    })
    public week!: number;

    @Column({
        type: 'integer',
    })
    public duration!: number;

    @Column()
    public isFree!: boolean;

    @Column({
        type: 'text',
    })
    public name!: string; // 番組名 (表示用)

    @Column({
        type: 'text',
    })
    public halfWidthName!: string; // 番組名 (検索用)

    @Column({
        type: 'text',
    })
    public shortName!: string; // 番組名 (重複チェック用)

    @Column({
        type: 'text',
        nullable: true,
    })
    public description!: string | null;

    @Column({
        type: 'text',
        nullable: true,
    })
    public halfWidthDescription!: string | null;

    @Column({
        type: 'text',
        nullable: true,
    })
    public extended!: string | null;

    @Column({
        type: 'text',
        nullable: true,
    })
    public halfWidthExtended!: string | null;

    @Column({
        type: 'text',
        nullable: true,
    })
    public rawExtended!: string | null;

    @Column({
        type: 'text',
        nullable: true,
    })
    public rawHalfWidthExtended!: string | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public genre1!: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public subGenre1!: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public genre2!: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public subGenre2!: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public genre3!: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public subGenre3!: number | null;

    @Column()
    public channelType!: string; // GR BS CS SKY NW1 NW2 NW3 NW4 NW5 NW6

    @Column()
    public channel!: string;

    @Column({
        type: 'text',
        nullable: true,
    })
    public videoType!: string | null;

    @Column({
        type: 'text',
        nullable: true,
    })
    public videoResolution!: string | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public videoStreamContent!: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public videoComponentType!: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public audioSamplingRate!: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public audioComponentType!: number | null;

    /**
     * Mirakurun の Program.audios[] を JSON 文字列で保持する
     * audioSamplingRate / audioComponentType は主音声のみの互換用で、
     * 二か国語 (デュアルモノラル) や複数音声 ES の判別にはこちらを使う
     */
    @Column({
        type: 'text',
        nullable: true,
    })
    public audios!: string | null;
}
