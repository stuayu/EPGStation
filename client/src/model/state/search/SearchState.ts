import IReservesApiModel from '@/model/api/reserves/IReservesApiModel';
import IRuleApiModel from '@/model/api/rule/IRuleApiModel';
import { inject, injectable } from 'inversify';
import { cloneDeep } from 'lodash';
import * as apid from '../../../../../api';
import * as event from '../../../lib/event';
import DateUtil from '../../../util/DateUtil';
import { createTimeReserveOption, createTimeSpecificationSearchOption, getRuleOptionMode } from '@/util/TimeSpecificationOption.mjs';
import IScheduleApiModel from '../../api/schedule/IScheduleApiModel';
import IChannelModel from '../../channels/IChannelModel';
import IToruState from '../toru/IToruState';
import IServerConfigModel from '../../serverConfig/IServerConfigModel';
import { ISettingStorageModel } from '../../storage/setting/ISettingStorageModel';
import { IToruDisplaySettingStorageModel } from '../../storage/toru/IToruDisplaySettingStorageModel';
import IGuideProgramDialogState from '../guide/IGuideProgramDialogState';
import IGuideReserveUtil, { ReserveStateItemIndex } from '../guide/IGuideReserveUtil';
import IReserveStateUtil, { ReserveStateData } from '../reserve/IReserveStateUtil';
import ISearchState, {
    BroadcastWave,
    EncodedOption,
    GenreItem,
    KeywordOption,
    QuerySearchOption,
    ReserveOption,
    SaveOption,
    SearchOption,
    SearchResultItem,
    SelectorItem,
    SubGenreIndex,
    SubGenreItem,
    TimeReserveOption,
    Week,
    ToruSearchSort,
} from './ISearchState';

@injectable()
export default class SearchState implements ISearchState {
    public isTimeSpecification: boolean = false;
    public searchOption: SearchOption | null = null;
    public timeReserveOption: TimeReserveOption | null = null;
    public reserveOption: ReserveOption | null = null;
    public saveOption: SaveOption | null = null;
    public encodeOption: EncodedOption | null = null;

    // 日時入力を再描画して期間の表示値を確実にクリアする
    public isShowPeriod: boolean = true;
    // ルールオプションのアコーディオンの開閉を行う
    public optionPanel: number[] = [];
    // ジャンル絞り込みプルダウン値
    public genreSelect: number = -1;

    private channelModel: IChannelModel;
    private serverConfig: IServerConfigModel;
    private scheduleApiModel: IScheduleApiModel;
    private ruleApiModel: IRuleApiModel;
    private reservesApiModel: IReservesApiModel;
    private reserveStateUtil: IReserveStateUtil;
    private reserveIndexUtil: IGuideReserveUtil;
    private programDialogState: IGuideProgramDialogState;
    private settingModel: ISettingStorageModel;
    private toruDisplaySetting: IToruDisplaySettingStorageModel;

    private genreItems: GenreItem[] = [];
    private startTimeItems: SelectorItem[] = [];
    private rangeTimeItems: SelectorItem[] = [];

    private ruleId: apid.RuleId | null = null;
    // 反映済みのルール ID。読み込み完了前に updateRule で既定値を書き込まないために使う
    private loadedRuleId: apid.RuleId | null = null;
    // 画面の対象 (init) ごとに進め、対象が変わった後に届く古い応答を捨てる
    private pageGeneration: number = 0;
    // 検索・clear ごとに進め、古い検索結果を捨てる
    private searchGeneration: number = 0;
    // 予約情報取得ごとに進め、古い予約情報を捨てる
    private reservesGeneration: number = 0;

    public toruSort: ToruSearchSort = 'none';

    private toruState: IToruState;
    private searchResult: SearchResultItem[] | null = null;
    private reservesResult: apid.ReserveItem[] | null = null;

    constructor(
        @inject('IChannelModel') channelModel: IChannelModel,
        @inject('IServerConfigModel') serverConfig: IServerConfigModel,
        @inject('IScheduleApiModel') scheduleApiModel: IScheduleApiModel,
        @inject('IRuleApiModel') ruleApiModel: IRuleApiModel,
        @inject('IReservesApiModel') reservesApiModel: IReservesApiModel,
        @inject('IReserveStateUtil') reserveStateUtil: IReserveStateUtil,
        @inject('IGuideReserveUtil') reserveIndexUtil: IGuideReserveUtil,
        @inject('IGuideProgramDialogState') programDialogState: IGuideProgramDialogState,
        @inject('ISettingStorageModel') settingModel: ISettingStorageModel,
        @inject('IToruState') toruState: IToruState,
        @inject('IToruDisplaySettingStorageModel') toruDisplaySetting: IToruDisplaySettingStorageModel,
    ) {
        this.toruState = toruState;
        this.channelModel = channelModel;
        this.serverConfig = serverConfig;
        this.scheduleApiModel = scheduleApiModel;
        this.ruleApiModel = ruleApiModel;
        this.reservesApiModel = reservesApiModel;
        this.reserveStateUtil = reserveStateUtil;
        this.reserveIndexUtil = reserveIndexUtil;
        this.programDialogState = programDialogState;
        this.settingModel = settingModel;
        this.toruDisplaySetting = toruDisplaySetting;

        // set genres
        for (const genre in event.Genre) {
            const subgenres = (event.SubGenre as any)[genre];
            if (typeof subgenres === 'undefined') {
                continue;
            }

            const subGenres: SubGenreItem[] = [];
            for (const s in subgenres) {
                if (subgenres[s].length === 0) {
                    continue;
                }
                subGenres.push({
                    name: subgenres[s],
                    value: parseInt(s, 10),
                });
            }
            this.genreItems.push({
                name: (event.Genre as any)[genre],
                value: parseInt(genre, 10),
                subGenres: subGenres,
            });
        }

        // set startTimeItems
        for (let i = 0; i <= 23; i++) {
            this.startTimeItems.push({
                title: `${i.toString(10)}時`,
                value: i,
            });
        }

        // set rangeTimeItems
        for (let i = 1; i <= 23; i++) {
            this.rangeTimeItems.push({
                title: `${i.toString(10)}時間`,
                value: i,
            });
        }
    }

    /**
     * 初期化
     */
    public async init(ruleId: apid.RuleId | null = null): Promise<void> {
        const generation = ++this.pageGeneration;
        this.ruleId = ruleId;
        this.loadedRuleId = null;
        this.isTimeSpecification = false;
        this.initSearchOption();
        this.initTimeReserveOption();
        this.initReserveOption();
        this.initSaveOption();
        this.initEncodeOption();

        this.genreSelect = -1;

        this.programDialogState.close();

        // 検索結果クリア
        this.searchResult = null;
        this.reservesResult = null;

        if (this.ruleId !== null) {
            // ruleId を元にルール情報を取得する
            let rule: apid.Rule;
            try {
                rule = await this.ruleApiModel.get(this.ruleId);
            } catch (err) {
                // 対象が変わった後の失敗は、新しい対象の画面を壊さないよう握り潰す
                if (generation !== this.pageGeneration) {
                    return;
                }
                throw err;
            }

            // 応答が届く前に対象が変わっていたら、古いルールを反映させない (新しい init が画面を担当する)
            if (generation !== this.pageGeneration) {
                return;
            }

            // 取得したルールを反映させる
            this.setRuleOption(rule);
            this.loadedRuleId = this.ruleId;
        }

        this.initOptionPanel();
    }

