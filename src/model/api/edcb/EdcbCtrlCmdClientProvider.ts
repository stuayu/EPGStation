import { inject, injectable } from 'inversify';
import IConfiguration from '../../IConfiguration';
import { CtrlCmdClient, parseCtrlUrl } from './ctrlcmd/CtrlCmdClient';
import ICtrlCmdClient from './ctrlcmd/ICtrlCmdClient';
import { EDCB_NOT_CONFIGURED, EDCB_URL_INVALID } from './EdcbClient';
import IEdcbCtrlCmdClientProvider from './IEdcbCtrlCmdClientProvider';

/**
 * edcb.ctrlUrl (例: tcp://127.0.0.1:4510) から CtrlCmd クライアントを作る。
 * 設定は実行のたびに読み直す (config はホットリロードされるため)。
 * 未設定は EdcbIsNotConfigured、tcp:// 以外・解析不能は EdcbUrlIsInvalid を投げる
 * (どちらも resolveEdcbErrorStatus は 503 に解決する)。
 */
@injectable()
export default class EdcbCtrlCmdClientProvider implements IEdcbCtrlCmdClientProvider {
    private configuration: IConfiguration;

    constructor(@inject('IConfiguration') configuration: IConfiguration) {
        this.configuration = configuration;
    }

    /**
     * 設定からクライアントを作る
     * @return ICtrlCmdClient
     * @throws Error
     */
    public create(): ICtrlCmdClient {
        const raw = this.configuration.getConfig().edcb?.ctrlUrl;
        if (typeof raw !== 'string' || raw.trim() === '') {
            throw new Error(EDCB_NOT_CONFIGURED);
        }

        let endpoint;
        try {
            endpoint = parseCtrlUrl(raw);
        } catch (_err) {
            throw new Error(EDCB_URL_INVALID);
        }

        return new CtrlCmdClient(endpoint);
    }
}
