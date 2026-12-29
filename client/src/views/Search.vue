<template>
    <v-main>
        <TitleBar ref="title" :title="isRuleEditor ? (typeof $route.query.rule === 'string' ? 'ルールを編集' : 'ルールを作成') : '検索'"></TitleBar>
        <transition name="page">
            <div ref="appContent" class="app-content pa-3" :inert="isRuleEditor && savingRule ? true : undefined" v-bind:style="{ visibility: isVisible === true ? 'visible' : 'hidden' }" v-if="isShow === true">
                <nav v-if="isRuleEditor" class="rule-editor-nav mx-auto" aria-label="ルールを作成・編集する操作">
                    <v-btn variant="text" prepend-icon="mdi-arrow-left" :disabled="savingRule" @click="cancel">戻る</v-btn>
                    <v-btn v-if="hasRuleSettings" variant="tonal" color="primary" prepend-icon="mdi-tune-variant" @click="scrollToRuleOption">録画設定と保存へ</v-btn>
                    <span v-else class="rule-editor-note">条件を入力して対象番組を確認すると、録画設定と保存に進めます。</span>
                </nav>
                <SearchOptionComponent ref="searchOption" v-if="searchState.searchOption !== null" :rule-editor="isRuleEditor" v-on:search="search" v-on:clear="clear"></SearchOptionComponent>
                <SearchReserves v-if="searchState.isTimeSpecification === true" :reserves="searchState.getRuleReservesResult()"></SearchReserves>
                <SearchResult ref="searchResult" v-if="searchState.isTimeSpecification === false" v-on:ruleOption="scrollToRuleOption"></SearchResult>
                <SearchRuleOption ref="ruleOption" :rule-editor="isRuleEditor" :saving="savingRule"
                    v-on:cancel="cancel" v-on:add="add" v-on:update="update"></SearchRuleOption>
                <v-btn v-if="!isRuleEditor" v-on:click="scrollToTop" icon size="large" class="position-fixed right-0 bottom-0 ma-4" color="pink" aria-label="画面上部へ">
                    <v-icon>mdi-chevron-up</v-icon>
                </v-btn>
                <div class="fab-space"></div>
                <ProgramDialog></ProgramDialog>
            </div>
        </transition>
    </v-main>
</template>

<script lang="ts">
import ProgramDialog from '@/components/guide/ProgramDialog.vue';
import SearchOptionComponent from '@/components/search/SearchOption.vue';
import SearchReserves from '@/components/search/SearchReserves.vue';
import SearchResult from '@/components/search/SearchResult.vue';
import SearchRuleOption from '@/components/search/SearchRuleOption.vue';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import container from '@/model/ModelContainer';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import ISearchState, { EncodedOption, QuerySearchOption, ReserveOption, SaveOption, SearchOption, TimeReserveOption } from '@/model/state/search/ISearchState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { ISettingStorageModel, ISettingValue } from '@/model/storage/setting/ISettingStorageModel';
import { IToruDisplaySettingStorageModel } from '@/model/storage/toru/IToruDisplaySettingStorageModel';
import { TORU_DISPLAY_SETTING_CHANGE_EVENT } from '@/util/ToruDisplayTypes';
import Util from '@/util/Util';
import { hasRuleEditorBack, hasUnsavedRuleChanges, isRuleEditorQuery, ruleDraftKey } from '@/util/RuleEditorPresentation';
import { cloneDeep } from 'lodash';
import type { ComponentPublicInstance } from 'vue';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import type { RouteLocationNormalized as Route } from 'vue-router';
import * as apid from '../../../api';

interface PageInfo {
    isTimeSpecification: boolean;
    searchOption: SearchOption | null;
    timeReserveOption: TimeReserveOption | null;
    reserveOption: ReserveOption | null;
    saveOption: SaveOption | null;
    encodeOption: EncodedOption | null;
    isSearched: boolean;
    genreSelect: number;
}


