import * as apid from '../../../../api';

export default interface IBackendApiModel {
    /** 登録済みバックエンドと Service の監視状態を返す */
    getBackends(): apid.BackendInfo[];
}
