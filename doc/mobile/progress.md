# モバイルアプリ進捗

設計は [design.md](design.md)。「検証」列は**何で確かめたか**を書く。自動テストの通過と端末での実測を区別する。

最終更新: 2026-11-28 (ブランチ `feature/native-mobile-app`)

2026-11-28: Android / iOS Gateway の通信分類で `/api/videos/{id}`・`original`・`offline` を映像として扱い、メタデータを除外する。

## サーバ

| 項目 | 実装 | 検証 |
| --- | --- | --- |
| 音声専用配信 `GET /api/streams/{live,recorded}/.../aac` (ADTS) | 実装済み | UT (コマンド生成・クエリ検証・ルート・AuthGuard)。合成 TS 30 秒で copy 727,503 byte / 128k 再エンコード 490,767 byte、ffprobe で音声 1 本・映像 0 本。**実放送・実録画・副音声の実素材は未検証** |

## Android

| 項目 | 実装 | 検証 |
| --- | --- | --- |
| Capacitor 8.6.2 雛形 (`mobile/`) | 実装済み | `assembleDebug` 成功 (debug APK 約 16MB) |
| ゲートウェイ: 静的配信・HTTP 中継・WebSocket 中継・Cookie 分離・認証付与 | 実装済み | JVM テスト 16 件 (MockWebServer 上流) |
| 起動 → 同梱 Web UI 表示 → API 中継 | 実装済み | **API 36 エミュレータで実測**: Web UI (DPlayer 含む JS) がゲートウェイから読み込まれ、`/api/auth` が上流 `/epg/api/auth` へ転送され `CF-Access-Client-Id` が付与された。ゲートウェイ secret は上流へ漏れていない。上流はスタブのため画面描画は未確認 |
| 平文 HTTP 接続先の検証 (認証情報付き公開 HTTP を拒否) | 実装済み | JVM テスト 4 件 |
| Keystore (AES-GCM) による設定保存 | 実装済み | エミュレータで保存・復号して起動できた |
| LAN 到達性判定 (起動時。確認は 1.5 秒で打ち切り、確認中の要求は最大 2 秒待機) | 実装済み | JVM テスト 2 件。サーバ同一性確認 (指紋) とネットワーク変化時の再判定は第 2 波の行を参照 |
| 実 EPGStation (認証無効・Cloudflare 経由) での表示 | 実装済み | **エミュレータで実測**: ダッシュボード「録画済み 24/20885」、サムネイル・局ロゴ 26/26 枚表示、API 応答 67〜181ms。Service Worker が 127.0.0.1 origin で登録される |
| Socket.IO | 実装済み | **実測**: WebSocket へ upgrade 済み (40 秒間 polling 要求が増えない) |
| ライブ HLS | 既存 Web プレイヤー | **実測**: NHK総合・佐賀でデータ受信 (buffered 74 秒)、視聴画面を離れるとサーバの配信も停止 (`/api/streams` が空)。**映像フレームは 0** (エミュレータのソフトウェア GPU では復号できない見込み。実機未検証) |
| EPGStation ログイン (auth 有効サーバ)・CF Access 実環境 | — | 未検証 (テストサーバは認証無効) |
| バックグラウンド音声 (Media3 `MediaSessionService` + foreground service、`EpgsBackgroundAudio` プラグイン、ゲートウェイの映像接続強制切断と分類別バイトカウンタ) | 実装済み | JVM テスト: 分類・切断で映像 call だけ cancel・カウンタ・音声 URL 組み立て (Android 計 27 件全成功)、`assembleDebug` 成功。**エミュレータ・実機での切替、ロック画面操作、映像切断後のサーバ側エンコード停止は未検証** |

### エミュレータで見つかり修正した不具合

1. bridge を非同期コールバック内で作っていたため `IllegalStateException: LifecycleOwner ... attempting to register while current state is RESUMED` で起動直後にクラッシュ → `load()` 内で同期作成に変更
2. secret Cookie を WebView 初期化前に `setCookie` すると、`getCookie()` では見えるのに実際の要求に付かず、初回要求が 403 → bridge 作成後に注入 (`SameSite=Strict` のままで動作)

