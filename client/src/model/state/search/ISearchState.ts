import * as apid from '../../../../../api';
import { ProgramDialogReseveItem } from '../guide/IGuideProgramDialogState';
import { ReserveType } from '../guide/IGuideReserveUtil';
import { ReserveStateData } from '../reserve/IReserveStateUtil';

export interface KeywordOption {
    keyCS: boolean;
    keyRegExp: boolean;
    name: boolean;
    description: boolean;
    extended: boolean;
}

export interface BroadcastWaveState {
    isEnable: boolean;
    isShow: boolean;
}

export interface BroadcastWave {
    GR: BroadcastWaveState;
    BS: BroadcastWaveState;
    CS: BroadcastWaveState;
    SKY: BroadcastWaveState;
    NW1: BroadcastWaveState;
    NW2: BroadcastWaveState;
    NW3: BroadcastWaveState;
    NW4: BroadcastWaveState;
    NW5: BroadcastWaveState;
    NW6: BroadcastWaveState;
    NW7: BroadcastWaveState;
    NW8: BroadcastWaveState;
    NW9: BroadcastWaveState;
    NW10: BroadcastWaveState;
    NW11: BroadcastWaveState;
    NW12: BroadcastWaveState;
    NW13: BroadcastWaveState;
    NW14: BroadcastWaveState;
    NW15: BroadcastWaveState;
    NW16: BroadcastWaveState;
    NW17: BroadcastWaveState;
    NW18: BroadcastWaveState;
    NW19: BroadcastWaveState;
    NW20: BroadcastWaveState;
    NW21: BroadcastWaveState;
    NW22: BroadcastWaveState;
    NW23: BroadcastWaveState;
    NW24: BroadcastWaveState;
    NW25: BroadcastWaveState;
    NW26: BroadcastWaveState;
    NW27: BroadcastWaveState;
    NW28: BroadcastWaveState;
    NW29: BroadcastWaveState;
    NW30: BroadcastWaveState;
    NW31: BroadcastWaveState;
    NW32: BroadcastWaveState;
    NW33: BroadcastWaveState;
    NW34: BroadcastWaveState;
    NW35: BroadcastWaveState;
    NW36: BroadcastWaveState;
    NW37: BroadcastWaveState;
    NW38: BroadcastWaveState;
    NW39: BroadcastWaveState;
    NW40: BroadcastWaveState;
    BS4K: BroadcastWaveState;
    CS4K: BroadcastWaveState;
}

export interface SubGenreIndex {
    [subgenre: number]: boolean;
}

export interface GenreIndex {
    isEnable: boolean;
    subGenreIndex: SubGenreIndex;
}

export interface Week {
    mon: boolean;
    tue: boolean;
    wed: boolean;
    thu: boolean;
    fri: boolean;
    sat: boolean;
    sun: boolean;
}

/**
 * 検索オプション
 */
/** 検索結果の並び (トル数由来)。none は従来どおり放送時刻順 */
export type ToruSearchSort = 'none' | 'popularity' | 'toruCount';

export interface SearchOption {
    keyword: string | null;
    keywordOption: KeywordOption;
    ignoreKeyword: string | null;
    ignoreKeywordOption: KeywordOption;
    ignoreKeywordMatch: 'all' | 'any';
    isFuzzy: boolean;
    isGenreExclusion: boolean;
    isChannelExclusion: boolean;
    isTimeExclusion: boolean;
    channels: apid.ChannelId[];
    broadcastWave: BroadcastWave;
    genres: { [genre: number]: GenreIndex };
    isShowSubgenres: boolean;
    startTime: number | undefined;
    rangeTime: number | undefined;
    timeRanges: { startTime: number | undefined; rangeTime: number | undefined; startMinute: number; rangeMinute: number; week: Week }[];
    week: Week;
    durationMin: number | null;
    durationMax: number | null;
    startPeriod: Date | null;
    endPeriod: Date | null;
    isFree: boolean;
    // 放送中の番組だけに絞る。時刻は保存せず、検索を実行した時刻で判定する。ルールの条件には含めない
    onAirOnly: boolean;
}

/**
 * 時刻予約オプション
 */
