<template>
    <div class="watch-panel-channels">
        <div class="tab-bar">
            <v-btn icon variant="text" size="x-small" v-on:click="scrollTab(-1)">
                <v-icon>mdi-chevron-left</v-icon>
            </v-btn>
            <div ref="tabList" class="tab-list">
                <div v-for="tab in tabs" :key="tab.id" class="tab" v-bind:class="{ selected: selectedTab === tab.id }" v-on:click="selectedTab = tab.id">
                    {{ tab.name }}
                </div>
            </div>
            <v-btn icon variant="text" size="x-small" v-on:click="scrollTab(1)">
                <v-icon>mdi-chevron-right</v-icon>
            </v-btn>
        </div>
        <div class="list">
            <div v-if="selectedTab === pinnedTabId" class="pin-setting">
                <v-btn size="small" variant="tonal" prepend-icon="mdi-pin-outline" v-on:click="isOpenPinnedChannelsDialog = true">ピン留めを編集</v-btn>
            </div>
            <div
                v-for="item in items"
                :key="item.display.channelId"
                class="item"
                v-bind:class="{ selected: item.display.channelId === currentChannelId }"
                v-on:click="onSelect(item)"
            >
                <div class="head">
                    <img v-if="item.display.logoSrc" :src="item.display.logoSrc" class="logo" />
                    <div class="channel-name">{{ item.display.channelName }}</div>
                    <v-btn
                        icon
                        variant="text"
                        size="x-small"
                        class="pin"
                        :title="isPinned(item.display.channelId) === true ? 'ピン留めを解除' : 'ピン留めする'"
                        v-on:click.stop="togglePin(item.display.channelId)"
                    >
                        <v-icon size="small">{{ isPinned(item.display.channelId) === true ? 'mdi-pin' : 'mdi-pin-outline' }}</v-icon>
                    </v-btn>
                </div>
                <div class="program-name">{{ item.display.name }}</div>
                <div class="program-time">{{ item.display.time }}</div>
                <ToruBadge v-if="toruEnabled" :item="getToruItem(item.schedule.programs[0])" :compact="true" :hideUnavailable="true" class="toru-line"></ToruBadge>
                <template v-if="getNextProgramName(item) !== ''">
                    <div class="next-name">NEXT ▶ {{ getNextProgramName(item) }}</div>
                    <div class="program-time">{{ getNextProgramTime(item) }}</div>
                    <ToruBadge v-if="toruEnabled" :item="getToruItem(getNextProgram(item))" :compact="true" :hideUnavailable="true" class="toru-line"></ToruBadge>
                </template>
                <v-progress-linear :model-value="item.display.digestibility" height="2" color="primary" class="progress"></v-progress-linear>
            </div>
            <div v-if="items.length === 0" class="empty text-body-2">
                {{ selectedTab === pinnedTabId ? 'ピン留めした放送局がありません' : '放送中の番組がありません' }}
            </div>
        </div>
        <PinnedChannelsDialog v-model:isOpen="isOpenPinnedChannelsDialog"></PinnedChannelsDialog>
    </div>
</template>

<script lang="ts">
import PinnedChannelsDialog from '@/components/channel/PinnedChannelsDialog.vue';
import ToruBadge from '@/components/toru/ToruBadge.vue';
import { ToruCountItem } from '@/model/api/toru/ToruTypes';
import container from '@/model/ModelContainer';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import IOnAirState, { OnAirDisplayData, OnAirTabItem } from '@/model/state/onair/IOnAirState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import IToruState from '@/model/state/toru/IToruState';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import DateUtil from '@/util/DateUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/**
 * 右パネルの「チャンネル」タブの中身
 * 放送中の番組を放送波・地域ごとのタブで並べ、クリックでそのチャンネルの視聴へ切り替える
 */
@Component({
    components: {
        PinnedChannelsDialog,
        ToruBadge,
    },
})
class WatchPanelChannels extends Vue {
    /**
     * 視聴中の放送局 (一覧上で強調表示する)
     */
    @Prop({ required: false, default: null })
    public currentChannelId!: apid.ChannelId | null;

