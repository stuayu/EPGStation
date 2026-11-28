<template>
    <v-card variant="outlined" class="receive-panel pa-3">
        <div class="text-subtitle-2 mb-1">ダビング受信 (レコーダーから送る)</div>
        <p class="text-body-2 mb-2">
            録画機の「ダビング」からこのサーバへ送るための宛先を開きます。待受は下の LAN 側アドレスにだけ開き、
            ここで指定した録画機からの接続だけを受けます。停止するまで有効です。
        </p>
        <div class="field-row d-flex flex-wrap ga-2">
            <v-text-field
                v-model="address"
                class="field-address"
                label="待受の LAN 側 IPv4"
                placeholder="192.168.0.10"
                density="compact"
                variant="outlined"
                autocomplete="off"
            ></v-text-field>
            <v-text-field
                v-model="port"
                class="field-port"
                label="ポート"
                density="compact"
                variant="outlined"
                inputmode="numeric"
                autocomplete="off"
            ></v-text-field>
        </div>
        <div class="field-row d-flex flex-wrap ga-2">
            <v-text-field
                v-model="name"
                class="field-name"
                label="宛先の名前"
                density="compact"
                variant="outlined"
                autocomplete="off"
            ></v-text-field>
            <v-text-field
                v-model="sources"
                class="field-sources"
                label="受け入れる録画機の IPv4"
                hint="複数あるときはカンマで区切る"
                persistent-hint
                density="compact"
                variant="outlined"
                autocomplete="off"
            ></v-text-field>
        </div>
        <v-alert v-if="errorText !== null" type="error" density="compact" class="mb-2">{{ errorText }}</v-alert>
        <div class="d-flex flex-wrap ga-2 mt-1">
            <v-btn color="primary" variant="flat" :loading="busy" v-on:click="onStart">受信を開始</v-btn>
            <v-btn variant="outlined" :disabled="busy" v-on:click="onStop">受信を停止</v-btn>
        </div>
        <p class="text-caption text-medium-emphasis mt-2 mb-0">
            受信の状態を表示する API は未実装です。開始・停止の結果は通知とサーバのログで確認してください。
        </p>
    </v-card>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import ITransferApiModel from '@/model/api/transfer/ITransferApiModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { buildReceiveBody } from '@/util/TransferUtil';
import { Component, Vue, toNative } from 'vue-facing-decorator';

@Component({})
class TransferReceivePanel extends Vue {
    private transferApi: ITransferApiModel = container.get<ITransferApiModel>('ITransferApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public address: string = '';
    public port: string = '57000';
    public name: string = 'EPGStation';
    public sources: string = '';
    public busy: boolean = false;
    public errorText: string | null = null;

    public async onStart(): Promise<void> {
        const built = buildReceiveBody({ address: this.address, port: this.port, name: this.name, sources: this.sources });
        if (built.body === null) {
            this.errorText = built.error;
            return;
        }

        this.busy = true;
        this.errorText = null;
        try {
            await this.transferApi.startReceive(built.body);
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
            this.snackbarState.open({ color: 'success', text: 'ダビング受信を停止しました' });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: 'ダビング受信の停止に失敗しました' });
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

.field-port
    flex: 0 1 120px
    min-width: 100px

.field-name
    flex: 1 1 160px
    min-width: 0

.field-sources
    flex: 1 1 220px
    min-width: 0
</style>
