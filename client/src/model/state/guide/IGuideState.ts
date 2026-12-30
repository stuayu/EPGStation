import * as apid from '../../../../../api';
import { ToruCountItem } from '../../api/toru/ToruTypes';
import { ToruCountDisplayMode, ToruGuideDisplayMode } from '../../../util/ToruDisplayTypes';

export interface FetchGuideOption {
    type?: apid.ChannelType;
    region?: apid.BroadcastRegionId; // 地域別番組表の地域 id
    affiliation?: apid.BroadcastAffiliationId; // 系列別番組表の系列 id
    channelId?: apid.ChannelId;
    time?: string; // YYMMddhh
    length: number;
    isHalfWidth: boolean;
}

/**
 * 表示範囲情報
 */
export interface DisplayRange {
    baseWidth: number;
    baseHeight: number;
    maxWidth: number;
    maxHeight: number;
    offsetWidth: number;
    offsetHeight: number;
}

/**
 * 番組 DOM データ
 */
export interface ProgramDomItem {
    element: HTMLElement;
    top: number;
    left: number;
    height: number;
    isVisible: boolean;
    isMounted: boolean;
    genreLv1?: apid.ProgramGenreLv1;
}

/**
 * 番組表の中の番組の位置
 */
export interface ProgramPosition {
    /** 列 (0 始まり) */
    left: number;
    /** 表示開始からの分 */
    top: number;
    /** 長さ (分) */
    height: number;
    element: HTMLElement;
}

export default interface IGuideState {
    clearDate(): void;
    setDisplayRange(baseSize: DisplayRange): void;
    fetchGuide(option: FetchGuideOption): Promise<boolean>;
    appendGuide(option: FetchGuideOption): Promise<boolean>;
    createProgramDoms(isSingleStation: boolean): void;
    getProgramPosition(programId: apid.ProgramId): ProgramPosition | null;
    setReminderProgramIds(programIds: number[]): void;
    /** EDCB で予約済み (有効) の番組の印を更新する */
    setEdcbProgramIds(programIds: number[]): void;
    updateVisible(content: HTMLElement): void;
    updateGenre(): void;
    updateReserves(): void;
    /** 番組表に載っている番組 ID */
    getProgramIds(): apid.ProgramId[];
    /** トル数表示モード変更 (部分更新) */
    setToruDisplayMode(mode: ToruGuideDisplayMode): void;
    setToruCountDisplayMode(mode: ToruCountDisplayMode): void;
    /** トル数の取得結果を反映 (番組表の再生成はしない) */
    applyToruCounts(programIds: apid.ProgramId[], getCount: (programId: apid.ProgramId) => ToruCountItem | undefined): void;
    getChannels(): apid.ScheduleChannleItem[];
    getChannelsLength(): number;
    getStartAt(): apid.UnixtimeMS;
    getTimes(): number[];
    getTimesLength(): number;
    getProgramDoms(): ProgramDomItem[];
    getTitle(type?: string, includeDate?: boolean): string;
    getSingleStationTitle(): string;
}
