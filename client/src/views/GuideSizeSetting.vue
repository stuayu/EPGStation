<template>
    <v-main>
        <TitleBar title="番組表設定"></TitleBar>
        <transition name="page">
            <div v-if="isShow" ref="appContent" class="app-content">
                <v-container>
                    <div class="guide-size-page mx-auto">
                        <div class="guide-size-setting">
                            <SettingsSection title="通常表示">
                                <SettingsRow title="チャンネル高さ" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="channelHeightItems"
                                        v-model="storageModel.tmp.tablet.channelHeight"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                                <SettingsRow title="チャンネル横幅" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="channelWidthItems"
                                        v-model="storageModel.tmp.tablet.channelWidth"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                                <SettingsRow title="チャンネルフォント" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="fontSizeItems"
                                        v-model="storageModel.tmp.tablet.channelFontsize"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                                <SettingsRow title="時刻高さ" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="timeHeightItems"
                                        v-model="storageModel.tmp.tablet.timescaleHeight"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                                <SettingsRow title="時刻横幅" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="timeWidthItems"
                                        v-model="storageModel.tmp.tablet.timescaleWidth"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                                <SettingsRow title="時刻フォント" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="fontSizeItems"
                                        v-model="storageModel.tmp.tablet.timescaleFontsize"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                                <SettingsRow title="番組フォント" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="fontSizeItems"
                                        v-model="storageModel.tmp.tablet.programFontSize"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                            </SettingsSection>

                            <SettingsSection title="モバイル表示">
                                <SettingsRow title="チャンネル高さ" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="channelHeightItems"
                                        v-model="storageModel.tmp.mobile.channelHeight"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                                <SettingsRow title="チャンネル横幅" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="channelWidthItems"
                                        v-model="storageModel.tmp.mobile.channelWidth"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                                <SettingsRow title="チャンネルフォント" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="fontSizeItems"
                                        v-model="storageModel.tmp.mobile.channelFontsize"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                                <SettingsRow title="時刻高さ" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="timeHeightItems"
                                        v-model="storageModel.tmp.mobile.timescaleHeight"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                                <SettingsRow title="時刻横幅" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="timeWidthItems"
                                        v-model="storageModel.tmp.mobile.timescaleWidth"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                                <SettingsRow title="時刻フォント" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="fontSizeItems"
                                        v-model="storageModel.tmp.mobile.timescaleFontsize"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                                <SettingsRow title="番組フォント" v-slot="{ label }">
                                    <v-select :aria-label="label" hide-details
                                        :items="fontSizeItems"
                                        v-model="storageModel.tmp.mobile.programFontSize"
                                        class="size-selector"
                                    ></v-select>
                                </SettingsRow>
                            </SettingsSection>
                        </div>
                        <v-card-actions>
                            <v-spacer></v-spacer>
                            <v-btn variant="text" v-on:click="reset">リセット</v-btn>
                            <v-btn variant="text" color="primary" v-on:click="save">保存</v-btn>
                        </v-card-actions>
                    </div>
                </v-container>
            </div>
        </transition>
    </v-main>
</template>

<script lang="ts">
import SettingsRow from '@/components/settings/SettingsRow.vue';
import SettingsSection from '@/components/settings/SettingsSection.vue';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import container from '@/model/ModelContainer';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { IGuideSizeSettingStorageModel } from '@/model/storage/guide/IGuideSizeSettingStorageModel';
import { ISettingStorageModel, GuideViewMode } from '@/model/storage/setting/ISettingStorageModel';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import type { RouteLocationNormalized as Route } from 'vue-router';


interface SelectItem {
    title: string;
    value: number;
}

@Component({
    components: {
        SettingsRow,
        SettingsSection,
        TitleBar,
    },
})
class GuideSizeSetting extends Vue {
    public isShow: boolean = false;
    public storageModel = container.get<IGuideSizeSettingStorageModel>('IGuideSizeSettingStorageModel');

    public channelHeightItems: number[] = [];
    public channelWidthItems: number[] = [];
    public timeHeightItems: number[] = [];
    public timeWidthItems: number[] = [];
    public fontSizeItems: SelectItem[] = [];

    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public created(): void {

        for (let i = 0; i <= 600; i += 10) {
            this.channelWidthItems.push(i);
        }

        for (let i = 10; i <= 400; i += 10) {
            this.timeHeightItems.push(i);
        }

        for (let i = 10; i <= 100; i += 10) {
            this.channelHeightItems.push(i);
            this.timeWidthItems.push(i);
        }

        for (let i = 5; i <= 400; i += 5) {
            const value = i / 10;
            this.fontSizeItems.push({
                title: value.toFixed(1),
                value: value,
            });
        }
    }

    public beforeUnmount(): void {
        this.isShow = false;
    }

    public reset(): void {
        this.storageModel.tmp = this.storageModel.getDefaultValue();
    }

    public save(): void {
        this.storageModel.save();

        this.snackbarState.open({
            text: '保存されました',
            color: 'success',
        });
    }

    @Watch('$route', { immediate: true, deep: true })
    public onUrlChange(): void {
        this.$nextTick(() => {
            this.isShow = true;

            this.$nextTick(async () => {
                // スクロール位置復元を許可
                await this.scrollState.emitDoneGetData();
            });
        });
    }
}

export default toNative(GuideSizeSetting);
</script>

<style lang="sass" scoped>
.guide-size-page
    max-width: 800px
    padding-block-end: 16px

.size-selector
    width: 108px
    max-width: 100%

@media (min-width: 600px)
    .guide-size-setting
        display: grid
        grid-template-columns: repeat(2, minmax(0, 1fr))
        gap: 16px

        > .settings-section
            margin-block-start: 0
</style>
