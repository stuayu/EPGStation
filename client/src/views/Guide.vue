<template>
    <v-main>
        <TitleBar
            :title="viewportTitle"
            :needsTitleClickEvent="true"
            v-on:click="onTitle"
        >
            <template v-slot:menu>
                <GuideTimeSelector v-if="isLoading === false"></GuideTimeSelector>
                <GuideMainMenu v-on:updatedgenre="onUpdateGenre" v-on:updatedtorudisplay="onUpdateToruDisplayMode"></GuideMainMenu>
            </template>
        </TitleBar>
        <div class="app-content guide" v-bind:class="darkClassList">
            <transition name="page">
                <div v-if="guideState.getChannelsLength() > 0" class="overflow-hidden d-flex flex-column" style="height: 100%">
                    <Loading v-if="isLoading === true"></Loading>
                    <div class="channel-wrap overflow-hidden" ref="channels">
                        <Channel></Channel>
                    </div>
                    <div class="child d-flex">
                        <div class="time-scale-wrap overflow-hidden" ref="times">
                            <TimeScale></TimeScale>
                        </div>
                        <GuideScroller class="program-wrap overflow-auto" v-on:scroll="onProgramScroll" ref="programs">
                            <template v-slot:content>
                                <div class="programs" v-bind:class="darkClassList" v-bind:style="programsStyle" ref="content">
                                    <TimeLine></TimeLine>
                                </div>
                            </template>
                        </GuideScroller>
                    </div>
                    <v-btn class="now-button" color="primary" icon="mdi-clock-outline" size="small" aria-label="現在時刻へ戻る" title="現在時刻へ戻る" v-on:click="onNow"></v-btn>
                    <v-btn v-if="typeof $route.query.channelId !== 'undefined'" class="next-days-button" color="primary" size="small" :loading="isLoadingMore" @click="loadMore">
                        次の8日
                    </v-btn>
                </div>
                <!-- 初回取得中は番組が 1 件もなく上のブロックが描画されないため、読み込み中表示だけを出す (白画面を防ぐ) -->
                <div v-else-if="isLoading === true" class="guide-initial-loading d-flex justify-center align-center">
                    <v-progress-circular :size="60" :width="4" color="primary" indeterminate></v-progress-circular>
                </div>
                <v-alert v-else-if="showOfflineNoData" type="info" variant="tonal" class="ma-4">オフラインのため表示できません (保存データなし)</v-alert>
            </transition>
        </div>
        <ProgramDialog></ProgramDialog>
        <OnAirSelectStream :needsGotoGuideButton="true"></OnAirSelectStream>
        <GuideDaySelectDialog v-model:isOpen="isOpenDaySelectDialog"></GuideDaySelectDialog>
    </v-main>
</template>

<script lang="ts">
import Channel from '@/components/guide/Channel.vue';
import GuideDaySelectDialog from '@/components/guide/GuideDaySelectDialog.vue';
import GuideMainMenu from '@/components/guide/GuideMainMenu.vue';
import GuideScroller from '@/components/guide/GuideScroller.vue';
import GuideTimeSelector from '@/components/guide/GuideTimeSelector.vue';
import Loading from '@/components/guide/Loading.vue';
import ProgramDialog from '@/components/guide/ProgramDialog.vue';
import TimeLine from '@/components/guide/TimeLine.vue';
import TimeScale from '@/components/guide/TimeScale.vue';
import OnAirSelectStream from '@/components/onair/OnAirSelectStream.vue';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import DateUtil from '@/util/DateUtil';
import { guideViewportDay } from '@/util/GuideViewportDay.mjs';
import container from '@/model/ModelContainer';
import ISocketIOModel, { ProgramUpdatePayload } from '@/model/socketio/ISocketIOModel';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import IReminderApiModel from '@/model/api/reminder/IReminderApiModel';
import IGuideState, { FetchGuideOption } from '@/model/state/guide/IGuideState';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { IGuideSizeSettingStorageModel } from '@/model/storage/guide/IGuideSizeSettingStorageModel';
import IToruState from '@/model/state/toru/IToruState';
import { IToruDisplaySettingStorageModel } from '@/model/storage/toru/IToruDisplaySettingStorageModel';
import { ToruCountDisplayMode, ToruGuideDisplayMode } from '@/util/ToruDisplayTypes';
import { ISettingStorageModel, ISettingValue } from '@/model/storage/setting/ISettingStorageModel';
import GuideRouteUtil from '@/util/GuideRouteUtil';
import UaUtil from '@/util/UaUtil';
import { isOfflineStartup, isOfflineApiCacheUnavailable } from '@/util/OfflineStartup';
import Util from '@/util/Util';
import { shouldShowOfflineNoData } from '../../../src/util/OfflineUxUtil';
import { shouldShowEdcbControl } from '@/util/EdcbViewUtil';
import { debounce } from 'lodash';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import type { RouteLocationNormalized as Route } from 'vue-router';

@Component({
    components: {
        TitleBar,
        GuideMainMenu,
        GuideTimeSelector,
        Loading,
        Channel,
        TimeScale,
        GuideScroller,
        TimeLine,
        ProgramDialog,
        OnAirSelectStream,
        GuideDaySelectDialog,
    },
})
class Guide extends Vue {
    // EIT[p/f] 更新による番組表の取り直しの最小間隔 (10 秒周期の通知で再取得を繰り返さないため)。
    // 間隔内に来た更新は捨てずに繰り越して 1 回にまとめる (EIT[p/f] を取りこぼさないため)
    private static readonly ON_AIR_REFRESH_INTERVAL = 10 * 1000;
    // 無限スクロールで次の時間帯を読み込み始める、末尾からの距離 (px)
    private static readonly LOAD_MORE_THRESHOLD = 600;

