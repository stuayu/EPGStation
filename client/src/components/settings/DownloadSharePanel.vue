<template>
    <div>
        <v-alert v-if="error" type="error" variant="tonal" class="mb-3" role="alert">{{ error }}</v-alert>
        <v-alert v-if="stopped" type="warning" variant="tonal" class="mb-3">緊急停止中。再開しても旧リンクは復活しません。</v-alert>
        <div v-if="videoFiles.length > 0" class="mb-4">
            <div class="text-subtitle-1 font-weight-bold mb-2">共有リンクを発行</div>
            <p class="text-body-2 mb-3">URLを知っている人はログイン不要で取得できます。許可した相手だけに共有してください。</p>
            <v-select v-model="selectedId" :items="videoItems" label="対象ファイル" :disabled="busy"></v-select>
            <v-row dense>
                <v-col cols="12" sm="6"><v-select v-model="ttl" :items="ttlItems" label="有効期限"></v-select></v-col>
                <v-col cols="12" sm="6"><v-text-field v-model.number="ips" type="number" min="1" max="128" label="24時間のIPグループ上限"></v-text-field></v-col>
                <v-col cols="12" sm="6"><v-text-field v-model.number="perMinute" type="number" min="1" max="1000" label="1分間のリクエスト上限"></v-text-field></v-col>
                <v-col cols="12" sm="6"><v-text-field v-model.number="total" type="number" min="1" max="1000000" label="累計リクエスト上限"></v-text-field></v-col>
                <v-col cols="12" sm="6"><v-text-field v-model.number="starts" type="number" min="1" max="10000" label="ダウンロード開始上限"></v-text-field></v-col>
                <v-col cols="12" sm="6"><v-text-field v-model.number="concurrent" type="number" min="1" max="32" label="同時接続上限"></v-text-field></v-col>
                <v-col cols="12" sm="6"><v-text-field v-model.number="multiplier" type="number" min="1" max="100" label="累計転送量 (ファイルサイズの倍数)"></v-text-field></v-col>
                <v-col cols="12" sm="6"><v-text-field v-model.number="maxMbps" type="number" min="0" max="10000" label="リンク合計帯域 (Mbps、0は無制限)"></v-text-field></v-col>
            </v-row>
            <v-btn color="primary" :loading="busy" :disabled="stopped || !loaded || !validOptions" @click="issue">リンク発行</v-btn>
            <v-alert v-if="issuedUrl" type="success" variant="tonal" class="mt-3">
                URLは今回のみ表示されます。
                <v-text-field :model-value="issuedUrl" readonly label="ダウンロードURL" class="mt-2" hide-details></v-text-field>
                <v-btn class="mt-2" variant="outlined" @click="copy">コピー</v-btn>
                <v-btn class="mt-2" variant="text" @click="issuedUrl = ''">非表示</v-btn>
                <div v-if="copied" class="text-body-2 mt-1">コピーしました</div>
            </v-alert>
        </div>
        <div class="d-flex flex-wrap ga-2 align-center mb-3">
            <span class="text-subtitle-1 font-weight-bold">共有リンク管理</span>
            <v-spacer></v-spacer>
            <v-btn variant="outlined" :disabled="busy" @click="refresh">更新</v-btn>
            <v-btn variant="outlined" :disabled="!loaded" @click="openAudit()">監査ログ</v-btn>
            <v-btn v-if="loaded && !stopped" variant="outlined" color="error" :disabled="busy" @click="confirmAction('stop')">緊急停止</v-btn>
            <v-btn v-if="loaded && stopped" variant="outlined" :disabled="busy" @click="confirmAction('resume')">再開</v-btn>
            <v-btn v-if="loaded" variant="outlined" color="error" :disabled="busy" @click="confirmAction('revoke-all')">全リンク失効</v-btn>
            <v-btn v-if="loaded && recordedId !== null" variant="outlined" color="error" :disabled="busy" @click="confirmAction('recorded/' + recordedId)">この録画の全リンク失効</v-btn>
        </div>
        <v-card v-if="traffic" variant="outlined" class="pa-3 mb-3">
            <div class="text-subtitle-2">Service全体の共有転送</div>
            <div class="text-body-2 mt-1">このServiceの送信速度 {{ speed(traffic.transfers.reduce((sum, item) => sum + item.bytesPerSecond, 0)) }} / {{ rateLimit(traffic.effectiveTotalMbps ?? traffic.maxTotalMbps) }}</div>
            <div v-if="traffic.loadState && traffic.loadState !== 'disabled'" class="text-caption">{{ traffic.loadScope === 'cluster' ? '全Serviceの負荷保護' : '負荷保護' }}: {{ traffic.loadState === 'idle' ? '空き状態' : traffic.loadState === 'busy' ? '録画・視聴中' : '負荷不明' }}（通常上限 {{ rateLimit(traffic.maxTotalMbps) }}）</div>
            <div v-if="traffic.occupiedSlots !== undefined" class="text-body-2">全Serviceの使用枠 {{ traffic.occupiedSlots }} / {{ traffic.maxTotalConcurrent }}（このServiceで転送中 {{ traffic.transfers.length }}）</div>
            <div v-else class="text-body-2">このServiceで転送中 {{ traffic.transfers.length }} / {{ traffic.maxTotalConcurrent }} 接続</div>
            <div class="text-caption">直近約5秒の送信試行量を集計。受信完了を保証するものではありません。</div>
        </v-card>
        <v-progress-linear v-if="busy" indeterminate class="mb-2"></v-progress-linear>
        <p v-if="loaded && visibleShares.length === 0" class="text-medium-emphasis text-body-2">このページに対象リンクはありません。</p>
        <v-card v-for="share in (loaded ? visibleShares : [])" :key="share.id" variant="outlined" class="pa-3 mb-2">
            <div class="d-flex align-center flex-wrap ga-2">
                <span class="font-weight-medium">録画 #{{ share.recordedId }} / 動画 #{{ share.videoFileId }}</span>
                <v-chip size="small" :color="active(share) ? 'success' : 'default'">{{ stateLabel(share) }}</v-chip>
                <v-spacer></v-spacer>
                <v-btn size="small" variant="text" @click="openAudit(share.id)">履歴</v-btn>
                <v-btn v-if="active(share)" variant="text" color="error" size="small" :disabled="busy" @click="confirmAction('revoke/' + share.id)">失効</v-btn>
            </div>
            <div class="text-caption">発行 {{ date(share.createdAt) }} / 期限 {{ date(share.expiresAt) }}</div>
            <v-row dense class="mt-2">
                <v-col cols="6" sm="4">IP {{ share.uniqueIps }} / {{ share.limits.maxUniqueIps }}</v-col>
                <v-col cols="6" sm="4">アクセス {{ share.totalRequests }} / {{ share.limits.maxTotalRequests ?? 1000 }}</v-col>
                <v-col cols="6" sm="4">直近1分 {{ share.requestsInWindow }} / {{ share.limits.maxRequests }}</v-col>
                <v-col cols="6" sm="4">開始 {{ share.downloadStarts }} / {{ share.limits.maxDownloadStarts }}</v-col>
                <v-col cols="6" sm="4">接続 {{ share.activeTransfers }} / {{ share.limits.maxConcurrent }}</v-col>
                <v-col cols="12" sm="4">転送 {{ bytes(share.sentBytes) }} / {{ bytes(share.limits.maxBytes) }}</v-col>
            </v-row>
            <div class="text-caption mt-2">リンク合計帯域上限: {{ rateLimit(share.limits.maxMbps ?? 0) }}</div>
            <div v-for="transfer in transfersFor(share.id)" :key="transfer.sessionId" class="mt-3">
                <div class="d-flex flex-wrap justify-space-between ga-1 text-body-2">
                    <span>{{ bytes(transfer.sentBytes) }} / {{ bytes(transfer.requestedBytes) }}</span>
                    <span>{{ speed(transfer.bytesPerSecond) }} ・ 残り {{ eta(transfer.etaSeconds) }}</span>
                </div>
                <v-progress-linear :model-value="Math.min(100, transfer.sentBytes / transfer.requestedBytes * 100)"
                    color="primary" height="8" rounded :aria-label="'転送進捗 ' + Math.floor(transfer.sentBytes / transfer.requestedBytes * 100) + '%'"></v-progress-linear>
                <div class="text-caption">Range {{ transfer.rangeStart.toLocaleString() }}–{{ transfer.rangeEnd.toLocaleString() }} B</div>
            </div>
            <details v-if="share.ipGroups.length > 0" class="mt-2 text-body-2">
                <summary>直近のIPグループ</summary>
                <div v-for="entry in share.ipGroups" :key="entry.ip" class="mt-1 ip-row">{{ entry.ip }} ・ {{ date(entry.lastSeenAt) }}</div>
            </details>
        </v-card>
        <div class="d-flex align-center ga-2">
            <v-btn variant="text" :disabled="busy || offset === 0" @click="changePage(-1)">前へ</v-btn>
            <span class="text-caption">{{ offset + 1 }}件目〜</span>
            <v-btn variant="text" :disabled="busy || shares.length < 100" @click="changePage(1)">次へ</v-btn>
        </div>
        <v-dialog v-model="auditOpen" max-width="800" :fullscreen="$vuetify.display.smAndDown" scrollable>
            <v-card>
                <v-card-title>共有リンク監査ログ</v-card-title>
                <v-card-text>
                    <p class="text-caption mb-2">直近30日・最大約10万件。転送量は送信を試みたバイト数です。</p>
                    <v-alert v-if="auditError" type="error" variant="tonal">{{ auditError }}</v-alert>
                    <v-progress-linear v-if="auditBusy" indeterminate></v-progress-linear>
                    <div v-if="!auditBusy && !auditEvents.length" class="text-body-2">監査履歴はありません。</div>
                    <v-card v-for="event in auditEvents" :key="event.id" variant="outlined" class="pa-2 my-2">
                        <div class="d-flex flex-wrap ga-2 align-center">
                            <strong>{{ auditLabel(event.event) }}</strong>
                            <span class="text-caption">{{ date(event.occurredAt) }}</span>
                            <v-chip v-if="event.status !== null" size="small">HTTP {{ event.status }}</v-chip>
                        </div>
                        <div class="text-body-2 ip-row">{{ event.shareId ?? '全体操作' }}</div>
                        <div class="text-caption ip-row">
                            <span v-if="event.recordedId !== null">録画 #{{ event.recordedId }}　</span>
                            <span v-if="event.actorId !== null">管理者 #{{ event.actorId }}　</span>
                            <span v-if="event.ipGroup">IP {{ event.ipGroup }}　</span>
                            <span v-if="event.reason">理由: {{ event.reason }}　</span>
                            <span v-if="event.bytes > 0">{{ bytes(event.bytes) }}</span>
                        </div>
                    </v-card>
                    <div class="d-flex flex-wrap ga-2">
                        <v-btn variant="text" :disabled="auditBusy || auditOffset === 0" @click="loadAudit(-1)">前へ</v-btn>
                        <v-btn variant="text" :disabled="auditBusy || auditEvents.length < 100" @click="loadAudit(1)">次へ</v-btn>
                        <v-btn variant="outlined" :disabled="auditBusy" @click="loadAudit()">更新</v-btn>
                    </div>
                </v-card-text>
                <v-card-actions><v-spacer></v-spacer><v-btn @click="auditOpen = false">閉じる</v-btn></v-card-actions>
            </v-card>
        </v-dialog>
        <v-dialog v-model="confirmOpen" max-width="440">
            <v-card>
                <v-card-title>共有リンク操作の確認</v-card-title>
                <v-card-text>{{ confirmationText }}</v-card-text>
                <v-card-actions><v-spacer></v-spacer><v-btn @click="confirmOpen = false">キャンセル</v-btn><v-btn color="error" @click="executeAction">実行</v-btn></v-card-actions>
            </v-card>
        </v-dialog>
    </div>
