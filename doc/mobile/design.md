# EPGStation モバイルアプリ (Android / iOS / iPadOS) 設計書

状態: **Phase 0 (設計) 完了 / Phase 1〜3 着手** (Phase 3 のネイティブプレイヤーは実験機能として Web UI から使える。既定 OFF)。本書は設計判断とその根拠の正。実装の進捗は [progress.md](progress.md)。

- 設計・レビュー: 指示役 (Opus)。実装: Codex (gpt-6.1-terra / effort medium)
- 調査の一次資料: Phase 0 のコード調査 (本書末尾「調査結果の要点」)。プラットフォーム挙動は**実機未検証**のものを「仮説」と書く

## 1. 目的と最重要制約

- 既存 Web UI (`client/`) を**コピーせずそのまま**アプリに同梱する。Web 版の改修がそのままアプリへ反映される構成にする
- Web 版の機能・挙動を変えない。既存コードへの変更は最小限
- 映像データを JS Bridge で転送しない。Bridge は命令と状態だけ
- 長時間再生の CPU・メモリ・発熱、サーバ側のトランスコード負荷を抑える

## 2. 中核の設計判断: ネイティブ「ローカルゲートウェイ」

### 2.1 問題

調査で、Web UI は**配信元と API サーバが同一オリジン**である前提で書かれていると分かった
(相対 URL `./api`、`location.origin`、ページ pathname から導く `subDirectory`、Cookie `SameSite=Lax`、
media token の allowlist がロゴ・サムネイル・WebSocket・`streamfiles` を含まない、など。60 箇所以上)。
Capacitor の既定 (`https://localhost` / `capacitor://localhost` から配信) にすると、これらがすべてアプリ自身を指す。

加えて要件の認証 (Cloudflare Access の Service Token / Managed OAuth / Basic / カスタムヘッダー) は
**ヘッダー付与**を要する。WebView の `<img>` `<video>` WebSocket、AVPlayer は任意ヘッダーを付けられない
(AVPlayer の `AVURLAssetHTTPHeaderFieldsKey` は非公開 API のため使用禁止)。

### 2.2 採用: アプリ内ローカル HTTP ゲートウェイ

ネイティブ側で `127.0.0.1:<サーバごとのポート>` に小さな HTTP サーバを立て、次の 2 役を持たせる。

1. **同梱 Web 資材の配信**: `client/dist` をアプリに同梱し、ゲートウェイが `/` で返す
2. **EPGStation サーバへのリバースプロキシ**: `/api/**`、`/streamfiles/**`、`/socket.io/**`、
   データ放送 / SNS の WebSocket、サムネイル等を、登録された接続先 (LAN / 外部 URL + `subDirectory`) へ転送する。
   転送時に**認証情報 (Cookie jar / Bearer / CF Access ヘッダー / Basic) をネイティブ側で付与**する

WebView はゲートウェイを開く。Web UI から見ると「EPGStation と同一オリジン」なので、**URL 解決のコードは無変更**で動く。

```mermaid
flowchart LR
    subgraph APP["アプリ"]
        WV["WebView<br/>(既存 Vue UI そのまま)"]
        NP["ネイティブプレイヤー<br/>AVPlayer / Media3"]
        GW["ローカルゲートウェイ<br/>127.0.0.1:port<br/>静的資材 + 逆プロキシ"]
        CS[("SecureCredentialStore<br/>Keychain / Keystore")]
        WV -- "同一オリジン (Cookie: 起動ごとの secret)" --> GW
        NP -- "X-EPGS-Gateway-Secret" --> GW
        GW --- CS
    end
    GW -- "HTTPS + CF Access / EPGStation 認証" --> CF["Cloudflare Access<br/>(任意)"] --> EPG["EPGStation サーバ"]
    GW -- "LAN 直結" --> EPG
```

### 2.3 この方式で解決すること

