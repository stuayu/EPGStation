import { BaseEntity, Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import ExternalDevice from './ExternalDevice';

/**
 * 外部機器の ContentDirectory の 1 件 (フォルダまたは録画) のキャッシュ。
 * 機器が消えても行は消さない。全件同期が完了したときに限り、今回見えなかった行へ stale を立てる
 */
@Entity({ name: 'external_item' })
@Index('IDX_external_item_device_object', ['deviceId', 'objectId'], { unique: true })
@Index('IDX_external_item_device_parent', ['deviceId', 'parentId'])
export default class ExternalItem extends BaseEntity {
    @PrimaryGeneratedColumn({ type: 'integer' }) id!: number;
    @Column({ type: 'integer' }) deviceId!: number;
    // ContentDirectory の objectId。機器ごとに一意
    @Column({ type: 'varchar', length: 191 }) objectId!: string;
    // 親フォルダの objectId。ルートは '0'
    @Column({ type: 'varchar', length: 191 }) parentId!: string;
    // 'container' | 'item'
    @Column({ type: 'varchar', length: 16 }) kind!: 'container' | 'item';
    @Column({ type: 'text' }) title!: string;
    @Column({ type: 'text', nullable: true }) upnpClass!: string | null;
    // DIDL の要約 (JSON 文字列)。生の XML は保存しない
    @Column({ type: 'text' }) metadata!: string;
    // 残りコピー回数 {copyCount, known, source} (JSON 文字列)。フォルダは null
    @Column({ type: 'text', nullable: true }) protection!: string | null;
    // 配信リソースの要約 (JSON 文字列)。機器が返した URL は保存しない
    @Column({ type: 'text' }) resources!: string;
    @Column({ type: 'integer', nullable: true }) durationSec!: number | null;
    @Column({ type: 'bigint', nullable: true }) startAt!: number | null;
    @Column({ type: 'text', nullable: true }) channelName!: string | null;
    // 最後に全件・部分同期のどちらかで見えた同期 id
    @Column({ type: 'bigint' }) lastSeenSyncId!: number;
    // 全件同期で見えなくなったことを示す (削除はしない)
    @Column({ type: 'boolean', default: false }) stale: boolean = false;
    @Column({ type: 'bigint' }) updatedAt!: number;

    @ManyToOne(() => ExternalDevice, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'deviceId' })
    public device?: ExternalDevice;
}
