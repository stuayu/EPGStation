<template>
    <v-dialog v-model="isOpen" :fullscreen="isSmallScreen" max-width="520">
        <v-card>
            <v-card-title class="text-subtitle-1">外部の画像を取り込む</v-card-title>
            <v-card-text>
                <v-file-input
                    v-model="files"
                    accept="image/jpeg,image/png"
                    label="画像 (JPEG / PNG、20MiB まで)"
                    prepend-icon="mdi-image-outline"
                    show-size
                    density="comfortable"
                ></v-file-input>
                <v-text-field
                    v-model="captionText"
                    label="字幕テキスト (任意)"
                    hint="検索の対象になります"
                    persistent-hint
                    density="comfortable"
                    counter="10000"
                    maxlength="10000"
                ></v-text-field>
                <div class="text-caption text-medium-emphasis mt-2">
                    KonomiTV や EPGStation で撮った画像は EXIF から撮影情報を読みます。EXIF が無い画像もそのまま取り込めます。
                    同じ画像は重複して登録されません。
                </div>
            </v-card-text>
            <v-card-actions>
                <v-spacer></v-spacer>
                <v-btn variant="text" @click="isOpen = false">閉じる</v-btn>
                <v-btn color="primary" variant="flat" :disabled="selectedFile === null" :loading="isUploading" @click="upload">取り込む</v-btn>
            </v-card-actions>
        </v-card>
    </v-dialog>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import ICapturesState from '@/model/state/captures/ICapturesState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * 外部の画像 (ファイル選択) をキャプチャライブラリへ取り込むダイアログ
 */
@Component({})
class CaptureImportDialog extends Vue {
    @Prop({ required: true }) public modelValue!: boolean;

    public capturesState: ICapturesState = container.get<ICapturesState>('ICapturesState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public files: File[] = [];
    public captionText: string = '';
    public isUploading: boolean = false;

    get isOpen(): boolean {
        return this.modelValue;
    }

    set isOpen(value: boolean) {
        this.$emit('update:modelValue', value);
    }

    get isSmallScreen(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    get selectedFile(): File | null {
        return this.files.length > 0 ? this.files[0] : null;
    }

    public async upload(): Promise<void> {
        const file = this.selectedFile;
        if (file === null) return;
        const caption = this.captionText.trim();
        this.isUploading = true;
        try {
            const result = await this.capturesState.uploadFile(file, caption.length > 0 ? caption : null);
            this.snackbarState.open({ color: 'success', text: result.isNew ? '取り込みました' : '同じ画像が登録済みのため、既存のものを表示します' });
            this.files = [];
            this.captionText = '';
            this.isOpen = false;
            this.$emit('uploaded', result.capture);
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '取り込みに失敗しました (JPEG / PNG 以外、20MiB 超過、または別の利用者が登録済み)' });
        } finally {
            this.isUploading = false;
        }
    }
}

export default toNative(CaptureImportDialog);
</script>
