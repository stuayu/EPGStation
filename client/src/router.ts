import { createRouter, createWebHashHistory } from 'vue-router';
import type { RouterScrollBehavior } from 'vue-router';
import container from './model/ModelContainer';
import IScrollPositionState from './model/state/IScrollPositionState';
import Affiliations from './views/Affiliations.vue';
import Dashboard from './views/Dashboard.vue';
import Edcb from './views/Edcb.vue';
import Encode from './views/Encode.vue';
import Guide from './views/Guide.vue';
import GuideSizeSetting from './views/GuideSizeSetting.vue';
import ManualReserve from './views/ManualReserve.vue';
import OnAir from './views/OnAir.vue';
import Recorded from './views/Recorded.vue';
import RecordedDetail from './views/RecordedDetail.vue';
import RecordedUpload from './views/RecordedUpload.vue';
import Recording from './views/Recording.vue';
import RecordingResults from './views/RecordingResults.vue';
import Reserves from './views/Reserves.vue';
import Rule from './views/Rule.vue';
import Search from './views/Search.vue';
import Ranking from './views/Ranking.vue';
import Settings from './views/Settings.vue';
import Transfers from './views/Transfers.vue';
import SnsAccounts from './views/SnsAccounts.vue';
import SystemSetting from './views/SystemSetting.vue';
import Series from './views/Series.vue';
import SeriesDetail from './views/SeriesDetail.vue';
import SeriesMapping from './views/SeriesMapping.vue';
import SeriesPending from './views/SeriesPending.vue';
import SeriesSeason from './views/SeriesSeason.vue';
import Logs from './views/Logs.vue';
import Storages from './views/Storages.vue';
import WatchHistory from './views/WatchHistory.vue';
import Reminders from './views/Reminders.vue';
import WatchOnAir from './views/WatchOnAir.vue';
import WatchRecorded from './views/WatchRecorded.vue';
import Captures from './views/Captures.vue';
import WatchRecordedStreaming from './views/WatchRecordedStreaming.vue';
import WatchExternalDlna from './views/WatchExternalDlna.vue';
import OfflineVideos from './views/OfflineVideos.vue';
import OfflineVideoDetail from './views/OfflineVideoDetail.vue';
import OfflineVideoWatch from './views/OfflineVideoWatch.vue';
import AiAssist from './views/AiAssist.vue';
import { logApp } from './platform/AppLog';
const scrollBehavior: RouterScrollBehavior = async (_to, _from, savedPosition) => {
    await container.get<IScrollPositionState>('IScrollPositionState').onDoneGetData();
    return savedPosition ?? { left: 0, top: 0 };
};
const router = createRouter({
    history: createWebHashHistory(),
    routes: [
        { path: '/', name: 'dashboard', component: Dashboard },
        { path: '/onair', name: 'onair', component: OnAir },
        { path: '/onair/watch', name: 'watch-onair', component: WatchOnAir },
        { path: '/guide', name: 'guide', component: Guide },
        { path: '/guide/setting', name: 'guide-setting', component: GuideSizeSetting },
        { path: '/affiliations', name: 'affiliations', component: Affiliations },
        { path: '/reserves', name: 'reserves', component: Reserves },
        { path: '/reserves/manual', name: 'manual-reserve', component: ManualReserve },
        { path: '/recording', name: 'recording', component: Recording },
        { path: '/recording-results', name: 'recording-results', component: RecordingResults },
        { path: '/recorded', name: 'recorded', component: Recorded },
        { path: '/series', name: 'series', component: Series },
        { path: '/series/pending', name: 'series-pending', component: SeriesPending },
        { path: '/series/season', name: 'series-season', component: SeriesSeason },
        { path: '/series/:id', name: 'series-detail', component: SeriesDetail },
        { path: '/recorded/:id/series-mapping', name: 'series-mapping', component: SeriesMapping },
        { path: '/recorded/upload', name: 'recorded-upload', component: RecordedUpload },
        { path: '/recorded/watch', name: 'recorded-watch', component: WatchRecorded },
        { path: '/recorded/detail/:id', name: 'recorded-detail', component: RecordedDetail },
        { path: '/recorded/streaming/:id', name: 'recorded-streaming', component: WatchRecordedStreaming },
        { path: '/watch-history', name: 'watch-history', component: WatchHistory },
        { path: '/dlna/watch', name: 'dlna-watch', component: WatchExternalDlna },
        { path: '/reminders', name: 'reminders', component: Reminders },
        { path: '/captures', name: 'captures', component: Captures },
        { path: '/offline-videos', name: 'offline-videos', component: OfflineVideos },
        { path: '/offline-videos/:key', name: 'offline-video-detail', component: OfflineVideoDetail },
        { path: '/offline-videos/:key/watch', name: 'offline-video-watch', component: OfflineVideoWatch },
        { path: '/encode', name: 'encode', component: Encode },
        { path: '/search', name: 'search', component: Search },
        { path: '/ai-assist', name: 'ai-assist', component: AiAssist },
        { path: '/ranking', name: 'ranking', component: Ranking },
        { path: '/rule', name: 'rule', component: Rule },
        { path: '/settings', name: 'settings', component: Settings },
        { path: '/settings/sns', name: 'settings-sns', component: SnsAccounts },
        { path: '/settings/system', name: 'system-settings', component: SystemSetting },
        { path: '/storages', name: 'storages', component: Storages },
        { path: '/logs', name: 'logs', component: Logs },
        { path: '/transfers', name: 'transfers', component: Transfers },
        { path: '/edcb', name: 'edcb', component: Edcb },
    ],
    scrollBehavior,
});

// 画面遷移を残す (どの画面で何が起きたかを、ログから辿れるようにする)
router.afterEach((to, from, failure) => {
    if (failure) logApp('warn', 'route', `navigation failed ${String(from.fullPath).split('?')[0]} -> ${String(to.fullPath).split('?')[0]}: ${String(failure)}`);
    else logApp('info', 'route', `${String(from.fullPath).split('?')[0]} -> ${String(to.fullPath).split('?')[0]}`);
});

export default router;