@Component({
    components: {
        TitleBar,
        SearchOptionComponent,
        SearchResult,
        SearchReserves,
        SearchRuleOption,
        ProgramDialog,
    },
})
class Search extends Vue {
    public isShow: boolean = false;
    public isVisible: boolean = false;
    // 画面の世代: URL 変更と破棄ごとに進め、古い画面の非同期処理・表示・通知・画面遷移を止める
    private viewGeneration: number = 0;
    public savingRule = false;
    private originalRuleDraft: string | null = null;

    get isRuleEditor(): boolean {
        return isRuleEditorQuery(this.$route.query);
    }

    get hasRuleSettings(): boolean {
        return this.searchState.getSearchResult() !== null || this.searchState.isTimeSpecification;
    }

    private captureRuleDraft(): string {
        const s = this.searchState;
        return ruleDraftKey([s.isTimeSpecification, s.searchOption, s.timeReserveOption, s.reserveOption, s.saveOption, s.encodeOption]);
    }

    private hasDirtyRule(): boolean {
        return this.isRuleEditor && hasUnsavedRuleChanges(this.originalRuleDraft, this.captureRuleDraft());
    }

    public onBeforeUnload(event: BeforeUnloadEvent): void {
        if (this.savingRule || this.hasDirtyRule()) {
            event.preventDefault();
            event.returnValue = '';
        }
    }

    public searchState: ISearchState = container.get<ISearchState>('ISearchState');
    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private toruDisplaySetting = container.get<IToruDisplaySettingStorageModel>('IToruDisplaySettingStorageModel');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    // socket.io の通知はメソッドで受ける (クラスフィールドのコールバックだと this が Vue インスタンスにならず、画面へ反映されない)
    public onUpdateStatus(): void {
        this.updateSocketIoState();
    }

    public created(): void {
        // socket.io イベント
        this.socketIoModel.onUpdateState(this.onUpdateStatus);
        window.addEventListener('beforeunload', this.onBeforeUnload);
        window.addEventListener(TORU_DISPLAY_SETTING_CHANGE_EVENT, this.onToruDisplaySettingChanged);
        window.addEventListener('storage', this.onToruDisplaySettingStorageChange);
    }

    public beforeUnmount(): void {
        // socket.io イベント
        this.socketIoModel.offUpdateState(this.onUpdateStatus);
        // 破棄後に残っている非同期処理・nextTick が画面に反映されないよう世代を進める
        this.viewGeneration++;
        window.removeEventListener('beforeunload', this.onBeforeUnload);
        window.removeEventListener(TORU_DISPLAY_SETTING_CHANGE_EVENT, this.onToruDisplaySettingChanged);
        window.removeEventListener('storage', this.onToruDisplaySettingStorageChange);

        this.isShow = false;
    }

    public onToruDisplaySettingChanged(): void {
        if (!this.isRuleEditor && this.searchState.toruSort !== 'none' && this.searchState.getSearchResult() !== null) {
            void this.search(false);
        }
    }

    public onToruDisplaySettingStorageChange(event: StorageEvent): void {
        if (event.key === this.toruDisplaySetting.getStorageKey()) this.onToruDisplaySettingChanged();
    }

    /**
     * 開始時の世代がまだ現在の画面のものかを返す
     * @param generation: number 処理開始時の viewGeneration
     */
    private isCurrentView(generation: number): boolean {
        return generation === this.viewGeneration;
    }

    public async search(needsScroll: boolean = true): Promise<void> {
        const generation = this.viewGeneration;
        this.searchState.prepSearch();
        this.clearPeriodState();

        // 検索
        try {
            await this.searchState.fetchSearchResult();
        } catch (err) {
            console.error(err);
            // 古い画面の失敗は通知しない
            if (this.isCurrentView(generation) === true) {
                this.snackbarState.open({
                    color: 'error',
                    text: '検索に失敗',
                });
            }

            return;
        }

        // 検索後にスクロール (await 中に画面が変わっていれば行わない)
        if (needsScroll === true && this.isCurrentView(generation) === true) {
            this.$nextTick(() => {
                if (this.isCurrentView(generation) === false) {
                    return;
                }
                this.scrollToElementHead(this.$refs.searchResult as ComponentPublicInstance);
            });
        }
    }

