<template>
    <div class="dlna-browser">
        <v-progress-linear v-if="viewMode === 'loading'" indeterminate></v-progress-linear>
        <DlnaDisabledGuide v-else-if="viewMode === 'disabled'"></DlnaDisabledGuide>
        <v-container v-else-if="viewMode === 'error'">
            <v-alert type="error" class="mb-3">外部機器 (DLNA) の状態を取得できませんでした。</v-alert>
            <v-btn variant="outlined" v-on:click="onRetry">再試行</v-btn>
        </v-container>
        <template v-else>
            <v-container class="pb-0">
                <v-alert v-if="lastErrorMessage !== null" type="warning" density="compact" class="mb-2">
                    DLNA sidecar で問題が起きています: {{ lastErrorMessage }}
                </v-alert>
                <v-alert v-if="capability.sink.reason !== null" type="info" density="compact" variant="tonal" class="mb-2">
                    保護録画は受信できません: {{ capability.sink.reason }}
                </v-alert>
            </v-container>
            <DlnaDeviceList v-if="selectedDeviceId === null"></DlnaDeviceList>
            <DlnaItemList v-else-if="selectedDeviceId !== null" :device-id="selectedDeviceId"></DlnaItemList>
        </template>
    </div>
</template>

<script lang="ts">
import DlnaDeviceList from '@/components/dlna/DlnaDeviceList.vue';
import DlnaDisabledGuide from '@/components/dlna/DlnaDisabledGuide.vue';
import DlnaItemList from '@/components/dlna/DlnaItemList.vue';
import container from '@/model/ModelContainer';
import IDlnaBrowseState from '@/model/state/dlna/IDlnaBrowseState';
import { DlnaViewMode, resolveDlnaCapabilityView, DlnaCapabilityView } from '@/util/DlnaStatusView';
import { Component, Vue, toNative } from 'vue-facing-decorator';

/**
 * 録画済み画面の「外部機器」タブの中身。
 * 全機器 (機器一覧) と特定機器 (1 機器のフォルダ階層) を切り替える。
 * 表示の切替は dlnaBrowseState の選択中の機器で決まる (ルートの遷移はしない)
 */
@Component({
    components: {
        DlnaDeviceList,
        DlnaDisabledGuide,
        DlnaItemList,
    },
})
class DlnaBrowser extends Vue {
    public dlnaBrowseState: IDlnaBrowseState = container.get<IDlnaBrowseState>('IDlnaBrowseState');

    get viewMode(): DlnaViewMode {
        return this.dlnaBrowseState.getViewMode();
    }

    /** 選んでいる機器 (null = 機器一覧) */
    get selectedDeviceId(): number | null {
        return this.dlnaBrowseState.getDeviceId();
    }

    get capability(): DlnaCapabilityView {
        return resolveDlnaCapabilityView(this.dlnaBrowseState.getStatus());
    }

    get lastErrorMessage(): string | null {
        const status = this.dlnaBrowseState.getStatus();
        if (status === null || status.state !== 'error' || status.lastError === null) {
            return null;
        }

        return status.lastError.message;
    }

    public async created(): Promise<void> {
        await this.load();
    }

    public async onRetry(): Promise<void> {
        await this.load();
    }

    /**
     * 状態と機器一覧を取り直す。無効なら機器一覧は取らない (409 になるため)
     */
    private async load(): Promise<void> {
        try {
            await this.dlnaBrowseState.fetchStatus();
            if (this.dlnaBrowseState.isFeatureAvailable() === true) {
                await this.dlnaBrowseState.fetchDevices();
            }
        } catch (err) {
            console.error(err);
        }
    }
}

export default toNative(DlnaBrowser);
</script>
