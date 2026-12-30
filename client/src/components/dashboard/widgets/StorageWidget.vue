<template>
    <div class="storage-widget px-4 pb-3">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <template v-else>
            <div v-for="item in items" :key="item.name" class="py-2">
                <div v-if="item.status === 'unavailable'" class="text-caption text-warning">{{ item.name }} — {{ item.unavailableReason === 'mount' ? 'マウント未確認' : '容量取得不能' }}</div>
                <template v-else>
                <div class="d-flex justify-space-between text-caption">
                    <span>{{ item.name }}</span>
                    <span>{{ usedPercent(item) }}%</span>
                </div>
                <template v-if="settings.displayStyle === 'bar'">
                    <v-progress-linear :model-value="usedPercent(item)" height="6" :color="usedColor(item)" rounded></v-progress-linear>
                </template>
                <div class="text-caption text-right text-medium-emphasis">{{ formatSize(item.used) }} / {{ formatSize(item.total) }}</div>
                </template>
            </div>
        </template>
    </div>
</template>

<script lang="ts">
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import container from '@/model/ModelContainer';
import IStorageApiModel from '@/model/api/storage/IStorageApiModel';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import { StorageSettings } from './widgetSettings';

/**
 * ストレージウィジェット: 録画ストレージの使用状況を出す (対象は全体または一覧の n 番目)
 */
@Component({
    components: {
        WidgetStatus,
    },
})
class StorageWidget extends Vue {
    @Prop({ required: true })
    public settings!: StorageSettings;

    public status: 'loading' | 'ready' | 'empty' | 'error' = 'loading';
    public message: string = '';
    public items: apid.StorageItem[] = [];

    private storageApiModel: IStorageApiModel = container.get<IStorageApiModel>('IStorageApiModel');

    public created(): void {
        void this.fetchData();
    }

    @Watch('settings', { deep: true })
    public onSettingsChanged(): void {
        this.applyTarget();
    }

    /**
     * ストレージ使用状況を取得し、対象の絞り込みを適用する
     */
    public async fetchData(): Promise<void> {
        this.status = 'loading';
        try {
            const info = await this.storageApiModel.getInfo();
            this.allItems = info.items;
            this.applyTarget();
        } catch (err) {
            console.error(err);
            this.allItems = [];
            this.items = [];
            this.status = 'error';
            this.message = 'ストレージ情報を取得できませんでした';
        }
    }

    private allItems: apid.StorageItem[] = [];

    /**
     * 対象 (全体 / n 番目) を反映する。存在しない番号は空表示にする
     */
    private applyTarget(): void {
        if (this.settings.targetIndex === 0) {
            this.items = this.allItems;
        } else {
            const picked = this.allItems[this.settings.targetIndex - 1];
            this.items = picked === undefined ? [] : [picked];
        }
        this.status = this.items.length === 0 ? 'empty' : 'ready';
        this.message = this.items.length === 0 ? 'ストレージ情報がありません' : '';
    }

    public usedPercent(item: apid.StorageItem): number {
        if (item.total <= 0) return 0;

        return Math.min(100, Math.round((item.used / item.total) * 100));
    }

    public usedColor(item: apid.StorageItem): string {
        const percent = this.usedPercent(item);
        if (percent >= 90) return 'error';
        if (percent >= 75) return 'warning';

        return 'primary';
    }

    public formatSize(size: number): string {
        return Util.getFileSizeStr(size);
    }
}

export default toNative(StorageWidget);
</script>
