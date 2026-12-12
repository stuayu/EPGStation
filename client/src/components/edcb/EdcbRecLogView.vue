<template>
    <div class="edcb-rec-log" data-testid="edcb-rec-log">
        <div v-if="log.samples.length === 0 && log.pids.length === 0 && log.others.length === 0" class="text-body-2 text-medium-emphasis">(ログなし)</div>
        <template v-else>
            <!-- 要約: 信号レベルと最終のドロップ・スクランブル、使った BonDriver -->
            <div class="d-flex flex-wrap ga-2 mb-2">
                <v-chip size="small" variant="tonal" :color="summary.finalDrop > 0 ? 'warning' : 'success'">ドロップ {{ summary.finalDrop }}</v-chip>
                <v-chip size="small" variant="tonal" :color="summary.finalScramble > 0 ? 'warning' : 'success'">スクランブル {{ summary.finalScramble }}</v-chip>
                <v-chip v-if="summary.signalAvg !== null" size="small" variant="tonal">
                    信号 {{ summary.signalMin }}〜{{ summary.signalMax }} (平均 {{ summary.signalAvg }})
                </v-chip>
            </div>
            <div v-if="log.bonDriver !== null" class="text-caption text-medium-emphasis mb-2">使用 BonDriver: {{ log.bonDriver }}</div>

            <!-- 時間経過 (サンプルごとの増加量と信号) -->
            <div v-if="deltas.length > 0" class="mb-3">
                <div class="text-subtitle-2">時間経過</div>
                <table class="log-table">
                    <thead>
                        <tr>
                            <th>時刻</th>
                            <th class="num">ドロップ増加</th>
                            <th class="num">スクランブル増加</th>
                            <th class="num">信号</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="delta in deltas" :key="delta.time" :class="{ 'has-drop': delta.dropDelta > 0 }">
                            <td>{{ delta.time }}</td>
                            <td class="num">{{ delta.dropDelta }}</td>
                            <td class="num">{{ delta.scrambleDelta }}</td>
                            <td class="num">{{ delta.signal === null ? '-' : delta.signal }}</td>
                        </tr>
                    </tbody>
                </table>
                <v-btn v-if="hasMoreSamples === true" size="x-small" variant="text" v-on:click="showAllSamples = true">すべて表示 ({{ allDeltas.length }} 件)</v-btn>
            </div>

            <!-- ドロップのある PID (多い順) -->
            <div v-if="dropPids.length > 0" class="mb-3">
                <div class="text-subtitle-2">ドロップのある PID</div>
                <table class="log-table">
                    <thead>
                        <tr>
                            <th>PID</th>
                            <th>種別</th>
                            <th class="num">ドロップ</th>
                            <th class="num">受信数</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="pid in dropPids" :key="pid.pid">
                            <td>{{ pid.pid }}</td>
                            <td>{{ pid.name !== '' ? pid.name : '-' }}</td>
                            <td class="num">{{ pid.drop }}</td>
                            <td class="num">{{ pid.total.toLocaleString('ja-JP') }}</td>
                        </tr>
                    </tbody>
                </table>
            </div>
            <div v-else-if="log.pids.length > 0" class="text-body-2 text-medium-emphasis mb-3">PID ごとのドロップはありません</div>

            <!-- ほかの行 (EDCB のエラーメッセージなど) -->
            <div v-if="log.others.length > 0">
                <div class="text-subtitle-2">そのほかのメッセージ</div>
                <div v-for="(line, index) in log.others" :key="index" class="text-caption other-line">{{ line }}</div>
            </div>
        </template>
    </div>
</template>

<script lang="ts">
import {
    buildEdcbRecLogDeltas,
    EdcbRecLog,
    EdcbRecLogDelta,
    EdcbRecLogPid,
    EdcbRecLogSummary,
    parseEdcbRecLog,
    pickEdcbRecLogDropPids,
    summarizeEdcbRecLog,
} from '@/util/EdcbRecLogParser';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/** 時間経過を最初に出す件数。多いときは「すべて表示」で開く */
const SAMPLE_LIMIT = 12;
/** ドロップのある PID を出す件数 */
const PID_LIMIT = 8;

/**
 * EDCB の録画中ログ (録画結果の errInfo) の表示。解析した結果を、要約 (ドロップ・スクランブル・信号)、時間経過、
 * ドロップのある PID、そのほかのメッセージに分けて見せる。解析できない行は「そのほかのメッセージ」に出す
 */
@Component({})
class EdcbRecLogView extends Vue {
    @Prop({ required: true }) public text!: string;

    public showAllSamples: boolean = false;

    get log(): EdcbRecLog {
        return parseEdcbRecLog(this.text);
    }

    get summary(): EdcbRecLogSummary {
        return summarizeEdcbRecLog(this.log);
    }

    get allDeltas(): EdcbRecLogDelta[] {
        return buildEdcbRecLogDeltas(this.log.samples);
    }

    get deltas(): EdcbRecLogDelta[] {
        return this.showAllSamples === true ? this.allDeltas : this.allDeltas.slice(0, SAMPLE_LIMIT);
    }

    get hasMoreSamples(): boolean {
        return this.showAllSamples === false && this.allDeltas.length > SAMPLE_LIMIT;
    }

    get dropPids(): EdcbRecLogPid[] {
        return pickEdcbRecLogDropPids(this.log.pids, PID_LIMIT);
    }
}

export default toNative(EdcbRecLogView);
</script>

<style lang="sass" scoped>
.log-table
    width: 100%
    border-collapse: collapse
    font-size: 0.75rem

    th, td
        padding: 2px 6px
        text-align: left
        border-bottom: 1px solid rgba(128, 128, 128, 0.2)

    .num
        text-align: right
        font-variant-numeric: tabular-nums

    tr.has-drop td
        color: rgb(var(--v-theme-warning))

.other-line
    overflow-wrap: anywhere
</style>
