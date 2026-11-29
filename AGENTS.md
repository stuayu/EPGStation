# AGENTS.md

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

- ルートの apiDoc (inline) が OpenAPI として不正だと express-openapi の初期化が途中で止まり、既存 API まで 404 になる。`$ref` の横に他のキーを置かない。検証テストを通す
- **Windows 対応が最優先**。パスは `path.join`、Mirakurun の named pipe 対応を壊さない。CI は 3 OS × Node 24
- `mirakurun` 依存は `stuayu/Mirakurun` の**タグで固定**する (現在の値は `package.json` を見る)。ブランチ参照は lockfile が壊れて CI が落ちるため禁止
- `git+https` は npm の `allow-git` 制限対象。リポジトリの `.npmrc` に `allow-git=all` がある (無い環境は `NPM_CONFIG_ALLOW_GIT=all`)

### 設定・DB

- 設定項目の定義元は `src/model/config/ConfigSchema.ts` の 1 箇所。追加したら**両テンプレート**を更新する (`test/ut/config-schema-template-sync.test.js` が記載漏れを検知)
- `ormconfig.js` は `Configuration.ts` と別実装で config.yml を読む。読み方を変えるなら両方直す
- DB は sqlite / mysql のみ。マイグレーションは `npm run orm-gen --db=<mysql|sqlite> --name=<Name>` で**両方**生成する
- **機能フラグ (`featureFlags`) は opt-out**。未指定 = 有効 (`!== false` 判定)。テストで無効を表すときは該当キーに `false` を明示する
- 秘密情報の暗号化鍵は `data/key/secret.key` に自動生成 (config の `secretKey` は廃止。パスは `EPGSTATION_SECRET_KEY_FILE` で上書き可)

### サーバ

- `ChannelType` に `NW1`〜`NW40` (県外地上波) と `BS4K` / `CS4K` がある。GR/BS/CS/SKY だけを前提にしない
- チューナーの `types` と予約の `channelType` を文字列で直接比較しない。recisdb-proxy などは NWn を `GR` として報告する (`isTunerCompatibleWithChannelType` を通す)
- `req.query` は express-openapi がスキーマに従い数値へ型変換する。`mode` 等を文字列前提で扱わない
- エンコード cmd に `|` を含むとシェル経由で実行される (tsreadex 前処理用)。`%TSREADEX%` は config の `tsreadex` で置換。**シェル経由の cmd へパスを埋め込むときは `ProcessUtil.replaceShellPlaceholder()` を通す** (録画ファイル名の空白・括弧でコマンドが分割され、配信プロセスが黙って落ちる)
- **エンコードの成否は終了コードだけで判断しない**。外部エンコーダはディスクフルでも終了コード 0 で終わることがあるため、`EncoderModel` が出力サイズ (1MiB 未満は失敗) も見る。元ファイル削除 (`removeOriginal`) はこの判定に依存している
- 録画の stream を destroy するときは必ず `closeStream` / `markClose` で理由を付ける (`push(null)` で正常終了に見せかけない)

### クライアント (Vue 3 + vue-facing-decorator)

- **クラスフィールドに書いたコールバックの `this` は Vue インスタンスではない**。フィールドの初期値は data 用の一時インスタンスから集められ、**メソッドだけが Vue インスタンスへ束縛される**。`private xxxCallback = ((): void => { ... }).bind(this)` の中から `this.watchParam` のようなデータを読むと初期値しか見えず、条件判定が黙って壊れる。さらに **`this.xxxState` も Vue のリアクティブなプロキシではなくなる**ため、そこで state を書き換えても再描画がトリガされない (データは新しいのに画面が古いまま = 再読み込みするまで反映されない)。**フィールドのコールバックからメソッドを呼ぶだけでも直らない** (呼ばれたメソッドの `this` も一時インスタンスのまま)。socket.io などのコールバックは**フィールドを挟まず、メソッドをそのまま渡す** (`onUpdateState(this.onUpdateStatus)`)
- **番組表 (`Guide.vue`) のセルは手組み DOM**。データを取り直したら `GuideState.createProgramDoms()` と `Guide.renderProgramDoms()` の**両方**を呼ぶ (後者を呼ばないと画面が古いまま。可視判定の `updateVisible()` もその末尾で走る)
- **`@Component` の付いていない基底クラス (`BaseVideo` 等) に `@Prop` / `@Watch` を付けない**。vue-tsc も `npm run build` も通るが、実行時に `Class should be decorated by Component or ComponentBase` で例外になり、**その基底を継承する全画面 (視聴画面すべて) が真っ白になる**。基底クラスには装飾なしで宣言だけ置き、`@Prop` は各サブクラスで付ける (`selectablePlaybackContainers` / `programName` が例)。client を触ったらビルドだけで済ませず、実ブラウザで該当画面が描画されることを確認する
- **`BaseVideo` の `mounted()` / `created()` に処理を足しても動かないことがある**。映像コンポーネントの大半は `mounted()` を上書きして `super.mounted()` を呼ばない (実測: 呼ぶのは LiveMpegTsVideo だけ)。基底で必ず必要な初期化は `createPlayer()` など全経路が通る処理か、使う直前の遅延初期化に置く (弾幕のミュート設定がこれで一度も読まれていなかった)
- **Vue のデータ (リアクティブな Proxy) に `structuredClone()` を使わない**。`DataCloneError` で例外になり、その画面ごと描画されない。JSON で表せる値なら `JSON.parse(JSON.stringify(x))`、そうでなければ `toRaw()` してから複製する
- **`DataBroadcastingManager` は `markRaw()` で包む**。BMLBrowser 内部の JS-Interpreter が Vue のプロキシに包まれると壊れる
- **DPlayer インスタンスも `markRaw()` で包む** (`BaseVideo.createPlayer()`)。`DPlayer.play()` の mutex 処理は `this !== instances[i]` で他インスタンスを止めるが、リアクティブプロキシ経由で呼ぶと `this` (プロキシ) と配列内の生インスタンスが別オブジェクトになるため判定が成立し、**再生した瞬間に自分自身を pause する**。再生ボタン・ホットキー・シーク後の再開が軒並み効かなくなる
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
- **縦も溢れる**。`v-menu` の overlay には `max-height` が付くが `overflow-y: visible` なので、中身が超えると画面外へ出たままスクロールもできない。`.menu-card` は flex column にしてあるので、**スクロールさせたい本文に `.menu-card-body` を付ける** (区切り線とアクション行は縮まず残る)。**`v-card` は先頭に `.v-card__loader` を挿むため「最初の子要素」では本文を指せない**
- **一覧の表は列を落とす**。`RecordedTableItems.vue` / `ReservesTableItems.vue` / `RuleTableItems.vue` が `isMobile` で放送局・内容の列を隠し、代わりにタイトル下へ小さく出している。列を足すときも同じ出し分けを踏襲する
- **背の高いダイアログは `:fullscreen="isMobile === true"`** (`SeriesAnalyzeDialog.vue` が例)
- **確認は実測でやる**。`playwright` の WebKit (iOS Safari と同じエンジン) を `devices['iPhone SE']` (320x568) / `devices['iPhone 14 Pro']` (393x660) / `devices['iPad Mini']` で開き、**操作対象のボタンが `boundingBox()` でビューポート内に収まるか**と**実際に `click()` できるか**を見る。見た目のスクリーンショットだけでは「画面外だが描画はされている」を見逃す

