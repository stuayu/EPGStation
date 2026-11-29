# CLAUDE.md

EPGStation (stuayu フォーク) — 日本の DTV 録画管理ソフトウェア。**Windows 完全対応**と**県外地上波 (NW1〜NW40)** がフォークの主眼。

## ドキュメント

自動読み込み (アーキテクチャと注意点の本体):

@doc/PROJECT_OVERVIEW.md

タスクが該当するときだけ Read で読む (一覧は `doc/README.md`):

| ドキュメント | 読むとき |
| --- | --- |
| `doc/changelog-fork.md` | **ある実装がなぜそうなっているか**を調べるとき。変更ログ (372KB)。**通読しない**。先頭の索引で項目名を探し、その文字列で grep して該当箇所だけ読む |
| `doc/architecture.md` | 全体像を図で掴みたいとき (受信環境・プロセス構成・録画の流れ・配信経路・EPG 追従) |
| `doc/streaming-refresh.md` | ライブ/録画配信・エンコード・プレイヤー UI を触るとき |
| `doc/conf-manual.md` | 設定項目を追加・変更するとき |
| `api.yml` | API を追加・変更するとき (OpenAPI 定義の正) |
| `doc/webapi.md` | API の挙動を確認するとき |
| `doc/testing.md` | テストの方針を確認するとき |
| `doc/windows-setup.md` / `doc/linux-setup.md` | 環境構築の質問に答えるとき |

## 決まった作業には Skill を使う

`.claude/skills/` に手順書がある。**該当する作業では必ず使う** (手順の抜けがそのまま不具合になる領域を選んである)。

| Skill | 使うとき |
| --- | --- |
| `add-api-endpoint` | WebAPI エンドポイントの追加・変更 |
| `add-client-page` | Web UI のページ・コンポーネント追加 |
| `add-config-option` | `config.yml` の設定項目追加 |
| `db-migration` | DB スキーマ変更 |
| `write-tests` | テスト追加 |
| `debug-playback` | ライブ・録画の再生不具合 (止まる・シークで固まる・字幕や音声が出ない) の切り分け |
| `deploy-production` | 変更を本番サーバ (Windows) へ反映して実機で確認する |
| `delegate-to-codex` | 実装を Codex CLI へ委譲し、返ってきた報告を検証する |
| `handle-github-issue` | stuayu/EPGStation の Issue を調査・修正して報告する |
| `sweep-similar-bugs` | 不具合を直したあと、同じ型の不具合が他に無いか洗い出す |

## ドキュメント更新ルール (必須)

コードを追加・修正したら、**同じ作業の中で関連ドキュメントも更新する**。実装完了 = ドキュメント更新完了。

- 機能追加・挙動変更 → `doc/changelog-fork.md`。アーキテクチャ・注意点が変わるなら `doc/PROJECT_OVERVIEW.md` も
- API → `api.yml` + `api.d.ts` (`doc/webapi.md` は Swagger UI 参照方式のため通常不要)
- 設定項目 → `doc/conf-manual.md` + `config/config.yml.template` + `config/config-win.yml.template`
- ストリーミング → `doc/streaming-refresh.md`
- セットアップ手順 → `doc/windows-setup.md` / `doc/linux-setup.md`
- 更新不要と判断した場合は、最終報告でその理由を書く

## 作業の既定ルール

**個別タスクで毎回書かなくてよいように、ここに常設する。** タスク側の指示がここと矛盾する場合はタスク側を優先する。

### 承認なしで進めてよいこと

- **修正 → ビルド → テスト → 再修正のループ**。途中で伺いを立てず、通るまで進める
- `npm run compile` / `npm test` / `npm run lint` / `cd client && npm run build` の実行
- 調査用の使い捨てスクリプトを**リポジトリ外の作業ディレクトリ**へ置いて実行する
- 既存テストの期待値の更新 (実装を正とする根拠を報告に書くこと)

### 触ってはいけないもの

- **`config/config.yml`** — 利用者所有の実環境設定 (git 管理外)。テンプレート (`config/*.yml.template`) は可
- **`git commit` / `git push`** — 指示役が行う。作業ツリーは変更したまま残す
- **動作中のサーバの起動・停止** (既定 port 8888) — 実機検証は指示役が行う
- **GitHub の Issue / PR へのコメント・close** — 指示役が行う
- `data/` 配下の実データ、`logs/`、`recorded/` の実録画ファイル

### 完了条件 (ここまでやって「完了」)

**最初の実装で止めない。** 次がすべて揃って完了とする。

1. `npm run compile` が通る
2. `npm test` が通る (UT + ITA)
3. **`npm run lint` が通る** — `npm run build` は eslint を含むため、これを飛ばすと本番ビルドが失敗する。`compile` と `test` は lint を通らないので別に実行する
4. `cd client && npm run build` が通る (クライアントを触った場合)
5. 変更に対応するテストを追加・更新した
6. 関連ドキュメントを更新した (上の「ドキュメント更新ルール」)

### 報告に必ず書くこと

- **「直った」と書くときは、何を測ってそう言えるのかを書く**。単体テストが通ったことは「利用者の症状が直った」根拠にならない
- 実測値は数値で書く (件数・秒・倍速・バイト数など)。**修正前後の両方**を出す
- 検証していない部分は「未検証」と明示する
- 指示役が実機で確認するためのコマンドを、そのまま貼れる形で書く

### 実機での測り方

配信・再生の不具合は `tools/playback-harness/` のシナリオで測れる (`node tools/playback-harness/run.js --help`)。
新しい測り方を作ったら、書き捨てずにここへシナリオとして足す。

## エージェント運用 (指示役 = Fable / Opus)

最上位モデルはオーケストレータとして動き、実作業はサブエージェントへ委譲する (自分で大量のコードを読み書きしない)。

- Sonnet: コード調査、実装計画、実装、リファクタリング、バグ修正
- Haiku: 単純な列挙・検索、ログ確認、機械的な置換
- 独立したタスクは並列で起動する。委譲時は「対象ディレクトリ」「読み取り専用か編集可か」「報告フォーマット (日本語 + 相対パス)」を明示する
- **同じファイル群を触るタスクを並列で走らせない** (後発が先発の変更を巻き戻す)
- 報告は鵜呑みにせず、**重要な結論は指示役が実機で測って確かめてから統合する**

## コマンド

```bash
npm run all-install    # 依存インストール (サーバ + client)
npm run build          # フルビルド (Windows は build-win)
npm run typecheck      # 出力せずサーバの型チェック
npm run compile        # サーバをコンパイル
npm run build-server   # dist を消去してコンパイル
npm run build-client   # クライアントの型チェック + ビルド
npm run lint           # ESLint 検査のみ
npm run lint:fix       # ESLint の自動修正
npm run format:check   # Prettier 検査のみ
npm run format         # Prettier で整形
cd client && npm run build   # クライアントの型チェック + ビルド (vue-tsc)

npm test               # ut + ita (コミット前に必ず通す)
npm run test:ut        # 単体 (行カバレッジ 80% 未満で失敗)
npm run test:ita       # 結合 A (実 sqlite でのマイグレーション等)
npm run test:itb       # 結合 B (ローカル HTTP スタブサーバを使う通信系)
npm run test:ci        # ut + ita + itb
```

