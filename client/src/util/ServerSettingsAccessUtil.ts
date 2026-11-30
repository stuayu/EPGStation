import container from '@/model/ModelContainer';
import IAuthApiModel from '@/model/api/auth/IAuthApiModel';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import { isServerSettingsOpenable } from './ServerSettingsAccess.mjs';

/**
 * 利用者がサーバー設定 (システム設定) 画面を開けるかを確認する。
 * 認証状態の取得に失敗したら開けないものとして扱い、導線を出さない。
 * @return Promise<boolean>
 */
export async function canOpenServerSettings(): Promise<boolean> {
    const config = container.get<IServerConfigModel>('IServerConfigModel').getConfig();
    try {
        const auth = await container.get<IAuthApiModel>('IAuthApiModel').getStatus();
        return isServerSettingsOpenable(config, auth);
    } catch {
        return false;
    }
}
