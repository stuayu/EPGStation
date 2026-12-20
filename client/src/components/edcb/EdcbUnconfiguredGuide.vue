<template>
    <v-card variant="outlined" class="pa-4 mb-3">
        <div class="text-subtitle-1 mb-2">{{ guide.title }}</div>
        <p class="text-body-2 mb-3">
            EDCB の予約と録画情報を読むには、サーバ側で EDCB の WebAPI の URL を設定する必要があります。未設定のあいだは EDCB API が 503 を返します。
        </p>
        <div class="text-subtitle-2 mb-1">設定の手順</div>
        <ol class="text-body-2 pl-4 mb-3">
            <li v-for="(step, index) in guide.steps" :key="index" class="mb-1">{{ step }}</li>
        </ol>
        <div class="d-flex align-center ga-2 flex-wrap">
            <v-btn v-if="guide.linkTo !== null" size="small" color="primary" variant="flat" :to="guide.linkTo">{{ guide.linkText }}</v-btn>
            <v-btn size="small" variant="outlined" :loading="loading" v-on:click="$emit('retry')">再試行</v-btn>
        </div>
        <p class="text-caption text-medium-emphasis mb-0 mt-3">詳しくは doc/conf-manual.md の edcb の項目を参照してください。</p>
    </v-card>
</template>

<script lang="ts">
import { describeEdcbSetupGuide } from '@/util/EdcbViewUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

@Component({})
class EdcbUnconfiguredGuide extends Vue {
    /** 利用者がサーバー設定を開けるか (管理者かつサーバー設定が有効) */
    @Prop({ required: true })
    public canOpenSettings!: boolean;

    @Prop({ required: false, default: false })
    public loading!: boolean;

    get guide(): ReturnType<typeof describeEdcbSetupGuide> {
        return describeEdcbSetupGuide(this.canOpenSettings);
    }
}

export default toNative(EdcbUnconfiguredGuide);
</script>
