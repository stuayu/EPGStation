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
| 実 EPGStation での画面・ログイン・再生・Socket.IO・Service Worker | — | **未検証** |

### エミュレータで見つかり修正した不具合

1. bridge を非同期コールバック内で作っていたため `IllegalStateException: LifecycleOwner ... attempting to register while current state is RESUMED` で起動直後にクラッシュ → `load()` 内で同期作成に変更
2. secret Cookie を WebView 初期化前に `setCookie` すると、`getCookie()` では見えるのに実際の要求に付かず、初回要求が 403 → bridge 作成後に注入 (`SameSite=Strict` のままで動作)

## iOS

| 項目 | 実装 | 検証 |
| --- | --- | --- |
| Capacitor 雛形 (`cap add ios`) | 生成済み | ローカルに Xcode が無くビルド未検証 |
| ゲートウェイ (Swift) | 未実装 | — |

## 共通・未着手

複数サーバ管理 UI、CF Access ブラウザログイン / Managed OAuth、ネイティブプレイヤー、バックグラウンド音声、キャプチャのネイティブ化、オフラインのネイティブダウンロード、モバイル CI (`.github/workflows/mobile.yml`)。

## 開発メモ

- Kotlin は Spotless 7.0.2 + ktfmt 0.53 (kotlinlang style)。`./gradlew spotlessApply`
- エミュレータ: `system-images;android-36;google_apis;arm64-v8a`、AVD 名 `epgs36`。ホストのサービスは `10.0.2.2` で見える
- debug 署名の鍵がビルド環境ごとに異なると `INSTALL_FAILED_UPDATE_INCOMPATIBLE` になる。`adb uninstall io.github.stuayu.epgstation` してから入れ直す
