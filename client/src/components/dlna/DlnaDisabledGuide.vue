<template>
    <v-container class="dlna-guide">
        <v-card variant="outlined" class="pa-4">
            <div class="text-subtitle-1 mb-2">外部機器 (DLNA) は無効です</div>
            <p class="text-body-2 mb-3">
                DLNA の録画機を探して番組を取り込むには、サーバ側で機能を有効にする必要があります。有効にするまでこの画面の機能は表示されません。
            </p>
            <div class="text-subtitle-2 mb-1">設定の手順</div>
            <ol class="text-body-2 pl-4 mb-3">
                <li v-for="(step, index) in steps" :key="index" class="mb-1">{{ step }}</li>
            </ol>
            <p class="text-caption text-medium-emphasis mb-0">
                詳しくは doc/conf-manual.md の dlna の項目を参照してください。
            </p>
        </v-card>
    </v-container>
</template>

<script lang="ts">
import { DLNA_SETUP_STEPS } from '@/util/DlnaStatusView';
import { Component, Vue, toNative } from 'vue-facing-decorator';

@Component({})
class DlnaDisabledGuide extends Vue {
    get steps(): readonly string[] {
        return DLNA_SETUP_STEPS;
    }
}

export default toNative(DlnaDisabledGuide);
</script>