    /**
     * 検索オプション初期化
     */
    private initSearchOption(): void {
        this.searchOption = {
            keyword: null,
            keywordOption: {
                keyCS: false,
                keyRegExp: false,
                name: false,
                description: false,
                extended: false,
            },
            ignoreKeyword: null,
            ignoreKeywordOption: {
                keyCS: false,
                keyRegExp: false,
                name: false,
                description: false,
                extended: false,
            },
            ignoreKeywordMatch: 'any',
            isFuzzy: false,
            isGenreExclusion: false,
            isChannelExclusion: false,
            isTimeExclusion: false,
            channels: [],
            broadcastWave: {
                GR: {
                    isEnable: true,
                    isShow: true,
                },
                BS: {
                    isEnable: true,
                    isShow: true,
                },
                CS: {
                    isEnable: true,
                    isShow: true,
                },
                SKY: {
                    isEnable: true,
                    isShow: true,
                },
                NW1: {
                    isEnable: true,
                    isShow: true,
                },
                NW2: {
                    isEnable: true,
                    isShow: true,
                },
                NW3: {
                    isEnable: true,
                    isShow: true,
                },
                NW4: {
                    isEnable: true,
                    isShow: true,
                },
                NW5: {
                    isEnable: true,
                    isShow: true,
                },
                NW6: {
                    isEnable: true,
                    isShow: true,
                },
                NW7: {
                    isEnable: true,
                    isShow: true,
                },
                NW8: {
                    isEnable: true,
                    isShow: true,
                },
                NW9: {
                    isEnable: true,
                    isShow: true,
                },
                NW10: {
                    isEnable: true,
                    isShow: true,
                },
                NW11: {
                    isEnable: true,
                    isShow: true,
                },
                NW12: {
                    isEnable: true,
                    isShow: true,
                },
                NW13: {
                    isEnable: true,
                    isShow: true,
                },
                NW14: {
                    isEnable: true,
                    isShow: true,
                },
                NW15: {
                    isEnable: true,
                    isShow: true,
                },
                NW16: {
                    isEnable: true,
                    isShow: true,
                },
                NW17: {
                    isEnable: true,
                    isShow: true,
                },
                NW18: {
                    isEnable: true,
                    isShow: true,
                },
                NW19: {
                    isEnable: true,
                    isShow: true,
                },
                NW20: {
                    isEnable: true,
                    isShow: true,
                },
                NW21: {
                    isEnable: true,
                    isShow: true,
                },
                NW22: {
                    isEnable: true,
                    isShow: true,
                },
                NW23: {
                    isEnable: true,
                    isShow: true,
                },
                NW24: {
                    isEnable: true,
                    isShow: true,
                },
                NW25: {
                    isEnable: true,
                    isShow: true,
                },
                NW26: {
                    isEnable: true,
                    isShow: true,
                },
                NW27: {
                    isEnable: true,
                    isShow: true,
                },
                NW28: {
                    isEnable: true,
                    isShow: true,
                },
                NW29: {
                    isEnable: true,
                    isShow: true,
                },
                NW30: {
                    isEnable: true,
                    isShow: true,
                },
                NW31: {
                    isEnable: true,
                    isShow: true,
                },
                NW32: {
                    isEnable: true,
                    isShow: true,
                },
                NW33: {
                    isEnable: true,
                    isShow: true,
                },
                NW34: {
                    isEnable: true,
                    isShow: true,
                },
                NW35: {
                    isEnable: true,
                    isShow: true,
                },
                NW36: {
                    isEnable: true,
                    isShow: true,
                },
                NW37: {
                    isEnable: true,
                    isShow: true,
                },
                NW38: {
                    isEnable: true,
                    isShow: true,
                },
                NW39: {
                    isEnable: true,
                    isShow: true,
                },
                NW40: {
                    isEnable: true,
                    isShow: true,
                },
                BS4K: {
                    isEnable: true,
                    isShow: true,
                },
                CS4K: {
                    isEnable: true,
                    isShow: true,
                },
            },
            genres: {},
            isShowSubgenres: true,
            startTime: undefined,
            rangeTime: undefined,
            timeRanges: [],
            week: {
                mon: true,
                tue: true,
                wed: true,
                thu: true,
                fri: true,
                sat: true,
                sun: true,
            },
            durationMin: null,
            durationMax: null,
            startPeriod: null,
            endPeriod: null,
            isFree: false,
            onAirOnly: false,
        };

        // 放送波の表示をサーバの設定と合わせる
        const config = this.serverConfig.getConfig();
        if (config !== null) {
            if (config.broadcast.GR === false) {
                this.searchOption.broadcastWave.GR.isEnable = false;
                this.searchOption.broadcastWave.GR.isShow = false;
            }
            if (config.broadcast.BS === false) {
                this.searchOption.broadcastWave.BS.isEnable = false;
                this.searchOption.broadcastWave.BS.isShow = false;
            }
            if (config.broadcast.CS === false) {
                this.searchOption.broadcastWave.CS.isEnable = false;
                this.searchOption.broadcastWave.CS.isShow = false;
            }
            if (config.broadcast.SKY === false) {
                this.searchOption.broadcastWave.SKY.isEnable = false;
                this.searchOption.broadcastWave.SKY.isShow = false;
            }
            if (config.broadcast.NW1 === false) {
                this.searchOption.broadcastWave.NW1.isEnable = false;
                this.searchOption.broadcastWave.NW1.isShow = false;
            }
            if (config.broadcast.NW2 === false) {
                this.searchOption.broadcastWave.NW2.isEnable = false;
                this.searchOption.broadcastWave.NW2.isShow = false;
            }
            if (config.broadcast.NW3 === false) {
                this.searchOption.broadcastWave.NW3.isEnable = false;
                this.searchOption.broadcastWave.NW3.isShow = false;
            }
            if (config.broadcast.NW4 === false) {
                this.searchOption.broadcastWave.NW4.isEnable = false;
                this.searchOption.broadcastWave.NW4.isShow = false;
            }
            if (config.broadcast.NW5 === false) {
                this.searchOption.broadcastWave.NW5.isEnable = false;
                this.searchOption.broadcastWave.NW5.isShow = false;
            }
            if (config.broadcast.NW6 === false) {
                this.searchOption.broadcastWave.NW6.isEnable = false;
                this.searchOption.broadcastWave.NW6.isShow = false;
            }
            if (config.broadcast.NW7 === false) {
                this.searchOption.broadcastWave.NW7.isEnable = false;
                this.searchOption.broadcastWave.NW7.isShow = false;
            }
            if (config.broadcast.NW8 === false) {
                this.searchOption.broadcastWave.NW8.isEnable = false;
                this.searchOption.broadcastWave.NW8.isShow = false;
            }
            if (config.broadcast.NW9 === false) {
                this.searchOption.broadcastWave.NW9.isEnable = false;
                this.searchOption.broadcastWave.NW9.isShow = false;
            }
            if (config.broadcast.NW10 === false) {
                this.searchOption.broadcastWave.NW10.isEnable = false;
                this.searchOption.broadcastWave.NW10.isShow = false;
            }
            if (config.broadcast.NW11 === false) {
                this.searchOption.broadcastWave.NW11.isEnable = false;
                this.searchOption.broadcastWave.NW11.isShow = false;
            }
            if (config.broadcast.NW12 === false) {
                this.searchOption.broadcastWave.NW12.isEnable = false;
                this.searchOption.broadcastWave.NW12.isShow = false;
            }
            if (config.broadcast.NW13 === false) {
                this.searchOption.broadcastWave.NW13.isEnable = false;
                this.searchOption.broadcastWave.NW13.isShow = false;
            }
            if (config.broadcast.NW14 === false) {
                this.searchOption.broadcastWave.NW14.isEnable = false;
                this.searchOption.broadcastWave.NW14.isShow = false;
            }
            if (config.broadcast.NW15 === false) {
                this.searchOption.broadcastWave.NW15.isEnable = false;
                this.searchOption.broadcastWave.NW15.isShow = false;
            }
            if (config.broadcast.NW16 === false) {
                this.searchOption.broadcastWave.NW16.isEnable = false;
                this.searchOption.broadcastWave.NW16.isShow = false;
            }
            if (config.broadcast.NW17 === false) {
                this.searchOption.broadcastWave.NW17.isEnable = false;
                this.searchOption.broadcastWave.NW17.isShow = false;
            }
            if (config.broadcast.NW18 === false) {
                this.searchOption.broadcastWave.NW18.isEnable = false;
                this.searchOption.broadcastWave.NW18.isShow = false;
            }
            if (config.broadcast.NW19 === false) {
                this.searchOption.broadcastWave.NW19.isEnable = false;
                this.searchOption.broadcastWave.NW19.isShow = false;
            }
            if (config.broadcast.NW20 === false) {
                this.searchOption.broadcastWave.NW20.isEnable = false;
                this.searchOption.broadcastWave.NW20.isShow = false;
            }
            if (config.broadcast.NW21 === false) {
                this.searchOption.broadcastWave.NW21.isEnable = false;
                this.searchOption.broadcastWave.NW21.isShow = false;
            }
            if (config.broadcast.NW22 === false) {
                this.searchOption.broadcastWave.NW22.isEnable = false;
                this.searchOption.broadcastWave.NW22.isShow = false;
            }
            if (config.broadcast.NW23 === false) {
                this.searchOption.broadcastWave.NW23.isEnable = false;
                this.searchOption.broadcastWave.NW23.isShow = false;
            }
            if (config.broadcast.NW24 === false) {
                this.searchOption.broadcastWave.NW24.isEnable = false;
                this.searchOption.broadcastWave.NW24.isShow = false;
            }
            if (config.broadcast.NW25 === false) {
                this.searchOption.broadcastWave.NW25.isEnable = false;
                this.searchOption.broadcastWave.NW25.isShow = false;
            }
            if (config.broadcast.NW26 === false) {
                this.searchOption.broadcastWave.NW26.isEnable = false;
                this.searchOption.broadcastWave.NW26.isShow = false;
            }
            if (config.broadcast.NW27 === false) {
                this.searchOption.broadcastWave.NW27.isEnable = false;
                this.searchOption.broadcastWave.NW27.isShow = false;
            }
            if (config.broadcast.NW28 === false) {
                this.searchOption.broadcastWave.NW28.isEnable = false;
                this.searchOption.broadcastWave.NW28.isShow = false;
            }
            if (config.broadcast.NW29 === false) {
                this.searchOption.broadcastWave.NW29.isEnable = false;
                this.searchOption.broadcastWave.NW29.isShow = false;
            }
            if (config.broadcast.NW30 === false) {
                this.searchOption.broadcastWave.NW30.isEnable = false;
                this.searchOption.broadcastWave.NW30.isShow = false;
            }
            if (config.broadcast.NW31 === false) {
                this.searchOption.broadcastWave.NW31.isEnable = false;
                this.searchOption.broadcastWave.NW31.isShow = false;
            }
            if (config.broadcast.NW32 === false) {
                this.searchOption.broadcastWave.NW32.isEnable = false;
                this.searchOption.broadcastWave.NW32.isShow = false;
            }
            if (config.broadcast.NW33 === false) {
                this.searchOption.broadcastWave.NW33.isEnable = false;
                this.searchOption.broadcastWave.NW33.isShow = false;
            }
            if (config.broadcast.NW34 === false) {
                this.searchOption.broadcastWave.NW34.isEnable = false;
                this.searchOption.broadcastWave.NW34.isShow = false;
            }
            if (config.broadcast.NW35 === false) {
                this.searchOption.broadcastWave.NW35.isEnable = false;
                this.searchOption.broadcastWave.NW35.isShow = false;
            }
            if (config.broadcast.NW36 === false) {
                this.searchOption.broadcastWave.NW36.isEnable = false;
                this.searchOption.broadcastWave.NW36.isShow = false;
            }
            if (config.broadcast.NW37 === false) {
                this.searchOption.broadcastWave.NW37.isEnable = false;
                this.searchOption.broadcastWave.NW37.isShow = false;
            }
            if (config.broadcast.NW38 === false) {
                this.searchOption.broadcastWave.NW38.isEnable = false;
                this.searchOption.broadcastWave.NW38.isShow = false;
            }
            if (config.broadcast.NW39 === false) {
                this.searchOption.broadcastWave.NW39.isEnable = false;
                this.searchOption.broadcastWave.NW39.isShow = false;
            }
            if (config.broadcast.NW40 === false) {
                this.searchOption.broadcastWave.NW40.isEnable = false;
                this.searchOption.broadcastWave.NW40.isShow = false;
            }
            if (config.broadcast.BS4K === false) {
                this.searchOption.broadcastWave.BS4K.isEnable = false;
                this.searchOption.broadcastWave.BS4K.isShow = false;
            }
            if (config.broadcast.CS4K === false) {
                this.searchOption.broadcastWave.CS4K.isEnable = false;
                this.searchOption.broadcastWave.CS4K.isShow = false;
            }
        }

        // ジャンル
        for (const genreItem of this.genreItems) {
            const subGenreIndex: SubGenreIndex = {};
            for (const subGenreItem of genreItem.subGenres) {
                subGenreIndex[subGenreItem.value] = false;
            }

            this.searchOption.genres[genreItem.value] = {
                isEnable: false,
                subGenreIndex: subGenreIndex,
            };
        }
    }

    /**
     * 時刻予約オプション初期化
     */
    private initTimeReserveOption(): void {
        this.timeReserveOption = {
            keyword: null,
            channels: [],
            times: [this.createEmptyTimeReserveRange()],
        };
    }

    public setTimeSpecification(value: boolean | null): void {
        const enabled = value === true;
        if (enabled === this.isTimeSpecification) return;
        this.isTimeSpecification = enabled;
        if (enabled) this.initTimeReserveOption();
        else this.initSearchOption();
    }

    public addTimeReserveRange(): void {
        this.timeReserveOption?.times.push(this.createEmptyTimeReserveRange());
    }

    private createEmptyTimeReserveRange(): TimeReserveOption['times'][number] {
        return { startTime: null, endTime: null, week: { mon: false, tue: false, wed: false, thu: false, fri: false, sat: false, sun: false } };
    }

