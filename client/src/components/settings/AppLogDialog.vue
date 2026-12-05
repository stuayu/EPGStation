<template>
    <v-dialog v-model="dialogModel" :fullscreen="isMobile === true" max-width="960" scrollable>
        <v-card>
            <v-card-title class="app-log-title">アプリのログ</v-card-title>
            <v-card-text class="app-log-body" data-testid="app-log">
                <div class="app-log-tools">
                    <v-chip-group v-model="category" mandatory selected-class="text-primary" class="app-log-chips">
                        <v-chip value="all" size="small" filter>すべて</v-chip>
                        <v-chip v-for="name in categories" :key="name" :value="name" size="small" filter>{{ name }}</v-chip>
                    </v-chip-group>
                    <div class="d-flex flex-wrap align-center ga-3">
                        <v-switch v-model="onlyProblems" label="警告・エラーだけ" density="compact" hide-details></v-switch>
                        <v-switch v-model="autoRefresh" label="自動更新" density="compact" hide-details></v-switch>
                        <v-text-field v-model="text" label="絞り込み" density="compact" hide-details clearable class="app-log-search"></v-text-field>
                    </div>
                </div>
                <div class="text-caption text-medium-emphasis my-2" data-testid="app-log-summary">
                    {{ summary }}
                </div>
                <pre ref="viewer" class="app-log-viewer" data-testid="app-log-viewer">{{ viewerText }}</pre>
            </v-card-text>
            <v-card-actions>
                <v-btn variant="text" :disabled="loading === true" @click="reload">更新</v-btn>
                <v-btn variant="text" color="error" :disabled="loading === true" @click="clear">消去</v-btn>
                <v-spacer></v-spacer>
                <v-btn variant="tonal" color="primary" :disabled="visible.length === 0" data-testid="app-log-copy" @click="copy">コピー</v-btn>
                <v-btn @click="dialogModel = false">閉じる</v-btn>
            </v-card-actions>
        </v-card>
    </v-dialog>
</template>

<script lang="ts">
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import container from '@/model/ModelContainer';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { clearAppLogs, fetchAppLogs } from '@/platform/AppLog';
import { buildLogCopyText, filterLogs, formatLogLine, listLogCategories, mergeLogs } from '@/platform/appLogUtils';
import type { AppLogEntry } from '@/platform/appLogUtils';

/** 自動更新の間隔 (ミリ秒) */
const REFRESH_INTERVAL_MS = 2000;

/** 画面に出す最大行数 (新しい側を残す)。コピーは絞り込み後の全行 */
const VIEW_MAX_LINES = 600;

@Component({})
class AppLogDialog extends Vue {
    @Prop({ required: true }) public modelValue!: boolean;

    public entries: AppLogEntry[] = [];
    public header: string[] = [];
    public loading = false;
    public category = 'all';
    public onlyProblems = false;
    public autoRefresh = false;
    public text = '';

    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private timer: ReturnType<typeof setInterval> | null = null;

    get dialogModel(): boolean {
        return this.modelValue;
    }
    set dialogModel(value: boolean) {
        this.$emit('update:modelValue', value);
    }
    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }
    get categories(): string[] {
        return listLogCategories(this.entries);
    }
    /** 絞り込み後の全行 (古い順) */
    get visible(): AppLogEntry[] {
        return filterLogs(this.entries, { category: this.category, onlyProblems: this.onlyProblems, text: this.text ?? '' });
    }
    get viewerText(): string {
        if (this.visible.length === 0) return this.loading ? '読み込み中…' : '表示できるログはありません';

        return this.visible.slice(-VIEW_MAX_LINES).map(formatLogLine).join('\n');
    }
    get summary(): string {
        const shown = Math.min(this.visible.length, VIEW_MAX_LINES);

        return `${this.visible.length} 行 (表示 ${shown} 行 / 全 ${this.entries.length} 行)。N = ネイティブ、J = JS`;
    }

    @Watch('modelValue', { immediate: true })
    public onOpenChanged(open: boolean): void {
        if (open) {
            void this.reload();
        } else {
            this.stopTimer();
        }
    }

    @Watch('autoRefresh')
    public onAutoRefreshChanged(on: boolean): void {
        this.stopTimer();
        if (on && this.modelValue) this.timer = setInterval(() => void this.reload(), REFRESH_INTERVAL_MS);
    }

    public beforeUnmount(): void {
        this.stopTimer();
    }

    public async reload(): Promise<void> {
        if (this.loading) return;
        this.loading = true;
        try {
            const result = await fetchAppLogs();
            this.entries = mergeLogs(result.native, result.js);
            this.header = result.header;
            // 新しい行が見えるよう、下端へ寄せる
            await this.$nextTick();
            const viewer = this.$refs.viewer as HTMLElement | undefined;
            if (viewer !== undefined) viewer.scrollTop = viewer.scrollHeight;
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: 'ログを取得できませんでした' });
        } finally {
            this.loading = false;
        }
    }

    public async clear(): Promise<void> {
        try {
            await clearAppLogs();
            await this.reload();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: 'ログを消去できませんでした' });
        }
    }

    /** 絞り込み後の全行を、端末・アプリの情報つきでコピーする */
    public async copy(): Promise<void> {
        const body = buildLogCopyText(this.visible, this.header, Date.now());
        try {
            await this.writeClipboard(body);
            this.snackbarState.open({ color: 'success', text: `${this.visible.length} 行をコピーしました`, timeout: 3000 });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: 'コピーできませんでした。表示を長押しして選択してください', timeout: 5000 });
        }
    }

    /** Clipboard API が使えなければ、textarea を使う旧来の方法へ落とす (WebView で拒否されることがある) */
    private async writeClipboard(value: string): Promise<void> {
        if (typeof navigator.clipboard?.writeText === 'function') {
            try {
                await navigator.clipboard.writeText(value);

                return;
            } catch {
                // 次の方法を試す
            }
        }
        const area = document.createElement('textarea');
        area.value = value;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        try {
            if (document.execCommand('copy') !== true) throw new Error('copy command failed');
        } finally {
            document.body.removeChild(area);
        }
    }

    private stopTimer(): void {
        if (this.timer !== null) clearInterval(this.timer);
        this.timer = null;
    }
}

export default toNative(AppLogDialog);
</script>

<style scoped>
.app-log-title {
    font-size: 1.1rem;
}
.app-log-tools {
    display: flex;
    flex-direction: column;
    gap: 4px;
}
.app-log-search {
    min-width: 160px;
    max-width: 260px;
}
.app-log-viewer {
    margin: 0;
    padding: 8px;
    max-height: 60vh;
    overflow: auto;
    font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
    font-size: 11px;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-all;
    background: rgba(var(--v-theme-on-surface), 0.05);
    border-radius: 4px;
    user-select: text;
    -webkit-user-select: text;
}
</style>