    public isLoading: boolean = true;
    get showOfflineNoData(): boolean {
        return shouldShowOfflineNoData(isOfflineStartup(), this.isLoading, isOfflineApiCacheUnavailable() === true && this.guideState.getChannelsLength() === 0);
    }
    public guideState: IGuideState = container.get<IGuideState>('IGuideState');

    get guideType(): string | undefined {
        return Util.getRouteString(this.$route.query.type);
    }
    public isOpenDaySelectDialog: boolean = false;

    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private settingValue: ISettingValue | null = null;
    private sizeSetting = container.get<IGuideSizeSettingStorageModel>('IGuideSizeSettingStorageModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    private toruState: IToruState = container.get<IToruState>('IToruState');
    private toruDisplaySetting: IToruDisplaySettingStorageModel = container.get<IToruDisplaySettingStorageModel>('IToruDisplaySettingStorageModel');
    private reminderApi: IReminderApiModel = container.get<IReminderApiModel>('IReminderApiModel');
    private edcbApi: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');
    private edcbMarkTimer: ReturnType<typeof setInterval> | null = null;
    private isEdcbMarkEnabled: boolean = false;
    // socket.io の通知はメソッドで受ける (クラスフィールドのコールバックだと this が Vue インスタンスにならず、画面へ反映されない)
    public onUpdateStatus(): void {
        this.guideState.updateReserves();
        void this.updateReminderIndicators();
        void this.updateEdcbIndicators();
    }

    /**
     * トル数の取得結果を番組表へ反映する (変わった番組の要素だけ更新する)
     * @param programIds: number[] 変更のあった番組 ID
     */
    public onToruChanged(programIds: number[]): void {
        this.guideState.applyToruCounts(programIds, (programId: number) => this.toruState.getCount(programId));
    }

    /**
     * 番組表を描画した後、表示中の番組のトル数を反映して未取得分を取りに行く
     */
    private syncToru(): void {
        const programIds = this.guideState.getProgramIds();
        this.applyToruCounts(programIds);
        void this.loadToru(programIds);
    }

    /**
     * キャッシュの現在値を指定番組の DOM に部分反映する
     * @param programIds: number[]
     */
    private applyToruCounts(programIds: number[]): void {
        this.guideState.applyToruCounts(programIds, (programId: number) => this.toruState.getCount(programId));
    }

    /**
     * 未取得のトル数を取得する。失敗時は番組表の表示をそのまま残す (0 とは描かない)
     * @param programIds: number[]
     */
    private async loadToru(programIds: number[]): Promise<void> {
        if (programIds.length === 0) return;
        try {
            await this.toruState.fetchStatus();
            await this.toruState.fetchCounts(programIds);
            // 機能無効化時は fetchStatus が共有キャッシュを消す。変更通知が無い実装でも
            // 番組表側に残った古い値を消すため、取得後のキャッシュを再反映する。
            this.applyToruCounts(programIds);
        } catch (err) {
            console.error(err);
        }
    }

    /**
     * トル数の表示モードを変える
     * @param mode: string
     */
    public onUpdateToruDisplayMode(mode: string): void {
        const value = mode as ToruGuideDisplayMode;
        this.guideState.setToruDisplayMode(value);
        const countMode = this.toruDisplaySetting.getSavedValue().countMode as ToruCountDisplayMode;
        this.guideState.setToruCountDisplayMode(countMode === 'local' ? 'local' : 'national');
    }

    /** 別タブで集計範囲が変わったときも番組表を再描画する */
    public onToruDisplaySettingStorageChange(event: StorageEvent): void {
        if (event.key !== this.toruDisplaySetting.getStorageKey()) return;
        const mode = this.toruDisplaySetting.getSavedValue().countMode;
        this.guideState.setToruCountDisplayMode(mode === 'local' ? 'local' : 'national');
    }

    /**
     * アプリ復帰時・再接続時に取り直す (取得済みの番組も対象。10 分以内は省略)
     */
    public onVisibilityChange(): void {
        if (document.visibilityState !== 'visible') return;
        void this.refreshToru();
    }

    public onSocketConnect(): void {
        void this.refreshToru();
    }

    private async refreshToru(): Promise<void> {
        try {
            await this.toruState.fetchStatus();
            await this.toruState.refreshAll();
            // 無効状態や照合不能を含め、現在のキャッシュを番組表へ部分反映する。
            this.applyToruCounts(this.guideState.getProgramIds());
        } catch (err) {
            console.error(err);
        }
    }

    /**
     * EDCB で予約している番組の印を出し始める。EDCB の操作が許可されているときだけ。EDCB 側の予約の変化にも追従するよう
     * 一定間隔で更新する (サーバー側は更新通知で入れ替えるキャッシュなので軽い)。失敗しても番組表は壊さない
     */
    private async startEdcbIndicators(): Promise<void> {
        try {
            if (shouldShowEdcbControl(await this.edcbApi.getStatus()) === false) return;
        } catch (err) {
            console.error(err);

            return;
        }
        this.isEdcbMarkEnabled = true;
        await this.updateEdcbIndicators();
        this.edcbMarkTimer = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden === true) return;
            void this.updateEdcbIndicators();
        }, 60 * 1000);
    }

    private async updateEdcbIndicators(): Promise<void> {
        if (this.isEdcbMarkEnabled === false) return; // 許可されていない (開始前を含む)
        try {
            const reserves = (await this.edcbApi.getControlReserves()).reserves;
            this.guideState.setEdcbProgramIds(reserves.filter(item => item.enabled === true && item.programId !== null).map(item => item.programId as number));
        } catch (err) {
            console.error(err);
        }
    }

    private async updateReminderIndicators(): Promise<void> {
        try {
            const reminders = await this.reminderApi.getAll();
            this.guideState.setReminderProgramIds(reminders.map(reminder => reminder.programId));
        } catch (err) {
            console.error(err);
        }
    }

    // EIT[p/f] の更新通知。現在時刻を含む表示のときだけ番組表を取り直す。
    // 10 秒周期で流れてくる可能性があるため間引き、スクロール位置は維持する
    private lastOnAirRefreshAt = 0;
    // 最小間隔内に来た更新を繰り越すためのタイマー
    private pendingRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    private guideRenderGeneration = 0;
    private pendingOnAirRefresh = false;
    // socket.io の通知はメソッドで受ける (クラスフィールドのコールバックだと this が Vue インスタンスにならず、画面へ反映されない)
    public onUpdateOnAirProgram(): void {
        void this.refreshByOnAirUpdate();
    }

    // 番組情報の更新通知。表示中の時間帯・放送局と重なるときだけ取り直す
    // socket.io の通知はメソッドで受ける (クラスフィールドのコールバックだと this が Vue インスタンスにならず、画面へ反映されない)
    public onUpdateProgramUpdated(payload: ProgramUpdatePayload): void {
        void this.refreshByProgramUpdate(payload);
    }

    private programBaseWidth: number = 140;
    private programBaseHeight: number = 180;

    private viewportDay: number | null = null;
    private scrollAnimationFrame: number | null = null;

    private windowResizeCallback = debounce(() => {
        this.updateBaseSize();
        this.setDisplayRange();
        this.updateVisibleProgramDoms();
    }, 100);

    private isiOS: boolean = false;
    public isLoadingMore: boolean = false;

    get viewportTitle(): string {
        const single = typeof this.$route.query.channelId !== 'undefined';
        const title = single ? this.guideState.getSingleStationTitle() : this.guideState.getTitle(this.guideType, false);
        const timestamp = this.viewportDay ?? this.guideState.getStartAt();
        return timestamp > 0 ? title + DateUtil.format(DateUtil.getJaDate(new Date(timestamp)), ' MM/dd(w)') : title;
    }

    get darkClassList(): any {
        return {
            'is-dark': this.settingValue?.isForceDisableDarkThemeForGuide !== true && this.$vuetify.theme.global.current.dark === true,
        };
    }

    get programsStyle(): any {
        const width = `calc(${this.guideState.getChannelsLength()} * var(--channel-width))`;
        const height = `calc(${this.guideState.getTimesLength()} * var(--timescale-height))`;

        return {
            'min-width': width,
            'max-width': width,
            width,
            'min-height': height,
            'max-height': height,
            height,
        };
    }

    public created(): void {
        this.settingValue = this.setting.getSavedValue();
        this.isiOS = UaUtil.isiOS();
        void this.updateReminderIndicators();
        void this.startEdcbIndicators();

        // リサイズイベント追加
        window.addEventListener('resize', this.windowResizeCallback, false);

        // socket.io イベント
        this.socketIoModel.onUpdateState(this.onUpdateStatus);
        this.socketIoModel.onUpdateOnAirProgram(this.onUpdateOnAirProgram);
        this.socketIoModel.onUpdateProgram(this.onUpdateProgramUpdated);
        this.socketIoModel.onConnect(this.onSocketConnect);

        // トル数: 表示モードと変更通知、復帰時の取り直し
        this.guideState.setToruDisplayMode(this.toruDisplaySetting.getSavedValue().guide);
        this.guideState.setToruCountDisplayMode(this.toruDisplaySetting.getSavedValue().countMode ?? 'national');
        this.toruState.addChangeListener(this.onToruChanged);
        window.addEventListener('storage', this.onToruDisplaySettingStorageChange);
        document.addEventListener('visibilitychange', this.onVisibilityChange, false);

        if (UaUtil.isiOS() === true) {
            // html の class に guide を追加
            const element = document.getElementsByTagName('html')[0];
            element.classList.add('fix-address-bar');
        }
    }

    public beforeUnmount(): void {
        if (this.edcbMarkTimer !== null) {
            clearInterval(this.edcbMarkTimer);
            this.edcbMarkTimer = null;
        }
        // リサイズイベント追加
        window.removeEventListener('resize', this.windowResizeCallback, false);

        // socket.io イベント
        this.socketIoModel.offUpdateState(this.onUpdateStatus);
        this.socketIoModel.offUpdateOnAirProgram(this.onUpdateOnAirProgram);
        this.socketIoModel.offUpdateProgram(this.onUpdateProgramUpdated);
        this.socketIoModel.offConnect(this.onSocketConnect);
        this.toruState.removeChangeListener(this.onToruChanged);
        window.removeEventListener('storage', this.onToruDisplaySettingStorageChange);
        document.removeEventListener('visibilitychange', this.onVisibilityChange, false);

        if (this.pendingRefreshTimer !== null) {
            clearTimeout(this.pendingRefreshTimer);
            this.pendingRefreshTimer = null;
        }
        if (this.scrollAnimationFrame !== null) {
            cancelAnimationFrame(this.scrollAnimationFrame);
            this.scrollAnimationFrame = null;
        }

        if (UaUtil.isiOS() === true) {
            // html の class から guide を削除
            const element = document.getElementsByTagName('html')[0];
            element.classList.remove('fix-address-bar');
        }
    }

    /**
     * タイトルクリック
     */
    public onTitle(): void {
        this.isOpenDaySelectDialog = true;
    }

    /**
     * 現在時刻へ戻る。同じ表示範囲なら再取得せず、現在時刻の30分前へスクロールする
     */
    public async onNow(): Promise<void> {
        const now = Date.now();
        const startAt = this.guideState.getStartAt();
        const endAt = startAt + this.guideState.getTimesLength() * 60 * 60 * 1000;
        const isCurrentRange = now >= startAt && now < endAt;

        if (isCurrentRange === false) {
            await Util.move(this.$router, {
                path: '/guide',
                query: GuideRouteUtil.createQuery(this.$route, { type: Util.getRouteString(this.$route.query.type) }),
            });
            return;
        }

        const scroller = this.getScrollerElement();
        if (scroller === null) return;
        const elapsedMinutes = (now - startAt) / 60 / 1000;
        const top = Math.max(0, (elapsedMinutes - 30) * (this.programBaseHeight / 60));
        scroller.scrollTo({ top, behavior: 'smooth' });
    }

    /**
     * ジャンル情報の更新
     */
    public onUpdateGenre(): void {
        this.isLoading = true;
        this.$nextTick(() => {
            this.guideState.updateGenre();
            this.isLoading = false;
        });
    }

    /**
     * 番組表スクロールイベント
     */
    public onProgramScroll(e: Event): void {
        if (!this.$refs.channels || !this.$refs.times) {
            return;
        }

        const element = e.target as HTMLElement;
        (this.$refs.channels as HTMLElement).scrollLeft = element.scrollLeft;
        (this.$refs.times as HTMLElement).scrollTop = element.scrollTop;

        // 1 局だけなど横方向にスクロールできない場合も、scrollLeft = 0 は正常。
        // iOS の弾性スクロールだけを除くため、推定した番組表の寸法ではなく実際のスクロール範囲を使う。
        const maxScrollLeft = Math.max(0, element.scrollWidth - element.clientWidth);
        const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
        if (
            this.isiOS === false ||
            (element.scrollLeft >= 0 && element.scrollLeft <= maxScrollLeft && element.scrollTop >= 0 && element.scrollTop <= maxScrollTop)
        ) {
            this.scheduleScrollUpdate();
        }

        // 末尾付近まで来たら次の時間帯を読み込む
        if (element.scrollTop + element.clientHeight >= element.scrollHeight - Guide.LOAD_MORE_THRESHOLD) {
            void this.loadMore();
        }
    }

    /**
     * ページ更新時に呼ばれる
     */
    public handleBeforeRouteUpdate(to: Route, from: Route, next: () => void): void {
        this.saveScrollPosition();
        next();
    }

    /**
     * ページ離脱時に呼ばれる
     */
    public handleBeforeRouteLeave(to: Route, from: Route, next: () => void): void {
        this.saveScrollPosition();
        next();
    }

    /**
     * スクロール位置を記録する
     */
    private saveScrollPosition(): void {
        const scroller = this.getScrollerElement();
        if (scroller === null) {
            return;
        }

        try {
            this.scrollState.saveScrollData({
                x: scroller.scrollLeft,
                y: scroller.scrollTop,
            });
        } catch (err) {
            console.error(err);
        }
    }

    /**
     * EIT[p/f] の更新を番組表へ反映する。
     * 過去・未来の時間帯を表示しているときは無関係なので何もしない
     */
    private async refreshByOnAirUpdate(): Promise<void> {
        // 時刻指定で過去/未来を見ている場合は現在放送中の変更と無関係
        if (typeof this.$route.query.time === 'string') return;

        await this.refreshGuide();
    }

    /**
     * 番組情報の更新を番組表へ反映する。
     * EIT[p/f] の窓の外で起きた変更 (数時間先の延長・特番差し込み) も届くため、
     * **表示している時間帯・放送局と重なるときだけ**取り直す。
     * 時刻指定で先の時間帯を見ている場合もここでは対象になる
     * @param payload: ProgramUpdatePayload
     */
    private async refreshByProgramUpdate(payload: ProgramUpdatePayload): Promise<void> {
        if (this.isOverlappedWithDisplay(payload) === false) return;

        await this.refreshGuide();
    }

    /**
     * 更新通知が表示中の番組表と重なるか
     * @param payload: ProgramUpdatePayload
     * @return boolean
     */
    private isOverlappedWithDisplay(payload: ProgramUpdatePayload): boolean {
        // 時間帯が不明な通知 (番組の削除のみ) は判断できないので取り直す
        if (typeof payload.startAt === 'number' && typeof payload.endAt === 'number') {
            const displayStartAt = this.guideState.getStartAt();
            const displayEndAt = displayStartAt + this.guideState.getTimesLength() * 60 * 60 * 1000;
            if (payload.endAt <= displayStartAt || payload.startAt >= displayEndAt) return false;
        }

        // 表示中の放送局に含まれないなら無視する
        if (Array.isArray(payload.channelIds) === true && payload.channelIds.length > 0) {
            const displayChannelIds = new Set(this.guideState.getChannels().map(c => c.id));
            if (displayChannelIds.size > 0 && payload.channelIds.some(id => displayChannelIds.has(id)) === false) {
                return false;
            }
        }

        return true;
    }

    private flushPendingOnAirRefresh(): void {
        if (this.pendingOnAirRefresh === false) return;
        this.pendingOnAirRefresh = false;
        void this.refreshGuide();
    }

    /**
     * スクロール位置を保ったまま番組表を取り直す。
     * 短時間に何度も呼ばれうるため間引く
     */
    private async refreshGuide(): Promise<void> {
        if (this.isLoading === true) {
            this.pendingOnAirRefresh = true;
            return;
        }

        const now = new Date().getTime();
        const wait = Guide.ON_AIR_REFRESH_INTERVAL - (now - this.lastOnAirRefreshAt);
        if (wait > 0) {
            // 直前に取り直したばかりの場合は捨てずに繰り越す。
            // 捨ててしまうと、次の通知が来るまで画面が古いままになる
            if (this.pendingRefreshTimer === null) {
                this.pendingRefreshTimer = setTimeout(() => {
                    this.pendingRefreshTimer = null;
                    void this.refreshGuide();
                }, wait);
            }

            return;
        }
        this.lastOnAirRefreshAt = now;

        // 取り直しでスクロール位置が飛ばないように退避しておく
        const generation = this.guideRenderGeneration;
        const scroller = this.getScrollerElement();
        const left = scroller?.scrollLeft ?? 0;
        const top = scroller?.scrollTop ?? 0;
        try {
            const isCurrent = await this.guideState.fetchGuide(this.createFetchGuideOption());
            if (isCurrent !== true || generation !== this.guideRenderGeneration || !this.$refs.programs) return;
            this.setDisplayRange();
            this.guideState.createProgramDoms(typeof this.$route.query.channelId !== 'undefined');
            // 生成し直した番組 DOM を描画領域へ流し込む。
            // これを呼ばないとデータだけ新しくなり画面は古いままになる
            await this.renderProgramDoms();
            if (generation !== this.guideRenderGeneration) return;
            this.$nextTick(() => {
                if (generation !== this.guideRenderGeneration) return;
                const target = this.getScrollerElement();
                if (target === null) return;
                target.scrollLeft = left;
                target.scrollTop = top;
                this.setDisplayRange();
            });
        } catch (err) {
            if (generation !== this.guideRenderGeneration) return;
            // 番組表の自動更新に失敗しても、表示中の内容はそのまま使えるので黙って諦める
            console.error(err);
        }
    }

    @Watch('$route', { immediate: true, deep: true })
    public onUrlChange(): void {
        const generation = ++this.guideRenderGeneration;
        this.pendingOnAirRefresh = false;
        if (this.pendingRefreshTimer !== null) {
            clearTimeout(this.pendingRefreshTimer);
            this.pendingRefreshTimer = null;
        }
        this.isLoading = true;
        this.guideState.clearDate();
        this.viewportDay = null;
        this.$nextTick(async () => {
            if (generation !== this.guideRenderGeneration) return;
            this.setSizeSetting();
            this.updateBaseSize();
            // 番組表データ取得
            try {
                const isCurrent = await this.guideState.fetchGuide(this.createFetchGuideOption());
                if (isCurrent !== true || generation !== this.guideRenderGeneration) return;
            } catch (err) {
                if (generation !== this.guideRenderGeneration) return;
                this.isLoading = false;
                this.snackbarState.open({
                    text: '番組表情報の取得に失敗しました',
                    color: 'error',
                });
                console.error(err);

                // データ取得完了を通知
                await this.scrollState.emitDoneGetData();
                if (generation !== this.guideRenderGeneration) return;
                this.flushPendingOnAirRefresh();

                return;
            }

            // データ取得完了を通知
            await this.scrollState.emitDoneGetData();
            if (generation !== this.guideRenderGeneration) return;

            const scroller = this.getScrollerElement();
            if (scroller !== null) {
                this.setDisplayRange();
                this.guideState.createProgramDoms(typeof this.$route.query.channelId !== 'undefined');

                if (this.$refs.content) {
                    // スクロール位置復元
                    const wasHistoryRestored = this.scrollState.isNeedRestoreHistory === true;
                    if (this.scrollState.isNeedRestoreHistory === true) {
                        const position = this.scrollState.getScrollData<{ x: number; y: number }>();
                        if (position !== null) {
                            scroller.scrollLeft = position.x;
                            scroller.scrollTop = position.y;
                        }
                        this.scrollState.isNeedRestoreHistory = false;
                    } else {
                        // スクロール位置初期化
                        scroller.scrollLeft = 0;
                        scroller.scrollTop = 0;
                        if (this.$refs.channels && this.$refs.times) {
                            (this.$refs.channels as HTMLElement).scrollLeft = 0;
                            (this.$refs.times as HTMLElement).scrollTop = 0;
                        }
                    }

                    await this.renderProgramDoms(100);
                    if (generation !== this.guideRenderGeneration) return;

                    // 番組を指定して開かれたときは、その番組の位置へ合わせる (スクロール位置の復元時は復元を優先する)
                    if (wasHistoryRestored === false) {
                        await this.focusRequestedProgram(scroller);
                        if (generation !== this.guideRenderGeneration) return;
                    }

                    // 番組表を矢印キーで操作できるようにフォーカスする
                    const focusTarget = this.getScrollerElement();
                    if (UaUtil.isAndroid() === false && focusTarget !== null) {
                        const el = focusTarget;
                        el.tabIndex = -1; //tabIndex を設定することで forcus() が効くようにする
                        el.focus();
                        el.style.outline = 'none'; // tabIndex 設定時に forcus されると outline が表示されるので削除
                    }
                }
            }

            this.$nextTick(() => {
                if (generation !== this.guideRenderGeneration) return;
                this.isLoading = false;
                this.flushPendingOnAirRefresh();
            });
        });
    }

    /**
     * 生成済みの番組 DOM を描画領域へ流し込む
     * @param waitTime: number 描画開始前の待ち時間 (ms)
     */
    private async renderProgramDoms(waitTime: number = 0): Promise<void> {
        if (!this.$refs.content) {
            return;
        }

        const content = this.$refs.content as HTMLElement;

        // 時刻線要素を退避
        const generation = this.guideRenderGeneration;
        const timeline = content.getElementsByClassName('time-line')[0];

        // 追加する前に前回の子要素を削除
        while (content.firstChild) {
            const firstChild = content.firstChild;
            if (firstChild !== null) {
                content.removeChild(firstChild);
            }
        }

        // 時刻線要素を元に戻す
        if (typeof timeline !== 'undefined') {
            content.appendChild(timeline);
        }

        if (waitTime > 0) {
            await Util.sleep(waitTime);
        }
        if (generation !== this.guideRenderGeneration) return;

        this.setDisplayRange();
        this.updateVisibleProgramDoms();
        this.syncToru();
    }

    /**
     * 番組表の末尾までスクロールしたら次の時間帯を読み込む (無限スクロール)
     */
    public async loadMore(): Promise<void> {
        // 単局表示 (週間番組表) は 8 日分固定なので追加読み込みしない
        if (this.isLoadingMore === true || !this.$refs.programs) {
            return;
        }

        this.isLoadingMore = true;
        const scroller = this.getScrollerElement();
        if (scroller === null) {
            this.isLoadingMore = false;
            return;
        }
        const left = scroller.scrollLeft;
        const top = scroller.scrollTop;

        try {
            const isAppended = await this.guideState.appendGuide(this.createFetchGuideOption());
            if (isAppended === true) {
                this.setDisplayRange();
                this.guideState.createProgramDoms(typeof this.$route.query.channelId !== 'undefined');
                await this.$nextTick();
                await this.renderProgramDoms();
                scroller.scrollLeft = left;
                scroller.scrollTop = top;
                this.setDisplayRange();
                this.updateVisibleProgramDoms();
            }
        } catch (err) {
            // 追加読み込みの失敗は表示中の内容に影響しないため通知しない
            console.error(err);
        }

        this.isLoadingMore = false;
    }

    /**
     * 各種サイズ設定を行う
     */
    private setSizeSetting(): void {
        const sizeValue = this.sizeSetting.getSavedValue();
        this.setCssVariable('--channel-tablet-height', `${sizeValue.tablet.channelHeight}px`);
        this.setCssVariable('--channel-tablet-width', `${sizeValue.tablet.channelWidth}px`);
        this.setCssVariable('--channel-tablet-fontsize', `${sizeValue.tablet.channelFontsize}px`);
        this.setCssVariable('--timescale-tablet-height', `${sizeValue.tablet.timescaleHeight}px`);
        this.setCssVariable('--timescale-tablet-width', `${sizeValue.tablet.timescaleWidth}px`);
        this.setCssVariable('--timescale-tablet-fontsize', `${sizeValue.tablet.timescaleFontsize}px`);
        this.setCssVariable('--program-tablet-fontsize', `${sizeValue.tablet.programFontSize}pt`);

        // タッチ操作とロゴの視認性を確保するため、モバイル局ヘッダーは最低28pxとする
        this.setCssVariable('--channel-mobile-height', `${Math.max(28, sizeValue.mobile.channelHeight)}px`);
        this.setCssVariable('--channel-mobile-width', `${sizeValue.mobile.channelWidth}px`);
        this.setCssVariable('--channel-mobile-fontsize', `${sizeValue.mobile.channelFontsize}px`);
        this.setCssVariable('--timescale-mobile-height', `${sizeValue.mobile.timescaleHeight}px`);
        this.setCssVariable('--timescale-mobile-width', `${sizeValue.mobile.timescaleWidth}px`);
        this.setCssVariable('--timescale-mobile-fontsize', `${sizeValue.mobile.timescaleFontsize}px`);
        this.setCssVariable('--program-mobile-fontsize', `${sizeValue.mobile.programFontSize}pt`);
    }

    /**
     * set css variables
     * @param name
     * @param value
     */
    private setCssVariable(name: string, value: string): void {
        const element = document.querySelector('.app-content.guide');
        if (element === null) {
            return;
        }
        (element as HTMLElement).style.setProperty(name, value);
    }

    /**
     * programBaseWidth, programBaseHeight の更新
     */
    private updateBaseSize(): void {
        this.programBaseWidth = this.getCssVariable('--channel-width');
        this.programBaseHeight = this.getCssVariable('--timescale-height');
    }

    /**
     * get CSS Variables
     * @param name
     * @return number
     */
    private getCssVariable(name: string): number {
        const element = document.querySelector('.app-content.guide');
        if (element === null) {
            return 0;
        }
        const style = window.getComputedStyle(element);

        const result = parseInt(style.getPropertyValue(name).trim().replace('px', ''), 10);

        return isNaN(result) === true ? 0 : result;
    }

    /**
     * FetchGuideOption を生成する
     * @return FetchGuideOption
     */
    private createFetchGuideOption(): FetchGuideOption {
        if (this.settingValue === null) {
            throw new Error('SettingValueIsNull');
        }

        const result: FetchGuideOption = {
            length: this.settingValue.guideLength,
            isHalfWidth: this.settingValue.isHalfWidthDisplayed,
        };

        if (typeof this.$route.query.type !== 'undefined') {
            result.type = this.$route.query.type as any;
        }

        if (typeof this.$route.query.region !== 'undefined') {
            result.region = Util.getRouteString(this.$route.query.region);
        }

        if (typeof this.$route.query.affiliation !== 'undefined') {
            result.affiliation = Util.getRouteString(this.$route.query.affiliation);
        }

        if (typeof this.$route.query.time !== 'undefined') {
            result.time = this.$route.query.time as any;
        }

        if (typeof this.$route.query.channelId !== 'undefined') {
            result.channelId = parseInt(this.$route.query.channelId as any, 10);
        }

        return result;
    }

    /**
     * 番組表のスクローラー要素を返す。
     * 読み込み中や画面の破棄後は ref が undefined または null (Vue は破棄時に null へ戻す) になるため、無いときは null を返す
     * @return HTMLElement | null
     */
    private getScrollerElement(): HTMLElement | null {
        const component = this.$refs.programs as InstanceType<typeof GuideScroller> | null | undefined;

        return (component?.$el as HTMLElement | null | undefined) ?? null;
    }

    /**
     * クエリの programId で指定された番組へスクロールし、目印を付ける。
     * 番組が表示中の番組表に無い (放送波や時間帯が違う) ときは何もしない
     * @param scroller: HTMLElement 番組表のスクローラー
     */
    private async focusRequestedProgram(scroller: HTMLElement): Promise<void> {
        const rawProgramId = Util.getRouteString(this.$route.query.programId);
        if (typeof rawProgramId === 'undefined' || /^\d+$/.test(rawProgramId) === false) {
            return;
        }
        const position = this.guideState.getProgramPosition(parseInt(rawProgramId, 10));
        if (position === null) {
            return;
        }

        // 列は画面の中央へ、時間は上端から少し下げた位置へ置く
        const left = position.left * this.programBaseWidth - (scroller.clientWidth - this.programBaseWidth) / 2;
        const top = position.top * (this.programBaseHeight / 60) - this.programBaseHeight / 4;
        scroller.scrollLeft = Math.max(0, left);
        scroller.scrollTop = Math.max(0, top);
        this.setDisplayRange();
        await this.renderProgramDoms();

        // 同じ番組に何度も目印が付かないよう、付け直す
        position.element.classList.remove('requested-program');
        void position.element.offsetWidth;
        position.element.classList.add('requested-program');
    }

    private setDisplayRange(): void {
        // 読み込み中や画面の破棄後など、スクローラーの DOM が無い間に非同期の処理から呼ばれることがある
        const scroller = this.getScrollerElement();
        if (scroller === null) {
            return;
        }

        const day = guideViewportDay(this.guideState.getStartAt(), scroller.scrollTop, this.programBaseHeight, this.guideState.getTimesLength());
        if (day !== this.viewportDay) this.viewportDay = day;
        this.guideState.setDisplayRange({
            baseWidth: this.programBaseWidth,
            baseHeight: this.programBaseHeight,
            maxWidth: scroller.offsetWidth,
            maxHeight: scroller.offsetHeight,
            offsetWidth: scroller.scrollLeft,
            offsetHeight: scroller.scrollTop,
        });
    }

    /**
     * スクロールに伴う番組DOM更新を1描画フレームに集約する
     */
    private scheduleScrollUpdate(): void {
        if (this.scrollAnimationFrame !== null) return;
        this.scrollAnimationFrame = requestAnimationFrame(() => {
            this.scrollAnimationFrame = null;
            this.setDisplayRange();
            this.updateVisibleProgramDoms();
        });
    }

    /**
     * 可視領域周辺の番組DOMだけを描画領域へ接続する
     */
    private updateVisibleProgramDoms(): void {
        if (!this.$refs.content) return;
        this.guideState.updateVisible(this.$refs.content as HTMLElement);
    }
}