- 新規モジュールを追加したらテストも追加する (`test:ut` にカバレッジゲートがある)
- テストは `dist/` を `require()` する。**DI クラスをコンストラクタ引数の位置指定で組み立てているテストがある**ため、依存を足すときは引数を末尾に追加し、該当テストのスタブも直す
- クライアントに lint は無い。型チェックは `cd client && npm run build`
- `npm run build-server` は dist を消去してコンパイルする。lint / format は含まない。型チェックだけなら `npm run typecheck`

## コーディング規約

- DI 対象は `IXxx.ts` (インターフェース) + `Xxx.ts` (`@injectable()`) のペア。文字列トークンで bind し、**`src/model/ModelContainerSetter.ts` (クライアントは `client/src/model/ModelContainerSetter.ts`) への登録が必須**
- クラス名 = ファイル名。役割サフィックス (`~ManageModel` / `~DB` / `~ApiModel` / `~State` / `~Util`) を踏襲
- public メソッドに JSDoc 風の日本語コメント (`@param` / `@return`)
- 定数はクラス直後の同名 `namespace` に置く (`export default class` は namespace マージ不可なので `private static readonly`)
- コミットメッセージは日本語。`Fix:` / `Add:` / `Update:` プレフィックス

## 踏むと壊れるところ

- `pipe` の既定 `end:true` は上流 EOF で録画ファイルまで閉じる
- `TailStream` は無成長を `shouldKeepWaiting` で判定する (録画中に 1 秒で閉じない)
- 録画ファイルは 188 byte 格子を崩さない (途中までのパケットを書かない)

詳細と背景は `doc/PROJECT_OVERVIEW.md` と `doc/changelog-fork.md` にある。ここは「知らずに触ると壊す」ものだけ。

### 環境・ビルド

- **実機テストサーバ (`fuku-epgs.stuayu.com` など) へのブラウザ自動操作は `tools/test-server-guard/proxy.mjs` 経由にする**。ボタン名の除外リストでは書き込み (シリーズの割り当て・削除・メタデータ再取得) を防げなかった。GET 以外を 405 で遮断し、操作前に読み取りのスナップショットを取る
- **ネイティブの再読み込みで `wantsPlayback` を無条件に true にしない / `autoplay: true` を直書きしない**。一時停止中のリロードで再生が始まる (`NativeReloadIntentUtil`)。操作バーの自動非表示タイマーの所有者は `NativeVideo` だけ
- **`PUT` / 一括の保守ジョブは `SeriesMaintenanceLock` を通す** (バックフィル・コメント修復・自動修復・品質検査)。実行中判定と `running = true` の間に `await` を挟むと二重起動する
- **シリーズ話数の一時キー (`episodeGroupKey` 等) を DB の `episodeId` / `broadcastId` にしない**。外部録画 (`ExternalDlna`) の `VideoParam` に通常録画の ID を持たせない

- ルートの apiDoc (inline) が OpenAPI として不正だと express-openapi の初期化が途中で止まり、既存 API まで 404 になる。`$ref` の横に他のキーを置かない。検証テストを通す
- **Windows 対応が最優先**。パスは `path.join`、Mirakurun の named pipe 対応を壊さない。CI は 3 OS × Node 24
- `mirakurun` 依存は `stuayu/Mirakurun` の**タグで固定**する (現在の値は `package.json` を見る)。ブランチ参照は lockfile が壊れて CI が落ちるため禁止
- `git+https` は npm の `allow-git` 制限対象。リポジトリの `.npmrc` に `allow-git=all` がある (無い環境は `NPM_CONFIG_ALLOW_GIT=all`)

### 設定・DB

- 設定項目の定義元は `src/model/config/ConfigSchema.ts` の 1 箇所。追加したら**両テンプレート**を更新する (`test/ut/config-schema-template-sync.test.js` が記載漏れを検知)
- `ormconfig.js` は `Configuration.ts` と別実装で config.yml を読む。読み方を変えるなら両方直す
- DB は sqlite / mysql のみ。マイグレーションは `npm run orm-gen --db=<mysql|sqlite> --name=<Name>` で**両方**生成する
- **番組表の全件更新は「残した過去番組」との主キー衝突に注意**。`epgRetentionTime` で過去番組を残す設定だと Mirakurun が返し続ける終了直後の番組と id が衝突する。`ProgramDB.insert()` が挿入前に 「終了済み (`endAt < now`) で再取得された番組」の id を消している
- **機能フラグ (`featureFlags`) は opt-out**。未指定 = 有効 (`!== false` 判定)。テストで無効を表すときは該当キーに `false` を明示する
- 秘密情報の暗号化鍵は `data/key/secret.key` に自動生成 (config の `secretKey` は廃止。パスは `EPGSTATION_SECRET_KEY_FILE` で上書き可)

### サーバ

- `ChannelType` に `NW1`〜`NW40` (県外地上波) と `BS4K` / `CS4K` がある。GR/BS/CS/SKY だけを前提にしない
- チューナーの `types` と予約の `channelType` を文字列で直接比較しない。recisdb-proxy などは NWn を `GR` として報告する (`isTunerCompatibleWithChannelType` を通す)
- `req.query` は express-openapi がスキーマに従い数値へ型変換する。`mode` 等を文字列前提で扱わない
- エンコード cmd に `|` を含むとシェル経由で実行される (tsreadex 前処理用)。`%TSREADEX%` は config の `tsreadex` で置換。**シェル経由の cmd へパスを埋め込むときは `ProcessUtil.replaceShellPlaceholder()` を通す** (録画ファイル名の空白・括弧でコマンドが分割され、配信プロセスが黙って落ちる)
- **エンコードの成否は終了コードだけで判断しない**。外部エンコーダはディスクフルでも終了コード 0 で終わることがあるため、`EncoderModel` が出力サイズ (1MiB 未満は失敗) も見る。元ファイル削除 (`removeOriginal`) はこの判定に依存している
- 録画の stream を destroy するときは必ず `closeStream` / `markClose` で理由を付ける (`push(null)` で正常終了に見せかけない)
- **HW 自動検出は ffmpeg `-encoders` の一覧だけで決めない**。codec ごとに1フレーム試し変換し、成功した encoder のみ使う。HDR→SDR は `%TONEMAP%` を `%DEINTERLACE%` と同じ配信開始時に解決し、zscale / tonemap 不在なら省略する
- **ライブ HLS / M2TS-LL の自動生成 cmd に `-fflags nobuffer` を付けない**。実時間の 4K HEVC / 1080i MPEG-2 計測で起動時 frame 欠落と初出力遅延が増えた。Mirakurun 入力は実時間なので HLS に `-re` も重ねない
- **直接配信ルートは `streamApiModel.keep()` を配信中に呼び続ける**。`result.stream.pipe(res)` だけでは `StreamBaseModel` の 15 秒タイマーでライブ Original 等が切れる。録画 API の `profile=auto` は `mode` から解決されるため、ルート側で config の配列を再解決しない

