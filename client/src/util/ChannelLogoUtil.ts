import container from '../model/ModelContainer';
import { ISettingStorageModel } from '../model/storage/setting/ISettingStorageModel';

/**
 * 局ロゴの URL を返す。「局ロゴの優先」が同梱ロゴの場合は prefer=bundled を付ける。
 * @param channelId 放送局 ID
 * @return 局ロゴの URL
 */
export function getChannelLogoSrc(channelId: number): string {
    const preference = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().channelLogoPreference;
    return preference === 'bundled' ? `./api/channels/${channelId.toString(10)}/logo?prefer=bundled` : `./api/channels/${channelId.toString(10)}/logo`;
}
