import { BaseEntity, Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import ExternalItem from './ExternalItem';
import { SeriesMatchMethod } from './RecordedSeriesLink';

export type ExternalSeriesMatchMethod = SeriesMatchMethod | 'broadcast';

@Entity({ name: 'external_series_link' })
@Index('IDX_external_series_link_item', ['externalItemId'], { unique: true })
@Index('IDX_external_series_link_series', ['seriesId'])
export default class ExternalSeriesLink extends BaseEntity {
    @PrimaryGeneratedColumn({ type: 'integer' }) id!: number;
    @Column({ type: 'integer' }) externalItemId!: number;
    @Column({ type: 'integer' }) seriesId!: number;
    @Column({ type: 'integer', nullable: true }) episodeId!: number | null;
    @Column({ type: 'text' }) matchMethod!: ExternalSeriesMatchMethod;
    @Column({ type: 'real' }) confidence!: number;
    @Column({ type: 'boolean', default: false }) manualLock: boolean = false;
    @Column({ type: 'varchar', length: 64 }) sourceHash!: string;
    @Column({ type: 'bigint' }) createdAt!: number;
    @Column({ type: 'bigint' }) updatedAt!: number;

    @ManyToOne(() => ExternalItem, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'externalItemId' })
    public externalItem?: ExternalItem;
}
