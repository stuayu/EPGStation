import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import IBackendHealthMonitor from '../../backend/IBackendHealthMonitor';
import IBackendRegistry from '../../backend/IBackendRegistry';
import IBackendApiModel from './IBackendApiModel';

@injectable()
export default class BackendApiModel implements IBackendApiModel {
    constructor(
        @inject('IBackendRegistry') private readonly registry: IBackendRegistry,
        @inject('IBackendHealthMonitor') private readonly monitor: IBackendHealthMonitor,
    ) {}

    /**
     * 登録内容と Service プロセスの監視状態を取得する
     * @return apid.BackendInfo[]
     */
    public getBackends(): apid.BackendInfo[] {
        return this.registry.getEntries().map(({ policy }) => ({
            ...policy,
            runtime: this.monitor.getSnapshot(policy.id),
        }));
    }
}
