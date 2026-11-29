<template>
    <v-container class="dlna-device-list">
        <div class="d-flex flex-wrap align-center ga-2 mb-3">
            <v-btn color="primary" variant="flat" :loading="discovering" prepend-icon="mdi-radar" v-on:click="onDiscover">機器を探索</v-btn>
            <span class="text-caption text-medium-emphasis">最終探索: {{ lastDiscoverText }}</span>
        </div>
        <v-alert v-if="devices.length === 0 && loading === false" type="info" class="mb-3">
            機器が見つかりません。録画機の電源と同じネットワークにあるかを確認し、「機器を探索」を押してください。
        </v-alert>
        <v-progress-linear v-if="loading" indeterminate class="mb-3"></v-progress-linear>
        <v-card v-for="device in devices" :key="device.id" variant="outlined" class="mb-3 device-card">
            <v-card-item>
                <v-card-title class="device-name">{{ device.friendlyName }}</v-card-title>
                <v-card-subtitle class="device-maker">{{ makerText(device) }}</v-card-subtitle>
            </v-card-item>
            <v-card-text class="pt-0">
                <div class="d-flex flex-wrap ga-1 mb-2">
                    <v-chip size="small" :color="device.online === true ? 'success' : undefined" variant="flat">
                        {{ device.online === true ? 'オンライン' : 'オフライン' }}
                    </v-chip>
                    <v-chip size="small" variant="outlined">{{ device.profile }}</v-chip>
                    <v-chip v-if="isUnverified(device)" size="small" color="warning" variant="tonal">未検証の機種</v-chip>
                </div>
                <div class="text-caption">最終同期: {{ formatTime(device.lastSyncedAt) }}</div>
                <div v-if="device.online !== true" class="text-caption text-warning">
                    オフラインの機器は録画の取り込みに失敗することがあります。
                </div>
                <div v-if="detailId === device.id" class="device-detail text-caption mt-2">
                    <div>型番: {{ device.modelNumber ?? '—' }}</div>
                    <div>ファームウェア: {{ device.firmware ?? '—' }}</div>
                    <div>最終確認: {{ formatTime(device.lastSeenAt) }}</div>
                </div>
            </v-card-text>
            <v-card-actions>
                <v-btn variant="text" color="primary" v-on:click="onOpen(device)">開く</v-btn>
                <v-btn variant="text" :loading="syncingId === device.id" :disabled="syncingId !== null" v-on:click="onSync(device)">同期</v-btn>
                <v-spacer></v-spacer>
                <v-btn
                    icon
                    variant="text"
                    size="small"
                    :aria-label="detailId === device.id ? '機器情報を閉じる' : '機器情報を開く'"
                    v-on:click="toggleDetail(device.id)"
                >
                    <v-icon>{{ detailId === device.id ? 'mdi-chevron-up' : 'mdi-information-outline' }}</v-icon>
                </v-btn>
            </v-card-actions>
        </v-card>
    </v-container>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import IDlnaBrowseState from '@/model/state/dlna/IDlnaBrowseState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { formatDlnaTimestamp, isProfileUnverified } from '@/util/DlnaItemUtil';
import { describeDlnaDiscoverResult, describeDlnaSyncResult } from '@/util/DlnaStatusView';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

@Component({})
class DlnaDeviceList extends Vue {
    public dlnaBrowseState: IDlnaBrowseState = container.get<IDlnaBrowseState>('IDlnaBrowseState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public loading: boolean = false;
    public discovering: boolean = false;
    public syncingId: number | null = null;
    public detailId: number | null = null;
    private lastDiscoverAt: number | null = null;

    get devices(): apid.DlnaDevice[] {
        return this.dlnaBrowseState.getDevices();
    }

    get lastDiscoverText(): string {
        const at = this.lastDiscoverAt ?? this.dlnaBrowseState.getStatus()?.lastDiscoverAt ?? null;

        return formatDlnaTimestamp(at);
    }

    public async created(): Promise<void> {
        this.loading = true;
        try {
            await this.dlnaBrowseState.fetchDevices();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '機器一覧の取得に失敗しました' });
        } finally {
            this.loading = false;
        }
    }

    public makerText(device: apid.DlnaDevice): string {
        return [device.manufacturer, device.modelName].filter(text => text !== null && text !== '').join(' ') || '製造元不明';
    }

    public isUnverified(device: apid.DlnaDevice): boolean {
        return isProfileUnverified(device);
    }

    public formatTime(at: number | null): string {
        return formatDlnaTimestamp(at);
    }

    public toggleDetail(deviceId: number): void {
        this.detailId = this.detailId === deviceId ? null : deviceId;
    }

    /**
     * 機器を開く。別の機器の選択が残っていれば、解除してよいか確認する
     * @param device: apid.DlnaDevice
     */
    public onOpen(device: apid.DlnaDevice): void {
        const selected = this.dlnaBrowseState.getSelected().length;
        if (selected > 0 && this.dlnaBrowseState.getDeviceId() !== device.id) {
            const ok = window.confirm(`別の機器で選んだ ${selected} 件の選択を解除して「${device.friendlyName}」を開きますか？`);
            if (ok === false) {
                return;
            }
        }
        this.dlnaBrowseState.openDevice(device.id);
    }

    public async onDiscover(): Promise<void> {
        this.discovering = true;
        try {
            const result = await this.dlnaBrowseState.discover();
            this.lastDiscoverAt = result.discoveredAt;
            this.snackbarState.open({ color: 'success', text: describeDlnaDiscoverResult(result) });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '機器の探索に失敗しました' });
        } finally {
            this.discovering = false;
        }
    }

    public async onSync(device: apid.DlnaDevice): Promise<void> {
        this.syncingId = device.id;
        try {
            const result = await this.dlnaBrowseState.syncDevice(device.id);
            const message = describeDlnaSyncResult(result);
            this.snackbarState.open({ color: message.color, text: `${device.friendlyName}: ${message.text}` });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: `${device.friendlyName} の同期に失敗しました` });
        } finally {
            this.syncingId = null;
        }
    }
}

export default toNative(DlnaDeviceList);
</script>

<style lang="sass" scoped>
.device-name, .device-maker
    white-space: normal
    overflow-wrap: anywhere
</style>
