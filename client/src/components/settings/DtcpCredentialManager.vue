<template>
    <div>
        <div class="text-subtitle-1 mb-2">DLNA / DTCP-IP 認証情報</div>
        <p class="text-body-2 mb-3">利用権限のある機器証明書と秘密鍵を登録してください。変更は sidecar の次回起動時から反映されます。</p>
        <v-alert v-if="!authEnabled" type="info" class="mb-3">認証が無効なため、登録済みの秘密値は表示できません。</v-alert>
        <v-alert v-if="error" type="error" class="mb-3">{{ error }}</v-alert>
        <v-progress-linear v-if="loading" indeterminate></v-progress-linear>
        <v-alert v-else-if="items.length === 0" type="info" class="mb-3">認証情報は登録されていません。</v-alert>
        <v-card v-for="item in items" :key="item.id" variant="outlined" class="pa-3 mb-3">
            <div class="d-flex flex-wrap align-center ga-2"><strong>{{ item.name }}</strong><v-chip v-if="item.isActive" color="primary" size="small">有効</v-chip></div>
            <div class="text-caption text-break">指紋: {{ item.certificateFingerprint }} / 機器 ID: {{ item.deviceId }}</div>
            <div class="d-flex flex-wrap ga-2 mt-2">
                <v-btn size="small" variant="outlined" :disabled="busy || item.isActive" @click="activate(item.id)">有効化</v-btn>
                <v-btn size="small" variant="outlined" :disabled="busy" @click="edit(item)">編集</v-btn>
                <v-btn size="small" variant="outlined" :disabled="busy || !authEnabled" @click="openReveal(item.id)">表示</v-btn>
                <v-btn size="small" variant="outlined" color="error" :disabled="busy" @click="remove(item)">削除</v-btn>
            </div>
        </v-card>
        <v-btn color="primary" :disabled="busy" @click="add">追加</v-btn>
        <v-dialog v-model="editing" max-width="600" @update:model-value="onEditDialog">
            <v-card class="pa-4">
                <v-card-title>{{ editId === null ? '認証情報を追加' : '認証情報を編集' }}</v-card-title>
                <v-card-text>
                    <v-alert v-if="error" type="error" class="mb-3">{{ error }}</v-alert>
                    <v-text-field v-model="name" label="名前" autocomplete="off"></v-text-field>
                    <p v-if="editId !== null" class="text-caption mb-2">差し替える場合は証明書と秘密鍵を両方入力してください。名前だけの変更では空欄にします。</p>
                    <v-text-field v-model="certificate" label="機器証明書 (16 進 88 バイト)" type="password" autocomplete="new-password"></v-text-field>
                    <v-text-field v-model="privateKey" label="秘密鍵 (16 進 20 バイト)" type="password" autocomplete="new-password"></v-text-field>
                </v-card-text>
                <v-card-actions class="flex-wrap"><v-btn @click="closeEdit">キャンセル</v-btn><v-spacer></v-spacer><v-btn color="primary" :loading="busy" @click="save">保存</v-btn></v-card-actions>
            </v-card>
        </v-dialog>
        <v-dialog v-model="revealing" max-width="600" @update:model-value="onRevealDialog">
            <v-card class="pa-4"><v-card-title>認証情報の表示</v-card-title><v-card-text>
                <template v-if="revealed === null">
                    <v-text-field v-model="password" label="管理者パスワード" type="password" autocomplete="current-password" @keyup.enter="reveal"></v-text-field>
                    <v-btn color="primary" :loading="busy" @click="reveal">再認証して表示</v-btn>
                </template>
                <template v-else>
                    <div class="text-caption">機器証明書</div><div class="text-body-2 text-break">{{ revealed.certificate }}</div>
                    <v-btn size="small" variant="outlined" class="my-2" @click="copy(revealed.certificate)">証明書をコピー</v-btn>
                    <div class="text-caption">秘密鍵</div><div class="text-body-2 text-break">{{ revealed.privateKey }}</div>
                    <v-btn size="small" variant="outlined" class="my-2" @click="copy(revealed.privateKey)">秘密鍵をコピー</v-btn>
                </template>
                <v-alert v-if="revealError" type="error" class="mt-2">{{ revealError }}</v-alert>
            </v-card-text><v-card-actions><v-spacer></v-spacer><v-btn @click="closeReveal">閉じる</v-btn></v-card-actions></v-card>
        </v-dialog>
    </div>
