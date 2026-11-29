# 共通契約 (指示役が確定。実装タスクはこれに従い、変える必要があれば指示役へ戻す)

## 1. 再生セッション (C-PLAYBACK-SESSION)

現状 (調査 2026-11-28): streamId は最小の空き番号を即再利用し、HLS 以外のクライアントには返らない。エンコーダの exit code・stderr・spawn error はどこにも記録されない。クライアントに届くのはペイロード無しの `updateStatus` だけ。

- **playbackSessionId** = クライアントが生成する UUID v4 (`crypto.randomUUID()`)。配信開始 API の任意クエリ `playbackSessionId` で渡す。省略時はサーバが採番する (旧クライアント互換)。HTTP 応答ヘッダ `X-Playback-Session-Id` に必ず返す
- 1 つの論理視聴 (画質切替・再接続・背景音声切替をまたぐ) = 1 セッション。配信を作り直すたびに **generation** (1 から単調増加) を進め、その世代の streamId を紐付ける。古い世代のイベントはクライアントが generation で捨てる
- サーバ側の保持は Service プロセス内メモリ (`PlaybackSessionManageModel`)。セッション数上限 200、診断イベントはセッションごとのリングバッファ 200 件。最後の配信が止まってから 10 分で破棄
- 所有者: 認証有効時は作成時の `userId`。他人のセッションは 404 (存在も明かさない)
- API: `GET /api/playback/sessions/{id}` (状態 + 最新診断 50 件)、`POST /api/playback/sessions/{id}/client-health` (クライアント統計の申告)。作成は配信開始 API が兼ねる (`POST /api/playback/sessions` は作らない)
- Socket.IO: イベント名 `playbackDiagnostic`、ペイロード `PlaybackDiagnosticEvent`。所有者の socket にだけ送る (認証無効時は全員)。再接続後はクライアントが GET で取り直す

```ts
type PlaybackDiagnosticOrigin = 'tuner' | 'upstream' | 'source' | 'encoder' | 'packager' | 'server' | 'network' | 'client' | 'jikkyo' | 'dlna';
type PlaybackDiagnosticSeverity = 'info' | 'warning' | 'error';
type PlaybackDiagnosticCertainty = 'confirmed' | 'likely' | 'unknown';
interface PlaybackDiagnosticEvent {
    playbackSessionId: string;
    generation: number;
    streamId: number | null;
    backendId: string | null;     // マルチバックエンド導入前は 'default'
    sequence: number;             // セッション内で単調増加
    timestamp: number;            // epoch ms
    origin: PlaybackDiagnosticOrigin;
    severity: PlaybackDiagnosticSeverity;
    certainty: PlaybackDiagnosticCertainty;
    errorCode: PlaybackErrorCode; // 指示書 §32 の列挙 + 'STREAM_STARTED' | 'STREAM_FIRST_OUTPUT' | 'STREAM_STOPPED' | 'CLIENT_HEALTH' (api.d.ts が正)
    message: string;              // 利用者向け日本語。秘密情報・パス・URL の認証情報を含めない
    detail?: Record<string, string | number | boolean | null>; // exitCode, signal, stderrTail (末尾 2KB、パスは伏せる) 等
    recoverable: boolean;
    retryable: boolean;
    resolved: boolean;            // 同じ errorCode の解消通知
}
```

- 観測事実と推定を分ける: exit code・無データ秒数のような**測った値**は `confirmed`、「チューナー不足らしい」など推定は `likely`。BonDriver 固有情報が取れない場合は `BONDRIVER_NO_RESPONSE` を使わず `SOURCE_NO_DATA`
- 型の置き場: `api.d.ts` (サーバ・クライアント共有)

## 2. バックエンド抽象 (C-BACKEND) — 段階 1: 振る舞いを変えない差し込み口

