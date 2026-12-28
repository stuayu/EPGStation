import { Container } from 'inversify';
import ChannelsApiModel from './api/channels/ChannelsApiModel';
import IChannelsApiModel from './api/channels/IChannelsApiModel';
import ConfigApiModel from './api/config/ConfigApiModel';
import ISystemSettingApiModel from './api/config/ISystemSettingApiModel';
import SystemSettingApiModel from './api/config/SystemSettingApiModel';
import IConfigApiModel from './api/config/IConfigApiModel';
import IAiAssistApiModel from './api/aiAssist/IAiAssistApiModel';
import AiAssistApiModel from './api/aiAssist/AiAssistApiModel';
import DropLogApiModel from './api/dropLog/DropLogApiModel';
import IDropLogApiModel from './api/dropLog/IDropLogApiModel';
import EncodeApiModel from './api/encode/EncodeApiModel';
import IEncodeApiModel from './api/encode/IEncodeApiModel';
import IRepositoryModel from './api/IRepositoryModel';
import ClientSettingsSyncModel from './storage/ClientSettingsSyncModel';
import DashboardLayoutStorageModel from './storage/dashboard/DashboardLayoutStorageModel';
import DashboardLayoutSyncModel from './storage/dashboard/DashboardLayoutSyncModel';
import IRecordedApiModel from './api/recorded/IRecordedApiModel';
import RecordedApiModel from './api/recorded/RecordedApiModel';
import ISeriesApiModel from './api/series/ISeriesApiModel';
import IAuthApiModel from './api/auth/IAuthApiModel';
import IDownloadShareApiModel from './api/downloadShare/IDownloadShareApiModel';
import DownloadShareApiModel from './api/downloadShare/DownloadShareApiModel';
import AuthApiModel from './api/auth/AuthApiModel';
import ISnsApiModel from './api/sns/ISnsApiModel';
import ICaptureApiModel from './api/captures/ICaptureApiModel';
import CaptureApiModel from './api/captures/CaptureApiModel';
import ICapturesState from './state/captures/ICapturesState';
import CapturesState from './state/captures/CapturesState';
import SnsApiModel from './api/sns/SnsApiModel';
import IUpdateApiModel from './api/update/IUpdateApiModel';
import UpdateApiModel from './api/update/UpdateApiModel';
import SeriesApiModel from './api/series/SeriesApiModel';
import IRecordedTagApiModel from './api/recordedTag/IRecordedTagApiModel';
import RecordedTagApiModel from './api/recordedTag/RecordedTagApiModel';
import ISavedSearchApiModel from './api/savedSearch/ISavedSearchApiModel';
import SavedSearchApiModel from './api/savedSearch/SavedSearchApiModel';
import IDtcpCredentialApiModel from './api/dtcp/IDtcpCredentialApiModel';
import DtcpCredentialApiModel from './api/dtcp/DtcpCredentialApiModel';
import IDlnaApiModel from './api/dlna/IDlnaApiModel';
import DlnaApiModel from './api/dlna/DlnaApiModel';
import ITransferApiModel from './api/transfer/ITransferApiModel';
import TransferApiModel from './api/transfer/TransferApiModel';
import IEdcbApiModel from './api/edcb/IEdcbApiModel';
import EdcbApiModel from './api/edcb/EdcbApiModel';
import IDlnaBrowseState from './state/dlna/IDlnaBrowseState';
import DlnaBrowseState from './state/dlna/DlnaBrowseState';
import ITransferJobState from './state/transfer/ITransferJobState';
import TransferJobState from './state/transfer/TransferJobState';
import IEdcbState from './state/edcb/IEdcbState';
import EdcbState from './state/edcb/EdcbState';
import IRecordingPresetApiModel from './api/recordingPreset/IRecordingPresetApiModel';
import RecordingPresetApiModel from './api/recordingPreset/RecordingPresetApiModel';
import IRecordingApiModel from './api/recording/IRecordingApiModel';
import RecordingApiModel from './api/recording/RecordingApiModel';
import RepositoryModel from './api/RepositoryModel';
import IReservesApiModel from './api/reserves/IReservesApiModel';
import IToruApiModel from './api/toru/IToruApiModel';
import ToruApiModel from './api/toru/ToruApiModel';
import IToruState from './state/toru/IToruState';
import ToruState from './state/toru/ToruState';
import IRankingState from './state/ranking/IRankingState';
import RankingState from './state/ranking/RankingState';
import ReservesApiModel from './api/reserves/ReservesApiModel';
import IRuleApiModel from './api/rule/IRuleApiModel';
import RuleApiModel from './api/rule/RuleApiModel';
import IScheduleApiModel from './api/schedule/IScheduleApiModel';
import ScheduleApiModel from './api/schedule/ScheduleApiModel';
import ILogApiModel from './api/log/ILogApiModel';
import LogApiModel from './api/log/LogApiModel';
import IStatusApiModel from './api/status/IStatusApiModel';
import StatusApiModel from './api/status/StatusApiModel';
import IStorageApiModel from './api/storage/IStorageApiModel';
import StorageApiModel from './api/storage/StorageApiModel';
import IStreamApiModel from './api/streams/IStreamApiModel';
import StreamApiModel from './api/streams/StreamApiModel';
import IThumbnailApiModel from './api/thumbnail/IThumbnailApiModel';
import ThumbnailApiModel from './api/thumbnail/ThumbnailApiModel';
import IVideoApiModel from './api/video/IVideoApiModel';
import VideoApiModel from './api/video/VideoApiModel';
import ChannelModel from './channels/ChannelModel';
import IChannelModel from './channels/IChannelModel';
import IPWAConfigModel from './pwa/IPWAConfigModel';
import PWAConfigModel from './pwa/PWAConfigModel';
import IServerConfigModel from './serverConfig/IServerConfigModel';
import ServerConfigModel from './serverConfig/ServerConfigModel';
import ISocketIOModel from './socketio/ISocketIOModel';
import SocketIOModel from './socketio/SocketIOModel';
import DashboardState from './state/dashboard/DashboardState';
import IDashboardState from './state/dashboard/IDashboardState';
import DashboardContinueWatchingState from './state/dashboard/DashboardContinueWatchingState';
import IDashboardContinueWatchingState from './state/dashboard/IDashboardContinueWatchingState';
import DashboardSystemLayoutApiModel from './api/dashboardSystemLayout/DashboardSystemLayoutApiModel';
import IDashboardSystemLayoutApiModel from './api/dashboardSystemLayout/IDashboardSystemLayoutApiModel';
import DropLogDialogState from './state/dropLog/DropLogDialogState';
import IDropLogDialogState from './state/dropLog/IDropLogDialogState';
import AddEncodeState from './state/encode/AddEncodeState';
import EncodeState from './state/encode/EncodeState';
import IAddEncodeState from './state/encode/IAddEncodeState';
import IEncodeState from './state/encode/IEncodeState';
import GuideProgramDialogState from './state/guide/GuideProgramDialogState';
import GuideReserveUtil from './state/guide/GuideReserveUtil';
import GuideState from './state/guide/GuideState';
import IGuideProgramDialogState from './state/guide/IGuideProgramDialogState';
import IGuideReserveUtil from './state/guide/IGuideReserveUtil';
import IGuideState from './state/guide/IGuideState';
import IScrollPositionState from './state/IScrollPositionState';
import INavigationState from './state/navigation/INavigationState';
import NavigationState from './state/navigation/NavigationState';
import ILiveHLSVideoState from './state/onair/ILiveHLSVideoState';
import IOnAirSelectStreamState from './state/onair/IOnAirSelectStreamState';
import IOnAirState from './state/onair/IOnAirState';
import LiveHLSVideoState from './state/onair/LiveHLSVideoState';
import OnAirSelectStreamState from './state/onair/OnAirSelectStreamState';
import OnAirState from './state/onair/OnAirState';
import IWatchOnAirInfoState from './state/onair/watch/IWatchOnAirInfoState';
import WatchOnAirInfoState from './state/onair/watch/WatchOnAirInfoState';
import IRecordedDetailSelectStreamState from './state/recorded/detail/IRecordedDetailSelectStreamState';
import IRecordedDetailState from './state/recorded/detail/IRecordedDetailState';
import ISendVideoFileToKodiState from './state/recorded/detail/ISendVideoFileToKodiState';
import RecordedDetailSelectStreamState from './state/recorded/detail/RecordedDetailSelectStreamState';
import RecordedDetailState from './state/recorded/detail/RecordedDetailState';
import SendVideoFileToKodiState from './state/recorded/detail/SendVideoFileToKodiState';
import IRecordedState from './state/recorded/IRecordedState';
import IRecordedUtil from './state/recorded/IRecordedUtil';
import RecordedState from './state/recorded/RecordedState';
import RecordedUtil from './state/recorded/RecordedUtil';
import IRecordedSearchState from './state/recorded/search/IRecordedSearchState';
import RecordedSearchState from './state/recorded/search/RecordedSearchState';
import IRecordedHLSStreamingVideoState from './state/recorded/streaming/IRecordedHLSStreamingVideoState';
import IRecordedStreamingVideoState from './state/recorded/streaming/IRecordedStreamingVideoState';
import RecordedHLSStreamingVideoState from './state/recorded/streaming/RecordedHLSStreamingVideoState';
import RecordedStreamingVideoState from './state/recorded/streaming/RecordedStreamingVideoState';
import IRecordedUploadState from './state/recorded/upload/IRecordedUploadState';
import RecordedUploadState from './state/recorded/upload/RecordedUploadState';
import IWatchRecordedInfoState from './state/recorded/watch/IWatchRecordedInfoState';
import WatchRecordedInfoState from './state/recorded/watch/WatchRecordedInfoState';
import IRecordingState from './state/recording/IRecordingState';
import RecordingState from './state/recording/RecordingState';
import IReservesState from './state/reserve/IReservesState';
import IReserveStateUtil from './state/reserve/IReserveStateUtil';
import IManualReserveState from './state/reserve/manual/IManualReserveState';
import ManualReserveState from './state/reserve/manual/ManualReserveState';
import ReservesState from './state/reserve/ReservesState';
import ReserveStateUtil from './state/reserve/ReserveStateUtil';
import IRuleState from './state/rule/IRuleState';
import RuleState from './state/rule/RuleState';
import ScrollPositionState from './state/ScrollPositionState';
import ISearchState from './state/search/ISearchState';
import SearchState from './state/search/SearchState';
import IRecordingPresetState from './state/recordingPreset/IRecordingPresetState';
import RecordingPresetState from './state/recordingPreset/RecordingPresetState';
import IServerStatusState from './state/serverStatus/IServerStatusState';
import ServerStatusState from './state/serverStatus/ServerStatusState';
import ISnackbarState from './state/snackbar/ISnackbarState';
import SnackbarState from './state/snackbar/SnackbarState';
import ILogState from './state/log/ILogState';
import LogState from './state/log/LogState';
import ISnsAccountsState from './state/sns/ISnsAccountsState';
import SnsAccountsState from './state/sns/SnsAccountsState';
import ISnsPostState from './state/sns/ISnsPostState';
import SnsPostState from './state/sns/SnsPostState';
import ISnsTimelineState from './state/sns/ISnsTimelineState';
import SnsTimelineState from './state/sns/SnsTimelineState';
import IStorageState from './state/storage/IStorageState';
import StorageState from './state/storage/StorageState';
import AddEncodeSettingStorageModel from './storage/encode/AddEncodeSettingStorageModel';
import { IAddEncodeSettingStorageModel } from './storage/encode/IAddEncodeSettingStorageModel';
import GuideGenreSettingStorageModel from './storage/guide/GuideGenreSettingStorageModel';
import GuideProgramDialogSettingStorageModel from './storage/guide/GuideProgramDialogSettingStorageModel';
import GuideSizeSettingStorageModel from './storage/guide/GuideSizeSettingStorageModel';
import { IGuideGenreSettingStorageModel } from './storage/guide/IGuideGenreSettingStorageModel';
import { IGuideProgramDialogSettingStorageModel } from './storage/guide/IGuideProgramDialogSettingStorageModel';
import { IGuideSizeSettingStorageModel } from './storage/guide/IGuideSizeSettingStorageModel';
import { IToruDisplaySettingStorageModel } from './storage/toru/IToruDisplaySettingStorageModel';
import ToruDisplaySettingStorageModel from './storage/toru/ToruDisplaySettingStorageModel';
import IStorageOperationModel from './storage/IStorageOperationModel';
import { IOnAirSelectStreamSettingStorageModel } from './storage/onair/IOnAirSelectStreamSettingStorageModel';
import OnAirSelectStreamSettingStorageModel from './storage/onair/OnAirSelectStreamSettingStorageModel';
import { IRecordedSelectStreamSettingStorageModel } from './storage/recorded/IRecordedSelectStreamSettingStorageModel';
import { ISendVideoFileSelectHostSettingStorageModel } from './storage/recorded/ISendVideoFileSelectHostSettingStorageModel';
import RecordedSelectStreamSettingStorageModel from './storage/recorded/RecordedSelectStreamSettingStorageModel';
import SendVideoFileSelectHostSettingStorageModel from './storage/recorded/SendVideoFileSelectHostSettingStorageModel';
import { ISettingStorageModel } from './storage/setting/ISettingStorageModel';
import SettingStorageModel from './storage/setting/SettingStorageModel';
import StorageOperationModel from './storage/StorageOperationModel';
import IColorThemeState from '@/model/state/IColorThemeState';
import ColorThemeState from '@/model/state/ColorThemeState';
import VersionState from '@/model/state/version/VersionState';
import IVersionState from '@/model/state/version/IVersionState';
import VersionApiModel from '@/model/api/version/VersionApiModel';
import IVersionApiModel from '@/model/api/version/IVersionApiModel';
import IPlaybackOptionsState from './state/video/IPlaybackOptionsState';
import PlaybackOptionsState from './state/video/PlaybackOptionsState';
import IOfflineVideoState from './state/offline/IOfflineVideoState';
import OfflineVideoState from './state/offline/OfflineVideoState';
import IRecordingResultsApiModel from './api/recordingResults/IRecordingResultsApiModel';
import RecordingResultsApiModel from './api/recordingResults/RecordingResultsApiModel';
import IReminderApiModel from './api/reminder/IReminderApiModel';
import ReminderApiModel from './api/reminder/ReminderApiModel';
import IRecordingResultsState from './state/recordingResults/IRecordingResultsState';
import RecordingResultsState from './state/recordingResults/RecordingResultsState';