</template>
<script lang="ts">
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';
import container from '@/model/ModelContainer';
import IDtcpCredentialApiModel from '@/model/api/dtcp/IDtcpCredentialApiModel';

@Component
class DtcpCredentialManager extends Vue {
    @Prop({ default: false }) readonly authEnabled!: boolean;
    private api = container.get<IDtcpCredentialApiModel>('IDtcpCredentialApiModel');
    items: apid.DtcpCredentialItem[] = [];
    loading = false; busy = false; error = '';
    editing = false; editId: number | null = null; name = ''; certificate = ''; privateKey = '';
    revealing = false; revealId: number | null = null; password = ''; revealed: apid.DtcpCredentialReveal | null = null; revealError = '';
    private generation = 0;
    async created(): Promise<void> { await this.load(); }
    beforeUnmount(): void { this.closeEdit(); this.closeReveal(); }
    async load(): Promise<void> {
        this.loading = true; this.error = '';
        try { this.items = (await this.api.list()).items; }
        catch { this.error = '認証情報の一覧を取得できませんでした。'; }
        finally { this.loading = false; }
    }
    add(): void { this.closeEdit(); this.editing = true; }
    edit(item: apid.DtcpCredentialItem): void { this.closeEdit(); this.editId = item.id; this.name = item.name; this.editing = true; }
    closeEdit(): void { this.editing = false; this.editId = null; this.name = ''; this.certificate = ''; this.privateKey = ''; }
    onEditDialog(value: boolean): void { if (!value) this.closeEdit(); }
    async save(): Promise<void> {
        if (!this.name.trim() || (this.editId === null && (!this.certificate || !this.privateKey)) || (!!this.certificate !== !!this.privateKey)) {
            this.error = '名前を入力し、証明書と秘密鍵は両方入力してください。'; return;
        }
        this.busy = true; this.error = '';
        try {
            if (this.editId === null) await this.api.create({ name: this.name.trim(), certificate: this.certificate, privateKey: this.privateKey });
            else await this.api.update(this.editId, { name: this.name.trim(), ...(this.certificate ? { certificate: this.certificate, privateKey: this.privateKey } : {}) });
            this.closeEdit(); await this.load();
        } catch { this.error = '保存できませんでした。入力内容を確認してください。'; }
        finally { this.busy = false; }
    }
    async activate(id: number): Promise<void> {
        this.busy = true; this.error = '';
        try { await this.api.activate(id); await this.load(); } catch { this.error = '有効化できませんでした。'; } finally { this.busy = false; }
    }
    async remove(item: apid.DtcpCredentialItem): Promise<void> {
        if (!window.confirm(`「${item.name}」を削除しますか？`)) return;
        this.busy = true; this.error = '';
        try { await this.api.remove(item.id); await this.load(); } catch { this.error = '削除できませんでした。'; } finally { this.busy = false; }
    }
    openReveal(id: number): void { this.closeReveal(); this.revealId = id; this.revealing = true; }
    closeReveal(): void { this.generation++; this.revealing = false; this.revealId = null; this.password = ''; this.revealed = null; this.revealError = ''; }
    onRevealDialog(value: boolean): void { if (!value) this.closeReveal(); }
    async reveal(): Promise<void> {
        if (this.revealId === null || !this.password) return;
        const generation = this.generation; this.busy = true; this.revealError = '';
        try {
            const result = await this.api.reveal(this.revealId, this.password);
            if (generation === this.generation && this.revealing) this.revealed = result;
        } catch { if (generation === this.generation) this.revealError = '表示できませんでした。パスワードと認証設定を確認してください。'; }
        finally { this.password = ''; this.busy = false; }
    }
    async copy(value: string): Promise<void> {
        try { await navigator.clipboard.writeText(value); } catch { this.revealError = 'コピーできませんでした。'; }
    }
}
export default toNative(DtcpCredentialManager);
</script>