    /**
     * 予約プション初期化
     */
    private initReserveOption(): void {
        this.reserveOption = {
            enable: true,
            allowEndLack: true,
            recordAllServices: false,
            startMarginSec: null,
            endMarginSec: null,
            priority: 3,
            conflictPolicy: 'ALLOW_END_LACK',
            avoidDuplicate: this.settingModel.getSavedValue().isCheckAvoidDuplicate,
            periodToAvoidDuplicate: null,
            tags: [],
        };
    }

    /**
     * 保存オプション
     */
    private initSaveOption(): void {
        this.saveOption = {
            parentDirectoryName: null,
            directory: null,
            recordedFormat: null,
        };
    }

    /**
     * エンコードオプション
     */
    private initEncodeOption(): void {
        this.encodeOption = {
            mode1: null,
            encodeParentDirectoryName1: null,
            directory1: null,
            mode2: null,
            encodeParentDirectoryName2: null,
            directory2: null,
            mode3: null,
            encodeParentDirectoryName3: null,
            directory3: null,
            isDeleteOriginalAfterEncode: this.settingModel.getSavedValue().isCheckDeleteOriginalAfterEncode,
        };
    }

    /**
     * パネルの開閉を初期化する
     */
    private initOptionPanel(): void {
        this.optionPanel = [0, 1, 2, 3, 4, 7];

        if (this.encodeOption !== null) {
            // encode2 が空でない場合は開く
            if (this.encodeOption.mode2) {
                this.optionPanel.push(5);
            }

            // encode3 が空でない場合は開く
            if (this.encodeOption.mode3) {
                this.optionPanel.push(6);
            }
        }
    }

    /**
     * 渡された rule を反映させる
     * @param rule: apid.Rule
     */
    private setRuleOption(rule: apid.Rule): void {
        this.isTimeSpecification = rule.isTimeSpecification;
        if (getRuleOptionMode(this.isTimeSpecification) === 'time') {
            this.setTimeReserveRuleSearchOption(rule.searchOption);
        } else {
            this.setSearchOption(rule.searchOption);
        }

        this.setReserveOption(rule.reserveOption);

        if (typeof rule.saveOption !== 'undefined') {
            this.setSaveOption(rule.saveOption);
        }

        if (typeof rule.encodeOption !== 'undefined') {
            this.setEncodeOption(rule.encodeOption);
        }
    }

    /**
     * timeReserveOption をセットする
     * @param searchOption: apid.RuleSearchOption
     */
    private setTimeReserveRuleSearchOption(searchOption: apid.RuleSearchOption): void {
        this.timeReserveOption = createTimeReserveOption(
            searchOption,
            minutes => this.convertMinutesToTimepickerStr(minutes),
            week => this.convertRuleWeekToWeek(week),
        );
    }

    /**
     * searchOption をセットする
     * @param searchOption: apid.RuleSearchOption
     */
    private setSearchOption(searchOption: apid.RuleSearchOption): void {
        if (this.searchOption === null) {
            throw new Error('searchOptionIsNull');
        }

        // キーワード
        if (typeof searchOption.keyword !== 'undefined') {
            this.searchOption.keyword = searchOption.keyword;
            this.searchOption.keywordOption = {
                keyCS: !!searchOption.keyCS,
                keyRegExp: !!searchOption.keyRegExp,
                name: !!searchOption.name,
                description: !!searchOption.description,
                extended: !!searchOption.extended,
            };
        }

        // 除外キーワード
        if (typeof searchOption.ignoreKeyword !== 'undefined') {
            this.searchOption.ignoreKeyword = searchOption.ignoreKeyword;
            this.searchOption.ignoreKeywordOption = {
                keyCS: !!searchOption.ignoreKeyCS,
                keyRegExp: !!searchOption.ignoreKeyRegExp,
                name: !!searchOption.ignoreName,
                description: !!searchOption.ignoreDescription,
                extended: !!searchOption.ignoreExtended,
            };
        }
        this.searchOption.ignoreKeywordMatch = searchOption.ignoreKeywordMatch ?? 'all';
        this.searchOption.isFuzzy = !!searchOption.isFuzzy;
        this.searchOption.isGenreExclusion = !!searchOption.isGenreExclusion;
        this.searchOption.isChannelExclusion = !!searchOption.isChannelExclusion;
        this.searchOption.isTimeExclusion = !!searchOption.isTimeExclusion;

        // 放送局
        if (typeof searchOption.channelIds !== 'undefined') {
            this.searchOption.channels = searchOption.channelIds.slice(0, searchOption.channelIds.length);
        } else {
            this.searchOption.broadcastWave.GR.isEnable = !!searchOption.GR;
            this.searchOption.broadcastWave.BS.isEnable = !!searchOption.BS;
            this.searchOption.broadcastWave.CS.isEnable = !!searchOption.CS;
            this.searchOption.broadcastWave.SKY.isEnable = !!searchOption.SKY;
            this.searchOption.broadcastWave.NW1.isEnable = !!searchOption.NW1;
            this.searchOption.broadcastWave.NW2.isEnable = !!searchOption.NW2;
            this.searchOption.broadcastWave.NW3.isEnable = !!searchOption.NW3;
            this.searchOption.broadcastWave.NW4.isEnable = !!searchOption.NW4;
            this.searchOption.broadcastWave.NW5.isEnable = !!searchOption.NW5;
            this.searchOption.broadcastWave.NW6.isEnable = !!searchOption.NW6;
            this.searchOption.broadcastWave.NW7.isEnable = !!searchOption.NW7;
            this.searchOption.broadcastWave.NW8.isEnable = !!searchOption.NW8;
            this.searchOption.broadcastWave.NW9.isEnable = !!searchOption.NW9;
            this.searchOption.broadcastWave.NW10.isEnable = !!searchOption.NW10;
            this.searchOption.broadcastWave.NW11.isEnable = !!searchOption.NW11;
            this.searchOption.broadcastWave.NW12.isEnable = !!searchOption.NW12;
            this.searchOption.broadcastWave.NW13.isEnable = !!searchOption.NW13;
            this.searchOption.broadcastWave.NW14.isEnable = !!searchOption.NW14;
            this.searchOption.broadcastWave.NW15.isEnable = !!searchOption.NW15;
            this.searchOption.broadcastWave.NW16.isEnable = !!searchOption.NW16;
            this.searchOption.broadcastWave.NW17.isEnable = !!searchOption.NW17;
            this.searchOption.broadcastWave.NW18.isEnable = !!searchOption.NW18;
            this.searchOption.broadcastWave.NW19.isEnable = !!searchOption.NW19;
            this.searchOption.broadcastWave.NW20.isEnable = !!searchOption.NW20;
            this.searchOption.broadcastWave.NW21.isEnable = !!searchOption.NW21;
            this.searchOption.broadcastWave.NW22.isEnable = !!searchOption.NW22;
            this.searchOption.broadcastWave.NW23.isEnable = !!searchOption.NW23;
            this.searchOption.broadcastWave.NW24.isEnable = !!searchOption.NW24;
            this.searchOption.broadcastWave.NW25.isEnable = !!searchOption.NW25;
            this.searchOption.broadcastWave.NW26.isEnable = !!searchOption.NW26;
            this.searchOption.broadcastWave.NW27.isEnable = !!searchOption.NW27;
            this.searchOption.broadcastWave.NW28.isEnable = !!searchOption.NW28;
            this.searchOption.broadcastWave.NW29.isEnable = !!searchOption.NW29;
            this.searchOption.broadcastWave.NW30.isEnable = !!searchOption.NW30;
            this.searchOption.broadcastWave.NW31.isEnable = !!searchOption.NW31;
            this.searchOption.broadcastWave.NW32.isEnable = !!searchOption.NW32;
            this.searchOption.broadcastWave.NW33.isEnable = !!searchOption.NW33;
            this.searchOption.broadcastWave.NW34.isEnable = !!searchOption.NW34;
            this.searchOption.broadcastWave.NW35.isEnable = !!searchOption.NW35;
            this.searchOption.broadcastWave.NW36.isEnable = !!searchOption.NW36;
            this.searchOption.broadcastWave.NW37.isEnable = !!searchOption.NW37;
            this.searchOption.broadcastWave.NW38.isEnable = !!searchOption.NW38;
            this.searchOption.broadcastWave.NW39.isEnable = !!searchOption.NW39;
            this.searchOption.broadcastWave.NW40.isEnable = !!searchOption.NW40;
            this.searchOption.broadcastWave.BS4K.isEnable = !!searchOption.BS4K;
            this.searchOption.broadcastWave.CS4K.isEnable = !!searchOption.CS4K;
        }

        // ジャンル
        if (typeof searchOption.genres !== 'undefined') {
            for (const genre of searchOption.genres) {
                // tslint:disable-next-line:prefer-conditional-expression
                if (typeof genre.subGenre === 'undefined') {
                    this.searchOption.genres[genre.genre].isEnable = true;
                } else {
                    this.searchOption.genres[genre.genre].isEnable = false;
                    this.searchOption.genres[genre.genre].subGenreIndex[genre.subGenre] = true;
                }
            }
        }

        // 時刻 (レンジ)
        if (typeof searchOption.times !== 'undefined' && searchOption.times.length > 0) {
            this.searchOption.startTime = searchOption.times[0].start;
            this.searchOption.rangeTime = searchOption.times[0].range;
            this.searchOption.week = this.convertRuleWeekToWeek(searchOption.times[0].week);
            this.searchOption.timeRanges = searchOption.times.map(time => ({
                startTime: time.start,
                rangeTime: time.range,
                startMinute: time.startMinute ?? 0,
                rangeMinute: time.rangeMinute ?? 0,
                week: this.convertRuleWeekToWeek(time.week),
            }));
        }

        // 長さ
        if (typeof searchOption.durationMin !== 'undefined') {
            this.searchOption.durationMin = Math.floor(searchOption.durationMin / 60);
        }
        if (typeof searchOption.durationMax !== 'undefined') {
            this.searchOption.durationMax = Math.floor(searchOption.durationMax / 60);
        }

        // 期間
        if (typeof searchOption.searchPeriods !== 'undefined' && searchOption.searchPeriods.length > 0) {
            this.searchOption.startPeriod = new Date(searchOption.searchPeriods[0].startAt);
            this.searchOption.endPeriod = new Date(searchOption.searchPeriods[0].endAt);
        }

        // 無料放送か
        this.searchOption.isFree = !!searchOption.isFree;
    }

    /**
     * reserveOption をセットする
     * @param reserveOption: apidRuleReserveOption
     */
    private setReserveOption(reserveOption: apid.RuleReserveOption): void {
        if (this.reserveOption === null) {
            throw new Error('reserveOptionIsNull');
        }

        this.reserveOption.enable = reserveOption.enable;
        this.reserveOption.allowEndLack = reserveOption.allowEndLack;
        this.reserveOption.recordAllServices = reserveOption.recordAllServices === true;
        this.reserveOption.startMarginSec = reserveOption.startMarginSec ?? null;
        this.reserveOption.endMarginSec = reserveOption.endMarginSec ?? null;
        this.reserveOption.priority = reserveOption.priority ?? 3;
        this.reserveOption.conflictPolicy = reserveOption.conflictPolicy ?? (reserveOption.allowEndLack ? 'ALLOW_END_LACK' : 'STRICT');
        this.reserveOption.avoidDuplicate = reserveOption.avoidDuplicate;
        this.reserveOption.tags = reserveOption.tags ?? [];

        if (typeof reserveOption.periodToAvoidDuplicate !== 'undefined') {
            this.reserveOption.periodToAvoidDuplicate = reserveOption.periodToAvoidDuplicate;
        }
    }