### クライアント (Vue 3 + vue-facing-decorator)

- **Service Worker は build 時生成**。`client/vite.config.ts` が Vite 出力 (`index.html`、ハッシュ付き assets、`public/` 固定資産) の一覧を `client/serviceWorker.template.js` へ注入する。navigation は network-first + app cache の `index.html` fallback、静的資産は cache-first。`/api/**`、`/streamfiles/**`、`/socket.io/**`、データ放送/SNS WebSocket、サムネイル API は `client/serviceWorkerUtil.js` の判定で必ず passthrough。app cache 更新時も `epgstation-offline-videos` は削除しない。`subDirectory` の SW scope 起点で URL を解決するため、絶対 `/assets` を追加しない
- **mpegts.js は TS VOD のキーフレーム index が無いと先読み範囲外へ seek できない**。オフライン original-hevc は Service Worker の `original.ts?offset=<byte>` で offset 後を独立ファイルとして返し、同じ DPlayer 上の mpegts.js を再生成する
- **クライアントから import される `src/util/**` のモジュール最上位で Node API (`Buffer` 等) を評価しない**。ブラウザ bundle の import 時点で例外になり、Web UI 全体が真っ白になる。Node API はサーバー側の関数呼び出し時だけ評価する
- **配信選択ダイアログは mode 番号から profile を逆引きしない**。auto / original-hevc / 1080p が同じ mode を持つため、選択中 profile id がその container の mode を持つときだけ id を URL へ渡す (`PlaybackProfileSelectUtil.ts`)。視聴 URL に profile があるときは `isRecordedWatchModeValid` で config の mode 一覧を検査しない
- **オフライン起動**。`main.ts` は最後に取得した config を localStorage から復元し、config/API が失敗してもアプリを mount する。ブラウザがオフライン、または config 取得失敗かつ保存動画がある場合は `/offline-videos` へ遷移し、`AppContent` は socket.io/status polling と接続エラー snackbar を起動しない。保存動画は Cache Storage/IndexedDB に依存するため、オフライン一覧以外の API 画面をオンライン相当には扱わない

- **クラスフィールドに書いたコールバックの `this` は Vue インスタンスではない**。フィールドの初期値は data 用の一時インスタンスから集められ、**メソッドだけが Vue インスタンスへ束縛される**。`private xxxCallback = ((): void => { ... }).bind(this)` の中から `this.watchParam` のようなデータを読むと初期値しか見えず、条件判定が黙って壊れる。さらに **`this.xxxState` も Vue のリアクティブなプロキシではなくなる**ため、そこで state を書き換えても再描画がトリガされない (データは新しいのに画面が古いまま = 再読み込みするまで反映されない)。**フィールドのコールバックからメソッドを呼ぶだけでも直らない** (呼ばれたメソッドの `this` も一時インスタンスのまま)。socket.io などのコールバックは**フィールドを挟まず、メソッドをそのまま渡す** (`onUpdateState(this.onUpdateStatus)`)
- **SNS など外部サーバーの画像を出すときは Referer を送らない**。Misskey のメディアサーバー (`media.misskeyusercontent.jp` 等) は Referer 付きをホットリンクとみなして 403 を返す。**個々の `<img>` / `v-img` に `referrerpolicy="no-referrer"` を付けるだけでは直らない** — ブラウザは `src` が入った時点でリクエストを始めるので、後から属性が付いても間に合わない (`v-img` は内部で `img` を作るためテンプレートの記述順でも制御できない)。`client/index.html` の `<meta name="referrer" content="no-referrer" />` がページ全体の既定として効いているので、**これを外すと SNS の絵文字・アバター・添付画像が一斉に表示されなくなる**。DOM を後から見ると属性は付いて見えるため、確認は `naturalWidth > 0` で行うこと
- **番組表 (`Guide.vue`) のセルは手組み DOM**。データを取り直したら `GuideState.createProgramDoms()` と `Guide.renderProgramDoms()` の**両方**を呼ぶ (後者を呼ばないと画面が古いまま。可視判定の `updateVisible()` もその末尾で走る)
- **`@Component` の付いていない基底クラス (`BaseVideo` 等) に `@Prop` / `@Watch` を付けない**。vue-tsc も `npm run build` も通るが、実行時に `Class should be decorated by Component or ComponentBase` で例外になり、**その基底を継承する全画面 (視聴画面すべて) が真っ白になる**。基底クラスには装飾なしで宣言だけ置き、`@Prop` は各サブクラスで付ける (`selectablePlaybackContainers` / `programName` が例)。client を触ったらビルドだけで済ませず、実ブラウザで該当画面が描画されることを確認する
- **`BaseVideo` の `mounted()` / `created()` に処理を足しても動かないことがある**。映像コンポーネントの大半は `mounted()` を上書きして `super.mounted()` を呼ばない (実測: 呼ぶのは LiveMpegTsVideo だけ)。基底で必ず必要な初期化は `createPlayer()` など全経路が通る処理か、使う直前の遅延初期化に置く (弾幕のミュート設定がこれで一度も読まれていなかった)
- **Vue のデータ (リアクティブな Proxy) に `structuredClone()` を使わない**。`DataCloneError` で例外になり、その画面ごと描画されない。JSON で表せる値なら `JSON.parse(JSON.stringify(x))`、そうでなければ `toRaw()` してから複製する
- **`DataBroadcastingManager` は `markRaw()` で包む**。BMLBrowser 内部の JS-Interpreter が Vue のプロキシに包まれると壊れる
- **DPlayer インスタンスも `markRaw()` で包む** (`BaseVideo.createPlayer()`)。`DPlayer.play()` の mutex 処理は `this !== instances[i]` で他インスタンスを止めるが、リアクティブプロキシ経由で呼ぶと `this` (プロキシ) と配列内の生インスタンスが別オブジェクトになるため判定が成立し、**再生した瞬間に自分自身を pause する**。再生ボタン・ホットキー・シーク後の再開が軒並み効かなくなる
- **MPEG-2 Original の画質切替は世代 + DPlayer identity で隔離する**。切替前に開始した URL 解決、`play()`、旧 video のイベントが切替後のプレイヤーへ作用すると、古いエラー・停止・再生拒否で新しい映像を壊す。録画 Safari は mpeg2toh264 の MediaSource を `main` に置き、同期位置は有限・非負だけを `video.currentTime` へ渡す。録画 Range は `req.aborted` / `req.close` / `res.close` で ReadStream を `destroy()` し、範囲外は `416` + `Content-Range: bytes */<size>` にする
- **ストリーミング再生のシークバーは `VirtualTimeline` が全部描く**。`video.duration` は「エンコード済みの長さ」でしかないため、DPlayer 標準の表示 (再生位置・バッファ・時刻・チャプターマーカー) をそのまま使うとエンコードの進行に合わせて表示がずれる。シークバー上に何かを足すときは `VirtualTimeline` 側で動画全体の長さを分母にして描くこと

