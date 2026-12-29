import { inject, injectable } from 'inversify';
import AbstractStorageBaseModel from '../AbstractStorageBaseModel';
import IStorageOperationModel from '../IStorageOperationModel';
import { IToruDisplaySettingStorageModel, IToruDisplaySettingValue } from './IToruDisplaySettingStorageModel';
import { TORU_DISPLAY_SETTING_CHANGE_EVENT } from '../../../util/ToruDisplayTypes';

/**
 * トル数の表示設定 (ブラウザごと)。番組表の表示モードと集計範囲を保存する
 */
@injectable()
export default class ToruDisplaySettingStorageModel extends AbstractStorageBaseModel<IToruDisplaySettingValue> implements IToruDisplaySettingStorageModel {
    constructor(@inject('IStorageOperationModel') op: IStorageOperationModel) {
        super(op);
    }

    public getDefaultValue(): IToruDisplaySettingValue {
        return {
            guide: 'standard',
            countMode: 'national',
        };
    }

    /** 保存後、同じタブの表示コンポーネントにも設定変更を知らせる */
    public save(): void {
        super.save();
        if (typeof window !== 'undefined') window.dispatchEvent(new Event(TORU_DISPLAY_SETTING_CHANGE_EVENT));
    }

    public getStorageKey(): string {
        return 'ToruDisplaySetting';
    }
}