    /**
     * 指定した Vue の先頭までスクロールする
     * @param vue: Vue | undefined
     * @param offset: number default = 0
     */
    private scrollToElementHead(vue: ComponentPublicInstance | undefined, offset: number = 0): void {
        if (typeof vue === 'undefined') {
            this.snackbarState.open({
                color: 'error',
                text: 'スクロールに失敗',
            });

            return;
        }

        window.scrollTo({
            top: vue.$el.getBoundingClientRect().top + window.pageYOffset - this.getTitleHeight() - offset,
            behavior: 'smooth',
        });
    }

    /**
     * Title の高さを取得する
     */
    private getTitleHeight(): number {
        if (!this.$refs.title) {
            throw new Error('TitleElementIsUndefined');
        }

        return ((this.$refs.title as ComponentPublicInstance).$el as HTMLElement).clientHeight;
    }

    private clearPeriodState(): void {
        this.searchState.isShowPeriod = false;
        // 世代に関係なく必ず戻す (isShowPeriod は画面をまたいで残る共有フラグのため、戻し損ねると期間入力が消えたままになる)
        this.$nextTick(() => {
            this.searchState.isShowPeriod = true;
        });
    }

    public clear(): void {
        this.searchState.clear();
        this.clearPeriodState();
    }

    public cancel(): void {
        if (this.savingRule) return;
        this.leaveEditor();
    }

    private leaveEditor(): void {
        if (!this.isRuleEditor || hasRuleEditorBack(window.history.state?.back)) this.$router.back();
        else void this.$router.replace({ path: '/rule' });
    }

    public async add(): Promise<void> { await this.saveRule(false); }
    public async update(): Promise<void> { await this.saveRule(true); }

