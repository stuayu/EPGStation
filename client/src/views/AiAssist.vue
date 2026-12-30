<template>
    <v-main>
        <TitleBar title="AI アシスト"></TitleBar>
        <v-container class="ai-assist-page">
            <AiAssistDisclosure></AiAssistDisclosure>
            <v-alert v-if="!configReady" type="warning" variant="tonal">サーバーの機能設定を確認できません。AI の操作を隠しています。</v-alert>
            <v-alert v-else-if="enabledFeatures.length === 0" type="info" variant="tonal">
                AI 機能はすべて無効です。サーバー設定の「設定ファイル」から機能ごとに有効化できます。
            </v-alert>
            <template v-else>
                <v-tabs v-model="feature" show-arrows class="mb-4">
                    <v-tab v-if="featureEnabled('naturalSearch')" value="naturalSearch">自然文検索</v-tab>
                    <v-tab v-if="featureEnabled('programSummary')" value="programSummary">番組要約</v-tab>
                    <v-tab v-if="featureEnabled('recordedQuestion')" value="recordedQuestion">録画への質問</v-tab>
                </v-tabs>

                <v-card v-if="feature === 'naturalSearch'" class="mb-4">
                    <v-card-title>自然文から番組を検索</v-card-title>
                    <v-card-text>
                        <v-textarea
                            v-model="searchText"
                            label="検索したい内容"
                            placeholder="今週の深夜アニメで新番組"
                            rows="3"
                            maxlength="2000"
                            @update:model-value="clearPreview"
                        ></v-textarea>
                        <v-btn color="primary" :loading="busy" :disabled="searchText.trim().length === 0" @click="makePreview">送信内容を確認</v-btn>
                        <v-alert v-if="searchOptionJson.length > 0" type="info" variant="tonal" class="mt-4">
                            <div class="text-subtitle-2 mb-2">AI が作った検索条件 (編集できます)</div>
                            <v-textarea v-model="searchOptionJson" label="RuleSearchOption JSON" rows="12" spellcheck="false"></v-textarea>
                            <v-btn variant="outlined" :loading="busy" @click="searchWithEditedOption">この条件で番組を検索</v-btn>
                        </v-alert>
                        <div v-if="searchResults !== null" class="mt-4">
                            <div class="text-subtitle-2 mb-2">検索結果 {{ searchResults.length }} 件</div>
                            <v-list v-if="searchResults.length > 0" density="compact">
                                <v-list-item v-for="program in searchResults" :key="program.id" class="px-0">
                                    <v-list-item-title>{{ program.name }}</v-list-item-title>
                                    <v-list-item-subtitle>{{ formatDate(program.startAt) }}</v-list-item-subtitle>
                                    <template #append>
                                        <v-btn v-if="featureEnabled('programSummary')" size="small" variant="text" @click="summarizeProgram(program.id)">要約</v-btn>
                                    </template>
                                </v-list-item>
                            </v-list>
                            <div v-else class="text-body-2">条件に合う番組はありません。</div>
                        </div>
                    </v-card-text>
                </v-card>

                <v-card v-else-if="feature === 'programSummary'" class="mb-4">
                    <v-card-title>番組を要約</v-card-title>
                    <v-card-text>
                        <v-radio-group v-model="summaryTarget" inline @update:model-value="clearPreview">
                            <v-radio label="番組表の番組" value="program"></v-radio>
                            <v-radio label="録画" value="recorded"></v-radio>
                        </v-radio-group>
                        <v-text-field
                            v-if="summaryTarget === 'program'"
                            v-model="programIdText"
                            label="番組 ID"
                            type="number"
                            min="1"
                            @update:model-value="clearPreview"
                        ></v-text-field>
                        <v-text-field v-else v-model="recordedIdText" label="録画 ID" type="number" min="1" @update:model-value="clearPreview"></v-text-field>
                        <v-textarea v-model="summaryInstruction" label="要約への希望 (任意)" rows="2" maxlength="2000" @update:model-value="clearPreview"></v-textarea>
                        <v-btn color="primary" :loading="busy" :disabled="!hasSummaryTarget" @click="makePreview">送信内容を確認</v-btn>
                    </v-card-text>
                </v-card>

                <v-card v-else-if="feature === 'recordedQuestion'" class="mb-4">
                    <v-card-title>録画字幕について質問</v-card-title>
                    <v-card-text>
                        <v-text-field v-model="recordedIdText" label="録画 ID" type="number" min="1" @update:model-value="clearPreview"></v-text-field>
                        <v-textarea
                            v-model="questionText"
                            label="質問"
                            placeholder="何分ごろに新しい製品の話をしていましたか？"
                            rows="3"
                            maxlength="2000"
                            @update:model-value="clearPreview"
                        ></v-textarea>
                        <v-btn color="primary" :loading="busy" :disabled="recordedIdText.length === 0 || questionText.trim().length === 0" @click="makePreview">
                            送信内容を確認
                        </v-btn>
                    </v-card-text>
                </v-card>

                <v-card v-if="preview !== null" class="mb-4" variant="outlined">
                    <v-card-title>送信内容の確認</v-card-title>
                    <v-card-text>
                        <div class="mb-2">
                            送信先:
                            <code>{{ preview.destination }}</code>
                        </div>
                        <div class="mb-2">
                            モデル:
                            <code>{{ preview.model }}</code>
                            · 入力 {{ preview.inputChars }} / {{ preview.maxInputChars }} 文字
                        </div>
                        <div class="text-caption mb-2">
                            接続認証:
                            {{ preview.apiKeySent ? '設定済み API キーを Authorization ヘッダーで送信' : 'API キーなし' }}
                        </div>
                        <div class="text-caption mb-2">送る項目: {{ preview.sentFields.join('、') }}</div>
                        <div class="text-caption mb-3">送らない項目: {{ preview.notSent.join('、') }}</div>
                        <div v-for="(message, index) in preview.messages" :key="index" class="mb-3">
                            <div class="text-caption font-weight-bold">{{ message.role === 'system' ? 'AI への指示' : '送信する内容' }}</div>
                            <pre class="ai-message">{{ message.content }}</pre>
                        </div>
                        <v-btn color="primary" :loading="busy" @click="runAi">この内容を送信</v-btn>
                    </v-card-text>
                </v-card>

                <v-card v-if="answer !== null" class="mb-4">
                    <v-card-title>{{ feature === 'naturalSearch' ? '検索条件' : 'AI の応答' }}</v-card-title>
                    <v-card-text>
                        <p v-if="answer.length > 0" class="ai-answer">{{ answer }}</p>
                        <div v-if="citationPositionsMs.length > 0" class="d-flex flex-wrap ga-2">
                            <v-btn v-for="positionMs in citationPositionsMs" :key="positionMs" size="small" variant="outlined" :to="recordedWatchLocation(positionMs)">
                                {{ formatPosition(positionMs) }} から再生
                            </v-btn>
                        </div>
                    </v-card-text>
                </v-card>
            </template>
        </v-container>
    </v-main>