### バックグラウンド音声 (Android エミュレータで実測、2026-11-28)

実サーバへの素通しプロキシ (音声専用 API だけテストトーンの ADTS を返す。サーバ側 `/aac` は fuku-epgs 未デプロイのため) を上流にして、ライブ `type=original` 視聴中に HOME → 復帰。

| 項目 | 結果 |
| --- | --- |
| HOME から音声要求まで | 約 2.7 秒 (`/api/streams/live/<id>/aac?audioTrack=main&bitrate=128`) |
| 映像ストリームの切断 | 音声要求の約 1 秒後 (音声が再生状態になってから)。以後の映像転送 **0 byte** |
| 通信量 | 映像視聴中 25.8MB / 14 秒 (約 14.7Mbps) → 音声のみ 428KB / 26.75 秒 (128kbps) |
| MediaSession | `PLAYING`、位置が進む |
| フォアグラウンド復帰 | 音声停止と同時に映像を再接続 (0.5 秒後に配信開始、13 秒で 371 フレーム)、MediaSession 解放 |
| ゲートウェイ secret の上流漏れ | なし |

見つかって直した不具合: ゲートウェイの OkHttp が `retryOnConnectionFailure(false)` だったため、上流がアイドル切断した keep-alive 接続を再利用して失敗し、しかも応答前の失敗を**無応答で切断**していた (ExoPlayer は `unexpected end of stream`)。`retryOnConnectionFailure(true)` + 本文は `isOneShot()` (再送しない) + 応答前の上流失敗は 502 を返すように修正。

未検証: ロック画面・通知の操作、電話着信、イヤホン切断、実機、iOS での切替 (ビルドと `swift test` のみ)、実サーバの `/aac` (デプロイ後)。

### 第 2 波 (2026-11-28、Haiku 並列実装 + 指示役が実測)

| 項目 | 実装 | 検証 |
| --- | --- | --- |
| 複数サーバ管理 (一覧・編集・削除・選択、旧形式から移行、ポートは接続先ごと) | Android / iOS | **実測**: Android エミュレータ・iOS Simulator とも旧形式の保存データから起動。Android は移行前と同じポート (= 同じ origin、localStorage 維持)。JVM テスト 19 件 |
| LAN 接続先の同一性確認 (`/api/channels` の指紋) とネットワーク変化での再選択 | Android / iOS | JVM / swift テスト。実ネットワークでの切替は未検証 |
| Cloudflare Access ブラウザログイン (bridge 無しの WebView で `CF_Authorization` を取得) と再ログイン誘導 | Android / iOS | 純粋関数のテストのみ。**CF Access の実環境では未検証** |
| Web UI の「接続先の設定を開く」(`EpgsApp`) | Android / iOS | **実測 (Android)**: Web UI から一覧画面が開く |
| バックグラウンド再生の設定 (有効・音質)、既定は原音 (再エンコードなし) | Web UI + ネイティブ | UT。実サーバの `/aac` (copy) での再生は未検証 (未デプロイ) |
| アプリ診断 (通信量・速度・デコーダ一覧) | Web UI | UT。画面表示は未確認 |
| デコーダ能力の検出 (`EpgsCodecs`) | Android | **実測 (API 36 エミュレータ)**: H.264 / HEVC は HW (`c2.goldfish.*`)、**MPEG-2 デコーダは無し**。実機未検証 |
| iOS バックグラウンド音声 | iOS | **実測 (Simulator)**: 背景化 1 秒後に音声要求、音声再生後に映像接続を切断、復帰で映像を再接続 (0.5 秒) |
| ネイティブ映像プレイヤー (`EpgsNativePlayer`、ExoPlayer、WebView 背面の SurfaceView) | Android | **実測 (エミュレータ)**: H.264 TS を HW デコーダ `c2.goldfish.h264.decoder` で 7.8 秒 234 フレーム・ドロップ 0。**WebView を透過にすると Web UI の下に映像が描画される** (重ね合わせ方式が成立)。サーバの HEVC (m2tsll) はエミュレータでフレームが出ない (WebView の HLS も同じ。エミュレータの HEVC の問題と推定、実機未検証)。MPEG-2 はデコーダが無いと ExoPlayer が映像を黙って外し音声のみ再生になる → **`NO_DECODER` を通知するよう修正し、エミュレータで `NO_DECODER: video/mpeg2 を再生できるデコーダがありません` を確認**。Web UI への接続は第 3 波の行を参照 |
| ネイティブ映像プレイヤー | iOS (AVPlayer、HLS のみ) | **実測 (Simulator、実サーバ)**: ライブ HEVC 1080p の in-memory HLS を再生、位置が実時間で進む (3 秒ごとに 1.7→4.7→7.7→10.7→13.7)、ドロップ 0、2.7Mbps。透過 WebView の背面に描画される。HLS 開始直後は master だけ存在して variant が 404 になり、iOS の AVPlayer はそこで失敗する (macOS は回復した) → **再生前に variant playlist が 2 セグメント以上になるまで待つ必要がある** (Web UI 統合時に既存の ready 判定を使う)。ゲートウェイ secret は `AVURLAssetHTTPCookiesKey` の Cookie で variant・セグメントにも付く (macOS で確認) |

