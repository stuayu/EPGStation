import { BaseEntity, Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'download_share_control' })
export default class DownloadShareControl extends BaseEntity {
    @PrimaryColumn({ type: 'integer' })
    public id!: number;

    @Column({ type: 'boolean' })
    public stopped!: boolean;
}
