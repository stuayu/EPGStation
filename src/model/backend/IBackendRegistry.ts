import IBackendProvider from './IBackendProvider';

/**
 * 登録済みのバックエンドを id で引けるようにする
 */
export default interface IBackendRegistry {
    /**
     * 登録済みの全バックエンドを登録順に返す
     * @return IBackendProvider[]
     */
    getAll(): IBackendProvider[];

    /**
     * id でバックエンドを返す
     * @param id: string
     * @return IBackendProvider | undefined 未登録なら undefined
     */
    get(id: string): IBackendProvider | undefined;
}