</template>

<script lang="ts">
import type * as apid from '../../../../api';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import container from '@/model/ModelContainer';
import IDownloadShareApiModel from '@/model/api/downloadShare/IDownloadShareApiModel';

type Action = Parameters<IDownloadShareApiModel['action']>[0];

@Component({})
class DownloadSharePanel extends Vue {
    @Prop({ default: () => [] }) public videoFiles!: apid.VideoFile[];
    @Prop({ default: null }) public recordedId!: number | null;
    public selectedId: number | null = null;
    public ttl = 86400;
    public ips = 5;
    public perMinute = 120;
    public total = 1000;
    public starts = 10;
    public concurrent = 4;
    public multiplier = 5;
    public maxMbps = 0;
    public traffic: apid.DownloadShareTrafficStatus | null = null;
    public busy = false;
    public stopped = false;
    public loaded = false;
    public error = '';
    private issuedId: string | null = null;
    private issuedExpiry = 0;
    private authEpoch = 0;
    private listError = false;
    public issuedUrl = '';
    public copied = false;
    public shares: apid.DownloadShareRecord[] = [];
    public offset = 0;
    public confirmOpen = false;
    public pendingAction: Action | null = null;
    public auditOpen = false;
    public auditBusy = false;
    public auditError = '';
    public auditEvents: apid.DownloadShareAuditItem[] = [];
    public auditOffset = 0;
    public auditShareId: string | undefined = undefined;
    private api = container.get<IDownloadShareApiModel>('IDownloadShareApiModel');
    private timer: ReturnType<typeof setInterval> | null = null;
    private disposed = false;
    public ttlItems = [
        { title: '1時間', value: 3600 }, { title: '24時間', value: 86400 },
        { title: '7日間', value: 604800 }, { title: '30日間', value: 2592000 },
    ];
    get videoItems() { return this.videoFiles.map(video => ({ title: video.name, value: video.id })); }
    get visibleShares() { return this.recordedId === null ? this.shares : this.shares.filter(s => s.recordedId === this.recordedId); }
    get validOptions(): boolean {
        return this.selectedId !== null && this.videoFiles.some(v => v.id === this.selectedId) &&
            [[this.ips,128],[this.perMinute,1000],[this.total,1000000],[this.starts,10000],[this.concurrent,32],[this.multiplier,100]]
                .every(([n,max]) => Number.isSafeInteger(n) && n >= 1 && n <= max) &&
            Number.isSafeInteger(this.maxMbps) && this.maxMbps >= 0 && this.maxMbps <= 10000;
    }
    get confirmationText(): string {
        return this.pendingAction === 'resume' ? '共有機能を再開します。既存のリンクは復活しません。' :
            this.pendingAction === 'stop' ? '全リンクを無効化し、転送中の接続も切断します。新規発行も停止します。' :
            '対象リンクを無効化し、転送中の接続も切断します。この操作は元に戻せません。';
    }
    public mounted(): void {
        this.selectedId = this.videoFiles[0]?.id ?? null;
        void this.refresh();
        this.timer = setInterval(() => { if (!this.busy && !this.confirmOpen) void this.refresh(true); }, 5000);
    }
    public beforeUnmount(): void {
        this.disposed = true;
        if (this.timer !== null) clearInterval(this.timer);
        this.issuedUrl = '';
    }
    public active(share: apid.DownloadShareRecord): boolean {
        return !this.stopped && share.revokedAt === null && share.expiresAt > Date.now();
    }
    public stateLabel(share: apid.DownloadShareRecord): string {
        const labels: Record<string,string> = { expired: '期限切れ', uniqueIps: 'IP数超過', totalRequests: '累計回数超過',
            downloadStarts: '開始回数超過', bytes: '転送量超過', manual: '手動失効', fileChanged: 'ファイル変更・消失' };
        return share.revokedReason ? (labels[share.revokedReason] ?? '失効') : this.active(share) ? '有効' : this.stopped ? '停止中' : '期限切れ';
    }
    public date(value: number): string { return new Date(value).toLocaleString('ja-JP'); }
    public bytes(value: number): string {
        if (value < 1024) return value + ' B';
        const units = ['KiB','MiB','GiB','TiB','PiB'];
        const exponent = Math.min(units.length, Math.floor(Math.log(value) / Math.log(1024)));
        return (value / 1024 ** exponent).toFixed(2) + ' ' + units[exponent - 1];
    }
    public transfersFor(id: string): apid.DownloadShareTransferStatus[] {
        return this.traffic?.transfers.filter(t => t.shareId === id) ?? [];
    }
    public speed(bytesPerSecond: number): string { return (bytesPerSecond * 8 / 1000000).toFixed(2) + ' Mbps'; }
    public rateLimit(mbps: number): string { return mbps === 0 ? '無制限' : mbps + ' Mbps'; }
    public eta(seconds: number | null): string {
        if (seconds === null) return '計測中';
        if (seconds >= 3600) return Math.floor(seconds / 3600) + '時間' + Math.floor(seconds % 3600 / 60) + '分';
        return seconds >= 60 ? Math.floor(seconds / 60) + '分' + seconds % 60 + '秒' : seconds + '秒';
    }
    private clearLink(): void {
        this.issuedUrl = ''; this.issuedId = null; this.issuedExpiry = 0; this.copied = false;
    }
    private denied(err: unknown): boolean {
        const status = (err as { response?: { status?: number } } | null)?.response?.status;
        if (status !== 401 && status !== 403) return false;
        this.authEpoch++;
        this.clearLink();
        this.shares = []; this.loaded = false; this.stopped = false; this.traffic = null;
        this.auditOpen = false; this.auditEvents = []; this.auditShareId = undefined;
        this.confirmOpen = false; this.pendingAction = null;
        this.error = '共有リンクを管理する権限がありません。'; this.listError = true;
        return true;
    }
    public async refresh(silent = false): Promise<void> {
        if (this.busy || this.disposed) return;
        this.busy = true;
        if (!silent) this.error = '';
        try { await this.load(); }
        catch (err) { if (!this.disposed && !this.denied(err)) { this.listError = true; this.error = '共有リンクの取得に失敗しました。'; this.loaded = false; this.traffic = null; } }
        finally { this.busy = false; }
    }
    private async load(): Promise<void> {
        const epoch = this.authEpoch;
        const result = await this.api.list(100, this.offset);
        if (this.disposed || epoch !== this.authEpoch) return;
        if (this.listError) { this.error = ''; this.listError = false; }
        const issued = result.shares.find(s => s.id === this.issuedId);
        if (result.stopped || this.issuedId !== null && (
            Date.now() >= this.issuedExpiry || issued?.revokedAt != null ||
            (!issued && this.offset === 0)
        )) this.clearLink();
        this.stopped = result.stopped;
        this.shares = result.shares;
        this.traffic = result.traffic ?? null;
        this.loaded = true;
    }
    public async changePage(direction: number): Promise<void> {
        this.clearLink();
        this.offset = Math.max(0, this.offset + direction * 100);
        await this.refresh();
    }
    public async issue(): Promise<void> {
        if (this.busy || !this.loaded || !this.validOptions || this.selectedId === null || this.stopped) return;
        this.busy = true; this.error = ''; this.clearLink();
        const epoch = this.authEpoch;
        try {
            const issued = await this.api.issue({ videoFileId: this.selectedId, ttlSeconds: this.ttl, maxUniqueIps: this.ips,
                maxRequestsPerMinute: this.perMinute, maxTotalRequests: this.total, maxDownloadStarts: this.starts,
                maxConcurrent: this.concurrent, maxTransferMultiplier: this.multiplier, maxMbps: this.maxMbps });
            if (this.disposed || epoch !== this.authEpoch) return;
            const url = new URL(issued.path, window.location.origin);
            if (url.origin !== window.location.origin || !/\/api\/download\/share\/[A-Za-z0-9_-]{43}$/.test(url.pathname)) throw new Error('invalid path');
            this.issuedUrl = url.href; this.issuedId = issued.id; this.issuedExpiry = issued.expiresAt;
            this.offset = 0;
            try { await this.load(); } catch (err) { if (!this.denied(err)) this.error = '発行済みですが、一覧を更新できませんでした。URLを控えてください。'; }
        } catch (err) { if (!this.disposed && !this.denied(err)) this.error = '発行できませんでした。対象ファイルと制限値を確認してください。'; }
        finally { this.busy = false; }
    }
    public async copy(): Promise<void> {
        if (!this.issuedUrl || this.stopped || Date.now() >= this.issuedExpiry) { this.clearLink(); return; }
        try { await navigator.clipboard.writeText(this.issuedUrl); this.copied = true; }
        catch { this.error = 'コピーできませんでした。URL欄から手動でコピーしてください。'; }
    }
    public auditLabel(event: string): string {
        const labels: Record<string,string> = { issued: 'リンク発行', GET: 'ダウンロード要求', HEAD: 'ヘッダー要求',
            autoRevoked: '自動失効', revoked: '失効確定', revoke: '個別失効', revokeAll: '全リンク失効',
            revokeRecorded: '録画単位失効', stop: '緊急停止', resume: '再開' };
        return labels[event] ?? event;
    }
    public async openAudit(shareId?: string): Promise<void> {
        if (!this.loaded || this.auditBusy) return;
        this.auditShareId = shareId;
        this.auditOffset = 0;
        this.auditEvents = [];
        this.auditOpen = true;
        await this.loadAudit();
    }
    public async loadAudit(direction = 0): Promise<void> {
        if (this.auditBusy || this.disposed) return;
        if (!this.loaded) return;
        const epoch = this.authEpoch;
        this.auditBusy = true;
        this.auditError = '';
        const offset = Math.max(0, this.auditOffset + direction * 100);
        try {
            const result = await this.api.audit(100, offset, this.auditShareId);
            if (!this.disposed && epoch === this.authEpoch && this.loaded) { this.auditEvents = result.events; this.auditOffset = offset; }
        } catch (err) { if (!this.disposed && !this.denied(err)) this.auditError = '監査ログを取得できませんでした。'; }
        finally { this.auditBusy = false; }
    }
    public confirmAction(action: string): void { this.pendingAction = action as Action; this.confirmOpen = true; }
    public async executeAction(): Promise<void> {
        const action = this.pendingAction;
        this.confirmOpen = false;
        if (this.busy || !this.loaded || action === null) return;
        this.busy = true; this.error = '';
        try {
            const result = await this.api.action(action);
            this.stopped = result.stopped;
            this.clearLink();
            await this.load();
        } catch (err) { if (!this.denied(err)) this.error = '操作結果を確認できませんでした。一覧を更新してください。'; }
        finally { this.busy = false; this.pendingAction = null; }
    }
}
export default toNative(DownloadSharePanel);
</script>
<style scoped>
.ip-row { overflow-wrap: anywhere; }
</style>
