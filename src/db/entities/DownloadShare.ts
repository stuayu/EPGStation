import { BaseEntity, Column, Entity, Index, PrimaryColumn } from 'typeorm';

/** 共有トークンの生値は保存しない。状態更新は revision による CAS に限定する。 */
@Entity({ name: 'download_share' })
@Index('IDX_download_share_tokenHash', ['tokenHash'], { unique: true })
@Index('IDX_download_share_recordedId', ['recordedId'])
export default class DownloadShare extends BaseEntity {
    @PrimaryColumn({ type: 'varchar', length: 36 })
    public id!: string;

    @Column({ type: 'varchar', length: 64 })
    public tokenHash!: string;

    @Column({ type: 'integer' })
    public videoFileId!: number;

    @Column({ type: 'integer' })
    public recordedId!: number;

    @Column({ type: 'integer' })
    public createdBy!: number;

    /** 発行時点のファイル同一性 (パス・ファイル情報から得た digest)。 */
    @Column({ type: 'varchar', length: 64 })
    public fileFingerprint!: string;

    @Column({ type: 'bigint' })
    public createdAt!: number;

    @Column({ type: 'bigint' })
    public expiresAt!: number;

    @Column({ type: 'text' })
    public limitsJson!: string;

    @Column({ type: 'text' })
    public stateJson!: string;

    @Column({ type: 'bigint', default: 0 })
    public revision!: number;

    @Column({ type: 'bigint', nullable: true })
    public revokedAt!: number | null;

    @Column({ type: 'varchar', length: 32, nullable: true })
    public revokedReason!: string | null;
}
