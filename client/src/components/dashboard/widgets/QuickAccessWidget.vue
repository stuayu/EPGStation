<template>
    <div class="quick-access-widget px-2 pb-2">
        <WidgetStatus v-if="items.length === 0" state="empty" message="表示する機能が選ばれていません"></WidgetStatus>
        <div v-else class="d-flex flex-wrap ga-2">
            <v-btn v-for="item in items" :key="item.key" variant="tonal" color="primary" size="small" :prepend-icon="item.icon" @click="go(item.path)">
                {{ item.title }}
            </v-btn>
        </div>
    </div>
</template>

<script lang="ts">
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import container from '@/model/ModelContainer';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import { isFeatureEnabled } from '@/util/FeatureFlags';
import Util from '@/util/Util';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import { QuickAccessSettings, QuickAccessTarget } from './widgetSettings';

interface QuickAccessEntry {
    key: QuickAccessTarget;
    title: string;
    path: string;
    icon: string;
    // この機能フラグが無効なら項目を出さない (機能無効時は導線を残さない)
    requiredFlag: 'watchHistory' | 'seriesLibrary' | 'advancedSearch' | null;
}

/**
 * クイックアクセスウィジェット: EPGStation 内の機能への導線を並べる
 * 外部 URL や任意のパスは扱わず、EntryTable に無いものは描かない
 */
@Component({
    components: {
        WidgetStatus,
    },
})
class QuickAccessWidget extends Vue {
    @Prop({ required: true })
    public settings!: QuickAccessSettings;

    private serverConfigModel: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');

    /**
     * 設定の並びどおりに、機能フラグを満たす導線だけを返す
     */
    get items(): QuickAccessEntry[] {
        const config = this.serverConfigModel.getConfig();
        const result: QuickAccessEntry[] = [];
        for (const key of this.settings.items) {
            const entry = QuickAccessWidget.ENTRIES.find(e => e.key === key);
            if (entry === undefined) {
                continue;
            }
            if (entry.requiredFlag !== null && isFeatureEnabled(config, entry.requiredFlag) === false) {
                continue;
            }
            result.push(entry);
        }

        return result;
    }

    public go(path: string): void {
        Util.move(this.$router, { path });
    }
}

namespace QuickAccessWidget {
    export const ENTRIES: readonly QuickAccessEntry[] = [
        { key: 'onair', title: '放映中', path: '/onair', icon: 'mdi-broadcast', requiredFlag: null },
        { key: 'guide', title: '番組表', path: '/guide', icon: 'mdi-view-grid-outline', requiredFlag: null },
        { key: 'recording', title: '録画中', path: '/recording', icon: 'mdi-record-circle-outline', requiredFlag: null },
        { key: 'recorded', title: '録画済み', path: '/recorded', icon: 'mdi-video-outline', requiredFlag: null },
        { key: 'reserves', title: '予約', path: '/reserves', icon: 'mdi-calendar-clock', requiredFlag: null },
        { key: 'search', title: '番組検索', path: '/search', icon: 'mdi-magnify', requiredFlag: null },
        { key: 'rule', title: 'ルール', path: '/rule', icon: 'mdi-playlist-check', requiredFlag: null },
        { key: 'watchHistory', title: '視聴履歴', path: '/watch-history', icon: 'mdi-history', requiredFlag: 'watchHistory' },
        { key: 'series', title: 'シリーズ', path: '/series', icon: 'mdi-bookshelf', requiredFlag: 'seriesLibrary' },
        { key: 'encode', title: 'エンコード', path: '/encode', icon: 'mdi-cog-play-outline', requiredFlag: null },
        { key: 'storages', title: 'ストレージ', path: '/storages', icon: 'mdi-harddisk', requiredFlag: null },
        { key: 'settings', title: '設定', path: '/settings', icon: 'mdi-cog-outline', requiredFlag: null },
    ];
}

export default toNative(QuickAccessWidget);
</script>