    /**
     * saveOption をセットする
     * @param saveOption: apid.ReserveSaveOption
     */
    private setSaveOption(saveOption: apid.ReserveSaveOption): void {
        if (this.saveOption === null) {
            throw new Error('saveOptionIsNull');
        }

        if (typeof saveOption.parentDirectoryName !== 'undefined') {
            this.saveOption.parentDirectoryName = saveOption.parentDirectoryName;
        }

        if (typeof saveOption.directory !== 'undefined') {
            this.saveOption.directory = saveOption.directory;
        }

        if (typeof saveOption.recordedFormat !== 'undefined') {
            this.saveOption.recordedFormat = saveOption.recordedFormat;
        }
    }

    /**
     * encodeOption をセットする
     * @param encodeOption: apid.ReserveEncodedOption
     */
    private setEncodeOption(encodeOption: apid.ReserveEncodedOption): void {
        if (this.encodeOption === null) {
            throw new Error('encodeOptionIsNull');
        }

        if (typeof encodeOption.mode1 !== 'undefined') {
            this.encodeOption.mode1 = encodeOption.mode1;

            if (typeof encodeOption.encodeParentDirectoryName1 !== 'undefined') {
                this.encodeOption.encodeParentDirectoryName1 = encodeOption.encodeParentDirectoryName1;
            }
            if (typeof encodeOption.directory1 !== 'undefined') {
                this.encodeOption.directory1 = encodeOption.directory1;
            }
        }

        if (typeof encodeOption.mode2 !== 'undefined') {
            this.encodeOption.mode2 = encodeOption.mode2;

            if (typeof encodeOption.encodeParentDirectoryName2 !== 'undefined') {
                this.encodeOption.encodeParentDirectoryName2 = encodeOption.encodeParentDirectoryName2;
            }
            if (typeof encodeOption.directory2 !== 'undefined') {
                this.encodeOption.directory2 = encodeOption.directory2;
            }
        }

        if (typeof encodeOption.mode3 !== 'undefined') {
            this.encodeOption.mode3 = encodeOption.mode3;

            if (typeof encodeOption.encodeParentDirectoryName3 !== 'undefined') {
                this.encodeOption.encodeParentDirectoryName3 = encodeOption.encodeParentDirectoryName3;
            }
            if (typeof encodeOption.directory3 !== 'undefined') {
                this.encodeOption.directory3 = encodeOption.directory3;
            }
        }

        this.encodeOption.isDeleteOriginalAfterEncode = encodeOption.isDeleteOriginalAfterEncode;
    }

    /**
     * query による検索設定をセットする
     * @param query: QuerySearchOption
     */
    public setQueryOption(query: QuerySearchOption): void {
        if (this.searchOption === null) {
            throw new Error('SearchOptionIsNull');
        }

        if (typeof query.keyword !== 'undefined') {
            this.searchOption.keyword = query.keyword;
        }

        if (typeof query.channelId !== 'undefined') {
            this.searchOption.channels.push(query.channelId);
        }

        if (typeof query.genre !== 'undefined' && typeof this.searchOption.genres[query.genre] !== 'undefined') {
            if (typeof query.subGenre === 'undefined') {
                this.searchOption.genres[query.genre].isEnable = true;
                for (const subGenre in this.searchOption.genres[query.genre].subGenreIndex) {
                    this.searchOption.genres[query.genre].subGenreIndex[subGenre] = true;
                }
            } else if (typeof this.searchOption.genres[query.genre].subGenreIndex[query.subGenre] !== 'undefined') {
                this.searchOption.genres[query.genre].subGenreIndex[query.subGenre] = true;
            }
        }
    }

    /**
     * 入力項目をクリア
     */
    public clear(): void {
        // 実行中の検索結果が後から入らないよう世代を進める
        this.searchGeneration++;
        this.initSearchOption();
        this.initTimeReserveOption();
        this.searchResult = null;
    }

    /**
     * 放送局 item を返す
     * @return SelectorItem[]
     */
    public getChannelItems(): SelectorItem[] {
        return this.channelModel.getChannels(this.settingModel.getSavedValue().isHalfWidthDisplayed).map(c => {
            return {
                title: c.name,
                value: c.id,
            };
        });
    }

    /**
     * ジャンル item を返す
     * @return GenreItem
     */
    public getGenreItems(): GenreItem[] {
        return this.genreItems;
    }

    /**
     * 時刻の開始時間 item を返す
     * @return SelectorItem[]
     */
    public getStartTimeItems(): SelectorItem[] {
        return this.startTimeItems;
    }

    /**
     * 時刻の時刻幅 item を返す
     * @return SelectorItem[]
     */
    public getRangeTimeItems(): SelectorItem[] {
        return this.rangeTimeItems;
    }

    /**
     * ジャンルクリック時の処理
     * @param genre: apid.ProgramGenreLv1
     */
    public onClickGenre(genre: apid.ProgramGenreLv1): void {
        if (this.searchOption === null || typeof this.searchOption.genres[genre] === 'undefined') {
            return;
        }

        const subGenreCnt = Object.keys(this.searchOption.genres[genre].subGenreIndex).length;
        if (this.searchOption.isShowSubgenres === true && subGenreCnt > 0) {
            const isEnable = this.getEnabledSubGenreCnt(genre) < subGenreCnt;

            this.searchOption.genres[genre].isEnable = isEnable;
            for (const subGenre in this.searchOption.genres[genre].subGenreIndex) {
                this.searchOption.genres[genre].subGenreIndex[subGenre] = isEnable;
            }
        } else {
            const isEnable = !this.searchOption.genres[genre].isEnable;
            this.searchOption.genres[genre].isEnable = isEnable;
            for (const subGenre in this.searchOption.genres[genre].subGenreIndex) {
                this.searchOption.genres[genre].subGenreIndex[subGenre] = isEnable;
            }
        }
    }

    /**
     * 指定されたジャンルの有効になっているサブジャンルの個数を返す
     * @param genre: apid.ProgramGenreLv1
     * @return number
     */
    private getEnabledSubGenreCnt(genre: apid.ProgramGenreLv1): number {
        if (this.searchOption === null || typeof this.searchOption.genres[genre] === 'undefined') {
            return 0;
        }

        let enabledSubGenreCnt = 0;
        for (const subGenre in this.searchOption.genres[genre].subGenreIndex) {
            if (this.searchOption.genres[genre].subGenreIndex[subGenre] === true) {
                enabledSubGenreCnt++;
            }
        }

        return enabledSubGenreCnt;
    }

    /**
     * サブジャンルクリック時の処理
     * @param genre: apid.ProgramGenreLv1
     * @param subGenre: apid.ProgramGenreLv2
     */
    public onClickSubGenre(genre: apid.ProgramGenreLv1, subGenre: apid.ProgramGenreLv2): void {
        if (
            this.searchOption === null ||
            typeof this.searchOption.genres[genre] === 'undefined' ||
            typeof this.searchOption.genres[genre].subGenreIndex[subGenre] === 'undefined'
        ) {
            return;
        }

        this.searchOption.genres[genre].subGenreIndex[subGenre] = !this.searchOption.genres[genre].subGenreIndex[subGenre];

        this.searchOption.genres[genre].isEnable = this.getEnabledSubGenreCnt(genre) >= Object.keys(this.searchOption.genres[genre].subGenreIndex).length;
    }

    /**
     * ジャンルクリア処理
     */
    public clearGenres(): void {
        if (this.searchOption === null) {
            return;
        }

        for (const genre in this.searchOption.genres) {
            this.searchOption.genres[genre].isEnable = false;
            for (const subGenre in this.searchOption.genres[genre].subGenreIndex) {
                this.searchOption.genres[genre].subGenreIndex[subGenre] = false;
            }
        }
    }

    /**
     * 検索準備
     */
    public prepSearch(): void {
        // 検索オプション準備
        this.prepSearchOption();

        // ディレクトリの自動設定
        if (this.settingModel.getSavedValue().isEnableCopyKeywordToDirectory === true) {
            if (this.searchOption !== null && this.saveOption !== null && this.isEditingRule() === false) {
                this.saveOption.directory = this.searchOption.keyword;
                this.saveOption = cloneDeep(this.saveOption);

                if (this.encodeOption !== null) {
                    this.encodeOption.directory1 = this.searchOption.keyword;
                }
            }
        }

        // エンコード設定
        if (this.isEditingRule() === false && this.settingModel.getSavedValue().isEnableEncodingSettingWhenCreateRule === true && this.encodeOption !== null) {
            const items = this.getEncodeModeItems();
            if (items.length > 0) {
                this.encodeOption.mode1 = items[0];
            }
        }
    }