| 課題 | 解決 |
| --- | --- |
| 60 箇所以上の同一オリジン前提 | ゲートウェイが同一オリジンを提供。Web UI の URL 組み立ては無変更 |
| CORS / SameSite | 発生しない (WebView ↔ ゲートウェイは同一オリジン、上流はネイティブ HTTP クライアント) |
| `<img>` `<video>` WebSocket に認証ヘッダーを付けられない | ゲートウェイが上流へ付与 |
| AVPlayer に任意ヘッダーを付けられない | ゲートウェイ URL を渡すだけ。認証はゲートウェイが付与 |
| HttpOnly トークンを JS から隠す | 上流 Cookie はネイティブの jar に保存し、**WebView へは渡さない** (`Set-Cookie` を剥がす) |
| subDirectory | ゲートウェイがローカル `/` ↔ 上流 `/<subDirectory>/` を写像。Web UI 側の `getSubDirectory()` は空のまま正しい |
| LAN / 外部の自動切替 | ゲートウェイの上流選択だけで切り替わる。WebView は再読込不要 |
| Service Worker / オフライン保存 | `http://127.0.0.1` は secure context なので SW・Cache Storage・IndexedDB が既存のまま動く (仮説・PoC 対象) |

### 2.4 セキュリティ

- `127.0.0.1` のみに bind (`0.0.0.0` 禁止)。ポートは**サーバごとに固定** (6 章: オリジン分離のため)、衝突時のみ再割当
- **起動ごとのランダム secret (256bit)** を必須にする。WebView には HttpOnly Cookie (`epgs_gw`, Path=/, SameSite=Strict) として
  ネイティブから直接注入、ネイティブプレイヤーは `X-EPGS-Gateway-Secret` ヘッダー。secret が無い要求は 403。
  同じ端末の他アプリからの接続を拒否するため
- 上流 TLS 検証は OS 既定のまま (無効化しない)
- 上流へ送る認証情報は**接続先のオリジン単位**でのみ付与。上流からのリダイレクトが別オリジンを指すときは認証ヘッダーを落とす
- 認証情報・secret・Cookie はログに出さない (ゲートウェイのログはパスのクエリ `token=` も伏せる)
- Capacitor Bridge はゲートウェイのオリジンだけに公開する。認証用の外部ページ (CF Access ログイン) は
  **別の WebView / システムブラウザ**で開き、Bridge を持たせない

### 2.5 実装方針 (両 OS)

- 非アップグレード要求: OS の HTTP クライアント (Android: OkHttp、iOS: URLSession) で上流へ転送。
  レスポンス本文は**ストリーミングで中継**し全体をメモリに載せない (Range / chunked / 長時間の TS をそのまま流す)。
  クライアント切断時は上流要求をキャンセルする
- WebSocket (`Upgrade: websocket`): 上流と生ソケットで双方向に中継 (socket.io / データ放送 / SNS)
- HTTP サーバ: Android は `java.net.ServerSocket` ベースの最小実装 (外部依存なし)、
  iOS は `Network.framework` の `NWListener` (外部依存なし)。HTTP/1.1 の要求ヘッダー解析のみ自前で行う
- Capacitor の `server.url` をゲートウェイ URL へ実行時に差し替える (Android: `Bridge.Builder` の config、
  iOS: `CAPBridgeViewController` の `instanceDescriptor()`)。**仮説・PoC 最優先項目**

### 2.6 不採用とした案

| 案 | 不採用の理由 |
| --- | --- |
| Web UI 全体に接続先解決層を入れ、`https://localhost` から直接上流へ | 60 箇所以上の改修、Cookie の SameSite=None 化とサーバ CORS (credentials) 変更が必要。それでも `<video>`/WebSocket にヘッダー認証を付けられず Service Token が成立しない |
| CapacitorHttp (fetch/XHR のネイティブ化) | REST しか救えない。`<img>` `<video>` WebSocket は対象外 |
| Android `shouldInterceptRequest` | POST 本文と WebSocket を扱えない。iOS に同等手段が無い (WKURLSchemeHandler は http(s) 不可) |
| リモート URL を WebView で直接表示 | 同梱方式の要件に反する。CF Access の Service Token が使えない |

## 3. 認証基盤

### 3.1 構成

```
AuthenticationManager (接続先ごと)
  └─ AuthProvider[] (順に適用、多段可)
       ├─ CloudflareAccessServiceTokenProvider  CF-Access-Client-Id / -Secret ヘッダー
       ├─ CloudflareAccessBrowserProvider      CF_Authorization Cookie (認証専用 WebView で取得)
       ├─ CloudflareAccessManagedOAuthProvider  Authorization Code + PKCE (システムブラウザ) → cf-access-token
       ├─ BasicAuthProvider                     Authorization: Basic
       ├─ BearerTokenProvider / CustomHeaderProvider
       └─ (EPGStation 標準認証は Web UI の既存ログイン画面がそのまま動く。セッション Cookie はゲートウェイの jar)
SecureCredentialStore: iOS Keychain / Android Keystore + EncryptedFile。キーは serverId + providerId
```

