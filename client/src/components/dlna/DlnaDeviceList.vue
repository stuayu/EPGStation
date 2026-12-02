<template>
    <v-container class="dlna-device-list">
        <div class="d-flex flex-wrap align-center ga-2 mb-3">
            <v-btn color="primary" variant="flat" :loading="discovering" prepend-icon="mdi-radar" v-on:click="onDiscover">機器を探索</v-btn>
            <v-btn variant="outlined" prepend-icon="mdi-link-plus" v-on:click="openRegister">URL で機器を追加</v-btn>
            <span class="text-caption text-medium-emphasis">最終探索: {{ lastDiscoverText }}</span>
        </div>
        <v-dialog v-model="registerOpen" max-width="520" v-bind:persistent="registering">
            <v-card>
                <v-card-title class="register-title">URL で機器を追加</v-card-title>
                <v-card-text>
                    <p class="text-body-2 mb-3">
                        自動で見つからない機器を、機器記述 (device description) の URL を指定して登録します。
                        機器と同じネットワークの URL だけ指定できます。
                    </p>
                    <v-text-field
                        v-model="registerLocation"
                        label="機器記述の URL"
                        placeholder="http://192.168.0.20:8080/description.xml"
                        variant="outlined"
                        density="comfortable"
                        autofocus
                        hide-details="auto"
                        v-bind:disabled="registering"
                        v-bind:error-messages="registerError === null ? [] : [registerError]"
                        v-on:keydown.enter="onRegister"
                    ></v-text-field>
                </v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" v-bind:disabled="registering" v-on:click="registerOpen = false">キャンセル</v-btn>
                    <v-btn color="primary" variant="flat" v-bind:loading="registering" v-on:click="onRegister">追加</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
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
                    <v-chip v-if="isUnverified(device)" size="small" color="warning" variant="tonal">互換性未検証</v-chip>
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
import {
    describeDlnaDiscoverResult,
    describeDlnaRegisterFailure,
    describeDlnaRegisterResult,
    describeDlnaSyncResult,
    parseDlnaDeviceLocation,
} from '@/util/DlnaStatusView';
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
    public registerOpen: boolean = false;
    public registerLocation: string = '';
    public registerError: string | null = null;
    public registering: boolean = false;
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

    public openRegister(): void {
        this.registerLocation = '';
        this.registerError = null;
        this.registerOpen = true;
    }

    /**
     * 入力した機器記述 URL で機器を登録する。失敗したら理由を入力欄の下に出し、ダイアログを閉じない
     */
    public async onRegister(): Promise<void> {
        if (this.registering === true) {
            return;
        }
        const parsed = parseDlnaDeviceLocation(this.registerLocation);
        if (parsed.ok === false) {
            this.registerError = parsed.message;
            return;
        }
        this.registerError = null;
        this.registering = true;
        try {
            const result = await this.dlnaBrowseState.registerDevice(parsed.location);
            this.registerOpen = false;
            this.snackbarState.open({ color: 'success', text: describeDlnaRegisterResult(result) });
        } catch (err) {
            console.error(err);
            const status = (err as { response?: { status?: number } } | null)?.response?.status;
            this.registerError = describeDlnaRegisterFailure(typeof status === 'number' ? status : null);
        } finally {
            this.registering = false;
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
.device-name, .device-maker, .register-title
    white-space: normal
    overflow-wrap: anywhere
</style>