    /**
     * searchOption の準備
     */
    private prepSearchOption(): void {
        if (this.searchOption === null) {
            throw new Error('searchOption is null');
        }

        // keyword
        if (this.searchOption.keyword === null) {
            this.searchOption.keywordOption.keyCS = false;
            this.searchOption.keywordOption.keyRegExp = false;
            this.searchOption.keywordOption.name = false;
            this.searchOption.keywordOption.description = false;
            this.searchOption.keywordOption.extended = false;
        } else if (this.isDisabledMainKeywordOption(this.searchOption.keywordOption) === true) {
            this.searchOption.keywordOption.name = true;
            this.searchOption.keywordOption.description = true;
        }

        // ignore keyword
        if (this.searchOption.ignoreKeyword === null) {
            this.searchOption.ignoreKeywordOption.keyCS = false;
            this.searchOption.ignoreKeywordOption.keyRegExp = false;
            this.searchOption.ignoreKeywordOption.name = false;
            this.searchOption.ignoreKeywordOption.description = false;
            this.searchOption.ignoreKeywordOption.extended = false;
        } else if (this.isDisabledMainKeywordOption(this.searchOption.ignoreKeywordOption) === true) {
            this.searchOption.ignoreKeywordOption.name = true;
            this.searchOption.ignoreKeywordOption.description = true;
        }

        // channels
        if (this.searchOption.channels.length > 0) {
            this.searchOption.broadcastWave.GR.isEnable = false;
            this.searchOption.broadcastWave.BS.isEnable = false;
            this.searchOption.broadcastWave.CS.isEnable = false;
            this.searchOption.broadcastWave.SKY.isEnable = false;
            this.searchOption.broadcastWave.NW1.isEnable = false;
            this.searchOption.broadcastWave.NW2.isEnable = false;
            this.searchOption.broadcastWave.NW3.isEnable = false;
            this.searchOption.broadcastWave.NW4.isEnable = false;
            this.searchOption.broadcastWave.NW5.isEnable = false;
            this.searchOption.broadcastWave.NW6.isEnable = false;
            this.searchOption.broadcastWave.NW7.isEnable = false;
            this.searchOption.broadcastWave.NW8.isEnable = false;
            this.searchOption.broadcastWave.NW9.isEnable = false;
            this.searchOption.broadcastWave.NW10.isEnable = false;
            this.searchOption.broadcastWave.NW11.isEnable = false;
            this.searchOption.broadcastWave.NW12.isEnable = false;
            this.searchOption.broadcastWave.NW13.isEnable = false;
            this.searchOption.broadcastWave.NW14.isEnable = false;
            this.searchOption.broadcastWave.NW15.isEnable = false;
            this.searchOption.broadcastWave.NW16.isEnable = false;
            this.searchOption.broadcastWave.NW17.isEnable = false;
            this.searchOption.broadcastWave.NW18.isEnable = false;
            this.searchOption.broadcastWave.NW19.isEnable = false;
            this.searchOption.broadcastWave.NW20.isEnable = false;
            this.searchOption.broadcastWave.NW21.isEnable = false;
            this.searchOption.broadcastWave.NW22.isEnable = false;
            this.searchOption.broadcastWave.NW23.isEnable = false;
            this.searchOption.broadcastWave.NW24.isEnable = false;
            this.searchOption.broadcastWave.NW25.isEnable = false;
            this.searchOption.broadcastWave.NW26.isEnable = false;
            this.searchOption.broadcastWave.NW27.isEnable = false;
            this.searchOption.broadcastWave.NW28.isEnable = false;
            this.searchOption.broadcastWave.NW29.isEnable = false;
            this.searchOption.broadcastWave.NW30.isEnable = false;
            this.searchOption.broadcastWave.NW31.isEnable = false;
            this.searchOption.broadcastWave.NW32.isEnable = false;
            this.searchOption.broadcastWave.NW33.isEnable = false;
            this.searchOption.broadcastWave.NW34.isEnable = false;
            this.searchOption.broadcastWave.NW35.isEnable = false;
            this.searchOption.broadcastWave.NW36.isEnable = false;
            this.searchOption.broadcastWave.NW37.isEnable = false;
            this.searchOption.broadcastWave.NW38.isEnable = false;
            this.searchOption.broadcastWave.NW39.isEnable = false;
            this.searchOption.broadcastWave.NW40.isEnable = false;
            this.searchOption.broadcastWave.BS4K.isEnable = false;
            this.searchOption.broadcastWave.CS4K.isEnable = false;
        } else if (this.isDisabledAllBroadcasWave(this.searchOption.broadcastWave)) {
            this.searchOption.broadcastWave.GR.isEnable = true;
            this.searchOption.broadcastWave.BS.isEnable = true;
            this.searchOption.broadcastWave.CS.isEnable = true;
            this.searchOption.broadcastWave.SKY.isEnable = true;
            this.searchOption.broadcastWave.NW1.isEnable = true;
            this.searchOption.broadcastWave.NW2.isEnable = true;
            this.searchOption.broadcastWave.NW3.isEnable = true;
            this.searchOption.broadcastWave.NW4.isEnable = true;
            this.searchOption.broadcastWave.NW5.isEnable = true;
            this.searchOption.broadcastWave.NW6.isEnable = true;
            this.searchOption.broadcastWave.NW7.isEnable = true;
            this.searchOption.broadcastWave.NW8.isEnable = true;
            this.searchOption.broadcastWave.NW9.isEnable = true;
            this.searchOption.broadcastWave.NW10.isEnable = true;
            this.searchOption.broadcastWave.NW11.isEnable = true;
            this.searchOption.broadcastWave.NW12.isEnable = true;
            this.searchOption.broadcastWave.NW13.isEnable = true;
            this.searchOption.broadcastWave.NW14.isEnable = true;
            this.searchOption.broadcastWave.NW15.isEnable = true;
            this.searchOption.broadcastWave.NW16.isEnable = true;
            this.searchOption.broadcastWave.NW17.isEnable = true;
            this.searchOption.broadcastWave.NW18.isEnable = true;
            this.searchOption.broadcastWave.NW19.isEnable = true;
            this.searchOption.broadcastWave.NW20.isEnable = true;
            this.searchOption.broadcastWave.NW21.isEnable = true;
            this.searchOption.broadcastWave.NW22.isEnable = true;
            this.searchOption.broadcastWave.NW23.isEnable = true;
            this.searchOption.broadcastWave.NW24.isEnable = true;
            this.searchOption.broadcastWave.NW25.isEnable = true;
            this.searchOption.broadcastWave.NW26.isEnable = true;
            this.searchOption.broadcastWave.NW27.isEnable = true;
            this.searchOption.broadcastWave.NW28.isEnable = true;
            this.searchOption.broadcastWave.NW29.isEnable = true;
            this.searchOption.broadcastWave.NW30.isEnable = true;
            this.searchOption.broadcastWave.NW31.isEnable = true;
            this.searchOption.broadcastWave.NW32.isEnable = true;
            this.searchOption.broadcastWave.NW33.isEnable = true;
            this.searchOption.broadcastWave.NW34.isEnable = true;
            this.searchOption.broadcastWave.NW35.isEnable = true;
            this.searchOption.broadcastWave.NW36.isEnable = true;
            this.searchOption.broadcastWave.NW37.isEnable = true;
            this.searchOption.broadcastWave.NW38.isEnable = true;
            this.searchOption.broadcastWave.NW39.isEnable = true;
            this.searchOption.broadcastWave.NW40.isEnable = true;
            this.searchOption.broadcastWave.BS4K.isEnable = true;
            this.searchOption.broadcastWave.CS4K.isEnable = true;
        }

        // time range
        if (typeof this.searchOption.startTime === 'undefined' || typeof this.searchOption.rangeTime === 'undefined') {
            this.searchOption.startTime = undefined;
            this.searchOption.rangeTime = undefined;
        }

        // week
        if (
            this.searchOption.week.mon === false &&
            this.searchOption.week.tue === false &&
            this.searchOption.week.wed === false &&
            this.searchOption.week.thu === false &&
            this.searchOption.week.fri === false &&
            this.searchOption.week.sat === false &&
            this.searchOption.week.sun === false
        ) {
            this.searchOption.week.mon = true;
            this.searchOption.week.tue = true;
            this.searchOption.week.wed = true;
            this.searchOption.week.thu = true;
            this.searchOption.week.fri = true;
            this.searchOption.week.sat = true;
            this.searchOption.week.sun = true;
        }

        // period
        if (this.searchOption.startPeriod === null || this.searchOption.endPeriod === null) {
            this.searchOption.startPeriod = null;
            this.searchOption.endPeriod = null;
        }
    }

    /**
     * keywordOption の name, description, extend すべてが有効になっていないか
     * @param option: KeywordOption
     * return boolean オプションが無効の場合は true を返す
     */
    private isDisabledMainKeywordOption(option: KeywordOption): boolean {
        return option.name === false && option.description === false && option.extended === false;
    }

    private isDisabledAllBroadcasWave(broadcas: BroadcastWave): boolean {
        if (broadcas.GR.isShow === true && broadcas.GR.isEnable === true) {
            return false;
        }

        if (broadcas.BS.isShow === true && broadcas.BS.isEnable === true) {
            return false;
        }

        if (broadcas.CS.isShow === true && broadcas.CS.isEnable === true) {
            return false;
        }

        if (broadcas.SKY.isShow === true && broadcas.SKY.isEnable === true) {
            return false;
        }

        if (broadcas.NW1.isShow === true && broadcas.NW1.isEnable === true) {
            return false;
        }

        if (broadcas.NW2.isShow === true && broadcas.NW2.isEnable === true) {
            return false;
        }

        if (broadcas.NW3.isShow === true && broadcas.NW3.isEnable === true) {
            return false;
        }

        if (broadcas.NW4.isShow === true && broadcas.NW4.isEnable === true) {
            return false;
        }

        if (broadcas.NW5.isShow === true && broadcas.NW5.isEnable === true) {
            return false;
        }

        if (broadcas.NW6.isShow === true && broadcas.NW6.isEnable === true) {
            return false;
        }

        if (broadcas.NW7.isShow === true && broadcas.NW7.isEnable === true) {
            return false;
        }

        if (broadcas.NW8.isShow === true && broadcas.NW8.isEnable === true) {
            return false;
        }

        if (broadcas.NW9.isShow === true && broadcas.NW9.isEnable === true) {
            return false;
        }

        if (broadcas.NW10.isShow === true && broadcas.NW10.isEnable === true) {
            return false;
        }

        if (broadcas.NW11.isShow === true && broadcas.NW11.isEnable === true) {
            return false;
        }

        if (broadcas.NW12.isShow === true && broadcas.NW12.isEnable === true) {
            return false;
        }

        if (broadcas.NW13.isShow === true && broadcas.NW13.isEnable === true) {
            return false;
        }

        if (broadcas.NW14.isShow === true && broadcas.NW14.isEnable === true) {
            return false;
        }

        if (broadcas.NW15.isShow === true && broadcas.NW15.isEnable === true) {
            return false;
        }

        if (broadcas.NW16.isShow === true && broadcas.NW16.isEnable === true) {
            return false;
        }

        if (broadcas.NW17.isShow === true && broadcas.NW17.isEnable === true) {
            return false;
        }

        if (broadcas.NW18.isShow === true && broadcas.NW18.isEnable === true) {
            return false;
        }

        if (broadcas.NW19.isShow === true && broadcas.NW19.isEnable === true) {
            return false;
        }

        if (broadcas.NW20.isShow === true && broadcas.NW20.isEnable === true) {
            return false;
        }

        if (broadcas.NW21.isShow === true && broadcas.NW21.isEnable === true) {
            return false;
        }

        if (broadcas.NW22.isShow === true && broadcas.NW22.isEnable === true) {
            return false;
        }

        if (broadcas.NW23.isShow === true && broadcas.NW23.isEnable === true) {
            return false;
        }

        if (broadcas.NW24.isShow === true && broadcas.NW24.isEnable === true) {
            return false;
        }

        if (broadcas.NW25.isShow === true && broadcas.NW25.isEnable === true) {
            return false;
        }

        if (broadcas.NW26.isShow === true && broadcas.NW26.isEnable === true) {
            return false;
        }

        if (broadcas.NW27.isShow === true && broadcas.NW27.isEnable === true) {
            return false;
        }

        if (broadcas.NW28.isShow === true && broadcas.NW28.isEnable === true) {
            return false;
        }

        if (broadcas.NW29.isShow === true && broadcas.NW29.isEnable === true) {
            return false;
        }

        if (broadcas.NW30.isShow === true && broadcas.NW30.isEnable === true) {
            return false;
        }

        if (broadcas.NW31.isShow === true && broadcas.NW31.isEnable === true) {
            return false;
        }

        if (broadcas.NW32.isShow === true && broadcas.NW32.isEnable === true) {
            return false;
        }

        if (broadcas.NW33.isShow === true && broadcas.NW33.isEnable === true) {
            return false;
        }

        if (broadcas.NW34.isShow === true && broadcas.NW34.isEnable === true) {
            return false;
        }

        if (broadcas.NW35.isShow === true && broadcas.NW35.isEnable === true) {
            return false;
        }

        if (broadcas.NW36.isShow === true && broadcas.NW36.isEnable === true) {
            return false;
        }

        if (broadcas.NW37.isShow === true && broadcas.NW37.isEnable === true) {
            return false;
        }

        if (broadcas.NW38.isShow === true && broadcas.NW38.isEnable === true) {
            return false;
        }

        if (broadcas.NW39.isShow === true && broadcas.NW39.isEnable === true) {
            return false;
        }

        if (broadcas.NW40.isShow === true && broadcas.NW40.isEnable === true) {
            return false;
        }

        if (broadcas.BS4K.isShow === true && broadcas.BS4K.isEnable === true) {
            return false;
        }

        if (broadcas.CS4K.isShow === true && broadcas.CS4K.isEnable === true) {
            return false;
        }

        return true;
    }

