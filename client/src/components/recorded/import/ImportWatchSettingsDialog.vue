<template>
    <v-dialog v-model="dialogModel" :fullscreen="isMobile === true" max-width="720" scrollable persistent>
        <v-card>
            <v-card-title>取り込みフォルダーの監視設定</v-card-title>
            <v-card-text data-testid="import-watch-settings">
                <div class="text-subtitle-1 mb-1">監視するフォルダー</div>
                <div class="text-caption text-medium-emphasis mb-2">
                    サーバーから見たフォルダーの絶対パスを入力します。配下 (サブフォルダー) の動画ファイルも対象です。NAS などの共有フォルダーもマウント済みのパスで指定できます。
                </div>
                <div v-for="(row, index) in dirRows" :key="index" class="d-flex align-start ga-2 mb-2">
                    <v-text-field v-model="row.name" label="名前" density="compact" hide-details="auto" style="max-width: 160px" :rules="nameRules"></v-text-field>
                    <v-text-field v-model="row.path" label="パス (絶対パス)" density="compact" hide-details="auto" placeholder="/mnt/edcb/recorded" class="flex-grow-1"></v-text-field>
                    <v-btn icon="mdi-close" size="small" variant="text" aria-label="この行を削除" @click="removeRow(index)"></v-btn>
                </div>
                <v-btn size="small" variant="outlined" prepend-icon="mdi-plus" @click="addRow">フォルダーを追加</v-btn>
                <v-alert v-if="removedNames.length > 0" type="warning" density="compact" variant="tonal" class="mt-3">
                    {{ removedNames.join('、') }} を外します。このフォルダー由来の録画は、下の「設定から外したとき」の設定に従って扱われます (実ファイルには触れません)。
                </v-alert>

                <v-divider class="my-4"></v-divider>

                <v-switch v-model="enabled" label="フォルダーを自動で監視する" density="compact" hide-details color="primary"></v-switch>
                <div class="text-caption text-medium-emphasis mb-2">新しいファイルを自動で取り込み、消えたファイルにも追従します。オフでも「今すぐ再走査」は使えます。</div>
                <v-text-field v-model.number="intervalSec" type="number" label="定期走査の間隔 (秒)" density="compact" hint="30〜86400。共有フォルダーでは変更通知が届かないことがあるため、この走査が頼りです" persistent-hint class="mb-2"></v-text-field>
                <v-switch v-model="realtime" label="ファイルの変更通知でも監視する" density="compact" hide-details color="primary"></v-switch>
                <div class="text-caption text-medium-emphasis mb-3">追加・削除をすぐ検知します。通知が届かないフォルダーでも、定期走査で追従します。</div>

                <v-select v-model="onMissing" :items="onMissingItems" label="元ファイルが無くなったとき" density="compact" hide-details class="mb-2"></v-select>
                <v-select v-model="onDirRemoved" :items="onDirRemovedItems" label="フォルダーを設定から外したとき" density="compact" hide-details class="mb-2"></v-select>
                <v-text-field
                    v-model.number="missingGraceSec"
                    type="number"
                    label="登録を削除するまでの猶予 (秒)"
                    density="compact"
                    :disabled="onMissing !== 'delete' && onDirRemoved !== 'delete'"
                    :hint="graceHint"
                    persistent-hint
                ></v-text-field>
                <v-alert type="info" density="compact" variant="tonal" class="mt-3">
                    削除するのは録画の「登録」だけで、実ファイルには一切触れません。フォルダーに接続できない間は、何も判断しません。
                </v-alert>
            </v-card-text>
            <v-card-actions>
                <v-spacer></v-spacer>
                <v-btn :disabled="saving === true" @click="dialogModel = false">キャンセル</v-btn>
                <v-btn color="primary" variant="flat" :loading="saving === true" data-testid="import-watch-save" @click="save">保存</v-btn>
            </v-card-actions>
        </v-card>
    </v-dialog>
</template>

<script lang="ts">
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import container from '@/model/ModelContainer';
import ISystemSettingApiModel from '@/model/api/config/ISystemSettingApiModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { formatDurationSec, IMPORT_ON_DIR_REMOVED_ITEMS, IMPORT_ON_MISSING_ITEMS, normalizeImportDirRows } from '@/util/ImportWatchUtil';