    public selectedTab: string = container.get<IOnAirState>('IOnAirState').getPinnedTabId();
    public isOpenPinnedChannelsDialog: boolean = false;

    private onAirState: IOnAirState = container.get<IOnAirState>('IOnAirState');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    private toruState: IToruState = container.get<IToruState>('IToruState');
    private updateTimer: ReturnType<typeof setTimeout> | null = null;
    private digestibilityTimer: ReturnType<typeof setInterval> | null = null;
    private isFetchingData: boolean = false;
    private fetchAgain: boolean = false;

    /**
     * ピン留めタブの識別子 (テンプレートから参照するため getter で公開する)
     */
    get pinnedTabId(): string {
        return this.onAirState.getPinnedTabId();
    }

    get tabs(): OnAirTabItem[] {
        // 視聴画面はタブの中に「ピン留めを編集」を置いているため、空でもピン留めタブを出す
        return this.onAirState.getTabs({ alwaysIncludePinned: true });
    }

    get items(): OnAirDisplayData[] {
        return this.onAirState.getSchedules(this.selectedTab);
    }

    /**
     * ピン留めした放送局
     */
    get pinnedChannelIds(): apid.ChannelId[] {
        return this.onAirState.getPinnedChannelIds();
    }

    // EIT[p/f] や EPG の更新でチャンネル一覧の放送時刻を取り直す。
    // タイマー (番組の切り替わり) だけに頼ると、放送時間の変更が次の境界まで画面へ出ない
    // socket.io の通知はメソッドで受ける (クラスフィールドのコールバックだと this が Vue インスタンスにならず、画面へ反映されない)
    public onUpdateOnAirProgram(): void {
        void this.fetchData();
    }

    // 番組情報の更新通知。どの放送局の変更でも一覧に影響するため絞り込まない
    public onUpdateProgram(): void {
        void this.fetchData();
    }

    /** Socket.IO 再接続後は共有トル数キャッシュも再検証する */
    public onSocketConnect(): void {
        void this.refreshAfterReconnect();
        void this.fetchData();
    }

    /** アプリ・タブ復帰後に表示中の放送情報とトル数を再同期する */
    public onVisibilityChange(): void {
        if (document.visibilityState !== 'visible') return;
        void this.refreshAfterReconnect();
        void this.fetchData();
    }

    private async refreshAfterReconnect(): Promise<void> {
        try {
            await this.toruState.fetchStatus(true);
            await this.toruState.refreshAll();
        } catch (err) {
            console.error(err);
        }
    }

    public async created(): Promise<void> {
        // ピン留めが 1 件も無いと「ピン留めした放送局がありません」だけの画面で開いてしまうため、
        // その場合は最初の放送波・地域タブを初期選択にする (ピン留めタブ自体は残す)
        if (this.pinnedChannelIds.length === 0) {
            const firstTab = this.tabs.find(tab => tab.id !== this.pinnedTabId);
            if (typeof firstTab !== 'undefined') {
                this.selectedTab = firstTab.id;
            }
        }

        // socket.io イベント
        this.socketIoModel.onUpdateState(this.onUpdateOnAirProgram);
        this.socketIoModel.onUpdateOnAirProgram(this.onUpdateOnAirProgram);
        this.socketIoModel.onUpdateProgram(this.onUpdateProgram);
        this.socketIoModel.onConnect(this.onSocketConnect);
        document.addEventListener('visibilitychange', this.onVisibilityChange, false);

        await this.fetchData();
    }

    public beforeUnmount(): void {
        // socket.io イベント
        this.socketIoModel.offUpdateState(this.onUpdateOnAirProgram);
        this.socketIoModel.offUpdateOnAirProgram(this.onUpdateOnAirProgram);
        this.socketIoModel.offUpdateProgram(this.onUpdateProgram);
        this.socketIoModel.offConnect(this.onSocketConnect);
        document.removeEventListener('visibilitychange', this.onVisibilityChange, false);

        if (this.updateTimer !== null) {
            clearTimeout(this.updateTimer);
            this.updateTimer = null;
        }
        if (this.digestibilityTimer !== null) {
            clearInterval(this.digestibilityTimer);
            this.digestibilityTimer = null;
        }
    }