- 適用順: 前段 (リバースプロキシ認証: CF Access / Basic) → 後段 (EPGStation セッション)。
  `Authorization` ヘッダーの競合 (Basic と Bearer) は設定時に検出して保存させない
- 上流が CF Access のログイン画面 (302 → `*.cloudflareaccess.com`、または `cf-access-*` 応答) を返したら
  ゲートウェイは**HTML を WebView へ流さず** 401 相当 + 状態通知 (`authRequired`) を Bridge で送る。
  アプリは再認証 UI を出す。再認証後、再生中のストリームは再接続で復旧する
- 変更系 API (POST/PUT/DELETE) はゲートウェイで自動再試行しない

### 3.2 Cloudflare Access の各方式 (公式情報に基づく)

- **Service Token**: 公式に `CF-Access-Client-Id` / `CF-Access-Client-Secret` ヘッダー。最も確実。アプリには埋め込まず利用者が登録
- **通常ログイン (ブラウザ)**: 認証専用 WebView で Access のログインページを開き、`CF_Authorization` Cookie を取得して jar へ保存。
  Google は埋め込み WebView での OAuth を禁止しているため、IdP が Google の場合はこの方式が使えない。その場合は Managed OAuth へ誘導する
- **Managed OAuth**: Cloudflare Access のオプトイン機能 (open beta)。RFC 9728 の discovery、RFC 7591 の動的クライアント登録、
  PKCE (S256、`token_endpoint_auth_method: none`)、refresh token あり。モバイルは ASWebAuthenticationSession / Custom Tabs。
  公式ドキュメントで「返るトークンが JWT か opaque か」の記述が食い違っているため、**実装前に実環境で確認する** (PoC 項目)
- **Binding Cookie (`CF_Binding`)** が有効なアプリでは Cookie 方式の取得物を一式保存する。CLI トークン方式は binding cookie と非互換の報告あり
- 動画配信を Cloudflare 経由で行うことの利用規約上の扱いは利用者の責任範囲。ドキュメントで WARP / VPN / LAN 直結を案内する

## 4. 再生アーキテクチャ

### 4.1 段階方針

1. **Phase 2 (まず動かす)**: WebView 内の既存プレイヤー (DPlayer + hls.js / mpegts.js / mpeg2toh264) をそのまま使う。
   ゲートウェイ経由で全機能 (実況・字幕・データ放送・SNS・キャプチャ) が Web 版と同一コードで動くことを確認する。
   キャプチャの canvas 汚染も同一オリジンなので起きない
2. **Phase 3 (性能)**: ネイティブプレイヤーをオプションとして追加。映像は WebView の背面のネイティブ Surface に描画し、
   WebView を透過させて既存の UI を重ねる。**実装状況**: 設定「ネイティブプレイヤーを使う (実験的)」(既定 OFF、ライブのみ) で有効。
   Android は ExoPlayer、iOS は AVPlayer。ライブ実況は canvas で重ねる (実機未検証)。字幕の重ね合わせは未実装 (progress.md 第 3 波)

### 4.2 PlaybackEngine 抽象

`client/src/player/` に置く (既存 `BaseVideo.ts` を一度に書き換えない)。

```ts
interface PlaybackEngine {
  load(source: PlaybackSource): Promise<void>;
  play(): Promise<void>; pause(): void; stop(): void;
  seek(sec: number): void; setRate(rate: number): void;
  getClock(): PlaybackClock;          // 実況・字幕の同期基準
  setAudioTrack(id: string): void;
  setQuality(profileId: string): Promise<void>;
  captureFrame(opt: CaptureOption): Promise<CapturedFrame>;
  getStats(): PlaybackStats;          // 取れない値は undefined (推測値を入れない)
  on(ev: PlaybackEvent, cb): () => void;
  dispose(): void;
}
```