### モバイルアプリ (`mobile/`, Capacitor)

設計は `doc/mobile/design.md`、進捗は `doc/mobile/progress.md`。

- **Web UI はアプリ内ローカルゲートウェイ (`127.0.0.1`) から同一オリジンで配信される**。認証・接続先・subDirectory はゲートウェイが吸収するので、**Web UI 側に「アプリなら別 URL」という分岐を足さない** (相対 URL `./api` / `location.origin` のままで動く)
- **Android の bridge (`super.load()`) は `BridgeActivity.load()` の中で同期的に作る**。非同期コールバック内で作ると `registerForActivityResult` が RESUMED 後になり起動直後にクラッシュする
- **ゲートウェイ secret Cookie は WebView 作成後に `setCookie` する**。前に入れると `getCookie()` では見えるのに要求に付かず全要求が 403 になる
- 上流の `Set-Cookie` は WebView へ渡さずネイティブの jar に入れる。別 origin へのリダイレクトはゲートウェイ内で追従しない (外部ページが Bridge 付き origin で動くため)
- **iOS ゲートウェイ (URLSession) は `Accept-Encoding` を上流へ転送せず、応答の `Content-Encoding` を落とす**。URLSession は本文を必ず展開するため、ヘッダーが残ると WKWebView が `-1015` で全 API を失敗させる (小さい応答は圧縮されず curl では再現しない)。Android (OkHttp) は自分で付けた場合しか展開しないので逆に転送してよい
- iOS の Web UI は safe area を扱わないので `capacitor.config.ts` の `ios.contentInset: 'always'` で収める。ネイティブのナビゲーションバーを重ねない (Web UI のメニューが隠れる)
- **WebView の描画プロセス (renderer) が落ちてもアプリを落とさない**: Android は `onRenderProcessGone` で true を返して `recreate()` (ゲートウェイは同じポートで引き継ぐ)、iOS は `webViewWebContentProcessDidTerminate` で開き直す。処理しないとアプリごと終了する (耐久試験で実測)。Web 経路の MPEG-2 (mpeg2toh264) 再生は renderer が 700MB 前後を使う
- Kotlin は `./gradlew spotlessApply` (ktfmt) で整形する。Swift は `xcrun swift-format format -i --recursive`

### スマホ・タブレット対応