    /**
     * 放送中の番組を取得し、番組の切り替わりに合わせて次の取得を予約する
     */
    private async fetchData(): Promise<void> {
        if (this.isFetchingData === true) {
            this.fetchAgain = true;
            return;
        }
        this.isFetchingData = true;
        try {
            do {
                this.fetchAgain = false;
                await this.onAirState
                    .fetchData({
                        isHalfWidth: this.setting.getSavedValue().isHalfWidthDisplayed,
                        includeNextProgram: true,
                    })
                    .catch(err => {
                        this.snackbarState.open({
                            color: 'error',
                            text: '番組情報取得に失敗',
                        });
                        console.error(err);
                    });

                // 現在・次の番組のトル数 (取得失敗時は表示しないだけで、番組一覧は従来どおり)
                this.fetchToru();
            } while (Boolean(this.fetchAgain));
        } finally {
            this.isFetchingData = false;
        }

        if (this.updateTimer !== null) {
            clearTimeout(this.updateTimer);
        }
        this.updateTimer = setTimeout(() => {
            void this.fetchData();
        }, this.onAirState.getUpdateTime());

        if (this.digestibilityTimer === null) {
            this.digestibilityTimer = setInterval(() => {
                this.onAirState.updateDigestibility();
            }, 10 * 1000);
        }
    }

    /**
     * 現在・次の番組のトル数を取得する
     */
    private fetchToru(): void {
        if (this.toruState.isEnabled() === false) return;
        const ids: number[] = [];
        for (const item of this.items) {
            for (const program of item.schedule.programs.slice(0, 2)) {
                ids.push(program.id);
            }
        }
        this.toruState
            .fetchStatus()
            .then(() => this.toruState.fetchCounts(ids))
            .catch(err => console.error(err));
    }

    /**
     * 番組のトル数 (未取得・番組なしは undefined)。
     * 番組が 1 件もない局では `programs[0]` が undefined になるため、null と undefined のどちらも番組なしとして扱う
     * @param program: apid.ScheduleProgramItem | null | undefined
     * @return ToruCountItem | undefined
     */
    public getToruItem(program: apid.ScheduleProgramItem | null | undefined): ToruCountItem | undefined {
        return program === null || program === undefined ? undefined : this.toruState.getCount(program.id);
    }

    /**
     * トル数機能の有効性 (無効なら表示しない)
     */
    get toruEnabled(): boolean {
        return this.toruState.isEnabled();
    }

    /**
     * 次の番組を返す (取得できていない場合は null)
     */
    public getNextProgram(item: OnAirDisplayData): apid.ScheduleProgramItem | null {
        return item.schedule.programs.length < 2 ? null : item.schedule.programs[1];
    }

    /**
     * 次の番組名を返す (取得できていない場合は空文字)
     */
    public getNextProgramName(item: OnAirDisplayData): string {
        return this.getNextProgram(item)?.name ?? '';
    }

    public getNextProgramTime(item: OnAirDisplayData): string {
        const next = this.getNextProgram(item);
        if (next === null) {
            return '';
        }

        const startAt = DateUtil.getJaDate(new Date(next.startAt));
        const endAt = DateUtil.getJaDate(new Date(next.endAt));

        return next.isDurationUndefined === true
            ? `${DateUtil.format(startAt, 'hh:mm')} ~ (終了未定)`
            : `${DateUtil.format(startAt, 'hh:mm')} ~ ${DateUtil.format(endAt, 'hh:mm')}`;
    }

    public isPinned(channelId: apid.ChannelId): boolean {
        return this.pinnedChannelIds.includes(channelId);
    }

    /**
     * ピン留めの追加・解除
     * @param channelId: apid.ChannelId
     */
    public togglePin(channelId: apid.ChannelId): void {
        const pinnedIds = [...this.pinnedChannelIds];
        const index = pinnedIds.indexOf(channelId);
        if (index === -1) {
            pinnedIds.push(channelId);
        } else {
            pinnedIds.splice(index, 1);
        }

        this.setting.tmp.pinnedChannelIds = pinnedIds;
        this.setting.save();
    }

