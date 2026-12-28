<template>
    <v-alert type="info" variant="tonal" class="mb-4">
        <div class="text-subtitle-1 font-weight-bold mb-2">AI に送る情報</div>
        <p class="mb-3">接続先とモデルを設定画面に表示します。送信前に、この画面で実際の内容を確認できます。機能ごとの有効化が必要です。</p>
        <v-table density="compact" class="ai-disclosure-table">
            <thead>
                <tr>
                    <th>機能</th>
                    <th>送るもの</th>
                </tr>
            </thead>
            <tbody>
                <tr>
                    <td>自然文検索</td>
                    <td>
                        入力文、登録済み放送局名とジャンル名
                        <span class="destination">送信先: {{ destinationFor('naturalSearch') }}</span>
                    </td>
                </tr>
                <tr>
                    <td>番組要約</td>
                    <td>
                        選んだ番組の名前・説明・詳細・局名・放送日時、入力した要約への希望。その録画の字幕索引があれば時刻付き抜粋
                        <span class="destination">送信先: {{ destinationFor('programSummary') }}</span>
                    </td>
                </tr>
                <tr>
                    <td>録画への質問</td>
                    <td>
                        質問文、選んだ録画 1 件の字幕索引から採った時刻付き抜粋
                        <span class="destination">送信先: {{ destinationFor('recordedQuestion') }}</span>
                    </td>
                </tr>
            </tbody>
        </v-table>
        <p class="mt-3 mb-0">
            映像・音声・画像・視聴履歴・他の録画・利用者アカウント情報・EPGStation の設定や資格情報は送りません。設定した AI API
            キーを使う場合は、選択した接続先へ認証ヘッダーで送ります。キーの値はブラウザーへ返さず、ログにも記録しません。音声の外部文字起こしは行いません。
        </p>
    </v-alert>
</template>

<script lang="ts">
import { Component, Vue, toNative } from 'vue-facing-decorator';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import container from '@/model/ModelContainer';
import * as apid from '../../../../api';

@Component
class AiAssistDisclosure extends Vue {
    private serverConfig: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');

    public destinationFor(feature: apid.AiAssistFeature): string {
        return this.serverConfig.getConfig()?.aiAssist?.destinations?.[feature] ?? '接続先未設定';
    }
}

export default toNative(AiAssistDisclosure);
</script>

<style scoped>
.ai-disclosure-table {
    background: transparent;
}

.ai-disclosure-table :deep(th),
.ai-disclosure-table :deep(td) {
    white-space: normal;
}

.destination {
    display: block;
    margin-top: 4px;
    font-size: 0.78rem;
    opacity: 0.8;
}
</style>