    /**
     * 番組を検索し結果を取得する
     * @return Promise<void>
     */
    public async fetchSearchResult(): Promise<void> {
        if (this.searchOption === null) {
            throw new Error('searchOption is null');
        }

        const pageGeneration = this.pageGeneration;
        const generation = ++this.searchGeneration;
        const isCurrent = (): boolean => pageGeneration === this.pageGeneration && generation === this.searchGeneration;

        const scheduleSearchOption = this.createScheduleSearchOption(this.searchOption);
        let newResult: apid.ScheduleProgramItem[];
        let reserveIndex: ReserveStateItemIndex;
        try {
            newResult = await this.scheduleApiModel.getScheduleSearch(scheduleSearchOption);
            reserveIndex = await this.getReserveIndex(newResult);
        } catch (err) {
            // 新しい検索や対象の変更の後に失敗した場合は、その結果を表示しない
            if (!isCurrent()) {
                return;
            }
            throw err;
        }

        // 応答が古い (後から新しい検索が始まった・対象が変わった) 場合は結果を反映しない
        if (!isCurrent()) {
            return;
        }

        this.fetchToruForResult(newResult);

        this.searchResult = newResult.map(p => {
            const startAt = DateUtil.getJaDate(new Date(p.startAt));
            const endAt = DateUtil.getJaDate(new Date(p.endAt));
            const channel = this.channelModel.findChannel(p.channelId, this.settingModel.getSavedValue().isHalfWidthDisplayed);
            const reserveType = typeof reserveIndex[p.id] === 'undefined' ? 'none' : reserveIndex[p.id].type;

            const result: SearchResultItem = {
                display: {
                    channelName: channel === null ? p.channelId.toString(10) : channel.name,
                    name: p.name,
                    day: DateUtil.format(startAt, 'MM/dd'),
                    dow: DateUtil.format(startAt, 'w'),
                    startTime: DateUtil.format(startAt, 'hh:mm'),
                    endTime: DateUtil.format(endAt, 'hh:mm'),
                    duration: Math.floor((p.endAt - p.startAt) / 1000 / 60),
                    description: p.description,
                    extended: p.extended,
                    reserveType: reserveType,
                },
                channel: channel,
                program: p,
            };

            if (typeof reserveIndex[p.id] !== 'undefined') {
                result.reserve = {
                    type: reserveType,
                    reserveId: reserveIndex[p.id].item.reserveId,
                    ruleId: reserveIndex[p.id].item.ruleId,
                };
            }

            return result;
        });
    }

    /**
     * ReserveStateItemIndex を取得する
     * @param items: apid.ScheduleProgramItem[]
     * @return Promise<ReserveStateItemIndex>
     */
    private async getReserveIndex(items: apid.ScheduleProgramItem[]): Promise<ReserveStateItemIndex> {
        const option = this.createGetReserveListOption(items);

        if (option === null) {
            return {};
        }

        return await this.reserveIndexUtil.getReserveIndex(option);
    }

    /**
     * apid.ScheduleProgramItem[] から apid.GetReserveListsOption を生成する
     * @param items: apid.ScheduleProgramItem[]
     * @return apid.GetReserveListsOption | null items がからの場合は null を返す
     */
    private createGetReserveListOption(items: apid.ScheduleProgramItem[]): apid.GetReserveListsOption | null {
        if (items.length === 0) {
            return null;
        }

        const option: apid.GetReserveListsOption = {
            startAt: items[0].startAt,
            endAt: items[0].endAt,
        };

        for (const item of items) {
            if (option.startAt > item.startAt) {
                option.startAt = item.startAt;
            }

            if (option.endAt < item.endAt) {
                option.endAt = item.endAt;
            }
        }

        return option;
    }

    /**
     * SearchOption から apid.ScheduleSearchOption を生成する
     * @param option: SearchOption
     * @return apid.ScheduleSearchOption
     */
    private createScheduleSearchOption(option: SearchOption): apid.ScheduleSearchOption {
        const result: apid.ScheduleSearchOption & { toruSort?: 'popularity' | 'toruCount'; toruDisplayMode?: 'national' | 'local' } = {
            option: this.createRuleSearchOption(option),
            isHalfWidth: this.settingModel.getSavedValue().isHalfWidthDisplayed,
            limit: this.settingModel.getSavedValue().searchLength,
            toruDisplayMode: this.toruDisplaySetting.getSavedValue().countMode ?? 'national',
        };
        // 並び替えはサーバ側で件数を切る前に行う (取得済みページだけを並べ替えない)
        if (this.toruSort !== 'none') {
            result.toruSort = this.toruSort === 'popularity' ? 'popularity' : 'toruCount';
        }
        // 放送中のみは検索の送信時だけ付ける (createRuleSearchOption には入れないため、ルールには保存されない)
        if (option.onAirOnly === true) {
            result.onAirOnly = true;
        }
        return result;
    }

    /**
     * 検索結果のトル数を取得する (失敗しても検索結果は表示する)
     * @param programs: apid.ScheduleProgramItem[]
     */
    private fetchToruForResult(programs: apid.ScheduleProgramItem[]): void {
        const ids = programs.map(p => p.id);
        if (ids.length === 0) return;
        this.toruState
            .fetchStatus()
            .then(() => this.toruState.fetchCounts(ids))
            .catch(err => console.error(err));
    }

    /**
     * 人気度順・トル数順の並びを設定する
     * @param value: ToruSearchSort
     */
    public setToruSort(value: ToruSearchSort): void {
        this.toruSort = value;
    }