### 第 3 波 (2026-11-28、ネイティブプレイヤーの Web UI 統合・PiP・フレームキャプチャ)

コミット 7251f8f5 / 8e1945e6 / de386984 の範囲。ネイティブ映像プレイヤーは Web UI から設定付きで使えるようになったが、既定は OFF の実験機能。

| 項目 | 実装 | 検証 |
| --- | --- | --- |
| ネイティブプレイヤーの Web UI 統合 (設定「ネイティブプレイヤーを使う (実験的)」、既定 OFF、端末ごと) | `NativeVideo.vue` / `VideoContainer.vue`。ライブは Android の MPEG-2 HW 対応時に original、その他は m2tsll、iOS は HLS。録画は Android で元映像の HW デコーダがある場合に Range 対応ファイルを直接再生し、それ以外は従来経路へ戻す。iOS は録画 HLS を使用し、シーク時に再生成する。録画位置・過去ログ実況・チャプターを扱う。オフライン保存は従来経路 | ライブは **Android エミュレータで画面描画を実測**。録画の再生・シーク・位置復帰・実況・背景音声は **Android / iOS とも実機未検証**。iOS の統合後の画面操作も未検証。字幕は未対応 |
| Android PiP | `MainActivity.onUserLeaveHint` → `PipController.kt` (視聴中にホームへ戻ると PiP へ入る) | **エミュレータで実測**: PiP に入り (pinned)、映像の配信が続くことを確認。JVM `PipPolicyTest` 8 件 |
| PiP 中は映像だけを全面表示 (Android・iOS) | `client/src/platform/pictureInPicture.ts`、`pictureInPictureUtils.ts`、`client/src/components/watch/WatchPictureInPicture.css` (html の `app-pip-active`) | 単体テスト `test/ut/client-picture-in-picture.test.js`。**実機・エミュレータでの PiP 窓の見え方は未検証** |
| iOS PiP (ネイティブプレイヤー使用時のみ) | `EpgsNativePlayer.swift`、`NativePlayerSession.swift`。PiP 中は背景音声へ切り替えず映像を維持し、2 秒以内に PiP が始まらない・背景で PiP が閉じた場合は背景音声へ切り替える | **ビルドのみ**。PiP の動作は未検証 |
| ネイティブプレイヤーのフレームキャプチャ | Android: `EpgsNativePlayerPlugin.captureFrame` (PixelCopy、`FrameCapturer.kt`)。iOS: `EpgsNativePlayer.captureFrame` (AVPlayerItemVideoOutput)。Web UI から実況を合成して SNS 添付、または写真保存・共有へ渡す | **ネイティブ層単独を iOS Simulator で実測**: 実サーバのライブ HEVC 1080p 再生中に 1920x1080 の JPEG を 252ms で取得し、再生は継続、画像内容も確認。Android はビルドと単体テスト (`FrameCaptureMathTest` 11 件) のみ。**Web UI 接続後の合成・SNS 添付・保存・共有は Android / iOS とも実機未検証** |
| 耐久試験 (Android エミュレータ、BG⇄FG 100 回) | バックグラウンド音声への切替と映像への復帰 (Android) | 40 回目まで PSS 130→152MB でクラッシュ無し。41〜50 回の間に **WebView の renderer がクラッシュし、アプリごと終了** (crashpad、renderer PSS 161MB)。50〜100 回は PSS 123〜130MB で安定したが、プロセス再起動後に視聴画面へ戻らず、音声切替は 100 回中 47 回だけ完了。**修正中** (renderer 落ちからの復帰)。再試験は未実施 |

