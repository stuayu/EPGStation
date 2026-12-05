<template>
    <WatchLayout panelTitle="外部録画">
        <template v-slot:topBar>
            <WatchTopBar channelName="外部録画" v-bind:programName="displayTitle"></WatchTopBar>
        </template>
        <!-- 録画の視聴画面と同じく、映像をそのまま置く。確認中・エラーは同じ 16:9 の枠の中に出し、画面の構成を動かさない -->
        <VideoContainer
            v-if="videoParam !== null"
            v-bind:key="videoKey"
            v-bind:programName="displayTitle"
            v-bind:hasNextEpisode="false"
            ref="videoContainer"
            v-bind:videoParam="videoParam"
        ></VideoContainer>
        <div v-else class="external-state" role="status">
            <v-alert v-if="errorText !== null" type="error" variant="tonal" density="comfortable" class="external-message">
                {{ errorText }}
            </v-alert>
            <v-progress-circular v-else-if="isChecking === true" indeterminate color="white"></v-progress-circular>
        </div>
        <template v-slot:panel>
            <WatchSidePanel v-bind:tabs="panelTabs">
                <template v-slot:program>
                    <WatchPanelProgram v-bind:info="programInfo">
                        <template v-slot:actions>
                            <div v-if="unconfirmedNotice !== null && errorText === null" class="text-caption external-note external-warning">
                                {{ unconfirmedNotice }}
                            </div>
                            <div v-if="videoParam !== null && services.length >= 2" class="playback-service mt-3">
                                <v-select
                                    v-model="serviceId"
                                    label="サービス"
                                    density="compact"
                                    variant="outlined"
                                    hide-details="auto"
                                    v-bind:items="serviceItems"
                                    item-title="title"
                                    item-value="value"
                                    hint="全サービスで録画された番組です。再生するサービスを選べます (既定は最も大きい映像で、ワンセグは避けます)"
                                    persistent-hint
                                ></v-select>
                            </div>
                            <div v-if="videoParam !== null" class="playback-mode mt-3">
                                <v-select
                                    v-model="playMode"
                                    label="再生方式"
                                    density="compact"
                                    variant="outlined"
                                    hide-details="auto"
                                    v-bind:items="modeItems"
                                    item-title="title"
                                    item-value="value"
                                    v-bind:hint="modeHint"
                                    persistent-hint
                                ></v-select>
                                <v-select
                                    v-if="playMode !== 'direct'"
                                    v-model="profileId"
                                    class="mt-3"
                                    label="画質"
                                    density="compact"
                                    variant="outlined"
                                    hide-details="auto"
                                    v-bind:items="compressionProfiles"
                                    item-title="name"
                                    item-value="id"
                                ></v-select>
                            </div>
                            <div v-if="canStartAtPosition === true" class="start-position mt-3">
                                <div class="start-position-row">
                                    <v-text-field
                                        v-model="startPositionText"
                                        label="開始位置"
                                        placeholder="例: 12:30"
                                        density="compact"
                                        hide-details="auto"
                                        variant="outlined"
                                        inputmode="numeric"
                                        v-bind:error-messages="startPositionError === null ? [] : [startPositionError]"
                                        v-bind:hint="`録画の長さ ${durationText}`"
                                        persistent-hint
                                        v-on:keydown.enter="startAtPosition"
                                    ></v-text-field>
                                    <v-btn color="primary" variant="tonal" v-on:click="startAtPosition">再生</v-btn>
                                </div>
                            </div>
                            <div v-else-if="startPositionUnavailableReason !== null" class="text-caption mt-3 external-note">
                                {{ startPositionUnavailableReason }}
                            </div>
                            <div v-if="videoParam !== null" class="text-caption mt-2 external-note">{{ reloadNote }}</div>
                            <details class="external-limits mt-3">
                                <summary class="text-caption">この画面で使えない機能</summary>
                                <ul class="text-caption">
                                    <li v-for="feature in disabledFeatures" v-bind:key="feature.feature">
                                        <span class="font-weight-medium">{{ feature.feature }}</span>: {{ feature.reason }}
                                    </li>
                                </ul>
                            </details>
                        </template>
                    </WatchPanelProgram>
                </template>
            </WatchSidePanel>
        </template>
    </WatchLayout>
