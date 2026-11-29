import { BaseEntity, Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/**
 * DTCP-IP の機器証明書と秘密鍵の登録プロファイル。
 * 証明書・秘密鍵はどちらも `ISecretCrypto.encrypt()` 済みの文字列で保存し、平文は保持しない。
 * 同時に有効 (isActive) にできるのは 1 件だけ (切り替えは DtcpCredentialProfileDB の activate() でトランザクション内に行う)
 */
@Entity({ name: 'dtcp_credential_profile' })
export default class DtcpCredentialProfile extends BaseEntity {
    @PrimaryGeneratedColumn({ type: 'integer' }) id!: number;
    // 利用者が付ける表示名
    @Column({ type: 'varchar', length: 191 }) name!: string;
    // 機器証明書 (16 進文字列を暗号化したもの)
    @Column({ type: 'text' }) certificateEnc!: string;
    // 秘密鍵 (16 進文字列を暗号化したもの)
    @Column({ type: 'text' }) privateKeyEnc!: string;
    // 証明書の SHA-256 の先頭 16 文字 (平文で持つ。画面での照合用)
    @Column({ type: 'varchar', length: 16 }) certificateFingerprint!: string;
    // 証明書の機器 ID (16 進大文字 10 桁)。証明書を検証した後にだけ保存する
    @Column({ type: 'varchar', length: 16 }) deviceId!: string;
    // 有効なプロファイル (同時に 1 件だけ)
    @Column({ type: 'boolean', default: false }) isActive: boolean = false;
    @Column({ type: 'bigint' }) createdAt!: number;
    @Column({ type: 'bigint' }) updatedAt!: number;
}