- **実装状況**: 下記の interface と `client/src/player/` は**未導入**。ネイティブ経路は `client/src/components/video/NativeVideo.vue` と `client/src/platform/NativePlayer.ts` に直接実装し、DPlayer 側 (`VideoContainer.vue`) から分岐している。抽象化は実況・字幕の重ね合わせを足す段で検討する
- `WebPlaybackEngine`: 既存 DPlayer を包む。**最初の実装はここ**。`BaseVideo.ts` の責務 (調査結果 3 章の表) のうち
  DPlayer 非依存の部分 (実況の時刻計算・キャプチャ合成・音声選択ロジック・チャプター) を順に `player/managers/` へ移す
- `NativePlaybackEngine`: Capacitor プラグイン `EpgsPlayer` (Swift / Kotlin) を呼ぶ。状態は 250ms 以下の間隔ではなく
  **イベント駆動 + 1 秒周期の時計同期**で JS へ返し、JS 側は `performance.now()` で補間する (Bridge 負荷を抑える)
- 実況・字幕は `PlaybackClock` (再生位置 + 状態: playing / paused / buffering / seeking) だけを見る。
  WebView のタイマー単独で進めない

### 4.3 MPEG-2 TS

- Android: `MediaCodecList` で `video/mpeg2` のデコーダ・HW 判定 (`isHardwareAccelerated()`) とプロファイル・レベルを取得し、
  Media3 (`TsExtractor` は MPEG-2 映像・AAC を扱える) で元 TS を Direct Play。実際に使われたデコーダ名を統計に出す
- iOS: AVFoundation は MPEG-2 TS の MPEG-2 映像を HW デコードしない前提。既存の `mpeg2toh264` (WebView) か
  サーバ側トランスコードを使う
- 選択は既存サーバの `PlaybackPolicyResolver` + クライアント能力申告 (`ClientCapabilities`) の延長で行う。
  アプリはネイティブ能力 (MPEG-2 HW 等) を capability として申告するだけにし、選択ロジックを二重に持たない

## 5. バックグラウンド再生と音声専用配信

### 5.1 サーバ: 音声専用コンテナ `aac`

既存 `StreamProfileManageModel.buildCmd()` は映像を必ず含むため、新しいコンテナ種別を足す。

- API: `GET /api/streams/live/{channelId}/aac?audioTrack=&bitrate=`、
  `GET /api/streams/recorded/{videoFileId}/aac?ss=&audioTrack=&bitrate=`。`Content-Type: audio/aac` (ADTS) を chunked で返す
- コマンド: `-vn -sn -dn` + 既存の音声選択プレースホルダ (`%AUDIOMAP%` 系 / `%DUALMONOMODE%`)。
  `bitrate` 未指定かつ音声フィルタ不要なら `-c:a copy` (放送 AAC そのまま、サーバ負荷ほぼ 0)、
  指定時 (64/96/128/192 kbps) や dual-mono 分離時は `-c:a aac -b:a <n>k`
- ライブは `LiveStreamSourceManageModel` の上流共有 (channelId 単位 lease) に乗るので、
  映像配信と同時に開いてもチューナーを二重確保しない。映像 → 音声切替は「音声を開いてから映像を閉じる」順で無音を避ける
- HLS 音声専用は ADTS で不足が判明した場合の次段 (AVPlayer は ADTS の progressive 再生に対応するため、まず ADTS)

### 5.2 アプリの状態遷移

```
映像視聴 ──(バックグラウンド/画面ロック, 設定 ON)──▶ 音声専用 ──(復帰)──▶ 映像視聴
   │                                                     ▲
   └──(PiP)──▶ 映像維持                    手動「音声のみ」ボタン ┘
```

- 音声専用はネイティブ (iOS: AVPlayer + AVAudioSession `.playback` + MPNowPlayingInfoCenter / MPRemoteCommandCenter、
  Android: Media3 `MediaSessionService` + foreground service) で再生する。WebView/JS が休止しても続く
- 切替後、旧映像ストリームの要求を閉じ (ゲートウェイがクライアント切断 → 上流キャンセル)、サーバの映像エンコードを止める。
  **映像転送が止まったことはゲートウェイのバイトカウンタで確認する** (統計画面にも出す)