export default Object.assign(toNative(Guide), {
    beforeRouteUpdate(this: Guide, to: Route, from: Route, next: () => void): void {
        this.handleBeforeRouteUpdate(to, from, next);
    },
    beforeRouteLeave(this: Guide, to: Route, from: Route, next: () => void): void {
        this.handleBeforeRouteLeave(to, from, next);
    },
});
</script>

<style lang="sass" scoped>
.app-content
    position: relative
    height: 100%
    &.is-dark
        background-color: #1E1E1E

    .channel-wrap
        width: 100%

    // 初回取得中のスピナー。番組表の領域いっぱいに取って中央へ置く
    .guide-initial-loading
        height: 100%
        min-height: 240px
        width: 100%

    .now-button
        position: absolute
        right: 16px
        bottom: 16px
        z-index: 6
        box-shadow: 0 2px 8px rgba(0, 0, 0, .35)

    .next-days-button
        position: absolute
        left: 16px
        bottom: 16px
        z-index: 6
        max-width: calc(100vw - 32px)

    .child
        position: absolute
        top: var(--channel-height)
        height: calc(100% - var(--channel-height))
        width: 100%

        .program-wrap
            // Vuetify 4 のユーティリティ (.overflow-auto) は @layer 内で定義されており、
            // レイヤ外のこのスコープ付き CSS に必ず負ける。
            // overflow: hidden を書くと番組表がスクロールできなくなるため auto を明示する
            overflow: auto
            width: calc(100% - var(--timescale-width))