### ストリーミング・データ放送

配信周りを触る前に `doc/streaming-refresh.md` を読む。

- **HLS は 2 モード**。cmd に `%streamFileDir%` が無ければ in-memory 配信 (ディスク書き込みなし)、あれば従来の TS セグメント方式。ライブ・録画済みとも同じ判定で、`encodePresets` が生成する HLS プリセットはどちらも in-memory。どちらのモードも ARIB 字幕対応
- **録画済み HLS はエンコードを再生位置の近くに留める**。エンコードは実時間の数倍速なので、放置すると再生位置のセグメントが保持上限から押し出され、hls.js (録画済みプレイリストも live 扱い) がエンコード最新位置へ強制シークする。`RecordedStreamBaseModel` が先行量 (`getAheadSegmentNum()`) を見てエンコーダの stdout の読み出しを止める。**完全には止めない** — 止めるとプレイリストの更新も止まり、ブロッキング要求の応答が変わるまで次を取りに来ないプレイヤー (iOS Safari 等) が飢えて先行量も減らず、再生が止まったまま戻らなくなる。抑制は超過量に比例した停止 ((先行量 - 60) × 100ms、上限 5 秒) で行い必ず再開する。**粗い ON/OFF にもしない** (再開時にバーストして再生がとびとびになる)
- **in-memory HLS は LL-HLS (`#EXT-X-PART`)**。パート = fMP4 フラグメント = GOP。`emsg` (字幕) は**セグメントではなくパート先頭**に置く (パートが単独配信されるため)。`HLSMemoryStoreModel.delete()` は待機中の要求を必ず解決する (しないとレスポンスが返らない)
- **in-memory HLS の字幕 (`emsg`) は必ず version 1**。version 0 だと hls.js が `scheme_id_uri` を読み違え、字幕が一切出ない
- **音声トラック切替は cmd のプレースホルダ経由**。`%DUALMONOMODE%` / `%AUDIOMAP%`。**デュアルモノラル (二か国語) の副音声は `-map` では選べない** — `-dual_mono_mode sub` を使う。手書き cmd (直書き) では切り替わらない
- **rigaya 系エンコーダで録画ファイルを直接読むときは `--avsync forcecfr --fps 30000/1001` が必須**。ファイル先頭のタイムスタンプからフレームレートを推定するため録画 TS では推定を外し、映像だけが遅れて音ズレする (実測 60 秒で 7.2 秒)。パイプ入力 (ライブ・録画中) は対象外
- **HEVC の配信は fMP4 + `-tag:v hvc1` が必須**。iOS / Safari は TS セグメントの HEVC を再生できず、`hev1` タグでも映像が出ない。rigaya 系 (QSVEncC 等) はエンコーダ側でタグ指定できないため後段 ffmpeg の remux で付ける。プロファイルは Main・8bit
- **DPlayer に `type: 'normal'` を渡すと ARIB 字幕が出ない**。Safari のネイティブ HLS でも `type: 'hls'` のままにする
- **BML ブラウザは映像要素を自分の中へ物理的に移動する**。`invisible` の切り替えと破棄時に元へ戻す処理を落とさない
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
- **相乗りサービス (ワンセグ・サブチャンネル・データ放送) からの本編選択は `selectServiceId()`**。パケット数の偏りを見るため最低 20000 パケットは読む
- **番組情報の上書きは明示的な再解析のときだけ**。取り込み・アップロード時と「未解析のみ」の一括解析は空の項目を補うだけ。番組名 (`recorded.name`) はどちらでも上書きしない
- 録画の放送局名は `ChannelNameUtil.getRecordedChannelName()`、一覧のタイトル表示は `RecordedUtil.convertRecordedItemToDisplayData()` の 1 箇所で決まる
