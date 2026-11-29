<template>
    <WatchLayout v-bind:panelTitle="displayTitle">
        <template v-slot:topBar>
            <WatchTopBar v-bind:programName="displayTitle"></WatchTopBar>
        </template>
        <div class="external-body">
            <v-alert v-if="errorText !== null" type="error" variant="tonal" density="comfortable" class="external-message">
                {{ errorText }}
            </v-alert>
            <v-progress-linear v-else-if="isChecking === true" indeterminate class="external-message"></v-progress-linear>
            <v-alert v-if="unconfirmedNotice !== null && errorText === null" type="warning" variant="tonal" density="compact" class="external-message">
                {{ unconfirmedNotice }}
            </v-alert>
            <VideoContainer
                v-if="videoParam !== null"
                v-bind:key="videoKey"
                v-bind:programName="displayTitle"
                v-bind:hasNextEpisode="false"
                ref="videoContainer"
                v-bind:videoParam="videoParam"
            ></VideoContainer>
        </div>
        <template v-slot:panel>
            <WatchSidePanel v-bind:tabs="panelTabs">
                <template v-slot:program>
                    <div class="external-info">
                        <div class="text-subtitle-1 info-title">{{ displayTitle }}</div>
                        <dl class="text-body-2 info-list">
                            <dt>再生元</dt>
                            <dd>DLNA 機器 (外部録画)</dd>
                            <dt>画質</dt>
                            <dd>{{ resourceLabel }}</dd>
                            <dt>再読み込み</dt>
                            <dd>先頭から再生し直します。再生位置は復元できません</dd>
                        </dl>
                        <div class="text-subtitle-2 mt-3 mb-1">この視聴画面で使えない機能</div>
                        <ul class="disabled-list text-body-2">
                            <li v-for="feature in disabledFeatures" v-bind:key="feature.feature">
                                <span class="font-weight-medium">{{ feature.feature }}</span>: {{ feature.reason }}
                            </li>
                        </ul>
                    </div>
                </template>
            </WatchSidePanel>
        </template>
    </WatchLayout>
</template>

<script lang="ts">
import VideoContainer from '@/components/video/VideoContainer.vue';
import type { ExternalDlnaParam } from '@/components/video/ViedoParam';
import WatchLayout from '@/components/watch/WatchLayout.vue';
import WatchSidePanel from '@/components/watch/WatchSidePanel.vue';
import WatchTopBar from '@/components/watch/WatchTopBar.vue';
import IDlnaApiModel from '@/model/api/dlna/IDlnaApiModel';
import container from '@/model/ModelContainer';
import { WatchSidePanelTab } from '@/model/storage/setting/ISettingStorageModel';
import { describeDlnaResource } from '@/util/DlnaItemUtil';
import type { DlnaPlaybackView } from '@/util/DlnaPlaybackUtil';
import {
    buildDlnaStreamPath,
    describeDlnaStreamFailure,
    getPlaybackAvailability,
    playbackResourceToSummary,
} from '@/util/DlnaPlaybackUtil';
import type { ExternalDlnaDisabledFeature, ExternalDlnaTarget } from '@/util/ExternalDlnaParamUtil';
import { buildExternalDlnaParam, getExternalDlnaDisabledFeatures, parseExternalDlnaQuery } from '@/util/ExternalDlnaParamUtil';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';

/**
 * 外部機器 (DLNA) の録画を再生する視聴画面 (/dlna/watch?deviceId=&itemId=&resource=&title=)。
 * 通常録画の視聴画面と違い、視聴履歴・再生位置・実況・SNS・データ放送は使わない (ExternalDlnaParamUtil を参照)。
 */
@Component({
    components: {
        VideoContainer,
        WatchLayout,
        WatchSidePanel,
        WatchTopBar,
    },
})
class WatchExternalDlna extends Vue {
    public target: ExternalDlnaTarget | null = null;
    public videoParam: ExternalDlnaParam | null = null;
    public playback: DlnaPlaybackView | null = null;
    public errorText: string | null = null;
    public isChecking: boolean = false;
    public videoKey: number = 0;
    public panelTabs: WatchSidePanelTab[] = ['program'];
    public disabledFeatures: ExternalDlnaDisabledFeature[] = getExternalDlnaDisabledFeatures();

