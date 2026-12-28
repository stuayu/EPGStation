import {
    BaseEntity,
    Column,
    Entity,
    Index,
    JoinColumn,
    JoinTable,
    ManyToMany,
    OneToMany,
    OneToOne,
    PrimaryGeneratedColumn,
} from 'typeorm';
import DropLogFile from './DropLogFile';
import RecordedTag from './RecordedTag';
import Thumbnail from './Thumbnail';
import VideoFile from './VideoFile';
import type { RecordingResultStatus } from '../../util/RecordingResult';

@Entity()
@Index('IDX_recorded_startAt', ['startAt'])
@Index('IDX_recorded_channelId_startAt', ['channelId', 'startAt'])
@Index('IDX_recorded_ruleId', ['ruleId'])
@Index('IDX_recorded_programId', ['programId'])
@Index('IDX_recorded_reserveId', ['reserveId'])
@Index('IDX_recorded_isRecording', ['isRecording'])
export default class Recorded extends BaseEntity {
    @Column({ type: 'integer', nullable: true })
    public startMarginSec: number | null = null;

    @Column({ type: 'integer', nullable: true })
    public endMarginSec: number | null = null;

    @PrimaryGeneratedColumn({
        type: 'integer',
    })
    public id!: number;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public reserveId!: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public ruleId?: number | null;

    @Column({
        type: 'bigint',
        nullable: true,
    })
    public programId!: number | null;

    /** 録画開始時に既存キャッシュから取得したトル数。未取得は null */
    @Column({ type: 'integer', nullable: true })
    public toruCount!: number | null;

    /** 録画時点でトル数へ適用した基準値 */
    @Column({ type: 'integer', nullable: true })
    public toruHighlightBase!: number | null;

    /** トル数データ自体の取得時刻。録画時刻とは区別する */
    @Column({ type: 'bigint', nullable: true })
    public toruCapturedAt!: number | null;

    @Column({
        type: 'bigint',
    })
    public channelId!: number;

    /** 録画予約時点で物理チャンネルの全サービスを取得したか */
    @Column({ default: false })
    public recordAllServices: boolean = false;

    /** 全サービス録画で既定再生・解析に使う予約サービス ID のスナップショット */
    @Column({ type: 'integer', nullable: true })
    public recordedServiceId: number | null = null;

    /**
     * 録画時点の放送局名
     * 転居などで channel テーブルから放送局情報が失われても表示名を復元できるようにするため保持する
     */
    @Column({
        type: 'text',
        nullable: true,
    })
    public channelName?: string | null;

    @Column({
        type: 'text',
        nullable: true,
    })
    public halfWidthChannelName?: string | null;

    @Column({
        default: false,
    })
    public isProtected!: boolean;

    @Column({
        type: 'bigint',
    })
    public startAt!: number;

    @Column({
        type: 'bigint',
    })
    public endAt!: number;

    @Column({
        type: 'integer',
    })
    public duration!: number;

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
        nullable: true,
    })
    public description?: string | null;

    @Column({
        type: 'text',
        nullable: true,
    })
    public halfWidthDescription?: string | null;

    @Column({
        type: 'text',
        nullable: true,
    })
    public extended?: string | null;

    @Column({
        type: 'text',
        nullable: true,
    })
    public halfWidthExtended?: string | null;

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
    public genre1?: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public subGenre1?: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public genre2?: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public subGenre2?: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public genre3?: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public subGenre3?: number | null;

    @Column({
        type: 'text',
        nullable: true,
    })
    public videoType?: string | null;

    @Column({
        type: 'text',
        nullable: true,
    })
    public videoResolution?: string | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public videoStreamContent?: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public videoComponentType?: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public audioSamplingRate?: number | null;

    @Column({
        type: 'integer',
        nullable: true,
    })
    public audioComponentType?: number | null;

    @Column()
    public isRecording!: boolean;

    @Column({ type: 'text', nullable: true })
    public recordingStatus?: RecordingResultStatus | null;

    @Column({ type: 'text', nullable: true })
    public endReason?: string | null;

    @OneToMany(() => VideoFile, videoFile => videoFile.recorded)
    public videoFiles?: VideoFile[];

    @OneToMany(() => Thumbnail, thumbnail => thumbnail.recorded)
    public thumbnails?: Thumbnail[];

    @Column({
        type: 'integer',
        nullable: true,
    })
    public dropLogFileId!: number | null;

    @OneToOne(() => DropLogFile, dropLogFile => dropLogFile.id)
    @JoinColumn({
        name: 'dropLogFileId',
        referencedColumnName: 'id',
    })
    public dropLogFile?: DropLogFile | null;

    @ManyToMany(() => RecordedTag)
    @JoinTable()
    public tags!: RecordedTag[];
}
