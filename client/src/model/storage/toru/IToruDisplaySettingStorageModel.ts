import { ToruGuideDisplayMode } from '../../../util/ToruDisplayTypes';
import IStorageBaseModel from '../IStorageBaseModel';

export interface IToruDisplaySettingValue {
    guide: ToruGuideDisplayMode;
}

export type IToruDisplaySettingStorageModel = IStorageBaseModel<IToruDisplaySettingValue>;
