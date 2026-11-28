import IAuthModel from '../../auth/IAuthModel';

/**
 * DTCP-IP 認証情報の操作者。監査ログと reveal の再認証に使う
 */
export interface DtcpCredentialActor {
    // ログイン中のユーザー id。認証無効時は null
    userId: number | null;
    // 表示名 (監査ログ用)。認証無効時は空文字
    name: string;
    // 認証機能が有効か (false のとき reveal は拒否される)
    authEnabled: boolean;
}

/**
 * リクエストの Cookie から操作者を解決する。
 * 認証有効時はシステム管理者のセッションだけを通す (AuthGuard でも同じ判定をしているが、
 * 監査ログへ名前を書くためにセッションを読み直す)
 * @param authModel: IAuthModel
 * @param token: string | null セッション Cookie の値
 * @return Promise<DtcpCredentialActor>
 */
export const resolveDtcpCredentialActor = async (
    authModel: IAuthModel,
    token: string | null,
): Promise<DtcpCredentialActor> => {
    if (authModel.isEnabled() === false) {
        return { userId: null, name: '', authEnabled: false };
    }
    const payload = await authModel.verify(token);
    if (payload === null) throw new Error('Unauthorized');
    if (payload.role !== 'admin') throw new Error('Forbidden');

    return { userId: payload.uid, name: payload.name, authEnabled: true };
};