    /**
     * SearchOption から apid.RuleSearchOption を生成する
     * @param option: SearchOption
     * @return apid.RuleSearchOption
     */
    private createRuleSearchOption(option: SearchOption): apid.RuleSearchOption {
        const ruleOption: apid.RuleSearchOption = {};
        ruleOption.ignoreKeywordMatch = option.ignoreKeywordMatch;
        ruleOption.isFuzzy = option.isFuzzy;
        ruleOption.isGenreExclusion = option.isGenreExclusion;
        ruleOption.isChannelExclusion = option.isChannelExclusion;
        ruleOption.isTimeExclusion = option.isTimeExclusion;
        // keyword
        if (option.keyword !== null) {
            ruleOption.keyword = option.keyword;
            ruleOption.keyCS = option.keywordOption.keyCS;
            ruleOption.keyRegExp = option.keywordOption.keyRegExp;
            ruleOption.name = option.keywordOption.name;
            ruleOption.description = option.keywordOption.description;
            ruleOption.extended = option.keywordOption.extended;
        }

        // ignore keyword
        if (option.ignoreKeyword !== null) {
            ruleOption.ignoreKeyword = option.ignoreKeyword;
            ruleOption.ignoreKeyCS = option.ignoreKeywordOption.keyCS;
            ruleOption.ignoreKeyRegExp = option.ignoreKeywordOption.keyRegExp;
            ruleOption.ignoreName = option.ignoreKeywordOption.name;
            ruleOption.ignoreDescription = option.ignoreKeywordOption.description;
            ruleOption.ignoreExtended = option.ignoreKeywordOption.extended;
        }

        // channels
        if (option.channels.length > 0) {
            ruleOption.channelIds = option.channels;
        } else if (this.isEnabledAllBroadcasWave(option.broadcastWave) === false) {
            if (option.broadcastWave.GR.isShow === true) {
                ruleOption.GR = option.broadcastWave.GR.isEnable;
            }
            if (option.broadcastWave.BS.isShow === true) {
                ruleOption.BS = option.broadcastWave.BS.isEnable;
            }
            if (option.broadcastWave.CS.isShow === true) {
                ruleOption.CS = option.broadcastWave.CS.isEnable;
            }
            if (option.broadcastWave.SKY.isShow === true) {
                ruleOption.SKY = option.broadcastWave.SKY.isEnable;
            }
            if (option.broadcastWave.NW1.isShow === true) {
                ruleOption.NW1 = option.broadcastWave.NW1.isEnable;
            }
            if (option.broadcastWave.NW2.isShow === true) {
                ruleOption.NW2 = option.broadcastWave.NW2.isEnable;
            }
            if (option.broadcastWave.NW3.isShow === true) {
                ruleOption.NW3 = option.broadcastWave.NW3.isEnable;
            }
            if (option.broadcastWave.NW4.isShow === true) {
                ruleOption.NW4 = option.broadcastWave.NW4.isEnable;
            }
            if (option.broadcastWave.NW5.isShow === true) {
                ruleOption.NW5 = option.broadcastWave.NW5.isEnable;
            }
            if (option.broadcastWave.NW6.isShow === true) {
                ruleOption.NW6 = option.broadcastWave.NW6.isEnable;
            }
            if (option.broadcastWave.NW7.isShow === true) {
                ruleOption.NW7 = option.broadcastWave.NW7.isEnable;
            }
            if (option.broadcastWave.NW8.isShow === true) {
                ruleOption.NW8 = option.broadcastWave.NW8.isEnable;
            }
            if (option.broadcastWave.NW9.isShow === true) {
                ruleOption.NW9 = option.broadcastWave.NW9.isEnable;
            }
            if (option.broadcastWave.NW10.isShow === true) {
                ruleOption.NW10 = option.broadcastWave.NW10.isEnable;
            }
            if (option.broadcastWave.NW11.isShow === true) {
                ruleOption.NW11 = option.broadcastWave.NW11.isEnable;
            }
            if (option.broadcastWave.NW12.isShow === true) {
                ruleOption.NW12 = option.broadcastWave.NW12.isEnable;
            }
            if (option.broadcastWave.NW13.isShow === true) {
                ruleOption.NW13 = option.broadcastWave.NW13.isEnable;
            }
            if (option.broadcastWave.NW14.isShow === true) {
                ruleOption.NW14 = option.broadcastWave.NW14.isEnable;
            }
            if (option.broadcastWave.NW15.isShow === true) {
                ruleOption.NW15 = option.broadcastWave.NW15.isEnable;
            }
            if (option.broadcastWave.NW16.isShow === true) {
                ruleOption.NW16 = option.broadcastWave.NW16.isEnable;
            }
            if (option.broadcastWave.NW17.isShow === true) {
                ruleOption.NW17 = option.broadcastWave.NW17.isEnable;
            }
            if (option.broadcastWave.NW18.isShow === true) {
                ruleOption.NW18 = option.broadcastWave.NW18.isEnable;
            }
            if (option.broadcastWave.NW19.isShow === true) {
                ruleOption.NW19 = option.broadcastWave.NW19.isEnable;
            }
            if (option.broadcastWave.NW20.isShow === true) {
                ruleOption.NW20 = option.broadcastWave.NW20.isEnable;
            }
            if (option.broadcastWave.NW21.isShow === true) {
                ruleOption.NW21 = option.broadcastWave.NW21.isEnable;
            }
            if (option.broadcastWave.NW22.isShow === true) {
                ruleOption.NW22 = option.broadcastWave.NW22.isEnable;
            }
            if (option.broadcastWave.NW23.isShow === true) {
                ruleOption.NW23 = option.broadcastWave.NW23.isEnable;
            }
            if (option.broadcastWave.NW24.isShow === true) {
                ruleOption.NW24 = option.broadcastWave.NW24.isEnable;
            }
            if (option.broadcastWave.NW25.isShow === true) {
                ruleOption.NW25 = option.broadcastWave.NW25.isEnable;
            }
            if (option.broadcastWave.NW26.isShow === true) {
                ruleOption.NW26 = option.broadcastWave.NW26.isEnable;
            }
            if (option.broadcastWave.NW27.isShow === true) {
                ruleOption.NW27 = option.broadcastWave.NW27.isEnable;
            }
            if (option.broadcastWave.NW28.isShow === true) {
                ruleOption.NW28 = option.broadcastWave.NW28.isEnable;
            }
            if (option.broadcastWave.NW29.isShow === true) {
                ruleOption.NW29 = option.broadcastWave.NW29.isEnable;
            }
            if (option.broadcastWave.NW30.isShow === true) {
                ruleOption.NW30 = option.broadcastWave.NW30.isEnable;
            }
            if (option.broadcastWave.NW31.isShow === true) {
                ruleOption.NW31 = option.broadcastWave.NW31.isEnable;
            }
            if (option.broadcastWave.NW32.isShow === true) {
                ruleOption.NW32 = option.broadcastWave.NW32.isEnable;
            }
            if (option.broadcastWave.NW33.isShow === true) {
                ruleOption.NW33 = option.broadcastWave.NW33.isEnable;
            }
            if (option.broadcastWave.NW34.isShow === true) {
                ruleOption.NW34 = option.broadcastWave.NW34.isEnable;
            }
            if (option.broadcastWave.NW35.isShow === true) {
                ruleOption.NW35 = option.broadcastWave.NW35.isEnable;
            }
            if (option.broadcastWave.NW36.isShow === true) {
                ruleOption.NW36 = option.broadcastWave.NW36.isEnable;
            }
            if (option.broadcastWave.NW37.isShow === true) {
                ruleOption.NW37 = option.broadcastWave.NW37.isEnable;
            }
            if (option.broadcastWave.NW38.isShow === true) {
                ruleOption.NW38 = option.broadcastWave.NW38.isEnable;
            }
            if (option.broadcastWave.NW39.isShow === true) {
                ruleOption.NW39 = option.broadcastWave.NW39.isEnable;
            }
            if (option.broadcastWave.NW40.isShow === true) {
                ruleOption.NW40 = option.broadcastWave.NW40.isEnable;
            }
            if (option.broadcastWave.BS4K.isShow === true) {
                ruleOption.BS4K = option.broadcastWave.BS4K.isEnable;
            }
            if (option.broadcastWave.CS4K.isShow === true) {
                ruleOption.CS4K = option.broadcastWave.CS4K.isEnable;
            }
        }

        // genres
        const genres: apid.Genre[] = [];
        for (const genre in option.genres) {
            if (option.genres[genre].isEnable === true) {
                genres.push({
                    genre: parseInt(genre, 10),
                });
                continue;
            }

            for (const subGenre in option.genres[genre].subGenreIndex) {
                if (option.genres[genre].subGenreIndex[subGenre] === true) {
                    genres.push({
                        genre: parseInt(genre, 10),
                        subGenre: parseInt(subGenre, 10),
                    });
                }
            }
        }
        if (genres.length > 0) {
            ruleOption.genres = genres;
        }

        // time
        const ranges =
            option.timeRanges.length > 0 ? option.timeRanges : [{ startTime: option.startTime, rangeTime: option.rangeTime, startMinute: 0, rangeMinute: 0, week: option.week }];
        ruleOption.times = ranges.map(range => {
            const time: apid.SearchTime = { week: this.convertWeekToRuleWeek(range.week) };
            if (typeof range.startTime !== 'undefined') time.start = range.startTime;
            if (typeof range.rangeTime !== 'undefined') time.range = range.rangeTime;
            if (range.startMinute > 0) time.startMinute = range.startMinute;
            if (range.rangeMinute > 0) time.rangeMinute = range.rangeMinute;
            return time;
        });

        // isFree
        if (option.isFree === true) {
            ruleOption.isFree = option.isFree;
        }

        // duration
        if (option.durationMin !== null) {
            ruleOption.durationMin = option.durationMin * 60;
        }
        if (option.durationMax !== null) {
            ruleOption.durationMax = option.durationMax * 60;
        }

        // periiod
        if (option.startPeriod !== null && option.endPeriod !== null) {
            ruleOption.searchPeriods = [
                {
                    startAt: option.startPeriod.getTime(),
                    endAt: option.endPeriod.getTime(),
                },
            ];
        }

        return ruleOption;
    }

    /**
     * 有効な放送波が全て有効か返す
     * @param broadcas: BroadcastWave
     * @return boolean true なら有効
     */
    private isEnabledAllBroadcasWave(broadcas: BroadcastWave): boolean {
        if (broadcas.GR.isShow === true && broadcas.GR.isEnable !== true) {
            return false;
        }

        if (broadcas.BS.isShow === true && broadcas.BS.isEnable !== true) {
            return false;
        }

        if (broadcas.CS.isShow === true && broadcas.CS.isEnable !== true) {
            return false;
        }

        if (broadcas.SKY.isShow === true && broadcas.SKY.isEnable !== true) {
            return false;
        }

        if (broadcas.NW1.isShow === true && broadcas.NW1.isEnable !== true) {
            return false;
        }

        if (broadcas.NW2.isShow === true && broadcas.NW2.isEnable !== true) {
            return false;
        }

        if (broadcas.NW3.isShow === true && broadcas.NW3.isEnable !== true) {
            return false;
        }

        if (broadcas.NW4.isShow === true && broadcas.NW4.isEnable !== true) {
            return false;
        }

        if (broadcas.NW5.isShow === true && broadcas.NW5.isEnable !== true) {
            return false;
        }

        if (broadcas.NW6.isShow === true && broadcas.NW6.isEnable !== true) {
            return false;
        }

        if (broadcas.NW7.isShow === true && broadcas.NW7.isEnable !== true) {
            return false;
        }

        if (broadcas.NW8.isShow === true && broadcas.NW8.isEnable !== true) {
            return false;
        }

        if (broadcas.NW9.isShow === true && broadcas.NW9.isEnable !== true) {
            return false;
        }

        if (broadcas.NW10.isShow === true && broadcas.NW10.isEnable !== true) {
            return false;
        }

        if (broadcas.NW11.isShow === true && broadcas.NW11.isEnable !== true) {
            return false;
        }

        if (broadcas.NW12.isShow === true && broadcas.NW12.isEnable !== true) {
            return false;
        }

        if (broadcas.NW13.isShow === true && broadcas.NW13.isEnable !== true) {
            return false;
        }

        if (broadcas.NW14.isShow === true && broadcas.NW14.isEnable !== true) {
            return false;
        }

        if (broadcas.NW15.isShow === true && broadcas.NW15.isEnable !== true) {
            return false;
        }

        if (broadcas.NW16.isShow === true && broadcas.NW16.isEnable !== true) {
            return false;
        }

        if (broadcas.NW17.isShow === true && broadcas.NW17.isEnable !== true) {
            return false;
        }

        if (broadcas.NW18.isShow === true && broadcas.NW18.isEnable !== true) {
            return false;
        }

        if (broadcas.NW19.isShow === true && broadcas.NW19.isEnable !== true) {
            return false;
        }

        if (broadcas.NW20.isShow === true && broadcas.NW20.isEnable !== true) {
            return false;
        }

        if (broadcas.NW21.isShow === true && broadcas.NW21.isEnable !== true) {
            return false;
        }

        if (broadcas.NW22.isShow === true && broadcas.NW22.isEnable !== true) {
            return false;
        }

        if (broadcas.NW23.isShow === true && broadcas.NW23.isEnable !== true) {
            return false;
        }

        if (broadcas.NW24.isShow === true && broadcas.NW24.isEnable !== true) {
            return false;
        }

        if (broadcas.NW25.isShow === true && broadcas.NW25.isEnable !== true) {
            return false;
        }

        if (broadcas.NW26.isShow === true && broadcas.NW26.isEnable !== true) {
            return false;
        }

        if (broadcas.NW27.isShow === true && broadcas.NW27.isEnable !== true) {
            return false;
        }

        if (broadcas.NW28.isShow === true && broadcas.NW28.isEnable !== true) {
            return false;
        }

        if (broadcas.NW29.isShow === true && broadcas.NW29.isEnable !== true) {
            return false;
        }

        if (broadcas.NW30.isShow === true && broadcas.NW30.isEnable !== true) {
            return false;
        }

        if (broadcas.NW31.isShow === true && broadcas.NW31.isEnable !== true) {
            return false;
        }

        if (broadcas.NW32.isShow === true && broadcas.NW32.isEnable !== true) {
            return false;
        }

        if (broadcas.NW33.isShow === true && broadcas.NW33.isEnable !== true) {
            return false;
        }

        if (broadcas.NW34.isShow === true && broadcas.NW34.isEnable !== true) {
            return false;
        }

        if (broadcas.NW35.isShow === true && broadcas.NW35.isEnable !== true) {
            return false;
        }

        if (broadcas.NW36.isShow === true && broadcas.NW36.isEnable !== true) {
            return false;
        }

        if (broadcas.NW37.isShow === true && broadcas.NW37.isEnable !== true) {
            return false;
        }

        if (broadcas.NW38.isShow === true && broadcas.NW38.isEnable !== true) {
            return false;
        }

        if (broadcas.NW39.isShow === true && broadcas.NW39.isEnable !== true) {
            return false;
        }

        if (broadcas.NW40.isShow === true && broadcas.NW40.isEnable !== true) {
            return false;
        }

        if (broadcas.BS4K.isShow === true && broadcas.BS4K.isEnable !== true) {
            return false;
        }

        if (broadcas.CS4K.isShow === true && broadcas.CS4K.isEnable !== true) {
            return false;
        }

        return true;
    }

