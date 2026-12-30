<template>
    <v-dialog :model-value="modelValue" max-width="640" scrollable v-on:update:model-value="onUpdateOpen">
        <v-card v-if="item !== null" data-testid="edcb-autoadd-edit-dialog">
            <v-card-title class="text-subtitle-1">EDCB の自動予約を編集</v-card-title>
            <v-card-text>
                <v-alert type="info" density="compact" variant="tonal" class="mb-3">
                    変更は EDCB の自動予約にそのまま反映されます (EDCB を操作する必要はありません)。変更した項目だけが送られます。保存すると EDCB が自動予約を再評価し、条件に合う番組をすぐ予約することがあります (下の「この条件で予約される番組」で、先に確認できます)。
                </v-alert>

                <v-switch v-model="form.enabled" color="primary" density="compact" hide-details label="自動予約を有効にする"></v-switch>
                <v-text-field v-model="form.keyword" label="検索キーワード" density="compact" class="mt-2" counter="1000" aria-label="検索キーワード"></v-text-field>
                <v-textarea v-model="form.notKeyword" label="除外キーワード" density="compact" rows="2" auto-grow aria-label="除外キーワード"></v-textarea>
                <v-text-field v-model="form.note" label="メモ" density="compact" counter="1000" aria-label="メモ"></v-text-field>
                <div class="d-flex flex-wrap ga-4">
                    <v-checkbox v-model="form.regExp" density="compact" hide-details label="正規表現"></v-checkbox>
                    <v-checkbox v-model="form.titleOnly" density="compact" hide-details label="番組名のみ検索"></v-checkbox>
                    <v-checkbox v-model="form.caseSensitive" density="compact" hide-details label="大文字小文字を区別"></v-checkbox>
                    <v-checkbox v-model="form.aimai" density="compact" hide-details label="あいまい検索"></v-checkbox>
                </div>
                <div class="text-caption text-medium-emphasis mb-2">正規表現はキーワードと除外キーワードの両方に適用されます。</div>

                <v-select v-model="form.priority" :items="priorityItems" label="優先度" density="compact" aria-label="優先度"></v-select>

                <v-autocomplete
                    v-model="form.channelIds"
                    :items="channelItems"
                    item-title="title"
                    item-value="value"
                    label="放送局 (空は全局)"
                    multiple
                    chips
                    closable-chips
                    density="compact"
                    aria-label="放送局"
                ></v-autocomplete>
                <v-alert v-if="item.unmappedServiceCount > 0" type="warning" density="compact" variant="tonal" class="mb-2">
                    EPGStation に無い局が {{ item.unmappedServiceCount }} 件、条件に含まれています。放送局を変更すると、それらは外れます。
                </v-alert>

                <!-- ジャンル: 大分類と、任意の中分類 -->
                <div class="text-subtitle-2 mb-1">ジャンル</div>
                <div v-for="(genre, index) in form.genres" :key="index" class="d-flex align-center ga-2 mb-1">
                    <v-select
                        :model-value="genre.genre"
                        :items="genreItems"
                        density="compact"
                        hide-details
                        :aria-label="`ジャンル ${index + 1}`"
                        v-on:update:model-value="onGenreChange(index, $event)"
                    ></v-select>
                    <v-select
                        :model-value="typeof genre.subGenre === 'number' ? genre.subGenre : -1"
                        :items="subGenreItems(genre.genre)"
                        density="compact"
                        hide-details
                        :aria-label="`中分類 ${index + 1}`"
                        v-on:update:model-value="onSubGenreChange(index, $event)"
                    ></v-select>
                    <v-btn icon size="small" variant="text" :aria-label="`ジャンル ${index + 1} を削除`" v-on:click="form.genres.splice(index, 1)">
                        <v-icon>mdi-close</v-icon>
                    </v-btn>
                </div>
                <v-btn size="small" variant="text" v-on:click="addGenre">ジャンルを追加</v-btn>
                <v-alert v-if="item.notContent === true" type="info" density="compact" variant="tonal" class="mt-1">このジャンルの条件は「除外」として動いています。</v-alert>

                <!-- この条件 (編集中のものを含む) で選ばれる番組 -->
                <EdcbAutoAddMatches class="mt-3" :auto-add-id="item.id" :edits="previewEdits"></EdcbAutoAddMatches>

                <!-- 変更できない条件 (読み取り専用) -->
                <div v-if="readonlyLines.length > 0" class="mt-3">
                    <div class="text-subtitle-2">ここでは変更できない条件</div>
                    <div v-for="line in readonlyLines" :key="line" class="text-caption text-medium-emphasis">{{ line }}</div>
                </div>

                <v-alert v-if="problems.length > 0" type="error" density="compact" variant="tonal" class="mt-3">
                    <div v-for="problem in problems" :key="problem">{{ problem }}</div>
                </v-alert>
                <v-alert v-if="errorMessage !== ''" type="warning" density="compact" variant="tonal" class="mt-3" role="status">{{ errorMessage }}</v-alert>
            </v-card-text>
            <v-card-actions>
                <v-spacer></v-spacer>
                <v-btn variant="text" :disabled="busy === true" v-on:click="close">キャンセル</v-btn>
                <v-btn color="primary" variant="text" :loading="busy === true" :disabled="canSave === false" v-on:click="onSave">保存</v-btn>
            </v-card-actions>
        </v-card>
    </v-dialog>
</template>