## iOS

| 項目 | 実装 | 検証 |
| --- | --- | --- |
| Capacitor とローカルゲートウェイ (Swift Package `mobile/ios/EPGSGateway`) | 実装済み | macOS の `swift test` 17 件。chunked 応答の先頭 65,536 byte が上流完了前に到達、切断後の上流 EOF も確認 |
| Simulator ビルド・起動 → 実サーバ表示 | 実装済み | **iPhone 18 Pro Simulator (iOS 27.2) で実測**: ダッシュボード「録画済み 24/20885」、サムネイル・局ロゴ表示、JS コンソールのエラー 0 件 |
| 接続先・認証情報の Keychain 保存 | 実装済み | Simulator で保存・再起動後の読み出しを確認 (ad-hoc 署名ビルド)。実機未検証 |
| Socket.IO・再生・Service Worker | — | 未検証 |

### Simulator で見つかり修正した不具合

1. **API が全部 `Network Error`** — URLSession は応答を自動展開するのに上流の `Content-Encoding: br` を WebKit へそのまま返していた (WebKit ログ: `-1015 decode inflate returned data error`)。`Accept-Encoding` を上流へ転送せず、`Content-Encoding` を落とす。回帰テスト `testCompressedResponseIsForwardedDecoded` (修正を外すと失敗することを確認)。小さい応答 (`/api/version` 27 byte) は Cloudflare が圧縮しないため症状が出ず、curl での疎通確認では見逃す
2. ネイティブのナビゲーションバーが Web UI のタイトルバー (メニューボタン) を覆っていた → 撤去。接続設定は 3 本指の長押しで開く (暫定)
3. Web UI がステータスバーの下に潜る → `capacitor.config.ts` の `ios.contentInset: 'always'`。WebView の frame を safe area へ縮める方式は `view` が WebView 自身のため画面が真っ黒になり不採用
4. 署名なし (`CODE_SIGNING_ALLOWED=NO`) の Simulator ビルドは Keychain に書けず「ポートを保存できませんでした」になる → Simulator 実行は ad-hoc 署名 (`CODE_SIGN_IDENTITY=-`) でビルドする

### 既知の課題

- ~~HTTP 中継が要求ごとに `URLSession` を作っていた~~ → Gateway ごとの共有セッションへ変更 (解決済み)。実サーバ (Cloudflare 経由 HTTPS) へのサムネイル 10 連続要求で、2 本目以降の中央値 約 89ms → 約 40ms (macOS 上で EPGSGateway を直接起動して計測)。スタブでは上流 TCP 接続が 2 本 → 1 本
- 要求本文は一時ファイルへ受け切ってから上流へ送る (Android は逐次転送)

## 共通・未着手

- Managed OAuth (実環境で返るトークン形式の確認が先)
- ネイティブプレイヤーの字幕の重ね合わせ (未対応) とライブ実況の実機確認。設計書 4.2 の `PlaybackEngine` 抽象は未導入で、ネイティブ経路は `NativeVideo.vue` と `platform/NativePlayer.ts` に直接実装している
- フレームキャプチャの Web UI 接続後の SNS 添付・保存・共有の実機確認
- PiP 中の映像のみ表示の実機確認、iOS PiP の動作確認
- 耐久試験で見つかった renderer クラッシュの修正と再試験 (BG⇄FG 100 回)
- Wi-Fi / モバイル回線別の設定、オフライン保存のネイティブダウンロード
- 実機での性能測定

