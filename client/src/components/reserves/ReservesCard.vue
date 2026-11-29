<template>
    <div v-bind:class="{ 'needs-decoration': !!needsDecoration, 'is-dark': isDark }">
        <v-card v-for="reserve in reserves" v-bind:key="reserve.reserveItem.id" v-bind:class="getClass(reserve)" class="reserve-card mx-auto" :variant="flat ? 'flat' : 'elevated'" style="cursor: pointer">
            <v-list-item class="px-3" three-line>
                <div style="width: 100%" v-on:click="clickItem(reserve)">
                    <div class="v-list-item-content">
                        <div class="d-flex">
                            <div class="text-subtitle-1 font-weight-black">
                                <v-icon v-if="reserve.display.isRule === true" class="reserve-icon">mdi-calendar</v-icon>
                                <v-icon v-else class="reserve-icon">mdi-timer-outline</v-icon>
                                <span class="pt-1 pl-1">{{ reserve.display.name }}</span>
                            </div>
                            <v-spacer></v-spacer>
                            <ReserveMenu v-if="isEditMode === false" :reserveItem="reserve.reserveItem" :disableEdit="disableEdit"></ReserveMenu>
                        </div>
                        <div class="text-subtitle-2 font-weight-light">{{ reserve.display.channelName }}</div>
                        <div class="text-caption font-weight-light mb-2">
                            {{ reserve.display.day }}({{ reserve.display.dow }}) {{ reserve.display.startTime }} ~
                            <span v-bind:class="{ 'text-error font-weight-bold': reserve.reserveItem.isTimeUndefined === true }">{{ reserve.display.endTime }}</span>
                            ({{ reserve.display.duration }}分)
                        </div>
                        <ReserveScheduleStatus :reserveItem="reserve.reserveItem" class="d-block mb-2"></ReserveScheduleStatus>
                        <div v-if="formatEstimatedSize(reserve.reserveItem.estimatedSize) !== null" class="text-caption text-medium-emphasis mb-1">{{ formatEstimatedSize(reserve.reserveItem.estimatedSize) }}</div>
                        <ToruBadge :item="getToruItem(reserve)" :compact="true" :hideUnavailable="true" class="mt-1"></ToruBadge>
                        <div class="text-body-2 font-weight-light">{{ reserve.display.description }}</div>
                    </div>
                </div>
            </v-list-item>
        </v-card>
        <ReserveDialog v-model:isOpen="isOpenDialog" :reserve="dialogReserve"></ReserveDialog>
    </div>
</template>

<script lang="ts">
import ToruBadge from '@/components/toru/ToruBadge.vue';
import { ToruCountItem } from '@/model/api/toru/ToruTypes';
import IToruState from '@/model/state/toru/IToruState';
import container from '@/model/ModelContainer';
import ReserveDialog from '@/components/reserves/ReserveDialog.vue';
import ReserveMenu from '@/components/reserves/ReserveMenu.vue';
import ReserveScheduleStatus from '@/components/reserves/ReserveScheduleStatus.vue';
import { ReserveStateData } from '@/model/state/reserve/IReserveStateUtil';
import EstimatedSizeUtil from '@/util/EstimatedSizeUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

@Component({
    components: {
        ReserveMenu,
        ReserveDialog,
        ReserveScheduleStatus,
        ToruBadge,
    },
})
class ReservesCard extends Vue {
    public formatEstimatedSize(size: number | undefined): string | null {
        return EstimatedSizeUtil.format(size);
    }

    // 番組表 (Guide.vue) と同じ衝突・スキップ色をダークモードでも使うための判定
    get isDark(): boolean {
        return this.$vuetify.theme.global.current.dark;
    }

    @Prop({
        required: true,
    })
    public reserves!: ReserveStateData[];

    @Prop({ required: true })
    public isEditMode!: boolean;

    @Prop({ required: false })
    public needsDecoration: boolean | undefined;

    @Prop({ required: false })
    public disableEdit: boolean | undefined;

    @Prop({ required: false })
    public flat: boolean | undefined;

    public isOpenDialog: boolean = false;
    private toruState: IToruState = container.get<IToruState>('IToruState');

    /**
     * 予約の番組のトル数 (未取得・時刻指定予約は undefined)
     * @param reserve: ReserveStateData
     * @return ToruCountItem | undefined
     */
    public getToruItem(reserve: ReserveStateData): ToruCountItem | undefined {
        const programId = reserve.reserveItem.programId;
        return programId === undefined ? undefined : this.toruState.getCount(programId);
    }
    public dialogReserve: ReserveStateData | null = null;

    public getClass(reserve: ReserveStateData): any {
        const result: any = {};

        if (!!this.flat === false) {
            result['my-3'] = true;
        }

        if (reserve.reserveItem.isSkip === true) {
            result.skip = true;
        } else if (reserve.reserveItem.isConflict === true) {
            result.conflict = true;
        } else if (reserve.reserveItem.isOverlap === true) {
            result.overlap = true;
        } else {
            result.reserve = true;
        }

        if (reserve.isSelected === true) {
            result['selected-color'] = true;
        }

        return result;
    }

    public clickItem(reserve: ReserveStateData): void {
        if (this.isEditMode === true) {
            this.$emit('selected', reserve.reserveItem.id);

            return;
        }

        this.dialogReserve = reserve;
        this.isOpenDialog = true;
    }
}

export default toNative(ReservesCard);
</script>

<style lang="sass" scoped>
.reserve-card
    &.selected-color
        > .v-list-item
            color: white !important
.needs-decoration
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
        .conflict
            background-color: #f6c90e
        .skip
            background-color: #717171
        .overlap
            background-color: #717171

.reserve-icon
    font-size: 20px !important
    padding-bottom: 2px
</style>
