# モバイルアプリ テスト仕様書

モバイルアプリ (Android / iOS / iPadOS) の自動テスト、実機・エミュレータ試験、長時間耐久試験の仕様です。

- 設計は [design.md](design.md)、進捗と検証の正は [progress.md](progress.md)、ビルド手順は [build.md](build.md)。
- 「実施状況」欄の値は次のいずれかです。**実施済み** (日付・環境を併記)、**一部実施**、**未実施**。現時点の結果は progress.md から転記し、記録のない試験は**未実施**と書きます。
- 合否基準のうち数値のものは、設計書に根拠があるものを除き**暫定案**です。最初の実測の後に確定してください。

## 1. 自動テスト

| 対象 | 件数 (ソース上の実数) | 実行コマンド | 実施状況 |
| --- | --- | --- | --- |
| サーバ: 音声専用配信 (`aac`) のルートとコマンド生成 | ファイル単位 (`test/ut/aac-route.test.js`、`test/ut/audio-only-command-builder.test.js`) | `npm run compile` の後に `node --test test/ut/aac-route.test.js test/ut/audio-only-command-builder.test.js` (全体は `npm run test:ut`) | 実施済み (progress.md のサーバ行: UT) |
| サーバ: 単体テスト全体 (行カバレッジ 80% 以上) | — | `npm run test:ut` | 未記録。要実施 |
| サーバ: 結合テスト A (実 sqlite) | — | `npm run test:ita` | 未記録。要実施 |
| Android JVM: ゲートウェイ | `GatewayTest` 22 件 | `cd mobile/android && ./gradlew testDebugUnitTest` | 実施済み (progress.md の記録は 16 件時点。追加分は未記録) |
| Android JVM: ストリーム計測 | `StreamTrackerTest` 4 件 | 同上 | 実施済み |
| Android JVM: 接続先 URL の検証 | `ConnectionUrlTest` 4 件 | 同上 | 実施済み (progress.md の「平文 HTTP 4 件」) |
| Android JVM: 音声 URL の組み立て | `BackgroundAudioUrlTest` 4 件 | 同上 | 実施済み (progress.md の記録は 2 件時点) |
| Android JVM: コーデック能力 | `CodecCapabilitiesTest` 11 件 | 同上 | 未記録 (progress.md の件数に含まれていない) |
| Android JVM: 複数サーバ・指紋 | `ServerProfileModelTest` 19 件、`ServerFingerprintTest` 5 件 | 同上 | 未記録 (第 2 波で追加) |
| Android JVM: ネイティブプレイヤー・PiP・フレームキャプチャ | `PipPolicyTest` 8 件、`FrameCaptureMathTest` 11 件、`VideoTrackSupportTest` 8 件、`PlaybackStateMapperTest` 5 件、`PlaybackUrlTest` 3 件、`PixelRectTest` 5 件、`PlayerClockMathTest` 4 件、`ClockThrottleTest` 4 件 (計 48 件) | 同上 | 未記録 (第 3 波で追加。フレームキャプチャと PiP は単体テストのみ) |
| Android JVM: テンプレートの例 | `ExampleUnitTest` 1 件 (Capacitor の雛形) | 同上 | 機能の検証ではない |
| iOS: ゲートウェイ・接続先選択 (Swift Package) | `GatewayTests` 19 件、`ServerSelectionTests` 8 件 (ソース上の `func test` の数。progress.md は 17 件と記載) | `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer swift test --package-path mobile/ios/EPGSGateway` | 実施済み (件数は progress.md と要照合) |
| Web UI の型チェックとビルド | — | `cd client && npm run build` | 未記録。Web UI を変更したときに実施 |
| iOS アプリのビルド (Simulator, 署名なし) | — | `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild -project mobile/ios/App/App.xcodeproj -scheme App -sdk iphonesimulator -configuration Debug CODE_SIGNING_ALLOWED=NO build` | 実施済み (progress.md: Simulator ビルド) |
| CI (`.github/workflows/ci.yml` → `_android.yml` / `_ios.yml`) | Android: `spotlessCheck lintDebug assembleDebug testDebugUnitTest`、iOS: Swift lint / test、`xcodebuild` と simulator smoke | GitHub Actions | **未確認** (GitHub 上の実行結果は未確認と progress.md に記載) |

注意:

- 件数は 2026-11-28 にソースを数えた値 (Android は `@Test`、iOS は `func test`) で、実行結果ではありません。progress.md の件数は古い記録なので、次回の検証時に合わせてください。
- Android のテストと Gradle のタスクは、`spotlessApply` で整形してから実行してください (Kotlin の整形は Spotless / ktfmt)。

## 2. 実機・エミュレータ試験

### 2.1 試験環境

| 環境 | 内容 | 実施状況 |
| --- | --- | --- |
| Android エミュレータ | API 36、`system-images;android-36;google_apis;arm64-v8a`、AVD 名 `epgs36` | 実施済み (progress.md) |
| iOS Simulator | iPhone 18 Pro、iOS 27.2 (ad-hoc 署名でビルド) | 実施済み (progress.md) |
| Android 実機 | 未定 | 未実施 |
| iPhone / iPad 実機 | 未定 | 未実施 |
| 接続先サーバ | 実 EPGStation。認証無効 (Cloudflare 経由) で確認済み。認証有効・LAN 経由は未確認 | 一部実施 |

試験の前に、テスト用のアプリを入れてから接続先を登録します。Android で登録し直すには、利用者ガイドの 4 章のとおりアプリのデータを削除します (未検証)。

### 2.2 T1: 実サーバの表示

| 項目 | 内容 |
| --- | --- |
| 手順 | 接続後、ダッシュボード、録画一覧、番組表、サムネイル、局ロゴ、設定画面を開く。Android は `chrome://inspect`、iOS は Safari の Web インスペクタでコンソールを開き、エラーを数える |
| 合否基準 | 画面が表示される。JS コンソールのエラーが 0 件。API が失敗しない |
| 実施状況 | Android エミュレータ (API 36): **実施済み**。ダッシュボード「録画済み 24/20885」、サムネイル・局ロゴ 26/26 枚表示、API 応答 67〜181ms、Service Worker は 127.0.0.1 の origin で登録。iOS Simulator (iOS 27.2): **実施済み**。ダッシュボード・サムネイル・局ロゴ表示、コンソールのエラー 0 件。**実機: 未実施** |

### 2.3 T2: ライブ視聴 (映像)

| 項目 | 内容 |
| --- | --- |
| 手順 | 放映中の番組を開く。映像と音声が出ることを目で確認し、映像要素の再生状態を確認する (Web インスペクタで `document.querySelector('video')` の `currentTime` が進むこと、`getVideoPlaybackQuality().totalVideoFrames` が増えること) |
| 合否基準 | 30 秒以上、再生位置が進み、映像フレームが増え続ける。停止・黒画面にならない |
| 実施状況 | Android エミュレータ: **一部実施**。データ受信は確認 (NHK 総合・佐賀で buffered 74 秒)、映像フレームは 0 (ソフトウェア GPU では復号できない見込み)。ネイティブプレイヤー (設定 ON) では映像表示を確認済み (2.9 の T8)。iOS (WebView 経由): **未実施**。実機: **未実施** |

### 2.4 T3: 録画の再生

| 項目 | 内容 |
| --- | --- |
| 手順 | 録画 (TS、encoded の MP4) を再生する。途中でシークし、画質を切り替える。MPEG-2 の録画は `mpeg2toh264` 経由で再生されるかも確認する |
| 合否基準 | 再生が始まり、シーク後も再生が続く。MPEG-2 の映像が再生できる (実機で確認) |
| 実施状況 | **未実施** (Android・iOS とも) |

### 2.5 T4: バックグラウンド切替と通信量

設計の状態遷移 (映像 → 音声 → 映像) を実機で確認します。

