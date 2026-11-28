import { BaseEntity, Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** キャプチャに付けるタグ。captureId + tag は一意 */
@Entity({ name: 'capture_tag' })
@Index('IDX_capture_tag_unique', ['captureId', 'tag'], { unique: true })
@Index('IDX_capture_tag_tag', ['tag'])
export default class CaptureTag extends BaseEntity {
    @PrimaryGeneratedColumn({ type: 'integer' }) id!: number;
    @Column({ type: 'integer' }) captureId!: number;
    @Column({ type: 'varchar', length: 64 }) tag!: string;
}
