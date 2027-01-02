# EPGStation (stuayu フォーク) プロジェクト概要

開発規約・AI エージェントの運用・自動検証は [AI 開発方針](development/AI_DEVELOPMENT_POLICY.md) を参照。

## 再生セッションの診断

追加の Mirakurun / mirakc は `backends` に登録し、ライブ開始時に優先順で選ぶ。死活監視と切替状態は Service 内に保持し、録画とデータ放送は従来どおり default を使う。

配信開始時の UUID で画質切替や再接続を同じ再生セッションにまとめ、配信ごとに generation を進める。Service 内でセッション最大 200 件、各診断最大 200 件を保持し、最後の配信停止から 10 分後に破棄する。診断は所有者の Socket.IO へ送り、API から最新 50 件を取得できる。認証有効時の匿名接続は所有者を特定できないため診断を通知・公開せず、ID 指定による再利用も受け付けない。

追加バックエンドがある構成では Operator と Service が遮断状態を IPC で通知し合う。60 秒で失効するヒントであり、ローカルの遮断器は書き換えない。録画候補は除外せず後ろへ回す。

ライブ診断の既定バックエンドは世代ごとの実際の接続先とし、今回の open で優先候補が失敗した切替は前回の選択に関係なく通知する。共有上流に後から加わる視聴への重複通知はしない。

## 読み取り専用オフライン画面

番組表・放映中・予約一覧・ルール一覧・チャンネル・設定の許可 GET 応答は、端末別設定が有効な場合に専用 IndexedDB (`epgstation-offline-api`) へ保存する。通信失敗時は同一ログインユーザー識別子の完全一致 URL 応答を優先し、時刻クエリ (`startAt` / `endAt` / `time` 等) だけが異なる場合は他のクエリが一致する最新応答を返す。上限は30MiB / 500件の LRU。容量制限で保存できない場合は古い項目を削除して再試行する。POST / PUT / DELETE はブラウザがオフライン、またはキャッシュへフォールバックした後に送らない。録画オフライン保存領域とは別 DB で管理し、録画データへ触れない。オフライン起動でも番組表・放映中・予約・ルールへ移動でき、保存が無い応答は利用不可として表示する。放映中と番組表は予約情報の取得に失敗しても、保存済み番組データがあれば予約表示を省いて表示する。Socket.IO と status polling は起動しない。

## OpenTelemetry

`observability.otel.enabled` が true の場合のみ Node SDK を動的に読み込み、OTLP/HTTP で traces / metrics を送る。Operator と Service は独立して初期化し、`service.name` は設定した名前にプロセス種別 (`operator` / `service`) を付ける。無効時は SDK を import しない。ログは log4js を使い続ける。計装 API は `src/model/observability/Telemetry.ts` に集約する。