| 項目 | 内容 |
| --- | --- |
| 前提 | ライブまたは録画の視聴画面を開き、映像が 10 秒以上流れていること |
| 手順 1 | Web インスペクタのコンソールで基準値を取る (手順案・未検証)。`await window.Capacitor.Plugins.EpgsBackgroundAudio.getStats()` の `videoBytes` / `audioBytes` / `otherBytes` を記録する。サーバ側で `GET /api/streams` の配信数を記録する |
| 手順 2 | ホームへ戻る。音声が鳴り始めた時刻 (`audioOnlyStarted` を受けた時刻) を記録する |
| 手順 3 | 60 秒そのまま待つ。その間の `videoBytes` の増分、`audioBytes` の増分、`getStats()` の `audioOnly` を記録する |
| 手順 4 | サーバ側で `GET /api/streams` を呼び、映像の配信が消えて音声 (`/aac`) の配信だけが残ることを確認する。エンコードプロセスが止まったことをサーバのログまたは管理画面で確認する |
| 手順 5 | アプリへ戻す。映像が再開するまでの秒数、録画は中断位置からの差 (秒)、ライブは配信再開までの秒数を記録する |
| 合否基準 | (a) 音声再生の開始まで 10 秒以内 (設計値)。(b) 音声へ切替後の 60 秒間の `videoBytes` の増分が 0 (切断後に映像の転送が止まる)。(c) `audioBytes` の増分が 60 秒あたり約 960,000 byte (128kbps の理論値 ±10%)。(d) 復帰後、映像が再開して再生位置が進む。(e) サーバの映像配信数が 0 になり、音声の配信数が 0 に戻る |
| 実施状況 | Android エミュレータ (API 36) で **1 回実施** (progress.md の実測): HOME から音声要求まで約 2.7 秒。映像の切断は音声要求の約 1 秒後で、以後の映像転送は 0 byte。通信量は映像視聴中 25.8MB / 14 秒 (約 14.7Mbps) に対し、音声のみ 428KB / 26.75 秒 (128kbps)。フォアグラウンド復帰は音声停止と同時に映像を再接続 (0.5 秒後に配信開始、13 秒で 371 フレーム)。**iOS: Simulator で 1 回実測** (背景化 1 秒後に音声要求、音声再生後に映像接続を切断、復帰で映像を再接続 0.5 秒。progress.md の iOS バックグラウンド音声の行)。**実機: 未実施**。**ロック画面の操作・電話着信・イヤホンの抜き差し: 未実施** |

### 2.6 T5: LAN と外部の切替

| 項目 | 内容 |
| --- | --- |
| 手順 | (a) LAN URL をサーバへ到達できる値にして起動し、通信先が LAN になることを確認する (ゲートウェイの上流 URL をログで確認)。(b) LAN URL を到達できない値にして起動し、外部 URL になることを確認する。(c) 起動後に Wi-Fi を切り替え (LAN に届く状態と届かない状態を切り替える)、1 秒の待ちの後に上流が選び直されることを確認する。(d) 初回登録時の指紋と違うサーバが LAN URL で応答する状態を作り、外部 URL が選ばれることを確認する |
| 合否基準 | (a) から (d) のそれぞれで想定どおりの URL を使う。(a) と (b) は起動から最初の応答まで 2 秒 (要求の待機上限) 以内 |
| 実施状況 | **未実施**。実装は済み (起動時の判定、指紋の照合、ネットワーク変化での再判定。progress.md 第 2 波)。実ネットワークでの切替は未確認 |

### 2.7 T6: 接続設定の入力検証

| 項目 | 内容 |
| --- | --- |
| 手順 | 次の組み合わせで保存を試す: (a) 外部 URL が `ftp://` や空、(b) 認証情報を入れた平文の公開 HTTP、(c) 認証情報を入れた `192.168.x.x` の HTTP、(d) CF の ID だけ入力、(e) Basic のユーザー名だけ入力、(f) クエリやユーザー情報付きの URL |
| 合否基準 | (a)、(b)、(d)、(e)、(f) は保存されずエラーが出る。(c) は保存される。認証情報を入れない平文 HTTP は (b) 以外で保存される (仕様どおり、3.1 章参照) |
| 実施状況 | Android: 検証ロジックの JVM テスト (`ConnectionUrlTest` 4 件) は実施済み。画面での手動確認は**未実施**。iOS: 画面での手動確認は**未実施** |

### 2.8 T7: Cloudflare Access (Service Token)

| 項目 | 内容 |
| --- | --- |
| 手順 | 実 Cloudflare Access の背後のサーバに対し、Service Token を登録して接続する。Token なしでは接続できないことも確認する。ゲートウェイが付与したヘッダーがサーバへ届いていることを確認する |
| 合否基準 | Token ありで API が応答し、Token なしでは Cloudflare のログインへ転送される (アプリは 401 を返す) |
| 実施状況 | **未実施** (progress.md: CF Access 実環境は未検証) |

### 2.9 T8: ネイティブプレイヤー (実験的)