export interface TimeReserveOption {
    keyword: string | null;
    channels: apid.ChannelId[];
    times: TimeReserveRange[];
}

export interface TimeReserveRange {
    startTime: string | null;
    endTime: string | null;
    week: Week;
}

export interface SelectorItem {
    title: string;
    value: number;
}

export interface SubGenreItem {
    name: string;
    value: number;
}

export interface GenreItem {
    name: string;
    value: number;
    subGenres: SubGenreItem[];
}

export interface SearchResultItem {
    display: {
        channelName: string;
        name: string;
        day: string;
        dow: string;
        startTime: string;
        endTime: string;
        duration: number;
        description?: string;
        extended?: string;
        reserveType: ReserveType;
    };
    channel: apid.ScheduleChannleItem | null;
    program: apid.ScheduleProgramItem;
    reserve?: ProgramDialogReseveItem;
}

/**
 * ルール予約オプション
 */
export interface ReserveOption {
    enable: boolean; // ルールが有効か
    allowEndLack: boolean; // 末尾切れを許可するか
    recordAllServices: boolean;
    startMarginSec: number | null;
    endMarginSec: number | null;
    priority: number;
    conflictPolicy: apid.ConflictPolicy;
    avoidDuplicate: boolean; // 録画済みの重複番組を排除するか
    periodToAvoidDuplicate: number | null; // 重複を避ける期間
    tags: apid.RecordedTagId[];
}

/**
 * 保存オプション
 */
export interface SaveOption {
    parentDirectoryName: string | null; // 親保存ディレクトリ
    directory: string | null; // 保存ディレクトリ
    recordedFormat: string | null; // ファイル名フォーマット
}

/**
 * エンコードオプション
 */
export interface EncodedOption {
    mode1: string | null; // エンコードモード
    encodeParentDirectoryName1: string | null; // 親保存ディレクトリ
    directory1: string | null; // 保存先ディレクトリ
    mode2: string | null;
    encodeParentDirectoryName2: string | null;
    directory2: string | null;
    mode3: string | null;
    encodeParentDirectoryName3: string | null;
    directory3: string | null;
    isDeleteOriginalAfterEncode: boolean; // エンコード後に元ファイルを自動削除するか
}

export interface QuerySearchOption {
    keyword?: string;
    channelId?: apid.ChannelId;
    genre?: apid.ProgramGenreLv1;
    subGenre?: apid.ProgramGenreLv2;
}

export default interface ISearchState {
    isTimeSpecification: boolean;
    setTimeSpecification(value: boolean | null): void;
    /** 人気度順・トル数順 (サーバ側で並べ替えてから件数を切る) */
    toruSort: ToruSearchSort;
    setToruSort(value: ToruSearchSort): void;
    addTimeReserveRange(): void;
    searchOption: SearchOption | null;
    timeReserveOption: TimeReserveOption | null;
    reserveOption: ReserveOption | null;
    saveOption: SaveOption | null;
    encodeOption: EncodedOption | null;
    isShowPeriod: boolean;
    optionPanel: number[];
    genreSelect: number;
    init(ruleId?: apid.RuleId): Promise<void>;
    setQueryOption(query: QuerySearchOption): void;
    clear(): void;
    getChannelItems(): SelectorItem[];
    getGenreItems(): GenreItem[];
    getStartTimeItems(): SelectorItem[];
    getRangeTimeItems(): SelectorItem[];
    onClickGenre(genre: apid.ProgramGenreLv1): void;
    onClickSubGenre(genre: apid.ProgramGenreLv1, subGenre: apid.ProgramGenreLv2): void;
    clearGenres(): void;
    prepSearch(): void;
    fetchSearchResult(): Promise<void>;
    getSearchResult(): SearchResultItem[] | null;
    fetchRuleReserves(): Promise<void>;
    getRuleReservesResult(): ReserveStateData[];
    getPrentDirectoryItems(): string[];
    getEncodeModeItems(): string[];
    getRecordingMarginHint(): string;
    isEnableEncodeMode(): boolean;
    isEditingRule(): boolean;
    addRule(): Promise<void>;
    updateRule(): Promise<void>;
}
