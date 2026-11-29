<template>
    <v-card class="my-2" :class="[program.display.reserveType, { 'is-dark': isDark }]" v-on:click="openDetail">
        <v-list-item three-line>
            <div class="v-list-item-content">
                <div class="text-subtitle-1 font-weight-black">{{ program.display.name }}</div>
                <div class="text-subtitle-2 font-weight-light">{{ program.display.channelName }}</div>
                <div class="text-caption font-weight-light mb-2">
                    {{ program.display.day }}({{ program.display.dow }}) {{ program.display.startTime }} ~ {{ program.display.endTime }} ({{ program.display.duration }}分)
                </div>
                <div class="text-body-2 text-grey-darken-2">{{ program.display.description }}</div>
                <ToruBadge v-if="toruAvailable" :item="toruItem" :compact="true" class="mt-1"></ToruBadge>
            </div>
        </v-list-item>
    </v-card>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import IGuideProgramDialogState from '@/model/state/guide/IGuideProgramDialogState';
import ToruBadge from '@/components/toru/ToruBadge.vue';
import { ToruCountItem } from '@/model/api/toru/ToruTypes';
import { SearchResultItem } from '@/model/state/search/ISearchState';
import IToruState from '@/model/state/toru/IToruState';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

@Component({
    components: { ToruBadge },
})
class SearchResultCard extends Vue {
    private toruState: IToruState = container.get<IToruState>('IToruState');

    /**
     * 取得済みのトル数。未取得は undefined (表示側で「未取得」と出す)
     */
    get toruItem(): ToruCountItem | undefined {
        return this.toruState.getCount(this.program.program.id);
    }

    /**
     * トル数機能が有効な間だけ表示する
     */
    get toruAvailable(): boolean {
        return this.toruState.isEnabled();
    }

    // 番組表 (Guide.vue) と同じ衝突・スキップ色をダークモードでも使うための判定
    get isDark(): boolean {
        return this.$vuetify.theme.global.current.dark;
    }

    @Prop({ required: true })
    public program!: SearchResultItem;

    private dialogState: IGuideProgramDialogState = container.get<IGuideProgramDialogState>('IGuideProgramDialogState');

    public openDetail(): void {
        this.dialogState.open({
            channel: this.program.channel,
            program: this.program.program,
            reserve: this.program.reserve,
        });
    }
}

export default toNative(SearchResultCard);
</script>

<style lang="sass" scoped>

.reserve
    border: 4px solid red
.conflict
    background-color: #fffd6b
    border: 4px solid red
    border-style: dashed
.skip
    background-color: #aaa
.overlap
    text-decoration: line-through
    background-color: #aaa
    color: black

// 番組表 (Guide.vue) と同じダークモード配色
&.is-dark
    &.conflict
        background-color: #f6c90e
    &.skip
        background-color: #717171
    &.overlap
        background-color: #717171
</style>
