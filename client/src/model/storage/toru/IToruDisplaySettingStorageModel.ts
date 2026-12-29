import { ToruCountDisplayMode, ToruGuideDisplayMode } from '../../../util/ToruDisplayTypes';
import IStorageBaseModel from '../IStorageBaseModel';

export interface IToruDisplaySettingValue {
    guide: ToruGuideDisplayMode;
    countMode: ToruCountDisplayMode;
}

export type IToruDisplaySettingStorageModel = IStorageBaseModel<IToruDisplaySettingValue>;
