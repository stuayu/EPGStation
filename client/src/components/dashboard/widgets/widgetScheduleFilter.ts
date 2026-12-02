import ChannelServiceUtil from '../../../model/channels/ChannelServiceUtil';
import { isNonProgramTitle, isUpcomingProgramInRange, mergeSameProgramRows } from '../../../model/channels/ProgramScheduleUtil';

interface ScheduleChannelService {
    type?: number;
}

export { isNonProgramTitle, isUpcomingProgramInRange, mergeSameProgramRows };

/**
 * 映像・音声サービスを放送予定ウィジェットへ表示するかを判定する。
 */
export function isDisplayableScheduleService(channel: ScheduleChannelService): boolean {
    return ChannelServiceUtil.isAudioVideoService(channel.type);
}
