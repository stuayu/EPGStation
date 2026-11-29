<template>
    <div class="widget-status d-flex align-center justify-center text-center pa-4" role="status" :data-state="state">
        <v-progress-circular v-if="state === 'loading'" indeterminate size="24"></v-progress-circular>
        <div v-else class="text-body-2 text-medium-emphasis">{{ message }}</div>
    </div>
</template>

<script lang="ts">
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * ウィジェットの状態表示 (読み込み中・空・機能無効・権限なし・取得失敗)
 * 表示内容は利用者に必要な情報だけにする (権限の有無や API の詳細は出さない)
 */
@Component({})
class WidgetStatus extends Vue {
    @Prop({ required: true })
    public state!: 'loading' | 'empty' | 'disabled' | 'forbidden' | 'error';

    @Prop({ default: '' })
    public message!: string;
}

export default toNative(WidgetStatus);
</script>

<style lang="sass" scoped>
.widget-status
    min-height: 64px
    width: 100%
</style>
