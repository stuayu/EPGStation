<template>
    <div class="toru-ranking-widget px-2 pb-2">
        <div v-if="status !== 'ready'">
            <WidgetStatus :state="status" :message="message"></WidgetStatus>
            <div v-if="settingsLink !== null" class="d-flex justify-center pb-2">
                <v-btn size="small" variant="tonal" color="primary" :to="settingsLink.linkTo">{{ settingsLink.linkText }}</v-btn>
            </div>
            <div v-if="status === 'error'" class="d-flex justify-center pb-2">
                <v-btn size="small" variant="tonal" color="primary" class="toru-retry" @click="retry">再試行</v-btn>
            </div>
        </div>
        <ToruRankingRows v-else :items="items" :show-rank="true" :sort="settings.sort"></ToruRankingRows>
    </div>
</template>

<script lang="ts">
import ToruRankingRows from '@/components/dashboard/widgets/ToruRankingRows.vue';
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import container from '@/model/ModelContainer';
import IChannelModel from '@/model/channels/IChannelModel';
import IToruApiModel from '@/model/api/toru/IToruApiModel';
import IToruState from '@/model/state/toru/IToruState';
import { IToruDisplaySettingStorageModel } from '@/model/storage/toru/IToruDisplaySettingStorageModel';
import type { ToruRankingItem } from '@/model/api/toru/ToruTypes';
import { ToruRankingSettings } from './widgetSettings';
import { TORU_DISPLAY_SETTING_CHANGE_EVENT } from '@/util/ToruDisplayTypes';
import { resolveRankingRange } from '@/util/RankingQueryUtil.mjs';
import { resolveToruErrorLink, resolveToruSetupGuide } from '@/util/ToruSetupUtil.mjs';
import { canOpenServerSettings } from '@/util/ServerSettingsAccessUtil';
import { resolveFetchErrorMessage, withTimeout } from '@/util/AsyncTimeoutUtil';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';

/** 応答が返らないときに読み込み中のまま止めないための制限時間 (ms) */
const WIDGET_REQUEST_TIMEOUT_MS = 15000;

@Component({ components: { WidgetStatus, ToruRankingRows } })
class ToruRankingWidget extends Vue {
    @Prop({ required: true }) public settings!: ToruRankingSettings;
    public status: 'loading' | 'ready' | 'empty' | 'disabled' | 'error' = 'loading';
    public message = '';
    public items: ToruRankingItem[] = [];
    /** 未設定・取得失敗時に出す設定画面への導線 (不要・権限なしなら null) */
    public settingsLink: { linkText: string; linkTo: object } | null = null;
    private api = container.get<IToruApiModel>('IToruApiModel');
    private toruState = container.get<IToruState>('IToruState');
    private toruDisplaySetting = container.get<IToruDisplaySettingStorageModel>('IToruDisplaySettingStorageModel');
    private channelModel = container.get<IChannelModel>('IChannelModel');
    /** 取得の世代。古い取得の応答で新しい表示を上書きしないために使う */
    private requestId = 0;
    public created(): void {
        window.addEventListener(TORU_DISPLAY_SETTING_CHANGE_EVENT, this.onToruDisplaySettingChanged);
        window.addEventListener('storage', this.onToruDisplaySettingStorageChange);
        void this.fetchData();
    }
    public beforeUnmount(): void {
        this.requestId += 1;
        window.removeEventListener(TORU_DISPLAY_SETTING_CHANGE_EVENT, this.onToruDisplaySettingChanged);
        window.removeEventListener('storage', this.onToruDisplaySettingStorageChange);
    }
    public onToruDisplaySettingChanged(): void { void this.fetchData(); }
    public onToruDisplaySettingStorageChange(event: StorageEvent): void {
        if (event.key === this.toruDisplaySetting.getStorageKey()) this.onToruDisplaySettingChanged();
    }
    @Watch('settings', { deep: true }) public onSettingsChanged(): void { void this.fetchData(); }

    /**
     * 人気番組を取得する。局一覧を先に読み、局名を引けるようにする。制限時間を過ぎたら error にして再試行できるようにする
     */
    public async fetchData(): Promise<void> {
        const requestId = ++this.requestId;
        this.status = 'loading';
        this.message = '';
        this.settingsLink = null;
        let canOpen = false;
        try {
            canOpen = await withTimeout(canOpenServerSettings(), WIDGET_REQUEST_TIMEOUT_MS);
            const status = await withTimeout(this.toruState.fetchStatus(), WIDGET_REQUEST_TIMEOUT_MS);
            if (requestId !== this.requestId) return;
            if (status?.enabled === false) {
                const guide = resolveToruSetupGuide(status, canOpen);
                this.items = [];
                this.status = 'disabled';
                this.message = guide?.message ?? 'トル数機能は無効です';
                this.settingsLink = guide?.linkText && guide.linkTo ? { linkText: guide.linkText, linkTo: guide.linkTo } : null;
                return;
            }
            // 局名の解決に使う。局一覧が取れなくても番組は出す (局名は NID / SID 表記になる)
            await withTimeout(this.channelModel.fetchChannels(), WIDGET_REQUEST_TIMEOUT_MS).catch(err => console.error(err));
            const now = Date.now();
            const range = resolveRankingRange(this.settings.period === 'threeDays' ? '3days' : this.settings.period, now);
            const result = await withTimeout(
                this.api.getRanking({ ...range, sort: this.settings.sort === 'toru' ? 'toruCount' : this.settings.sort, includeOnAir: true, reservation: 'reserved,unreserved,conflict,skipped,duplicate', groupBroadcasts: this.settings.aggregateBroadcasts, toruDisplayMode: this.toruDisplaySetting.getSavedValue().countMode ?? 'national', offset: 0, limit: this.settings.limit }),
                WIDGET_REQUEST_TIMEOUT_MS,
            );
            if (requestId !== this.requestId) return;
            this.items = result.items;
            this.status = this.items.length === 0 ? 'empty' : 'ready';
            this.message = this.items.length === 0 ? '対象期間の番組はありません' : '';
        } catch (error) {
            if (requestId !== this.requestId) return;
            console.error(error);
            this.items = [];
            this.status = 'error';
            this.message = resolveFetchErrorMessage(error, '人気番組を取得できませんでした');
            this.settingsLink = resolveToruErrorLink(canOpen);
        }
    }

    /** 取得失敗・タイムアウト後に取り直す */
    public retry(): void {
        void this.fetchData();
    }
}
export default toNative(ToruRankingWidget);
</script>