</template>

<script lang="ts">
import VideoContainer from '@/components/video/VideoContainer.vue';
import type { ExternalDlnaParam } from '@/components/video/ViedoParam';
import type { DlnaPlaybackResourceInfo } from '@/model/api/dlna/DlnaTypes';
import WatchLayout from '@/components/watch/WatchLayout.vue';
import WatchPanelProgram from '@/components/watch/WatchPanelProgram.vue';
import type { WatchProgramInfo } from '@/components/watch/WatchPanelProgram.vue';
import WatchSidePanel from '@/components/watch/WatchSidePanel.vue';
import WatchTopBar from '@/components/watch/WatchTopBar.vue';
import IDlnaApiModel from '@/model/api/dlna/IDlnaApiModel';
import container from '@/model/ModelContainer';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import { WatchSidePanelTab } from '@/model/storage/setting/ISettingStorageModel';
import { describeDlnaResource } from '@/util/DlnaItemUtil';
import type { DlnaPlaybackView } from '@/util/DlnaPlaybackUtil';
import {
    buildDlnaServerStreamPath,
    buildDlnaStreamPath,
    canStartAtPosition,
    formatStartPosition,
    getDefaultPlaybackResource,
    getPlaybackAvailability,
    getServerCompressionProfiles,
    parseStartPosition,
    playbackResourceToSummary,
} from '@/util/DlnaPlaybackUtil';
import type { ExternalDlnaDisabledFeature, ExternalDlnaTarget } from '@/util/ExternalDlnaParamUtil';
import { buildExternalDlnaParam, getExternalDlnaDisabledFeatures, getExternalDlnaWebPlaybackType, parseExternalDlnaQuery } from '@/util/ExternalDlnaParamUtil';
import type { ExternalService } from '../../../src/util/ExternalServiceUtil';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';

/**
 * 外部機器 (DLNA) の録画を再生する視聴画面 (/dlna/watch?deviceId=&itemId=&resource=&title=)。
 * 通常録画の視聴画面と違い、視聴履歴・再生位置・実況・SNS・データ放送は使わない (ExternalDlnaParamUtil を参照)。
 */
