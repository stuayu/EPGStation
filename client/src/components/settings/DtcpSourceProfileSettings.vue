<template>
    <div data-testid="dtcp-source-profile-settings">
        <v-alert type="info" density="compact" class="mb-3">保護送出は無効です。この画面ではプロファイルの参照だけを保存します。</v-alert>
        <p v-if="!permitted" class="text-body-2">認証が有効な場合は、変更にシステム管理者の権限が必要です。</p>
        <template v-else>
            <p v-if="loading" role="status">設定を読み込み中です。</p>
            <p v-if="error" role="alert" class="text-error">{{ error }}</p>
            <template v-if="settings !== null">
                <p v-if="noProfiles" class="text-body-2 mb-2">送出用のプロファイルがありません。受信用の登録は流用しません。</p>
                <p v-if="settings.hasUnavailableSelection" role="status" class="text-body-2 mb-2">使用できなくなった参照があります。未選択の状態で保存すると解除されます。</p>
                <label class="profile-control" :for="'authentication-' + id">
                    <span>機器認証用プロファイル</span>
                    <select :id="'authentication-' + id" v-model="authentication" :disabled="saving || authenticationOptions.length === 0">
                        <option :value="null">未選択</option>
                        <option v-for="option in authenticationOptions" :key="option.value" :value="option.value">{{ option.title }}</option>
                    </select>
                </label>
                <label class="profile-control" :for="'output-' + id">
                    <span>保護送出用プロファイル</span>
                    <select :id="'output-' + id" v-model="output" :disabled="saving || outputOptions.length === 0">
                        <option :value="null">未選択</option>
                        <option v-for="option in outputOptions" :key="option.value" :value="option.value">{{ option.title }}</option>
                    </select>
                </label>
                <v-btn color="primary" :loading="saving" :disabled="!changed" @click="save">参照を保存</v-btn>
                <p v-if="saved" role="status" class="text-body-2 mt-2">参照を保存しました。保護送出は無効のままです。</p>
            </template>
            <v-btn v-else-if="!loading" variant="outlined" @click="load">再読み込み</v-btn>
        </template>
    </div>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import type { DtcpSourceSettings, DtcpSourceProfileReference } from '../../../../api';
import type ISystemSettingApiModel from '@/model/api/config/ISystemSettingApiModel';
import container from '@/model/ModelContainer';

const id = useId();
const props = defineProps<{ permitted: boolean }>();
const api = container.get<ISystemSettingApiModel>('ISystemSettingApiModel');
const settings = ref<DtcpSourceSettings | null>(null);
const authentication = ref<string | null>(null);
const output = ref<string | null>(null);
const loading = ref(false);
const saving = ref(false);
const saved = ref(false);
const error = ref('');
let version = 0;

const referenceKey = (value: DtcpSourceProfileReference): string => value.mode + '/' + value.profileRef;
const key = (value: DtcpSourceProfileReference | null): string | null => (value === null ? null : referenceKey(value));
const optionsFor = (purpose: keyof DtcpSourceSettings['options']) =>
    (settings.value?.options[purpose] ?? []).map(value => ({
        title: (value.mode === 'shared' ? '共用' : '個別') + '：' + value.profileRef,
        value: referenceKey(value),
    }));
const authenticationOptions = computed(() => optionsFor('deviceAuthentication'));
const outputOptions = computed(() => optionsFor('protectedOutput'));
const noProfiles = computed(() => authenticationOptions.value.length === 0 && outputOptions.value.length === 0);
const changed = computed(
    () =>
        settings.value !== null &&
        (settings.value.hasUnavailableSelection ||
            authentication.value !== key(settings.value.selection.deviceAuthentication) ||
            output.value !== key(settings.value.selection.protectedOutput)),
);

function apply(next: DtcpSourceSettings): void {
    settings.value = next;
    authentication.value = key(next.selection.deviceAuthentication);
    output.value = key(next.selection.protectedOutput);
}

async function load(): Promise<void> {
    if (!props.permitted) return;
    const request = ++version;
    loading.value = true;
    saved.value = false;
    error.value = '';
    try {
        const next = await api.getDtcpSourceSettings();
        if (request === version) apply(next);
    } catch {
        if (request === version) error.value = '送出プロファイルの設定を読み込めませんでした。';
    } finally {
        if (request === version) loading.value = false;
    }
}

async function save(): Promise<void> {
    if (!props.permitted || !settings.value || !changed.value || saving.value) return;
    const request = version;
    const lookup = (purpose: keyof DtcpSourceSettings['options'], selected: string | null) =>
        settings.value?.options[purpose].find(reference => key(reference) === selected) ?? null;
    saving.value = true;
    saved.value = false;
    error.value = '';
    try {
        const next = await api.saveDtcpSourceSettings({
            deviceAuthentication: lookup('deviceAuthentication', authentication.value),
            protectedOutput: lookup('protectedOutput', output.value),
        });
        if (request === version) {
            apply(next);
            saved.value = true;
        }
    } catch {
        if (request === version) error.value = '参照を保存できませんでした。ページを開き直して選択肢を確認してください。';
    } finally {
        if (request === version) saving.value = false;
    }
}

watch(
    () => props.permitted,
    allowed => {
        if (allowed) {
            void load();
            return;
        }
        version++;
        settings.value = null;
        authentication.value = null;
        output.value = null;
        loading.value = saving.value = saved.value = false;
        error.value = '';
    },
    { immediate: true },
);
watch(
    [authentication, output],
    () => {
        saved.value = false;
    },
    { flush: 'sync' },
);
</script>

<style scoped>
.profile-control {
    display: grid;
    gap: 0.25rem;
    max-width: 28rem;
    margin-bottom: 0.75rem;
}
.profile-control select {
    appearance: auto;
    min-width: 0;
    width: 100%;
    min-height: 44px;
    padding: 0.25rem 0.5rem;
    border: 1px solid rgba(var(--v-theme-on-surface), 0.6);
    border-radius: 0.25rem;
    background: rgb(var(--v-theme-surface));
    color: rgb(var(--v-theme-on-surface));
}
.profile-control select:focus-visible {
    outline: 2px solid rgb(var(--v-theme-primary));
    outline-offset: 2px;
}
.profile-control select:disabled {
    opacity: 0.6;
}
</style>
