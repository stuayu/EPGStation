import { inject, injectable } from 'inversify';
import AbstractStorageBaseModel from '../AbstractStorageBaseModel';
import IStorageOperationModel from '../IStorageOperationModel';
import { IToruDisplaySettingStorageModel, IToruDisplaySettingValue } from './IToruDisplaySettingStorageModel';

/**
 * トル数の表示設定 (端末ごと)。番組表の表示モードを保存する
 */
@injectable()
export default class ToruDisplaySettingStorageModel extends AbstractStorageBaseModel<IToruDisplaySettingValue> implements IToruDisplaySettingStorageModel {
    constructor(@inject('IStorageOperationModel') op: IStorageOperationModel) {
        super(op);
    }

    public getDefaultValue(): IToruDisplaySettingValue {
        return {
            guide: 'standard',
        };
    }

    public getStorageKey(): string {
        return 'ToruDisplaySetting';
    }
}