    /**
     * Week を Rule の week に変換する
     * @param week: Week
     * @return number
     */
    private convertWeekToRuleWeek(week: Week): number {
        let weekNum = 0;
        if (week.sun === true) {
            weekNum += 0x01;
        }
        if (week.mon === true) {
            weekNum += 0x02;
        }
        if (week.tue === true) {
            weekNum += 0x04;
        }
        if (week.wed === true) {
            weekNum += 0x08;
        }
        if (week.thu === true) {
            weekNum += 0x10;
        }
        if (week.fri === true) {
            weekNum += 0x20;
        }
        if (week.sat === true) {
            weekNum += 0x40;
        }

        return weekNum === 0 ? 0x7f : weekNum;
    }

    /**
     * Rule の week を Week に変換する
     * @param week: number
     * @return Week
     */
    private convertRuleWeekToWeek(week: number): Week {
        return {
            sun: (week & 0x01) !== 0,
            mon: (week & 0x02) !== 0,
            tue: (week & 0x04) !== 0,
            wed: (week & 0x08) !== 0,
            thu: (week & 0x10) !== 0,
            fri: (week & 0x20) !== 0,
            sat: (week & 0x40) !== 0,
        };
    }

    /**
     * 取得した検索結果を返す
     * @return SearchResultItem[] | null
     */
    public getSearchResult(): SearchResultItem[] | null {
        return this.searchResult;
    }

    /**
     * ルールの予約情報を取得する
     */
    public async fetchRuleReserves(): Promise<void> {
        if (this.ruleId === null) {
            throw new Error('RuleIdIsNull');
        }

        const pageGeneration = this.pageGeneration;
        const generation = ++this.reservesGeneration;
        const isCurrent = (): boolean => pageGeneration === this.pageGeneration && generation === this.reservesGeneration;

        let result: apid.Reserves;
        try {
            result = await this.reservesApiModel.gets({
                type: 'all',
                isHalfWidth: this.settingModel.getSavedValue().isHalfWidthDisplayed,
                ruleId: this.ruleId,
            });
        } catch (err) {
            if (!isCurrent()) {
                return;
            }
            throw err;
        }

        // 古い応答は、対象の変更後や後続の取得の後に届いても反映しない
        if (!isCurrent()) {
            return;
        }

        this.reservesResult = result.reserves;
    }

    /**
     * 取得した予約情報を返す
     * @return apid.ReserveItem[]
     */
    public getRuleReservesResult(): ReserveStateData[] {
        return this.reservesResult === null
            ? []
            : this.reserveStateUtil.convertReserveItemsToStateDatas(this.reservesResult, this.settingModel.getSavedValue().isHalfWidthDisplayed);
    }

    /**
     * 録画先ディレクトリの一覧を返す
     * @return string[]
     */
    public getPrentDirectoryItems(): string[] {
        const config = this.serverConfig.getConfig();

        return config === null ? [] : config.recorded;
    }

    /**
     * エンコードモード一覧を返す
     * @return string
     */
    public getEncodeModeItems(): string[] {
        const config = this.serverConfig.getConfig();

        return config === null ? [] : config.encode;
    }

    public getRecordingMarginHint(): string {
        const margins = this.serverConfig.getConfig()?.recordingMargins ?? { startMarginSec: 5, endMarginSec: 5 };
        return `空欄なら全体設定 (現在 開始 ${margins.startMarginSec} 秒 / 終了 ${margins.endMarginSec} 秒)`;
    }

    /**
     * エンコードに対応しているか
     */
    public isEnableEncodeMode(): boolean {
        return this.getEncodeModeItems().length > 0;
    }

    /**
     * ルール編集か?
     * @return boolean true でルール編集
     */
    public isEditingRule(): boolean {
        return this.ruleId !== null;
    }

    /**
     * ルールの追加
     */
    public async addRule(): Promise<void> {
        await this.ruleApiModel.add(this.createAddRuleOption());
    }

    /**
     * ルール追加用のデータを生成する
     * @return apid.AddRuleOption
     */
    private createAddRuleOption(): apid.AddRuleOption {
        let rule: apid.AddRuleOption | null = null;

        if (getRuleOptionMode(this.isTimeSpecification) === 'search') {
            if (this.searchOption === null) {
                throw new Error('SearchOptionIsNull');
            }
            if (this.reserveOption === null) {
                throw new Error('ReserveOptionIsNull');
            }

            rule = {
                isTimeSpecification: false,
                searchOption: this.createRuleSearchOption(this.searchOption),
                reserveOption: this.createRuleReserveOption(this.reserveOption),
            };
        } else {
            if (this.timeReserveOption === null) {
                throw new Error('TimeReserveOptionIsNull');
            }
            if (this.reserveOption === null) {
                throw new Error('ReserveOptionIsNull');
            }

            rule = {
                isTimeSpecification: true,
                searchOption: this.createTimeSpecificationRuleSearchOption(this.timeReserveOption),
                reserveOption: this.createRuleReserveOption(this.reserveOption),
            };
        }

        if (this.saveOption !== null) {
            rule.saveOption = this.createReserveSaveOption(this.saveOption);
        }

        if (this.encodeOption !== null) {
            rule.encodeOption = this.createReserveEncodedOption(this.encodeOption);
        }

        return rule;
    }

    /**
     * TimeReserveOption から apid.RuleSearchOption を生成する
     * @param option TimeReserveOption
     * @return apid.RuleSearchOption
     */
    private createTimeSpecificationRuleSearchOption(option: TimeReserveOption): apid.RuleSearchOption {
        return createTimeSpecificationSearchOption(
            option,
            time => this.convertTimepickerStrToNum(time),
            week => this.convertWeekToRuleWeek(week),
        );
    }

    private convertMinutesToTimepickerStr(minutes: number): string {
        const normalized = ((minutes % (24 * 60)) + 24 * 60) % (24 * 60);
        return `${Math.floor(normalized / 60)
            .toString()
            .padStart(2, '0')}:${(normalized % 60).toString().padStart(2, '0')}`;
    }

    /**
     * Timepicker の入力値を秒に変換
     * @param timeStr: string
     * @return number
     */
    private convertTimepickerStrToNum(timeStr: string): number {
        const times = timeStr.split(':');

        if (times.length < 2) {
            throw new Error('TimePickerValueIsIncorrect');
        }

        return parseInt(times[0], 10) * 60 * 60 + parseInt(times[1], 10) * 60;
    }

    /**
     * number を timpicker の入力に変換
     * @param num: number
     * @return string hh:mm
     */
    private convertNumToTimepickerStr(num: number): string {
        const hour = Math.floor(num / (60 * 60)) % 24;
        const min = Math.floor((num % (60 * 60)) / 60) % 60;

        return ('00' + hour).slice(-2) + ':' + ('00' + min).slice(-2);
    }

    /**
     * ReserveOption から apid.RuleReserveOption を生成する
     * @param option: ReserveOption
     * @return apid.RuleReserveOption
     */
    private createRuleReserveOption(option: ReserveOption): apid.RuleReserveOption {
        const reserveOption: apid.RuleReserveOption = {
            enable: option.enable,
            allowEndLack: option.conflictPolicy === 'ALLOW_END_LACK',
            recordAllServices: option.recordAllServices,
            startMarginSec: option.startMarginSec,
            endMarginSec: option.endMarginSec,
            priority: option.priority,
            conflictPolicy: option.conflictPolicy,
            avoidDuplicate: option.avoidDuplicate,
            tags: option.tags,
        };

        if (option.periodToAvoidDuplicate !== null) {
            reserveOption.periodToAvoidDuplicate = parseInt(option.periodToAvoidDuplicate as any, 10);
        }

        return reserveOption;
    }

    /**
     * SaveOption から apid.ReserveSaveOption を生成する
     * @param option: SaveOption
     * @return apid.ReserveSaveOption
     */
    private createReserveSaveOption(option: SaveOption): apid.ReserveSaveOption {
        const saveOption: apid.ReserveSaveOption = {};

        if (option.parentDirectoryName !== null) {
            saveOption.parentDirectoryName = option.parentDirectoryName;
        }
        if (option.directory !== null) {
            saveOption.directory = option.directory;
        }
        if (option.recordedFormat !== null) {
            saveOption.recordedFormat = option.recordedFormat;
        }

        return saveOption;
    }

    /**
     * EncodedOption から apid.ReserveEncodedOption を生成する
     * @param option: EncodedOption
     * @return apid.ReserveEncodedOption
     */
    private createReserveEncodedOption(option: EncodedOption): apid.ReserveEncodedOption | undefined {
        const encodeOption: apid.ReserveEncodedOption = {
            isDeleteOriginalAfterEncode: option.isDeleteOriginalAfterEncode,
        };

        if (option.mode1 === null && option.mode2 === null && option.mode3 === null) {
            return;
        }

        if (option.mode1 !== null) {
            encodeOption.mode1 = option.mode1;
            if (option.encodeParentDirectoryName1 !== null) {
                encodeOption.encodeParentDirectoryName1 = option.encodeParentDirectoryName1;
            }
            if (option.directory1 !== null) {
                encodeOption.directory1 = option.directory1;
            }
        }

        if (option.mode2 !== null) {
            encodeOption.mode2 = option.mode2;
            if (option.encodeParentDirectoryName2 !== null) {
                encodeOption.encodeParentDirectoryName2 = option.encodeParentDirectoryName2;
            }
            if (option.directory2 !== null) {
                encodeOption.directory2 = option.directory2;
            }
        }

        if (option.mode3 !== null) {
            encodeOption.mode3 = option.mode3;
            if (option.encodeParentDirectoryName3 !== null) {
                encodeOption.encodeParentDirectoryName3 = option.encodeParentDirectoryName3;
            }
            if (option.directory3 !== null) {
                encodeOption.directory3 = option.directory3;
            }
        }

        return encodeOption;
    }

    /**
     * ルール更新
     */
    public async updateRule(): Promise<void> {
        if (this.ruleId === null) {
            throw new Error('RuleIdIsNull');
        }

        // 読み込みが終わっていないルールは、既定値で上書きしないよう更新を拒否する
        if (this.loadedRuleId !== this.ruleId) {
            throw new Error('RuleIsNotLoaded');
        }

        await this.ruleApiModel.update(this.ruleId, this.createAddRuleOption());
    }
}