現状: Mirakurun クライアントの呼び出しは Operator / Service / EPGUpdateExecutor の 3 プロセスに散在 (ストリーム 7 箇所、EPG 5、チャンネル 3、チューナー 3、状態 4)。channelId は Mirakurun の service id (`networkId * 100000 + serviceId`) をそのまま使い、programId など 15 箇所前後がこの式に依存。

- **channelId の意味は変えない**。論理チャンネル = (networkId, serviceId)。バックエンドが変わっても同じ放送局なら同じ channelId。別地域の系列局は networkId が違うので自然に別局になる
- `IBackendProvider` (1 バックエンド = 1 インスタンス):
  - `id: string` (`'default'` = 既存 config の mirakurunPath)、`kind: 'mirakurun' | 'mirakc' | 'edcb' | 'http-ts' | 'dlna-live'`
  - `capabilities: { live: boolean; record: boolean; epg: boolean; tuners: boolean; logo: boolean }`
  - `getServiceStream(req: { channelId; priority; decode; signal?; purpose: 'live' | 'record' | 'data-broadcasting' }): Promise<http.IncomingMessage | Readable>`
  - `getProgramStream(...)`、`getPrograms(...)`、`getServices()`、`getTuners()`、`getStatus()`、`getLogoImage(channelId)` (capability が false のものは呼ばれない)
- `IBackendRouter.selectForStream(channelId, purpose)` → 候補を優先順に返す。段階 1 は常に `[default]`
- 段階 1 の DI: `IBackendRegistry` / `IBackendRouter` を Operator と Service の両方で singleton 登録。既存の `IMirakurunClientModel` は残し、`MirakurunBackendProvider` がそれを包む
- 段階 1 で経路を差し替えるのは**ストリーム取得 7 箇所だけ** (LiveStreamSourceManageModel / LiveStreamBaseModel 旧経路 / DataBroadcastingManageModel / RecordingStreamCreator 4 箇所)。EPG・チャンネル・チューナーは段階 2 以降
- 共有状態 (チューナー lease・健全性) はプロセスごとに持たず Operator を正とし、Service は IPC で問い合わせる (段階 2)

## 3. DLNA sidecar (C-DLNA-SIDECAR)

前提 (調査): pydtcpip v1.0.3 (MIT、Python >= 3.13) は**受信 (Sink) 専用**で、保護コンテンツの送信 (Source) は無い。Move の保存先はファイル (FileSink) が必須 (persist の契約)。進捗は `on_event` の pydantic イベント。キャンセルは asyncio cancel で、FINALIZE 送信後は不可。

- sidecar は **Operator が起動・監視する子プロセス** (`python -m epgstation_dlna_sidecar`、リポジトリ内 `dlna-sidecar/`)。通信は stdin/stdout の **JSON Lines RPC** (`{"id","method","params"}` → `{"id","result"|"error"}`、非同期通知は `{"event", ...}`)。**RPC 経路は**ネットワークへ口を開かない。例外として、レコーダー起点のダビング受信 (`startReceive` → pydtcpip `DubbingReceiver`) だけは HTTP 待受と SSDP 広告を行う。これは利用者が明示的に開始したときだけ有効にし、`stopReceive` / sidecar 終了で必ず閉じる。待受は params で指定された LAN 側インターフェースのアドレスにだけ bind し (0.0.0.0 にしない)、ポートは params 指定 (既定は pydtcpip の既定)。受け入れる送信元は登録済み機器のアドレスに制限できるなら制限する。待受の開始・終了・接続元はログ (stderr) に出す
- 大容量データは RPC に載せない。Move / ダビング受信は sidecar が直接ファイルへ書き、完了時にパスとハッシュを返す
- 機器・コンテンツのキャッシュは EPGStation 側 DB (Operator が書く)。Service は DB を読み、操作は IPC RPC で Operator へ依頼
- DTCP 認証情報は EPGStation 側で `ISecretCrypto` 暗号化保存し、sidecar 起動時に環境変数 `PYDTCPIP_CERTIFICATE` / `PYDTCPIP_PRIVATE_KEY` で渡す (ファイルへ平文で書かない。ログ・診断へ出さない)
- **RPC のメッセージ型の正は `src/model/dlna/sidecar/DlnaSidecarProtocol.ts`** (Python 側はこれに合わせる)。転送の相関キーは `transferId`、cancel の params は `{ targetId }`、ProtectionValue は `{ copyCount: number | null, known: boolean, source: string }`
- EPGStation → レコーダーへの**保護コンテンツ送信は実装しない** (Source 実装が無いため)。capability `dtcpSource: false` で UI に理由を出す。認可済み SDK 用の `IDtcpSourceProvider` の口だけ用意する。非保護コンテンツの通常 DLNA アップロード (CreateObject) は別途調査