@Component({
    components: {
        VideoContainer,
        WatchLayout,
        WatchPanelProgram,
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
    /** 開始位置の入力欄 (mm:ss など) */
    public startPositionText: string = '';
    public startPositionError: string | null = null;
    /**
     * 再生方式。direct は機器のデータをそのまま再生する (MPEG-2 は端末側で変換)。
     * m2tsll は外出先などのため、サーバーで圧縮してから配信する (画質は録画と同じ配信設定から選ぶ)
     */
    public playMode: 'direct' | 'm2tsll' | 'hls' = 'direct';
    public profileId: string | null = null;
    /** 全サービスの録画に含まれるサービス (2 件以上のときだけ選べる)。調べられなければ空 */
    public services: ExternalService[] = [];
    /** 再生するサービス。全サービスの録画でなければ null (機器のデータをそのまま使う) */
    public serviceId: number | null = null;

    private dlnaApiModel: IDlnaApiModel = container.get<IDlnaApiModel>('IDlnaApiModel');
    private serverConfigModel: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');
    /** 古い確認結果で新しい表示を上書きしないための連番 */
    private loadSeq: number = 0;

    /** サーバーで圧縮して再生するときの画質の選択肢 (録画 (元 TS) と同じ配信設定の M2TS-LL) */
    get compressionProfiles(): { id: string; name: string }[] {
        return getServerCompressionProfiles(
            this.serverConfigModel.getConfig()?.streamProfiles?.recorded?.ts,
            this.playMode === 'hls' ? 'hls' : 'm2tsll',
        );
    }

    private hasProfiles(container: 'm2tsll' | 'hls'): boolean {
        return getServerCompressionProfiles(this.serverConfigModel.getConfig()?.streamProfiles?.recorded?.ts, container).length > 0;
    }

    /** 再生方式の選択肢。サーバーに圧縮の設定が無いときは、圧縮は選べない */
    get modeItems(): { title: string; value: 'direct' | 'm2tsll' | 'hls'; props?: { disabled: boolean } }[] {
        return [
            { title: 'そのまま再生 (端末で変換)', value: 'direct' },
            {
                title: 'サーバーで圧縮して再生 (M2TS-LL)',
                value: 'm2tsll',
                props: { disabled: this.hasProfiles('m2tsll') === false },
            },
            {
                title: 'サーバーで圧縮して再生 (HLS)',
                value: 'hls',
                props: { disabled: this.hasProfiles('hls') === false },
            },
        ];
    }

    get modeHint(): string {
        if (this.playMode === 'direct') {
            return '機器のデータをそのまま再生します。通信量が多いため、外出先ではサーバーで圧縮する方式を選んでください';
        }

        const kind = this.playMode === 'hls' ? 'HLS は回線の変動に強く、' : 'M2TS-LL は遅延が小さく、';

        return `サーバーで画質を下げてから配信します。${kind}通信量を抑えられます。サーバーの負荷が増え、保護録画は復号したデータを保存せずにその場で変換します`;
    }

    /** 方式を変えて画質も変わるときに、画質の変更で二重に作り直さないための印 */
    private changingMode = false;

    /** サービスの選択肢。サービス名が無ければ番号で示し、ワンセグ・音声のみは印を付ける */
    get serviceItems(): { title: string; value: number }[] {
        return this.services.map(service => {
            const label = service.name !== '' ? service.name : `サービス ${service.serviceId}`;
            const kind = service.kind === 'oneseg' ? ' (ワンセグ)' : service.kind === 'audio' ? ' (音声のみ)' : '';
            const size = service.video === null || service.video.width <= 0 ? '' : ` ${service.video.width}x${service.video.height}`;

            return { title: `${label}${kind}${size}`, value: service.serviceId };
        });
    }

    @Watch('serviceId')
    public onServiceChanged(): void {
        this.rebuildVideo();
    }

    @Watch('playMode')
    public onPlayModeChanged(): void {
        this.changingMode = true;
        void this.$nextTick(() => {
            this.changingMode = false;
        });
        if (this.playMode !== 'direct') {
            // 方式が変わると選べる画質も変わる。今の画質がその方式に無ければ、先頭を選ぶ
            if (this.compressionProfiles.some(profile => profile.id === this.profileId) === false) {
                this.profileId = this.compressionProfiles[0]?.id ?? null;
            }
        }
        this.rebuildVideo();
    }

    @Watch('profileId')
    public onProfileChanged(): void {
        if (this.changingMode === true) return;
        if (this.playMode !== 'direct') this.rebuildVideo();
    }

    /** 方式・画質を変えたとき、今の開始位置から作り直す */
    private rebuildVideo(): void {
        const resource = this.selectedResource;
        if (this.target === null || resource === null || this.videoParam === null) {
            return;
        }
        this.buildVideo(this.target, resource, this.videoParam.startMs ?? 0);
    }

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

    /** 右パネルの番組情報 (録画の視聴画面と同じ WatchPanelProgram に渡す)。画質と録画の長さが分かるときだけ出す */
    get programInfo(): WatchProgramInfo | null {
        if (this.target === null) {
            return null;
        }
        const durationMs = this.selectedResource?.durationMs;

        return {
            channelName: 'DLNA 機器の録画',
            name: this.displayTitle,
            videoText: this.selectedResource === null ? undefined : this.resourceLabel,
            durationText: typeof durationMs === 'number' ? formatStartPosition(durationMs) : undefined,
        };
    }

    /** 再生中の版の再生候補 (再生可否の応答から) */
    get selectedResource(): DlnaPlaybackResourceInfo | null {
        return this.playback?.resources.find(candidate => candidate.index === this.target?.resource) ?? null;
    }

    /** 開始位置を指定して再生できるか (DTCP-IP かつ機器が時間シークを広告した版) */
    get canStartAtPosition(): boolean {
        return canStartAtPosition(this.selectedResource);
    }

    /** 開始位置を指定できない理由 (再生できる録画で、版が時間シークに対応しないとき) */
    get startPositionUnavailableReason(): string | null {
        const resource = this.selectedResource;
        if (resource === null || this.videoParam === null || this.canStartAtPosition === true) {
            return null;
        }

        return resource.isDtcp === true
            ? 'この版は機器が時間シークに対応していないため、開始位置を指定できません'
            : '開始位置の指定は保護された録画 (DTCP-IP) だけです';
    }

    get durationText(): string {
        const durationMs = this.selectedResource?.durationMs;

        return typeof durationMs === 'number' ? formatStartPosition(durationMs) : '—';
    }

    /** 再読み込みの説明。開始位置を指定していればその位置から */
    get reloadNote(): string {
        const startMs = this.videoParam?.startMs ?? null;

        return startMs === null || startMs <= 0
            ? '先頭から再生し直します。再生位置は復元できません'
            : `開始位置 ${formatStartPosition(startMs)} から再生し直します`;
    }

    /** 対応状況が未確認のときだけ出す注意 (再生は試せるが成功は保証されない) */
    get unconfirmedNotice(): string | null {
        return this.playback !== null && this.playback.status === 'unconfirmed' ? this.playback.message : null;
    }

    /**
     * 入力した開始位置から再生し直す。入力が不正なら理由を出し、再生は変えない。
     * 旧い再生は VideoContainer の作り直し (videoKey) で終わり、サーバ側は接続の切断で止まる
     */
    public startAtPosition(): void {
        const resource = this.selectedResource;
        const target = this.target;
        if (resource === null || target === null || this.canStartAtPosition === false) {
            return;
        }
        const parsed = parseStartPosition(this.startPositionText, resource.durationMs ?? 0);
        if (parsed.ok === false) {
            this.startPositionError = parsed.message;
            return;
        }
        this.startPositionError = null;
        this.buildVideo(target, resource, parsed.startMs);
    }

    /**
     * 映像の VideoParam を組み立て、VideoContainer を作り直す。
     * @param target: 再生する録画 (resource は確定済み)
     * @param resource: 再生する版
     * @param startMs: 開始位置 (ミリ秒)。0 は先頭から
     */
    private buildVideo(target: ExternalDlnaTarget, resource: DlnaPlaybackResourceInfo, startMs: number): void {
        const selectedTarget = { ...target, resource: resource.index };
        this.target = selectedTarget;
        const start = startMs > 0 ? startMs : null;
        if (this.playMode === 'hls' && this.profileId !== null) {
            // 配信の開始は映像コンポーネントが行う (配信 id を持ち、保持と停止もそこで行うため)
            const hlsParam = buildExternalDlnaParam(selectedTarget, './streamfiles', 'application/vnd.apple.mpegurl', start, 'H.264');
            hlsParam.hls = { profileId: this.profileId, startSec: Math.floor((start ?? 0) / 1000), serviceId: this.serviceId };
            this.videoParam = hlsParam;
            this.videoKey++;
            return;
        }
        if (this.playMode === 'm2tsll' && this.profileId !== null) {
            // サーバーで圧縮した結果は H.264 の MPEG-TS。端末側の変換は使わない
            const serverSrc = buildDlnaServerStreamPath(
                selectedTarget.deviceId,
                selectedTarget.itemId,
                selectedTarget.resource,
                'm2tsll',
                this.profileId,
                start,
                this.serviceId,
            );
            this.videoParam = buildExternalDlnaParam(selectedTarget, serverSrc, 'video/mp2t', start, 'H.264');
            this.videoKey++;
            return;
        }
        const src = buildDlnaStreamPath(selectedTarget.deviceId, selectedTarget.itemId, selectedTarget.resource, start, this.serviceId);
        this.videoParam = buildExternalDlnaParam(selectedTarget, src, resource.mimeType, start, resource.videoCodec ?? null);
        this.videoKey++;
    }

    @Watch('$route', { immediate: true, deep: true })
    public async onRouteChanged(): Promise<void> {
        await this.load();
    }

    public beforeUnmount(): void {
        // 画面離脱後に完了した再生可否要求が表示を更新しないようにする。
        this.loadSeq++;
    }

    /**
     * 録画に含まれるサービスを調べて、再生するサービスの既定を決める。MPEG-TS 以外・調べられない・1 サービスだけのときは、指定しない。
     */
    private async loadServices(target: ExternalDlnaTarget, resource: DlnaPlaybackResourceInfo): Promise<void> {
        this.services = [];
        this.serviceId = null;
        if (getExternalDlnaWebPlaybackType(resource.mimeType) === 'normal') return;
        const list = await this.dlnaApiModel.getServices(target.deviceId, target.itemId, resource.index);
        if (list.services.length < 2) return;
        this.services = list.services;
        this.serviceId = list.defaultServiceId;
    }

    /**
     * 再生可否を確認してから映像を組み立てる。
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
            // 圧縮の画質の選択肢に使うため、サーバー設定を先に読む (読めなくても再生は続ける)
            if (this.serverConfigModel.getConfig() === null) {
                await this.serverConfigModel.fetchConfig().catch(() => undefined);
            }
            const view = getPlaybackAvailability(await this.dlnaApiModel.getPlaybackAvailability(target.deviceId, target.itemId));
            if (seq !== this.loadSeq) return;
            this.playback = view;
            if (view.canPlay === false) {
                this.errorText = view.detail === null ? view.message : `${view.message} (${view.detail})`;
                return;
            }
            const selectedResource = target.resource === null
                ? getDefaultPlaybackResource(view.resources)
                : view.resources.find(resource => resource.index === target.resource) ?? null;
            if (selectedResource === null) {
                this.errorText = '指定された画質は、この録画の再生候補にありません。録画の詳細から選び直してください';
                return;
            }

            this.startPositionText = '';
            this.startPositionError = null;
            // 全サービスの録画は、再生するサービスを先に決める (そのまま再生するとワンセグが優先されることがある)
            await this.loadServices(target, selectedResource);
            if (seq !== this.loadSeq) return;
            this.buildVideo(target, selectedResource, 0);
        } catch (err) {
            console.error(err);
            if (seq === this.loadSeq) {
                this.errorText = '再生可否の確認に失敗しました。機器の状態を確認してください';
            }
        } finally {
            if (seq === this.loadSeq) this.isChecking = false;
        }
    }

}

export default toNative(WatchExternalDlna);
</script>

<style lang="sass" scoped>
// 映像と同じ 16:9 の枠。確認中・エラーの間も、画面の構成 (映像とパネルの位置) を録画の視聴画面と同じに保つ
.external-state
    display: flex
    align-items: center
    justify-content: center
    width: 100%
    aspect-ratio: 16 / 9
    background: #000

.external-message
    margin: 8px
    max-width: calc(100% - 16px)

.playback-mode, .playback-service
    max-width: 480px

.start-position-row
    display: flex
    align-items: flex-start
    gap: 8px
    min-width: 0

    .v-text-field
        min-width: 0

.external-note
    color: var(--watch-fg-muted)
    overflow-wrap: anywhere

.external-warning
    color: rgb(var(--v-theme-warning))

.external-limits
    color: var(--watch-fg-muted)

    summary
        cursor: pointer

    ul
        padding-left: 18px
        margin-top: 6px

    li
        margin-bottom: 4px
        overflow-wrap: anywhere
</style>