日本の DTV 録画管理ソフトウェア EPGStation のフォーク版。
上流は [l3tnun/EPGStation](https://github.com/l3tnun/EPGStation) で、本フォーク (stuayu 版) は
**Windows 完全対応**・**県外地上波対応 (NW1〜NW40 チャンネル型の追加)**・**Mirakurun dev 版 (stuayu/Mirakurun) との連携** を主軸に拡張している。
フォーク独自の変更点の詳細はすべて [changelog-fork.md](changelog-fork.md) にある。

- 言語/ランタイム: TypeScript / Node.js 26 (CI も 26.x。24.x も可)
- サーバ: Express 5 + express-openapi, TypeORM 1.1 (SQLite / MySQL), inversify (DI), log4js, socket.io
- クライアント: Vue 3 + Vuetify 4 (クラスコンポーネント + `vue-facing-decorator`), inversify による独自 State 管理 (Vuex 不使用)。ビルドは Vite
- 動画再生: [DPlayer (tsukumijima フォーク)](https://github.com/tsukumijima/DPlayer) に統一 (タグ固定)。HLS は hls.js、低遅延ライブは mpegts.js、ARIB 字幕は DPlayer 内蔵の aribb24.js (`client/src/components/video/`)
- チューナーバックエンド: Mirakurun (`stuayu/Mirakurun` のタグ固定)

## プロセス構成

宅内テレビへの提供は Service 内蔵の [DLNA MediaServer](conf-manual.md#dlnamediaserver) が担当する（既定 ON）。局台帳と地域判定を使い、ライブと録画を宅内専用ポートへ公開する。以下の外部機器取り込みとは独立し、サイドカーは不要。

DLNA MediaServer の DTCP-IP 送出 (REGZA など保護付きの再生) は、Node 側 (`src/model/dlna/server/`: `DlnaDtcpSourceModel` / `DlnaSidecarProtocol`) と Python sidecar の `epgstation_dlna_sidecar/dtcp_source/` (pydtcpip) に分かれる。ライブは放送の TS を、録画は `/media/{id}.m2ts` (`DlnaTtsFile.ts` が 188 → 192 バイトのタイムスタンプ付き TS へ変換する。大きさは `floor(元 / 188) * 192`、到着時刻は録画の平均ビットレートからパケット番号で決めるため Range でも一定) を、sidecar が PCP に暗号化して返す。機器の証明書・秘密鍵は環境変数 (`DTCP_SOURCE_CERTIFICATE` / `DTCP_SOURCE_PRIVATE_KEY`) だけで渡し、設定ファイル・ログ・リポジトリへ置かない。**AKE の TTL は DTCP-IP の仕様 (近接性) のとおり 3 に固定** (`dtcp_source/server.py` の `AKE_TTL`。設定化・自動測定・引き上げは禁止)。

DLNA 連携は既定で無効。有効時は Operator が Python sidecar を管理し、探索した機器と手動同期したコンテンツを DB にキャッシュする。Service はキャッシュを読み取り、探索と同期を IPC で Operator に依頼する。

レコーダーとの転送ジョブ (DLNA の Move とダビング受信) は Operator の `TransferJobManageModel` が管理し、状態を `media_transfer_job` へ永続化する。同じ機器・同じ objectId の未完了ジョブは 1 件までで、FINALIZE 送信後は取り消さず、再起動後は機器へ再転送せず再開または確認待ち (`RECOVERY_REQUIRED`) にする。API は管理者限定。

省電力 (`power.enabled`) は Operator の `PowerManageModel` が録画・予約イベントと定期確認で状態を判定する。Service は IPC でエンコード待ち/実行中とライブ/録画配信数を 10 秒ごとに報告する。次予約前のウェイクタイマー登録に失敗した周期は休止しない。休止予定は `power.suspending` 通知と Socket.IO で配信し、`POST /api/power/cancel` で次の idle 遷移まで取消できる。既定無効。

サムネイルは録画単位で現在の代表VideoFileを選ぶ。`encoded`を優先し、同種なら最新ID、無ければ先頭を使う。Thumbnailには生成元VideoFileのID・サイズ・解析時刻を保存し、VideoFile追加・サイズ更新・メタデータ解析で世代が変わった場合だけ再生成する。

シーンサーチは録画完了後に Operator がローカルの本編 TS を 10 秒間隔で 1 回デコードし、320×180 のフレームを WebP スプライトと JSON にまとめる。通常サムネイルと字幕索引の共通直列キューへ投入し、サムネイル・字幕より後に処理する。保存先はサムネイル保存先、ファイル名は `<recordedId>.tile.webp` / `.tile.json`。`GET /api/videos/{videoFileId}/scenes` が metadata、同 `/scenes/tile` が録画 API の認証下で画像を返す。再生画面はシーク位置の縮小画像とシーン時刻一覧を表示し、録画削除で sidecar もステージ退避して削除する。既定で有効。

CM チャプター検出は試験的機能として既定無効。Operator が録画完了時または IPC 経由の手動 API 依頼で MPEG-TS の音声無音を調べ、15 秒単位の CM 区間を推定する。無音のみで判定するため精度に限界があり、チャプターが既にある動画は対象外。判定材料 JSON は動画の拡張子を置き換えた名前で保存する。

`dist/index.js` (親) を起動すると **2 プロセス構成** で動作する。

番組開始前リマインダーは番組 ID・局・開始時刻を SQLite / MySQL に保存し、Operator が EPG / EIT 更新に追従してタイマーを再設定する。通知は Webhook / Discord と接続中 Web UI (Socket.IO) へ送る。ブラウザ通知は利用者の許可後に表示し、Web Push は未実装。

```mermaid
flowchart TB
    subgraph OP["Operator (親プロセス) — src/index.ts"]
        RSV["予約管理 / 録画実行"]
        EPGU["EPG 更新 (EPGUpdater を子として spawn)"]
        STORAGE["ストレージ監視 / サムネイル / シリーズ判定"]
    end

    subgraph SV["Service (子プロセス) — src/model/service/ServiceExecutor.ts"]
        API["Web API (express)"]
        STREAM["ストリーミング配信"]
        ENC["エンコード管理"]
        SIO["socket.io 通知"]
    end

    TUNER["Mirakurun / 互換実装"]
    DB[("DB (SQLite / MySQL)")]

    TUNER --> OP
    TUNER --> STREAM
    OP <-- "IPC (src/model/ipc/)" --> SV
    OP --> DB
    SV --> DB
```

**図で全体像を掴みたい場合は [architecture.md](architecture.md)** (受信環境の全体像、録画が生まれるまで、
ストリーミングの経路、EPG のリアルタイム追従を mermaid でまとめてある)。

- 親 → 子は [index.ts](../src/index.ts) の `runService()` が spawn し、落ちたら自動再起動
- **Mirakurun 未接続でも起動する**: 起動時の疎通確認 (`ConnectionCheckModel`) は有限回で打ち切り、30 秒間隔のバックグラウンドリトライで復旧時に自動反映。状態は `GET /api/status` で取れ、Web UI が警告バナーを出す (DB 接続は必須)
- プロセス間通信は `src/model/ipc/` (`IPCServer` = 親, `IPCClient` = 子, 定義は `IPCMessageDefine.ts`)

## ディレクトリ構成

### サーバ (`src/`)

| パス | 役割 |
| --- | --- |
| `src/index.ts` | エントリポイント (Operator)。init → runOperator → runService → cleanup → runEPGUpdater |
| `src/db/entities/` | TypeORM エンティティ |
| `src/db/migrations/{mysql,sqlite}/` | DB 種別ごとのマイグレーション |
| `src/lib/` `src/util/` | 汎用ライブラリ / 純粋関数ユーティリティ |
| `src/model/ModelContainerSetter.ts` | **DI バインディングの中心。新規クラスは必ずここに登録** |
| `src/model/backend/` | 受信バックエンドの Provider・Registry・Router (段階 1 は既定の Mirakurun 互換接続のみ) |
| `src/model/db/` | TypeORM Repository をラップしたデータアクセス層 (`I*DB.ts` / `*DB.ts`) |
| `src/model/operator/` | 録画エンジン本体: reservation / recording / recorded / rule / storage / thumbnail / externalCommand。`RecordingSessionTracker` が session / attempt の永続化・結果判定・telemetry span を管理し、`RecordingResumeCoordinator` が復帰状態を準備、`RecorderModel` が予約と録画の段取りを管理。`GET /api/recording-results` は開始前失敗を含むセッション結果を返し、録画データの無い結果は `recording.resultRetentionDays` 日保持する (既定 90 日) |
| `src/model/epgUpdater/` | EPG 更新 (Mirakurun イベントストリーム購読 + 定期実行) |
| `src/model/event/` | EventEmitter ベースの内部イベント |
| `src/model/ipc/` | Operator ⇔ Service 間 IPC |
| `src/model/api/` | API ビジネスロジック層 (express 非依存) |
| `src/model/service/api/` | express-openapi ルートハンドラ。**ディレクトリ構造 = URL パス** |
| `src/model/service/encode/` | エンコードプロセス管理 |
| `src/model/service/stream/` | ライブ/録画済み × 通常/HLS のストリーミング |
| `src/model/stream/capability/` | SourceAnalyzer / SourceCapabilities / ClientCapabilities |
| `src/model/stream/preset/` | StreamPresetRegistry (Built-in / Legacy / config 統合) |
| `src/model/stream/resolver/` | PlaybackPolicyResolver (端末・映像特性から再生方式決定) |
| `src/model/stream/builder/` | LiveCommandBuilder / RecordedCommandBuilder |
| `src/model/encoder/` | 起動時の QSVEncC / NVEncC / VCEEncC / ffmpeg HW エンコーダ検出と結果キャッシュ |
| `src/model/service/dataBroadcasting/` | データ放送 (BML) 用 WebSocket サーバ (映像プレイヤーとは別経路) |
| `src/model/series/` `src/model/metadata/` | シリーズ判定と外部辞書 (しょぼいカレンダー / Annict / Wikidata) |
| `src/model/Configuration.ts` | `config/config.yml` の読み込み (fs.watchFile でホットリロード) |

### クライアント (`client/src/`)

| パス | 役割 |
| --- | --- |
| `main.ts` | エントリ。DI コンテナ初期化 → サーバ config 取得 → Vue 生成 |
| `router.ts` | vue-router ルート定義 + スクロール位置復元 (**hash モード**) |
| `views/` `components/` | ページ / 機能別コンポーネント (guide, recorded, reserves, search, series, video, watch など) |
| `model/ModelContainerSetter.ts` | クライアント側 DI 登録 (サーバと同じパターン) |
| `model/api/` | REST API ラッパー (`RepositoryModel` = axios 共通層 + 機能別 `*ApiModel`) |
| `model/state/` | 画面ごとの State クラス (Vuex の代わり) |
| `model/storage/` | localStorage 永続化 |
| `model/socketio/` | socket.io クライアント (`updateStatus` / `updateEncode` / `updateOnAirProgram` / `updateProgram`) |

### API 仕様の共有

- ルートの **`api.yml`** (OpenAPI 3.0.1) が仕様の正。express-openapi がこれを読んでバリデーション/ルーティングする
- ルートの **`api.d.ts`** がサーバ・クライアント共有の型定義 (`import * as apid from '.../api'`)
- 本フォークでは `ChannelType` に `NW1`〜`NW40` (県外地上波) と `BS4K` / `CS4K` を追加済み

## 主要ワークフロー別・変更対象ファイル

| やりたいこと | 触るファイル |
| --- | --- |
| API エンドポイント追加 | `api.yml` → `src/model/service/api/**` → `src/model/api/**` → `ModelContainerSetter.ts` → `api.d.ts` |
| DB スキーマ変更 | `src/db/entities/` → `npm run orm-gen --db=<mysql\|sqlite> --name=<Name>` (**両方**) → `src/model/db/**` |
| チューナー別予約 | `src/model/operator/reservation/Tuner.ts`, `src/model/api/tuner/`, `client/src/views/Reserves.vue`。`/api/reserves` の `plannedTunerIndex` と `/api/tuners` を使う。画面の割当は EPGStation 内部の planner 計画で、実チューナーは Mirakurun が選ぶ。予約単位のチューナー指定は提供しない。 |
| 録画・予約ロジック | `src/model/operator/{reservation,recording,rule}/**` |
| 自動予約ルール検索 | `src/model/db/ProgramDB.ts`, `client/src/components/search/SearchOption.vue` | 除外キーワードは既存ルールが `all`、新規作成は `any`。あいまい検索は既定無効。曜日・時刻範囲は複数指定でき、日跨ぎ後は翌日の曜日で判定する。SQLite の正規表現・大文字小文字対応状況は `/api/config` の `ruleSearchCapabilities` を参照 |
| EPG 更新 | `src/model/epgUpdater/**` |
| エンコード | `src/model/service/encode/**` |
| ストリーミング | `src/model/service/stream/**` |
| Operator⇔Service 通信追加 | `src/model/ipc/IPCMessageDefine.ts`, `IPCServer.ts`, `IPCClient.ts` |
| 設定項目追加 | `src/model/IConfigFile.ts`, `Configuration.ts` (DEFAULT_VALUE), `src/model/config/ConfigSchema.ts` (単一定義元), 両テンプレート |
| クライアント新ページ | `client/src/views/` → `router.ts` → `model/state/**` → `model/ModelContainerSetter.ts` → ナビゲーション |

## コーディング規約 (両側共通)

- **インターフェース分離**: DI 対象は `IXxx.ts` + `Xxx.ts` (`@injectable()`) のペア。文字列トークン `'IXxx'` で bind し、`container.get<IXxx>('IXxx')` で取る
- **命名**: PascalCase + 役割サフィックス (`~Model`, `~ManageModel`, `~DB`, `~ApiModel`, `~State`, `~Util`)。ファイル名 = クラス名
- **namespace 定数**: クラス定義直後に同名 `namespace` で定義
- **Provider パターン**: 複数インスタンスが要るもの (Recorder, Encoder, Stream) は `toProvider()` でファクトリ注入
- **JSDoc 風の日本語コメント** を public メソッドに付与
- **エラーハンドリング**: サーバ API は try/catch → `api.responseServerError()`。クライアントは try/catch → `ISnackbarState.open()` + `console.error`
- Lint/Format: ESLint (Flat Config) + Prettier。`npm run lint` / `npm run format:check` で検査し、修正は `npm run lint:fix` / `npm run format` で行う。ビルドには含まれない

## ビルド・運用

```bash
npm run all-install   # サーバ + クライアントの依存インストール
npm run build         # Linux/Mac (build-win で Windows)
npm run typecheck     # 出力せずサーバの型検査
npm run build-server  # dist を消去してサーバをコンパイル
npm run build-client  # Web UI の型検査とビルド
npm start             # node dist/index.js
npm run backup / restore       # DB バックアップ / リストア
npm run recover-channel-name   # 過去の録画の放送局名を復元 (既定 dry run, --apply で更新)
```

- テストは node:test ベース: `test/ut` (単体、行カバレッジ 80% ゲート) / `test/ita` (実 sqlite) / `test/itb` (HTTP スタブ)。`npm test` = ut + ita、`npm run test:ci` = + itb
- 設定は `config/config.yml` (テンプレートから起動時に自動コピー)。ログ設定は `config/{operator,service,epgUpdater}LogConfig.yml`
- マイグレーションは起動時に自動実行 (`migrationsRun: true`)
- Docker: `Dockerfile.alpine` / `Dockerfile.debian` のマルチステージ
- CI: `ci.yml` が検査と 3 OS × Node 26 のビルドを実行し、`docker.yml` は GitHub Container Registry (`ghcr.io/stuayu/epgstation`) へ公開する。`release.yml` は検証済み成果物を再利用し、条件を満たさない場合は再ビルドする
- データ放送 (BML) は `web-bml` を npm 依存として使うだけで追加のビルド手順は無い

## 主要機能と実装場所

詳細な設計と経緯は `doc/changelog-fork.md` にある。ここは「どこを見ればよいか」の索引。

| 機能 | 入口 | 要点 |
| --- | --- | --- |
| シリーズ自動マッピング | `src/model/series/`, `src/model/metadata/` | 下記「シリーズ判定」参照 |
| TS 解析 | `src/model/recorded/ts/TsInfoAnalyzer.ts`, `src/model/video/VideoFileAnalyzeModel.ts` | 下記「TS 解析」参照 |
| 録画字幕の検索 | `src/model/recorded/caption/`, `src/model/service/api/recorded/captions.ts`, `client/src/components/recorded/RecordedSearchMenu.vue` | Operator が録画完了後に字幕を直列抽出し、`data/caption-index.sqlite` の FTS5 trigram へ記録する。Service は読み取り専用で検索し、3 文字未満は録画 ID 指定後に `LIKE` を使う。録画削除時は該当行を消す。 |
| 放送局の系列 | `src/model/channel/BitParser.ts`, `BroadcastAffiliationData.ts` | 正は放送波の BIT (PID `0x0024`)。Mirakurun API では取れないため録画/配信経路から受動収集し `channel_affiliation` へ貯める。未受信の局は同梱データ (networkId 実測 127 局 + 局名 → 系列 129 局) で補い、どちらにも無い局だけ「未分類」。番組表・放映中のグルーピング軸 (地域別 / 系列別) は `/affiliations` のスイッチで切り替え |
| 実況コメント | `client/src/util/Jikkyo*.ts`, `src/model/service/stream/util/BroadcastTimeExtractor.ts` | サーバが TS の TDT/TOT から放送時刻を取り `GET /api/streams` の `broadcastTime` で配る。クライアントは「サーバ遅延 + 再生バッファ + 手動オフセット」だけ描画を遅らせる。ライブでは NX-Jikkyo へ匿名投稿でき、端末設定の共通ミュート判定を弾幕・ライブ/過去ログ一覧・オフライン視聴へ適用する |
| オフライン保存動画の実況 | `client/src/util/JikkyoKakologClient.ts`, `src/util/OfflineJikkyoParam.ts`, `client/src/services/OfflineVideos.ts`, `client/src/views/OfflineVideoWatch.vue` | 保存時に `videoFile.startAt` 基準の実況チャンネル・取得範囲とチャプターを保存。オンライン再生時は保存値を優先し、旧形式は EPGStation API で解決して書き戻す。コメント取得失敗は再生を止めず、`online` 復帰時に未取得区間を再試行。Service Worker は外部過去ログ API を passthrough。オフライン視聴では VirtualTimeline の全体時間軸、チャプターマーカー、SNS (回線接続時) を使える |
| テーマカラー | `client/src/util/ThemeColorUtil.ts`, `client/src/plugins/vuetify.ts` | Vuetify theme に独自色 `appTheme` を登録し、設定 > 表示 で 8 色から選ぶ (端末ごと・localStorage)。適用先はヘッダー・ナビゲーションドロワー・トグルスイッチ・プログレスバー。**`primary` は差し替えない** (`color="primary"` を明示している全箇所が連動してしまうため)。色の定義はライト用 / ダーク用の 2 値を持ち、`apply()` が両テーマを同時に書き換える |
| 視聴画面 | `client/src/components/watch/WatchLayout.vue` | `position: fixed` の全画面レイアウト。左にアイコンナビ、上に番組情報バー、右に情報パネル (名前付きスロットで差し替え)。視聴中はグローバルナビを畳む。**レイアウトは幅ではなく向きで決まる**: 縦持ち (`orientation: portrait`) の 1024px 以下だけ縦積みにし、横持ちは左右分割のまま (縦積みにすると映像だけで画面が埋まりパネルの高さが 0 になる)。狭い縦持ち (720px 以下) では左のアイコンナビとパネル見出しを畳み、上部と映像を実寸固定にして余りをパネルへ渡す。上部バーの「映像を小さくする」トグル (`isWatchVideoCompact`) は幅ではなく枠の高さだけを下げる (幅を詰めると DPlayer のコントロールが重なる) |
| ストリーミング再生 | `src/model/stream/{capability,preset,resolver,builder}/`, `src/model/service/api/**/playback-options.ts`, `client/src/components/video/quality/`, `client/src/model/state/video/` | SourceAnalyzer → StreamPresetRegistry → PlaybackPolicyResolver → Live/RecordedCommandBuilder。Playback API 2 系統と端末能力対応の画質選択 UI。Playback API は preset id と container 別 mode を返し、DPlayer quality と配信選択ダイアログは同じ profile 一覧を使う。**再生中の画質切替は DPlayer の設定メニューだけが入口** (プレイヤー右上に別の設定アイコンを置かない)。**配信選択ダイアログの画質一覧はダイアログの中でインライン展開する** (別のモーダルを重ねない)。画質 → サーバ mode は `PlaybackProfile.modes[<container>]` で引く (プロファイル配列の添字を mode に流用しない)。DPlayer は `modes` が数値を持つ方式×画質だけを平坦な一覧へ出し、方式ラベルと画質ラベルを `PlaybackLabelUtil.ts` で「標準 (HLS) > 1080p 高画質」のように結合する。方式切替は同一 index の `switchQuality()` に依存せず、`VideoContainer` が対象コンポーネントとストリームを再生成し、録画の再生位置を引き継ぐ。**一覧へ出す方式は `VideoContainer` が prop (`selectablePlaybackContainers`) で各映像コンポーネントへ渡す** — 子コンポーネントはシーク・画質切替のたびに自分で `setPlaybackProfiles()` を呼び直すため、prop で持たせないと呼び直しのたびに一覧が現在の方式 1 つへ縮む (実測: 一覧 11 件 → 1 件)。**`setPlaybackProfiles()` の「現在位置」には quality 配列の添字ではなく実際のサーバ mode を渡す** (`currentMode` 引数)。添字を渡すと選択中の項目を取り違え、M2TS-LL で再生中なのに「MP4 > おまかせ」が選択中と表示される。 **同じ role のプリセットを複数持つ構成 (HEVC 版と AVC 版の M2TS-LL 720p など) では表示名が完全に一致する**ため、`disambiguatePlaybackLabels()` が重複したものだけへ `(HEVC)` / `(H.264)` を足す。判定材料の `PlaybackProfile.videoCodec` は `StreamPreset.output.codec` をそのまま API に載せたもの。**表示ラベルの引き当てキーは `PlaybackProfile.role`** (`auto` / `original` / `original-mpeg2` / `original-hevc` / `2160p-high` / `1080p-high` / `1080p` / `720p` / `data-saver`)。`profile.id` は `live-m2tsll-1080p-avc` のような実プリセット id なので、id で辞書を引くと `auto` 以外は必ず外れる (実際に一言説明とバッジが出ていなかった)。`role` はサーバが `PlaybackApiModel.builtinRole()` で決めて API に載せる。 **「おまかせ」プリセットを返すのはライブだけ**で、録画の配信では `profiles` に `auto` が入らない。`PlaybackOptionsState.getInitialPresetId()` は `auto` が無ければ `recommended.resolvedId` を初期選択にする (`auto` のままだと、一覧のどれも選択されていないのにボタンだけ「おまかせ」と出る)。 **画質の表示ラベル (名前・一言説明・技術詳細・バッジ) は `client/src/util/PlaybackLabelUtil.ts` の 1 か所で決まる** (`getPlaybackLabel()` / `getPlaybackShortLabel()`)。配信選択ダイアログの一覧と DPlayer 設定メニューの両方がここを経由するため、表記を変えるときはここだけを直す。設定 > 再生の既定値 (既定の画質 / 映像補正 / HDR / モバイル回線では画質を下げる) は `playback-options` の `profile` / `preferHdr` / `preferCorrection` / `saveData` として渡り、`PlaybackPolicyResolver` の自動選択に**加減点として**反映する (候補を絞り込まないので設定に合う候補が無くても再生できる)。既存 `stream:` は従来経路を維持。**DPlayer の quality 配列を更新するときは内部 `blob:` URL や空の `video.src` を採用せず、元の配信 URL (`options.video.url`) を優先する。mpegts.js 初期化 URL が空なら fail-fast する** |
| 録画番組のオフライン保存・再生 | `src/model/api/video/OfflineVideoApiModel.ts`, `src/model/service/api/videos/{videoFileId}/offline.ts`, `src/model/service/stream/llhls/OfflineFmp4RecordStream.ts`, `client/src/services/OfflineVideos.ts`, `client/src/views/OfflineVideos.vue`, `client/serviceWorker.template.js` | 録画 HLS プロファイルを `Fmp4Packager` で約6秒単位の fMP4 レコードへ逐次変換し、EPGODL2 の init/master/segment/end を Cache Storage / IndexedDB へ保存。MPEG-2 と非 iOS の HEVC Original は元 TS を188 byte境界・最大16MiBのチャンクで Cache Storage へ保存し、Service Worker が Range 要求をチャンクから組み立てて206/416で返す。iOS / iPadOS の `original-hevc` は `format=fmp4` で映像 copy (`hvc1`)・音声 AAC 再エンコードの fMP4 レコードへ切り替え、既存の `OfflineHLSVideo` でネイティブ HLS 再生する。`format=fmp4` は HEVC だけ受理し、`original-mpeg2` は変換対象外。Range 無し要求は保存ファイル全体を200で返し、`Content-Range` は付けない。**Range 無しの元 TS も Service Worker が `pull()` で読み手の要求ごとに少しずつ返し、保存チャンクを最大2MiBへ分割する。** **mpegts.js は TS VOD のキーフレーム index が無いと先読み範囲外へ seek できないため、オフライン original-hevc は `original.ts?offset=<188 byte境界>` を offset 後の独立ファイルとして返し、同じ DPlayer 上の mpegts.js を再生成する。** 保存時は番組情報、音声トラック一覧、局ロゴをスナップショットし、オフライン一覧から番組情報を表示する。保存経路は readrate・視聴用先行抑制を使わず、backpressure と自前 keep で EOF まで流す。複数音声レンディション、`CODECS` 付き master、字幕 `emsg`、ローカル HLS VOD (`VERSION:7` / `MAP`) に対応。Service Worker は Vite が index.html・assets・固定静的資産を build ごとの app cache へ precache し、navigation は network-first + index.html fallback、保存動画の `/local/offline/` は別 Cache Storage から返す。API・streamfiles・socket.io・データ放送/SNS WebSocket・サムネイル API は横取りしない。古い app cache だけ更新時に削除し、保存動画 cache は残す。保存済み元 TS のデータ放送は browser 内の `web-bml/worker` `decodeTS` を使い、保存 URL の Range fetch だけで再生する。オフライン起動時は接続系処理とAPIエラー通知を止め `/offline-videos` へ自動遷移し、画面を暗くするscrimは表示せずタイトルバーにオフライン表示を出す。録画中409、同時3件、切断時kill/枠解放。Original HEVC / MPEG-2 は保存対象、m2tsll は保存対象外 |
| 録画 M2TS-LL の再生成 | `client/src/components/video/RecordedStreamingVideo.vue`, `src/util/MpegTsLifecycleUtil.ts` | DPlayer 1.33.1 の `mediaBackendDestroy` が旧 mpegts.js 個体をクロージャで保持するため、同じ video 要素のレジューム・シークは新 URL 設定前に DPlayer の `destroyMediaBackend()` を1回だけ呼ぶ。自前の `mpegts.destroy()` や plugin 参照削除を先行させない。別要素を作る画質切替・ライブ再接続は旧 callback を退避して DPlayer の initMSE 内破棄を抑止し、旧 mpegts.js / ARIB renderer を `canplay` まで保持した後、旧 plugin 参照を復元して callback を1回だけ実行する。オリジナル MPEG-2 は DPlayer 標準の同じ callback で旧 `mpeg2toh264.destroy()` を1回実行する。**オフライン original-hevc は TS VOD のキーフレーム index 不在による範囲外 seek 不可を避け、Service Worker の offset URL で同じ video 要素上の mpegts.js を再生成する。** |
| データ放送 (BML) | `client/src/util/DataBroadcastingManager.ts`, `src/model/service/dataBroadcasting/` | `web-bml` (tsukumijima フォーク) を npm 依存で利用。iframe に隔離せず `BMLBrowser` を直接生成し、**映像要素を BML ブラウザの中へ物理的に移動**して DPlayer に組み込む。文書遷移では web-bml が古い body ごと外すため、現在の video object への再配置が必要。オンラインのライブ/録画は既存 WebSocket 経路を使い、保存済み `original-mpeg2` / `original-hevc` は `web-bml/worker` の `decodeTS` へローカル URL の188 byte境界 Range チャンクを投入するため通信断でも表示できる。録画は `videoFile.startAt + VirtualTimeline の絶対再生位置` を時計の単一基準にし、`startAt` が無い場合は推測時刻を送らない。`seeked` / `canplay` / 画質切替確定時へ即時反映する |
| SNS 投稿 (Bluesky / Misskey) | `src/model/sns/`, `src/model/api/sns/`, `src/model/service/sns/`, `client/src/components/watch/sns/`, `client/src/views/SnsAccounts.vue` | 視聴画面 (ライブ・録画) から投稿できる、KonomiTV の Twitter 実況パネル移植 (Twitter 自体・リプライツリー実況は非移植)。**アカウントはログインユーザーごとに分離** (`sns_account.userId`、匿名時は共有枠)、**認証情報は `ISecretCrypto` で暗号化して DB 保存し、クライアントへは一切返さない**。Bluesky は App Password 方式 (AT Protocol OAuth は LAN 運用で client metadata を公開 HTTPS に置けないため不採用)。**Misskey は MiAuth によるワンクリック連携** — `POST /api/sns/misskey/auth` が発行した `sessionId` をメモリ Map (TTL 10 分、DB 非永続) で持ち、`authUrl` へ `location.href` で遷移 → 承認後 `GET /api/sns/misskey/callback` が 302 で `#/settings/sns?misskey=success\|error` へ戻す。ハッシュタグは `client/src/util/ChannelHashtagData.ts` (局名前方一致表、NW1〜NW40 は通常の地方局名なので `channelType` 分岐不要) + `ProgramHashtagUtil.ts` (番組概要・詳細からの抽出/合成/差し込み) の純粋関数群で組み立て、**自動合成は「番組が切り替わった契機」だけ** (同一番組内での再合成はユーザーが手で消したタグを足し戻すため行わない)。**Misskey の公開範囲・チャンネル・ローカルのみはパネルに UI を持たず**、`SnsAccounts.vue` で設定したアカウントごとの既定値へサーバー側 (`SnsApiModel.postToMisskey()`) がフォールバックする。キャプチャ添付は canvas → JPEG (Bluesky 2MB 上限に収まるよう品質→解像度の順に自動で下げる、`SnsCaptureAttachment.vue`)。**タイムライン・リアクション・カスタム絵文字** (`GET /api/sns/timeline`、`GET /api/sns/misskey/emojis`、`POST`/`DELETE /api/sns/reaction`、`POST /api/sns/renote`) は provider の差を `SnsTimelineNote` / `SnsTimeline` (`api.d.ts`) へ吸収し、変換は `src/model/sns/{Misskey,Bluesky}TimelineConverter.ts` の純粋関数に切り出す。Misskey のカスタム絵文字一覧はインスタンス単位でサーバー側メモリキャッシュ (TTL 1 時間)。**Misskey のリアルタイム TL は `src/model/service/sns/SnsTimelineWebSocketServer.ts` が WebSocket 中継する** — `DataBroadcastingWebSocketServer` と同じ流儀で既存 HTTP サーバーの `upgrade` に `noServer: true` で相乗りし (パス `<subDirectory>/api/sns/ws` 以外には触れない)、`SnsTimelineRelayManageModel` が購読ごとに上流 (`wss://<host>/streaming?i=<token>`) への接続を張り (所有者・provider を検証済み)、届いた note を `SnsTimelineNote` へ変換してから下流へ流す (生の note・トークンは渡さない)。上流切断時は指数バックオフで再接続、購読変更・クライアント切断では上流を必ず閉じる。Bluesky の TL はポーリング (WebSocket 中継なし)。Bluesky の like/repost 取り消しは AT Protocol 上「作成したレコード自身の rkey」が要るため、作成 API の戻り値から抽出した `reactionKey` を一度クライアントへ返し、取り消し時に渡し直してもらう。**Bluesky の repost 取り消し (unrenote) はサーバー API 自体が未実装**のため、クライアント (`SnsTimelinePanel.vue`) は `isRenotedByMe === true` のボタンを disabled にして理由を出すだけに留めている。**投稿パネル (`SnsPostPanel.vue`) の絵文字・MFM 装飾ピッカーは本文 `v-textarea` の実体 `<textarea>` を `$refs` 経由 (`$el.querySelector('textarea')`) で取得し、`selectionStart`/`selectionEnd` を直接操作する** — 絵文字は挿入して直後へカーソルを移すだけ、MFM 装飾は選択範囲があればその文字列を prefix/suffix で包み、無ければ記法を挿入して placeholder を選択状態のまま残す (続けて書き換えられるように)。挿入直後は `$nextTick()` を挟んでから `focus()` + `setSelectionRange()` する (bodyText の書き換えが DOM へ反映されるのを待つ必要があるため)。**リアクション絵文字の URL 解決は 3 段** (`MisskeyTimelineConverter.convertMisskeyNoteToTimelineNote()`): `reactionEmojis['name@host']` (リモート) → `reactionEmojis['name']` (ローカル) → 呼び出し側が渡す `resolveEmojiUrl()` (`MisskeyClient.getEmojis()` のインスタンス単位キャッシュ)。**`reactionEmojis` のキーはリモートだと `name@host`、ローカルだと `name`** で揃っており、短縮名だけで引くとリモート絵文字が必ず外れる。**WebSocket 中継 (`SnsTimelineRelayManageModel`) 経由の note には `reactionEmojis` 自体が無いことがある**ため③のキャッシュ解決が必須。クライアント (`SnsTimelineNoteCard.vue`) 側も `url: null` のときは手元の `emojiMap` で再解決を試みてから諦める。**SNS 投稿パネルは投稿フォームを `v-show` で常時マウントし続ける** (タブ切替中も unmount しない) — `SnsCaptureAttachment` が撮影済みキャプチャを自身の内部状態で持つため、`v-if` で unmount すると未添付のキャプチャが消える。投稿とタイムラインの同時表示 (設定 `snsUseSplitPanelView`、狭い端末では強制的にタブ切替) は新規依存を足さず pointer capture (`setPointerCapture()`) でドラッグ実装。本文のライブプレビュー (設定 `snsEnableComposePreview`) は `MfmText.vue` を使い回し、絵文字一覧の取得は `fetchComposerEmojisIfNeeded()` に一本化してピッカーと二重取得しない。**画像添付は data URL (base64) のまま JSON ボディに乗せて `POST /api/sns/post` へ送る**ため、`express.json()` の既定上限 (100kb) のままだと 1 枚のキャプチャ (最大 1.9MB 相当、base64 で約 2.5MB) すら収まらず必ず 413 Payload Too Large になる (実機で確認した実バグ)。`ServiceServer.JSON_BODY_LIMIT` (既定 20mb) を `express.json({ limit })` へ渡して回避している。**投稿とタイムラインの同時表示は既定 ON** (`snsUseSplitPanelView` の既定値 `true`)。切り替えは設定画面だけでなく `SnsPostPanel.vue` のタブ行にあるアイコンボタン (`mdi-view-split-horizontal` / `mdi-tab`) からも直接行え、狭い端末 (`isMobile`) ではボタンごと隠す (切り替えても見た目が変わらないため)。**Misskey のメディアサーバーは Referer 付きのリクエストをホットリンクとみなして 403 を返す**ため、絵文字・アバター・添付画像は `client/index.html` の `<meta name="referrer" content="no-referrer" />` に依存している (個々の `<img>` / `v-img` の `referrerpolicy` は `src` が先に当たると間に合わないので当てにしない。確認は属性の有無ではなく `naturalWidth > 0` で行う)。**タイムラインの `notes` は 500 件で頭打ちにする** — WebSocket の新着 `unshift()` と無限スクロールの `push()` で無限に伸びるため。間引くのはリストが先頭付近 (`scrollTop <= 40px`) のときだけで、読んでいる最中の古いノートは消さない (間引いたら `cursor` の続きは穴が空くので `hasMore = false` にする) |
| キャプチャライブラリ | `src/model/capture/`, `src/model/api/capture/`, `src/model/service/api/captures.ts`, `client/src/views/Captures.vue` | Web / ネイティブのキャプチャを `captureStorageRoot` (既定 `data/captures`) へ保存し、EXIF (KonomiTV 互換 + EPGS1) を DB へ索引化する。所有者はログインユーザーごとに分離する。画像は sha256 で名前を決め、DB は `POST /api/captures/rebuild` で EXIF から再構築できる。詳細は [changelog-fork.md](changelog-fork.md) |
| Amatsukaze 連携エンコード | `src/AmatsukazeEncodeTool.ts`, `src/model/amatsukaze/` | `AmatsukazeAddTask` でキューに投入し、`AmatsukazeServer` の TCP RPC (既定 32768) へ接続して自分のタスクだけを追跡。進捗・状態を JSON (`{"type":"progress",...}`) で stdout に出し、既存のエンコード画面 (`EncoderModel`) にそのまま乗せる。設定 (`amatsukaze`) は `editable: 'ymlOnly'` (config.yml 直接編集のみ)。**RPC のメソッド ID (`RPCMethodId`) は Amatsukaze のバージョンで並びが変わる** — 知らない ID を受け取ったサーバはエラーを返さず黙ってソケットを閉じるため、症状は `read ECONNRESET` だけになる。変えるときは 32768 への通信を中継して本物のクライアントのフレームと突き合わせること。**自分のタスクの探索は投入が済んでから** (`markTaskAdded()`) — Amatsukaze のキューは完了しても消えないため、投入前のキューから探すと同じ録画の過去のタスクを掴んで即失敗する。**完了しても `ActualDstPath` は返らない**ことがあり、その場合は `DstPath` (拡張子なしのベース) から `AmatsukazeOutputUtil.findOutputByBase()` で実ファイルを探す (同じベース名で `.ass` / `.chapter.txt` も並ぶ)。**出力ファイルは Amatsukaze が書いた場所をそのまま使う** — Amatsukaze は出力先ディレクトリしか受け付けずファイル名は自分で決めて上書きするため `%OUTPUT%` と食い違うことがあり、移動しようとすると完了直後はまだ掴まれていて `EBUSY` になる。エンコードコマンドが標準出力へ `{"type":"output","path":"..."}` を出すと `EncoderModel` がそのパスを登録する。**コンソール出力は cp932** なので `AmatsukazeTextUtil` を通す (子プロセスの出力はチャンクが文字の途中で切れるため `LineDecoder` で行が揃ってから変換する)。**進捗はコンソール出力の行頭 `[n%]` だけから拾う** — 同じ行の `GPU 21%` や別の行の `CPU: 10.8%` を拾うと値が飛ぶ。進捗行は改行ではなく CR で上書きされるので CR でも行を分ける。**`State.Progress` はキュー全体の進み具合**でタスクの進捗ではないので使わない。停止時は非 TTY stdin の終了を検知して `ChangeItem Cancel` を送り、cancel RPC を最大 5 秒、AmatsukazeEncodeTool の終了を最大 8 秒待つ |
| EDCB 連携 API | `src/model/api/edcb/`, `src/model/service/api/edcb/`, `src/util/EdcbXml.ts`, `src/util/EdcbMatcher.ts` | `edcb.url` (任意) の EDCB WebAPI 連携。読み取りは **GET だけ**送る (タイムアウト 30 秒・応答上限 64MiB・リダイレクト追わない。未設定は 503、http/https 以外は拒否)。予約の制御は別経路 (`edcb.ctrlUrl` の TCP、後述)。`edcb.showReserves` / `edcb.allowImport` (どちらも既定 false) が予約の表示と取り込みの許可を決める。`GET /api/edcb/status` は `configured` / `showReserves` / `allowImport` の実効状態を返す (未設定でも 200 で `configured: false`)。`GET /api/edcb/reserves` は `planReserveImport` の計画を返す (DB 不変)。`POST /api/edcb/reserves/import` は実行時に取得し直して再計算し、importable のものだけを手動予約追加 (`ReserveApiModel` → IPC) で登録する (eventId があり同じ局の番組が DB にあれば programId 指定、なければ時刻指定。マージンは秒を継承。ID ごとに成否と理由、1 件の失敗で残りは続行)。`allowImport` が true でないときは何も書かずに 403 (`EdcbImportNotAllowed`) で拒否する (既存ツールが録画完了時にファイルを登録しているため、取り込みは二重録画になる。引き継ぎ用途のみ)。`GET /api/edcb/drops` / `POST /api/edcb/drops/sync` は **filePath のベースネーム一致** (`\` と `/` 両方区切り。片側での複数は対象外) で対応づけ、`config.dropLog` に `edcb-{recordedId}.log` + DropLogFile (errorCnt=0, dropCnt=drops, scramblingCnt=scrambles) を作り `recorded.dropLogFileId` へ紐づける (既存ありはスキップ。失敗時はファイルと行を戻す)。クライアントは `GET /api/edcb/status` を読んで表示を決める — 予約画面 (`client/src/views/Reserves.vue`) の一覧の下に `client/src/components/edcb/EdcbReservesOverview.vue` が `configured && showReserves` のときだけ EDCB の予約を表示のみで並べる (終了除く・開始日時昇順・先頭 20 件 + 「すべて表示」。duplicate は「EPGStation でも予約済み」、disabled は「EDCB 側で無効」のチップ。取得失敗・オフライン起動では出さない)。EDCB 連携画面 (`client/src/views/Edcb.vue`) は `allowImport === true` が確認できたときだけ取り込みの操作と確認ダイアログを出し二重録画になる注意を 1 行出し、無効なときは警告とプレビュー一覧だけを残す。予約の制御は `edcb.ctrlUrl` (例: `tcp://127.0.0.1:4510`。EpgTimerSrv 側で TCP/IP サーバを有効にする) と `edcb.allowControl` (既定 false) が決める。許可時は `EdcbControlModel` が CtrlCmd (通信層 `ctrlcmd/` は変更しない) で予約を追加・変更・削除する — 追加は DB の番組を基準に EDCB の番組表 (開始 ±5 分) と突き合わせ、同じイベント ID かつ開始時刻差 5 分以内のイベントが必須 (不一致 404)。重複は 409、終了済みは 400。変更は取得した予約をそのまま使い指定項目だけを書き換える (有効な recMode 0..4 ↔ 無効 0→9/1→5/2→6/3→7/4→8)。追加・変更・削除は 1 本の直列キューで実行し、成功と失敗は reserveId / programId 付きでシステムログに残す。未許可時は EDCB へ一切接続せず 403。クライアントは `GET /api/edcb/status` の `allowControl` が true のときだけ予約画面 (`EdcbReservesOverview.vue`) に操作 (有効/無効切替・設定・削除。終了除き昇順・無効は薄表示 +「無効」チップ・overlapMode 1/2 は「一部録画」「チューナー不足」チップ・変更差分だけを PUT・削除は確認ダイアログ) を出し、番組ダイアログ (`ProgramDialog.vue` → `client/src/components/edcb/EdcbProgramControl.vue`) に「EDCB で予約」/予約済み (無効化・削除) を出し、そのときは既存の「予約」ボタンを「EPGStation で予約」に変える (操作の失敗はスナックバー、番組変更時の古い応答は世代番号で捨てる)。`allowControl` でなければ予約画面は従来の表示専用 (showReserves)、番組ダイアログは従来の「予約」のまま。詳細は [changelog-fork.md](changelog-fork.md) |
| ログイン認証・権限 | `src/model/auth/` | `auth.enabled` で有効化 (既定 無効)。パスワード (scrypt) と SSO (Google / GitHub)。セッションは HMAC 署名付き HttpOnly Cookie。**最初にサインアップした人が管理者**。`auth.allowAnonymous` が有効でも、未認証で通すのは `GET`/`HEAD`/`OPTIONS` の読み取り系 API だけで、`POST`/`PUT`/`PATCH`/`DELETE` は認証必須。`/api/settings`・`/api/auth/users`・`/api/update`・`/api/logs` は管理者限定。外部プレイヤー用 media token は再生用 API の `GET`/`HEAD` allowlist (動画本体・プレイリスト・IPTV・ライブ/録画ストリーム) にだけ使える |
| 録画共有リンク | `src/model/downloadShare/`、`src/util/DownloadSharePolicy.ts` | 明示 opt-in、管理者専用発行・失効、トークン付き GET/HEAD、Range、DB 永続化、アクセス制限、緊急停止、録画・視聴・負荷不明時の任意の帯域保護。単一 Service 用。[設定・設計](download-share-design.md) |
| 更新通知・ワンクリック更新 | `src/model/update/`, `client/.../UpdatePanel.vue` | GitHub Releases を定期確認。リリース版 (タグ) と開発版 (`main`) を選べる。`git checkout` → `all-install` → ビルド → Operator 終了 (サービス管理に再起動させる)。更新状態 API は `RECORDING` / `RECONNECTING` セッション数を返し、録画中は確認ダイアログで中断後に続きから録画することを案内する。更新終了時は録画 sink の finish を最大 10 秒待つ。git clone 環境のみ |
| Windows サービス | `scripts/win-service.js`, `src/util/GitCommand.ts` | `node-windows` で登録。LocalSystem・セッション 0 で動くためユーザーの PATH を参照できず、専用 `Path` と `git config --system safe.directory` を設定する。停止時の graceful signal は node-windows / Windows により届かない場合があり、録画 sink flush はベストエフォート。異常終了時は次回起動時に録画セッションを復旧する |

オフライン保存画面は `#/offline-videos` の一覧、`#/offline-videos/:key` の保存スナップショット詳細、`#/offline-videos/:key/watch` の視聴画面に分かれる。`key` は videoFileId + generationId の一意値。視聴画面は `WatchLayout` / `WatchTopBar` / `WatchSidePanel` の番組情報タブを基本にし、オンラインで実況パラメータがある場合はコメントタブも表示する。保存済みデータと Service Worker のローカル URL から描画し、`/api/recorded/**`・`/api/streams/**`・`/streamfiles/**`・視聴履歴 API は呼ばない。再生位置は localStorage へ保存・復元する。録画詳細・録画一覧の保存済みバッジと保存完了通知から視聴画面へ遷移する。視聴画面の戻る操作は履歴を優先し、直接起動時は `from` の起点に応じて一覧・番組情報・録画詳細へ戻す。

### オフライン保存視聴の制約

保存時のチャプターは `OfflineVideoRecord.chapters` に任意項目として保持し、旧レコードでは空配列として扱う。オフライン視聴は保存ファイルの全体長を使う `VirtualTimeline` でチャプターマーカーとシークを描画する。SNS 投稿パネルは回線接続時だけ表示し、データ放送は BML ES が保存される MPEG-2 Original かつ `/api/dataBroadcasting/ws` へ接続できる場合だけ表示する。HLS fMP4 は BML ES を含まないためデータ放送を表示しない。Next Up と画質切替は別録画のサーバー情報または複数保存プロファイルが必要なため対象外。

### Gガイドによる番組表の補完

- 既定は無効。[設定](conf-manual.md#gガイド番組情報連携-gguide) を有効にした EPGUpdater だけが 10 秒 tick を使って定期取得を開始する。通信中は通常の EPG 更新を止めず、次の tick で補完分を置換する。取得日は JST 当日、既定の間隔は 360 分。日付が変わると取得し直し、前日から続く放送中番組を保持する。
- `src/model/gguide/` が種別ごとの条件付き局一覧と、物理チャンネルに対応した GCN（最大20局ずつ）の番組一覧を取得する。全種別・全バッチの要求が成功したときだけキャッシュを置換する。局・番組単位の形式違いは `GGuideParser` が読み飛ばして件数を返し、欠けた局は前回分を残す。詳細は 5 分間メモリにキャッシュし、失敗時は前回の応答を返す。失敗時は前回成功分を使い、15分後に再試行する。認証ヘッダ・seed・ユーザー ID はキャッシュに保存しない。
- `EPGUpdateManageModel` が全件更新と mirakc の局単位置換の保存前にキャッシュを再照合する。`ProgramDB` は EIT 確定時刻を反映してから、同一局で EIT と放送時間が重なる補完を除く。差分で EIT が後着した場合や EIT[p/f] で延長した場合も同じ。放送時間未定の EIT は開始から `GUIDE_UNDEFINED_DURATION_HOLD_MS` (5分) だけを占有とする (暫定3時間は放送予定ではないため)。表示側 (番組表・局別番組表・XMLTV) は `clampUndefinedDuration` で補完番組の開始までに切り詰め、DB の値は変えない。番組と対応表は SAVEPOINT 内で保存し、補完の保存に失敗しても EIT の更新は確定する。
- `program.source` は通常 NULL、補完は `gguide`。`gguide_channel` は GCN とサービスの対応、`gguide_program` は番組 ID と GCN・eid・局・開始時刻の対応を保持する。補完番組は負の ID を使い、番組指定予約・自動予約・再放送の予約候補・録画の境界判定と終了予定・トル数の照合に使用しない。物理チャンネルは新規作成しない。

### EPG 追従 (EIT[p/f] とリアルタイム同期)

- **未定番組の放送中判定**: `ScheduleApiModel.getBroadcastingSchedule()` は `clampUndefinedDuration()` 後の終了時刻で判定する。暫定3時間の終了時刻を過ぎても、次番組が始まった未定番組を現在番組として返し続けない
- **全件更新の画面通知**: `updateAll()` は前後の「現在 + 次」番組を放送局単位で比較し、変化した局だけ `ON_AIR_PROGRAM_UPDATED` を送る。番組表へは範囲不明 (`channelIds: []`, `startAt/endAt: null`) の `PROGRAM_RANGE_UPDATED` を送り、クライアントに再取得させる。event stream 再接続から60秒以内は全件更新を省略し、定期全件更新は従来どおり実行する
- **event stream 無イベント警告**: 接続後にイベントを1件も受信せず切断した場合、リバースプロキシのバッファリング可能性を warn ログへ出す
- **event stream 障害時の EPG polling**: 無イベント切断または接続失敗が連続すると、`epgPolling` に従いライブ配信中・録画中・録画開始間近の局を優先して `GET /api/programs?networkId=...&serviceId=...` で取得する。既定は60秒・1周期8局。stream復活時に停止し、定期全件更新 (`epgFullRefreshIntervalTime`) は残す
- **EIT[p/f] の集約と永続化**: `LiveStreamBaseModel` はライブTS、`RecorderModel` は録画中TSから present/following を読み、Operator と Service の `EitPresentStore` へ IPC (`notifyEitPresentToOperator` / `notifyEitPresent`) で転送する。`ScheduleApiModel` は鮮度2分以内の present/following を DB の時刻より優先する。受信した番組の時刻は `program` の EIT確定列へ保存し、`ProgramDB` が鮮度内だけ Mirakurun の差分更新・全件更新へ再適用する。鮮度切れ後は Mirakurun へ戻る。DB更新時は予約の番組追従も即時実行する
- **リアルタイム同期**: event stream のイベントを `ProgramUpdatePriority.ts` が `immediate` / `normal` に分類し、`immediate` (番組の消滅・付け替え / 放送時間未定への変更 / `urgentWindowMinutes` 既定 180 分以内に始まる番組) だけを 10 秒 tick を待たず先行して DB へ書く (デバウンス 500ms)。設定は `featureFlags.epgRealtimeSync` と `config.yml` の `epgRealtime`
- **event stream が動いていても定期的に全件突き合わせる**: event stream は差分しか運ばないため、新規番組の `create` が届かないと DB が古いまま残る (再起動でだけ直る)。既存のウォッチドッグは「イベントが来ない」ことしか見ておらず、イベントが届き続けるこのケースを検知できない。`epgFullRefreshIntervalTime` (既定 360 分) ごとに `updateAll()` で取り直す
- **クライアントへの通知は 2 系統**: `updateOnAirProgram` (`channelIds`、EIT[p/f] 相当。視聴画面・放映中一覧) と `updateProgram` (`{ channelIds, startAt, endAt }`、変更のあった時間帯そのもの。番組表)。全体更新 (`updateStatus`) と分けているのは 10 秒周期で飛びうるため
- **予約も同じ通知で追従する**: `updateOnAirReserves()` (その局の現在〜15 分先の programId 予約) と `updateReservesByProgramIds()` (放送が何時間先でも追従)。番組 id が 1000 件を超える更新では id を載せず周期的な全体更新に任せる
- **予約の優先度とチューナー割当**: `Reserve` / `Rule` の `priority` は 1〜5 (既定 3)、数値が大きいほど高優先。異なる優先度では高い順、同順位では従来の時刻指定手動 > 手動 > ルール順を使う。`conflictPolicy` は `STRICT` / `ALLOW_END_LACK` / `ALLOW_HEAD_LACK` / `ALLOW_PARTIAL` / `PREEMPT_LOWER_PRIORITY`。旧 `allowEndLack` は互換列として残し、書き込み時に policy と同期する。Planner は許可された欠損も `conflictInfo` に残す。手動予約 API は下位予約を押し出した場合に ID と `PRIORITY_PREEMPTED` を返す。Mirakurun priority は `recPriority` または `conflictPriority` を基準に `priority - 3` を加算し、Mirakurun の最小値 -1 を下回らない。既定値では従来値を維持する。
- **録画中の追従・イベントリレー**: 終了時刻未定の計画延長幅・判定余裕・リレー確認先行時間は recording 設定で調整する。延長は既存の強制終了上限内で、予約のスナップショットが一致する場合だけ DB へ反映。リレーは対象 ID の一致、未終了、重複排除、非同期中の親予約変更を確認する。開始ゲートの長時間待機には LongTimer を利用する。
- **直近の予約追従・放送波補完**: `reservation.onAirReserveWindowMinutes`、`broadcastStatusFallbackTtlSec`、`broadcastStatusFallbackTimeoutMs` で調整できる。設定は次の処理から反映。イベントリレーの予約生成は元の個別マージン (0/null を含む) を継承する。
- **予約のチューナー割当**: `reservation.scheduler` は既定 `planner`。本番並走比較は差分 0 件、既定 priority のコーパス比較も legacy と一致し、NW 局予約も正しく割当済み。切り戻しは `legacy`。legacy は従来の予約全体競合判定と planner との差分ログを使い、planner は時刻区間ごとに同一チャンネルをまとめた増加路マッチングで `plannedTunerIndex` / `conflictInfo` / `isConflict` を更新する。開始済みセッションを固定し、空の tuner `types` は全放送種別として補完する。予約変更の差分再計算は重なりが連鎖する範囲まで拡張する。DB 列は migration の nullable `conflictInfo` / `plannedTunerIndex` に保存。ルール再評価時の未採番予約は予約ごとに一意な計画用キーで扱い、保存判定に使う予約 ID は変更せず、一時キーを競合情報へ保存しない。同じ番組の重複予約は legacy と同じ `sortReserve` / `getRuleProgramIdKey()` の規則で優先する 1 件だけを残す。
- **ルール間の重複除外**: 同じ `programId` では、あるルールの重複判定を重複除外なしの別ルールにも波及させ、更新時に即時再評価する（planner / legacy 共通）。録画したい予約は重複タブの「重複を解除」で例外にでき、手動予約とイベントリレー予約は波及対象外とし、根拠がなくなった波及は解除する。番組指定の手動録画も履歴へ保存し、終了直後に同局・同じ `shortName` の番組へ実際に一致する有効ルールを再評価する。予約行を持たないルールも対象に含めるが、RuleDB で局指定候補を絞ってから番組検索で一致を確認する。失敗 (`failed`) 録画は履歴に保存せず、`partial` は既存のルール予約と同じく保存対象にする。時刻指定とイベントリレーの録画は履歴に含めない。
- **全サービス録画**: `recordAllServices` が true の予約だけ `getChannelStream` で物理 multiplex を取得し、同じ `channelType/channel/backend/priority/decode` の予約間で上流を共有する (`recording.shareUpstreamStream: false` なら共有しない)。priority が違う予約は別上流にし、priority を引き下げない。非対応・404 縮退時はサービス単位 lease に戻る。録画行には `recordAllServices` と予約時 `recordedServiceId` を保存し、旧行は既定 false/null のまま。HLS は strict `TsServiceFilter`、標準エンコードテンプレートは `SERVICEID` から FFmpeg program map を組み立て (rigaya は map 済み MPEG-TS を pipe 入力)、サムネイル・無音 CM 検出・TS 解析・録画データ放送・ドロップ検査も主サービスを指定する。Amatsukaze CM 検出は既存の `-s serviceId` を使う。利用者独自のエンコードコマンドは `SERVICEID` を使う必要があり、Amatsukaze エンコードにサービス選択の指定口は確認できていない。
- **録画開始ゲート**: 時刻指定予約と programId 予約はともに `getServiceStream` (既定) を録画優先度のリクエスト option で開く。`EitPresentParser` + `RecordingStartGate` が TS 到着 (transport) と EIT[p/f] 境界待ちを分離し、target present の event_id 一致 / target following の start_time 到達を通常開始条件にする。時刻指定予約は、録画準備時 (開始ゲート設定時。既定では予約開始の約2分前) に予約時刻と `ProgramDB.findSchedule()` の番組開始時刻が前後2分以内なら境界予約と判定する。この `startAt` は `applyEitProgram` や Mirakurun の更新で EIT の値に上書きされている場合がある。判定は準備時に一度だけ行うため、その時点で延長が番組表へ反映済みなら境界予約ではなく、予約時刻で開始する。この場合、開始ゲートは soft timeout (最大60秒) で打ち切るため、前番組を録る量の増加は最大60秒。境界予約では前番組延長時に following 開始または soft timeout まで待つ (最大60秒)。例えば区切りの1.5分前から録る予約は開始が最大60秒遅れる。実測 (録画18589) は予定07:58:30に対して07:59:25開始 (08:00開始番組の1.5分前を指定)。EPG 番組開始と一致しない時刻指定予約は予定開始マージン到達時に開始する (`timeSpecifiedMidProgram`)。programId 経路はこの分岐の対象外。EIT 無しは soft timeout (既定 60 秒)、別 event_id 固着は hard timeout (既定 5 分) で録り逃しを防ぐ。待機中 TS は最大 8 MiB のリングバッファへ保持し、開始時に先に書き出す。設定は `recording.programStreamMode`、`recording.startGate*`、`recording.hardStartGateTimeoutMs`
- **programId 予約の開始待ち**: 既定のサービスストリームでは TS 到着を `firstDataTimeoutMs` で transport 異常として判定し、TS 到着後の EIT 境界待ちとは分離する。target present の event_id 一致、target following の start_time 到達を通常条件とし、EIT 無しは soft 60 秒、別 event_id 固着は hard 5 分で開始する。待機中は最大 8 MiB のリングバッファを使い、同じチャンネルのチューナーを保持する。`programStreamMode: program` の切り戻し経路も維持する
- **録画開始・終了は EIT[p/f] 追従**: service stream は自動終了しないため、対象 present が別 event_id に変化した場合はデバウンス後に終了し、`endAt + timeSpecifiedEndMargin` をハード期限とする。EPG 追従で `endAt` が変われば programId 予約もタイマーを更新する。開始後の一時的 EIT 欠落では終了しない。HTTP 応答、first TS、first EIT、開始/終了理由、priority を info ログへ出し、`isFollowingSchedule` は開始待ち時だけ true とする
- **録画の障害保護・運用設定**: 上流再接続・サービス同一性確認、録画原本保護、マウントマーカー、保留コピー復旧、同一Operator内の容量リースを組み合わせる。受信中無データ/書込背圧監視は別設定（既定無効）。中断した原本回収は、明示指定で復旧先SHA256と原本の状態を再照合してreview-retained/review-missingの終端証跡を記録する。分割保全は主TSの識別・サイズ照合、終了確認済み断片の読取専用Range API、独立MPEG-2視聴・順番再生を追加（既定無効）。未確定断片・取得異常で停止する。原本結合・連続時刻の保証は行わない。ファイル削除・自動再回収は行わない。書込失敗時は原本を保持し、直接故障したNASの過去データを自動再構成する機能ではない。電源操作はLinux/Windowsに限定し未完了転送等を抑止条件とする。外部EDCB予約の字幕・データ設定とrevision照合を追加（原子的CASではない）。実機・実NAS・実DBでの検証は未完了。
- **録画セッション結果と伝送再接続**: 予約の録画実行は `recording_session`、上流接続ごとは `recording_attempt` に保存する。Session は状態遷移と結果 (`completed` / `partial` / `failed` / `canceled`)、Attempt は要求・初回データ・終了・終了理由・受信 byte 数・ファイル byte offset を保持する。`recording.reconnectEnabled` (既定 true) が有効なら録画中の上流 EOF / error を同じ録画内で再接続し、受信断は詳細 API に表示する。録画書き込みは TS 188 byte 境界へ同期し、部分パケットを捨てる。録画の取得は `backends` の `useForRecording` 追加バックエンドへ Cold Standby で切り替える (既定の Mirakurun が先頭、接続失敗・初回データ未到達は次候補、録画中の上流切断は再接続で次候補)。バックエンドを切り替えた再接続は PAT/PMT がそろうまで書かず、attempt の `backendId` / `failoverReason` に残す。録画終了時は write stream の finish を待ってから移動・サイズ更新する。再接続による partial はエンコード対象だが、元 TS は削除しない。false は従来の切断・失敗・再録画経路。既存 Recorded の null status は完了扱い。開始前失敗セッションは Recorded に紐付かず、30 日後に掃除する
- **連続録画の上流共有**: `recording.shareUpstreamStream` は既定 true。同一 `channelId` の service stream を lease として共有し、各予約へ独立枝を渡す。参照数 0 で上流を閉じる。枝バッファは 128 MiB (約 30 秒分の BS4K 相当) で、上限超過時はその枝だけ失敗・再接続する。lease 作成/再利用、枝解放、上流終了、上限超過を info log に記録する。Mirakurun priority または decode 設定が異なる録画、`program` mode は共有対象外。切り戻しは `recording.shareUpstreamStream: false`
- **録画先は空き容量で自動振り替え**: 録画開始前に予想サイズ (番組長 × 放送種別ごとの想定ビットレート + 余裕) を出し、`config.recorded` の順に空きを見て最初に収まる保存先を選ぶ。満杯になり次第順次次へ送り、どこも足りなければ最も空きが大きい所を使う。判定は `RecordedDirCapacity.ts` (純粋関数)、空き取得は `RecordingUtilModel`。設定は `recording.storageFallback*`。予約一覧 API は各予約の `estimatedSize`、保存先 API は将来予約の割当後の見込み使用量と保存先ごとの最初の容量不足予約を返す
- **ログで追える**: EIT[p/f] の受信・予約の再スケジュール・録画側の時刻変更を「変更前 → 変更後」の時刻付き info で出す (整形は `src/util/ProgramTimeLog.ts`)。クライアントへの通知も Operator / Service の両方で接続クライアント数付きの info を出す

### 次期改修 v3 の要点 (プレイヤー・シリーズ・DLNA)

- **視聴画面の操作 UI 表示は `VideoContainer.controlsVisible` が単一の正**。DPlayer は `player.controller.isShow()` と映像ルート要素の class (`dplayer-hide-controller`) の `MutationObserver` (document 全体は監視しない)、ネイティブは `NativeVideo` の `controlsVisibleChange` で同期する。詳細統計ボタンはこれに同期して消え、隠れている間は `visibility:hidden` + `pointer-events:none`。自動非表示は DPlayer が 3000ms (`Controller.setAutoHide`、Options で変更不可)、ネイティブは `NativeVideo` が同じ 3000ms を**唯一のタイマー所有者**として持つ (再生中のみ)
- **再読み込みは `VideoContainer.requestPlayerReload()` に一本化**: 診断オーバーレイの再試行と操作バーのボタン (DPlayer は右アイコン先頭の `dplayer-player-restart-icon`、1 インスタンス 1 個) が同じ関数を呼ぶ。ネイティブは `retryPlayback()`、画質一覧ありは `reloadCurrentQuality()`、画質一覧なしの直接再生 (NormalVideo) は `BaseVideo.reloadDirectPlayback()` で同じ要素を再初期化 (位置・一時停止・音量・ミュート・速度を保つ)。連打は進行中を捨て、finally で解除。`location.reload()` は使わない
- **ネイティブの再読み込みは利用者の再生意図を引き継ぐ** (`NativeReloadIntentUtil`、`PlaybackPauseIntentUtil`): `reloadSource()` が `wantsPlayback` を無条件に true にしない。一時停止中のリロードは停止のまま
- **ネイティブ録画の経路順**: 直接再生 → 変換 HLS → アプリ内 DPlayer → 理由付きエラー (`decideNativeSource`)。Android は HW デコーダが無くても変換 HLS を使う。iOS の無変換 (MP4 の `recorded-file`) は、プラグインが `.m3u8` 以外を拒否し API に container も無いため**無効** (`IOS_RECORDED_FILE_PLUGIN_SUPPORTED = false`)。端末設定 `directPlaybackTarget: 'internal' | 'external'` (既定 internal。旧設定は補正され `enabled` は変えない)。ネイティブの画質メニューは `qualityOptions` / `qualityChange` で `mode` を切り替え、`NativeVideo` の mode watch が配信元を読み直す
- **録画詳細の説明文のリンク化は DOM ノードで組み立てる** (`LinkifyTextUtil`)。`innerHTML` の文字列置換は属性注入の余地があった (`'` `"` を含む URL)。http / https のみ、`rel="noopener noreferrer"`
- **シリーズ話数一覧**: `episodeGroupKey` (`e:<episodeId>` / `b:<broadcastId>` / `r:<recordedId>`)・`broadcastGroupKey`・`metadataStatus` (`confirmed` / `recording-only`) は表示用の一時キーで、DB の `episodeId` / `broadcastId` にしない。話数不明の録画は同じ放送回を共有するものだけ束ね、それ以外は録画単位。放送回が無い録画は録画由来の局・開始時刻を出す。展開状態のキーも `episodeGroupKey`
- **シリーズ情報の自動修復** (`SeriesRepairManageModel` / `SeriesRecordingRepairer`、Operator): 話数・サブタイトル・放送回が欠けた録画だけを抽出 (`SeriesBackfillFilter.repairIncompleteOnly`)。確定済み作品の TID が一致する放送予定だけを採用し、**欠落項目だけ**を読み直し時点の値を条件にした CAS で埋める (手動確定・手動紐付け・既存の所属/話数/放送回は変えない)。LLM は使わない。状態は `series_repair_state` (`succeeded` / `no-data` / `transient-failed` / `manual-locked` / `excluded`)、429・通信・タイムアウトを区別して指数バックオフ。既定: 起動 10 分後、6 時間ごと、1 回最大 100 件、25 件ずつ、750ms 間隔 (`seriesRepair`)。通常バックフィルの永続カーソル (`seriesBackfill`) は動かさない
- **録画品質の自動検査** (`SeriesQualityInspectionManageModel`、Operator): ffprobe の軽量検査 (存在・形式・音声/映像・再生時間) だけで `video_quality_inspection` を作る。サイズ・更新時刻・検査版が同じファイルは再検査しない。同時 1 件、録画中のファイルは対象外、保存先オフラインは削除扱いにしない。全編デコードや Stage 3 (範囲検査) は既定無効
- **保守ジョブは `SeriesMaintenanceLock` で排他** (バックフィル・放送回コメント修復・自動修復・品質検査。プロセス内のみ。実行中の開始は 409)。管理 API (`/api/series/repair`・`/api/series/quality-inspection`、status / cancel) は管理者限定。管理画面は サーバー設定 > シリーズ管理
- **実機テストサーバへの自動操作は書き込みを遮断する**: `tools/test-server-guard/proxy.mjs` (GET/HEAD/OPTIONS と stream の keep/停止、socket.io 送信だけ通す)。ボタン名の除外リストでは防げない (V1 検証で保留中のシリーズ割り当てが実サーバへ書かれた事故があった)

### シリーズ判定

外部の作品タイトル辞書が主軸。3 つの辞書をローカル DB へ取り込み、`WorkDictionary` が 1 つのメモリ索引へ統合する。

- 辞書: `SyobocalTitleDictionary` (しょぼいカレンダー、約 8 千件・アニメ) / `AnnictWorkDictionary` (`searchWorks`、約 1.7 万件・アニメ) / `WikidataProgramDictionary` (SPARQL、約 4 万件・**全ジャンル**)。**重複はしょぼいカレンダー TID で結合する** (Annict は `syobocalTid`、Wikidata は `P11648`)
- **判定順**: ①放送予定 (`SyobocalProgramLookup`、放送局 + 放送開始時刻) → ②エイリアス辞書 → ③作品辞書 (タイトル照合) → ④LLM → ⑤類似度スコアリング。**エイリアスより放送予定が優先**、**手動確定 (`manualLock`) だけは放送予定より強い**
- **確度**: `exactStart` (番組の頭から録画) 0.98 / 放送時間帯の包含 0.92 / 系列キー局で代用 (`viaKeyStation`) 0.9。返ってきた作品名が録画タイトルと共通部分を持たないものは `isPlausibleProgramTitle()` で捨てる
- **話数**: タイトルに表記があっても放送予定の `Count` を優先。遅れネットの県域局は `lookupDelayed()` がキー局の放送予定を 28 日遡って対応付ける。総集編・一挙放送 (`isSpecial`) はサブタイトル逆引きの対象外
- **放送種別**: `decideAirType()` が「放送予定が再放送 (`ProgItem.Flag` の bit 8) → `rerun` / キー局を遡って対応付け → `delayed` / それ以外 → `first`」で決める。タイトルに `(再)` があればフラグ付け漏れとみなし `rerun` を残す
- **問い合わせ先の ChID は同梱マップ** (`SyobocalChannelMapData`、124 局)。しょぼいカレンダーの `ChLookup` と実機の networkId / serviceId から起こしているので、**書き換えるときは必ず実データで確認する** (取り違えると別局の番組表を引く)
- **続編は放送時期で選び分ける**: 期表記の無い録画はタイトル照合だと第 1 期に当たるため、基本キーで全期をまとめ放送日時が入る期へ差し替える (再放送では放送日時を渡さない)
- **総話数 (欠番検出)** は `ISeriesTotalEpisodes` が `series.totalEpisodes` → しょぼいカレンダー → Annict の順に解決する
- **実行契機**: 録画完了・アップロード / 取り込み完了 (どちらも `EventSetter`)。手動はバックフィル (`POST /api/series/backfill`、全件 / `onlyUnlinked` / `latest`)、シリーズ単位 (`POST /api/series/reanalyze`)、1 件 (`POST /api/series/analyze/{recordedId}`)。`latest` と `seriesIds` は部分実行なので全件バックフィルの再開カーソルを動かさない
- **一時障害時は推測で確定しない**: 放送予定または作品辞書の照会例外は `series_pending_match.reason='source-unavailable'` として保留し、エイリアス以降の推測経路へ進まない。正常応答の「該当なし」と区別する。Operator 起動時の未リンクバックフィル後、辞書同期を待って保留録画だけを24時間ごとに再試行する。手動確定・リンク済み録画は対象外。Annict / Wikidata に更新カーソルがないため、作品データ自体の日次差分同期ではなく、録画照合の再試行である
- **判定過程はトレースできる**: `resolve(recording, trace?)` に収集器を渡すと各照会の入力と戻り値を記録する (1 件実行の結果はポップアップ + Operator のログ)
- **表示名は辞書の正式タイトルへ同期する**: `SeriesMetadataFiller.fill()` が `series.title` と引き当てキー `normalizedTitle` を辞書名由来へ揃える (外部 ID あり・手動設定でない・寄せ先が未使用、の 3 条件を満たす場合のみ)。手動で付けた名前 (`titleSource: 'manual'`) は上書きしない
- **誤生成の掃除**: 出所 (`SeriesListItem.origin`) は外部 ID の有無で `dictionary` / `local` を判定。一覧から複数選択して `POST /api/series/merge`、統合先は辞書起点を既定にする。エイリアスの誤学習は設定画面 > シリーズ管理タブから付け替え・削除できる (`source: 'manual'` になり自動学習で上書きされない)
- **放送回コメントの修復**: 旧版で話数共通 (`SeriesEpisode.comment`) に入った ProgComment を、録画の放送局 + 放送開始時刻で再照会して放送回 (`series_broadcast`) へ移す (`SeriesCommentRepairModel`、Operator)。ドライラン・作品単位・中断/再開・最新実行のロールバック。由来を特定できないコメントと手動コメントは動かさない。変更履歴は `data/series-comment-repair/<runId>.jsonl`、API は管理者限定
- **しょぼいカレンダーのコメント**は作品コメント (`series.comment`) と放送回コメント (`series_broadcast.comment`) の 2 種類。放送回コメント (ProgComment) は放送局ごと・放送日時ごとの情報なので、話数 (`series_episode`) ではなく放送回 (`series_broadcast`、一意キーは放送局 + 放送開始時刻) へ保存し、録画は `recorded_series_link.broadcastId` で指す。系列キー局の代用・遅れ放送で引けた放送予定の内容 (コメント・PID・サブタイトル・再放送フラグ) は地方局の放送回へ持ち込まず、話数の推定にだけ使う。`series_episode.comment` (話数共通) は旧データ用で、新しい解決では書かない (既存データの移行は未対応)。作品コメントは全件同期に含めず TID 指定で個別取得する (XML が 9.5MB → 24MB になるため)。表示は Wiki 記法を解析する `SyobocalWiki.ts` + `SyobocalComment.vue` を通す (**`v-html` は使わない**)
- **しょぼいカレンダーの取得元**は `SyobocalSource` にまとめる。既定はミラー「番組暦」の JSON で、失敗や取り込み途中は本家の `db.php` へ切り替える。行は `db.php` の項目名にそろえるので、呼び出し側は取得元を意識しない。ミラーが正常な間は `db.php` を使わない (作品名検索は作品一覧を手元で絞り込む)。放送局の対応表は、内蔵の表に無く放送予定のある局だけをミラーから足す
- 同期は Operator 起動時 + しょぼいカレンダー 24h (LastUpdate 差分) / Annict 7d / Wikidata 7d。Annict GraphQL に更新カーソルはなく、Wikidata は負荷と可用性の理由で広範な高頻度取得を避ける。アイキャッチ画像は Annict 由来で、`SeriesImageModel` がサーバ側でキャッシュして `GET /api/series/{seriesId}/image` で配る (取れない作品は録画サムネイルで代用)

### 録画サムネイル V1

`ThumbnailManageModel` は探索範囲の 5〜95% から候補時刻を生成し、既存 Queue 経由で代表フレームを保存する。同じ `videoFileId` が録画完了・定期掃除などから重複投入された場合、待機中・実行中を通して1件にまとめ、完了・失敗後に再投入可能にする。探索範囲は録画先頭から `thumbnailSearchDuration` 秒 (既定1200秒=20分、0で全編) までで、短い録画は全体を使う。`ThumbnailScorer` は画像評価の差し替え境界で、V1 の `BasicThumbnailScorer` は明るさ・コントラスト・シャープネス・場面変化を加点し、黒画・ぼけを減点する。生成形式は JPEG (既定) / WebP、variant は poster / wide。`Thumbnail` には形式、寸法、動画開始からの相対時刻、スコア、生成時刻を保持する。旧 `filePath` は維持し、既存 API / クライアントから利用できる。保存先は `thumbnailStorageRoot` (未指定時 `thumbnail`)。録画単位の再生成は `POST /api/videos/{recordedId}/thumbnail/regenerate`。

V1.6 では `ThumbnailExtractor` が FFmpeg の RGB24 出力を取得し、`ThumbnailImageAnalyzer` が画像特徴量を計算する。現在は候補時刻ごとに input-side `-ss` で1フレームだけseekし、最大3並列で抽出する。録画区間を連続デコードしないため、長時間TSでも処理量は候補数に比例する。候補単位のtimeoutは120秒で、失敗候補を除外し、全候補失敗・低品質時だけ `thumbnailPosition` を優先する fallback へ戻る。poster 幅は `thumbnailPosterWidth` (既定 1280)、wide は 640。候補ごとの特徴量と score は debug ログ、採用結果は `meta/<recordedId>.json` に保存する。

duration 10 秒未満は中央候補1点とし、候補0件でも既存の thumbnail 生成を継続する。候補時刻の生成は `ThumbnailCandidateGenerator` に統一し、設定した `thumbnailPosition` も duration 不明時・候補1点時に維持する。

エンコード済み動画は `VideoUtil.getChapters()` で埋込チャプターまたは sidecar `*.chapter.txt` を読み、trim後のタイトルが大文字小文字を問わず `CM` で始まる区間と境界前後0.5秒を候補から除外する。全候補がCMなら探索範囲内の非CMチャプター中央で補完し、全チャプターがCM・無効なら画像なしを避けるため通常候補へ戻す。生TSではチャプター解析しない。全件・録画単位の再生成は encoded を優先し、複数ある場合は最大IDを選ぶ。エンコード済みが無ければ従来どおり先頭動画を使う。

### TS 解析

`TsInfoAnalyzer` (`src/model/recorded/ts/`) が `aribts` で PAT / SDT / NIT / PMT / EIT[p/f] / TDT / TOT を解析し `video_file_ts_info` へ保存する。ffprobe と合わせて `VideoFileAnalyzeModel` が入口。

- **既定でファイル中央から読む** (64MB 以上)。先頭には前番組の EIT[p/f] と録画開始直後の壊れた TS が混ざるため
- **`firstTdtAt` は「ファイル先頭の放送時刻」の意味を保つ**。`resolveFileStartAt()` が「先頭を読み直した値」を常に優先し、「中央から実測バイトレートで遡った見積もり」は先頭が読めなかったときの代替としてだけ使う。**見積もりを採否の判断材料にしない** — ファイル全体が一定ビットレートである前提のため、tsreplace 等で再エンコードした VBR のファイルでは数分ずれる (実測: HEVC 出力で 7 分 48 秒、見積もりの方が誤り)。先頭の時刻が中央の時刻より後になる場合だけ、壊れた TDT/TOT とみなして見積もりへ退避する
- **録画対象サービスの決定はまず `expectedServiceId`**: 全サービス TS には本編・サブチャンネル・ワンセグ・データ放送が同居しており、TS だけからは「どれを録画したのか」を仕様上決められない。`TsInfoAnalyzeOption.expectedServiceId` (全サービス録画は `recorded.recordedServiceId`、それ以外の録画は channel、取り込みは `option.channelId` から解決) があればそれを必ず採る。**`selectServiceId()` の推定は fallback**: service_type の格 → PID ごとのパケット数 → EIT[p/f] の有無 → service_id 昇順。パケット数の偏りを見るため最低 20000 パケットは読む
- **EIT[p/f] の記述子は STD-B10 どおりに読む**: extended_event_descriptor は `descriptor_number` 順に並べ替えて連結し、末尾の `text_char` も含める (言語違いは混ぜない)。音声の代表は `main_component_flag = 1`。代表映像・代表音声の PID は EIT の `component_tag` と PMT の `stream_identifier_descriptor` (0x52) で引き当て、引けないときだけ stream_type 一致の先頭へ落ちる。**記述子 1 つの decode 失敗で番組情報全体を捨てない**
- **PCR の時間軸は `discontinuity_indicator` で切れる**: TS 連結・ドロップ・エンコーダ再起動で PCR が別の軸になるため、`PcrSample.epoch` が違うサンプル同士で差分を取らない (`correctStartAtByPcr()` は起点と同じ epoch のみ、`calcBytesPerMs()` は epoch ごとの最長区間、`TsPlaybackTimeResolver` は基準 PCR 取得後の不連続で null を返す)
- `video_file.startAt` は TDT/TOT を使うが、**出現位置がファイル先頭から離れていることがある**ため PCR (27MHz) で経過時間を測って補正する (`correctStartAtByPcr()`)
- encoded 動画 (MP4 等) は TS 内時刻を持たないため、`VideoFileAnalyzeModel` が TS の実時刻、同じ録画に紐付く元動画、番組開始時刻−録画開始マージン、ファイル更新日時−動画長の順で `video_file.startAt` を推定する。TS の既存経路と意味は変更しない
- 予約・ルールの `startMarginSec` / `endMarginSec` は NULL で全体設定を継承し、0〜3600 秒を予約単位で指定する。SchedulePlanner と録画タイマーは同じ実効値を使い、Recorded に録画時点の実効マージンを保存する。
- **番組情報の上書きは明示的な再解析のときだけ** (`overwriteProgramInfo`)。取り込み・アップロード時と「未解析のみ」の一括解析は空の項目を補うだけ。**番組名 (`recorded.name`) はどちらでも上書きしない**
- 取り込み時の放送局特定は**ファイル名の推定ではなく network id + service id での厳密な引き当て**を優先する
- 録画の放送局名の表示は `ChannelNameUtil.getRecordedChannelName()`、一覧のタイトル表示は `RecordedUtil.convertRecordedItemToDisplayData()` の 1 箇所で決まる

### 外部録画ファイル取り込み

`POST /api/recorded/import/scan` は、`VideoUtil.getFullFilePathFromVideoFile()` で解決した既存 `video_file` の実パスを1回の一括取得で索引化し、候補の `realpath` と比較する。Windows は区切り文字・大文字小文字を正規化する。取り込み済みパスは手動画面で選択不可、監視と API では skip。

同一番組の強一致は `src/util/ImportDuplicateMatcher.ts` に集約する。TS の `networkId / serviceId / eventId` から `EitOnAirResolver.getMirakurunProgramId()` と同じ規則で `programId` を作り、既存 `Recorded.programId` が候補1件に一致する場合、または同一局・許容時刻内・正規化済み番組名一致が候補1件だけの場合に既存録画へソースを追加する。ただし取り込み側と候補側の `programId` が両方あり不一致なら、名前一致より優先して強一致から除外する。時刻だけの一致、候補複数、判定不能は自動追加しない。外部 TS 取り込みで得た `programId` は `Recorded` に保存する。取り込み API は `duplicateAction` の明示指定 (`add` の追加先 / `newRecorded`) を強一致より優先し、自動追加は未指定のときだけ行う。

フォルダー監視はファイル名 / `program.txt` から局を先に推定し、既知の service_id を `TsInfoAnalyzer.analyze(..., { expectedServiceId })` へ渡す。局を推定できない場合だけ TS の service_id を fallback として使う。

## 注意点・ハマりどころ

### 環境・ビルド

- **Windows 対応が本フォークの柱**。パス区切り・named pipe を常に考慮する
- package.json の `overrides` にある `express-openapi.glob: ^7.0.0` は外さない。glob 10 以降の `globSync()` は Windows でパス区切りが `\` になり、`fs-routes` の API ルート解決が壊れる
- `mirakurun` 依存は `stuayu/Mirakurun` の**タグで固定**する。ブランチ参照は Mirakurun 側の push で lockfile の integrity が壊れ CI が落ちる
- **リリースタグと package.json のバージョンは形が違う** (`2.14.0-stuayu-260727` と `2.14.0-stuayu`)。素の semver 比較だと自分より新しく見えるため `src/util/VersionUtil.ts` が日付サフィックスを別枠で扱う。現在バージョンの解決は `src/util/CurrentVersion.ts` に集約

### 設定・DB

- **config.yml は「ファイルがベース + DB の差分」**: GUI での変更は `app_setting` の `config` キーに差分として入り、`ConfigOverlay.ts` が重ねて実効値を作る。**yml へは書き戻さない**。差分は各プロセスで **DB 接続直後・モデル構築前**に適用する (多くのモデルがコンストラクタで config を読むため)
- **項目の定義元は `ConfigSchema.ts` の `CONFIG_SCHEMA` に一本化**されている (キー・型・GUI 編集可否・再起動要否・秘密情報フラグ)。追加時は両テンプレートへの記載が必須 (`test/ut/config-schema-template-sync.test.js` が検知)
- `ormconfig.js` (CLI マイグレーション用) は `Configuration.ts` と別に config.yml を読む二重管理
- 対応 DB は sqlite / mysql のみ
- TypeORM 1.x は criteria が空の `delete()` を禁止しているため、全件削除は `createQueryBuilder().delete()` を使う
- **番組表の全件更新は「残した過去番組」と主キーが衝突しうる**: `epgRetentionTime` で過去の番組を残すと、Mirakurun が終了直後の番組も返し続けるため同じ id を再挿入してしまい、`ER_DUP_ENTRY` で `updateAll()` が丸ごとロールバックされる。`ProgramDB.insert()` が削除の直後に「これから挿入する番組のうち終了済み (`endAt < now`) のもの」の id を消して衝突を防いでいる
- **機能フラグ (`featureFlags`) は opt-out**。未指定は**有効**扱い (`featureFlags: {}` は「全部有効」)
- 秘密情報の暗号化鍵は `data/key/secret.key` に自動生成 (`EPGSTATION_SECRET_KEY_FILE` で上書き可)

### サーバ

- Express 5 は `req.query` がアクセスごとに再パースされる getter のため、`ServiceServer.ts` で一度だけ実体化するミドルウェアを挟んでいる
- ストリーミング API の `req.query` は express-openapi がスキーマに従い数値へ型変換する。`mode` 等を文字列前提で扱わない
- **放送時間未定の番組**: ARIB の `duration = 0xFFFFFF` を Mirakurun は `duration: 1` で返す。`src/util/ProgramDuration.ts` が表示用終了と録画の安全上限に開始 + 3 時間を設定し、Planner 用終了だけ同一チャンネルの次番組開始へ切り詰める。録画中に対象 EIT present が未定のまま計画終了へ近づくと、nullable な `reserve.plannedEndAt` へ30分刻みの延長値を保存し、重複範囲の Planner を再計算する。予約表示 API と保存済み `endAt` は変えず、安全上限と boundary 終了を維持する。**番組時刻の用途別解決はこの関数を通す**
- **Mirakurun 互換実装との差を前提にする**: `recisdb-proxy` のような実装は「チューナ情報の `types` が空」「未運用のサブチャンネル・空きスロットまで全サービスを返す」「`remoteControlKeyId` が無い」「値なしの項目を `undefined` ではなく `null` で返す」。放送波の状態 (`getBroadcastStatus()`) は `types` が空ならチャンネルの `channelType` から補い、Mirakurun からの値は `null` 込みで扱う
- **親と同一内容のサブチャンネルは番組表・放映中から隠す**: 親 (同一 networkId で serviceId 最小) と同時刻・同名の番組しか持たないサブチャンネルを `ScheduleApiModel.createSchedule()` が列から落とす (`isHideDuplicateSubChannel`、既定 有効)。別番組を放送している間は表示される
- **EPG が無い放送局は放映中にだけ出す**: 番組情報を 1 件も持たない放送局は、`getBroadcastingSchedule()` (放映中) では**映像・音声サービスの親サービスだけ**が空の `programs` で返る (視聴はできるため)。**番組表 (`getSchedules()`) では従来どおり落とす**。クライアントは `schedule.programs[0]` を前提にしないこと (`OnAirState` / `OnAirCard.vue` は空を許容済み)
- **放送局の並びはリモコンキー昇順**で、`remoteControlKeyId` が `null` の局は末尾に回る (`ChannelDB` の ORDER BY)。並びがおかしいときは**まずチューナーサーバがキーを返しているかを疑う** (EPGStation 側では補完しない)
- エンコードキューは `data/encodeQueue.json` に永続化され Service 起動時に復元される。キューを変更したら `saveQueue()` の呼び出し漏れに注意
- **エンコードの成否を終了コードだけで判断しない**。外部エンコーダ (Amatsukaze / tsreplace 等) はディスクフルで書き込みに失敗しても終了コード 0 で終わることがある。`EncoderModel.childEndProcessing()` が出力ファイルのサイズ (`MIN_OUTPUT_FILE_SIZE` = 1MiB) も見て失敗扱いにしている。**元ファイルの削除 (`removeOriginal`) はこの判定が失敗を返さないことに依存している**ので、`EncodeManageModel.onFinish()` の分岐を崩さないこと
- `ExecutionManagementModel` (優先度付き排他ロック) の `getExecution()` は 60 秒でタイムアウトする。reject を握り潰すとキュー処理が止まる
- **Annict GraphQL API に `Query.works` は無い** (`searchWorks` のみ)。`Episode.airedAt` も無い。存在しないフィールドが 1 つあるとクエリ全体がエラーになるため introspection で確認してから書く

### クライアント

- **設定は端末ごとの localStorage が基本で、任意でサーバー同期できる**: `ClientSettingsSyncKeys.ts` の許可リストに含む表示・実況などの好みだけを同期する。同期スイッチは端末ごとに既定 OFF。サーバー保存値は認証ユーザー単位、認証無効・匿名時は共有枠。画面寸法・再生能力・端末 URL などは同期しない。起動時とタブ前面復帰時に取得し、設定保存を 2 秒デバウンスして送る。更新競合はサーバー値を採用する
- **クラスフィールドのコールバックの `this` は Vue インスタンスではない**: `vue-facing-decorator` はフィールドの初期値を data 用の一時インスタンスから集めるため、`private xxxCallback = ((): void => { ... }).bind(this)` の中から `this.watchParam` のようなデータを読むと初期値しか見えない (**メソッドだけが Vue インスタンスへ束縛される**)。**`this.xxxState` もリアクティブなプロキシではなくなる**ので、state を書き換えても再描画が起きない (データは新しいのに画面が古いまま)。**コールバックからメソッドを呼ぶだけでは直らない** — 呼ばれた側の `this` も一時インスタンスのままになる。socket.io の購読は**フィールドを挟まずメソッドをそのまま渡す** (`this.socketIoModel.onUpdateState(this.onUpdateStatus)`)
- **番組表 (`Guide.vue`) のセルは手組み DOM**: `GuideState.createProgramDoms()` が作った DOM を `renderProgramDoms()` で流し込む。データを取り直したら**両方**呼ばないと画面が古いまま (可視判定の `updateVisible()` も `renderProgramDoms()` の末尾で走る)
- **色は Vuetify 3 以降のクラス名で書く**: 背景色は `bg-success` / `bg-grey-darken-3` のように `bg-` が要る (Vuetify 2 の `success` / `grey darken-3` は無効で、**黙って透明になる**)。`v-switch` / `v-progress-linear` は `color` 未指定だと `currentColor` (ほぼ黒) になるため、既定色を `plugins/vuetify.ts` の `defaults` で `appTheme` に寄せてある
- **タイトルバーのタイトルには `.app-bar-title` を付ける**: Vuetify の `.v-toolbar-title` は `flex: 1 1` (basis 0) のため、後ろに置いた `v-spacer` と余った幅を等分してしまう。右にメニューアイコンが 1 つしか無くても画面の半分ほどで ellipsis され、狭い端末では「番組表 08/...」のように日付が読めなくなる (Issue #18)。共通クラス `.app-bar-title` (`client/src/App.vue`、`flex: 0 1 auto`) が必要幅を先に確保する。画面に出すバージョンは `VersionState.getVersionString()` が semver のベースまでに切り詰め、`git describe` そのままの文字列は `getFullVersionString()` (ドロワーのツールチップ) と設定 > 更新で見られる
- **横並びの入力は狭い端末で潰れる**: `.v-input` は既定が `flex: 1 1 auto` なので、`d-flex` に 2 つ並べると入力側だけが縮み、ラベル (「季..」) や選択値 (「M2TS-...」) が読めなくなる。折り返すものは `flex: 1 1 <基準幅>` + `flex-wrap`、縮ませたくないものは `flex: 0 0 auto`。説明 + スイッチの行は説明側の div に `flex: 1 1 auto; min-width: 0` を付ける (付けないとスイッチが画面外へ出る)。`v-date-picker` は固定幅 328px なので `v-menu` / 狭い `v-dialog` では `width: 100%` にする。`v-list-item-title` / `v-card-title` は nowrap + ellipsis なので、項目名・作品名として使うなら `white-space: normal`。入力欄のラベルに説明を書くと省略されるので `hint` へ回す。タイトルバーの menu スロットにアイコンを 3 つ並べると 375px でもタイトルが省略されるため、狭い端末ではケバブメニューへ畳む
- **`v-pagination` は折り返さない**。`total-visible` が大きいまま `show-first-last-page` を付けると狭い端末で前後ページのボタンが画面外に出る。`$vuetify.display.smAndDown` で表示数を減らす (`SeriesPending.vue` が例)。共通の `Pagination.vue` は 500px 以下で `MobilePagination` に切り替わるので、そちらを使えるならそれで良い
- **`DataBroadcastingManager` は `markRaw()` で包む**: BMLBrowser 内部の JS-Interpreter が Vue のプロキシに包まれると壊れる。Vue コンポーネントではなくプレーンクラスに切り出しているのも同じ理由
- **socket.io の接続先を組み立て直さない**: 専用ポート (`socketioPort` / `clientSocketioPort`) の指定が無ければ `GET /api/config` の `useDedicatedSocketIOPort` が `false` になり、クライアントは `location.origin` へそのまま接続する。ここでポートを組み立てるとリバースプロキシ配下 (443 → 8888 など) で必ず接続に失敗する。**接続できていないと画面の自動更新が一切効かなくなる**ので、失敗は `connect_error` (`disconnect` ではない) で拾って知らせること
- **socket.io は複数経路から接続される前提で書く**: 同じサーバーが LAN 直アクセスとプロキシ経由の両方で使われる。サーバは**専用ポートを指定していても Web API と同じ待ち受けでも socket.io を受ける** (プロキシ経由のクライアントは専用ポートに届かないため)。`useDedicatedSocketIOPort` は `api.getAccessPort()` が見たアクセス先ポートと自分の待ち受けポートの一致で**接続ごとに**決まる。クライアントは候補を順に試して切り替えるので、**`getIO()` に直接 `on` してはいけない** (切替で socket が作り直され購読が外れる)。購読は `ISocketIOModel` の `on*` を使う
- **自分の操作の反映をサーバ通知に頼らない**: `RepositoryModel` が POST / PUT / DELETE の成功を `ApiMutationNotifier` へ流し、`SocketIOModel` が `updateStatus` / `updateEncode` と同じ扱いで購読者へ配る。各画面は socket.io の購読だけ書けばよく、削除後の再取得を個別に書く必要はない

### ストリーミング・データ放送

- **MPEG-2 TS の Original は端末デコード専用**: MPEG-2 TS のみ `original-mpeg2` を候補にし、ライブは tsreadex 正規化後の `video/mp2t`、録画は Range 付き元 TS を返す。`video_file.type=encoded` でも SourceAnalyzer が MPEG-2 MPEG-TS と判定すれば元TSを返す (MP4等の encoded は除外)。クライアントの libratechw `mpeg2toh264` `1e0eb60841daeacb1deae3def0192cf53512638e` が WASM / Worker / MSE で変換する。HEVC・非対応ブラウザー、「おまかせ」自動選択・停滞 fallback は対象外。録画シークでは `req.aborted` / `res.close` で ReadStream を destroy する。Safari 録画時は MediaSource を main thread へ置く。初回 autoplay は Safari / iOS 以外で有効にし、`VirtualTimeline` 経由のシークは再生中のときだけ `play()` で再開する
- **tsreplace HEVC の Original は対応端末では元TSを直接配信する**: `SourceAnalyzer` が MPEG-TS の HEVC Main / Main10 と判定し、端末の `hevc` / `hevcMain10` 能力があるときだけオンラインの `original-hevc` を候補にする。対応端末では `/api/videos/{videoFileId}/original` が Range 付き `video/mp2t` を返し、mpegts.js の HEVC MSE/MMS へ渡すため、録画再生用の ffmpeg / tsreadex は起動しない。固定 tsukumijima fork は HEVC demux、`mseH265Playback`、音声切替 API を備える。MSE/MMS 非対応端末だけは従来の in-memory HLS (`hvc1` fMP4) へ fallback する。MPEG-2 の `mpeg2toh264` 経路とは相互排他、「おまかせ」自動選択には入れない。ビット深度不明や unsupported codec は安全側で候補なし。独立音声 ES 2本は mpegts.js の音声切替、デュアルモノラル1本は Web Audio API の左右振り分けを使う。録画詳細・視聴履歴・DPlayer はこのオンライン判定を使う。オフライン保存の `original-hevc` は WebKit + 10bit を除外せず、mpegts.js の `mseH265Playback` だけで候補を判定する。実 Safari 26.6.2 で保存済み HEVC Main 10 / 1440x1080 を20秒再生し、`currentTime=19.75`、571 frames、dropped 0、輝度変化あり。tsreplace / Amatsukaze 出力は `video_file.type=encoded` で登録されるため、字幕は `videoFileType` でなく `SourceAnalyzer.transport=mpegts` を条件に別readerから `emsg` 化する
- **直接配信のレスポンスへ stream を pipe する API は配信中も keep する**: `result.stream.pipe(res)` の前後で `streamApiModel.keep()` を定期実行し、`res.close` / `finish` / stream 終了時にタイマーを止めて stream を停止する。これを欠くと `StreamBaseModel` の 15 秒タイマーでライブ Original 等が切れる。録画配信の `profile=auto` は `StreamApiModel.resolveProfile()` が mode を使って解決する
- **配信選択の profile id と mode を混同しない**: auto / original-hevc / 1080p が同じ mode を持ち得るため、ダイアログは `PlaybackProfileSelectUtil` で選択中 id と container 別 mode の一致だけを確認し、mode 番号から逆引きしない。視聴 URL に profile が指定されているときは `isRecordedWatchModeValid` が config の mode 一覧で弾かず、サーバーへ profile の解決を任せる
- **クライアント import 対象の util は Node API をトップレベルで実行しない**: `src/util/**` は `client/src/util/**` の再 export 経由で Web UI 全体へ bundle される。`Buffer` などはサーバー側の関数内でだけ参照し、import 時の `ReferenceError` で画面全体を白紙にしない

- **再生設計ではコンテナ / Transport と映像特性を分離する**。MPEG-TS だからインターレースとは決めつけない (BS4K は変換後も progressive)。録画ファイルへ 29.97 を固定せず解析済み fps を使い、HEVC Main10/HDR preserve の10bitは `nv12` / `yuv420p` で潰さない。8bit SDR 出力は原色・最初のデコード frame の transfer から判定する。BT.2020 SDR と HLG は縮小後に ffmpeg `colorspace` で BT.709 へ変換し、HLGには tone-map を掛けない。PQ は `zscale` / `tonemap` が両方ある場合だけ tone-map し、未搭載時は BT.2020 SDR 互換変換へ落とす。10bit出力は変換しない。rigaya 系は検証済み色変換オプションが無いため画素値を変えず、info ログで示す
- **デインターレース要否は配信開始時に `src/util/DeinterlaceUtil.ts` で決める**。`StreamProfileManageModel.buildCmd()` は素材未確定のため `%DEINTERLACE%` を自動生成 cmd に残し、`RecordedStreamBaseModel` / `LiveStreamBaseModel` が最終 cmd 生成時に `SourceAnalyzer` の codec / `field_order` / fps / container で置換する。`progressive` は無し、`tt` / `tb` / `bb` / `bt` は有り。`field_order=unknown` でも既知の progressive 系 codec が 59.94fps 以上なら無し、それ以外は MPEG-2 1080i を取りこぼさないため有りに倒す。ライブは progressive と実測できる場合だけ無しにし、放送波の既定は変えない。`SourceAnalyzer` は解析済み録画でも ffprobe の `field_order` / fps を優先し、失敗時または実ファイルパス解決失敗時だけ保存済み DB 情報へ戻す。`video_file` / `video_file_ts_info` に fps / field_order は無いため DB fallback は yadif 有りを維持し、判定材料が欠けた結果はキャッシュしない。実行枝・codec・field_order・fps・yadif 結果を `deinterlace: yadif=...` の info ログへ出す。手書き cmd にプレースホルダが無ければ変更しない

- **HLS は 2 モード**: cmd が `%streamFileDir%` を含まなければ in-memory 配信 (`HLSMemoryStoreModel`、ディスク書き込みなし)、含めばディスク方式。ライブ・録画済みとも同じ判定で、**`encodePresets` が生成する通常の HLS プリセットは in-memory (fMP4)**。`liveTimeshiftMinutes` が 1〜30 のライブ HLS では、5 GiB 以上の空きを開始時に確認した場合に限り、有限時間を保持する disk fMP4 HLS へ切り替える。HEVC と `hvc1` を保持し、Safari / WebKit の再生形式を変えない。設定 0 または容量不足・確認失敗なら command / LL-HLS playlist は従来のまま。ネイティブプレイヤーは seekable range / 相対 live clock を持たないため opt-out し、Web/DPlayer だけが timeshift を使う。timeshift disk mode は in-memory の `Fmp4Packager` を通らず、LL-HLS、ARIB 字幕 ID3、複数音声 rendition は保証しない。停止時には既存の streamId prefix 所有権でその配信のファイルだけを削除する。in-memory 側は ID3 を `emsg` box (**version 1 必須**) で運ぶ。encoded TS の `original-hevc` は字幕 reader の probe 中も主 stdout の `ftyp` / `moov` を保持する必要があるため、配信プロセスは `CreateProcessOption.drainStdout=false` とし、packager / offline record stream が stdout を読む。reader の `AribId3Extractor` 出力は drain して backpressure を防ぐ。in-memory HLS は最初の init / セグメントが15秒来ない場合に、既存の破棄動作を変えず warn ログを出す
- **ライブ HLS の手書き probe 設定**: rigaya 系エンコーダは `--input-analyze 1` と `--input-probesize 2000000` (自動生成 cmd の値) とする。rigaya 系は probesize の byte 数を読み切るまで出力を始めない (実測: 地デジ約 16Mbps で 2000000 は初出力 約 2.5 秒、8000000 は 8〜10 秒、32000000 は 20〜28 秒)。BS8K (HEVC) は 2000000 だと音声の形式が確定せず avout が失敗することがある (実測: 6 回中 4 回失敗、8000000 は 4 回中 4 回成功) ため、放送波が HEVC のライブでは手書き cmd も含めて実行時に 8000000 以上へ引き上げる (`raiseHevcLiveInputProbesize`)。ffmpeg の `-analyzeduration` / `-probesize` は小さくする。probe が終わるまでエンコーダは出力を始めないため、長すぎると最初のセグメントが間に合わずストリームが破棄されることがある。**ただしセグメント 0 のまま破棄される事象は probe 設定以外でも起きる** (実測: probe を 1 秒 / 2MB へ縮めても解消しない環境があった)。そのときは `in-memory HLS 初回出力待ち警告` を手掛かりに、cmd を手で実行して各段が出力しているかを確かめる
- **HW encoder は ffmpeg `-encoders` の一覧だけで利用可能と判定しない**: `HardwareEncoderDetector` は H.264 / HEVC ごとに1フレーム試し変換し、成功した候補のみ選ぶ。H.264 8bit の QSV 入力は `format=nv12`。HEVC Main10 も一時的な1フレーム素材を使って HW decoder の実復号を試し、高さ2160以上の10bit HEVC再エンコード入力にだけ成功した `-hwaccel` を付ける。HW frame surface は既存 filter へ渡さず、生成失敗・未対応時は software decode へ戻す。`%TONEMAP%` は色域・frame transfer と出力 bit depth から配信開始時に解決する。**自動生成 live HLS / M2TS-LL へ `-fflags nobuffer` を足さない**。実時間合成 TS で起動直後の frame 欠落と初回出力遅延が増える
- **ARIB 字幕 ES の ID3 化は HEVC TS を別扱いにする**: `arib-subtitle-timedmetadater@4.0.10` は映像 codec を見ず、PMT の `stream_identifier_descriptor (0x52)` が `component_tag=0x30〜0x37` または `0x87` の ES だけを字幕として扱う。`0x38〜0x3f` は文字スーパー等の別 ES なので字幕判定に含めない。EPGStation は `stream_type=0x06` の `subtitling_descriptor (0x59)` と従来の component tag を認識する `AribSubtitleTimedMetadataTransform` で直接 ID3 PES/PMT を生成する。`data_group_id` は ARIB STD-B24 の字幕管理・本文に対応する `0x00〜0x08` / `0x20〜0x28` を受理し、PTS の無い PES は時刻を復元できないため破棄する。`encoded` MPEG-TS の Original HLS / Offline は主映像の実シーク位置へ合わせた別subtitle readerを使い、VBR byte seekは使わない。2026-09-13 の実測 (250 MiB 位置から終端まで) は、HEVC `jikkyo_rose10.ts` (字幕 PID `0x114`) が TS 387 / PES 387 / `0xbd` 387 / PTS有り 387 / ID3 PES 387、MPEG-2 `bi_news.ts` (時系列PMTで字幕 PID `0x130`) が TS 643 / PES 643 / `0xbd` 643 / PTS有り 643 / ID3 PES 641 だった
- **録画 M2TS-LL**: `/api/streams/recorded/{videoFileId}/m2tsll` は `ss` / `mode` / `profile` / `audioTrack` を受け、`ss` はクライアント・API・ストリーム生成直前で0以上の整数秒へ切り捨てる。`RecordedStreamBaseModel` のエンコーダ stdout を `video/mp2t` で直結し、TS は録画中の末尾追従、encoded は `-ss %SS% -i %INPUT%` を使う。TS 入力の m2tsll は入力側で ID3 (PID `0x1FFE`) を map せず、ARIB 字幕 ES を map したエンコーダ stdout へ `AribSubtitleTimedMetadataTransform` を挿入して字幕を運ぶ。tsreadex の有無によらず同じ経路を使う。出力側 TS も HEVC になり得るため、QSVEncC 等で再エンコードした stdout にも同じ変換器を通す
- **録画 m2tsll の mpegts.js は `mediaDataSource.isLive = true`**: 録画ファイルでもサーバは `-readrate` で実時間ペースに絞って供給し続けるため、MMS の `onEndStreaming` で transmuxer を suspend させない。DPlayer の `live` は false のままにして、録画 UI と `ss` での再生成シークを維持する。ライブ m2tsll の経路は変更しない
- **録画データ放送時計**: `src/model/service/dataBroadcasting/DataBroadcastingTime.ts` が `src/util/RecordedJikkyoSync.ts` と同じ時刻計算を使う。`videoFile.startAt` が取得できない場合は推測値を送らず、BML 側の時計を上書きしない。録画ストリーム再生成中の `dummyPlayPosition` も送らない。`DataBroadcastingManager` は `seeked` / `canplay` / `quality_end` で即時送信し、250ms タイマーで通常再生中を追従する
- **録画ファイル入力のペーシング**: 録画 M2TS-LL / MP4 / WebM は `-readrate 1.5 -readrate_initial_burst 45 -readrate_catchup 2` を `-i` 前へ付ける。供給経路を `createReadStream` → `AribSubtitleTimedMetadataTransform` → `ffmpeg.stdin` で再現すると `speed=4.65x` で、readrate は律速ではなかったため前値へ戻した。前方バッファ枯渇の主因はプログレッシブ HEVC 素材へ不要な `yadif` を掛けたエンコード遅延。実測は現状 `yadif` 有り 3.59x、`yadif` 無し 5.28x、`yadif` 無し + `-r 30000/1001` 5.24x、`h264_videotoolbox` 6.95x (HW は今回は採用しない)。録画 M2TS-LL クライアントは lazy load を使わず、`autoCleanupSourceBuffer` で再生済み領域を30秒到達時に15秒遡りまで解放する。ライブは `-re` を含め挙動を変更しない。正常 EOF はレスポンス完了後に回収し、エンコーダ終了を再生中断として扱わない
- **再生停滞時の自動画質 fallback は `VideoContainer` で共通化する**: 「おまかせ」時だけ `waiting`、`currentTime`、`buffered` の実測から停滞を判定する。Resource Timing API または mpegts.js の統計速度が揃えば実効帯域の中央値と API が返す `PlaybackProfile.videoBitrate` を突き合わせ、帯域が十分なのに停滞する場合も配信側エンコード遅延の候補として低負荷方向の適切な段へ直接降格する。サンプル不足時は1段ずつ進め、明示画質・シーク直後・タブ非表示中は変更しない。判定本体は `src/util/PlaybackStallDetector.ts` の純粋関数で、fallback 後は 25 秒クールダウンする
- **M2TS-LL の再接続後復帰は `BaseVideo` が担当する**: 録画のシーク・レジューム・画質切替・音声再接続、およびライブの画質・音声再接続で `initVideo()` 後を監視する。`readyState >= 2` かつ 1 秒以上 currentTime が進まず、`buffered` が存在し、`currentTime` が `buffered.start(0)` より 0.05 秒超手前にあるときだけバッファ先頭へ寄せる。`buffered=[]` の初期化停止やシーク時の重複要求は対象外で、録画シークでは `VideoContainer.applyResumePosition()` と `VirtualTimeline.onDragEnd()` の競合を世代管理で抑止し、`ss` を整数秒へ統一する。初回生成は mpegts.js の `StartupStallJumper` に任せ、正常再生中の巻き戻しと mpegts.js 本体の変更を避ける。これらの MSE 再生成・188 byte 境界対策は別の問題への改善であり、特定の再生位置だけ配信が止まる今回の主因ではない
- **録画 TS の byte seek は毎回絶対位置から始める**: `RecordedStreamBaseModel` は `bitRate * playPosition / 8` から求めた offset を 0〜ファイル長へクランプし、188 byte の TS パケット境界へ切り下げて新しい reader を作る。前回 reader の offset を再利用しないため、後方シークでも入力 TS の境界と PAT/PMT の探索開始を安定させる。info ログの `estimatedOffset` / `readStart` / `fileSize` で計算値と実際の開始位置を追える。encoded mp4 / webm は `-ss %SS% -i %INPUT%` のファイル直接入力で別経路。なお、`ss=366` / `642` / `91` でだけ録画 m2tsll が固着し、`ss=1471` は正常だった症状は、byte 境界や MSE の問題ではなく、入力側 ID3 map による mpegts muxer のインターリーブ待ちだった。手元再現は ID3 map 有り `speed=0.068x`、ID3 map 無し `speed=13.9x`
- **in-memory HLS の ready は init + 最初の完成セグメント**: ライブの複数音声は全 rendition の準備を確認する。Web ライブは音声情報取得と開始を並行化し、有効化は初回即時 + 100 ms 間隔。録画の既存 200 ms 間隔・60 秒期限は維持する。Android / iOS 共通の NativeHlsSession はライブ・録画とも 2 本を確認して load を開始する。プレイヤー内の蓄積は別途必要。
- **録画実況の時刻とシークを分離しない**: 表示時刻は `videoFile.startAt + VirtualTimeline の絶対再生位置` の1通りだけで計算する (`src/util/RecordedJikkyoSync.ts`)。録画過去ログクライアントは HLS の DPlayer 再生成をまたいで保持し、シーク開始時に `danmaku.clear()`、シーク・画質切替の確定時にコメント index を貼り替える。`dummyPlayPosition` は同期対象から除外し、timeupdate が来ない一時停止中も確定通知で同期する。ライブの遅延補正は録画へ適用しない
- **ライブの Mirakurun 受信は `channelId` 単位で共有する**: `LiveStreamSourceManageModel` が service stream を1本だけ開き、配信ごとに `PassThrough` へ分岐する。分岐後の時刻・BIT・EIT[p/f]・字幕・エンコード Transform は各ライブ配信で独立し、無変換配信も同じ枝を使う。lease の参照が0になったら枝と上流を閉じ、`close` / `end` / `error` でも共有表から除去する。録画・EPG更新の Mirakurun 利用は対象外。PAT/PMT は以後の到着を待ち、無制限リングバッファは持たない
- **M2TS-LL の起動 probe は tsreadex 経由だけ 200KB に制限する**: tsreadex を通す自動生成 cmd は `-analyzeduration 200000 -probesize 200000 -fflags nobuffer` を `-i` より前へ置く。tsreadex 無しは放送波の PAT/PMT 検出を優先して従来の `500000` を維持する。実測は最初の 300KB 出力で 3.9 秒から 3.3 秒へ短縮した (0/100000 は 2.8 秒だが PMT 検出前に走り出す危険があるため不採用)。mpegts.js は stash を有効のまま既定値と同じ `stashInitialSize: 64KiB` を明示固定し、音声・字幕の安定性を保つ。旧プレイヤー保持は1本以下、旧aribb24 rendererは新側生成後に破棄、幅/高さ0のvideoへの字幕入力は抑制、副音声再適用は維持する
- **録画済み HLS はエンコードを再生位置の近くに留める**: 録画ファイルのエンコードは実時間の数倍速で進むため、放置すると再生位置との差が際限なく開く。`HLSMemoryStoreModel.getAheadSegmentNum()` が取得済み seq からの先行量を返し、`RecordedStreamBaseModel` が 150 セグメント (`MAX_AHEAD_SEGMENT_NUM`) を超えたらエンコーダの stdout の読み出しを止める (パイプが詰まりエンコーダ自身がブロックする)。**保持側の破棄基準は「最新から一定件数」ではなく「再生位置 (`lastServedSeq`) から遡って一定数」**: 以前は最新から 180 本を保持窓にしていたが、Safari のネイティブ HLS は再生位置から約 50〜60 秒先までしか取得・バッファしないため、エンコードが先行し続けると保持窓の先頭が再生位置を追い越し (実測: 数分再生すると発生)、**hls.js / Safari が `synchronizeToLiveEdge()` でエンコード最新位置へ強制シークして再生位置が飛ぶ**不具合があった (録画済みのプレイリストもエンコード中は `#EXT-X-ENDLIST` が無いため live 扱いになる)。現在は再生位置から約 120 秒分 (`RECORDED_KEEP_BEHIND_SEGMENT_NUM`) を切り捨てずに保持する (再生位置が未判明の起動直後だけ件数ベース (180 本) で暫定的に守る。メモリ上限の安全弁として 400 本 (`RECORDED_MAX_SEGMENT_NUM`) を超えたら未取得でも破棄する)。**エンコードの抑制は止めっぱなしにしない**: 完全に止めるとプレイリストの更新も止まり、ブロッキングプレイリスト要求 (`?_HLS_msn=`) の応答が変わってから次を取りに来るプレイヤー (iOS Safari 等) がセグメントを取得しなくなる → 先行量の基準 (`lastServedSeq`) も進まない → 永久に再開しない、というデッドロックになる (再生が止まったまま戻らない)。そのため抑制は比例制御で行い、停止時間 = (先行量 - 150) × 100ms (上限 5 秒 = `pauseTime`) だけ止めて**先行量が減っていなくても必ず再開する**。**再開判定のループの上限は固定の 5 秒ではなく、その都度計算した `pauseTime` を使う** — 固定値にすると、超過がわずかで `pauseTime` が短く計算された場合でも常に上限の 5 秒まで停止が引き延ばされてしまう (先行量は視聴の実時間経過でしか減らないため、短い `pauseTime` 内では再開しきい値まで下がりきらず、ループが際限なく延長され続けていた)。**一定時間ごとの粗い ON/OFF にもしない** — 停止中もエンコーダはパイプバッファへ書き込み続け、再開時に一気に流れ込むため配信がバーストと空白の繰り返しになり、再生がとびとびになる。**エンコーダの正常終了 (exit code 0) はストリームを止めない**: 録画のエンコードは実時間より速く進むため、再生が終わるより先に必ずエンコーダが終了する。終了をそのままストリーム停止に結び付けると `HLSMemoryStoreModel.delete()` でまだプレイヤーが取得していない末尾のセグメントまで失われる (実測: 9.8 分の録画で 363 秒地点まで再生できていたのに、エンコーダ終了と同時にストアごと削除され再生が戻らなくなった)。正常終了時は `HLSMemoryStoreModel.markEnded()` を呼んでプレイリストへ `#EXT-X-ENDLIST` を付けるだけに留め (待機中のブロッキング要求もここで解決する)、実際の停止はクライアント切断や keep タイマー切れによる通常の `stop()` に任せる。異常終了 (0 以外の exit code) は従来どおり即座に停止する
- **in-memory HLS は LL-HLS (`#EXT-X-PART`)**: パート = fMP4 フラグメント = GOP (既定 0.5 秒)。ライブは累積 1 秒以上でセグメントを確定し、公開窓は 12 秒以上かつ 6 本以上、保持は実際の公開窓＋取得猶予 12 秒（64 本・512 MiB / rendition の安全弁付き）。録画は既存のパート数確定を維持する。hls.js の遅延は秒指定（balanced 1.8 秒）とし、GOP / TARGETDURATION の変化から切り離す。**ただし録画済み配信と複数音声レンディションは LL-HLS にしない** (Safari のネイティブ HLS がライブ端のパートを先取りしてエンコード抑制を壊す / 音声レンディションを先頭までしか取得しないため。実測値は `doc/streaming-refresh.md`)。ブロッキングプレイリスト要求 (`_HLS_msn` / `_HLS_part`) と `#EXT-X-PRELOAD-HINT` の先行要求は、該当パートが生成されるまでレスポンスを保留する。**`emsg` (字幕) はセグメントではなくパート先頭に置く** (パートが単独配信されるため)
- **音声トラックの切り替えは cmd のプレースホルダで行う**: `%DUALMONOMODE%` (`-dual_mono_mode main|sub`)、`%AUDIOMAP%` (`-map 0:v:0 -map 0:a:<n>`)、`%AUDIOSELECTMAP%` (既に映像 map がある cmd 用の `-map 0:a:<n>`)、`%AUDIOFILTER%` (pan / volume を 1 本の `-af` へ統合)。**二か国語放送のデュアルモノラルは `-map` では選べない** (1 つのステレオ ES の左右に主音声・副音声が入っているため)。TS 入力は `-dual_mono_mode sub`。encoded HEVC の副音声は、AACを main/sub へ実デコード比較して dual-mono と確認できた場合だけ `pan=stereo|c0=c1|c1=c1`、通常ステレオや判定不能は1本のステレオを維持する。EPG の componentType 0x02 や `channels=2` / `stereo` を実AACの証拠にしない。主音声へ pan は掛けない。ファイル直接再生は `audioTracks` が複数ならブラウザ実装、1 本のステレオ AAC なら Web Audio API で副音声を切り替える。Web Audio 非対応時は UI を出さず再生を維持する
- **音声フィルタのシェル判定**: encoded の `pan` は `|` を含むため、フィルタ全体を引用してもシェルパイプとして扱わない。`ProcessUtil.hasShellPipeline()` は引用符外の `|` だけを検出し、`EncodeProcessManageModel` は spawn 直前の置換済みコマンドを実行・記録する。これを外すと ffmpeg が分割実行され、encoded の `audioTrack=sub` が 0 バイトになる
- **`config.tsreadex` を設定すると、生成 cmd の前段へ tsreadex が入る** (`-x 18 -n -1 -a 13 -b 7 -c 5 -u 5`)。二か国語放送はデュアルモノラルで送られ、番組が切り替わると PMT の音声構成そのものが変わるが、tsreadex を通せば以降は「映像 + 音声 2 本 (PID 0x0110 / 0x0111 固定)」になる。**同梱していないため、設定が無い環境では従来どおり挟まない**。**`-b 5` (無音 AAC を挿入) にしないこと** — EPG が二か国語と言っていても実際の AAC がデュアルモノラルでない放送局があり、副音声が完全な無音になる (実測: `-b 5` で -91.0dB、`-b 7` で主音声と同じ -28.4dB)。**tsreadex を通すと副音声は `-dual_mono_mode sub` では選べない** (分離済みなので `-map 0:a:1`)。`AudioTrackUtil` が置換前の cmd に `%TSREADEX%` があるかで切り替える。**`audioTrack=all`** は tsreadex 正規化済み、または実音声 ES が 2 本以上のときに主音声・副音声の両方の ES (`-map 0:a:0 -map 0:a:1`) を同時に配信する (m2tsll でクライアントが再接続無しに切り替えるための経路。下記「再接続無しの音声切替」参照)。実音声 ES が 1 本または取得不明のときは `main` と同じ扱いにする。tsreadex 正規化済みで `audioTrack` 未指定なら index 0 (主音声 ES) を明示的に選ぶ (未指定のまま空にすると m2tsll では何も map されず配信が始まらない)
- **複数音声 ES を map する録画配信は probe を広げる**: 放送の副音声 ES は番組の途中から現れることがあり (実測: 主音声の 20MB あと)、パイプ入力の ffmpeg は probe 終了時点の PMT で map を確定する。既定の `-probesize 5000000` では 2 本目が「入力に存在しない」扱いになり、`-map "0:a:1?"` は optional なので黙って無視されて主音声だけが配信される (副音声へ切り替えられない)。`AudioTrackUtil.ensureMultiAudioProbe()` が `0:a:1` を含む cmd の `-probesize` / `-analyzeduration` を 50MB / 30 秒まで引き上げる。適用は録画配信で実 ES 2 本以上かつ tsreadex 未経由のときだけ (tsreadex 経由は先頭から 2 本に正規化済み、ライブは実時間供給なので probe を広げると初期遅延になる)
- **tsreadex 未経由の複数音声 ES も音声切替対象**: 録画は `VideoUtil.getAudioTracks()`、ライブは番組情報 `audios[]` から実 ES 数を求め、2 本以上なら `sub` を `-map "0:a:1?"` で選ぶ。1 本または取得失敗時は従来の `-dual_mono_mode sub` へ戻す。複数 ES の map は、in-memory HLS / embedded 切替可能な m2tsll では主音声を先に置いて `audio0` / `audio1` と役割を一致させ、MP4 / WebM / M2TS / 切替不可 m2tsll では選択 ES を先に置いてブラウザの 1 本目を副音声にする。複数レンディションを作る条件と `embeddedAudioSwitch.hls=true` の条件も、tsreadex 済みまたは実 ES 2 本以上、かつ in-memory HLS に統一する。rigaya の HLS/MP4 cmd は `%AUDIOMAP%` が映像 map を含むため、別の `-map 0:v:0` を出さない
- **m2tsll は `-map 0` / `-map "0:d?"` / 入力側 `-map "0:i:0x1ffe?"` を使わない**: 相乗りサービスの文字スーパー (PID 0x138、PTS の無い `bin_data`/`private_stream_2`) や疎な ID3 timed metadata を map すると mpegts muxer がインターリーブ待ちで数フレームだけ書いて固着する。`StreamProfileManageModel.buildCmd()` は tsreadex の有無によらず `-map 0:v:0 %AUDIOSELECTMAP% -map "0:s?" -c:s copy` を生成し、TS 入力では字幕 ID3 を `streamProcess.stdout` へ `AribSubtitleTimedMetadataTransform` で付け直す。**ディスク HLS は同じ対処をしていない** (`%AUDIOMAP% -map "0:s?" -map "0:d?"` のまま。同じ問題を抱えうるが実測で確認できておらず現状維持)
- **M2TS-LL の位置依存固着の実測**: ID3 map 有りは `speed=0.068x` / `fps=1.6`、ID3 map 無しは `speed=13.9x`。`ss=366` / `642` / `91` は壊れ、`ss=1471` は正常だった。MSE 再生成と 188 byte 境界は別の改善であり、この症状の原因ではない
- **cmd を生成する側にも必ずプレースホルダを埋める**: `cmd` を省略した配信プリセットは `StreamProfileManageModel.buildCmd()` が、新経路の builder は `LiveCommandBuilder` / `RecordedCommandBuilder` がコマンドを組み立てる。ここで `-dual_mono_mode main` を直書きすると `AudioTrackUtil.replacePlaceholders()` の置換対象が無くなり、**API が `audioTrack` を受け取っていても黙って主音声のまま再生される** (実際にそうなっていた)。**`-map 0` で全 ES を通す container (hls) には `%AUDIOMAP%` を入れない** — `-map 0` と併記すると ES が二重に出力されるため、`%DUALMONOMODE%` + `%AUDIOFILTER%` だけにする

#### 再接続無しの音声切替 (複数音声 ES の m2tsll / in-memory HLS)

`PlaybackProfile.embeddedAudioSwitch` (コンテナ別 boolean) が「主音声・副音声を再接続無しで同時配信できるか」を示す。`PlaybackApiModel` は m2tsll の実プロファイルに音声選択用プレースホルダ (`%AUDIOMAP%` / `%AUDIOSELECTMAP%`) があり、tsreadex 済みまたは実音声 ES が 2 本以上のとき true にする (デュアルモノラルの 1 ES は false)。hls は音声 map プレースホルダを含み、tsreadex 済みまたは実音声 ES が 2 本以上で、in-memory HLS (cmd が `%streamFileDir%` を含まない) のとき true になる (`Fmp4Packager` が音声 trak 2 本を検出して映像・音声を別レンディションへ分解し、`#EXT-X-MEDIA` 付きのマスタープレイリストを返す。**マスターの `CODECS` は必須**で、無いと Safari のネイティブ HLS が再生できない。**複数音声のレンディションは LL-HLS にしない** — パート付きだと Safari が音声を先頭セグメントまでしか取得せず再生が止まる)。Original HEVC は `original` も true になり、元TSを `audioTrack=all` で開いて独立 ES を mpegts.js の `switchPrimaryAudio()`/`switchSecondaryAudio()` で切り替える。デュアルモノラル1 ES は同 APIでは分離できないため Web Audio API で左右を切り替える。HLS のクライアント側切替は hls.js の `hls.audioTrack` / ネイティブ HLS の `video.audioTracks[i].enabled` (`client/src/util/HlsAudioTrackUtil.ts`)。クライアント (`LiveMpegTsVideo.vue` / `RecordedStreamingVideo.vue`) は `embeddedAudioSwitch.m2tsll === true` のとき `audioTrack=all` で開き、音声切替を `dp.plugins.mpegts.switchPrimaryAudio()`/`switchSecondaryAudio()` の直接呼び出しで行う (再接続しない)。画質切替で mpegts.js インスタンスが作り直された直後 (新インスタンスは常に主音声から始まる) は副音声の選択を再適用する。false/不明なら `switchQuality()` へ委譲せず、m2tsll は `audioTrack` 付き URL を `switchVideo()` へ渡し、HLS は `stop()` → `start()` → URL 差し替えで現在位置から再接続する
- **オフライン original-hevc の独立音声 ES 切替**: 既に append 済みの主音声は mpegts.js の `switchPrimaryAudio()` / `switchSecondaryAudio()` だけでは置き換わらないため、`mediaDataSource.url` に保存済み `videoSrc` を明示した DPlayer の `switchVideo()` で media backend を破棄し、現在位置から offset URL で読み直す。同じ video 要素の reset は DPlayer の `destroyMediaBackend()` を URL 設定前に1回だけ通し、新個体は `deferLoadAfterSourceOpen=false` で load 時に transmuxer を同期生成する。生成直後かつ PMT 解析前に音声選択を適用し、切替後は VirtualTimeline の絶対位置を復元する。DPlayer の `mediaBackendDestroy` を外から先行実行せず、字幕・データ放送・実況の同じ video 要素を維持する。失敗時は理由を snackbar に出し、選択表示を戻して元の再生を再生成する。再生中は再開し、一時停止中は停止を維持する。デュアルモノラルは Web Audio のまま読み直さない
- **ライブで選べる音声トラックは番組情報から求める**: 録画済みは実ファイルを ffprobe で見られる (`GET /api/videos/{videoFileId}/audio-tracks`) が、ライブには実ファイルが無い。`GET /api/channels/{channelId}/audio-tracks` が放送中番組の音声 ES 一覧 (Mirakurun の `audios[]`) から組み立てる。デュアルモノラル (`componentType` = 0x02) の ES 1 本は主音声・副音声の 2 件へ展開し、通常のステレオ放送は空配列を返して切替 UI を出さない。番組情報が取れない放送局のため、クライアントは**一覧が空のときだけ**主音声・副音声の 2 択へ落とす
- **録画音声一覧は有限 probe で取得する**: `VideoUtil.getAudioTracks()` は完了録画・録画中とも `-analyzeduration 10000000 -probesize 20000000` (10秒 / 20MB) を使い、ファイル全体を走査しない。`-count_frames` は音声 ES 一覧に不要な全フレーム計数なので指定しない。本番の主音声から21.7秒遅れて始まる ES を2本とも検出できる実測を基準にした。`getDetailedInfo()` とライブ配信の低遅延 probe 値は変更しない。音声 ES の数値指定は optional map と主音声 map を併記し、指定 ES が区間に無い場合も映像+主音声で配信を継続する。トラック一覧は probe 範囲内の候補なのでシークごとの再取得は行わない
- **ライブ音声一覧は EIT[p/f] 切替へ追従する**: `updateOnAirProgram` を受けて `/channels/{channelId}/audio-tracks` を再取得する。番組切替で選択中の ES が消えた場合は主音声へ戻し、m2tsll は `switchPrimaryAudio()`、HLS / 非同時配信は主音声でストリームを再生成する。取得成功で空配列になった場合は通常ステレオとして切替 UI を隠し、取得失敗時だけ fallback の主音声・副音声を表示する
- **`audios[]` は捨てずに `program.audios` (JSON) へ保存する**: `audioSamplingRate` / `audioComponentType` は主音声だけの互換用で、二か国語かどうかや副音声の言語はそこから分からない。読み出しは `src/util/ProgramAudioUtil.ts`、トラック一覧の組み立ては `src/util/ProgramAudioTrackUtil.ts`
- **`mpegts.js` は tsukumijima フォークをコミット SHA で固定する** (`client/package.json`)。本家 npm 版には Safari 向けの実運用修正が入っていない (音声タイムスタンプのギャップを埋める処理が Safari だけ無効化されており、タイムラインが縮んで **Safari 26.5 以降で再生が止まる**。ライブの `MediaSource.duration` も `Infinity` にならない)。ブランチ参照にすると lockfile の integrity が壊れて CI が落ちる。さらに build 時は `client/mpegtsAdtsPatch.js` の置換 (ADTS 偽同期対策と、TSDemuxer が生成時に `config.preferSecondaryAudio` を読む副音声の初期指定) を `client/vite.config.ts` から dist へ適用する。依存更新時は置換元が1箇所存在することを確認し、見つからない場合は build を失敗させる
- **チャプターは DB に持たず要求のたびに ffprobe で読む** (`GET /api/videos/{videoFileId}/chapters`)。DPlayer に `highlight` を渡せるのは生成時だけなので、プレイヤーを作る前に取得すること。**マーカーの位置決めは DPlayer に任せない** — DPlayer は `durationchange` のたびに `time / video.duration` で位置を計算し直すため、ストリーミング再生ではエンコードが進むたびにマーカーが動く。`VirtualTimeline` が `options.highlight` を取り上げて自分で描く。時刻表示・シークバーも同じく `VirtualTimeline` が独占し、DPlayer の `initVideo()` 後に描画 listener を再接続して標準描画より後へ固定する。**CM チャプターの連続区間はシークバーに赤い帯で表示**し、手動シークで CM の外へ戻ったときは消費済み状態を解除して再進入時の自動スキップを許可する。**MPEG-TS はチャプターを埋め込めない**ので、ffprobe が 0 件のときは動画の横の `<動画ファイル名>.chapter.txt` (simple chapter format) を読む (`ChapterFileUtil`)。Amatsukaze の tsreplace 出力 (`*.hevc.ts`) はこの経路になる
- **rigaya 系 (QSVEncC / NVEncC / VCEEncC) の cmd には `--repeat-headers` を必ず付ける**。既定では VPS/SPS/PPS をストリーム先頭にしか出さないため、後段 ffmpeg が `-c:v copy` で mp4 (fMP4) へ remux するときに extradata を作れず `Could not write header (incorrect codec parameters ?)` で**1 フレームも書けない**。in-memory HLS はセグメントを 1 本も作れず、クライアントは有効化を待ち続けて **video 要素すら作られない** (本番のライブ HLS がこの状態だった)。実測 (QSVEncC 8.16): 無しだと ffprobe で `Video: hevc, none` (解像度・pix_fmt 不明) / fMP4 出力 exit=-22・0 byte、付けると `hevc (Main), yuv420p, 1920x1080, 29.97fps` と読めて 646 frames・7.7MB を出力。**mpegts 出力 (m2ts / m2tsll) は `-c:v copy` がそのまま通るため症状が出ず、HLS と MP4 だけが壊れる**
- **HEVC を配信するなら fMP4 + `hvc1` タグが必須**: iOS / Safari は MPEG-TS セグメントの HEVC を再生できず、`hev1` タグでも映像が出ない。rigaya 系 (QSVEncC 等) はエンコーダ側でタグを指定できないため、後段 ffmpeg の `-c:v copy -tag:v hvc1` で付ける。プロファイルは Main・8bit 4:2:0 に固定する
- **rigaya 系エンコーダ (QSVEncC / NVEncC / VCEEncC) で録画ファイルを直接読む cmd (`--seek %SS% -i %INPUT%`) には `--avsync forcecfr --fps 30000/1001` が必須**。rigaya 系はファイル先頭付近のタイムスタンプからフレームレートを推定するが、録画 TS (特に tsreplace 出力) は先頭が不揃いなため推定を外し (実測: 59.94fps を 31.75fps と誤検出)、映像だけが遅れて音ズレする (60 秒で 7.2 秒)。`forcecfr` が入力 PTS どおりの CFR に揃え、`--fps` が出力レートを固定して LL-HLS のパート長を一定に保つ。パイプ入力 (ライブ・録画中の TS) は放送 TS がそのまま流れるので対象外 (`EncodePresets.FILE_INPUT_SYNC_OPTIONS`)
- エンコード cmd に `|` を含むとシェル経由で実行される (tsreadex 前処理用)。`%TSREADEX%` は config の `tsreadex` で置換。**シェル経由の cmd へパスを埋め込むときは必ず `ProcessUtil.replaceShellPlaceholder()` を通す** — 録画ファイル名には空白・括弧が普通に入るため、素の文字列置換だとシェルがそこでコマンドを分割し、エンコーダが起動直後に落ちる (画面には「再生が始まらない」としか出ない)
- **データ放送の WebSocket は socket.io と同じサーバの `upgrade` イベントに `noServer: true` で相乗りする**。パスが `<subDirectory>/api/dataBroadcasting/ws` と一致しない socket には絶対に触れない (触ると socket.io のハンドシェイクが壊れる)

分割録画は計測済みメディア時間軸と独立断片へのシークに対応する。Service参照を付与前にローカルSQLiteへ永続記録し、未解放参照をOperator再起動後も録画ID単位または全体保留する。削除・移動・休止と対象の起動復帰を抑止する。安全な解除と全子孫終了管理は未実装。