    private async saveRule(update: boolean): Promise<void> {
        if (this.savingRule) return;
        const generation = this.viewGeneration;
        this.savingRule = true;
        const verb = update ? '更新' : '追加';
        const submitted = this.isRuleEditor ? this.captureRuleDraft() : null;
        try {
            if (update) await this.searchState.updateRule();
            else await this.searchState.addRule();
            this.snackbarState.open({ color: 'success', text: `ルール${verb}に成功` });
            await Util.sleep(1000);
            // A successful save is not an unsaved exit. The caller has not changed routes yet.
            // 保存中に別の画面へ移った場合 (同じ URL へ戻った場合も含む) は、その画面から戻らない
            if (this.isCurrentView(generation) === false) {
                this.savingRule = false;
                return;
            }
            this.originalRuleDraft = submitted;
            this.savingRule = false;
            // If anything changed during the request, do not silently discard it.
            if (!this.hasDirtyRule()) this.leaveEditor();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: `ルール${verb}に失敗` });
        } finally {
            this.savingRule = false;
        }
    }

    public scrollToTop(): void {
        (window as any).scrollTo({
            top,
            behavior: 'smooth',
        });
    }

    public scrollToRuleOption(): void {
        this.scrollToElementHead(this.$refs.ruleOption as ComponentPublicInstance, 4);
    }

    /**
     * socket.io による状態更新通知時呼ばれる
     */
    private async updateSocketIoState(): Promise<void> {
        const generation = this.viewGeneration;
        if (this.searchState.isTimeSpecification === false) {
            // 検索情報更新
            await this.searchState.fetchSearchResult().catch(err => {
                if (this.isCurrentView(generation) === false) {
                    return;
                }
                this.snackbarState.open({
                    color: 'error',
                    text: '検索情報更新に失敗',
                });
            });
        } else if (this.searchState.isEditingRule() === true) {
            // 時刻予約ルールの予約情報更新
            await this.searchState.fetchRuleReserves().catch(err => {
                if (this.isCurrentView(generation) === false) {
                    return;
                }
                this.snackbarState.open({
                    color: 'error',
                    text: '予約情報更新に失敗',
                });
            });
        }
    }

    /**
     * ページ更新時に呼ばれる
     */
    public handleBeforeRouteUpdate(to: Route, from: Route, next: (allow?: false) => void): void {
        if (this.savingRule || (this.hasDirtyRule() && !window.confirm('ルールに未保存の変更があります。変更を破棄して移動しますか？'))) {
            next(false);
            return;
        }
        this.savePageInfo();
        next();
    }

    /**
     * ページ離脱時に呼ばれる
     */
    public handleBeforeRouteLeave(to: Route, from: Route, next: (allow?: false) => void): void {
        if (this.savingRule || (this.hasDirtyRule() && !window.confirm('ルールに未保存の変更があります。変更を破棄して移動しますか？'))) {
            next(false);
            return;
        }
        this.savePageInfo();
        next();
    }

    /**
     * ページ情報を保存する
     */
    private savePageInfo(): void {
        // ルール編集の場合は何も保存しない
        if (this.searchState.isEditingRule() === true) {
            return;
        }

        // 検索 or 時刻ルール新規作成
        try {
            const pageInfo: PageInfo = {
                isTimeSpecification: this.searchState.isTimeSpecification,
                searchOption: cloneDeep(this.searchState.searchOption),
                timeReserveOption: cloneDeep(this.searchState.timeReserveOption),
                reserveOption: cloneDeep(this.searchState.reserveOption),
                saveOption: cloneDeep(this.searchState.saveOption),
                encodeOption: cloneDeep(this.searchState.encodeOption),
                isSearched: this.searchState.isTimeSpecification !== true && this.searchState.getSearchResult() !== null,
                genreSelect: this.searchState.genreSelect,
            };
            this.scrollState.saveScrollData(pageInfo);
        } catch (err) {
            console.error(err);
        }
    }

    @Watch('$route', { immediate: true, deep: true })
    public onUrlChange(): void {
        this.originalRuleDraft = null;
        this.searchState.clear();
        this.isVisible = false;
        this.isShow = false;

        const generation = ++this.viewGeneration;

        this.$nextTick(async () => {
            // 描画待ちの間に画面が変わった (別 URL へ移った / 破棄された) 場合は何もしない
            if (this.isCurrentView(generation) === false) {
                return;
            }

            let ruleId: apid.RuleId | null = null;
            let isQuerySearch: boolean = false;

            this.isShow = true;

            // init
            try {
                if (typeof this.$route.query.rule !== 'undefined' && this.$route.query.rule !== null) {
                    // ルール編集の場合
                    ruleId = parseInt(this.$route.query.rule as string, 10);

                    await this.searchState.init(ruleId);
                    // 読み込み中に別の画面へ移った場合、古い画面の後続処理を行わない
                    if (this.isCurrentView(generation) === false) {
                        return;
                    }
                } else {
                    await this.searchState.init();
                    if (this.isCurrentView(generation) === false) {
                        return;
                    }

                    // query による検索であれば値をセットする
                    const queryOption: QuerySearchOption = {};
                    if (typeof this.$route.query.keyword === 'string') {
                        queryOption.keyword = this.$route.query.keyword;
                    }
                    if (typeof this.$route.query.channelId === 'string') {
                        queryOption.channelId = parseInt(this.$route.query.channelId, 10);
                    }
                    if (typeof this.$route.query.genre === 'string') {
                        queryOption.genre = parseInt(this.$route.query.genre, 10);
                    }
                    if (typeof this.$route.query.subGenre === 'string') {
                        queryOption.subGenre = parseInt(this.$route.query.subGenre, 10);
                    }

                    if (Object.keys(queryOption).length > 0) {
                        this.searchState.setQueryOption(queryOption);
                        isQuerySearch = true;
                    }
                }
            } catch (err) {
                console.error(err);
                if (this.isCurrentView(generation) === true) {
                    this.snackbarState.open({
                        color: 'error',
                        text: '初期化失敗',
                    });
                }
            }

            // init 失敗後も、画面が変わっていれば後続処理を行わない
            if (this.isCurrentView(generation) === false) {
                return;
            }

            // ページ情報の復元が必要か?
            if (this.scrollState.isNeedRestoreHistory === true) {
                if (ruleId !== null) {
                    // 履歴ページかつルール編集
                    if (this.searchState.isTimeSpecification === true) {
                        // 時刻ルール
                        await this.searchState.fetchRuleReserves().catch(err => {
                            console.error(err);
                            if (this.isCurrentView(generation) === true) {
                                this.snackbarState.open({
                                    color: 'error',
                                    text: '予約情報取得に失敗',
                                });
                            }
                        });
                    } else {
                        // EPGルール
                        await this.search(false).catch(err => {
                            console.error(err);
                        });
                    }
                } else {
                    // ページ情報復元
                    // 履歴位置に残っているのが他の画面のデータ (検索条件を持たない) の場合は復元しない。
                    // そのまま代入すると init() で作った検索条件が undefined で上書きされ、フォームが描画されなくなる
                    const pageInfo = this.scrollState.getScrollData<PageInfo>();
                    if (pageInfo !== null && typeof pageInfo.isTimeSpecification === 'boolean' && typeof pageInfo.searchOption !== 'undefined') {
                        this.searchState.isTimeSpecification = pageInfo.isTimeSpecification;
                        this.searchState.searchOption = cloneDeep(pageInfo.searchOption);
                        this.searchState.timeReserveOption = cloneDeep(pageInfo.timeReserveOption);
                        this.searchState.reserveOption = cloneDeep(pageInfo.reserveOption);
                        this.searchState.saveOption = cloneDeep(pageInfo.saveOption);
                        this.searchState.encodeOption = cloneDeep(pageInfo.encodeOption);
                        this.searchState.genreSelect = pageInfo.genreSelect;

                        if (pageInfo.isSearched === true) {
                            await this.search(false).catch(err => {
                                console.error(err);
                            });
                        }
                    }
                }
            } else {
                // 新規ページかつルール編集
                if (ruleId !== null) {
                    if (this.searchState.isTimeSpecification === true) {
                        // 時刻ルール
                        await this.searchState.fetchRuleReserves().catch(err => {
                            console.error(err);
                            if (this.isCurrentView(generation) === true) {
                                this.snackbarState.open({
                                    color: 'error',
                                    text: '予約情報取得に失敗',
                                });
                            }
                        });
                    } else {
                        // EPGルール
                        await this.search(this.setting.getSavedValue().isEnableAutoScrollWhenEditingRule).catch(err => {
                            console.error(err);
                        });
                    }
                } else if (isQuerySearch) {
                    // query 検索
                    await this.search(true).catch(err => {
                        console.error(err);
                    });
                }
            }

            // 検索・予約情報の読み込み後に画面が変わっていた場合は、表示・スクロール・完了通知を行わない
            if (this.isCurrentView(generation) === false) {
                return;
            }

            // Genre の表示が更新されないので cloneDeep で描画を更新させる
            this.$nextTick(() => {
                if (this.isCurrentView(generation) === false) {
                    return;
                }
                if (this.searchState.searchOption === null || typeof this.searchState.searchOption.genres === 'undefined') {
                    return;
                }

                this.searchState.searchOption.genres = cloneDeep(this.searchState.searchOption.genres);
            });

            // 初期化が完了してから描画させる
            if (this.isRuleEditor) this.originalRuleDraft = this.captureRuleDraft();
            this.isVisible = true;

            // データ取得完了を通知
            this.$nextTick(async () => {
                if (this.isCurrentView(generation) === false) {
                    return;
                }
                await this.scrollState.emitDoneGetData();
            });
        });
    }
}

export default Object.assign(toNative(Search), {
    beforeRouteUpdate(this: Search, to: Route, from: Route, next: (allow?: false) => void): void {
            this.handleBeforeRouteUpdate(to, from, next);
        },
    beforeRouteLeave(this: Search, to: Route, from: Route, next: (allow?: false) => void): void {
            this.handleBeforeRouteLeave(to, from, next);
        },
});
</script>

<style lang="sass" scoped>
.app-content
    @media screen and (max-width: 940px)
        .fab-space
            width: 100%
            height: 80px
</style>

<style lang="sass" scoped>
.rule-editor-nav
    display: flex
    flex-wrap: wrap
    align-items: center
    gap: 6px
    max-width: 800px
    padding: 4px 0

    .v-btn
        min-height: 44px

.rule-editor-note
    flex: 1 1 220px
    font-size: .875rem
    color: rgba(var(--v-theme-on-surface), .82)
</style>
