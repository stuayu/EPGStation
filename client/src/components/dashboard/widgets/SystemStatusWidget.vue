<template>
    <div class="system-status-widget px-3 pb-3">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <v-list v-else density="compact" class="py-0">
            <v-list-item v-for="row in rows" :key="row.key" class="px-0">
                <template v-slot:prepend>
                    <v-icon :color="row.color" size="small" class="mr-2">{{ row.icon }}</v-icon>
                </template>
                <v-list-item-title class="text-body-2">{{ row.title }}</v-list-item-title>
                <v-list-item-subtitle class="text-caption">{{ row.detail }}</v-list-item-subtitle>
            </v-list-item>
        </v-list>
    </div>
</template>

<script lang="ts">
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import container from '@/model/ModelContainer';
import IAuthApiModel from '@/model/api/auth/IAuthApiModel';
import IEncodeApiModel from '@/model/api/encode/IEncodeApiModel';
import IReservesApiModel from '@/model/api/reserves/IReservesApiModel';
import IStatusApiModel from '@/model/api/status/IStatusApiModel';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import { SystemStatusSettings, SystemStatusItem } from './widgetSettings';

interface StatusRow {
    key: SystemStatusItem;
    title: string;
    detail: string;
    icon: string;
    color: string;
}

/**
 * システムステータスウィジェット (管理者向け)
 * 管理者以外には内容を取得せず「表示できません」とだけ出す。
 * 認可はサーバ側の管理者限定 API が担うため、ここでの判定は表示の出し分けにすぎない。
 */
@Component({
    components: {
        WidgetStatus,
    },
})
class SystemStatusWidget extends Vue {
    @Prop({ required: true })
    public settings!: SystemStatusSettings;

    public status: 'loading' | 'ready' | 'forbidden' | 'error' = 'loading';
    public message: string = '';
    public rows: StatusRow[] = [];

    private authApiModel: IAuthApiModel = container.get<IAuthApiModel>('IAuthApiModel');
    private statusApiModel: IStatusApiModel = container.get<IStatusApiModel>('IStatusApiModel');
    private reservesApiModel: IReservesApiModel = container.get<IReservesApiModel>('IReservesApiModel');
    private encodeApiModel: IEncodeApiModel = container.get<IEncodeApiModel>('IEncodeApiModel');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');

    public created(): void {
        void this.fetchData();
    }

    @Watch('settings', { deep: true })
    public onSettingsChanged(): void {
        void this.fetchData();
    }

    /**
     * 管理者であることを確認してから、設定された項目だけ取得する
     */
    public async fetchData(): Promise<void> {
        this.status = 'loading';
        try {
            const auth = await this.authApiModel.getStatus();
            const isAdmin = auth.enabled === false || auth.user?.role === 'admin';
            if (isAdmin === false) {
                this.rows = [];
                this.status = 'forbidden';
                this.message = 'この情報は表示できません';
                return;
            }

            const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
            const rows: StatusRow[] = [];
            for (const item of this.settings.items) {
                rows.push(await this.buildRow(item, isHalfWidth));
            }

            this.rows = rows;
            this.status = rows.length === 0 ? 'forbidden' : 'ready';
            this.message = rows.length === 0 ? '表示する項目が選ばれていません' : '';
        } catch (err) {
            console.error(err);
            this.rows = [];
            this.status = 'error';
            this.message = 'ステータスを取得できませんでした';
        }
    }

    /**
     * 項目 1 つ分の表示行を作る (取得に失敗した項目だけ「不明」にする)
     */
    private async buildRow(item: SystemStatusItem, isHalfWidth: boolean): Promise<StatusRow> {
        if (item === 'backend') {
            const status = await this.statusApiModel.getStatus();
            return {
                key: item,
                title: 'バックエンド接続',
                detail: status.mirakurun.isAlive ? '接続中' : '切断中',
                icon: status.mirakurun.isAlive ? 'mdi-check-circle' : 'mdi-alert-circle',
                color: status.mirakurun.isAlive ? 'success' : 'error',
            };
        }
        if (item === 'tuner') {
            const tuners = await this.reservesApiModel.getTuners();
            const using = tuners.filter(t => t.isUsing === true).length;
            return {
                key: item,
                title: 'チューナー',
                detail: `${using} / ${tuners.length} 使用中`,
                icon: 'mdi-antenna',
                color: 'primary',
            };
        }

        const encode = await this.encodeApiModel.gets(isHalfWidth);
        return {
            key: item,
            title: 'エンコード',
            detail: encode.restoreHeld ? 'キュー復元保留（要確認）' : `実行中 ${encode.runningItems.length} 件 / 待ち ${encode.waitItems.length} 件`,
            icon: 'mdi-cog-play-outline',
            color: 'primary',
        };
    }
}

export default toNative(SystemStatusWidget);
</script>