### 3.1 v3 で追加した契約 (2026-11-29)

- **Move 対応は三値**: item DTO の `moveSupport` / `transactionMoveSupport` = `{ status: 'supported' | 'unsupported' | 'unknown', source }`。PYD の `known` かつ True → supported、`known` かつ False または `unsupported` → unsupported、`omitted` / `not_observed` → unknown (**省略は非対応を意味しない**)。旧 boolean は互換のため残す (supported のときだけ true)。移動を拒否するのは `unsupported` のときだけ (クライアント `getMoveBlockReason`、サーバ `TransferPolicy`)。旧キャッシュ (新キー無し) は unknown。未検証機種 (`profileUnverified`) の Move を自動で試さない。resource DTO に `isMoveOnly` / `variantKind` を追加 (プロトコル版は 1 のまま)
- **再生**: `GET /api/dlna/devices/{deviceId}/items/{itemId}/playback` (管理者限定) が再生可否 (`available` / `unconfirmed` / `no-resource` / `device-offline` / `stale` / `no-credentials` / `sidecar-unavailable` / `not-authorized` / `unsupported-protection`) と候補リソースを返す。move-only の版は候補から除く。判定はサーバが正で、クライアントは表示だけ。再生可否と移動可否は別
- **保護ビットでは再生を拒否しない** (利用者の決定。v2 の「ログイン必須・no-store」等の追加条件も課さない)。非保護と同じ認可 (/dlna は管理者限定) で、保護と非保護で分岐しない
- **DTCP-IP 録画の再生**: sidecar が `DTCPClient.stream` (pydtcpip 公開 API。Move ではなくコピー回数を消費しない) で受信し、Service が開いた `127.0.0.1` の 1 回限りの受け口へ復号データを流す (`startPlayback` / `stopPlayback` / `playback` 通知)。復号データをディスクへ書かない。同時 2 件。再生で Move / FINALIZE / COMPLETE を呼ばない。DTCP2 などは `unsupported-protection`。**実機未検証** (コピー回数が変わらないことも未確認)。Range は非対応 (全体を 200 で返す)。時間シークは機器の広告 (`supportsTimeSeek`) の判定だけで、時間範囲付き再生は未配線
- **外部録画のクライアント**: `VideoParam.type = 'ExternalDlna'` (`videoFileId` / `recordedId` を持たない)。通常録画の履歴・位置・実況・SNS・データ放送・オフライン保存・ネイティブ再生は適用しない

## 4. キャプチャメタデータ (C-CAPTURE)

KonomiTV 互換の EXIF は `doc/next-gen/KONOMITV_SPEC.md` の A 節が正。EPGStation 独自拡張は KonomiTV の JSON に混ぜず、別の EXIF 領域 (UserComment 0x9286 に `EPGS1:` 接頭辞付き JSON) に入れる。内部 IP・ファイルパス・トークンを入れない。

## 5. 録画品質 (C-QUALITY)