- 録画は再生位置、ライブは放送時刻を引き継ぐ
- **切替はネイティブが主導する** (バックグラウンドでは WebView の JS が止まり得るため)。Android の実装状態遷移:
  1. 視聴画面が `setPlaybackContext()` で視聴対象 (aac の audioPath・番組名・局名) を登録し、録画は `updatePosition()` を 5 秒間隔で送る。画面を離れると `clearPlaybackContext()`
  2. `MainActivity.onStop` で、context があり設定 (`enabled`、既定 ON) が有効なら `BackgroundAudioService` (Media3 `MediaSessionService` + foreground service `mediaPlayback`) を起動し、ゲートウェイ経由の aac URL (bitrate は設定値、録画は `ss=<現在位置>`) を ExoPlayer で再生する。secret は `X-EPGS-Gateway-Secret` ヘッダー
  3. ExoPlayer が再生状態になった時点でゲートウェイが映像ストリーム接続 (`/api/streams/` で `/aac` 以外、`/streamfiles/`) を強制切断し (`audioOnlyStarted` を JS へ通知)、サーバのエンコードを止める。10 秒以内に再生状態にならなければ中止して映像を維持する
  4. `MainActivity.onStart` で音声を止め、`resumeVideo { positionSec }` を JS へ送る (録画は開始位置 + 音声の再生経過、ライブは位置なし)。Web UI は視聴画面の VideoContainer を再生成して映像へ戻す
  5. ゲートウェイは中継バイトを映像 / 音声 / その他に分けて数え、`getStats()` で返す
- 設定 (端末ローカル): バックグラウンド再生 / 自動音声化 / Wi-Fi・モバイル別 / 音質 / 復帰時映像 / PiP 優先

## 6. 複数サーバ・接続先

- `ServerProfile { id, name, lanUrl?, externalUrl, subDirectory, authProviders[], priority }` をネイティブに保存 (秘密は Keychain/Keystore)
- 上流選択: LAN URL へ短いタイムアウトで `GET /api/version` → 成功かつ**サーバ同一性** (初回登録時に得た識別子と一致) を確認できたら LAN、
  それ以外は外部 URL。ネットワーク変化 (Capacitor Network / OS コールバック) で再判定
- WebView のオリジン (127.0.0.1:port) はサーバごとに**別ポート**にする。localStorage / IndexedDB / Cache Storage が
  サーバ間で混ざらない (オリジン分離)。ポートはサーバごとに固定値を保存して再利用する (毎回ランダムにすると保存データが消えるため)。secret は起動ごと

## 7. ビルド・CI

- `mobile/` に Capacitor プロジェクト (独立 `package.json`、`webDir` は `../client/dist`)。ルートの既存 scripts・Docker・CI job は変更しない
- ルート `package.json` に `build:web` / `build:android` / `build:ios` / `build:all` を**追加のみ**
- `.github/workflows/ci.yml` から Android / iOS の再利用 workflow を呼ぶ: Android (ubuntu, JDK 21, assembleDebug + unit test)、iOS (macos, xcodebuild 未署名 simulator build)。
  署名は Secrets がある場合だけ実行する別 job
- 依存は版を固定 (Capacitor 8.6.2 — 調査時点で 2 週間以上前の最新安定版)
- 最低 OS: Android 7.0 (API 24、Capacitor 8 の既定 minSdk)、iOS 15 (Capacitor 8 の既定)。PoC で Media3 の要件と突き合わせて確定

## 8. 機能互換性マトリクス (目標と現状)

凡例: ✅ 実装・検証済 / 🟡 実装済・未検証 / ⏳ 予定 / — 対象外

