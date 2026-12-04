import container from '../model/ModelContainer';
import { ISettingStorageModel } from '../model/storage/setting/ISettingStorageModel';
import UaUtil from './UaUtil';

/** aribb24.js (ARIB 字幕) の描画設定。DPlayer・ネイティブプレイヤーで共通に使う */
export interface Aribb24RenderOptions {
    normalFont: string;
    gaijiFont: string;
    drcsReplacement: boolean;
    forceStrokeColor?: string;
}

/**
 * aribb24.js (ARIB 字幕) 用の描画設定を、端末の設定から生成する。
 * DPlayer (DPlayerUtil) とネイティブプレイヤー (NativeVideo) が同じ見た目になるよう、ここで 1 か所に持つ。
 * @return Aribb24RenderOptions
 */
export function createAribb24Options(): Aribb24RenderOptions {
    const storageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    const config = storageModel.getSavedValue();

    // Windows Firefox では Yu Gothic や Meiryo では Canvas の垂直位置の指定がずれるため、MS Gothic を使用する #478
    const font =
        UaUtil.isWindows() === true && UaUtil.isFirefox() === true
            ? '"Windows TV MaruGothic", "MS Gothic", "Yu Gothic", sans-serif'
            : '"Windows TV MaruGothic", "Hiragino Maru Gothic Pro", "HGMaruGothicMPRO", "Yu Gothic Medium", sans-serif';

    const option: Aribb24RenderOptions = {
        normalFont: font,
        gaijiFont: font,
        drcsReplacement: true,
    };

    if (config.isForceEnableSubtitleStroke === true) {
        option.forceStrokeColor = 'black';
    }

    return option;
}