**Web UI はスマホからも常用される**。狭い画面で要素が画面外へ出ると、そこが操作不能になる (Issue #16)。

- **端末幅の判定は `this.$vuetify.display.smAndDown`** (600px 未満)。`UaUtil.isMobile()` は UA 判定なので、端末の向きや分割表示では当てにならない。レイアウトの出し分けは必ず display 側を使う
- **`v-dialog` はビューポート幅に丸められるが、`v-menu` は丸められない**。`v-menu` の中に `width="420"` のような固定幅を置くと狭い端末で横にはみ出す。共通クラス **`.menu-card`** (`client/src/App.vue` に定義) を付ける — 希望幅は保ったまま `max-width: calc(100vw - 32px)` で縮む
- **`.menu-card` を付けたうえで `v-card` に `max-width` を直書きしない**。`v-card` の `max-width` prop は Vuetify がインラインスタイルとして書き込むため `.menu-card` の `max-width: calc(100vw - 32px)` より必ず強くなり、狭端末で縮まなくなる。希望幅は CSS クラス側の `width` で持たせる (`width` と `max-width` は別プロパティなので競合しない)。**`v-menu` の中身は `document.body` 直下へテレポートされるため、その幅指定クラスはコンポーネントのルートセレクタにネストさせず top-level に定義する**
- **縦も溢れる**。`v-menu` の overlay には `max-height` が付くが `overflow-y: visible` なので、中身が超えると画面外へ出たままスクロールもできない。`.menu-card` は flex column にしてあるので、**スクロールさせたい本文に `.menu-card-body` を付ける** (区切り線とアクション行は縮まず残る)。**`v-card` は先頭に `.v-card__loader` を挿むため「最初の子要素」では本文を指せない**
- **タイトルバーのタイトルには `.app-bar-title` を付ける**。Vuetify の `.v-toolbar-title` は `flex: 1 1` (basis 0) なので、後ろの `v-spacer` と余白を**等分**してしまい、右にアイコンが 1 つしか無くても画面の半分ほどで ellipsis される (狭い端末で「番組表 08/...」と日付が読めなくなる)。共通クラス `.app-bar-title` (`client/src/App.vue`、`flex: 0 1 auto`) が必要幅を先に確保する
- **横並びの入力は狭い端末で潰れる**。Vuetify の `.v-input` は既定が `flex: 1 1 auto` なので、`d-flex` に 2 つ並べるとラベルや選択値が読めない幅まで縮む。折り返してほしいものは `flex: 1 1 <基準幅>` + `flex-wrap`、縮ませたくないものは `flex: 0 0 auto` を与える。説明 + スイッチの行は説明側の div に `flex: 1 1 auto; min-width: 0` を付けないとスイッチが画面外へ出る
- **`v-date-picker` は固定幅 328px**。`v-menu` / 幅の狭い `v-dialog` に入れるときは `width: 100%` にする (しないと土曜の列が画面外に出て選べない)
- **`v-list-item-title` / `v-card-title` は nowrap + ellipsis**。設定項目名やカードの作品名として使うなら `white-space: normal` (必要なら `-webkit-line-clamp` で行数を制限) を当てる
- **入力欄のラベルに説明を書かない**。「タグ (子孫タグも含めて絞り込み)」のような長いラベルは省略されて読めなくなる。ラベルは短くし、説明は `hint` + `persistent-hint` へ
- **タイトルバーにアイコンを 3 つ以上置かない**。`TitleBar` の menu スロットにアイコンが 3 つ並ぶと 375px でもタイトルが省略される。狭い端末 (`$vuetify.display.smAndDown`) ではケバブメニューへ畳む (`SeriesDetail.vue` が例)
- **`v-pagination` は折り返さない**。`total-visible` が大きいまま `show-first-last-page` を付けると狭い端末で前後ページのボタンが画面外に出る。`$vuetify.display.smAndDown` で表示数を減らす (`SeriesPending.vue` が例)。共通の `Pagination.vue` は 500px 以下で `MobilePagination` に切り替わるので、そちらを使えるならそれで良い
- **一覧の表は列を落とす**。`RecordedTableItems.vue` / `ReservesTableItems.vue` / `RuleTableItems.vue` が `isMobile` で放送局・内容の列を隠し、代わりにタイトル下へ小さく出している。列を足すときも同じ出し分けを踏襲する
- **背の高いダイアログは `:fullscreen="isMobile === true"`** (`SeriesAnalyzeDialog.vue` が例)
- **視聴画面のレイアウトは幅ではなく向きで切り替える**。縦積みにするのは縦持ち (`orientation: portrait`) の 1024px 以下だけで、**横持ちは左右分割のまま**にする (横持ちで縦積みにすると映像だけで画面が埋まり、パネルの高さが 0 になってタブごと画面外へ出る)。狭い縦持ち (720px 以下) では左のアイコンナビ (`WatchSideBar`) とパネル見出しを畳み、`.main` / `.video-area` を `flex: 0 0 auto` にして余りをパネルへ渡す (`flex: 1 1 auto` のままだとタブの中身次第で映像が伸縮する)。画面全体スクロールにはせず、パネル本文の中だけをスクロールさせる
- **映像を小さくするときは幅ではなく枠の高さを下げる**。16:9 を保ったまま幅を詰めると 320px 端末で映像が 240px ほどになり、**DPlayer のコントロールが重なって押せなくなる**。幅は保ったまま `height` を与えて `::before` の 16:9 を無効にし、映像は枠の中で letterbox させる (`WatchLayout` の `.video-area.is-compact`)
- **`.top > :first-child` のような位置指定でレイアウトを組まない**。視聴画面の上部バーは `:first-child` を伸ばしていたため、戻るボタンを先頭へ足した時点で伸びる相手が入れ替わり、バーが横へ伸びて右のボタンが画面外へ出た。伸ばす相手はクラス名で名指しする。加えて **`WatchTopBar` のような「伸縮する側」に `flex-shrink: 0` を付けない** (親から `min-width: 0` を当てても縮まない)
- **データ放送の検証は Chromium で行う**。WebKit では mpegts.js が動かず BML が起動しないため、リモコンを含む実際のレイアウトを確認できない。`chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })` を使い、**このサーバの Mirakurun で実際に受信できる放送局**を選ぶ (受信できない局はストリーム API が 500 を返し、映像もリモコンも出ない)
- **確認は実測でやる**。`playwright` の WebKit (iOS Safari と同じエンジン) を `devices['iPhone SE']` (320x568) / `devices['iPhone 14 Pro']` (393x660) / `devices['iPad Mini']` で開き、**操作対象のボタンが `boundingBox()` でビューポート内に収まるか**と**実際に `click()` できるか**を見る。見た目のスクリーンショットだけでは「画面外だが描画はされている」を見逃す

### ストリーミング・データ放送

- **HEVC Original のオフライン保存で元 TS を使うのは macOS Safari だけ**。iOS/iPadOS の MSE は 10bit HEVC 60fps を実時間デコードできず (60fps 区間でコマ送り)、Chrome (Android / PC) は放送音声の壊れた AAC フレームで `PIPELINE_ERROR_DECODE` になり数十秒で止まる。それ以外は `format=fmp4` (音声 AAC 再エンコード) で保存する (`resolveOfflineSaveFormat()`)
配信周りを触る前に `doc/streaming-refresh.md` を読む。

- **HLS は 2 モード**。cmd に `%streamFileDir%` が無ければ in-memory 配信 (ディスク書き込みなし)、あれば従来の TS セグメント方式。ライブ・録画済みとも同じ判定で、`encodePresets` が生成する HLS プリセットはどちらも in-memory。どちらのモードも ARIB 字幕対応。in-memory HLS は最初の init / セグメントが15秒来ない場合に、既存の破棄動作を変えず warn ログを出す
- **tsreplace の HEVC TS は `video_file.type=encoded` で登録される**。字幕を `videoFileType === 'ts'` の枝へ追加してはいけない。`SourceAnalyzer` の `transport === 'mpegts'` で判定し、encoded TS の in-memory HLS / iOS・iPadOS の Offline `original-hevc` fMP4 は別 ffmpeg reader (`-ss -i -map 0:s:0?`) で ARIB 字幕を読み、主映像の実シーク開始PTSへ合わせて `emsg` 化する。VBR の `bitRate * playPosition / 8` は字幕readerの位置計算へ使わない。
- **ライブ HLS の手書き probe 設定**: rigaya 系エンコーダの `--input-analyze` / `--input-probesize` と ffmpeg の `-analyzeduration` / `-probesize` は小さくする。probe が終わるまでエンコーダは出力を始めないため、長いと最初のセグメントが間に合わずストリームが破棄されることがある。**ただしセグメント 0 のまま破棄される事象は probe 設定以外でも起きる** (実測: probe を 1 秒 / 2MB へ縮めても解消しない環境があった)。そのときは `in-memory HLS 初回出力待ち警告` を手掛かりに、cmd を手で実行して各段が出力しているかを確かめる
- **再生停滞時の自動画質 fallback は `VideoContainer` で共通監視する**。「おまかせ」時だけ `waiting`、`currentTime`、`buffered` の実測から回線不足を判定し、fallbackChain を 1 段下げる。明示画質・シーク/切替直後・非表示タブ中は変更しない。判定本体は `src/util/PlaybackStallDetector.ts` の純粋関数で、fallback 後は 60 秒冷却する。**映像の固まり** (バッファはあるのに `currentTime` が進まない `buffered-freeze` / 音声は進むのに表示・復号フレームが増えない `video-frozen`) は `classifyPlaybackFreeze()` で別に分類し、手動画質でも**現在の画質のまま**作り直して復旧する (`BaseVideo.reloadCurrentQuality()`、画質は変えない)。判定と手順は `doc/streaming-refresh.md` を参照
- **録画 HLS の ready 判定は 1 セグメント、ライブは 2 セグメント**。録画クライアントの有効化確認は初回即時 + 200ms 間隔、タイムアウト総時間は変更しない
- **録画済み HLS はエンコードを再生位置の近くに留める**。エンコードは実時間の数倍速なので、放置すると再生位置との差が際限なく開く。`RecordedStreamBaseModel` が先行量 (`HLSMemoryStoreModel.getAheadSegmentNum()`) を見て、150 セグメント (`MAX_AHEAD_SEGMENT_NUM`) を超えたらエンコーダの stdout の読み出しを止める。保持側 (`HLSMemoryStoreModel`) は「最新から一定件数」ではなく**再生位置 (`lastServedSeq`) から遡って約 120 秒分** (`RECORDED_KEEP_BEHIND_SEGMENT_NUM`) を基準に古いセグメントを破棄する — Safari のネイティブ HLS は再生位置から約 50〜60 秒先まで取得・バッファするため、「最新から件数」で保持窓を決めると先行しすぎたぶん窓の先頭が再生位置を追い越し、hls.js / ネイティブ HLS がライブエッジへ強制シークして再生位置が飛ぶ (実測: 数分再生すると発生)。**エンコードの抑制は完全には止めない** — 止めるとプレイリストの更新も止まり、ブロッキング要求の応答が変わるまで次を取りに来ないプレイヤー (iOS Safari 等) が飢えて先行量も減らず、再生が止まったまま戻らなくなる。抑制は超過量に比例した停止 ((先行量 - 150) × 100ms、上限 5 秒 = `pauseTime`) で行い必ず再開する。**再開判定のループ上限は固定の 5 秒ではなく `pauseTime` を使う** — 固定 5 秒にすると、超過がわずかで `pauseTime` が短く計算された場合でも常に 5 秒まで停止が引き延ばされる (先行量は視聴の実時間経過でしか減らないため)。**粗い ON/OFF にもしない** (再開時にバーストして再生がとびとびになる)。**エンコーダの正常終了 (exit code 0) はストリームを止めない** — 録画のエンコードは再生が終わるより先に必ず終わるため、終了をそのまま停止に結び付けるとまだ再生していない末尾セグメントを失う。`HLSMemoryStoreModel.markEnded()` でプレイリストへ `#EXT-X-ENDLIST` を付けるだけに留め、実際の停止はクライアント切断や keep タイマー切れに任せる (異常終了は従来どおり即座に停止する)
- **in-memory HLS は LL-HLS (`#EXT-X-PART`)**。パート = fMP4 フラグメント = GOP。`emsg` (字幕) は**セグメントではなくパート先頭**に置く (パートが単独配信されるため)。`HLSMemoryStoreModel.delete()` は待機中の要求を必ず解決する (しないとレスポンスが返らない)
- **LL-HLS にするのはライブの単一音声だけ**。録画済み配信と、主音声・副音声を同時に配る複数音声レンディションでは `#EXT-X-PART` / `#EXT-X-PRELOAD-HINT` を出さない — Safari のネイティブ HLS が「再生位置のセグメント + ライブ端のパート」を同時に取りに行き、録画では `lastServedSeq` が端へ跳んでエンコード抑制が無効化され (9.8 分の録画を 28 秒でエンコード)、複数音声では音声レンディションを先頭セグメントまでしか取得せず再生が 0.45 秒で止まる
- **複数音声 HLS のマスタープレイリストには `CODECS` を必ず書く** (init の stsd から `Mp4CodecUtil` で読む)。無いと Safari のネイティブ HLS は `video.audioTracks` に 2 本見えていても再生位置が進まない
- **in-memory HLS の字幕 (`emsg`) は必ず version 1**。version 0 だと hls.js が `scheme_id_uri` を読み違え、字幕が一切出ない
- **音声トラック切替は cmd のプレースホルダ経由**。通常の TS は `%DUALMONOMODE%` / `%AUDIOMAP%` を使い、**デュアルモノラル (二か国語) の副音声は `-map` では選べない** — `-dual_mono_mode sub` を使う。encoded tsreplace の `original-hevc` だけは、`VideoUtil.getAudioTracks()` が AAC を main/sub へ実デコードして同じ ES を dual-mono と判定した場合に `filter_complex` の `asplit + pan` で `audio0` / `audio1` へ分ける。EPG の componentType 0x02 や AAC の `channels=2` / `stereo` だけを証拠にしない。通常ステレオ・判定不能は主音声 1 本を保つ。音声 ES 2本は `-map 0:v:0 -map 0:a:0 -map 0:a:1`。filter_complex の枝へ `%AUDIOFILTER%` / `-af` を併用しない。手書き cmd (直書き) では切り替わらない
- **`config.tsreadex` を設定すると生成 cmd の前段へ tsreadex が入る** (`-a 13 -b 7`)。**`-b 5` にしない** — EPG が二か国語でも実際の AAC がデュアルモノラルでない局があり、副音声が完全な無音になる (実測 -91.0dB)。**tsreadex 経由では副音声は `-dual_mono_mode sub` では選べず `-map 0:a:1`** (`AudioTrackUtil` が cmd の `%TSREADEX%` の有無で切り替える)。**`audioTrack=all`** は tsreadex 正規化済み、または実音声 ES が 2 本以上のときに主音声・副音声の両方の ES (`-map 0:a:0 -map 0:a:1`) を同時に配信する (m2tsll でクライアント (mpegts.js) が再接続無しに `switchPrimaryAudio()`/`switchSecondaryAudio()` で切り替えるための経路。`PlaybackProfile.embeddedAudioSwitch` が有効性を示す)。実音声 ES が 1 本または取得不明のときは `main` と同じ扱いにする
- **cmd を生成するコードに `-dual_mono_mode main` を直書きしない** (`StreamProfileManageModel.buildCmd()` / `Live|RecordedCommandBuilder`)。置換対象が消え、API が `audioTrack` を受け取っていても黙って主音声のまま再生される。**`-map 0` を使う container (hls) には `%AUDIOMAP%` を入れない** (ES が二重に出力される)
- **rigaya 系 (QSVEncC 等) の後段 ffmpeg から `-c:v copy` を落とさない**。無いと ffmpeg が出力コンテナの既定コーデック (mpegts なら MPEG-2) で**エンコード済みの映像を再エンコードし直す**。実測 (本番のライブ m2tsll): QSVEncC は HEVC で出しているのに配信 TS が `mpeg2video` になり、mpegts.js が映像を demux できず**音声だけ再生される**状態になっていた (`-c:v copy` は `StreamProfileManageModel.buildRigayaCmd()` の m2tsll の枝だけ抜けていた)
- **tsreadex の前段は `fillGeneratedCmd()` 側だけで付ける**。`buildRigayaCmd()` でも付けると `tsreadex | tsreadex | エンコーダ | ffmpeg` と二重になる (本番の実 cmd で発生していた)
- **複数音声 ES を map する録画配信は probe を広げる**。放送の副音声 ES は番組の途中から現れることがあり (実測: 主音声の 20MB あと)、既定の `-probesize 5000000` だと 2 本目が入力に無い扱いになって `-map "0:a:1?"` が**黙って無視され主音声だけが配信される**。`AudioTrackUtil.ensureMultiAudioProbe()` が `0:a:1` を含む cmd の probe を 50MB / 30 秒まで引き上げる (録画配信で実 ES 2 本以上かつ tsreadex 未経由のときだけ。ライブは初期遅延になるので対象外)
- **tsreadex 未経由の複数音声 ES も音声切替対象**。録画は `VideoUtil.getAudioTracks()`、ライブは番組情報 `audios[]` から実 ES 数を求め、2 本以上なら `sub` を `-map "0:a:1?"` で選ぶ。1 本または取得失敗時は従来の `-dual_mono_mode sub` へ戻す。複数 ES の map は主音声を先にし、HLS の `audio0` / `audio1` と役割を一致させる。in-memory HLS の複数レンディションと `embeddedAudioSwitch.hls=true` の条件も同じにする。rigaya の HLS/MP4 cmd は `%AUDIOMAP%` が映像 map を含むため、別の `-map 0:v:0` を出さない
- **m2tsll は `-map 0` / `-map "0:d?"` (data ストリームの一括 map) を使わない**。相乗りサービスの文字スーパー (PID 0x138、PTS 無しの `bin_data`) が拾われると mpegts muxer がインターリーブ待ちで数フレームだけ書いて完全停止する (実測: ffmpeg 9.0.1、mux 済み frame=5 で固着)。tsreadex 経由は `%AUDIOMAP% -map "0:s?"`、無しは `-map 0:v:0 -map 0:a -map "0:s?" -map "0:i:0x1ffe?"` (ID3 の PID 0x1FFE だけを個別に拾う) にする (`StreamProfileManageModel.buildCmd()`)。ディスク HLS は同じ対処をしていない (未確認のため現状維持)
- **M2TS-LL の生成 cmd は `-probesize 500000` を使い、`-flags low_delay` を付けない**。短周期で届く PAT/PMT の probe 待ちを短くし、放送波 MPEG-2 / インターレースで表示タイミングを不安定にする `-flags low_delay` は使わない。自動生成経路は `LiveCommandBuilder` / `StreamProfileManageModel`、手書き cmd は利用者設定を尊重する
- **tsreadex 経由の m2tsll / m2ts は ID3 (ARIB 字幕) を出力側で付け直す**。tsreadex は入力側の ID3 (PID 0x1FFE) を落とすため、`LiveStreamBaseModel` は該当コンテナのときだけエンコード後の TS (`streamProcess.stdout`) へ `ID3MetadataTransform` を挿入し直す (`useOutputSideId3()`)。mp4/webm/HLS は対象外
- **ライブの音声トラック一覧は番組情報から作る** (`GET /api/channels/{channelId}/audio-tracks`)。ライブには ffprobe をかける実ファイルが無い。デュアルモノラル (`componentType` = 0x02) の ES 1 本を主音声・副音声へ展開する。元データは `program.audios` (Mirakurun の `audios[]` を JSON で保存)
- **`mpegts.js` は tsukumijima フォークをコミット SHA で固定**。本家 npm 版は Safari で音声タイムスタンプのギャップ補完が無効化されており、Safari 26.5 以降で再生が止まる。build 時は `client/mpegtsAdtsPatch.js` の置換 (ADTS 偽同期対策と、TSDemuxer が生成時に `config.preferSecondaryAudio` を読む副音声の初期指定) を `client/vite.config.ts` から適用し、依存更新時は置換元が1箇所存在することを確認する。見つからない場合は build を失敗させる
- **DPlayer 1.33.1 の media backend は DPlayer に破棄させる**。`initMSE()` は `destroyMediaBackend()` を呼び、`mediaBackendDestroy` が旧 mpegts.js をクロージャで保持する。同じ video 要素の録画シークは自前 `mpegts.destroy()` を先に呼ばず、DPlayer の `destroyMediaBackend()` を1回だけ実行する。別要素の画質切替・ライブ再接続は callback を退避して initMSE 内の破棄を抑止し、canplay 後に旧 plugin 参照を復元して退避 callback を1回だけ実行する
- **rigaya 系エンコーダで録画ファイルを直接読むときは `--avsync forcecfr --fps 30000/1001` が必須**。ファイル先頭のタイムスタンプからフレームレートを推定するため録画 TS では推定を外し、映像だけが遅れて音ズレする (実測 60 秒で 7.2 秒)。パイプ入力 (ライブ・録画中) は対象外
- **rigaya 系 (QSVEncC / NVEncC / VCEEncC) の cmd には `--repeat-headers` を必ず付ける**。既定では VPS/SPS/PPS をストリーム先頭にしか出さないため、後段 ffmpeg が `-c:v copy` で mp4 (fMP4) へ remux するときに extradata を作れず `Could not write header (incorrect codec parameters ?)` で**1 フレームも書けない**。in-memory HLS はセグメントを 1 本も作れず、クライアントは有効化を待ち続けて **video 要素すら作られない** (本番のライブ HLS がこの状態だった)。実測 (QSVEncC 8.16): 無しだと ffprobe で `Video: hevc, none` (解像度・pix_fmt 不明) / fMP4 出力 exit=-22・0 byte、付けると `hevc (Main), yuv420p, 1920x1080, 29.97fps` と読めて 646 frames・7.7MB を出力。**mpegts 出力 (m2ts / m2tsll) は `-c:v copy` がそのまま通るため症状が出ず、HLS と MP4 だけが壊れる**
- **EPG の「デュアルモノラル」や冒頭の PMT の音声 ES 数を、実際の音声構成の証拠にしない**。EPG が二か国語でも実 AAC はふつうのステレオの録画があり (本番で `-dual_mono_mode main/sub` のデコード結果が完全一致)、左右に割ると主音声がモノラルになる。CM など一部だけ音声 ES が 2 本の録画もあり、必須の `-map 0:a:1` だと ES が無い位置から再生を始めたとき ffmpeg が出力を開けない。判定はファイル内の複数位置の実デコードで行い、map は optional にする (`OriginalHevcUtil.probeAacDualMono()` / `probeSecondAudioStreamPresent()`)
- **オンラインの WebKit へ 10bit (Main 10) HEVC を MSE で流さない**。`MediaSource.isTypeSupported()` も `video.canPlayType()` も「対応」と答えるが、iOS / iPadOS / macOS Safari は 10bit HEVC を MSE 経由で実時間デコードできず**コマ送りになる** (実測: iPad で HEVC Main 10 / 1440x1080 / 29.97fps の録画を無変換再生するとコマ送り、同じ録画の HLS (8bit 変換) は滑らか。同素材を PC Chrome で fMP4 へ remux して直接再生すると平均 30.5fps で正常なので、素材・配信・mpegts.js は健全)。判定は `src/util/OriginalHevcClientSupport.ts` の純粋関数に集約し、オンラインの `RecordedStreamingVideo.vue` がこれを通る。**オフライン保存の `original-hevc` はこの 10bit 除外を適用しない**。保存済み Range VOD を実 Safari 26.6.2 で20秒再生すると `currentTime=19.75`、571 frames、dropped 0、輝度変化ありだったため、`OfflineVideoDownloadDialog.vue` / `OfflineHevcVideo.vue` は mpegts.js の HEVC transmux 能力だけを確認する。**ネイティブ HLS 経由の 10bit (4K HDR 等) は WebKit でも再生できる**ので、`hevcMain10` 能力そのものを false にしてはいけない (4K HDR プリセットまで落ちる)
- **HEVC を無変換 (`-c:v copy`) で fMP4 に詰めるとき、放送の AAC を `-c:a copy` しない**。Safari / WebKit は最初のフラグメント境界 (4〜6 秒) で再生が止まる (実測: tsreplace 出力 3 本で停止、音声だけ AAC 再エンコードで解消。映像側の CRA/RASL・in-band PPS を疑って除去しても直らない)。H.264 の fMP4 では起きないので、HEVC の copy 経路だけの落とし穴
- **HEVC の配信は fMP4 + `-tag:v hvc1` が必須**。iOS / Safari は TS セグメントの HEVC を再生できず、`hev1` タグでも映像が出ない。rigaya 系 (QSVEncC 等) はエンコーダ側でタグ指定できないため後段 ffmpeg の remux で付ける。プロファイルは Main・8bit
- **DPlayer に `type: 'normal'` を渡すと ARIB 字幕が出ない**。Safari のネイティブ HLS でも `type: 'hls'` のままにする
- **表示ラベルの引き当てキーは `PlaybackProfile.role`** (`auto` / `original` / `2160p-high` / `1080p-high` / `1080p` / `720p` / `data-saver`)。`profile.id` は `live-m2tsll-1080p-avc` のような実プリセット id なので、id で辞書を引くと `auto` 以外は必ず外れる (実際に一言説明とバッジが出ていなかった)。`role` はサーバが `PlaybackApiModel.builtinRole()` で決めて API に載せる。
- **「おまかせ」プリセットを返すのはライブだけ**で、録画の配信では `profiles` に `auto` が入らない。`PlaybackOptionsState.getInitialPresetId()` は `auto` が無ければ `recommended.resolvedId` を初期選択にする (`auto` のままだと、一覧のどれも選択されていないのにボタンだけ「おまかせ」と出る)。
- **録画の MP4 / WebM は WebKit (iOS / iPadOS / Safari) へ出さない**。録画のプログレッシブ配信はエンコーダの出力をそのまま流す chunked で `Content-Length` も `Accept-Ranges` も返せず、WebKit は progressive MP4 を Range 要求で読むため `MediaError code 4` で必ず失敗する。**コーデックの問題ではない** (実測: 本番の録画 MP4 の実データを Content-Length + Range 対応で配ると iPad で再生でき、chunked で配ると HEVC も H.264 も同じく失敗する)。判定は `StreamSupportUtil.isProgressiveFileStreamSupported()`。除外は DPlayer の画質一覧 (`VideoContainer`) と配信選択ダイアログ (`RecordedDetailSelectStreamState`) の両方で行い、**全部落ちて選択肢が空になる設定では元へ戻す**
- **DPlayer の画質メニューの高さは「開いた瞬間」に実座標から決める**。設定パネルはコントローラから上へ開くため、プレイヤーより高いパネルは画面の上へはみ出して上の項目が押せなくなる (実測: iPhone 14 Pro 393x660 でプレイヤー高 217px に対しパネル 294px、上端 y=-131、8 件中 3 件が画面外)。上限は `resolveQualityPanelMaxHeight()` が**パネル下端の実座標からビューポート上端まで**で決め、全項目が収まるなら必要な高さ以上には広げない (プレイヤー高だけで抑えると、プレイヤーが画面の下寄りにあって上に余地があるときまで縮めてしまう。実測: 1280x420 でプレイヤー高 356px のとき上限 290px となり、必要な 354px に届かず末尾 2 項目が押せなかった)。**計算は一覧を作った時点とリサイズ時だけでなく、メニューを開いた瞬間にも走らせる** — `.dplayer-setting-box` の `dplayer-setting-box-quality` クラスを `MutationObserver` で見て、付いた直後と `requestAnimationFrame` 後の 2 回測り直す (開く前の位置・項目数で計算した高さのままだと、開いたときの実際のレイアウトに合わない)。
- **DPlayer の画質一覧は「配信方式 > 画質」の平坦な一覧**。一覧へ出す方式は `VideoContainer` が prop (`selectablePlaybackContainers`) で映像コンポーネントへ渡す — 子はシーク・画質切替のたびに `setPlaybackProfiles()` を呼び直すため、prop で持たせないと呼び直しのたびに一覧が現在の方式 1 つへ縮む。**`setPlaybackProfiles()` の `currentMode` には quality 配列の添字ではなく実際のサーバ mode を渡す** (添字を渡すと選択中の項目を取り違える)
- **画質の表示名・一言説明・詳細・バッジは `client/src/util/PlaybackLabelUtil.ts` の 1 か所で決まる**。配信選択ダイアログ (`PlaybackQualityList` / `PlaybackQualityItem`) と DPlayer の設定メニュー (`BaseVideo.setPlaybackProfiles()`) の両方がここを通すため、新しい画質選択 UI を足すときもここを呼ぶ (別のラベル生成ロジックを作らない)
- **BML ブラウザは映像要素を自分の中へ物理的に移動する**。文書遷移では web-bml が古い body ごと外すため、新しい video object に映像要素があるか確認して移し直す。`invisible` の切り替えと破棄時に元へ戻す処理を落とさない
- **データ放送の WebSocket は socket.io と同じサーバの `upgrade` に相乗りする**。パスが `<subDirectory>/api/dataBroadcasting/ws` 以外の socket には触らない (触ると socket.io のハンドシェイクが壊れる)

### シリーズ判定

主軸は外部の作品辞書 (しょぼいカレンダー / Annict / Wikidata)。判定順や確度は `doc/PROJECT_OVERVIEW.md` に書いてある。

- **「放送局 + 放送開始時刻」の照会が最優先**。タイトル照合より確度が高い。うまく判定できないときは辞書・放送予定側を先に疑う
- **`SeriesBackfillManageModel.decide()` (ドライラン) は `resolve()` とは別実装**。判定順を変えたら両方直す (揃っていないとプレビューと実行結果が食い違う)
- **辞書間の重複はしょぼいカレンダー TID で結合する**。新しい辞書を足すときも同じキーで合流させ、作品を二重に作らない
- **Wikidata 由来のエントリは完全一致 (`strictProgramKey()`) のみで引く**。一般番組は短いタイトルが多く、含有一致だと誤爆する
- **Annict GraphQL はクエリを introspection で確認してから書く** (`Query.works` は無く `searchWorks` のみ、`Episode.airedAt` も無い)。存在しないフィールドが 1 つあるとクエリ全体がエラーになる
- `SeriesNormalizer` を変更したら `test/ut/series-normalizer.test.js` と `test/ita/series-backfill-idempotency.test.js` を必ず通す (テストが表記ゆれの意図を固定している)

### TS 解析・録画表示

- **`TsInfoAnalyzer` は既定でファイル中央から読む** (先頭には前番組の EIT[p/f] と壊れた TS が混ざるため)。`firstTdtAt` は「ファイル先頭の放送時刻」という意味を保つこと
- **相乗りサービス (ワンセグ・サブチャンネル・データ放送) からの本編選択は、まず呼び出し側が渡す `expectedServiceId`**。無い場合の `selectServiceId()` は仕様上の根拠が無い推定なので fallback 扱い (パケット数の偏りを見るため最低 20000 パケットは読む)
- **EIT[p/f] の記述子は ARIB STD-B10 どおりに読む**。extended_event は `descriptor_number` 順 + `text_char` 込み、音声代表は `main_component_flag`、代表 PID は `component_tag` ↔ PMT の `stream_identifier_descriptor`。**記述子 1 つの decode 失敗で番組情報を丸ごと捨てない** (`aribts` は予約タグで `undefined` を返す)
- **PCR は `discontinuity_indicator` で時間軸が切り替わる**。epoch の違うサンプル同士で差分を取らない
- **番組情報の上書きは明示的な再解析のときだけ**。取り込み・アップロード時と「未解析のみ」の一括解析は空の項目を補うだけ。番組名 (`recorded.name`) はどちらでも上書きしない
- 録画の放送局名は `ChannelNameUtil.getRecordedChannelName()`、一覧のタイトル表示は `RecordedUtil.convertRecordedItemToDisplayData()` の 1 箇所で決まる
