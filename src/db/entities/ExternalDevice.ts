import { BaseEntity, Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * DLNA で見つかった外部機器 (録画機など) のキャッシュ。
 * 機器は消さない。見つからなくなったときは online を false にするだけで、行は残す
 * (一時的な電源断や LAN の一時的な不通で一覧が消えないようにするため)
 */
@Entity({ name: 'external_device' })
@Index('IDX_external_device_udn', ['udn'], { unique: true })
export default class ExternalDevice extends BaseEntity {
    @PrimaryGeneratedColumn({ type: 'integer' }) id!: number;
    // UPnP の UDN (uuid:...)。機器の同一性はこれで判定する
    @Column({ type: 'varchar', length: 191 }) udn!: string;
    @Column({ type: 'text' }) friendlyName!: string;
    @Column({ type: 'text', nullable: true }) manufacturer!: string | null;
    @Column({ type: 'text', nullable: true }) modelName!: string | null;
    @Column({ type: 'text', nullable: true }) modelNumber!: string | null;
    // sidecar の DlnaDevice は firmware を返さないため、現状は常に null
    @Column({ type: 'text', nullable: true }) firmware!: string | null;
    // 機器記述 URL (SSDP の LOCATION)。以後の RPC で機器を指す値
    @Column({ type: 'text' }) location!: string;
    // pydtcpip の機器プロファイル名
    @Column({ type: 'varchar', length: 64 }) profile!: string;
    // 機器の能力 (JSON 文字列。例: {"profileUnverified": true})
    @Column({ type: 'text' }) capabilities!: string;
    @Column({ type: 'boolean', default: false }) online: boolean = false;
    @Column({ type: 'bigint', nullable: true }) lastSeenAt!: number | null;
    @Column({ type: 'bigint', nullable: true }) lastSyncedAt!: number | null;
    @Column({ type: 'bigint' }) createdAt!: number;
    @Column({ type: 'bigint' }) updatedAt!: number;
}
