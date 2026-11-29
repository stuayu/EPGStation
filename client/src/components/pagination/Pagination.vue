<template>
    <div>
        <v-pagination
            v-if="total > pageSize"
            v-model="page"
            :circle="false"
            :length="totalPages"
            :total-visible="totalVisible"
            :show-first-last-page="showFirstLastPage"
            @update:model-value="onMovePage"
            class="normal px-1"
        ></v-pagination>
        <div class="mobile">
            <MobilePagination :pageSize="pageSize" :total="total" :showFirstLastPage="showFirstLastPage"></MobilePagination>
        </div>
    </div>
</template>

<script lang="ts">
import MobilePagination from '@/components/pagination/MobilePagination.vue';
import Util from '@/util/Util';
import { cloneDeep } from 'lodash';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

@Component({
    components: {
        MobilePagination,
    },
})
class Pagination extends Vue {
    // 1 ページごとの最大表示件数
    @Prop({
        required: true,
    })
    public pageSize!: number;

    // 総件数
    @Prop({
        required: true,
    })
    public total!: number;

    // 先頭・最終ページへ飛ぶボタンを出すか (ページ数が多い画面用)
    @Prop({
        required: false,
        default: false,
    })
    public showFirstLastPage!: boolean;

    /**
     * pagination page
     */
    get page(): number {
        return Util.getPageNum(this.$route);
    }

    /**
     * pagination page
     */
    set page(value: number) {}

    /**
     * 表示するページ番号の数。狭い幅では先頭・最終・前後のボタンを含めても横幅に収まる数へ減らす
     * (768px で 12 件のまま出すと前後のボタンが画面の外へ出る)
     */
    get totalVisible(): number {
        if (this.$vuetify.display.smAndDown) return 5;
        if (this.$vuetify.display.mdAndDown) return 7;
        return 12;
    }

    get totalPages(): number {
        if (this.total === 0) {
            return 1;
        }

        return Math.ceil(this.total / this.pageSize);
    }

    /**
     * pagination 変更時呼ばれる
     */
    public onMovePage(newPage: number): void {
        const query = cloneDeep(this.$route.query);
        query.page = newPage.toString(10);

        Util.move(this.$router, {
            path: this.$route.path,
            query: query,
        });
    }
}

export default toNative(Pagination);
</script>

<style lang="sass" scoped>
$change-width: 500px

.normal
    display: block
.mobile
    display: none

@media screen and (max-width: $change-width)
    .normal
        display: none
    .mobile
        display: block
</style>