| 項目 | 内容 |
| --- | --- |
| 前提 | 設定「ネイティブプレイヤーを使う (実験的)」を ON にする (既定は OFF)。ライブ視聴を開く |
| 手順 | (a) 映像枠に映像が出ること、視聴画面の操作バーが映像の上に重なることを確認する。(b) Android は MPEG-2 の HW デコーダが無い端末で `m2tsll` の経路へ切り替わることを確認する。(c) iOS は HLS の準備が整ってから再生されることを確認する。(d) 設定を OFF にすると従来の Web プレイヤーに戻ることを確認する。(e) 数分再生し、再生位置の進みと映像が止まらないことを確認する |
| 合否基準 | (a) と (d) が成り立つ。(e) は 5 分間、再生位置が進み続けること (数値の基準は暫定案) |
| 実施状況 | Android エミュレータ (API 36): 映像枠への描画と操作バーの重なりは**実施済み**。H.264 TS を単体で再生した測定では 7.8 秒で 234 フレーム・ドロップ 0。MPEG-2 の `NO_DECODER` 通知は確認済み。iOS Simulator: 実サーバのライブ HEVC 1080p で位置が実時間で進むことを確認 (ドロップ 0、2.7Mbps)。(e) の長時間: **未実施**。**実機: 未実施** |

### 2.10 T9: ピクチャ・イン・ピクチャ (PiP)

| 項目 | 内容 |
| --- | --- |
| 手順 | (a) Android: 視聴中にホームへ戻り、PiP 窓に入ることを確認する。PiP 中は映像だけが表示されることを目で確認する。PiP 中も映像の配信が続くことを確認する。(b) iOS: ネイティブプレイヤー使用時に PiP を開始し、2 秒以内に始まることを確認する。PiP を閉じて背景へ出たとき、背景音声へ移ることを確認する |
| 合否基準 | (a) と (b) の各項目が想定どおり |
| 実施状況 | Android エミュレータ: PiP への移行と映像の配信の継続は**実施済み** (progress.md)。**PiP 中の映像のみ表示の見え方は未実施**。iOS: **未実施** (ビルドのみ)。**実機: 未実施** |

### 2.11 T10: フレームキャプチャ

| 項目 | 内容 |
| --- | --- |
| 手順 | ネイティブプレイヤーで再生中にキャプチャを要求し、JPEG を保存して画像内容 (映像が写っていること) を確認する。キャプチャ中も再生が続くことを確認する。所要時間 (ms) を記録する |
| 合否基準 | 画像が取得でき、映像が写っている。再生が止まらない。所要時間を数値で記録する |
| 実施状況 | iOS Simulator: **実施済み** (1920x1080 の JPEG を 252ms で取得、再生は継続、画像内容を確認)。Android: **未実施** (ビルドと単体テストのみ)。**Web UI からはまだ呼べない** (通常の画面操作では試せない) |

### 2.12 T11: Cloudflare Access ブラウザログイン

| 項目 | 内容 |
| --- | --- |
| 前提 | Cloudflare Access で保護された EPGStation。接続先には Service Token を入れず、ブラウザログインだけで認証する構成 |
| 手順 | (a) 接続先を登録して接続し、Access のログイン画面が認証画面で開くことを確認する。(b) ログイン後に Web UI が読み込まれ、API が応答することを確認する。(c) アプリを終了して起動し直し、Cookie の有効期限内は再ログインを求められないことを確認する。(d) Cookie の期限が切れた後に認証画面が再び開くことを確認する |
| 合否基準 | (a)、(b)、(d) が成り立つ。(c) は Cookie の有効期限内であること |
| 実施状況 | **未実施**。実装は Android・iOS とも済み。Cloudflare 実環境では未確認 |

## 3. 長時間耐久試験

映像視聴・チャンネル切替・シーク・バックグラウンド切替を長く繰り返し、メモリ・CPU・発熱・通信量の変化と、操作の失敗や配信の取り残しを確かめます。

### 3.1 共通の準備と計測項目