    public onSelect(item: OnAirDisplayData): void {
        if (item.display.channelId === this.currentChannelId) {
            return;
        }

        this.$emit('select', item.display.channelId);
    }

    /**
     * タブの並びを横スクロールする
     * @param direction: number -1: 左, 1: 右
     */
    public scrollTab(direction: number): void {
        const tabList = this.$refs.tabList as HTMLElement | undefined;
        if (typeof tabList === 'undefined') {
            return;
        }

        tabList.scrollBy({ left: direction * tabList.clientWidth * 0.8, behavior: 'smooth' });
    }
}

export default toNative(WatchPanelChannels);
</script>

<style lang="sass" scoped>
.watch-panel-channels
    display: flex
    flex-direction: column
    height: 100%
    color: var(--watch-fg)

    .tab-bar
        display: flex
        align-items: center
        flex-shrink: 0
        padding: 4px

    .tab-list
        flex: 1 1 auto
        display: flex
        gap: 4px
        overflow-x: auto
        scrollbar-width: none

        &::-webkit-scrollbar
            display: none

    .tab
        flex-shrink: 0
        padding: 4px 10px
        border-radius: 999px
        font-size: 0.8rem
        white-space: nowrap
        cursor: pointer
        color: var(--watch-fg-dim)
        user-select: none

        &:hover
            color: var(--watch-fg)

        &.selected
            color: rgb(var(--v-theme-primary))
            background: var(--watch-surface-chip)

    .list
        flex: 1 1 auto
        min-height: 0
        overflow-y: auto
        padding: 4px 8px 8px

    .item
        position: relative
        margin-bottom: 8px
        padding: 8px 8px 10px
        border-radius: 6px
        background: var(--watch-surface-item)
        cursor: pointer

        &:hover
            background: var(--watch-surface-hover)

        &.selected
            background: var(--watch-surface-selected)

    .head
        display: flex
        align-items: center
        gap: 6px

        .logo
            height: 20px
            max-width: 48px
            width: auto
            object-fit: contain

        .channel-name
            flex: 1 1 auto
            min-width: 0
            font-size: 0.8rem
            font-weight: bold
            white-space: nowrap
            overflow: hidden
            text-overflow: ellipsis

        .pin
            flex-shrink: 0
            color: var(--watch-fg-dim)

    .program-name
        margin-top: 4px
        font-size: 0.85rem
        display: -webkit-box
        -webkit-box-orient: vertical
        -webkit-line-clamp: 2
        overflow: hidden

    .next-name
        margin-top: 6px
        font-size: 0.75rem
        color: var(--watch-fg-dim)
        white-space: nowrap
        overflow: hidden
        text-overflow: ellipsis

    .program-time
        font-size: 0.7rem
        color: var(--watch-fg-dim)

    .progress
        position: absolute
        left: 0
        right: 0
        bottom: 0
        border-radius: 0 0 6px 6px

    .pin-setting
        display: flex
        justify-content: center
        margin-bottom: 8px

    .empty
        padding: 12px 4px
        color: var(--watch-fg-dim)

    // スマートフォン相当。1 件 110px ほどあると 3 件しか見えず、放送局を探せない。
    // 次番組を省き番組名を 1 行に詰めて、同じ高さに 5 件以上入るようにする
    @media screen and (max-width: 720px)
        // 1 列だと 1 件 70px で 3 件しか入らない。局選びは一覧性が要るので 2 列に並べる
        .list
            display: grid
            grid-template-columns: repeat(2, minmax(0, 1fr))
            gap: 6px
            align-content: start
            padding: 4px 6px 8px

        .item
            margin-bottom: 0
            padding: 6px 8px 8px

        .pin-setting,
        .empty
            grid-column: 1 / -1

        .program-name
            -webkit-line-clamp: 1

        // 放送時刻は進捗バーで代替できるため落とす (次番組の時刻ごと省く)
        .next-name,
        .program-time
            display: none
</style>
