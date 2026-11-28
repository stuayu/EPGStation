import { injectable, multiInject } from 'inversify';
import IBackendProvider from './IBackendProvider';
import IBackendRegistry from './IBackendRegistry';

/**
 * 'IBackendProvider' として bind された全バックエンドを保持する。
 * id の重複は登録時に例外にする (同じ id が二つあると経路の選択が不定になるため)。
 */
@injectable()
export default class BackendRegistry implements IBackendRegistry {
    private providers = new Map<string, IBackendProvider>();

    constructor(@multiInject('IBackendProvider') providers: IBackendProvider[]) {
        for (const provider of providers) {
            if (this.providers.has(provider.id) === true) {
                throw new Error(`BackendIdIsDuplicated: ${provider.id}`);
            }
            this.providers.set(provider.id, provider);
        }
    }

    /**
     * 登録済みの全バックエンドを登録順に返す
     * @return IBackendProvider[]
     */
    public getAll(): IBackendProvider[] {
        return [...this.providers.values()];
    }

    /**
     * id でバックエンドを返す
     * @param id: string
     * @return IBackendProvider | undefined
     */
    public get(id: string): IBackendProvider | undefined {
        return this.providers.get(id);
    }
}
