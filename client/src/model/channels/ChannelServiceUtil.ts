/**
 * ARIB の service_type が映像・音声系サービスを示すかを返す。
 * service_type 不明時は既存チャンネルと互換性を保って対象に含める。
 */
export default class ChannelServiceUtil {
    public static isAudioVideoService(serviceType?: number): boolean {
        switch (serviceType) {
            case 0x01:
            case 0x02:
            case 0xa1:
            case 0xa2:
            case 0xa5:
            case 0xa6:
            case 0xad:
            case null:
            case undefined:
                return true;
            default:
                return false;
        }
    }
}
