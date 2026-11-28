# モバイルアプリ進捗

設計は [design.md](design.md)。「検証」列は**何で確かめたか**を書く。自動テストの通過と端末での実測を区別する。

最終更新: 2026-11-28 (ブランチ `feature/native-mobile-app`)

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
| LAN 到達性判定 (バックグラウンド、最大 2 秒待機) | 実装済み | JVM テスト 2 件。サーバ同一性確認・ネットワーク変化時の再判定は未実装 |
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

複数サーバ管理 UI、CF Access ブラウザログイン / Managed OAuth、ネイティブプレイヤー、バックグラウンド音声、キャプチャのネイティブ化、オフラインのネイティブダウンロード。

モバイル CI (`.github/workflows/mobile.yml`) は Android と iOS のビルド・自動テストを実行する。GitHub Actions 上での実行結果は未確認。

## 開発メモ

- Kotlin は Spotless 7.0.2 + ktfmt 0.53 (kotlinlang style)。`./gradlew spotlessApply`
- エミュレータ: `system-images;android-36;google_apis;arm64-v8a`、AVD 名 `epgs36`。ホストのサービスは `10.0.2.2` で見える
- iOS: `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` を付けて `xcodebuild` / `swift test`。Simulator での接続先は DEBUG ビルド限定の起動引数 `-EPGSDevExternalURL <url>` で渡せる (`xcrun simctl launch <udid> io.github.stuayu.epgstation -EPGSDevExternalURL https://...`)
- debug 署名の鍵がビルド環境ごとに異なると `INSTALL_FAILED_UPDATE_INCOMPATIBLE` になる。`adb uninstall io.github.stuayu.epgstation` してから入れ直す
