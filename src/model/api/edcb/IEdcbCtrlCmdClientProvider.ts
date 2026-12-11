import ICtrlCmdClient from './ctrlcmd/ICtrlCmdClient';

/**
 * CtrlCmd クライアントの生成元。設定 (edcb.ctrlUrl) は呼び出しのたびに
 * 読み直してクライアントを作る (config はホットリロードされるため)。
 * テストでは差し替えてよい
 */
export default interface IEdcbCtrlCmdClientProvider {
    /**
     * 設定から CtrlCmd クライアントを作る。未設定は EdcbIsNotConfigured、
     * tcp:// 以外・解析不能は EdcbUrlIsInvalid を投げる
     * @return ICtrlCmdClient
     * @throws Error
     */
    create(): ICtrlCmdClient;
}
