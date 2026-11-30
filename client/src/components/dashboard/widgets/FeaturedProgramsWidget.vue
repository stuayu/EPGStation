<template>
    <div class="featured-programs-widget px-2 pb-2">
        <div v-if="status !== 'ready'">
            <WidgetStatus :state="status" :message="message"></WidgetStatus>
            <div v-if="settingsLink !== null" class="d-flex justify-center pb-2">
                <v-btn size="small" variant="tonal" color="primary" :to="settingsLink.linkTo">{{ settingsLink.linkText }}</v-btn>
            </div>
        </div>
        <v-list v-else density="compact" class="py-0">
            <v-list-item v-for="item in items" :key="item.program.id" class="px-2" @click="open(item.program)">
                <v-list-item-title class="text-body-2 text-truncate">{{ item.program.name }}</v-list-item-title>
                <v-list-item-subtitle class="text-caption text-truncate">
                    放送局 {{ item.program.channelId }} ・ {{ item.toru?.count ?? '未取得' }} トル
                </v-list-item-subtitle>
            </v-list-item>
        </v-list>
    </div>
</template>

<script lang="ts">
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import container from '@/model/ModelContainer';
import IToruApiModel from '@/model/api/toru/IToruApiModel';
import IToruState from '@/model/state/toru/IToruState';
import IGuideProgramDialogState from '@/model/state/guide/IGuideProgramDialogState';
import { FeaturedProgramsSettings } from './widgetSettings';
import { resolveToruErrorLink, resolveToruSetupGuide } from '@/util/ToruSetupUtil.mjs';
import { canOpenServerSettings } from '@/util/ServerSettingsAccessUtil';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import type { ToruRankingItem } from '@/model/api/toru/ToruTypes';

@Component({ components: { WidgetStatus } })
class FeaturedProgramsWidget extends Vue {
    @Prop({ required: true }) public settings!: FeaturedProgramsSettings;
    public status: 'loading' | 'ready' | 'empty' | 'disabled' | 'error' = 'loading';
    public message = '';
    public items: ToruRankingItem[] = [];
    /** 未設定・取得失敗時に出す設定画面への導線 (不要・権限なしなら null) */
    public settingsLink: { linkText: string; linkTo: object } | null = null;
    private api = container.get<IToruApiModel>('IToruApiModel');
    private toruState = container.get<IToruState>('IToruState');
    private dialog = container.get<IGuideProgramDialogState>('IGuideProgramDialogState');
    public created(): void { void this.fetchData(); }
    @Watch('settings', { deep: true }) public onSettingsChanged(): void { void this.fetchData(); }

    public async fetchData(): Promise<void> {
        this.status = 'loading';
        this.items = [];
        this.settingsLink = null;
        const canOpen = await canOpenServerSettings();
        const status = await this.toruState.fetchStatus();
        if (status?.enabled === false) {
            const guide = resolveToruSetupGuide(status, canOpen);
            this.status = 'disabled';
            this.message = guide?.message ?? 'トル数機能は無効です';
            this.settingsLink = guide?.linkText && guide.linkTo ? { linkText: guide.linkText, linkTo: guide.linkTo } : null;
            return;
        }
        try {
            const now = Date.now();
            const result = await this.api.getRanking({ startAt: now, endAt: now + this.settings.hours * 3600000, sort: 'popularity', includeOnAir: true, reservation: 'reserved,unreserved,conflict,skipped,duplicate', offset: 0, limit: this.settings.limit });
            this.items = result.items;
            this.status = this.items.length === 0 ? 'empty' : 'ready';
            this.message = this.items.length === 0 ? '対象期間の注目番組はありません' : '';
        } catch (error) {
            console.error(error);
            this.status = 'error'; this.message = '注目番組を取得できませんでした';
            this.settingsLink = resolveToruErrorLink(canOpen);
        }
    }

    public open(program: ToruRankingItem['program']): void {
        this.dialog.open({ channel: null, program });
    }
}
export default toNative(FeaturedProgramsWidget);
</script>
