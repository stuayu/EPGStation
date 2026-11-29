<template>
    <v-card variant="outlined" class="receive-panel pa-3">
        <div class="text-subtitle-2 mb-1">ダビング受信 (レコーダーから送る)</div>
        <p class="text-body-2 mb-2">
            録画機の「ダビング」からこのサーバへ送るための宛先を開きます。待受は下の LAN 側アドレスにだけ開き、
            登録済みの録画機からの接続だけを受けます。停止するまで有効です。
        </p>
        <v-alert v-if="statusErrorText !== null" type="error" density="compact" class="mb-2">{{ statusErrorText }}</v-alert>
        <v-alert v-if="status !== null" type="success" variant="tonal" density="compact" class="mb-2">
            {{ describe(status) }}
        </v-alert>
        <div class="field-row d-flex flex-wrap ga-2">
            <v-text-field
                v-model="address"
                class="field-address"
                label="待受の LAN 側 IPv4"
                placeholder="192.168.0.10"
                density="compact"
                variant="outlined"
                autocomplete="off"
                :disabled="status !== null"
            ></v-text-field>
        </div>
        <v-alert v-if="errorText !== null" type="error" density="compact" class="mb-2">{{ errorText }}</v-alert>
        <div class="d-flex flex-wrap ga-2 mt-1">
            <v-btn color="primary" variant="flat" :loading="busy" :disabled="status !== null" v-on:click="onStart">受信を開始</v-btn>
            <v-btn variant="outlined" :disabled="busy || status === null" v-on:click="onStop">受信を停止</v-btn>
        </div>
        <p class="text-caption text-medium-emphasis mt-2 mb-0">
            受信ポートと宛先の名前はサーバの設定に従います。受け入れる録画機は登録済みの機器の IPv4 だけです。
        </p>
    </v-card>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import ITransferApiModel from '@/model/api/transfer/ITransferApiModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { buildReceiveStartBody, describeReceiveStatus } from '@/util/TransferUtil';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import type * as apid from '../../../../api';

@Component({})
class TransferReceivePanel extends Vue {
    private transferApi: ITransferApiModel = container.get<ITransferApiModel>('ITransferApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public address: string = '';
    /** 受信中の状態 (受信していなければ null)。サーバの GET /api/transfers/receive/status が正 */
    public status: apid.TransferReceiveStatus | null = null;
    public statusErrorText: string | null = null;
    public busy: boolean = false;
    public errorText: string | null = null;

    public created(): void {
        void this.loadStatus();
    }

    /**
     * 受信状態を説明文にする
     * @param status: apid.TransferReceiveStatus
     * @return string
     */
    public describe(status: apid.TransferReceiveStatus): string {
        return describeReceiveStatus(status);
    }

    /**
     * サーバの受信状態を取り直す
     */
    public async loadStatus(): Promise<void> {
        try {
            this.status = await this.transferApi.getReceiveStatus();
            this.statusErrorText = null;
        } catch (err) {
            console.error(err);
            this.statusErrorText = 'ダビング受信の状態を取得できませんでした';
        }
    }

    public async onStart(): Promise<void> {
        const built = buildReceiveStartBody({ address: this.address });
        if (built.body === null) {
            this.errorText = built.error;
            return;
        }

        this.busy = true;
        this.errorText = null;
        try {
            this.status = await this.transferApi.startReceive(built.body);
            this.snackbarState.open({ color: 'success', text: 'ダビング受信の宛先を開きました' });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: 'ダビング受信を開始できませんでした' });
        } finally {
            this.busy = false;
        }
    }

    public async onStop(): Promise<void> {
        this.busy = true;
        try {
            await this.transferApi.stopReceive();
            this.status = null;
            this.snackbarState.open({ color: 'success', text: 'ダビング受信を停止しました' });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: 'ダビング受信の停止に失敗しました' });
            // 停止できたかどうかは分からないので、サーバの状態で取り直す
            await this.loadStatus();
        } finally {
            this.busy = false;
        }
    }
}

export default toNative(TransferReceivePanel);
</script>

<style lang="sass" scoped>
.field-row
    margin-bottom: 4px

.field-address
    flex: 1 1 220px
    min-width: 0
</style>