</style>

<style lang="sass">
$window-width: 600px

.app-content.guide
    /**
     * タブレット用設定
     */
    --channel-tablet-height: 30px
    --channel-tablet-width: 140px
    --channel-tablet-fontsize: 14px

    --timescale-tablet-height: 180px
    --timescale-tablet-width: 30px
    --timescale-tablet-fontsize: 16px

    --program-tablet-fontsize: 10pt

    /**
     * モバイル用設定
     */
    --channel-mobile-height: 28px
    --channel-mobile-width: 100px
    --channel-mobile-fontsize: 12px

    --timescale-mobile-height: 120px
    --timescale-mobile-width: 20px
    --timescale-mobile-fontsize: 12px

    --program-mobile-fontsize: 7.5pt

    /* tablet */
    @media screen and (min-width: $window-width)
        --channel-height: var(--channel-tablet-height)
        --channel-width: var(--channel-tablet-width)
        --channel-fontsize: var(--channel-tablet-fontsize)
        --timescale-height: var(--timescale-tablet-height)
        --timescale-width: var(--timescale-tablet-width)
        --timescale-fontsize: var(--timescale-tablet-fontsize)
        --program-fontsize: var(--program-tablet-fontsize)

    /* mobile*/
    @media screen and (max-width: $window-width)
        --channel-height: var(--channel-mobile-height)
        --channel-width: var(--channel-mobile-width)
        --channel-fontsize: var(--channel-mobile-fontsize)
        --timescale-height: var(--timescale-mobile-height)
        --timescale-width: var(--timescale-mobile-width)
        --timescale-fontsize: var(--timescale-mobile-fontsize)
        --program-fontsize: var(--program-mobile-fontsize)


    .programs
        position: relative
        .item
            &.has-reminder
                .guide-reminder-icon
                    display: block
            &.has-edcb
                &::after
                    content: ''
                    position: absolute
                    inset: 0
                    z-index: 2
                    border: 2px dashed var(--edcb-reserved-outline, #c00025)
                    pointer-events: none
                .guide-edcb-mark
                    display: block
            position: absolute
            max-width: var(--channel-width)
            min-width: var(--channel-width)
            width: var(--channel-width)
            font-size: var(--program-fontsize)
            position: absolute
            overflow: hidden
            box-sizing: border-box
            margin: 0
            padding: 0
            cursor: pointer
            border: 1px solid #ccc
            color: black

            &.requested-program
                outline: 3px solid rgb(var(--v-theme-primary))
                outline-offset: -3px
                z-index: 3
                animation: requested-program-blink 1.2s ease-in-out 3

            &:focus-visible
                outline: 3px solid rgb(var(--v-theme-primary))
                outline-offset: -3px
                filter: brightness(1.08)
                z-index: 3

            &.hidden
                display: none

            .name
                font-weight: bold
            .source-badge
                display: inline-block
                margin: 1px 3px
                padding: 0 3px
                border-radius: 3px
                background-color: rgba(var(--v-theme-primary), .16)
                color: rgb(var(--v-theme-primary))
                font-size: .72em
                line-height: 1.35
            .guide-reminder-icon
                display: none
                position: absolute
                right: 4px
                top: 2px
                font-size: 14px
                line-height: 1
            .guide-edcb-mark
                display: none
                position: absolute
                right: 2px
                bottom: 2px
                padding: 0 3px
                border-radius: 3px
                background: rgb(var(--v-theme-primary))
                color: #fff
                font-size: 10px
                font-weight: bold
                line-height: 14px
            > div
                pointer-events: none
            &.following
                .name::before
                    content: "追 "
                    color: #ff6f00
                    font-weight: bold
            &.reserve
                border: 4px solid red !important
            &.hide
                background-color: #f8f8f8
                color: #888
            &.conflict
                background-color: #fffd6b
                border: 4px solid red !important
                border-style: dashed !important
            &.skip
                background-color: #aaa
            &.overlap
                text-decoration: line-through
                background-color: #aaa

            .description
                white-space: pre-wrap
            /* トル数: 時刻の行の右端に薄く出し、多い番組だけ色と太字にする。セルの背景色は変えない */
            .toru
                float: right
                padding: 0 3px
                border-radius: 3px
                font-size: 0.9em
                font-weight: normal
                line-height: 1.3
                white-space: nowrap
                font-variant-numeric: tabular-nums
                opacity: 0.7
                .toru-icon
                    margin-right: 2px
                .toru-unit
                    font-size: 0.8em
                /* ジャンルの背景色に埋もれないよう、多い番組は白地に濃い色で出す */
                &.toru-level-many, &.toru-level-so-many, &.toru-level-festival
                    background-color: rgba(255, 255, 255, 0.92)
                    font-weight: bold
                    opacity: 1
                &.toru-level-many
                    color: #9a5b10
                &.toru-level-so-many
                    color: #b83a22
                &.toru-level-festival
                    color: #c2184b

        &.is-dark
            --edcb-reserved-outline: #ff666d
            .item
                border: 1px solid #443737
                color: #f3f3f3
                &.hide
                    background-color: #272121
                    color: #888
                &.conflict
                    background-color: #f6c90e
                &.skip
                    background-color: #717171
                &.overlap
                    background-color: #717171

    @media (hover: hover) and (pointer: fine)
        .programs .item:hover
            filter: brightness(1.06)
            z-index: 2

/**
 * ジャンル別色
 */
.ctg-0
    background-color: #ABE6F6 // NEWS
.ctg-1
    background-color: #F3F8C3 // SPORTS
.ctg-2
    background-color: #AFD3F6 // INFORMATION
.ctg-3
    background-color: #F8C6CB // DRAMA
.ctg-4
    background-color: #D9EFA8 // MUSIC
.ctg-5
    background-color: #EBCCF0 // VARIETY
.ctg-6
    background-color: #FBE0B9 // CINEMA
.ctg-7
    background-color: #FCD1DF // ANIME
.ctg-8
    background-color: #AEB9F9 // DOCUMENTARY
.ctg-9
    background-color: #EAFFD1 // STAGE
.ctg-10
    background-color: #B7E3B8 // HOBBY
.ctg-11
    background-color: #C3F0EC // WELFARE
.ctg-12
    background-color: #FFFFFF // RESERVE1
.ctg-13
    background-color: #FFFFFF // RESERVE2
.ctg-14
    background-color: #FFFFFF // EXPAND
.ctg-15
    background-color: #FFFFFF // ETC
.ctg-empty
    background-color: #FFFFFF // empty

/**
 * ジャンル別色 (ダークテーマ)
 */
.is-dark
    .ctg-0
        background-color: #40b6bd // NEWS
    .ctg-1
        background-color: #97a039 // SPORTS
    .ctg-2
        background-color: #59b1c7 // INFORMATION
    .ctg-3
        background-color: #d88686 // DRAMA
    .ctg-4
        background-color: #7fa534 // MUSIC
    .ctg-5
        background-color: #cf56a1 // VARIETY
    .ctg-6
        background-color: #d85b2a // CINEMA
    .ctg-7
        background-color: #eb8242 // ANIME
    .ctg-8
        background-color: #515585 // DOCUMENTARY
    .ctg-9
        background-color: #83a993 // STAGE
    .ctg-10
        background-color: #2c7873 // HOBBY
    .ctg-11
        background-color: #46b3e6 // WELFARE
    .ctg-12
        background-color: #445165 // RESERVE1
    .ctg-13
        background-color: #445165 // RESERVE2
    .ctg-14
        background-color: #445165 // EXPAND
    .ctg-15
        background-color: #445165 // ETC
    .ctg-empty
        background-color: #445165 // empty

@keyframes requested-program-blink
    0%, 100%
        filter: brightness(1)
    50%
        filter: brightness(1.25)
</style>
