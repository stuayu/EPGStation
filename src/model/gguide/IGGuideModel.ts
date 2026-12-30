import type { GGuideProgramDetail, GGuideStatus } from '../../../api';
import type Program from '../../db/entities/Program';
import type IChannelTypeIndex from '../db/IChannelTypeHash';
import type { GuideSnapshot } from './GGuideClient';

export default interface IGGuideModel {
    snapshot(): Promise<GuideSnapshot | undefined>;
    refresh(index: IChannelTypeIndex, now: number): Promise<boolean>;
    status(): Promise<GGuideStatus>;
    detail(program: Pick<Program, 'id' | 'source'>): Promise<GGuideProgramDetail | undefined>;
}