</template>

<script lang="ts">
import AiAssistDisclosure from '@/components/aiAssist/AiAssistDisclosure.vue';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import IAiAssistApiModel from '@/model/api/aiAssist/IAiAssistApiModel';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import container from '@/model/ModelContainer';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../api';

@Component({ components: { AiAssistDisclosure, TitleBar } })
class AiAssist extends Vue {
    public feature: apid.AiAssistFeature = 'naturalSearch';
    public searchText = '';
    public summaryTarget: 'program' | 'recorded' = 'program';
    public programIdText = '';
    public recordedIdText = '';
    public summaryInstruction = '';
    public questionText = '';
    public searchOptionJson = '';
    public searchResults: apid.ScheduleProgramItem[] | null = null;
    public answer: string | null = null;
    public citationPositionsMs: number[] = [];
    public preview: apid.AiAssistPreview | null = null;
    public busy = false;
    public configReady = false;
    private configGeneration = 0;
    private requestGeneration = 0;
    private currentOption: apid.AiAssistOption | null = null;
    private api: IAiAssistApiModel = container.get<IAiAssistApiModel>('IAiAssistApiModel');
    private serverConfig: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    get enabledFeatures(): apid.AiAssistFeature[] {
        return (['naturalSearch', 'programSummary', 'recordedQuestion'] as const).filter(feature => this.featureEnabled(feature));
    }

    get hasSummaryTarget(): boolean {
        const value = this.summaryTarget === 'program' ? this.programIdText : this.recordedIdText;
        return Number.isSafeInteger(Number(value)) && Number(value) > 0;
    }

    public featureEnabled(feature: apid.AiAssistFeature): boolean {
        return this.configReady && this.serverConfig.getConfig()?.aiAssist?.[feature] === true;
    }

    @Watch('$route.query', { immediate: true, deep: true })
    public async syncRouteQuery(): Promise<void> {
        const generation = ++this.configGeneration;
        this.configReady = false;
        this.clearPreview();
        try {
            await this.serverConfig.fetchConfig();
        } catch {
            if (generation === this.configGeneration) console.error('AI assist configuration fetch failed');
            return;
        }
        if (generation !== this.configGeneration) return;
        this.configReady = true;
        const requested = this.$route.query.feature;
        const isFeature = requested === 'naturalSearch' || requested === 'programSummary' || requested === 'recordedQuestion';
        if (isFeature && this.featureEnabled(requested)) this.feature = requested;
        else if (!this.featureEnabled(this.feature)) this.feature = this.enabledFeatures[0] ?? 'naturalSearch';
        if (typeof this.$route.query.programId === 'string') this.programIdText = this.$route.query.programId;
        if (typeof this.$route.query.recordedId === 'string') this.recordedIdText = this.$route.query.recordedId;
        if (this.$route.query.target === 'recorded') this.summaryTarget = 'recorded';
    }

