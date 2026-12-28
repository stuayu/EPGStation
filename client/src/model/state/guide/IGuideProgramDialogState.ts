import * as apid from '../../../../../api';
import { ReserveType } from './IGuideReserveUtil';

export interface ProgramDialogReseveItem {
    type: ReserveType;
    reserveId: apid.ReserveId;
    ruleId?: apid.RuleId;
}

/** 同じ番組を別の局で選べる候補 (同時放送・遅れネット)。候補が 2 つ以上のときだけダイアログで切り替えを出す */
export interface ProgramDialogAlternative {
    channel: apid.ScheduleChannleItem | null;
    program: apid.ScheduleProgramItem;
    reserve?: ProgramDialogReseveItem;
    relation: 'simulcast' | 'delayed';
    certainty?: 'certain' | 'candidate' | null;
    evidence?: string | null;
}

export interface ProgramDialogOpenOption {
    channel: apid.ScheduleChannleItem | null;
    program: apid.ScheduleProgramItem;
    reserve?: ProgramDialogReseveItem;
    alternatives?: ProgramDialogAlternative[];
}

export interface DisplayProgramData {
    channelName: string;
    programName: string;
    time: string;
    genres?: string[];
    description?: string;
    extended?: string;
    videoType?: string;
    audioType?: string;
    audioSamplingRate?: string;
    isFree: boolean;
}

export default interface IGuideProgramDialogState {
    isOpen: boolean;
    displayData: DisplayProgramData | null;
    reserve: ProgramDialogReseveItem | null;
    /** 開いている番組の候補 (局の切り替え用)。開いていない・候補が無いときは空 */
    alternatives: ProgramDialogAlternative[];
    open(option: ProgramDialogOpenOption): void;
    /** 開いたまま、候補の 1 つへ切り替える (番組情報・予約状態・番組 ID を作り直す) */
    selectAlternative(alternative: ProgramDialogAlternative): void;
    /** 開いたままの候補一覧と予約状態を、最新の予約状態へ差し替える (番組は変えない) */
    updateAlternatives(alternatives: ProgramDialogAlternative[]): void;
    close(): void;
    getProgramId(): apid.ProgramId | null;
    getProgram(): apid.ScheduleProgramItem | null;
    getEncodeList(): string[];
    updateReserve(reserve: ProgramDialogReseveItem | null): void;
    addReserve(): Promise<void>;
    cancelReserve(): Promise<void>;
    removeReserveSkip(): Promise<void>;
    removeReserveOverlap(): Promise<void>;
}