| 項目 | Android | iOS / iPadOS |
| --- | --- | --- |
| CPU・メモリ | Perfetto (`adb shell perfetto` で trace を取り、プロセス `io.github.stuayu.epgstation` を見る)。Android Studio の Profiler でも可 | Instruments の Activity Monitor (CPU・メモリ)、Allocations |
| 発熱 | `adb shell dumpsys thermalservice` の Thermal Status | Instruments の Energy Log など (手順案・未検証) |
| 通信量 | 基準値と経過後の値を `getStats()` で記録 (2.5 の手順 1) | 同左 |
| 配信の取り残し | `GET /api/streams` の件数 | 同左 |
| クラッシュ | `adb logcat` と `adb shell dumpsys dropbox` | Xcode の Devices and Simulators のクラッシュログ |

計測は 2 時間ごとの定点 (視聴開始から一定時間後) に行い、値を表にして残します。

### 3.2 耐久 (2h / 8h / 24h)

| 項目 | 内容 |
| --- | --- |
| 手順 | 放映中の 1 チャンネルを映像で流し続ける (録画の場合は 1 本をループ再生)。2 時間、8 時間、24 時間それぞれ別の試行として行う |
| 合否基準 (暫定案) | (a) クラッシュ 0 件。(b) メモリ: 30 分時点の値からの増分が、2 時間時点より 8 時間・24 時間時点で有意に増え続けない (目安: 8 時間と 2 時間の差が 100 MB 以内)。(c) 発熱: Android の Thermal Status が SEVERE (3) に達しない。(d) 映像が止まる時間が 1 回あたり 10 秒を超えない |
| 実施状況 | **未実施** |

### 3.3 チャンネル切替 100 回

| 項目 | 内容 |
| --- | --- |
| 手順 | 視聴画面で別チャンネルへ切り替える操作を 100 回繰り返す。各切替で映像が出るまでの秒数を記録する |
| 合否基準 (暫定案) | (a) 失敗 0 回 (映像が出ない・エラーにならない)。(b) 映像が出るまでの中央値を記録し、後半 50 回の中央値が前半の 1.5 倍を超えない。(c) 最後に `GET /api/streams` の映像配信が 1 本 (視聴中のもの) に戻る。切替のたびに配信が残っていないこと (漏れ 0) |
| 実施状況 | **未実施** |

### 3.4 シーク 100 回

| 項目 | 内容 |
| --- | --- |
| 手順 | 録画の再生中に、ランダムな位置へ 100 回シークする (シークバーの操作、または映像要素の `currentTime` の設定)。シーク後に再生が続くことを確認する |
| 合否基準 (暫定案) | (a) 失敗 0 回 (再生が止まったまま戻らない)。(b) シーク後の位置が目標から ±2 秒以内。(c) 最後に映像の配信が 1 本だけ残る |
| 実施状況 | **未実施** |

### 3.5 バックグラウンド切替 100 回

| 項目 | 内容 |
| --- | --- |
| 手順 | 視聴画面でホームへ出て、30 秒待ち、アプリへ戻る、を 100 回繰り返す。各回の `audioOnlyStarted` と `resumeVideo` の有無を記録する |
| 合否基準 (暫定案) | (a) 切替失敗 0 回 (音声が鳴らない・映像が戻らない)。(b) `resumeVideo` の数が試行数と一致する。(c) 最後に映像の配信が 1 本、音声の配信が 0 本。(d) Android: `adb shell dumpsys activity services io.github.stuayu.epgstation` で、フォアグラウンドサービスが残っていない。(e) 60 秒あたりの音声の通信量が 2.5 の基準 (c) を満たし続ける |
| 実施状況 | 一部実施 (Android エミュレータで 100 回。詳細は progress.md 第 3 波)。41〜50 回の間に WebView の renderer がクラッシュしてアプリが終了し、以後はプロセス再起動後に視聴画面へ戻らず、音声切替は 100 回中 47 回だけ完了。(a) を満たさず**不合格**、修正中。再試験は**未実施**。iOS: **未実施**。実機: **未実施** |

## 4. 試験結果の記録

試験ごとに次を残します。

- 日付、環境 (端末名、OS バージョン、アプリのビルド、サーバのバージョン `GET /api/version`)
- 手順の通りに実施したか。逸脱があれば理由
- 測定値 (数値で。件数・秒・byte・発熱の状態など)
- 合否と、不合格のときの症状・ログの場所

結果を「直った」「動く」と書く場合は、どの値を測ってそう言えるのかを併記してください。単体テストが通ったことは、実機での動作の根拠にはなりません。