/**
 * container に各 Model を登録する
 */
export default (container: Container): void => {
    container.bind<IPWAConfigModel>('IPWAConfigModel').to(PWAConfigModel).inSingletonScope();

    container.bind<IRepositoryModel>('IRepositoryModel').to(RepositoryModel).inSingletonScope();
    container.bind<IReminderApiModel>('IReminderApiModel').to(ReminderApiModel).inSingletonScope();
    container.bind<IRecordingResultsApiModel>('IRecordingResultsApiModel').to(RecordingResultsApiModel).inSingletonScope();

    container.bind<IConfigApiModel>('IConfigApiModel').to(ConfigApiModel).inSingletonScope();
    container.bind<IAiAssistApiModel>('IAiAssistApiModel').to(AiAssistApiModel).inSingletonScope();
    container.bind<ISystemSettingApiModel>('ISystemSettingApiModel').to(SystemSettingApiModel).inSingletonScope();

    container.bind<IChannelsApiModel>('IChannelsApiModel').to(ChannelsApiModel).inSingletonScope();

    container.bind<IReservesApiModel>('IReservesApiModel').to(ReservesApiModel).inSingletonScope();

    container.bind<IScheduleApiModel>('IScheduleApiModel').to(ScheduleApiModel).inSingletonScope();
    container.bind<IToruApiModel>('IToruApiModel').to(ToruApiModel).inSingletonScope();
    container.bind<IToruState>('IToruState').to(ToruState).inSingletonScope();
    container.bind<IRankingState>('IRankingState').to(RankingState).inSingletonScope();

    container.bind<IStreamApiModel>('IStreamApiModel').to(StreamApiModel).inSingletonScope();

    container.bind<IRecordedApiModel>('IRecordedApiModel').to(RecordedApiModel).inSingletonScope();
    container.bind<ISeriesApiModel>('ISeriesApiModel').to(SeriesApiModel).inSingletonScope();
    container.bind<IUpdateApiModel>('IUpdateApiModel').to(UpdateApiModel).inSingletonScope();
    container.bind<IAuthApiModel>('IAuthApiModel').to(AuthApiModel).inSingletonScope();
    container.bind<IDownloadShareApiModel>('IDownloadShareApiModel').to(DownloadShareApiModel).inSingletonScope();
    container.bind<ISnsApiModel>('ISnsApiModel').to(SnsApiModel).inSingletonScope();

    container.bind<ICaptureApiModel>('ICaptureApiModel').to(CaptureApiModel).inSingletonScope();
    container.bind<ICapturesState>('ICapturesState').to(CapturesState).inSingletonScope();
    container.bind<IRecordedTagApiModel>('IRecordedTagApiModel').to(RecordedTagApiModel).inSingletonScope();
    container.bind<ISavedSearchApiModel>('ISavedSearchApiModel').to(SavedSearchApiModel).inSingletonScope();
    container.bind<IDtcpCredentialApiModel>('IDtcpCredentialApiModel').to(DtcpCredentialApiModel).inSingletonScope();
    container.bind<IDlnaApiModel>('IDlnaApiModel').to(DlnaApiModel).inSingletonScope();
    container.bind<ITransferApiModel>('ITransferApiModel').to(TransferApiModel).inSingletonScope();
    container.bind<IDlnaBrowseState>('IDlnaBrowseState').to(DlnaBrowseState).inSingletonScope();
    container.bind<ITransferJobState>('ITransferJobState').to(TransferJobState).inSingletonScope();
    container.bind<IEdcbApiModel>('IEdcbApiModel').to(EdcbApiModel).inSingletonScope();
    container.bind<IEdcbState>('IEdcbState').to(EdcbState).inSingletonScope();
    container.bind<IRecordingPresetApiModel>('IRecordingPresetApiModel').to(RecordingPresetApiModel).inSingletonScope();

    container.bind<IRecordingApiModel>('IRecordingApiModel').to(RecordingApiModel).inSingletonScope();

    container.bind<IRuleApiModel>('IRuleApiModel').to(RuleApiModel).inSingletonScope();

    container.bind<IEncodeApiModel>('IEncodeApiModel').to(EncodeApiModel).inSingletonScope();

    container.bind<IVideoApiModel>('IVideoApiModel').to(VideoApiModel).inSingletonScope();

    container.bind<IDropLogApiModel>('IDropLogApiModel').to(DropLogApiModel).inSingletonScope();

    container.bind<IStorageApiModel>('IStorageApiModel').to(StorageApiModel).inSingletonScope();

    container.bind<IStatusApiModel>('IStatusApiModel').to(StatusApiModel).inSingletonScope();

    container.bind<ILogApiModel>('ILogApiModel').to(LogApiModel).inSingletonScope();

    container.bind<IVersionApiModel>('IVersionApiModel').to(VersionApiModel).inSingletonScope();

    container.bind<IPlaybackOptionsState>('IPlaybackOptionsState').to(PlaybackOptionsState).inSingletonScope();
    container.bind<IOfflineVideoState>('IOfflineVideoState').to(OfflineVideoState).inSingletonScope();

    container.bind<IThumbnailApiModel>('IThumbnailApiModel').to(ThumbnailApiModel).inSingletonScope();

    container.bind<IStorageOperationModel>('IStorageOperationModel').to(StorageOperationModel).inSingletonScope();

    container.bind<ISettingStorageModel>('ISettingStorageModel').to(SettingStorageModel).inSingletonScope();

    container.bind<IGuideProgramDialogSettingStorageModel>('IGuideProgramDialogSettingStorageModel').to(GuideProgramDialogSettingStorageModel).inSingletonScope();

    container.bind<IGuideGenreSettingStorageModel>('IGuideGenreSettingStorageModel').to(GuideGenreSettingStorageModel).inSingletonScope();

    container.bind<IGuideSizeSettingStorageModel>('IGuideSizeSettingStorageModel').to(GuideSizeSettingStorageModel).inSingletonScope();
    container.bind<IToruDisplaySettingStorageModel>('IToruDisplaySettingStorageModel').to(ToruDisplaySettingStorageModel).inSingletonScope();

    container.bind<IAddEncodeSettingStorageModel>('IAddEncodeSettingStorageModel').to(AddEncodeSettingStorageModel).inSingletonScope();

    container.bind<IOnAirSelectStreamSettingStorageModel>('IOnAirSelectStreamSettingStorageModel').to(OnAirSelectStreamSettingStorageModel).inSingletonScope();

    container.bind<IRecordedSelectStreamSettingStorageModel>('IRecordedSelectStreamSettingStorageModel').to(RecordedSelectStreamSettingStorageModel).inSingletonScope();

    container.bind<ISendVideoFileSelectHostSettingStorageModel>('ISendVideoFileSelectHostSettingStorageModel').to(SendVideoFileSelectHostSettingStorageModel).inSingletonScope();

    container.bind<IServerConfigModel>('IServerConfigModel').to(ServerConfigModel).inSingletonScope();

    container.bind<IChannelModel>('IChannelModel').to(ChannelModel).inSingletonScope();

    container.bind<ISocketIOModel>('ISocketIOModel').to(SocketIOModel).inSingletonScope();

    container.bind<IScrollPositionState>('IScrollPositionState').to(ScrollPositionState).inSingletonScope();

    container.bind<INavigationState>('INavigationState').to(NavigationState).inSingletonScope();

    container.bind<ISnackbarState>('ISnackbarState').to(SnackbarState).inSingletonScope();

    container.bind<IDashboardState>('IDashboardState').to(DashboardState).inSingletonScope();
    container.bind<IDashboardContinueWatchingState>('IDashboardContinueWatchingState').to(DashboardContinueWatchingState).inSingletonScope();
    container.bind<IDashboardSystemLayoutApiModel>('IDashboardSystemLayoutApiModel').to(DashboardSystemLayoutApiModel).inSingletonScope();
    container.bind<DashboardLayoutStorageModel>('DashboardLayoutStorageModel').to(DashboardLayoutStorageModel).inSingletonScope();
    container.bind<DashboardLayoutSyncModel>('DashboardLayoutSyncModel').to(DashboardLayoutSyncModel).inSingletonScope();

    container.bind<IOnAirState>('IOnAirState').to(OnAirState).inSingletonScope();

    container.bind<IOnAirSelectStreamState>('IOnAirSelectStreamState').to(OnAirSelectStreamState).inSingletonScope();

    container.bind<IWatchOnAirInfoState>('IWatchOnAirInfoState').to(WatchOnAirInfoState).inSingletonScope();

    container.bind<ILiveHLSVideoState>('ILiveHLSVideoState').to(LiveHLSVideoState);

    container.bind<IGuideReserveUtil>('IGuideReserveUtil').to(GuideReserveUtil).inSingletonScope();

    container.bind<IGuideState>('IGuideState').to(GuideState).inSingletonScope();

    container.bind<IGuideProgramDialogState>('IGuideProgramDialogState').to(GuideProgramDialogState).inSingletonScope();

    container.bind<IReserveStateUtil>('IReserveStateUtil').to(ReserveStateUtil).inSingletonScope();

    container.bind<IReservesState>('IReservesState').to(ReservesState).inSingletonScope();

    container.bind<IRecordedUtil>('IRecordedUtil').to(RecordedUtil).inSingletonScope();

    container.bind<IRecordedState>('IRecordedState').to(RecordedState).inSingletonScope();

    container.bind<IRecordedSearchState>('IRecordedSearchState').to(RecordedSearchState).inSingletonScope();

    container.bind<IRecordedDetailState>('IRecordedDetailState').to(RecordedDetailState).inSingletonScope();

    container.bind<IRecordedUploadState>('IRecordedUploadState').to(RecordedUploadState).inSingletonScope();

    container.bind<IRecordedDetailSelectStreamState>('IRecordedDetailSelectStreamState').to(RecordedDetailSelectStreamState).inSingletonScope();

    container.bind<IRecordedStreamingVideoState>('IRecordedStreamingVideoState').to(RecordedStreamingVideoState).inSingletonScope();

    // A view closing cannot stop or overwrite the next view's recording stream.
    container.bind<IRecordedHLSStreamingVideoState>('IRecordedHLSStreamingVideoState').to(RecordedHLSStreamingVideoState);

    container.bind<ISendVideoFileToKodiState>('ISendVideoFileToKodiState').to(SendVideoFileToKodiState).inSingletonScope();

    container.bind<IWatchRecordedInfoState>('IWatchRecordedInfoState').to(WatchRecordedInfoState).inSingletonScope();

    container.bind<IRecordingState>('IRecordingState').to(RecordingState).inSingletonScope();
    container.bind<IRecordingResultsState>('IRecordingResultsState').to(RecordingResultsState).inSingletonScope();

    container.bind<IEncodeState>('IEncodeState').to(EncodeState).inSingletonScope();

    container.bind<ISearchState>('ISearchState').to(SearchState).inSingletonScope();
    container.bind<IRecordingPresetState>('IRecordingPresetState').to(RecordingPresetState).inSingletonScope();

    container.bind<IServerStatusState>('IServerStatusState').to(ServerStatusState).inSingletonScope();

    container.bind<IRuleState>('IRuleState').to(RuleState).inSingletonScope();

    container.bind<IAddEncodeState>('IAddEncodeState').to(AddEncodeState).inSingletonScope();

    container.bind<IDropLogDialogState>('IDropLogDialogState').to(DropLogDialogState).inSingletonScope();

    container.bind<IManualReserveState>('IManualReserveState').to(ManualReserveState).inSingletonScope();

    container.bind<IStorageState>('IStorageState').to(StorageState).inSingletonScope();

    container.bind<ILogState>('ILogState').to(LogState).inSingletonScope();

    container.bind<IVersionState>('IVersionState').to(VersionState).inSingletonScope();

    container.bind<IColorThemeState>('IColorThemeState').to(ColorThemeState).inSingletonScope();

    container.bind<ISnsAccountsState>('ISnsAccountsState').to(SnsAccountsState).inSingletonScope();

    container.bind<ISnsPostState>('ISnsPostState').to(SnsPostState).inSingletonScope();

    container.bind<ISnsTimelineState>('ISnsTimelineState').to(SnsTimelineState).inSingletonScope();

    container
        .bind<ClientSettingsSyncModel>('ClientSettingsSyncModel')
        .toConstantValue(
            new ClientSettingsSyncModel(container.get<IRepositoryModel>('IRepositoryModel'), [
                container.get<ISettingStorageModel>('ISettingStorageModel'),
                container.get<IGuideGenreSettingStorageModel>('IGuideGenreSettingStorageModel'),
            ]),
        );
};