    public clearPreview(): void {
        this.requestGeneration++;
        this.busy = false;
        this.preview = null;
        this.currentOption = null;
        this.answer = null;
        this.citationPositionsMs = [];
    }

    public async makePreview(): Promise<void> {
        const option = this.createOption();
        if (option === null) return;
        const generation = ++this.requestGeneration;
        this.busy = true;
        try {
            const preview = await this.api.preview(option);
            if (generation !== this.requestGeneration) return;
            this.preview = preview;
            this.currentOption = option;
            this.answer = null;
            this.citationPositionsMs = [];
        } catch {
            if (generation === this.requestGeneration) {
                console.error('AI assist preview failed');
                this.snackbarState.open({ color: 'error', text: '送信内容を確認できませんでした。入力、設定、字幕索引を確認してください。' });
            }
        } finally {
            if (generation === this.requestGeneration) this.busy = false;
        }
    }

    public async runAi(): Promise<void> {
        if (this.preview === null || this.currentOption === null) return;
        const generation = ++this.requestGeneration;
        this.busy = true;
        try {
            const result = await this.api.run({ ...this.currentOption, previewHash: this.preview.previewHash });
            if (generation !== this.requestGeneration) return;
            if (result.feature === 'naturalSearch' && result.searchOption !== undefined) {
                this.searchOptionJson = JSON.stringify(result.searchOption, null, 2);
                this.searchResults = null;
                this.answer = '検索条件を確認し、必要なら編集してから検索してください。';
            } else {
                this.answer = result.text ?? '';
                this.citationPositionsMs = result.citationPositionsMs ?? [];
            }
            this.preview = null;
        } catch {
            if (generation === this.requestGeneration) {
                console.error('AI assist request failed');
                this.snackbarState.open({ color: 'error', text: 'AI の処理に失敗しました。設定、入力上限、1 日の利用上限を確認してください。' });
            }
        } finally {
            if (generation === this.requestGeneration) this.busy = false;
        }
    }

    public async searchWithEditedOption(): Promise<void> {
        try {
            const option = JSON.parse(this.searchOptionJson) as apid.RuleSearchOption;
            const result = await this.api.search(option);
            this.searchOptionJson = JSON.stringify(result.searchOption, null, 2);
            this.searchResults = result.results;
            this.answer = null;
        } catch {
            console.error('AI assist search failed');
            this.snackbarState.open({ color: 'error', text: '検索条件の JSON が不正か、番組検索に失敗しました。' });
        }
    }

    public createOption(): apid.AiAssistOption | null {
        if (this.feature === 'naturalSearch') return { feature: this.feature, prompt: this.searchText };
        if (this.feature === 'programSummary') {
            const id = Number(this.summaryTarget === 'program' ? this.programIdText : this.recordedIdText);
            if (!Number.isSafeInteger(id) || id < 1) {
                this.snackbarState.open({ color: 'warning', text: '番組 ID または録画 ID を入力してください。' });
                return null;
            }
            return this.summaryTarget === 'program'
                ? { feature: this.feature, programId: id, prompt: this.summaryInstruction }
                : { feature: this.feature, recordedId: id, prompt: this.summaryInstruction };
        }
        const recordedId = Number(this.recordedIdText);
        if (!Number.isSafeInteger(recordedId) || recordedId < 1 || this.questionText.trim().length === 0) {
            this.snackbarState.open({ color: 'warning', text: '録画 ID と質問を入力してください。' });
            return null;
        }
        return { feature: this.feature, recordedId, prompt: this.questionText };
    }

    public summarizeProgram(programId: number): void {
        this.feature = 'programSummary';
        this.summaryTarget = 'program';
        this.programIdText = programId.toString(10);
        this.clearPreview();
    }

    public formatDate(value: number): string {
        return new Date(value).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' });
    }

    public formatPosition(positionMs: number): string {
        const seconds = Math.floor(positionMs / 1000);
        return `${Math.floor(seconds / 3600)
            .toString()
            .padStart(2, '0')}:${Math.floor((seconds % 3600) / 60)
            .toString()
            .padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
    }

    public recordedWatchLocation(positionMs: number): { path: string; query: Record<string, string> } {
        return {
            path: '/recorded/watch',
            query: { recordedId: this.recordedIdText, position: Math.floor(positionMs / 1000).toString(10) },
        };
    }
}

export default toNative(AiAssist);
</script>

<style scoped>
.ai-assist-page {
    max-width: 1100px;
}

.ai-message {
    max-height: 360px;
    overflow: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    padding: 12px;
    border-radius: 8px;
    background: rgba(var(--v-theme-on-surface), 0.06);
}

.ai-answer {
    white-space: pre-wrap;
}
</style>