| 機能 | Web | Android (WebView 経由) | iOS (WebView 経由) | ネイティブプレイヤー |
| --- | --- | --- | --- | --- |
| 番組表・予約・録画一覧・ルール | ✅ | 🟡 (ダッシュボード・録画一覧の表示のみ確認) | 🟡 (ダッシュボードの表示のみ確認) | — |
| EPGStation 標準ログイン | ✅ | ⏳ (認証有効のサーバで未確認) | ⏳ | — |
| CF Access Service Token | — | 🟡 (Cloudflare 実環境は未確認) | 🟡 (同左) | 🟡 (ゲートウェイが付与) |
| CF Access ブラウザログイン | — | 🟡 (Cloudflare 実環境は未確認) | 🟡 (同左) | 🟡 (同左) |
| CF Access Managed OAuth | — | ⏳ | ⏳ | ⏳ |
| ライブ / 録画再生 (DPlayer) | ✅ | 🟡 (ライブは映像フレーム 0、録画は未確認) | ⏳ | — |
| MPEG-2 Direct Play (HW) | mpeg2toh264 | ⏳ mpeg2toh264 | ⏳ mpeg2toh264 | 🟡 Android のみ (HW デコーダが無ければ m2tsll。実機未確認) |
| 実況・字幕・データ放送 | ✅ | ⏳ (同一コード) | ⏳ | ⏳ 未対応 (画面に注記) |
| キャプチャ・SNS 添付 | ✅ | ⏳ | ⏳ | 🟡 Web UI から実況合成・SNS 添付・保存・共有へ接続。統合後は実機未確認 (iOS ネイティブ層単独は Simulator で JPEG 取得) |
| 音声専用配信 (サーバ) | — | 🟡 (上流を差し替えた環境で確認、サーバの `/aac` 未デプロイ) | ⏳ | — |
| バックグラウンド音声 | — | 🟡 (エミュレータで 1 回実測) | 🟡 (Simulator で実測) | — |
| PiP | ブラウザ依存 | 🟡 (エミュレータで映像の継続を確認。映像のみ表示は未検証) | 🟡 (ビルドのみ) | — |
| オフライン保存 | ✅ | ⏳ (SW が動けば既存のまま) | ⏳ | ⏳ ネイティブダウンロード |
| 複数サーバ・LAN/外部切替 | — | 🟡 (指紋確認・ネットワーク変化での再判定は実装、実環境未確認) | 🟡 (同左) | — |

## 9. 実装フェーズとタスク分割

| フェーズ | 内容 | 担当 / 検証 |
| --- | --- | --- |
| P1-a | サーバ: 音声専用コンテナ `aac` (ライブ / 録画) + テスト + ドキュメント | Codex。ffprobe で出力が音声のみ・AAC であることを実測 |
| P1-b | `mobile/` 雛形 + Android ゲートウェイ (静的配信 + HTTP/WS 逆プロキシ + secret) + 単体テスト | Codex。ローカルで `assembleDebug` と JVM テスト、ゲートウェイを実サーバ相手に curl で検証 |
| P1-c | iOS ゲートウェイ (Swift) | Codex。ローカルに Xcode が無いため CI の macOS ランナーで検証 (未検証の明示) |
| P2 | 接続先管理 UI (ネイティブ設定画面 → WebView 起動)、認証プロバイダ、SecureCredentialStore | |
| P3 | PlaybackEngine 抽象 + WebPlaybackEngine、ネイティブプレイヤー (Android 先行) | |
| P4〜7 | 指示書 Phase 4〜7 | |

同じファイル群を触るタスクは並列にしない。P1-a (`src/`, `api.yml`) と P1-b (`mobile/`) は独立なので並列実行する。

## 10. 調査結果の要点 (Phase 0)

- 同一オリジン依存: `RepositoryModel.ts:23-38` (`baseURL: './api'`)、`SocketIOModel.ts:57-74`、`Util.ts:113-115` (`getSubDirectory()` は pathname 由来)、
  ロゴ・サムネイル・配信 URL・データ放送 / SNS WebSocket など多数 → 2 章の判断根拠
- セッション Cookie `HttpOnly; SameSite=Lax; Path=<subDirectory>` (`src/model/auth/SessionCookie.ts:17-28`)、
  HTTP CORS は credentials 非対応 (`ServiceServer.ts:118-119`)
- media token の allowlist (`AuthGuard.ts:63-86`) はロゴ・サムネイル・WebSocket・`original` を含まない
- `BaseVideo.ts` (2,636 行) は DPlayer 生成・画質・音声・字幕・実況・キャプチャ・データ放送・ショートカットを兼務。
  実況時刻 (`RecordedJikkyoSync.ts`)・キャプチャ計算 (`CaptureUtil.ts`) は既に DOM 非依存の純粋関数
- 音声専用経路は存在しない。`buildCmd()` は映像必須 (`StreamProfileManageModel.ts:242-257,316-352`)
- オフライン元 TS 再生は Service Worker の Range 合成に依存 (`serviceWorker.template.js:11-82`)

## 参考 (公式情報)

- Cloudflare Access Managed OAuth: https://blog.cloudflare.com/managed-oauth-for-access / https://developers.cloudflare.com/cloudflare-one/access-controls/authenticate-agents/
- Cloudflare Access CLI 認証: https://developers.cloudflare.com/cloudflare-one/tutorials/cli/
- Capacitor 8 (npm `@capacitor/core` 8.6.2, 2026-11-12)
