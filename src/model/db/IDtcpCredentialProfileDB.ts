import DtcpCredentialProfile from '../../db/entities/DtcpCredentialProfile';

export default interface IDtcpCredentialProfileDB {
    /**
     * 登録済みプロファイルを id 昇順で全件取得する
     * @return Promise<DtcpCredentialProfile[]>
     */
    findAll(): Promise<DtcpCredentialProfile[]>;
    /**
     * id で 1 件取得する
     * @param id: number
     * @return Promise<DtcpCredentialProfile | null>
     */
    findById(id: number): Promise<DtcpCredentialProfile | null>;
    /**
     * 有効なプロファイルを 1 件取得する (無ければ null)
     * @return Promise<DtcpCredentialProfile | null>
     */
    findActive(): Promise<DtcpCredentialProfile | null>;
    /**
     * プロファイルを追加または更新する。isActive が true の場合は他のプロファイルを同じトランザクション内で無効にし、
     * 有効なものが同時に 2 件以上残らないようにする
     * @param profile: DtcpCredentialProfile
     * @return Promise<number> 保存したプロファイルの id
     */
    save(profile: DtcpCredentialProfile): Promise<number>;
    /**
     * プロファイルを削除する
     * @param id: number
     * @return Promise<void>
     */
    delete(id: number): Promise<void>;
}
