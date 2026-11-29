<template>
    <div>
        <ReservesTableItems v-if="isTable === true" :reserves="reserves" v-model:isEditMode="isEditMode" v-on:selected="selected"></ReservesTableItems>
        <v-card v-else class="mx-auto">
            <ReservesCard :reserves="reserves" :flat="true" v-model:isEditMode="isEditMode" v-on:selected="selected"></ReservesCard>
        </v-card>
    </div>
</template>

<script lang="ts">
import ReservesCard from '@/components/reserves/ReservesCard.vue';
import ReservesTableItems from '@/components/reserves/ReservesTableItems.vue';
import { ReserveStateData } from '@/model/state/reserve/IReserveStateUtil';
import ResizeObserver from 'resize-observer-polyfill';
import container from '@/model/ModelContainer';
import IToruState from '@/model/state/toru/IToruState';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

@Component({
    components: {
        ReservesCard,
        ReservesTableItems,
    },
})
class ReserveItems extends Vue {
    @Prop({ required: true })
    public reserves!: ReserveStateData[];

    @Prop({ required: true })
    public isEditMode!: boolean;

    public isTable: boolean = false;

    private toruState: IToruState = container.get<IToruState>('IToruState');

    /**
     * 予約一覧が変わったら、表示中の番組のトル数を取得する (取得済みは再取得しない)
     */
    @Watch('reserves', { immediate: true })
    public onChangeReserves(): void {
        if (this.toruState.isEnabled() === false) return;
        const ids: number[] = [];
        for (const reserve of this.reserves) {
            if (reserve.reserveItem.programId !== undefined) ids.push(reserve.reserveItem.programId);
        }
        if (ids.length === 0) return;
        this.toruState
            .fetchStatus()
            .then(() => this.toruState.fetchCounts(ids))
            .catch(err => console.error(err));
    }

    private resizeObserver: ResizeObserver | null = null;

    public mounted(): void {
        // set resize observer
        this.resizeObserver = new ResizeObserver(() => {
            this.isTable = this.$el.clientWidth >= 900;
        });
        if (this.resizeObserver !== null) {
            this.resizeObserver.observe(this.$el);
        }
    }

    public beforeUnmount(): void {
        // disconnect resize observer
        if (this.resizeObserver !== null) {
            this.resizeObserver.disconnect();
        }
    }

    public selected(reserveId: apid.ReserveId): void {
        this.$emit('selected', reserveId);
    }
}

export default toNative(ReserveItems);
</script>
