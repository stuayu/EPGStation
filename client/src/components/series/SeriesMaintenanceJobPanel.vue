<template>
    <div class="series-maintenance-panel">
        <div class="text-subtitle-1 mb-1">{{ title }}</div>
        <div class="text-caption text-medium-emphasis mb-2">{{ description }}</div>

        <v-alert v-if="disabled === true" type="info" density="compact" variant="tonal">
            この機能は無効です (設定 {{ featureKey }} を有効にすると使えます)
        </v-alert>

        <template v-else-if="status !== null">
            <div class="d-flex align-center flex-wrap ga-2 mb-2">
                <v-chip size="small" :color="stateColorValue" variant="flat">{{ stateLabel }}</v-chip>
                <span class="text-body-2">対象: {{ scopeLabel }}</span>
            </div>

            <!-- 進捗。未実行のときは出さない (対象件数が 0 の状態を 0 % として見せないため) -->
            <div v-if="status.state !== 'idle'" class="mb-2">
                <v-progress-linear
                    :model-value="progress"
                    height="20"
                    :color="status.state === 'failed' ? 'error' : 'primary'"
                    :striped="status.state === 'running'"
                    rounded
                >
                    <template #default>{{ progressLabel }}</template>
                </v-progress-linear>
            </div>

            <!-- 件数 (値が無い件数は「—」) -->
            <div v-if="status.state !== 'idle'" class="counts d-flex flex-wrap ga-2 mb-2">
                <div v-for="c in counts" :key="c.label" class="count-item">
                    <div class="text-caption text-medium-emphasis">{{ c.label }}</div>
                    <div class="text-body-1 font-weight-medium">{{ c.value }}</div>
                    <div v-if="c.hint !== null" class="text-caption text-medium-emphasis count-item__hint">{{ c.hint }}</div>
                </div>
            </div>

            <div class="text-body-2 mb-1">最終実行: {{ lastRunLabel }}</div>
            <div class="text-body-2 mb-1">次回実行予定: {{ nextRunLabel }}</div>
            <v-alert v-if="status.limitReached === true" type="info" density="compact" variant="tonal" class="mb-2">
                1 回の上限件数に達したため、残りは次回以降の実行で処理します
            </v-alert>
            <v-alert v-if="status.error" type="error" density="compact" variant="tonal" class="mb-2">{{ status.error }}</v-alert>
            <v-alert v-if="otherBusy === true && status.state !== 'running'" type="info" density="compact" variant="tonal" class="mb-2">
                他の保守ジョブが実行中のため、開始できません
            </v-alert>

            <div class="d-flex flex-wrap ga-2">
                <v-btn color="primary" variant="outlined" :loading="starting" :disabled="startDisabled" @click="onStart">{{ startLabel }}</v-btn>
                <v-btn color="error" variant="outlined" :disabled="cancelDisabled" @click="onCancel">キャンセル</v-btn>
            </div>
        </template>
    </div>
</template>

<script lang="ts">
import SeriesMaintenanceUtil, { MaintenanceJobKind, MaintenanceStatusInput } from '@/util/SeriesMaintenanceUtil';
import DateUtil from '@/util/DateUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * 不足情報の自動修復・録画品質の自動検査の状態表示と開始・キャンセル操作。
 * 状態はサーバの status (props.status) をそのまま映す。進捗はローカルで推測しない
 */
@Component({})
class SeriesMaintenanceJobPanel extends Vue {
    @Prop({ required: true })
    public title!: string;

    @Prop({ required: true })
    public description!: string;

    @Prop({ required: true })
    public kind!: MaintenanceJobKind;

    @Prop({ required: true })
    public startLabel!: string;

    // サーバの status (未取得のときは null)
    @Prop({ required: true })
    public status!: MaintenanceStatusInput | null;

    // 機能が無効 (404)
    @Prop({ required: false, default: false })
    public disabled!: boolean;

    // 開始リクエストを送信中
    @Prop({ required: false, default: false })
    public starting!: boolean;

    // 他の保守ジョブが実行中
    @Prop({ required: false, default: false })
    public otherBusy!: boolean;

    get featureKey(): string {
        return this.kind === 'repair' ? 'seriesRepair' : 'seriesQualityInspection';
    }

    get stateLabel(): string {
        return SeriesMaintenanceUtil.stateText(this.status?.state);
    }

    get stateColorValue(): string | undefined {
        return SeriesMaintenanceUtil.stateColor(this.status?.state);
    }

    get scopeLabel(): string {
        return SeriesMaintenanceUtil.scopeText(this.status?.scope ?? null);
    }

    get progress(): number {
        return SeriesMaintenanceUtil.progressPercent(this.status?.processed ?? null, this.status?.total ?? null);
    }

    get progressLabel(): string {
        return SeriesMaintenanceUtil.progressText(this.status?.processed ?? null, this.status?.total ?? null);
    }

    get counts() {
        if (this.status === null) return [];
        return SeriesMaintenanceUtil.countItems(this.kind, this.status);
    }

    get lastRunLabel(): string {
        return SeriesMaintenanceUtil.lastRunText(this.status?.lastRunAt ?? null, ms => DateUtil.format(new Date(ms), 'yyyy/MM/dd hh:mm:ss'));
    }

    get nextRunLabel(): string {
        return SeriesMaintenanceUtil.nextRunText(this.status?.nextRunAt ?? null, Date.now(), ms => DateUtil.format(new Date(ms), 'yyyy/MM/dd hh:mm:ss'));
    }

    get startDisabled(): boolean {
        return !SeriesMaintenanceUtil.canStart({
            state: this.status?.state,
            starting: this.starting,
            otherBusy: this.otherBusy,
            disabled: this.disabled,
        });
    }

    get cancelDisabled(): boolean {
        return !SeriesMaintenanceUtil.canCancel(this.status?.state);
    }

    public onStart(): void {
        this.$emit('start');
    }

    public onCancel(): void {
        this.$emit('cancel');
    }
}

export default toNative(SeriesMaintenanceJobPanel);
</script>

<style scoped>
.count-item {
    flex: 1 1 120px;
    min-width: 0;
    max-width: 100%;
}

.count-item__hint {
    white-space: normal;
}

.series-maintenance-panel {
    min-width: 0;
    max-width: 100%;
}
</style>