モバイル CI (`.github/workflows/ci.yml` → `_android.yml` / `_ios.yml`) は Android と iOS のビルド・自動テストを実行する。GitHub Actions 上での実行結果は未確認。

## 開発メモ

- Kotlin は Spotless 7.0.2 + ktfmt 0.53 (kotlinlang style)。`./gradlew spotlessApply`
- エミュレータ: `system-images;android-36;google_apis;arm64-v8a`、AVD 名 `epgs36`。ホストのサービスは `10.0.2.2` で見える
- iOS Simulator の自動検証: DEBUG 起動引数 `-EPGSDevInitialHash '#/...'` (画面を開く) と `-EPGSDevEvalJS '0||(async()=>{...})()'` (起動 6 秒後に実行し結果を `EPGSDEV` で console へ)。`simctl launch --console-pty` で読む。**値が `(` で始まると UserDefaults が plist 配列として解釈して nil になる**ので先頭に `0||` を付ける。console を読むプロセスは同じコマンド内で待つ (コマンドを分けると終了して読めない)
- iOS: `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` を付けて `xcodebuild` / `swift test`。Simulator での接続先は DEBUG ビルド限定の起動引数 `-EPGSDevExternalURL <url>` で渡せる (`xcrun simctl launch <udid> io.github.stuayu.epgstation -EPGSDevExternalURL https://...`)
- debug 署名の鍵がビルド環境ごとに異なると `INSTALL_FAILED_UPDATE_INCOMPATIBLE` になる。`adb uninstall io.github.stuayu.epgstation` してから入れ直す

### WebView の描画プロセスのメモリ (Android エミュレータ、2026-11-28 実測)

ライブ `type=original` (WebView 内で mpeg2toh264 が MPEG-2 → H.264 を WASM 変換し MSE で再生) を連続再生したときの WebView renderer の PSS:
起動 12 秒後 425〜617MB、その後 30 秒ごとに 725 / 727 / 678 / 764 / 708 / 796MB (アプリ本体は約 130MB で安定)。
耐久試験で renderer が落ちた直前は 161MB だったので、メモリ不足だけが原因とは断定できない (crashpad の minidump あり)。
**Web 経路の MPEG-2 再生は端末メモリを大きく使う**ため、MPEG-2 HW デコーダのある端末ではネイティブプレイヤー (映像は WebView 外で復号) を使う価値が高い。実機の値は未計測。

### 耐久試験 2 回目 (renderer 落ちからの復帰を入れた後、Android エミュレータ、2026-11-28)

ライブ `type=original` 視聴中に BG⇄FG を 100 回 (1 回あたり背景 6 秒・前面 8 秒、PiP 優先は OFF)。

| 項目 | 1 回目 (修正前) | 2 回目 (修正後) |
| --- | --- | --- |
| アプリ本体の終了 | 40〜50 回目で 1 回 (renderer のクラッシュに巻き込まれた) | **0 回** (pid 不変) |
| 音声への切替 / 映像の再接続 | 47 / 46 回 | **101 / 100 回** |
| renderer のクラッシュ | — | 4 回 (`didCrash=true`、すべて自動復帰) |
| アプリ本体の PSS | 130→152MB | 153→173MB (20 回目以降ほぼ横ばい) |
| renderer の PSS | — | 約 390〜720MB (crash の前後で増減) |

renderer のクラッシュは直前に `ASR: No room in socket buffer: Broken pipe` が出ており、映像ストリームの切断後もプレイヤーが残っていることが疑わしい → 背景音声へ切り替えたら Web UI のプレイヤーを破棄する対策 (H26) を実装中。

### 耐久試験 3 回目 (背景で映像プレイヤーを破棄する対策 H26 の後、2026-11-28)

条件は 2 回目と同じ (BG⇄FG 100 回)。アプリ本体の終了 **0 回**、音声への切替 / 映像の再接続 **100 / 100 回**、
renderer のクラッシュ **2 回** (2 回目は 4 回。すべて自動復帰)、アプリ本体の PSS 152→159MB (横ばい)。
クラッシュは半減したが無くなってはいない (Web 経路の MPEG-2 再生中に起きる。原因の特定は実機での調査が必要)。