@Component({})
class ImportWatchSettingsDialog extends Vue {
    @Prop({ required: true }) public modelValue!: boolean;
    @Prop({ required: true }) public status!: apid.ImportWatchStatus | null;

    public dirRows: { name: string; path: string }[] = [];
    public enabled = false;
    public intervalSec = 300;
    public realtime = true;
    public onMissing: 'mark' | 'delete' = 'mark';
    public onDirRemoved: 'keep' | 'delete' = 'keep';
    public missingGraceSec = 3600;
    public saving = false;
    public readonly onMissingItems = IMPORT_ON_MISSING_ITEMS;
    public readonly onDirRemovedItems = IMPORT_ON_DIR_REMOVED_ITEMS;
    public readonly nameRules = [(v: string): boolean | string => v === '' || /^[A-Za-z0-9_.-]{1,64}$/.test(v) || '英数字と _ . - のみ (64 文字まで)'];

    private api: ISystemSettingApiModel = container.get<ISystemSettingApiModel>('ISystemSettingApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    get dialogModel(): boolean {
        return this.modelValue;
    }
    set dialogModel(value: boolean) {
        this.$emit('update:modelValue', value);
    }
    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }
    /** 編集で外すフォルダー (保存済みの名前が、いまの一覧に無いもの) */
    get removedNames(): string[] {
        const current = new Set(this.dirRows.map(row => row.name.trim()));

        return (this.status?.dirs ?? []).map(dir => dir.name).filter(name => !current.has(name));
    }
    get graceHint(): string {
        return `無くなってから ${formatDurationSec(Number(this.missingGraceSec) || 0)} 後に削除します。共有フォルダーの一時的な切断で登録を失わないための安全装置です`;
    }

    @Watch('modelValue', { immediate: true })
    public onOpenChanged(open: boolean): void {
        if (open) this.loadFromStatus();
    }

    /** 開くたびに、サーバーの現在の値から編集内容を作り直す */
    private loadFromStatus(): void {
        const status = this.status;
        this.dirRows = (status?.dirs ?? []).map(dir => ({ name: dir.name, path: dir.path }));
        this.enabled = status?.enabled ?? false;
        this.intervalSec = status?.intervalSec ?? 300;
        this.realtime = status?.realtime ?? true;
        this.onMissing = status?.onMissing ?? 'mark';
        this.onDirRemoved = status?.onDirRemoved ?? 'keep';
        this.missingGraceSec = status?.missingGraceSec ?? 3600;
    }

    public addRow(): void {
        this.dirRows.push({ name: '', path: '' });
    }

    public removeRow(index: number): void {
        this.dirRows.splice(index, 1);
    }

    public async save(): Promise<void> {
        const rows = normalizeImportDirRows(this.dirRows);
        if (rows.some(row => row.name === '' || row.path === '')) {
            this.snackbarState.open({ color: 'error', text: 'フォルダーの名前とパスを両方入力してください' });

            return;
        }
        this.saving = true;
        try {
            const result = await this.api.update({
                config: {
                    importDirs: rows,
                    importWatch: this.enabled,
                    importWatchIntervalSec: Number(this.intervalSec),
                    importWatchRealtime: this.realtime,
                    importWatchOnMissing: this.onMissing,
                    importWatchMissingGraceSec: Number(this.missingGraceSec),
                    importWatchOnDirRemoved: this.onDirRemoved,
                },
            });
            this.snackbarState.open({
                color: 'success',
                text: result.requiresRestart === true ? '保存しました (一部の設定は再起動後に反映されます)' : '保存しました。次の走査から反映されます',
                timeout: 4000,
            });
            this.$emit('saved');
            this.dialogModel = false;
        } catch (err: any) {
            console.error(err);
            const message = String(err?.response?.data?.message ?? '');
            this.snackbarState.open({ color: 'error', text: message.startsWith('ImportDirsInvalid:') ? `フォルダーの設定が正しくありません: ${message.replace('ImportDirsInvalid:', '')}` : '保存できませんでした', timeout: 6000 });
        } finally {
            this.saving = false;
        }
    }
}

export default toNative(ImportWatchSettingsDialog);
</script>