<script lang="ts">
import EdcbAutoAddMatches from '@/components/edcb/EdcbAutoAddMatches.vue';
import container from '@/model/ModelContainer';
import IChannelModel from '@/model/channels/IChannelModel';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import {
    buildEdcbAutoAddChgOption,
    buildEdcbAutoAddForm,
    describeEdcbAutoAddTimes,
    describeEdcbControlError,
    EdcbAutoAddForm,
    validateEdcbAutoAddForm,
} from '@/util/EdcbViewUtil';
import GenreUtil from '@/util/GenreUtil';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/**
 * EDCB の自動予約の編集ダイアログ (ルール一覧)。キーワード・除外・検索の方法・優先度・有効/無効・放送局・ジャンルを、
 * EPGStation の画面だけで EDCB に反映できる。変更した項目だけを送り、時間帯・番組の長さなど編集できない条件は
 * EDCB の値のまま保つ (読み取り専用で表示)。保存できたら saved を送る (一覧の読み直し用)
 */
@Component({ emits: ['update:modelValue', 'saved'], components: { EdcbAutoAddMatches } })
class EdcbAutoAddEditDialog extends Vue {
    private apiModel: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');
    private channelModel: IChannelModel = container.get<IChannelModel>('IChannelModel');

    @Prop({ required: true }) public modelValue!: boolean;
    @Prop({ default: null }) public item!: apid.EdcbAutoAddItem | null;

    public form: EdcbAutoAddForm = { enabled: true, priority: 2, keyword: '', notKeyword: '', note: '', regExp: false, titleOnly: false, caseSensitive: false, aimai: false, channelIds: [], genres: [] };
    public busy: boolean = false;
    public errorMessage: string = '';
    public channelItems: { title: string; value: number }[] = [];
    public readonly priorityItems = [1, 2, 3, 4, 5].map(value => ({ title: `${value}`, value }));
    public readonly genreItems = GenreUtil.getGenreListItems();

    get problems(): string[] {
        return validateEdcbAutoAddForm(this.form);
    }

    /** 確認用の編集内容 (有効/無効・優先度は番組の選び方に関係しないので除く。変更がなければ null = 現在の条件) */
    get previewEdits(): apid.EdcbAutoAddChgOption | null {
        if (this.item === null) return null;
        const option = buildEdcbAutoAddChgOption(this.item, this.form);
        if (option === null) return null;
        const { enabled, priority, ...rest } = option;
        void enabled;
        void priority;

        return Object.keys(rest).length === 0 ? null : rest;
    }

    get canSave(): boolean {
        return this.busy === false && this.item !== null && this.problems.length === 0 && buildEdcbAutoAddChgOption(this.item, this.form) !== null;
    }

    /** 変更できない条件 (時間帯・番組の長さ・日時の除外) の説明 */
    get readonlyLines(): string[] {
        const item = this.item;
        if (item === null) return [];
        const lines: string[] = [];
        if (item.times.length > 0) lines.push(`時間帯: ${describeEdcbAutoAddTimes(item.times).join(' / ')}${item.notDate === true ? ' (除外)' : ''}`);
        if (item.timesComplex === true) lines.push('時間帯: 24 時間以上の条件など、読み取れない条件があります');
        if (item.durationMinSec > 0 || item.durationMaxSec > 0) {
            lines.push(`番組の長さ: ${item.durationMinSec > 0 ? `${item.durationMinSec / 60} 分以上` : ''} ${item.durationMaxSec > 0 ? `${item.durationMaxSec / 60} 分以下` : ''}`.trim());
        }

        return lines;
    }

    public subGenreItems(genre: number): { title: string; value: number }[] {
        return [{ title: '(すべて)', value: -1 }, ...GenreUtil.getSubGenreListItems(genre as apid.ProgramGenreLv1).map(sub => ({ title: sub.title, value: sub.value as number }))];
    }

    /** 開くたびに、編集する自動予約の値で初期化する。放送局の選択肢が無ければ取得する */
    @Watch('modelValue', { immediate: true })
    public async onOpenChange(open: boolean): Promise<void> {
        if (open === false || this.item === null) return;
        this.form = buildEdcbAutoAddForm(this.item);
        this.errorMessage = '';
        await this.loadChannels();
    }

    private async loadChannels(): Promise<void> {
        try {
            let channels = this.channelModel.getChannels(false);
            if (channels.length === 0) {
                await this.channelModel.fetchChannels();
                channels = this.channelModel.getChannels(false);
            }
            this.channelItems = channels.map(channel => ({ title: channel.name, value: channel.id }));
        } catch (err) {
            console.error(err);
        }
    }

    public onGenreChange(index: number, value: number): void {
        this.form.genres[index] = { genre: value };
    }

    public onSubGenreChange(index: number, value: number): void {
        const genre = this.form.genres[index];
        this.form.genres[index] = value === -1 ? { genre: genre.genre } : { genre: genre.genre, subGenre: value };
    }

    public addGenre(): void {
        this.form.genres.push({ genre: 0 });
    }

    public onUpdateOpen(value: boolean): void {
        if (this.busy === true) return;
        this.$emit('update:modelValue', value);
    }

    public close(): void {
        if (this.busy === true) return;
        this.$emit('update:modelValue', false);
    }

    /**
     * 変更した項目だけを EDCB に送る。失敗したら理由を出してダイアログは開いたまま (入力を残す)
     */
    public async onSave(): Promise<void> {
        if (this.item === null || this.busy === true) return;
        const option = buildEdcbAutoAddChgOption(this.item, this.form);
        if (option === null) return;
        this.busy = true;
        this.errorMessage = '';
        try {
            await this.apiModel.chgControlAutoAdd(this.item.id, option);
            this.$emit('saved');
            this.$emit('update:modelValue', false);
        } catch (err) {
            console.error(err);
            this.errorMessage = describeEdcbControlError(err).message;
        } finally {
            this.busy = false;
        }
    }
}

export default toNative(EdcbAutoAddEditDialog);
</script>
