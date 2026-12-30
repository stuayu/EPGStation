<template>
    <v-card v-if="visible === true" variant="outlined" class="mb-4 edcb-epgdiff-panel" data-testid="edcb-epgdiff">
        <v-card-title class="text-subtitle-1">EDCB と EPGStation の番組表の差</v-card-title>
        <v-card-text>
            <div class="text-body-2 text-medium-emphasis mb-3">
                今後の番組を、局ごとにイベント ID と開始時刻で突き合わせ、片方にしかない番組を調べます (読み取り専用)。EDCB へ局を順に問い合わせるため、数十秒かかることがあります。
            </div>
            <div class="d-flex flex-wrap align-center ga-2 mb-3">
                <v-btn-toggle v-model="hours" mandatory density="compact" variant="outlined" divided aria-label="比べる時間" :disabled="loading === true">
                    <v-btn v-for="h in hourChoices" :key="h" :value="h" size="small">{{ h }} 時間</v-btn>
                </v-btn-toggle>
                <v-btn color="primary" variant="tonal" :loading="loading === true" :disabled="loading === true" v-on:click="onCheck">確認する</v-btn>
            </div>

            <v-alert v-if="errorMessage !== ''" type="warning" density="compact" variant="tonal" class="mb-2">{{ errorMessage }}</v-alert>

            <template v-if="summary !== null && diff !== null">
                <v-chip :color="summary.color" variant="tonal" class="mb-2" role="status" :prepend-icon="summary.mismatchChannels > 0 ? 'mdi-alert-circle-outline' : 'mdi-check-circle-outline'">
                    {{ summary.text }}
                </v-chip>
                <ul class="diff-list">
                    <li v-for="service in mismatches" :key="service.channelId" class="diff-item">
                        <div class="text-body-2 font-weight-medium">{{ service.name }}</div>
                        <div class="text-caption text-medium-emphasis">EDCB {{ service.edcbCount }} 件 / EPGStation {{ service.epgstationCount }} 件</div>
                        <div v-if="service.onlyEdcbCount > 0" class="mt-1">
                            <v-chip size="x-small" variant="flat" color="primary">EDCB だけ {{ service.onlyEdcbCount }}</v-chip>
                            <div v-for="event in service.onlyEdcb" :key="`e${event.eventId}-${event.startAt}`" class="text-caption diff-event">{{ formatEvent(event) }}</div>
                            <div v-if="service.onlyEdcbCount > service.onlyEdcb.length" class="text-caption text-medium-emphasis diff-event">ほか {{ service.onlyEdcbCount - service.onlyEdcb.length }} 件</div>
                        </div>
                        <div v-if="service.onlyEpgstationCount > 0" class="mt-1">
                            <v-chip size="x-small" variant="flat" color="secondary">EPGStation だけ {{ service.onlyEpgstationCount }}</v-chip>
                            <div v-for="event in service.onlyEpgstation" :key="`p${event.eventId}-${event.startAt}`" class="text-caption diff-event">{{ formatEvent(event) }}</div>
                            <div v-if="service.onlyEpgstationCount > service.onlyEpgstation.length" class="text-caption text-medium-emphasis diff-event">
                                ほか {{ service.onlyEpgstationCount - service.onlyEpgstation.length }} 件
                            </div>
                        </div>
                    </li>
                </ul>
            </template>
        </v-card-text>
    </v-card>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import {
    describeEdcbControlError,
    EDCB_EPG_DIFF_HOURS,
    EdcbEpgDiffSummary,
    formatEdcbEventTime,
    pickEdcbEpgDiffMismatches,
    shouldShowEdcbInfoPanels,
    summarizeEdcbEpgDiff,
} from '@/util/EdcbViewUtil';
import { isOfflineStartup } from '@/util/OfflineStartup';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/**
 * EDCB と EPGStation の番組表の差の欄 (EDCB 連携ページ)。ボタンを押したときだけ調べる (EDCB への問い合わせが重いため自動では調べない)。
 * edcb.allowControl が true のときだけ出す
 */
@Component({})
class EdcbEpgDiffPanel extends Vue {
    private apiModel: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');

    public visible: boolean = false;
    public hours: number = 3;
    public readonly hourChoices = EDCB_EPG_DIFF_HOURS;
    public loading: boolean = false;
    public errorMessage: string = '';
    public diff: apid.EdcbEpgDiff | null = null;

    get summary(): EdcbEpgDiffSummary | null {
        return this.diff === null ? null : summarizeEdcbEpgDiff(this.diff);
    }

    get mismatches(): apid.EdcbEpgDiffService[] {
        return this.diff === null ? [] : pickEdcbEpgDiffMismatches(this.diff);
    }

    public formatEvent(event: apid.EdcbEpgDiffEvent): string {
        return `${formatEdcbEventTime(event.startAt).slice(0, -3)} ${event.title !== '' ? event.title : '(番組名なし)'}`;
    }

    public async mounted(): Promise<void> {
        if (isOfflineStartup() === true) return;
        try {
            this.visible = shouldShowEdcbInfoPanels(await this.apiModel.getStatus());
        } catch (err) {
            console.error(err);
            this.visible = false;
        }
    }

    /**
     * 番組表の差を調べる。実行中は二重に押せない
     */
    public async onCheck(): Promise<void> {
        if (this.loading === true) return;
        this.loading = true;
        this.errorMessage = '';
        try {
            this.diff = await this.apiModel.getControlEpgDiff({ hours: this.hours });
        } catch (err) {
            console.error(err);
            this.errorMessage = describeEdcbControlError(err).message;
        } finally {
            this.loading = false;
        }
    }
}

export default toNative(EdcbEpgDiffPanel);
</script>

<style lang="sass" scoped>
.diff-list
    list-style: none
    padding: 0
    margin: 0

.diff-item
    padding: 6px 0
    border-top: 1px solid rgba(128, 128, 128, 0.2)

.diff-event
    margin-left: 4px
    overflow-wrap: anywhere
</style>
