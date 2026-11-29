import { inject, injectable } from 'inversify';
import ThemeColorUtil from '../../../util/ThemeColorUtil';
import UaUtil from '../../../util/UaUtil';
import AbstractStorageBaseModel from '../AbstractStorageBaseModel';
import IStorageOperationModel from '../IStorageOperationModel';
import { ISettingStorageModel, ISettingValue } from './ISettingStorageModel';

@injectable()
export default class SettingStorageModel extends AbstractStorageBaseModel<ISettingValue> implements ISettingStorageModel {
    constructor(@inject('IStorageOperationModel') op: IStorageOperationModel) {
        super(op);
    }

    public getDefaultValue(): ISettingValue {
        return {
            isEnableOfflineApiCache: true,
            isEnablePWA: true,
            shouldUseOSColorTheme: true,
            isForceDarkTheme: false,
            themeColor: ThemeColorUtil.DEFAULT_COLOR,
            isHalfWidthDisplayed: true,
            isOnAirTabListView: true,
            channelGroupingType: 'region',
            isPreferredPlayingLiveM2TSOnWeb: true,
            liveBufferProfile: 'balanced',
            onAirM2TSViewURLScheme: null,
            guideMode: UaUtil.isiOS() === true ? 'all' : 'sequential',
            guideLength: 24,
            isForceDisableDarkThemeForGuide: false,
            isShowOnlyFreePrograms: false,
            isEnableDisplayForEachBroadcastWave: false,
            isIncludeChannelIdWhenSearching: true,
            isIncludeGenreWhenSearching: true,
            reservesLength: 24,
            recordingLength: 24,
            recordedLength: 24,
            isPreferredPlayingOnWeb: UaUtil.isAndroid() !== true && UaUtil.isiOS() !== true,
            isShowTableMode: false,
            isShowDropInfoInsteadOfDescription: false,
            deleteRecordedDefaultValue: false,
            shouldUseRecordedViewURLScheme: true,
            recordedViewURLScheme: null,
            shouldUseRecordedDownloadURLScheme: true,
            recordedDownloadURLScheme: null,
            searchLength: 300,
            isEnableAutoScrollWhenEditingRule: true,
            isEnableCopyKeywordToDirectory: false,
            isCheckAvoidDuplicate: false,
            isEnableEncodingSettingWhenCreateRule: false,
            isCheckDeleteOriginalAfterEncode: false,
            rulesLength: 24,
            isForceEnableSubtitleStroke: true,
            isEnableCmAutoSkip: false,
            isEnableJikkyoComment: true,
            isEnableJikkyoCommentPost: true,
            jikkyoCommentMuteSettings: {
                normalizeKeywords: true,
                mutedUserIds: [],
                mutedKeywords: [],
                muteVulgar: false,
                muteAbusive: false,
                muteBigSize: false,
                muteFixed: false,
                muteColored: false,
                muteConsecutiveCharacters: false,
                muteEmojiOnly: false,
            },
            jikkyoServerUrl: 'https://nx-jikkyo.tsukumijima.net',
            jikkyoLiveOffsetSec: 0,
            nextUpPanelTab: 'latest',
            isEnableNextUpAutoPlayForLatestTab: false,
            nextUpSeriesSortOrder: 'episodeAsc',
            isShowRecordedAsSeries: false,
            isShowFollowingIndicatorInGuide: true,
            useDictionaryEpisodeTitle: true,
            isEnableDataBroadcasting: false,
            isOpenWatchSidePanel: true,
            isWatchVideoCompact: false,
            isUseDocumentPictureInPicture: false,
            isEnableKeyboardShortcut: true,
            watchSidePanelTab: 'program',
            pinnedChannelIds: [],
            isEnableSnsPanel: true,
            snsAutoAddChannelHashtag: true,
            snsAutoAddProgramHashtag: true,
            snsHashtagPosition: 'append',
            snsResetHashtagOnProgramSwitch: true,
            snsSavedHashtags: [],
            snsFoldPanelAfterPost: false,
            snsLastSelectedAccountIds: [],
            snsRecentEmojiNames: [],
            snsUseSplitPanelView: true,
            snsSplitPanelRatio: 0.4,
            snsEnableComposePreview: true,
            captureCaptionMode: 'caption',
            captureSaveToServer: false,
            captureCopyToClipboard: false,
            captureEmbedMetadata: true,
            captureFormat: 'jpeg',
        };
    }

    /**
     * 保存値を返す。キーボードショートカットは後から追加した項目のため、古い保存値に無いときは既定 (ON) で補う
     * (設定画面のスイッチと視聴画面の判定を揃えるため)
     * @return ISettingValue
     */
    public getSavedValue(): ISettingValue {
        const saved = super.getSavedValue();
        if (saved.isEnableKeyboardShortcut === undefined) return { ...saved, isEnableKeyboardShortcut: true };
        return saved;
    }

    public getStorageKey(): string {
        return 'settings';
    }
}