    private dlnaApiModel: IDlnaApiModel = container.get<IDlnaApiModel>('IDlnaApiModel');
    /** 古い確認結果で新しい表示を上書きしないための連番 */
    private loadSeq: number = 0;

    get displayTitle(): string {
        return this.target?.title ?? '外部録画';
    }

    /** 選んでいる画質の表示名 (再生候補に無ければ番号だけ) */
    get resourceLabel(): string {
        if (this.target === null) {
            return '—';
        }
        const resource = this.playback?.resources.find(candidate => candidate.index === this.target?.resource);

        return resource === undefined ? `${this.target.resource}` : describeDlnaResource(playbackResourceToSummary(resource));
    }

    /** 対応状況が未確認のときだけ出す注意 (再生は試せるが成功は保証されない) */
    get unconfirmedNotice(): string | null {
        return this.playback !== null && this.playback.status === 'unconfirmed' ? this.playback.message : null;
    }

    @Watch('$route', { immediate: true, deep: true })
    public async onRouteChanged(): Promise<void> {
        await this.load();
    }

    /**
     * 再生可否を確認し、配信 URL の先頭だけを試してから映像を組み立てる。
     * 失敗時は理由を表示し、映像コンポーネントは作らない
     */
    public async load(): Promise<void> {
        const seq = ++this.loadSeq;
        this.videoParam = null;
        this.playback = null;
        this.errorText = null;
        const target = parseExternalDlnaQuery(this.$route.query as Record<string, unknown>);
        this.target = target;
        if (target === null) {
            this.errorText = '再生する録画の指定が正しくありません';
            return;
        }

        this.isChecking = true;
        try {
            const view = getPlaybackAvailability(await this.dlnaApiModel.getPlaybackAvailability(target.deviceId, target.itemId));
            if (seq !== this.loadSeq) return;
            this.playback = view;
            if (view.canPlay === false) {
                this.errorText = view.detail === null ? view.message : `${view.message} (${view.detail})`;
                return;
            }
            if (view.resources.some(resource => resource.index === target.resource) === false) {
                this.errorText = '指定された画質は、この録画の再生候補にありません。録画の詳細から選び直してください';
                return;
            }

            const src = buildDlnaStreamPath(target.deviceId, target.itemId, target.resource);
            const status = await this.probeStream(src);
            if (seq !== this.loadSeq) return;
            if (status !== null) {
                this.errorText = describeDlnaStreamFailure(status);
                return;
            }

            this.videoParam = buildExternalDlnaParam(target, src);
            this.videoKey++;
        } catch (err) {
            console.error(err);
            if (seq === this.loadSeq) {
                this.errorText = '再生可否の確認に失敗しました。機器の状態を確認してください';
            }
        } finally {
            if (seq === this.loadSeq) this.isChecking = false;
        }
    }

    /**
     * 配信 URL へ GET して応答の状態だけを見る。本文は読まずに打ち切る (機器から全体を取り込まないため)。
     * @param src: string 配信 URL (相対)
     * @return number | null 成功なら null、失敗なら HTTP ステータス
     */
    private async probeStream(src: string): Promise<number | null> {
        const controller = new AbortController();
        const response = await fetch(src, { method: 'GET', cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
        controller.abort();

        return response.ok === true ? null : response.status;
    }
}

export default toNative(WatchExternalDlna);
</script>

<style lang="sass" scoped>
.external-body
    display: flex
    flex-direction: column
    min-width: 0

.external-message
    margin: 8px

.info-title
    white-space: normal
    overflow-wrap: anywhere

.info-list
    display: grid
    grid-template-columns: minmax(72px, auto) 1fr
    row-gap: 6px
    column-gap: 12px

    dt
        color: rgba(var(--v-theme-on-surface), 0.7)
    dd
        margin: 0
        overflow-wrap: anywhere

.disabled-list
    padding-left: 18px
    li
        margin-bottom: 6px
        overflow-wrap: anywhere
</style>