- `RecordedQualityLevel = 'verified-normal' | 'assumed-normal' | 'drop-detected' | 'scramble-detected' | 'incomplete' | 'unknown'`
- 評価関数は `src/util/RecordedQualityUtil.ts` の `evaluateRecordedQuality(input)` 1 か所 (サーバ・クライアント共有。Node API をトップレベルで使わない)。入力: ドロップログ (errorCnt / dropCnt / scramblingCnt、無ければ null)、録画セッション結果 (completed / partial / failed / null と欠落秒数)、録画元 (`'local' | 'external'`)
- **正常相当 (`assumed-normal`) は根拠があるときだけ** (v3 で変更。旧: 民生機は異常情報が無ければ常に正常相当): Drop ログが無い録画で、(a) 録画結果が completed かつ `gapSec === 0` と確認でき (null は不可)、または (b) 録画セッションが無い旧録画・取り込み録画で、かつファイル検査 (存在・形式・音声/映像・再生時間) がすべて肯定のときだけ。`verified-normal` は Drop ログ有りの実測だけで、ffprobe の成功だけでは出さない。`gapSec === null` を 0 にしない。`unknown` の理由は `reasons` の `no-drop-log` / `no-session` / `inspection-pending` / `storage-offline` / `analysis-failed` / `insufficient-evidence`。検査結果は `video_quality_inspection` (SeriesQualityInspectionManageModel が ffprobe の軽量検査だけで作る。全編デコードしない) から渡す。PC 録画でドロップログが無いものは `unknown`。取れていない Drop 数を 0 と捏造しない
- 候補の並べ替えは `src/util/SeriesRecordingSelector.ts` (同等品質なら local を優先)

## 6. 転送ジョブ (C-TRANSFER)

- 方向は `'import'` (レコーダー → EPGStation) のみ実装。`'export'` (EPGStation → レコーダー) は保護コンテンツの Source 実装が無いため作らず、非保護の通常 DLNA アップロードは別途調査 (capability で無効化し理由を出す)
- 種別 `mode`: `'move'` (GET Move。コピー回数を 1 消費、残 0 で元が消える) / `'copy'` (コピー可能な場合) / `'receive'` (レコーダー起点のダビング受信)
- 状態: `QUEUED → PREPARING → TRANSFERRING → VERIFYING → FINALIZING → COMPLETED`、ほかに `FAILED` / `CANCELLED` / `RECOVERY_REQUIRED`。`finalizeSent` が true になった後は取り消し不可
- 永続: テーブル `media_transfer_job` (id, deviceId, objectId, title, mode, state, totalBytes?, transferredBytes, outputPath, sha256?, sidecarTransferId?, finalizeSent, protectionBefore JSON, protectionAfter JSON, error?, recordedId? (取り込み後), attempts, createdAt, updatedAt, startedAt?, finishedAt?) と `media_transfer_event` (jobId, at, state, message)。Operator が管理し、ブラウザを閉じても継続
- 再起動時: `TRANSFERRING` で `finalizeSent=false` → pydtcpip の再開情報で `resumeMove`、`finalizeSent=true` で完了不明 → `RECOVERY_REQUIRED` (機器のコピー回数を再確認するまで再転送しない)。二重 Move を防ぐため、同じ (deviceId, objectId) の未完了ジョブは 1 件まで
- API: `GET /api/transfers` (一覧、状態フィルタ、ページング)、`GET /api/transfers/{id}` (詳細 + イベント)、`POST /api/transfers` ({ deviceId, objectIds[], mode, resourceIndex? } → 作成したジョブ。事前確認の警告 (最後の Move / コピー回数不明 / 保護録画) は `POST /api/transfers/preview` が返し、作成時は `acknowledgeWarnings: true` が必須)、`POST /api/transfers/{id}/cancel`、`POST /api/transfers/{id}/retry`、`POST /api/transfers/{id}/resolve` (RECOVERY_REQUIRED の手動解決)。進捗は Socket.IO `transferProgress` ({ id, state, transferredBytes, totalBytes, bytesPerSec })。すべて管理者限定 (`/transfers`)
- 取り込み: 完了後に既存 `ImportJobManageModel` の登録処理で recorded へ登録 (重複は既存の強一致判定)。オリジナル品質のまま、再エンコードしない
