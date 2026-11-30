<template>
    <div class="widget-status" role="status" :data-state="state" :aria-busy="state === 'loading' ? 'true' : 'false'">
        <!-- 読み込み中は回転ではなくスケルトンで行の形を先に見せる (内容が届いたときの高さのずれを減らす) -->
        <div v-if="state === 'loading'" class="widget-status__skeleton" aria-label="読み込み中">
            <v-skeleton-loader type="list-item-two-line, list-item-two-line" class="widget-status__skeleton-body"></v-skeleton-loader>
        </div>
        <div v-else class="widget-status__empty d-flex flex-column align-center justify-center text-center">
            <v-icon size="28" class="widget-status__icon" aria-hidden="true">{{ icon }}</v-icon>
            <div class="text-body-2 text-medium-emphasis widget-status__message">{{ message }}</div>
        </div>
    </div>
</template>

<script lang="ts">
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * ウィジェットの状態表示 (読み込み中・空・機能無効・権限なし・取得失敗)
 * 表示内容は利用者に必要な情報だけにする (権限の有無や API の詳細は出さない)。
 * 読み込み中は Vuetify のスケルトン、それ以外は状態ごとのアイコンと説明文で示す。
 */
@Component({})
class WidgetStatus extends Vue {
    @Prop({ required: true })
    public state!: 'loading' | 'empty' | 'disabled' | 'forbidden' | 'error';

    @Prop({ default: '' })
    public message!: string;

    /** 状態に合うアイコン (色だけに頼らず形で伝える) */
    get icon(): string {
        switch (this.state) {
            case 'empty':
                return 'mdi-tray-minus';
            case 'disabled':
                return 'mdi-cog-off-outline';
            case 'forbidden':
                return 'mdi-lock-outline';
            case 'error':
                return 'mdi-alert-circle-outline';
            default:
                return 'mdi-information-outline';
        }
    }
}

export default toNative(WidgetStatus);
</script>

<style lang="sass" scoped>
.widget-status
    min-height: 64px
    width: 100%
    padding: 16px
    &__skeleton
        width: 100%
    &__skeleton-body
        background: transparent !important
    &__empty
        gap: 6px
        min-height: 48px
    &__icon
        opacity: 0.55
    &__message
        line-height: 1.5
        overflow-wrap: anywhere
</style>
