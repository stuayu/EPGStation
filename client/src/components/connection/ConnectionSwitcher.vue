<template>
    <v-menu v-if="visible === true" v-model="menuOpen" location="bottom end" :close-on-content-click="false">
        <template #activator="{ props }">
            <v-btn
                v-bind="props"
                class="connection-switcher-button"
                variant="tonal"
                size="small"
                prepend-icon="mdi-server-network"
                append-icon="mdi-menu-down"
                aria-label="接続先を切り替える"
                data-testid="connection-switcher"
            >
                <span class="connection-switcher-name">{{ currentName }}</span>
            </v-btn>
        </template>
        <v-card class="connection-switcher-card" min-width="260" max-width="360">
            <v-list density="comfortable" aria-label="接続先" :disabled="switching">
                <v-list-subheader>接続先を切り替える</v-list-subheader>
                <v-list-item
                    v-for="profile in profiles"
                    :key="profile.id"
                    :active="profile.selected"
                    :title="profile.name"
                    :subtitle="profile.url"
                    @click="select(profile)"
                >
                    <template #prepend>
                        <v-icon :icon="profile.selected ? 'mdi-radiobox-marked' : 'mdi-radiobox-blank'"></v-icon>
                    </template>
                </v-list-item>
                <v-divider></v-divider>
                <v-list-item prepend-icon="mdi-cog-outline" title="接続先を管理" @click="manage"></v-list-item>
            </v-list>
            <v-progress-linear v-if="switching" indeterminate></v-progress-linear>
        </v-card>
    </v-menu>
</template>

<script lang="ts">
import { getConnectionProfiles, openConnectionSettings, selectConnectionProfile } from '@/platform/EpgsApp';
import type { ConnectionProfileSummary } from '@/util/ConnectionSwitcherUtil';
import { shouldShowConnectionSwitcher } from '@/util/ConnectionSwitcherUtil';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';

/**
 * タイトルバーの接続先の切り替え。アプリ (ネイティブ) で接続先が 2 件以上あるときだけ出す。
 * 現在の接続先の名前を示し、押すと一覧から 1 回の選択で切り替えられる (設定画面を経由しない)。
 */
@Component({})
class ConnectionSwitcher extends Vue {
    public profiles: ConnectionProfileSummary[] = [];
    public menuOpen = false;
    public switching = false;

    get visible(): boolean {
        return shouldShowConnectionSwitcher(this.profiles);
    }

    get currentName(): string {
        return this.profiles.find(profile => profile.selected)?.name ?? '接続先';
    }

    public async created(): Promise<void> {
        await this.refresh();
    }

    @Watch('menuOpen')
    public async onMenuOpen(): Promise<void> {
        // 設定画面で追加・削除した直後でも最新の一覧にするため、開くたびに読み直す
        if (this.menuOpen === true) await this.refresh();
    }

    public async refresh(): Promise<void> {
        this.profiles = await getConnectionProfiles();
    }

    public async select(profile: ConnectionProfileSummary): Promise<void> {
        if (this.switching === true) return;
        if (profile.selected === true) {
            this.menuOpen = false;
            return;
        }
        this.switching = true;
        try {
            // 成功するとアプリ本体の画面が作り直される (この画面は破棄される)
            await selectConnectionProfile(profile.id);
        } catch (err) {
            console.error(err);
            this.switching = false;
            this.menuOpen = false;
        }
    }

    public async manage(): Promise<void> {
        this.menuOpen = false;
        await openConnectionSettings();
    }
}

export default toNative(ConnectionSwitcher);
</script>

<style lang="sass" scoped>
.connection-switcher-button
    flex: 0 0 auto
    max-width: 44vw
    text-transform: none

.connection-switcher-name
    display: inline-block
    max-width: 28vw
    overflow: hidden
    text-overflow: ellipsis
    white-space: nowrap
</style>
