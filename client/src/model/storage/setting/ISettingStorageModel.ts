import IStorageBaseModel from '../IStorageBaseModel';
import ThemeColorUtil from '@/util/ThemeColorUtil';
import ProgramHashtagUtil from '@/util/ProgramHashtagUtil';
import type { CommentMuteSettings } from '@/util/CommentMuteUtil';
import type { LShapeCropDirection } from '../../../../../src/util/LShapeCropUtil';

export type DefaultRecorder = 'epgstation' | 'edcb';

export type GuideViewMode = 'sequential' | 'minimum' | 'all';

// 局ロゴの優先 (受信したロゴ / 同梱ロゴ)
export type ChannelLogoPreference = 'received' | 'bundled';

// 地上波系の放送局のまとめ方 (地域別 / 系列別)
export type ChannelGroupingType = 'region' | 'affiliation';

// 視聴画面の右パネルのタブ
export type WatchSidePanelTab = 'program' | 'channel' | 'nextup' | 'comment' | 'sns';
export type CaptureCaptionMode = 'video' | 'caption' | 'caption-comment';
export type LiveBufferProfile = 'low-latency' | 'balanced' | 'stable' | 'auto';

export interface ISettingValue {
    isEnableOfflineApiCache: boolean;
    isEnablePWA: boolean;
    shouldUseOSColorTheme: boolean;
    isForceDarkTheme: boolean;
    // システム全体のテーマカラー (ヘッダー・ナビゲーション・トグル・プログレスバー)
    themeColor: ThemeColorUtil.ThemeColorType;
    isHalfWidthDisplayed: boolean;
    isOnAirTabListView: boolean;
    isPreferredPlayingLiveM2TSOnWeb: boolean;
    liveBufferProfile: LiveBufferProfile;
    onAirM2TSViewURLScheme: string | null;
    guideMode: GuideViewMode;
    guideLength: number;
    isForceDisableDarkThemeForGuide: boolean;
    isShowOnlyFreePrograms: boolean;
    isEnableDisplayForEachBroadcastWave: boolean;
    isIncludeChannelIdWhenSearching: boolean;
    isIncludeGenreWhenSearching: boolean;
    reservesLength: number;
    recordingLength: number;
    recordedLength: number;
    isShowTableMode: boolean;
    isPreferredPlayingOnWeb: boolean;
    isShowDropInfoInsteadOfDescription: boolean;
    // 番組表などから予約するときの既定の録画先。'edcb' は EDCB の予約操作が許可されている (edcb.allowControl) ときだけ使われる
    defaultRecorder: DefaultRecorder;
    deleteRecordedDefaultValue: boolean;
    shouldUseRecordedViewURLScheme: boolean;
    recordedViewURLScheme: string | null;
    shouldUseRecordedDownloadURLScheme: boolean;
    recordedDownloadURLScheme: string | null;
    searchLength: number;
    isEnableAutoScrollWhenEditingRule: boolean;
    isEnableCopyKeywordToDirectory: boolean;
    isCheckAvoidDuplicate: boolean;
    isEnableEncodingSettingWhenCreateRule: boolean;
    isCheckDeleteOriginalAfterEncode: boolean;
    rulesLength: number;
    isForceEnableSubtitleStroke: boolean; // 字幕縁取りを強制するか
    isEnableCmAutoSkip: boolean;
    isEnableJikkyoComment: boolean; // ニコニコ実況コメントを弾幕表示するか
    isEnableJikkyoCommentPost: boolean; // NX-Jikkyo へコメント投稿するか
    jikkyoCommentMuteSettings: CommentMuteSettings;
    jikkyoServerUrl: string; // NX-Jikkyo サーバーの URL
    // ライブ視聴時のコメント表示を追加で遅らせる秒数 (負の値で早める)。
    // 配信遅延はサーバの放送時刻 (TDT/TOT) と再生バッファから自動で補正するが、
    // 環境ごとのずれを手で詰めるための微調整値
    jikkyoLiveOffsetSec: number;
    nextUpPanelTab: 'latest' | 'series'; // Next Up パネルの選択タブ
    isEnableNextUpAutoPlayForLatestTab: boolean; // 新着タブ選択時に連続再生を有効にするか (既定 OFF。シリーズタブは常時有効)
    // Next Up パネルとシリーズ詳細の録画一覧の並び順 (見た目だけの設定。次に再生する話数の判定には使わない)
    nextUpSeriesSortOrder: 'episodeAsc' | 'episodeDesc';
    isShowRecordedAsSeries: boolean; // 録画済み一覧をシリーズ単位表示にするか (既定 OFF。互換性維持のため従来のフラット表示が既定)
    channelGroupingType: ChannelGroupingType; // 番組表・放映中で地上波系をまとめる軸 (既定 地域別)
    isShowFollowingIndicatorInGuide: boolean; // 番組表に「追いかけ中」インジケータを表示するか (featureFlags.seriesLibrary かつ programSeriesMapping が有効な場合のみ意味を持つ)
    // 番組表の地上波の局ヘッダーに 3 桁番号 (例: 031) を出すか (既定 OFF)
    isShowChannelNumberInGuide: boolean;
    // 局ロゴの優先 (既定 'received': 受信したロゴ、受信できない局は同梱ロゴ)
    channelLogoPreference: ChannelLogoPreference;
    // 放映中画面をコンパクト表示 (1 列の一覧) にするか。端末ごと・既定 OFF (既定はカードのグリッド)
    isOnAirCompactView: boolean;
    // シリーズ詳細のエピソード名を作品辞書 (しょぼいカレンダー) 由来の「第N話 サブタイトル」で表示するか。
    // false の場合は録画タイトルをそのまま表示する (既定 true)
    useDictionaryEpisodeTitle: boolean;
    // 視聴画面でデータ放送 (BML) レイヤーを表示するか (featureFlags.dataBroadcasting が有効な場合のみ意味を持つ、既定 OFF)
    isEnableDataBroadcasting: boolean;
    // L 字放送の情報帯を切り落として映像だけを拡大するか (既定 OFF)。端末ごと (映像の見え方と機器に依存するため同期しない)
    isEnableLShapeCrop: boolean;
    // L 字の切り取り割合 (映像の幅・高さに対する比率。選択肢は src/util/LShapeCropUtil.ts)
    lShapeCropRatio: number;
    // L 字の切り取り向き (情報帯のある二辺)
    lShapeCropDirection: LShapeCropDirection;
    // 視聴画面の右パネルを開いているか (既定 開いている)
    isOpenWatchSidePanel: boolean;
    // 視聴画面の右パネルで選択しているタブ
    watchSidePanelTab: WatchSidePanelTab;
    // 狭い端末 (映像とパネルが縦に並ぶ幅) で映像を小さくしてパネルを広げるか (既定 OFF)
    isWatchVideoCompact: boolean;
    // 視聴画面の PiP ボタンで Document Picture-in-Picture (映像 + 字幕・実況の専用窓) を使うか (既定 OFF。対応ブラウザでのみ有効)
    isUseDocumentPictureInPicture: boolean;
    // 視聴画面のキーボードショートカット (Space / 矢印 / M / F / P / C / D / S / N など) を使うか (端末ごと・既定 ON)
    isEnableKeyboardShortcut: boolean;
    // 視聴画面のチャンネル一覧でピン留めしている放送局 (ChannelId の配列)
    pinnedChannelIds: number[];
    // 視聴画面の SNS 投稿パネルを有効にするか (既定 有効。連携アカウントが 0 件の場合はタブ自体を出さない)
    isEnableSnsPanel: boolean;
    // 局タグ (放送局名から解決したハッシュタグ) を自動で合成対象に含めるか
    snsAutoAddChannelHashtag: boolean;
    // 番組概要・詳細から抽出したハッシュタグを自動で合成対象に含めるか
    snsAutoAddProgramHashtag: boolean;
    // ハッシュタグを本文へ差し込む位置
    snsHashtagPosition: ProgramHashtagUtil.HashtagPosition;
    // 番組が切り替わったときにハッシュタグ入力欄をリセットしてから自動合成し直すか
    snsResetHashtagOnProgramSwitch: boolean;
    // ハッシュタグのプリセット (並び順を保持)
    snsSavedHashtags: string[];
    // 投稿成功後に SNS 投稿パネルを畳むか
    snsFoldPanelAfterPost: boolean;
    // 直近に選択していた投稿先アカウント ID (SnsAccountId の配列)
    snsLastSelectedAccountIds: number[];
    // 絵文字ピッカーで最近使った絵文字名 (新しい順、上限 30 件)
    snsRecentEmojiNames: string[];
    // SNS 投稿パネルを「投稿」「タイムライン」のタブ排他切替ではなく、縦分割で同時表示するか (既定 true = 分割)。
    // 狭い端末 ($vuetify.display.smAndDown) では常にタブ切替になり、この設定は無視される
    snsUseSplitPanelView: boolean;
    // 縦分割表示時の投稿フォーム側の高さ比率 (0.2 〜 0.8)
    snsSplitPanelRatio: number;
    // 本文入力欄の下にカスタム絵文字・MFM 記法のライブプレビューを出すか (既定 true)
    snsEnableComposePreview: boolean;
    captureCaptionMode: CaptureCaptionMode;
    captureCopyToClipboard: boolean;
    // 撮影したキャプチャをサーバのキャプチャライブラリ (/captures) へも保存するか (端末ごと・既定 OFF。クライアント同期の対象外)
    captureSaveToServer: boolean;
    captureEmbedMetadata: boolean;
    captureFormat: 'jpeg' | 'png';
    // 外部機器 (DLNA) の録画を開くときの既定の再生方式 ('direct' または '<hls|m2tsll>:<配信プロファイル id>')。映像が MPEG-2 のとき / それ以外・不明のとき
    externalDlnaPlaybackMpeg2: string;
    externalDlnaPlaybackOther: string;
}

export type ISettingStorageModel = IStorageBaseModel<ISettingValue>;
