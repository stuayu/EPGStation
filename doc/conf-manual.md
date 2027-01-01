# config.yml 詳細マニュアル

## 初回起動時のテンプレート

初回起動時、OS に合う `config/config.yml.template` または `config/config-win.yml.template` が
`config/config.yml` へコピーされます。コピー後もコメントアウトされていない行は有効な設定として使われます。

テンプレートは追加の DB サーバーが不要な SQLite を選び、録画先には EPGStation 配下の `recorded` を使います。
Linux / macOS では Mirakurun の Unix socket、Windows では `http://localhost:40772` を接続先の例として有効にしています。
録画後エンコードには汎用の `libx264`、配信にはソフトウェアエンコードの H.264 / AAC プロファイルを有効にしています。
配信プロファイルをすべて削除すると、Web UI からライブ視聴・録画再生の選択肢が消えます。
初回は Web ポート `8888`、Mirakurun の接続先、`ffmpeg` と `ffprobe` が PATH から実行できることを確認してください。録画先を変える場合は
`recorded` 配列の `path` を編集します。MySQL、外部コマンド、ハードウェアエンコーダの例はコメントのままです。
必要なときだけ該当例を有効にし、自分の環境に合わせて値を変更してください。

4K (BS4K / CS4K) の HEVC 10bit 映像は、有効な H.264 配信プロファイルで 1080p 以下・`yuv420p` の 8bit に変換します。
HDR HLG から SDR への色変換は素材に応じた判定が必要です。手書き cmd に `tonemap` を無条件で足すと、SDR 番組の色が壊れるため行っていません。

このテンプレート変更はこれから生成する設定ファイルにだけ適用されます。既にある `config/config.yml` は
自動で書き換わりません。

## コンフィグ逆引きレシピ

- [基本設定](#基本設定)
    - [EPGStation の待ち受けポートを変えたい](#port)
    - [EPGStation の Socket.IO 待ち受けポートを変えたい](#socketioport)
    - [クライアントが接続に使用する Socket.IO ポートを変えたい](#clientsocketioport)
    - [Mirakurun の設定](#mirakurunpath)
    - [データベースの種類を変えたい](#dbtype)
    - [MySQL の設定を変更したい](#mysql)
    - [SQLite3 の設定を変更したい](#sqlite)
    - [利用する FFmpeg を明示的に指定したい](#ffmpeg)
    - [利用する FFprobe を明示的に指定したい](#ffprobe)
    - [ffprobe が応答しないときの上限時間を変えたい](#ffprobetimeout)
    - [tsreadex で TS を前処理したい](#tsreadex)
    - [QSVEncC / NVEncC / VCEEncC のパスを指定したい](#qsvencc)
- [stuayu フォーク独自の設定](#stuayu-フォーク独自の設定)
    - [ログイン認証・SSO を有効にしたい](#auth)
    - [DTCP-IP 認証情報を管理したい](#dtcp-ip-認証情報)
    - [番組延長で録画開始が遅れる場合の待ち時間を変えたい](#recording)
    - [機能ごとの有効・無効を切り替えたい](#featureflags)
    - [シリーズ名の抽出に LLM を使いたい](#seriesllm)
    - [新しいバージョンの公開を知りたい](#updatechecker)
    - [CM カット・ロゴ消しを Amatsukaze に任せたい](#amatsukaze)
- [詳細設定](#詳細設定)
    - [番組情報の囲み文字の設定を変更したい](#needtoreplaceenclosingcharacters)
    - [録画時の Mirakurun の優先度を変更したい](#recpriority)
    - [録画競合時の Mirakurun の優先度を変更したい](#conflictpriority)
    - [時刻指定予約時の開始マージンを変更したい](#timespecifiedstartmargin)
    - [時刻指定予約時の終了マージンを変更したい](#timespecifiedendmargin)
    - [録画重複の判定期間を延ばしたい](#recordedhistoryretentionperioddays)
    - [番組情報の更新頻度を変更したい](#epgupdateintervaltime)
    - [番組情報更新時のログ出力を抑えたい](#issuppressreservesupdatealllog)
    - [チャンネルの並び順を変更したい](#channelorder)
    - [チャンネルの並び順を変更したい(sid)](#sidorder)
    - [特定のチャンネルは除外したい](#excludechannels)
    - [特定のチャンネルは除外したい(sid)](#excludesids)
    - [自動起動時の GID を指定したい](#gid)
    - [自動起動時の UID を指定したい](#uid)
    - [録画時にドロップチェックを有効化したい](#isenableddropcheck)
    - [ドロップログの保存先を変更したい](#droplog)
    - [アクセス URL の設定をルートではなくサブディレクトリ下に変更したい](#subdirectory)
    - [Swagger UI で使用するサーバリストを変更したい](#apiservers)
    - [CORS ヘッダーをすべて許可したい](#isallowallcors)
- [ファイル保存先](#ファイル保存先)
    - [録画ファイルの保存先を変更したい](#recorded)
    - [一時録画先を設定したい](#recordedtmp)
    - [録画ファイルのファイル名を変更したい](#recordedformat)
    - [録画ファイルの拡張子を変更したい](#recordedfileextension)
    - [空き容量確認頻度を変更したい](#storagelimitcheckintervaltime)
    - [サムネイル画像の保存先を変更したい](#thumbnail)
    - [サムネイル生成コマンドを変更したい](#thumbnailcmd)
    - [サムネイル画像の解像度を変更したい](#thumbnailsize)
    - [サムネイル画像を生成する再生位置を変更したい](#thumbnailposition)
    - [サムネイル候補を探す時間範囲を変更したい](#thumbnailsearchduration)
    - [ファイルアップロード時の一時フォルダを変更したい](#uploadtempdir)
- [外部コマンド実行](#外部コマンド実行)
    - [録画予約新規追加時に外部コマンドを実行したい](#reservenewaddtioncommand)
    - [録画予約の更新時に外部コマンドを実行したい](#reserveupdatecommand)
    - [録画予約の削除時に外部コマンドを実行したい](#reservedeletedcommand)
    - [録画準備開始時に外部コマンドを実行したい](#recordingprestartcommand)
    - [録画準備失敗時に外部コマンドを実行したい](#recordingpreprecfailedcommand)
    - [録画開始時に外部コマンドを実行したい](#recordingstartcommand)
    - [録画終了時に外部コマンドを実行したい](#recordingfinishcommand)
    - [録画失敗時に外部コマンドを実行したい](#recordingfailedcommand)
    - [エンコード終了時にコマンドを実行したい](#encodingfinishcommand)
    - [エンコードやストリーミングで使用するプロセス数の上限を変更したい](#encodeprocessnum)
    - [同時にエンコードするプロセス数の上限を更新したい](#concurrentencodenum)
    - [ハードウェアエンコーダ (QSV/VAAPI/NVENC) やコーデック・画質をまとめて有効化したい](#encodepresets)
    - [録画ファイルを自動でエンコードしたい](#encode)
- [視聴設定](#視聴設定)
    - [ライブ視聴時の Mirakurun の優先度を変更したい](#streamingpriority)
    - [視聴アプリを変更したい](#urlscheme)
    - [HLS 配信時の一時ファイルの出力先を変更したい](#streamfilepath)
    - [ストリーミング視聴の設定を変更したい](#stream)
    - [任意の Kodi と連携させたい](#kodihosts)
- [設定の決まり方](#設定の決まり方)
    - [実効値の 3 層](#実効値の-3-層)
    - [GUI で変えられる項目・変えられない項目とその理由](#gui-で変えられる項目変えられない項目とその理由)
    - [yml 派と GUI 派の使い分け](#yml-派と-gui-派の使い分け)

---

## 設定の決まり方

### 実効値の 3 層

EPGStation の各設定項目の実効値は、次の 3 層を**この順に重ねて**決まる。

```
既定値 (DEFAULT_VALUE) → config.yml → 画面での変更 (DB オーバーレイ)
```

1. **既定値 (DEFAULT_VALUE)**: 何も書かなければ使われる EPGStation 組み込みの値。
2. **config.yml**: 手で編集した config.yml に値が書かれていれば、既定値より優先される。
3. **画面での変更 (DB オーバーレイ)**: サーバー設定 > 「設定ファイル」タブから変更すると、
   その差分が `app_setting` テーブルに保存され、起動時に config.yml の上に重ねて適用される。
   **config.yml 自体は書き換えない**ため、コメントや書式は失われない。

どの項目が今どの層で決まっているかは、設定画面の各項目に付くバッジ
(`既定値` / `config.yml` / `画面で変更`) で確認できる。この判定はサーバー側 (`AppSettingApiModel`)
が確定させて API 応答 (`provenance`) で返しており、画面はそれをそのまま表示するだけである。
「config.yml の値に戻す」ボタンはこの 3 層目 (画面での変更) の差分だけを消す操作であり、
config.yml 自体は変更されない。また、画面で編集した値を config.yml と同じ値に戻して保存すると、
その項目の差分は保存時に自動的に取り除かれる (触っただけで永久に「画面で変更」表示が残ることはない)。

### GUI で変えられる項目・変えられない項目とその理由

設定画面のフィールドは、サーバー側の単一スキーマ定義 (`src/model/config/ConfigSchema.ts`) から
自動的に描画されており、画面のフォームと config.yml の項目は常に一致する。

項目ごとに GUI から編集できるかどうかが決まっており、編集できない項目は画面に
「config.yml でのみ設定できる項目」として理由付きで読み取り専用表示される。この読み取り専用項目は
理由の性質によって画面上で 2 つのパネルに分かれる。

**安全上の理由で恒久的に GUI 化しない項目** (自己参照・ロックアウトの危険があるため):

| 項目                                       | 編集できない理由                                                                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `dbtype` / `mysql` / `sqlite` / `postgres` | 画面での変更差分自体をこの DB 接続設定を使って読み出すため、誤った値を保存すると次回起動時に差分を読み出せず復旧不能になる (自己参照の詰み)。 |
| `auth`                                     | 認証設定は画面へ入るための手段そのものであり、画面から誤って変更するとロックアウトしうるため。                                                |

**単に GUI 側の実装が追いついていないだけの項目** (将来 GUI 化しうる):

`https` / `uid` / `gid` / `notifications` (config.yml 側) / `metadataChannelMappingPath` /
`metadataSharedDataUrl` / `metadataSharedDataUpdateIntervalMs` / `seriesStartup` / `seriesRepair` / `seriesQualityInspection` /
`dataBroadcasting` / `metadataDefaults` / `seriesDefaults` / `encodePresets` /
`urlscheme` / `kodiHosts`。このうち `metadataDefaults` / `seriesDefaults` は画面 (システム設定)
側に対応項目があり、そちらが未入力のときにのみ使われる既定値という位置づけである。

詳細な理由は設定画面の各項目に表示される。

### 秘密情報の扱い

API キー・パスワード・Webhook URL など秘密情報にあたる項目は、画面に表示する際は
`********` にマスクされる (元の値が API 応答に含まれることはない)。マスクされたまま
保存操作をしても「変更なし」として扱われ、既存の秘密情報が消えたり空文字で上書きされたり
することはない。値を変更したい場合は、マスクされた欄を新しい値で置き換えて保存する。

### yml 派と GUI 派の使い分け

- **config.yml を直接編集する**運用に向いているケース: 構成管理ツールでバージョン管理したい、
  複数台に同じ設定を配布したい、コメントを残しながら設定したい場合。
- **画面から変更する**運用に向いているケース: 一時的に値を変えて様子を見たい、
  YAML の書式を意識せず変更したい、変更履歴やロールバックを使いたい場合
  (履歴は「システム管理」内の設定変更履歴から確認・ロールバックできる)。
- 両方を併用してもよい。画面での変更は config.yml に対する差分として保存されるため、
  画面で変更していない項目は config.yml の変更がそのまま反映され続ける。

---

## 基本設定

### port

#### EPGStation が http で Web アクセスを待ち受けるポート番号

| 種類   | デフォルト値 | 必須                               |
| ------ | ------------ | ---------------------------------- |
| number | -            | no (※https の設定が無い場合は必須) |

```yaml
port: 8888
```

### socketioPort

#### EPGStation が http で Socket.IO アクセスを待ち受けるポート番号

port と同じポート番号を設定しても良い

このポートを指定した場合も、Socket.IO は port 側でも待ち受ける。
同じサーバーが LAN からの直接アクセスとリバースプロキシ経由の両方で使われることがあり、
プロキシ経由のクライアントはこの専用ポートへ到達できないため

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | port と同じ  | no   |

```yaml
socketioPort: 8889
```

### clientSocketioPort

### EPGStation の Web クライアントが接続する Socket.IO のポート番号

socketioPort を指定して Socket.IO を Web API と別のポートで待ち受けている場合に、
クライアントへ知らせるポート番号を上書きする

なお socketioPort / clientSocketioPort のいずれも指定していない場合、クライアントは
アクセスに使ったオリジン (ポート・プロトコルをそのまま) へ接続するため、
**リバースプロキシ配下でもこの設定は不要**

指定した場合も、リバースプロキシ経由でアクセスしてきたクライアントにはこのポートを知らせず、
アクセス中のオリジンへ接続させる (専用ポートは外へ公開されていないのが普通なため)

| 種類   | デフォルト値        | 必須 |
| ------ | ------------------- | ---- |
| number | socketioPort と同じ | no   |

```yaml
clientSocketioPort: 8889
```

### https

#### EPGStation が https で Web アクセスを待ち受ける設定

clientSocketioPort とは併用できないので注意

リバースプロキシを使用する場合は使用しないこと

| 子プロパティ名 | 種類   | 必須 | 説明                                     |
| -------------- | ------ | ---- | ---------------------------------------- |
| port           | number | yes  | 待ち受けポート番号                       |
| key            | string | yes  | 秘密鍵のファイルのフルパス               |
| cert           | string | yes  | 証明書のファイルのフルパス               |
| socketioPort   | number | no   | Socket.IO アクセスを待ち受けるポート番号 |

```yaml
https:
    port: 8443
    key: /hoge/huga/server.key
    cert: /hoge/huga/server.crt
    socketioPort: 8444
```

### mirakurunPath

#### 利用する Mirakurun のパスもしくは URL

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | -            | yes  |

- unix socket、named pipe (Windows)、http、https の URL が指定可能

```yaml
mirakurunPath: 'http://localhost:40772'
```

```yaml
mirakurunPath: 'https://mirakurun.example.com'
```

### backends

ライブ配信用に追加する受信バックエンドの配列。省略時は空配列で、従来どおり `mirakurunPath` のみを使います。`mirakurunPath` は常に ID `default`、優先度 0 のバックエンドです。録画とデータ放送は既定のバックエンドを使います。

各要素の `id` は一意な英数字・ハイフンで指定し、`default` は予約されています。`kind` は `mirakurun` または `mirakc`、`url` は `mirakurunPath` と同じ形式です。`name` は省略時 ID、`apiPath` は省略時 `/api` です。`priority` は整数で小さい値ほど優先され、省略時 10 です。`useForLive` は省略時 true、`useForRecording` は省略時 false です。true にすると、録画の取得で既定の Mirakurun が接続失敗・初回データ未到達・配信中の上流切断になったとき、この候補を priority の順に試します (Cold Standby)。既定の Mirakurun は `useForRecording` の値に関係なく常に先頭に使われ、追加のバックエンドを登録しなければ録画の動作は変わりません。切替の前後は欠落になり、その理由は録画の接続履歴 (attempt の `backendId` / `failoverReason`) に残ります。録画の候補には `maxConcurrent` を適用しません。`channels` は利用を許可する channelId の配列で、省略時は全チャンネルです。`maxConcurrent` は同時上流接続数の上限 (正の整数、省略時は無制限)、`enabled` は省略時 true です。

```yaml
backends:
    - id: backup
      name: 予備
      kind: mirakc
      url: 'http://localhost:40773'
      priority: 10
      useForLive: true
      enabled: true
```

### mirakurunAPIPath

#### Mirakurun の API エンドポイントのベースパス

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | /api         | no   |

```yaml
mirakurunAPIPath: '/api'
```

### tunerServerType

#### チューナーサーバーの種別

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | auto         | no   |

- `auto` / `mirakurun` / `mirakc` のいずれか
- 省略時 (`auto`) は `getServerConfig()` の成否でチューナーサーバーの種別を自動判定する。
  取得できれば Mirakurun、404 / 501 のようにエンドポイント自体が無いと判断できる応答なら mirakc と判定する。
  接続不能・タイムアウト・5xx のような一時的な失敗では判定結果をキャッシュせず、次回起動時に再判定する
- Mirakurun 互換サーバーとの接続を検証する際など、自動判定を迂回して種別を固定したい場合に指定する

```yaml
tunerServerType: 'mirakurun'
```

### dbtype

#### 使用するデータベースの種類

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | sqlite       | no   |

- 値は `mysql` `sqlite` のいずれか

```yaml
dbtype: mysql
```

### mysql

#### MySQL の接続設定（MySQL 使用時は必須）

| 子プロパティ名 | 種類   | 必須 | 説明                         |
| -------------- | ------ | ---- | ---------------------------- |
| host           | string | yes  | MySQL が動作するホスト名     |
| port           | number | no   | MySQL が待ち受けるポート番号 |
| user           | string | yes  | DB 接続用のユーザー名        |
| password       | string | yes  | DB 接続用のパスワード        |
| database       | string | yes  | 使用するデータベース名       |
| charset        | string | no   | 使用する文字コード           |

```yaml
mysql:
    host: localhost
    port: 3306
    user: username
    password: password
    database: databaseName
```

### sqlite

#### SQLite3 の接続設定

| 子プロパティ名 | 種類     | 必須 | 説明                           |
| -------------- | -------- | ---- | ------------------------------ |
| extensions     | string[] | no   | 読み込む拡張機能のパス         |
| regexp         | boolean  | no   | 正規表現検索の有効化 or 無効化 |

```yaml
sqlite:
    extensions:
        - '/hoge/regexp.so'
    regexp: true
```

### ffmpeg

#### EPGStation が利用する FFmpeg のパス

| 種類   | デフォルト値          | 必須 |
| ------ | --------------------- | ---- |
| string | /usr/local/bin/ffmpeg | no   |

```yaml
ffmpeg: '/usr/bin/ffmpeg'
```

テンプレートでは `ffmpeg` を実行名として指定し、OS の `PATH` から探します。見つからない場合は実際のフルパスを指定してください。
Windows サービスはユーザー用 `PATH` を引き継がない場合があるため、サービス専用 `PATH` を設定するかフルパスを指定します。

### cmDetection

録画の CM を検出して、チャプター (`<動画ベース名>.chapter.txt`。本編 / CM) を作る機能。既定は無効です。有効にすると、**録画完了時**と、**外部録画の取り込み時** (取り込みフォルダーの自動監視・手動の取り込み・アップロード。`runOnImport`) に自動で実行します。チャプターが無い動画は、録画詳細画面または API からも投入できます。判定の根拠は拡張子を置き換えた `<動画ベース名>.cm-detection.json` に保存します (使った方式・区間・ロゴなど)。検出の方式は `engine` で選びます。値は実行のたびに読み直すため、再起動は要りません。

```yaml
cmDetection:
    enabled: true
    engine: amatsukaze # silence (既定) / amatsukaze
    runOnImport: true
    amatsukaze:
        root: 'C:/DTV/Amatsukaze' # 省略時は amatsukaze.amatsukazeRoot
        jlsCommand: JL_標準.txt
        logoDir: 'C:/DTV/Amatsukaze/logo'
        autoGenerateLogo: auto
        timeoutMs: 1800000
        fallbackToSilence: true
```

- `engine: silence` (既定): MPEG-TS の主音声の無音だけで CM を判定する試験的な方式です。精度に限界があります。本番録画 3 本で Amatsukaze のロゴ判定チャプターと比較した現行設定 (-50 dB、境界無音 0.8 秒、許容誤差 ±0.6 秒) の CM 秒数再現率 / 適合率は、5 分番組 (tvk) 29% / 53%、5 分番組 (TVh) 36% / 100%、30 分アニメ (BS フジ) 69% / 81% でした。
- `engine: amatsukaze`: Amatsukaze の CM 解析 (`AmatsukazeCLI --mode cm`。エンコードはしない) を使います。**Amatsukaze が EPGStation と同じマシン (Windows) にあるとき**に使えます。無音・シーンチェンジの解析 (`chapter_exe`) と、ロゴ (あれば) を、`join_logo_scp` のコマンドファイル (`jlsCommand`) で組み合わせて、Amatsukaze が「カットする」と判断する区間を CM にします。動画のあるフォルダーには何も書かず、作業用ファイルは一時フォルダーに作って、終わったら消します。30 分の番組で 3〜4 分かかります (CPU を使うため、重い処理は録画・エンコードが少ない時間帯に任せてください。投入された順に 1 件ずつ実行します)。
    - `root`: Amatsukaze のルート (`exe_files` / `JL` / `logo` の親)。省略時は `amatsukaze.amatsukazeRoot`。
    - `jlsCommand`: Amatsukaze の `JL` フォルダーにある join_logo_scp のコマンドファイル名 (既定 `JL_標準.txt`。NHK は `JL_NHK.txt` など)。
    - `logoDir`: ロゴ (`SID<サービス ID>-<番号>.lgd`) を置いたフォルダー。省略時は `<root>/logo`。放送局 (サービス ID) が一致するロゴだけを使います。**ロゴの無い局は、無音とシーンチェンジだけで判定します** (ロゴがあるほうが精度が上がります。**特に BS 局は、ロゴが無いと CM を取りこぼしやすい**です。ロゴは、Amatsukaze の `AmatsukazeGenLogo.exe -i <その局の録画.ts> -o <logoDir>/SID<サービス ID>-1.lgd` で作れます (30 分の録画 1 本で約 6 分。サービス ID は BS12 なら 222、BS 日テレなら 141 のように局ごとに決まっています))。
    - `autoGenerateLogo`: ロゴの無い放送局のとき、**最初の 1 回だけ**、その録画から `AmatsukazeGenLogo` でロゴを作り (30 分の録画で約 6 分)、続けてそのロゴで解析します。`auto` (既定) と `always` は、**地上波・BS・CS を問わず**サービス ID が分かる局すべてで作り、`never` は作りません。実測で、BS 局 (BS12・BS 日テレ) はロゴ無しだと CM を取りこぼし、ロゴを作ると検出できました。地上波 (ミヤギテレビ・仙台放送・TBC) はロゴ無しでも検出でき、作ったロゴで同じ結果か、番組によって CM の末尾を取りこぼす例がありました。地上波で取りこぼしが出る局は、`generatedLogoDir` のロゴを差し替えるか `never` にしてください。作ったロゴは `generatedLogoDir` (既定 `data/cm-logos`、`SID<サービス ID>-1.lgd`) に置きます。**Amatsukaze のロゴフォルダーには置きません** (置くと、Amatsukaze のエンコードでもロゴ消しの対象になり、挙動が変わるため)。ロゴを作れなかったときは、ロゴ無しで続けます。作ったロゴを使いたくないときは、`generatedLogoDir` のファイルを消してください (次の解析で作り直します)。
    - `timeoutMs`: 解析 1 件の上限時間 (60000〜21600000、既定 1800000)。超えたときは、その解析だけを止めます。
    - `fallbackToSilence`: Amatsukaze で解析できなかったとき (見つからない・失敗・時間切れ)、無音のみの方式で続けます (既定 `true`)。
    - `extraArgs`: AmatsukazeCLI へ追加で渡す引数 (config.yml のみ。画面からは編集できません)。
- 方式を切り替えると、EPGStation が作った前回のチャプターは、次の検出で作り直します。証拠 JSON が無いチャプター (Amatsukaze のエンコードや利用者が置いたもの) には触れません。

### hardwareEncoder

#### 配信・エンコードで使用するハードウェアエンコーダ

| 種類 | デフォルト値 | 選択肢 |
| ---- | ------------ | ------ |
| string | `auto` | `auto` / `qsv` / `nvenc` / `vce` / `videotoolbox` / `software` |

`auto` (既定) は Service 起動時に QSVEncC / NVEncC / VCEEncC の `--check-hw` と
ffmpeg の `-hide_banner -encoders` を実行する。ffmpeg に名前があるだけでは採用せず、H.264 / HEVC ごとに
320x240 の黒画面を1フレーム試し変換し、終了コード 0 のエンコーダだけ利用可能とする。
QSV は `format=nv12`、ほかの ffmpeg HW エンコーダは `yuv420p` で試す。各試行は3秒で打ち切り、候補・結果・失敗理由を info ログへ出す。
macOS は VideoToolbox を優先し、それ以外の OS は QSV → NVENC → VCE/AMF →
VideoToolbox の順で選ぶ。rigaya 系の実行確認に成功した場合は QSVEncC / NVEncC /
VCEEncC を使い、無い場合は ffmpeg の `h264_*` / `hevc_*` を使う。

トーンマップには ffmpeg の `zscale` と `tonemap` フィルタが必要。どちらかが無い場合は起動時に1回 warning を出し、トーンマップを省略する。

手動指定したエンコーダが利用できない場合は起動時に warning を出し、software へ戻す。
検出失敗・タイムアウト時も software を使う。検出結果は `GET /api/config` の
`hardwareEncoder` と、設定画面の選択肢へ反映する。設定変更は再起動後に反映する。

```yaml
hardwareEncoder: auto
```

### ffprobe

#### 動画情報取得に使用する FFprobe のパス

| 種類   | デフォルト値           | 必須 |
| ------ | ---------------------- | ---- |
| string | /usr/local/bin/ffprobe | no   |

```yaml
ffprobe: '/usr/bin/ffprobe'
```

テンプレートでは `ffprobe` を実行名として指定します。`ffmpeg` と同じフォルダーにあり `PATH` から見つからない場合は、フルパスを指定してください。

### ffprobeTimeout

#### ffprobe 1 回あたりの上限時間 (秒)

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 30           | no   |

壊れた動画ファイルや応答しないストレージ (NAS / SMB の一時障害など) で ffprobe が終了しない場合、
メタデータ・チャプター・音声トラックの取得が返らなくなり、一括解析もそこで止まる。
この時間を超えた ffprobe は強制終了され、その 1 件だけが失敗として扱われる。

```yaml
ffprobeTimeout: 60
```

### tsreadex

#### ストリーミングの前処理に使用する tsreadex のパス

| 種類   | デフォルト値                   | 必須 |
| ------ | ------------------------------ | ---- |
| string | tsreadex (PATH 上のものを使用) | no   |

- **この項目を設定すると、`cmd` を省略した配信プリセット (ライブ・録画 TS) の前段へ自動で tsreadex が入る**
  (`%TSREADEX% -x 18 -n -1 -a 13 -b 7 -c 5 -u 5 - | ...`)。設定しない場合は従来どおり tsreadex を通さない
  (実行ファイルを同梱していないため、無条件に挟むと配信が起動しなくなる環境があるので既定は無効)
- tsreadex は対象サービスの抽出・映像/音声 PID の固定・デュアルモノラル (二か国語) の主音声/副音声分離・
  欠落音声の補完を行う。**放送側で音声構成が変わっても配信は「映像 + 音声 2 本」の固定構造になる**ため、
  番組の切り替わりで再生が止まらない
- **`-b` は `7` (第 2 音声が無ければ第 1 音声をコピー) を使う。`5` (無音 AAC を挿入) にしない**。
  第 2 音声を選んだまま二か国語番組が終わる場合や、EPG が二か国語と言っていても実際の AAC が
  デュアルモノラルでない場合に、副音声が完全な無音になる (実測: `-b 5` で副音声 -91.0dB、
  `-b 7` で主音声と同じ -28.4dB。第 2 音声が実在する放送では両者に差は無い)
- tsreadex を通すと**デュアルモノラルは 2 本の音声 ES へ分離済み**になるため、副音声の選択は
  `-dual_mono_mode sub` ではなく `-map 0:a:1` で行う (`AudioTrackUtil` が cmd に `%TSREADEX%` が
  含まれるかで自動的に切り替える)
- ストリーミング設定の `cmd` 内の `%TSREADEX%` がこの値で置換される
- `cmd` に `|` を含めるとシェル経由で実行されるため、`cmd` を手書きする場合も
  `'%TSREADEX% -x 18 -n -1 -a 13 -b 7 -c 5 -u 5 - | %FFMPEG% ...'` のような前処理パイプラインが使える

```yaml
tsreadex: '/usr/local/bin/tsreadex'
```

<a id="qsvencc"></a>

### qsvencc / nvencc / vceencc

#### rigaya 氏製ハードウェアエンコーダ (QSVEncC / NVEncC / VCEEncC) のパス

| 種類   | デフォルト値                                     | 必須 |
| ------ | ------------------------------------------------ | ---- |
| string | `QSVEncC` / `NVEncC` / `VCEEncC` (PATH 上のもの) | no   |

- [encodePresets](#encodepresets) の `hwaccel` に `qsvencc` / `nvencc` / `vceencc` を指定したときに使われる
- `config/enc.js` には環境変数 `QSVENCC` / `NVENCC` / `VCEENCC` として渡される (録画エンコード時)

```yaml
qsvencc: '/usr/local/bin/QSVEncC'
nvencc: '/usr/local/bin/NVEncC'
vceencc: '/usr/local/bin/VCEEncC'
```

---

## stuayu フォーク独自の設定

> **画面からも編集できます。** ここに挙げた項目は `config.yml` を直接書くほか、
> サーバー設定 > 「設定ファイル」タブからフォームで編集できます。
> 画面での変更は config.yml へ書き戻さず**差分として DB に保存**し、起動時に config.yml へ重ねて適用します
> (config.yml のコメントや書式は失われません)。
> ただし **DB 接続設定 (`dbtype` / `mysql` / `sqlite`) と認証設定 (`auth`) は画面から編集できません**。
> 前者は差分自体を DB から読むため誤設定で復旧できなくなるから、後者は画面へ入る手段そのものだからです。

### DTCP-IP 認証情報

正規に取得し利用権限を持つ機器証明書と秘密鍵を、システム設定の「DLNA / DTCP-IP」で管理します。証明書は 88 バイト、秘密鍵は 20 バイトの 16 進文字列です。空白や改行は除去されます。登録時は形式、証明書の署名、証明書と秘密鍵の一致を検証します。

値は `ISecretCrypto` で暗号化して DB に保存し、一覧には指紋と機器 ID を表示します。平文の表示には認証有効時の管理者パスワードが必要です。認証が無効な場合は表示できません。暗号化されたバックアップの復元には、作成元と同じ暗号化鍵が必要です。既定の鍵は `data/key/secret.key` にあります。有効な認証情報の変更は sidecar の次回起動から反映されます。

### auth

#### Web UI / API のログイン認証

EPGStation へのアクセスにログインを必要にする。**既定で無効**。
有効にする場合は `enabled: true` を書く。有効にすると初回アクセス時に管理ユーザーの作成画面が表示される。

`auth.enabled` を `false` (または省略) にすると、全利用者がシステム管理者向けの操作も実行できます。前段に認証システムを置く構成では、前段で必ず利用者を認証してください。**認証を無効のまま外部へ公開すると、誰でも設定変更を含む管理操作を実行できます。** 認証機能そのものに依存するユーザー管理 API は、認証無効時には使えません。

**最初にサインアップした人が自動でシステム管理者**になり、以降にサインアップした人は一般権限になる。
システム管理者は設定変更・ユーザー管理・バージョン更新ができ、他のユーザーへ随時管理者権限を付与できる。

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| object | -            | no   |

- 子プロパティは以下の通り

| 子プロパティ名  | 種類    | 必須 | 説明                                                               |
| --------------- | ------- | ---- | ------------------------------------------------------------------ |
| enabled         | boolean | no   | ログイン必須にするか。**省略時 false**。有効にするには true を書く |
| sessionTtlMs    | number  | no   | セッションの有効期間 (ms)。省略時 30 日                            |
| mediaTokenTtlMs | number  | no   | 外部プレイヤー用アクセストークンの有効期間 (ms)。省略時 365 日     |
| allowAnonymous  | boolean | no   | 未ログインでも一般ユーザーと同じ操作を許可するか。**省略時 true**  |
| allowSignUp     | boolean | no   | 2 人目以降のサインアップを許可するか。省略時 true                  |
| downloadShare   | object  | no   | 録画共有。既定無効。詳細は [録画ダウンロード共有](download-share-design.md) |
| providers       | object  | no   | 外部 ID プロバイダ (SSO) の設定。`google` / `github`               |

- `providers.google` / `providers.github` の子プロパティ

| 子プロパティ名 | 種類   | 必須 | 説明                                                                                   |
| -------------- | ------ | ---- | -------------------------------------------------------------------------------------- |
| clientId       | string | yes  | OAuth クライアント ID                                                                  |
| clientSecret   | string | yes  | OAuth クライアントシークレット                                                         |
| redirectUri    | string | no   | コールバック URL。省略時は `<アクセス元 URL>/api/auth/oauth/<google\|github>/callback` |

```yaml
auth:
    # 認証は既定で無効。有効にする場合は true を書く
    enabled: true
    sessionTtlMs: 2592000000
    allowSignUp: true
    providers:
        google:
            clientId: 'xxxxxxxx.apps.googleusercontent.com'
            clientSecret: 'xxxxxxxx'
        github:
            clientId: 'Iv1.xxxxxxxx'
            clientSecret: 'xxxxxxxx'
```

#### SSO (Google / GitHub) を使えるようにする手順

1. **プロバイダ側でアプリを登録し、コールバック URL を設定する**
    - Google: [Google Cloud Console](https://console.cloud.google.com/apis/credentials) で「OAuth クライアント ID」を作成 (種類: ウェブアプリケーション)。
      「承認済みのリダイレクト URI」に `https://<EPGStation の URL>/api/auth/oauth/google/callback` を登録する
    - GitHub: Settings > Developer settings > OAuth Apps で新規作成。
      「Authorization callback URL」に `https://<EPGStation の URL>/api/auth/oauth/github/callback` を登録する
2. **config.yml に `auth.providers` を書く** (上の例を参照)。認証自体は既定で無効なので `enabled: true` も併せて書く
3. **EPGStation を再起動する** (`auth` は起動時に読まれるため)
4. Web UI を開くとログイン画面に「Google ではじめる」ボタンが出る。
   最初にサインアップした人が自動でシステム管理者になる

> `providers` を書いていない場合、ログイン画面にはユーザー名・パスワードの欄だけが出ます
> (SSO のボタンは設定済みのプロバイダの分だけ表示されます)。

#### 未ログインでの利用 (allowAnonymous)

この設定は `auth.enabled: true` の場合に適用します。認証自体が無効の場合は全利用者に管理者向けの操作も許可されるため、外部公開時は前段の認証を必須にしてください。

**既定で許可**されている。**ログインしていない利用者も一般ユーザーと同じ操作**
(視聴・予約・録画の閲覧と削除など) ができる。一方で

- サーバー設定の閲覧・変更 (`/api/settings/**`)
- ログインユーザーの管理 (`/api/auth/users/**`)
- バージョン更新の実行 (`/api/update/**`)
- ログの閲覧 (`/api/logs`)

は**システム管理者としてログインしていないと行えない**。
家庭内 LAN での利用を想定した既定値で、**認証を入れる前と同じ感覚で使えるまま、設定だけが保護される**。

```yaml
auth:
    # インターネットに公開している場合は false にする
    allowAnonymous: false
```

- 未ログインの状態でも通常画面が開き、設定画面の「ログイン」ボタンからログインできる
- 管理者向けの操作を行おうとすると自動でログイン画面へ移動する。
  ユーザーが 1 人も居なければそのまま初期セットアップ画面になり、**最初に登録した人がシステム管理者**になる
- **インターネットに公開している場合は `false` にすること。** 録画の閲覧・削除が誰でもできてしまう

---

#### 外部プレイヤー・IPTV クライアントについて

VLC / Infuse などの外部プレイヤーや IPTV クライアントは Cookie を送れないため、
動画配信 URL (`/api/videos/...`, `/api/streams/...`, `/api/iptv/...`) には
**アクセストークンをクエリで付けて認証**する。Web UI が URL を組み立てる際に自動で付与するので、
画面から「外部プレイヤーで開く」「ダウンロード」を使う分には設定は要らない。

IPTV クライアントなどに URL を手で登録する場合は、`GET /api/auth/media-token` で取得したトークンを
`?token=...` として付ける。トークンはパスワード変更・ユーザー削除で失効する。

- SSO のクライアント ID / シークレットは**ログイン前に必要**なため、DB (設定画面) ではなく config.yml に置く
- コールバック URL は `X-Forwarded-Proto` / `X-Forwarded-Host` を見てアクセス元から自動生成する。リバースプロキシ配下などで合わない場合のみ `redirectUri` を明示する
- **インターネットに公開している場合は `allowSignUp: false` を推奨**。既定のままだと Google / GitHub アカウントを持つ誰でもサインアップできてしまう (1 人目だけは常に許可される。でないと管理者を作れないため)

---

### recording

#### 録画開始のリトライ

前の番組が「放送時刻未定」(ARIB の `duration` = 0xFFFFFF) で延長していると、予約した番組の開始が遅れる。
既定の service stream では EPGStation が EIT[p/f] を読み、対象番組の境界まで同じストリームで待つ。
切り戻し用の program stream では Mirakurun が対象 event_id までデータ出力を保留する。

**「番組がまだ始まっていない」と「チューナー異常」を別枠で数える**ので、
延長待ちが異常時の再試行回数を食い潰すことはない。

`RecorderModel` は予約ごとに生成され、そのたびに設定を読むため**変更に再起動は不要**。

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| object | -            | no   |

- 子プロパティは以下の通り

| 子プロパティ名           | 種類    | 必須 | 説明                                                                                       |
| ------------------------ | ------- | ---- | ------------------------------------------------------------------------------------------ |
| startWaitLimitMs         | number  | no   | 番組開始を待つ上限 (ms)。省略時 3 時間。**0 で待たない**                                   |
| startWaitIntervalMs      | number  | no   | 開始待ち中の再試行間隔 (ms)。省略時 60000                                                  |
| firstDataTimeoutMs       | number  | no   | 最初の TS を待つ時間 (ms)。省略時 5000。service stream では transport 異常の判定に使い、legacy の `programStreamMode: program` では対象 event 待ちの下限として使う |
| errorFastRetryCount      | number  | no   | チューナー異常時に短い間隔で再試行する回数。省略時 3                                       |
| errorFastRetryIntervalMs | number  | no   | 同・間隔 (ms)。省略時 5000                                                                 |
| errorRetryCount          | number  | no   | その後、長い間隔で再試行する回数。省略時 27                                                |
| errorRetryIntervalMs     | number  | no   | 同・間隔 (ms)。省略時 60000                                                                |
| connectTimeoutMs | number | no | 録画上流1候補の接続待ち上限。未指定は期限なし。指定は1000〜60000ms |
| tunerBusyGraceMs | number | no | 503マージン競合による開始後の短周期再試行猶予。未指定は上限なし。指定は0〜600000ms |
| tunerBusyRetryIntervalMs | number | no | 同再試行間隔。既定2000ms、500〜60000。終了期限を超えない |
| startGateEnabled         | boolean | no   | 予約した番組が EIT[p/f] following/present で始まるまで録画を始めない。省略時 true          |
| startGateTimeoutMs       | number  | no   | EIT[p/f] を読めないまま録画を開始するまでの時間 (ms)。省略時 60000                         |
| startGateStartMarginMs   | number  | no   | 放送中の番組の開始時刻が予約開始時刻よりこれ以上前なら前の番組とみなす (ms)。省略時 120000 |
| reconnectInitialDelayMs | number | no | 録画中再接続の初期待ち (ms)。既定500、100〜10000 |
| reconnectMaxDelayMs | number | no | 録画中再接続の最大待ち (ms)。既定5000、100〜60000 |
| reconnectJitterPercent | number | no | 再接続待ちのジッター (％)。既定0、0〜50 |
| reconnectFirstDataTimeoutMs | number | no | 再接続後の初回TS待ち上限 (ms)。既定10000、1000〜120000 |
| reconnectStableMs | number | no | 再接続後の安定判定時間 (ms)。既定30000、1000〜600000 |
| reconnectGapLimit | number | no | 録画中の再接続障害回数上限。既定100、1〜1000 |
| streamSilenceTimeoutMs | number | no | 録画中に上流から無データが続く時に再接続を試行 (0〜600000、既定0で無効)。意図的なpause中は除外 |
| writeBackpressureTimeoutMs | number | no | 書込み背圧が続く時に録画を失敗扱いにする (0〜600000、既定0で無効)。原本保持、別ファイルへの継続ではない |
| reconnectEnabled         | boolean | no   | 録画中の上流切断後に同じ録画へ再接続する。省略時 true。false で従来どおり失敗・再試行 |
| shareUpstreamStream      | boolean | no   | 同一チャンネルで続く録画間の Mirakurun 上流接続を共有する。省略時 true。Mirakurun priority と decode 設定が一致する service stream のみ対象 |
| programStreamMode        | string  | no   | programId 予約の取得方式。`service` (既定、EPGStation が EIT 境界を管理) または `program` (切り戻し) |
| hardStartGateTimeoutMs   | number  | no   | programId 予約で別 event_id が固着した場合の開始期限 (ms)。省略時 300000                   |
| undefinedDurationExtensionMinutes | number | no | 終了時刻未定の計画延長幅 (分)。既定 30、5〜60 |
| undefinedDurationExtensionLeadSec | number | no | 計画終了の何秒前から延長を判定するか。既定 60、5〜240 |
| eventRelayCheckLeadSec | number | no | イベントリレー確認の先行時間 (秒)。既定 20、5〜300 |
| eventRelayTimeToleranceMinutes | number | no | リレー元と予約の開始時刻差、リレー先の予約時間範囲の許容差 (分)。既定 180、5〜360 |
| storageTmpMountMarker | string | no | 一時保存先に手動作成した確認用ファイル名。存在しなければ使用しない |
| storageTmpRequireCapacity | boolean | no | 既定false。一時保存先に予測容量が確保できることを必須にする |
| storageTmpFallbackEnabled | boolean | no | 既定false。一時保存先の録画開始前の障害時だけ通常保存先への振り替えを許可 |
| storageContinuationEnabled | boolean | no | 既定false。録画中の保存先障害時に別filesystemの独立TSへ1回だけ継続する実験機能 |
| storageContinuationRestartEnabled | boolean | no | 既定false。時刻指定の分割保全済み予約を再起動時に独立した新規断片へ再開する実験機能 |
| storageContinuationProgramRestartEnabled | boolean | no | 既定false。上記復帰も有効にした場合のみ番組指定を許可。現在番組の放送波EITとPAT/PMTを確認 |
| storageContinuationReadEnabled | boolean | no | 既定false。終了照合済み断片の個別TS配信（Range/HEAD/保存、MPEG-2端末再生）を許可。実験機能 |
| storageContinuationMergeEnabled | boolean | no | 既定false。終了照合済み全断片から映像・音声の派生MKVを明示作成 |
| storageContinuationMergeTimeoutSec | number | no | 既定3600秒。60〜21600。FFmpeg子プロセスの期限 |
| externalCommandTimeoutSec | number | no | 未指定は期限なし。指定は10〜86400秒。超えた外部コマンドを終了要求し、実closeまで参照保持 |
| streamQualityErrorPercent | number | no | 既定0で無効。8192有効payload packetの2連続窓のTEIまたはscrambling率。30秒間隔、管理終了・再接続有効時のみ。正当なスクランブルも検出するため実機検証まで無効推奨 |
| storageContinuationDirectory | string | no | 継続先のrecorded名。元TSとは異なるfilesystem、mountMarkerと容量確保が必須 |
| storagePublishRetryEnabled | boolean | no | 既定false。保留原本のコピー復旧を明示許可 |
| storagePublishRetryDirectory | string | no | 復旧先のrecorded名。mountMarker必須 |
| storagePublishRetryIntervalSec | number | no | 既定300秒、30〜3600秒、1周期1件 |
| storageRepublishEnabled | boolean | no | 既定false、POSIXのみ。未回収の原本から明示指定別保存先へ再公開。実環境での有効化は未推奨 |
| storageRepublishReceiptId | number | no | 既定0（無効）。元の復旧証跡ID1件 |
| storageRepublishSha256 | string | no | 旧証跡と同じ64桁小文字SHA256 |
| storageRepublishDestinationDirectory | string | no | 旧保存先と異なるrecorded名、マーカー・容量lease必須。既存候補再利用なし |
| storageReclaimEnabled | boolean | no | 既定false。検証済み証跡の個別原本回収を許可する（元TSを削除するため実環境での有効化非推奨） |
| storageReclaimReceiptId | number | no | 既定0（無効）。確認済みの証跡IDを1件だけ指定 |
| storageReclaimSha256 | string | no | 指定証跡のSHA256（64桁小文字hex）。IDと同時に一致必須 |
| storageReclaimReviewMode | string | no | 既定none。retained / missing で中断回収の確認を記録する。storageReclaimEnabled を明示false、証跡IDとSHA256一致必須。ファイル削除なし |
| dropDetailLogLimit | number | no | Drop詳細ログの最大行数 (0〜100000、未指定は無制限)。PID別集計値は制限しない |
| storageFlushOnClose | boolean | no | 既定false。trueは通常録画の終了時fsyncとclose確認を必須にし、保存先の応答が10秒を超える場合は失敗として原本保全。分割保全は常にtrueの扱い |
| storageCapacityLeaseEnabled | boolean | no | 既定false。同一Operator内で録画開始前に予測容量を予約。容量不足・識別不能時は開始不可または別候補へ |
| storageAutoDeleteEnabled | boolean | no | 既定true。保存先が action: remove のときに、空き容量が閾値以下の間、確認のたびに古い録画 (ID順) を保存先ごとに 1 件削除する。falseで停止 |
| storageFallbackEnabled   | boolean | no   | 予想録画サイズに対して空きが足りない場合、`recorded` の次の保存先へ振り替える。省略時 true |
| storageFallbackMarginMB  | number  | no   | 予想録画サイズに上乗せする余裕 (MB)。省略時 3072                                           |
| storageFallbackBitrateMbps | number | no   | 全放送種別の上書き。0または省略時は放送種別ごとの設定を使用 |
| storageProbeTimeoutMs | number | no | 空き容量取得の待ち上限 (既定3000ms、100〜30000) |
| storageBitrateGRMbps / storageBitrateBSMbps / storageBitrateCSMbps / storageBitrateSKYMbps / storageBitrateBS4KMbps / storageBitrateCS4KMbps | number | no | 放送種別ごとの想定Mbps。0または省略時は既定表。NW系はGR設定を使用 |
| prepRecSec               | number  | no   | 予約開始時刻の何秒前からチャンネルを開いて張り付くか。省略時 120 (EDCB に倣い 2 分前)。**マイナス不可** |
| startMarginSec           | number  | no   | 予約開始時刻の何秒前から実際に録画を開始するか。省略時 5 (EDCB の既定値)。**マイナス不可** |
| endMarginSec             | number  | no   | 予約終了時刻の何秒後まで実際に録画を続けるか。省略時 5 (EPGStation の既定値、EDCB は 2 秒)。**マイナス不可**   |

コピー復旧時は動画path切替と永続証跡を同一DBトランザクションで確定する。ストレージ画面の証跡数は累積の復旧記録であり、現存原本数・削除可能容量ではない。通常の動画クリーンアップは証跡の元/先、tmp配下、未確定復旧コピーを保持する。以前の復旧分の証跡を推測で作らず、一括自動削除は行わない。個別回収は既定無効であり、上記3設定を明示した1件のみ、照合後24時間以上、両保存先マーカー確認、非保護・参照なし・idle・DBと両ファイルの再検証を条件に実行する。Windowsでは実行しない。`retained` は保持中、`reclaiming` は開始記録後に完了未確認（原本が存在する場合と既に削除された場合があり得る）、`reclaimed` は完了記録済み。`reclaiming` は再起動後も自動再試行しない。ストレージ画面でID/hash/状態を確認できるが回収可能判定ではない。外部ファイル操作・登録・転送との原子的排他と実NAS試験は未完了のため本番で有効化しないことを推奨する。証跡を含むDBバックアップを保持し、証跡テーブルが非空なら対応migrationのdownを拒否する。

```yaml
recording:
    reconnectEnabled: true
    reconnectInitialDelayMs: 500
    reconnectMaxDelayMs: 5000
    reconnectJitterPercent: 0
    reconnectFirstDataTimeoutMs: 10000
    reconnectStableMs: 30000
    reconnectGapLimit: 100
    streamSilenceTimeoutMs: 0
    writeBackpressureTimeoutMs: 0
    shareUpstreamStream: true
    programStreamMode: service
    startWaitLimitMs: 10800000
    startWaitIntervalMs: 60000
    firstDataTimeoutMs: 5000
    connectTimeoutMs: 10000
    tunerBusyGraceMs: 120000
    tunerBusyRetryIntervalMs: 2000
    errorFastRetryCount: 3
    errorFastRetryIntervalMs: 5000
    errorRetryCount: 27
    errorRetryIntervalMs: 60000
    startGateEnabled: true
    startGateTimeoutMs: 60000
    startGateStartMarginMs: 120000
    hardStartGateTimeoutMs: 300000
    undefinedDurationExtensionMinutes: 30
    undefinedDurationExtensionLeadSec: 60
    eventRelayCheckLeadSec: 20
    eventRelayTimeToleranceMinutes: 180
    storageFallbackEnabled: true
    # storageAutoDeleteEnabled: false  # action: remove の自動削除を止める場合だけ指定
    dropDetailLogLimit: 10000
    storageFallbackMarginMB: 3072
    storageFallbackBitrateMbps: 0
    storageProbeTimeoutMs: 3000
    storageBitrateGRMbps: 0
    storageBitrateBSMbps: 0
    storageBitrateCSMbps: 0
    storageBitrateSKYMbps: 0
    storageBitrateBS4KMbps: 0
    storageBitrateCS4KMbps: 0
    prepRecSec: 120
    startMarginSec: 5
    endMarginSec: 5
```

- 値が範囲外・不正な場合は既定値へ丸めるため、設定ミスで録画が動かなくなることはない
- 野球中継などの長い延長に備える場合は `startWaitLimitMs` を延ばす
- イベントリレーの時刻照合は確認時と予約追加時に最新設定を読む。元の開始時刻、先の開始・終了時刻が元の予約の時間範囲から大きく外れる番組を除外する。許容差を小さくすると誤予約を抑えられるが、大幅な番組変更を取り逃す可能性がある。
- 終了時刻未定の計画延長幅と判定余裕は次回の延長判定時、イベントリレーの確認先行時間は次回のタイマー設定・再設定時に最新設定を読む。既に設定済みのタイマーを強制的には変更しない。これらの設定は EPG 表示の暫定時間や録画の強制終了上限を変更しない。範囲外・不正値は既定値に戻り、有効な小数は整数へ丸める
- `reconnectEnabled: true` (既定) では録画中の上流切断後に同じ録画ファイルへ再接続する。false なら従来の失敗・録り直しへ戻る
- `shareUpstreamStream: true` (既定) は、同一チャンネルで連続する予約間で Mirakurun への上流接続を共有する。`recording:` がある場合も項目を省略すれば有効。Mirakurun priority と decode 設定が一致する service stream が対象で、program mode は共有しない。従来動作へ戻す場合は `false` を指定する
- `programStreamMode: service` (既定) では programId 予約もサービスストリームを使い、TS 到着 (transport) と EIT[p/f] 境界待ちを分離する。target present の event_id 一致、target following の start_time 到達を通常開始条件とし、EIT が無い場合は soft timeout (既定 60 秒)、別 event_id 固着は hard timeout (既定 5 分) で安全側に開始する。待機中の TS は最大 8 MiB のリングバッファへ保持する
- soft/hard timeout で fallback 開始した場合は、全損を避ける代わりにリングバッファ内の前番組が最大 8 MiB 混ざり得る。開始理由は Operator の info ログで `eitSoftTimeout` / `eitHardTimeout` として区別できる
- `startGateEnabled` は EIT[p/f] 境界待ちを有効にする (時刻指定予約・programId 予約の両方)。時刻指定予約では following の `start_time` を優先し、present 更新前でも目的番組の開始を判断する。programId 予約では対象 present の event_id 一致を優先し、EIT 無しの soft timeout と別 event_id 固着の hard timeout を安全弁として使う。待機中の TS は最大 8 MiB を保持して開始時に書き出す
- service stream は予約終了時刻 + margin のハードタイマーで終了し、対象 present が別 event_id に変化してもデバウンス後に終了する。EPG 追従の endAt 更新は programId 予約にも反映する (録画準備中の変更は録画開始を待ってから反映する)。`programStreamMode: program` は切り戻し用である

##### 空き容量による録画先の自動振り替え

録画を始めてから保存先が満杯 (`ENOSPC`) になると、0 バイトのファイルと失敗した録画情報だけが残る。
リトライしても同じディレクトリへ書きに行くため復旧しない。そこで**録画開始前に予想サイズを計算し、
空きが足りなければ `recorded` の次の保存先へ振り替える**。

- 予想サイズ = 番組長 × 放送種別ごとの想定ビットレート ÷ 8 + `storageFallbackMarginMB`
- 既定ビットレート (Mbps): GR 19 / BS 26 / CS・SKY 20 / BS4K・CS4K 40。**県外地上波 NW 系は GR 設定を使用し、その他の表に無い種別は 19**
- 余裕 (既定 3072MB) は、同時に走る他の録画・エンコードの書き込み分を見込んだもの
- 候補は「本来の保存先 → `recorded` の定義順」。**満杯になり次第、順次さらに次の候補へ送る**
- どの保存先も足りない場合は、少しでも長く録れるよう**最も空きが大きい保存先**を使い error ログを出す
- 空き容量を取得できない保存先 (未マウント等) は候補から外す。1 つも取得できない場合は本来の保存先のまま進める
- 振り替えが起きると Operator のログに warn で出る

```
recording dir fallback: reserveId: 12, TS -> TS2, required: 5350MB, free: 61MB
recording dir has no room: reserveId: 13, using TS2, required: 5350MB, free: 900MB
```

`storageFallbackEnabled: false` で無効にできる。`recorded` が 1 つしかない場合は何もしない。

容量予約 (storageCapacityLeaseEnabled) は明示有効化時のみ使用する。POSIX dev単位で同時録画の予測データ量を合算し、余裕容量は最大値を1回だけ確保する。ファイルcloseまで全見積量を保持する保守的な方式で、既に書いた量を差し引かないため空きがあっても開始を見送ることがある。放送延長時は予約量を増やし、既存録画は止めない。再起動後は残り時間を見積もる。通常の一時録画先からの移動・保留原本の復旧コピーも同じ台帳で実ファイルサイズを予約する (同一デバイスのhardlinkや既存コピーの再利用でも保守的に全量予約する)。実際の領域割当、他プロセス・その他のコピー・encode等の容量予約、マウント/クォータの完全識別ではない。devを取得できない環境では有効化しないこと。 設定変更前に開始済みの録画は台帳へ後から登録されないため、録画がない状態で有効化すること。

容量予測は開始・終了マージンと未定番組の計画終了時刻を含む。放送種別ごとの想定値を変更でき、全体上書き設定を優先する。空き容量の余裕と保存先の残容量閾値の大きい方を選択時に確保する。容量表示では同一デバイス上の複数ディレクトリを考慮するが、クォータや同時録画の容量予約までは保証しない。

**自動削除の条件:** `action: remove` の保存先は、空き容量が `limitThreshold` 以下の間、確認 (`storageLimitCheckIntervalTime` ごと) のたびに古い録画 (ID順) を 1 件削除する (`recording.storageAutoDeleteEnabled: false` で停止)。保護していない録画が対象で、保存先や録画結果では絞らない。次の録画だけを飛ばして次に進む: 録画中、視聴などでファイルを使用中、エンコード待ち・エンコード中、転送中、分割保全・保存先への公開保留。`limitCmd` は閾値を下回るたびに実行する。HTTP直接配信・録画HLS/変換配信・オフライン変換・録画データ放送・エンコードはOperator内で録画ID単位に参照を管理する。同じ録画の参照中は手動削除を409で拒否し、通常tmp移動や保留コピー復旧を延期する。別録画の参照は妨げない。外部登録/所属不明の参照は全体cleanupだけを止める。削除退避にはハードリンク対応FSが必要。メタデータ/TS解析・サムネイル生成・CM検出・品質検査も録画参照を取得する。削除・通常tmp移動は別DB行の同じ正規化絶対パスを検知すると中止する。ただし字句パスの照合であり、同時登録や物理alias・転送・外部コマンド等の全参照管理、実環境検証は未完了。DLNA の直接配信は録画への参照を持たないため、配信中の録画も削除の対象になる。

録画中の書き込み障害では原本を維持し失敗として記録する。録画途中に別保存先へ自動で継続する機能ではない。

##### 録画のタイミング (張り付き・開始マージン・終了マージン)

紛らわしいので用語を分けてある。**3 つとも負値は受け付けず、0 未満は 0 に丸める**。

| 用語 | 設定 | 意味 |
| --- | --- | --- |
| 張り付き | `prepRecSec` | 予約開始時刻の N 秒前にチューナーを確保してストリームを開き、EIT[p/f] の監視を始める。**まだ録画ファイルへは書かない**。既定 120 秒 |
| 開始マージン | `startMarginSec` | 予約開始時刻の N 秒前から実際の録画開始を許可する。既定 5 秒 |
| 終了マージン | `endMarginSec` | 予約終了時刻の N 秒後まで録画を続ける。既定 5 秒 |

- **張り付きは必ず開始マージンより前になる**。`prepRecSec` が `startMarginSec` 以下だと、ストリームを開いた瞬間に開始判定が走り EIT を 1 度も読めないまま録画が始まってしまうため、`startMarginSec + 5 秒` まで自動で押し上げる
- **既定値は EDCB に合わせてある** (張り付き 2 分前 / 開始マージン 5 秒 / 終了マージン 5 秒)。マージンを付けたくない場合は `startMarginSec: 0` / `endMarginSec: 0` を明示する
- **開始ゲートの上限 (`startGateTimeoutMs` / `hardStartGateTimeoutMs`) は「予約開始時刻 (開始マージン込み)」から数える**。張り付きを延ばしても soft / hard timeout が予定開始より前に発火して前番組を録り始めることはない
- 既存の `timeSpecifiedStartMargin` / `timeSpecifiedEndMargin` (時刻指定予約用) はそのまま残り、**大きい方**が採用される。片方だけ大きくしたい場合に使える
- **programId 予約でも効く**。対象 following の開始時刻に `startMarginSec` だけ前倒しで到達判定する。ただし放送が予定より早く始まって EIT[p/f] present が対象 event_id になった場合は、マージンを待たずその時点から録る
- 張り付きを延ばすとチューナーをその分長く占有する。同時録画数に余裕がない環境では詰まる可能性がある
- 予約編集・手動予約・ルールの「開始マージン (秒)」「終了マージン (秒)」は個別設定できる。空欄/null は全体設定を使い、0〜3600 秒を指定可能。予約値は時刻指定用の全体マージンも含めて優先する。
- **チューナー再利用時に許容する末尾欠けは `prepRecSec` とは連動しない** (固定 15 秒)。連動させると張り付きを延ばした分だけ、実行中の `allowEndLack` 録画の末尾を切り落としてしまう
- **録画準備中に EPG 追従で終了時刻が動いた場合 (延長) も取りこぼさない**。`RecordingStreamCreator` が新しい `endAt` を覚えておき、ストリーム取得時にハードタイマーへ反映する。予約更新側は待たされない

---

### featureFlags

#### 機能フラグ

機能ごとの有効・無効を切り替える。**未指定の項目は有効**として扱うため、
止めたい機能だけ `false` を書く (`featureFlags` 自体を省略すると全機能が有効)。

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| object | -            | no   |

| 子プロパティ名       | 説明                                                    |
| -------------------- | ------------------------------------------------------- |
| watchHistory         | 視聴履歴                                                |
| notifications        | 通知 (Webhook / Discord)                                |
| dashboard            | ダッシュボード                                          |
| systemSettings       | サーバー設定画面                                        |
| seriesLibrary        | シリーズライブラリ                                      |
| metadataProviders    | メタデータ連携 (しょぼいカレンダー / Annict / Wikidata) |
| programSeriesMapping | 番組⇄シリーズの事前マッピング                           |
| annictSync           | Annict 視聴記録の同期                                   |
| nextUpPanel          | 「次に見る」パネル                                      |
| externalFileImport   | 外部録画ファイルの取り込み                              |
| advancedSearch       | 保存検索                                                |
| updateNotification   | 更新通知・ワンクリック更新                              |

Webhook / Discord の `notifications.targets[].events` では `recording.partial` を選択できる。部分録画の警告通知。既存のイベント絞り込み設定には自動追加されないため、通知したい場合は events に明示する。

`program.starting` は番組開始前リマインダーの通知。番組ダイアログから番組ごとに登録し、既定では開始 5 分前に送る。既存の Webhook / Discord target から送信する場合は `events` に `program.starting` を追加する。接続中の Web UI には Socket.IO 経由で通知し、許可済みならブラウザ通知も表示する。ブラウザを閉じている間の Web Push は未対応。

```yaml
featureFlags:
    annictSync: false
```

---

### seriesLlm

#### シリーズ名の LLM 抽出

作品辞書で確定できなかった録画タイトルから、LLM に番組名を抽出させる。
抽出結果はそのまま信用せず必ず作品辞書で引き直して検証する。

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| object | -            | no   |

| 子プロパティ名 | 種類   | 必須 | 説明                                                                                |
| -------------- | ------ | ---- | ----------------------------------------------------------------------------------- |
| url            | string | yes  | OpenAI 互換 Chat Completions API のベース URL (Ollama: `http://localhost:11434/v1`) |
| model          | string | yes  | モデル名                                                                            |
| apiKey         | string | no   | API キー (ローカル LLM では通常不要)                                                |
| timeoutMs      | number | no   | タイムアウト (ms)。省略時 30000                                                     |
| minIntervalMs  | number | no   | リクエスト間隔の下限 (ms)。省略時 0                                                 |
| maxTokens      | number | no   | 応答の上限トークン数。省略時 2000                                                   |
| maxTokensLimit | number | no   | 上限が足りず本文が空で切れた場合の自動引き上げの天井。省略時 16000                  |

```yaml
seriesLlm:
    url: 'http://localhost:11434/v1'
    model: 'qwen2.5:7b-instruct'
```

- reasoning 系モデルは思考にトークンを使うため、`maxTokens` が小さいと本文が空のまま切れる。その場合は**自動で 4 倍ずつ引き上げて再試行**し、成功した値を以後の既定として使うため通常は指定不要

---

### aiAssist

#### AI による検索・番組要約・録画字幕への質問

OpenAI 互換 Chat Completions API を使い、自然文を既存の番組検索条件へ変換し、番組を要約し、録画字幕について質問できる。各機能は個別に有効化する必要があり、既定では全て無効。外部サービスを指定した場合、送信内容はそのサービスへ送られる。

| 機能 | 有効にしたときに送るもの | 送らないもの |
| --- | --- | --- |
| `naturalSearch` | 利用者の入力文、検索条件を作るための放送局名・ジャンル名 | 番組表、録画一覧、視聴履歴 |
| `programSummary` | 選択した番組の番組名・説明・詳細・放送局名・放送日時、利用者が入力した要約への希望。録画を選んだ場合は、その録画の字幕索引から取り出した字幕テキスト | 映像・音声・画像、ほかの録画 |
| `recordedQuestion` | 質問文と、選択した録画 1 件の字幕索引から取り出した時刻付き字幕テキスト | 映像・音声・画像、ほかの録画 |

どの機能も利用者のアカウント情報、EPGStation の設定や資格情報は送らない。`apiKey` を設定した場合は、選択した AI 接続先へ認証用 Authorization ヘッダーとして送る (キーの値はブラウザー応答・ログへ出さない)。録画に関する送信元は選択した録画だけで、音声を外部の文字起こし API へ送る機能はない。入力文と字幕には番組情報などの外部テキストが含まれ得るため、接続先とモデルの扱いを確認してから有効化すること。送信前には画面で実際のメッセージを確認できる。AI の応答はテキストとして表示し、予約やルールは自動作成しない。

`url` は OpenAI 互換 API のベース URL、`model` はモデル名、`apiKey` は任意の認証キー、`timeoutMs` は応答待ちの上限。ローカルの Ollama などでは通常 API キーを省略できる。設定画面から登録した API キーは `ISecretCrypto` で暗号化して `app_setting` に保存し、ブラウザーの応答には返さない。環境変数で指定した項目は config.yml や画面表示より優先され、API キーも表示されない。

| プロパティ | 種類 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `naturalSearch.enabled` | boolean | `false` | 自然文検索を有効にする |
| `programSummary.enabled` | boolean | `false` | 番組要約を有効にする |
| `recordedQuestion.enabled` | boolean | `false` | 録画字幕への質問を有効にする |
| 各機能の `url` | string | - | OpenAI 互換 API のベース URL |
| 各機能の `model` | string | - | モデル名 |
| 各機能の `apiKey` | string | - | API キー。ローカル API では通常不要 |
| 各機能の `timeoutMs` | number | `30000` | 1 回の要求のタイムアウト |
| `maxCallsPerDay` | number | `20` | 全機能を合算した 1 日あたりの呼び出し上限 |
| `maxInputChars` | number | `12000` | 1 回に送る入力の文字数上限 |
| `maxCaptionChars` | number | `10000` | 1 回に送る字幕テキストの文字数上限 |
| `allowNonAdmin` | boolean | `false` | 認証有効時、管理者以外のログイン利用者にも許可する |

例として自然文検索だけをローカル API で有効にする場合:

```yaml
aiAssist:
    naturalSearch:
        enabled: true
        url: 'http://localhost:11434/v1'
        model: 'qwen2.5:7b-instruct'
        timeoutMs: 30000
```

認証有効時は既定で管理者のみ利用できる。利用者にも許可する場合は `allowNonAdmin: true` にする。1 日あたりの上限は Tokyo の日付で数え、上限へ達するとその日の要求を拒否する。

次の環境変数は個別の設定項目を上書きする。機能名は `NATURAL_SEARCH`、`PROGRAM_SUMMARY`、`RECORDED_QUESTION`。

| 環境変数 | 上書きする項目 |
| --- | --- |
| `EPGSTATION_AIASSIST_<FEATURE>_ENABLED` | 各機能の有効・無効 |
| `EPGSTATION_AIASSIST_<FEATURE>_URL` | 各機能の接続先 URL |
| `EPGSTATION_AIASSIST_<FEATURE>_MODEL` | 各機能のモデル名 |
| `EPGSTATION_AIASSIST_<FEATURE>_API_KEY` | 各機能の API キー |
| `EPGSTATION_AIASSIST_<FEATURE>_TIMEOUT_MS` | 各機能のタイムアウト |
| `EPGSTATION_AIASSIST_MAX_CALLS_PER_DAY` | 全機能の 1 日あたり上限 |
| `EPGSTATION_AIASSIST_MAX_INPUT_CHARS` | 1 回の入力文字数上限 |
| `EPGSTATION_AIASSIST_MAX_CAPTION_CHARS` | 字幕テキストの文字数上限 |
| `EPGSTATION_AIASSIST_ALLOW_NON_ADMIN` | 管理者以外への許可 |

---

### seriesRepair

#### 既存録画のシリーズ情報の自動補完

話数・サブタイトル・放送回が欠けた録画だけを、しょぼいカレンダーの放送予定と作品辞書で後から補完する
(SERIES-04)。全録画を定期的に再解析するのではなく、欠落がある録画だけを DB の条件で抽出する。
**LLM は使わない**。手動確定・手動紐付けの録画には書かず、既存の話数・放送回・所属は変えない
(欠けた項目だけを埋める)。有効・無効は機能フラグ `seriesLibrary` に従う。

- 起動から `delayMs` 後に 1 回目を実行し、以後は直前の実行の終わりから `intervalMs` ごとに実行する
- 1 回の実行は `maxItemsPerRun` 件まで。残りは次回の定期実行で続きから処理する
- 録画が放送中・録画中の間は `chunkIntervalMs` より長く待つ (録画を止めはしない)
- 外部 API の一時障害は指数バックオフで再試行 (1 時間ずつ倍増、上限 24 時間。429 は 6 時間から)。
  連続 5 回失敗したら判定不能として `noDataRecheckDays` 日後に一度だけ再確認する
- バックフィル・放送回コメント修復と同時には走らない (先に走っている方を優先し、定期実行は 10 分後に再試行)

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| object | -            | no   |

| 子プロパティ名      | 種類    | 必須 | 説明                                                                                                  |
| ------------------- | ------- | ---- | ----------------------------------------------------------------------------------------------------- |
| enable              | boolean | no   | 定期実行と起動後の実行を行うか。省略時 true (手動の開始 API は動く)                                   |
| delayMs             | number  | no   | 起動から最初の実行までの待ち (ms)。省略時 600000 (10 分)                                              |
| intervalMs          | number  | no   | 定期実行の間隔 (ms)。省略時 21600000 (6 時間)。下限 60000                                             |
| chunkSize           | number  | no   | 1 チャンクで取得する録画件数。省略時 25 (1〜500)                                                      |
| maxItemsPerRun      | number  | no   | 1 回の実行で処理する件数の上限。省略時 100                                                            |
| chunkIntervalMs     | number  | no   | チャンク間の待ち (ms)。省略時 750                                                                     |
| noDataRecheckDays   | number  | no   | 判定不能の録画を再確認するまでの日数。省略時 14。7〜30 に丸める                                       |

```yaml
seriesRepair:
    enable: true
    maxItemsPerRun: 100
    noDataRecheckDays: 14
```

---

### seriesQualityInspection

#### 録画品質の自動検査

録画ファイルの存在・形式・再生時間を ffprobe で軽量に確かめる (SERIES-05)。**全編デコードはしない**。
検査結果は録画品質の判定 (`evaluateRecordedQuality`) の材料として使うだけで、品質は断定しない。
メタデータ修復 (`seriesRepair`) とは別ジョブで、同時には走らない (先に走っている方を優先し、定期実行は 10 分後に再試行)。
有効・無効は機能フラグ `seriesLibrary` に従う。

- 起動から `delayMs` 後に 1 回目を実行し、以後は直前の実行の終わりから `intervalMs` ごとに実行する
- 1 回の実行は `maxItemsPerRun` 件 (ffprobe を呼んだ件数) まで。残りは次回の定期実行で続きから処理する
- ファイルは 1 件ずつ逐次に検査し、件ごとに `itemIntervalMs` 待つ。録画・エンコード・ライブ配信の最中は待ちを延ばし、定期実行は開始しない
- **検査済みで、サイズ・更新時刻・検査版のどれも変わっていないファイルは再検査しない** (ファイルの stat だけで飛ばす)
- 録画中の録画は対象外
- 保存先のディレクトリが見えない・アクセスできないときは「保存先オフライン」として再試行待ちにする (削除扱いにしない。約 30 分後に再確認)
- ffprobe のタイムアウトは一時失敗として指数バックオフ (1 時間ずつ倍増、上限 24 時間。連続 5 回で解析失敗へ移す)
- ffprobe の失敗・ファイル欠落は解析失敗。`recheckDays` 日後に一度だけ再確認する

| 項目              | 型      | 必須 | 説明                                                                                 |
| ----------------- | ------- | ---- | ------------------------------------------------------------------------------------ |
| enable            | boolean | no   | false で定期実行と起動後の実行を止める。手動の開始 API は動く。省略時 true             |
| delayMs           | number  | no   | 起動後の初回実行までの待ち (ms)。省略時 900000 (15 分)                               |
| intervalMs        | number  | no   | 定期実行の間隔 (ms)。省略時 21600000 (6 時間)。1 分〜7 日に丸める                    |
| maxItemsPerRun    | number  | no   | 1 回の実行で ffprobe を呼ぶ件数の上限。省略時 50 (1〜1000)                           |
| itemIntervalMs    | number  | no   | ファイル 1 件ごとの待ち (ms)。省略時 1000。負荷の最中は 4 倍                          |
| recheckDays       | number  | no   | 解析失敗を再確認するまでの日数。省略時 30。7〜90 に丸める                            |

```yaml
seriesQualityInspection:
    enable: true
    maxItemsPerRun: 50
    itemIntervalMs: 1000
    recheckDays: 30
```

---

### notifications

#### Webhook / Discord への通知 (`featureFlags.notifications: true` のときだけ有効)

| 子プロパティ名             | 種類    | 必須 | 説明                                                                                         |
| -------------------------- | ------- | ---- | -------------------------------------------------------------------------------------------- |
| targets                    | array   | yes  | 通知先の一覧。各項目は `name` / `type` (`webhook` か `discord`) / `url` / `secret` / `events` |
| maxAttempts                | number  | no   | 送信の最大試行回数 (既定 5)                                                                  |
| baseDelayMs                | number  | no   | 再試行の待ち時間の基準 (ms、既定 1000)                                                       |
| timeoutMs                  | number  | no   | 1 回の送信のタイムアウト (ms、既定 10000)                                                    |
| allowPrivateNetworkTargets | boolean | no   | `true` で、ローカル / プライベートアドレス宛の通知を許可する (SSRF ガードを外す。既定 `false`) |

`events` に指定できるイベントは `recording.started` / `recording.completed` / `recording.partial` / `recording.failed` / `recording.startFailed` / `recording.dropped` (ドロップ検出) / `recording.missed` (録り逃し) / `program.starting` (番組開始前のリマインダー)。`secret` は Webhook の署名に使う。**`url` と `secret` は秘密情報なので、リポジトリへ入れない。**

```yaml
notifications:
    targets:
        - name: discord
          type: discord
          url: https://discord.com/api/webhooks/...
          events: [recording.completed, recording.failed]
```

### metadataDefaults / metadataSharedDataUrl / metadataChannelMappingPath / seriesDefaults

#### シリーズの作品辞書 (メタデータ) の既定値

設定画面 (DB) に値がないときだけ使う既定値。トークンなどの秘密情報はここへ書かず、設定画面から入れる。

- `metadataDefaults.annict` / `wikidata` / `syobocal`: `enabled` と自動同期の間隔 (`workSyncIntervalMs` 既定 7 日 / `syncIntervalMs` 既定 7 日 / `titleSyncIntervalMs` 既定 24 時間。0 以下で自動同期を止める)。Wikidata の取り込みは既定で有効。
- `metadataDefaults.cacheTtlMs`: 外部サービスの応答のキャッシュ期限 (ms)。
- `metadataDefaults.endpoints`: `syobocal` / `annict` / `wikidata` / `fxtwitter` / `sharedData` の URL。Cloudflare などを手前に置くときに差し替える (元サービスと同じインターフェースを保つこと)。
- `metadataDefaults.endpoints.syobocal`: 既定はしょぼいカレンダーのミラー「番組暦」(`https://bangumi.stuayu.com/db.php`)。同じ場所の `/api/v1/` の JSON を使う (JSON に必要な項目が無い古いミラーでは `db.php` を使う)。サーバーエラー・接続失敗・想定外の応答のとき、またはミラーの全件取り込みが終わっていないときは本家へ問い合わせる。本家だけを使う場合は `https://cal.syoboi.jp/db.php` を指定する。
- `metadataSharedDataUrl`: 共有静的データ (チャンネルマッピング表・エイリアス辞書) を取得する URL。起動時と `metadataSharedDataUpdateIntervalMs` (既定 24 時間、0 で起動時のみ) ごとに取得し、失敗時は前回のキャッシュ、同梱データの順に使う。
- `metadataChannelMappingPath`: しょぼいカレンダーの ChID と Mirakurun の networkId / serviceId の対応表 (JSON)。同梱データを上書き・追加する。
- `seriesDefaults.matchThreshold`: シリーズ自動マッピングの一致のしきい値 (例 0.6)。

### seriesStartup

#### 起動時のシリーズ照合 (`featureFlags.seriesLibrary` が有効なとき既定で動作)

| 子プロパティ名  | 種類    | デフォルト値 | 説明                                                                         |
| --------------- | ------- | ------------ | ---------------------------------------------------------------------------- |
| enable          | boolean | true         | `false` で起動時の自動実行を止める                                           |
| rescanUnlinked  | boolean | true         | `true`: 未リンクの録画を毎回先頭から再照合 / `false`: 前回の続きから新規分だけ |
| delayMs         | number  | 420000       | 起動からパイプライン開始までの待ち時間 (ms、7 分)                            |
| dictionaryWaitMs | number | 1800000      | 作品辞書の同期の完了を待つ上限 (ms、30 分)                                   |

```yaml
seriesStartup:
    enable: true
    rescanUnlinked: true
```

### updateChecker

#### 新しいバージョンの公開チェック

GitHub Releases を定期的に確認し、新しいバージョンが公開されていれば Web UI で知らせる。
`featureFlags.updateNotification` が有効な場合のみ動作する (既定は有効)。
git clone した環境では、サーバー設定画面の「更新」タブから**リリース版**または**追従ブランチ (既定 main) の最新コミット**へワンクリックで更新できる (git checkout → 依存インストール → ビルド → 再起動)。

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| object | -            | no   |

- 子プロパティは以下の通り

| 子プロパティ名    | 種類    | 必須 | 説明                                                                                   |
| ----------------- | ------- | ---- | -------------------------------------------------------------------------------------- |
| repository        | string  | no   | 監視するリポジトリ (`owner/repo` 形式)。省略時 `stuayu/EPGStation`                     |
| branch            | string  | no   | 「最新の開発版へ更新」で追従するブランチ。省略時 `main`                                |
| checkIntervalMs   | number  | no   | チェック間隔 (ms)。省略時 6 時間。0 以下でチェックを停止する                           |
| includePrerelease | boolean | no   | プレリリース (rc / beta / alpha) も通知するか。省略時 true (UI では色を変えて区別する) |

```yaml
updateChecker:
    repository: 'stuayu/EPGStation'
    branch: 'main'
    checkIntervalMs: 21600000
    includePrerelease: true
```

---

### dataBroadcasting

#### データ放送 (BML) 配信

`featureFlags.dataBroadcasting` が有効な場合のみ動作する (既定は有効)。
ライブ・録画再生画面でデータ放送を有効にすると、クライアントは WebSocket (`/api/dataBroadcasting/ws`) 経由でカルーセルのモジュール等を受け取る。
BML の描画は npm 依存の `web-bml` (tsukumijima/web-bml) が担い、映像は引き続き EPGStation 側のプレイヤーが再生する。

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| object | -            | no   |

- 子プロパティは以下の通り

| 子プロパティ名 | 種類   | 必須 | 説明                                                                                       |
| -------------- | ------ | ---- | ------------------------------------------------------------------------------------------ |
| maxStreams     | number | no   | WebSocket 経由のデータ放送ストリームの同時本数上限。省略時 4。超えると最も古い接続を閉じる |

```yaml
dataBroadcasting:
    maxStreams: 4
```

---

### amatsukaze

#### CM カット・ロゴ消しを Amatsukaze に任せる

エンコードプリセット (`encode`) の `cmd` に `dist/AmatsukazeEncodeTool.js` を指定すると、録画後のエンコードを
[Amatsukaze](https://github.com/nekopanda/Amatsukaze) に投げられる。`AmatsukazeAddTask` でキューに投入したあと
`AmatsukazeServer` へ TCP 接続して自分のタスクだけを追跡し、進捗・処理状況 (キュー待ち・エンコード中など) を
EPGStation のエンコード画面へリアルタイムに表示する。失敗した場合は Amatsukaze 側の失敗理由がそのまま表示される。

`encode` の書式例:

```yaml
encode:
    - id: amatsukaze
      name: Amatsukaze
      cmd: '%NODE% %ROOT%/dist/AmatsukazeEncodeTool.js プロファイル名'
      suffix: .mp4
      # キュー待ちの時間も含むためタイムアウト倍率は長めにする
      rate: 12.0
```

このセクション自体は上記の `amatsukaze` オブジェクトで、接続先・投入方法・パス変換をまとめて設定する。

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| object | -            | no   |

- 子プロパティは以下の通り

| 子プロパティ名   | 種類               | 必須 | 説明                                                                                    |
| ---------------- | ------------------- | ---- | ---------------------------------------------------------------------------------------- |
| host             | string              | no   | AmatsukazeServer のアドレス。省略時 `localhost`                                          |
| port             | number              | no   | AmatsukazeServer のポート。省略時 32768                                                  |
| addTaskPath      | string              | no   | `AmatsukazeAddTask` (.exe) のパス                                                        |
| addTaskLauncher  | 文字列の配列        | no   | AddTask の起動前に実行するコマンド。未指定・空配列なら `addTaskPath` を直接起動          |
| amatsukazeRoot   | string              | no   | Amatsukaze のルートディレクトリ (`AmatsukazeAddTask` の `-r`。未起動時の自動起動に使う)  |
| monoPath         | string              | no   | Windows 以外で `AmatsukazeAddTask.exe` を mono 経由で起動する場合の mono のパス          |
| profile          | string              | no   | 既定のプロファイル名。エンコードコマンドの第 1 引数で上書きできる                        |
| priority         | number              | no   | キューの優先度 (1〜5)。省略時 3                                                          |
| noMove           | boolean             | no   | TS ファイルを「転送済み」フォルダへ移動しない (`--no-move`)。省略時 true                 |
| connectTimeoutMs | number              | no   | AmatsukazeServer への接続を諦めるまでの時間 (ms)。省略時 60000                           |
| taskTimeoutMs    | number              | no   | タスクの状態が変化しないまま経過したら諦める時間 (ms)。省略時 0 (打ち切らない)           |
| pathMappings     | 子プロパティの配列  | no   | EPGStation と Amatsukaze が別マシンにある場合の入出力パス変換 (下記参照)                 |

- `pathMappings` の子プロパティは以下の通り

| 子プロパティ名 | 種類   | 必須 | 説明                                  |
| -------------- | ------ | ---- | ------------------------------------- |
| local          | string | yes  | EPGStation 側から見たパスの先頭部分   |
| remote         | string | yes  | Amatsukaze 側から見た対応するパスの先頭部分 |

`local` から始まるパスを `remote` に置き換えて `AmatsukazeServer` へ渡し、`AmatsukazeServer` が返したパスは
`remote` → `local` に戻して EPGStation 側で扱う。

```yaml
amatsukaze:
    host: localhost
    port: 32768
    addTaskPath: /home/user/Amatsukaze/exe_files/AmatsukazeAddTask.exe
    # launcher 使用時はコマンドと各引数を配列要素に分ける
    # addTaskLauncher: ['docker', 'exec', 'amatsukaze']
    amatsukazeRoot: /home/user/Amatsukaze
    monoPath: /usr/bin/mono
    profile: デフォルト
    priority: 3
    noMove: true
    connectTimeoutMs: 60000
    taskTimeoutMs: 0
    pathMappings:
        - local: /mnt/recorded
          remote: \\nas\recorded
```

##### Docker 版 Amatsukaze を使う

Docker 内の `AmatsukazeAddTask` を実行する場合は、`addTaskLauncher` に Docker コマンドを配列で指定し、
`addTaskPath` にはコンテナ内の実行パスを書く。`pathMappings.remote` もコンテナ内から見えるパスにする。
例では録画ディレクトリを `/mnt/recorded` としてコンテナへ `/media/recorded` でマウントする。

```yaml
amatsukaze:
    addTaskLauncher: ['docker', 'exec', 'amatsukaze']
    addTaskPath: /Amatsukaze/AmatsukazeAddTask
    host: localhost
    port: 32768
    pathMappings:
        - local: /mnt/recorded
          remote: /media/recorded
```

`AmatsukazeServer` の TCP ポート (既定 32768) も EPGStation から接続できるようコンテナ外へ公開し、
`host` と `port` にその接続先を設定する。`addTaskLauncher` は Docker 以外のラッパースクリプトや SSH にも使える。
配列の各要素は個別の引数として渡すため、空白を含む引数もそのまま指定できる。

- **この項目は GUI から編集できない (`editable: 'ymlOnly'`、理由: `notYetWired`)**。
  エンコードコマンド (`dist/AmatsukazeEncodeTool.js`) は録画エンコードとは独立したプロセスとして起動され、
  画面で変更した設定 (DB オーバーレイ) を読まずに config.yml だけを読む。そのため GUI 編集を許すと
  「画面では変わっているのに実際のエンコードには反映されない」状態になってしまうため、当面は
  config.yml の直接編集のみに限定している
- 従来の `config/amatsukaze_addtask.bat.template` (出力ファイルの存在を一定間隔で見に行くだけの方式) は
  進捗も失敗理由も分からないため同梱をやめた。使っていた場合は encode プリセットの cmd を
  `dist/AmatsukazeEncodeTool.js` に差し替える

---

## 詳細設定

### needToReplaceEnclosingCharacters

#### 番組情報の囲み文字を [] で括った文字に置換するか

| 種類    | デフォルト値 | 必須 |
| ------- | ------------ | ---- |
| boolean | true         | no   |

```yaml
needToReplaceEnclosingCharacters: true
```

### isHideDuplicateSubChannel

#### 内容が親チャンネルと同じサブチャンネルを番組表・放映中に表示しないか

同一 networkId 内で serviceId が最小のチャンネルを親とし、自身の番組がすべて親の同時刻・同名の番組と一致するサブチャンネル (○○２ / ○○３ など) を番組表・放映中の一覧から除外する。

未運用のサブチャンネルまで全サービスを返すチューナーサーバ (recisdb-proxy など) では、親と同じ EIT がサブサービスにも載るため同じ番組の列が並んでしまう。この設定はその重複を隠すためのもの。サブチャンネルが親と異なる番組を放送している間は除外されない。

| 種類    | デフォルト値 | 必須 |
| ------- | ------------ | ---- |
| boolean | true         | no   |

```yaml
isHideDuplicateSubChannel: true
```

### recPriority

#### 録画時に Mirakurun へ渡されるプライオリティ

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 2            | no   |

```yaml
recPriority: 20
```

### conflictPriority

#### 競合録画時に Mirakurun へ渡されるプライオリティ

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 1            | no   |

- 予約が競合する番組に適用される
- 予約 priority (1〜5) は既定値 3 を基準に差分として加算される。録画 priority は常に `streamingPriority + 1` 以上とし、競合録画は同じ予約 priority の通常録画より 1 以上低くする。`recPriority` / `conflictPriority` / `streamingPriority` を変更した場合も、この順序条件を保つため Mirakurun へ渡す値を下限・上限で調整する。

```yaml
conflictPriority: 10
```

### timeSpecifiedStartMargin

#### 手動予約時の開始マージン(秒)

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 1            | no   |

```yaml
timeSpecifiedStartMargin: 2
```

### timeSpecifiedEndMargin

#### 手動予約時の終了マージン(秒)

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 1            | no   |

```yaml
timeSpecifiedEndMargin: 2
```

### recording.resultRetentionDays

#### 録画結果セッションの保存期間。開始前に失敗した録画も対象

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 90           | no   |

```yaml
recording:
    resultRetentionDays: 90
```

### recordedHistoryRetentionPeriodDays

#### 重複確認用に使用する番組名を保管する期間

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 90           | no   |

```yaml
recordedHistoryRetentionPeriodDays: 180
```

### epgUpdateIntervalTime

#### 番組情報を更新する時間の間隔 (分)

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 10           | no   |

```yaml
epgUpdateIntervalTime: 15
```

### epgFullRefreshIntervalTime

#### event stream が動いていても番組表を全件取り直す間隔 (分)

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 360          | no   |

```yaml
epgFullRefreshIntervalTime: 360
```

Mirakurun の event stream は**差分しか運ばない**。既存番組の `update` は届き続けるのに
新しく増えた番組の `create` が届かない状態になると、EPGStation の DB は古いまま残り、
**再起動して全件取得が走るまで番組表が増えない**。

これを検知するための既存のウォッチドッグは「イベントが一定時間来ないこと」しか見ていないため、
イベントが届き続けているこのケースでは発火しない。そこで event stream の状態に関わらず、
この間隔ごとに `getPrograms()` で全件取り直して DB を突き合わせる。

`0` で無効。全件取得は番組数に比例して重いので、短くしすぎない (既定 6 時間)。
実行時は Operator のログに `periodic full refresh` が出る。

### epgPolling

event stream が接続できない、またはイベントなし切断が続く場合のサービス単位 EPG polling。
`enabled` は既定 `true`、`intervalSec` は既定 `60` 秒、`maxChannels` は既定 `8` 局。
対象はライブ配信中、録画中、数分以内に録画開始予定の順で選ぶ。event stream の有効なイベント受信で停止する (接続成功だけでは停止しない)。

| 設定 | 既定値 | 範囲 |
| --- | --- | --- |
| preserveUncovered | false | 部分応答で確定番組の連続時間範囲外を保持 |
| intervalSec | 60 | 10〜3600秒 |
| maxChannels | 8 | 1〜100局 |
| requestTimeoutMs | 未指定 (期限なし) | 1000〜120000ms |
| fullRequestTimeoutMs | 600000 | 1000〜600000ms |
| silentDisconnectThreshold | 2 | 1〜10回 |
| fullRefreshRetrySec | 未指定 (連続失敗時は 1→2→4→8→16→30 分、上限 30 分待つ。指定時は指定値とこの待ち時間の長いほう) | 10〜3600秒 |
| cycleBudgetMs | 未指定 (上限なし) | 1000〜120000ms (サービス番組取得の総待ち上限) |
| silentStreamPollingSec | 0 | 0〜3600秒 (0で無効) |
| periodicRefreshStartHour | 0 | 0〜23時 (JST) |
| periodicRefreshEndHour | 0 | 0〜23時 (JST) |
| periodicRefreshWeekdays | 全曜日 | 0(日)〜6(土) の配列 |
| periodicQuietBeforeRecordingSec | 0 | 0〜3600秒 |

開始・終了が同値なら終日。日跨ぎの窓は開始日の曜日を採用し、空の曜日配列は定期全件更新を無効にする。
録画中・指定秒以内に録画開始する予約がある場合、設定有効時は定期全件取得の開始を延期する。
これはEPGStationの定期API取得だけを制御する。起動時・障害復旧・差分更新、バックエンド自身の放送波EPG取得は対象外。

取得APIの待機のみ期限付き。DB書込みはトランザクション完了まで排他を維持する。
空の全件取得は失敗として扱い、取得できた局の現行番組だけを置換する。未取得局の番組は保存期間による通常削除まで保持する (明示的に除外設定された局の現行番組は除く)。preserveUncovered が有効な場合は同じ局でも確定番組の連続取得時間帯に完全に含まれる旧番組だけを置換する。未定時間の番組は取得範囲に数えない。範囲外の旧番組が残る可能性があるため、完全性を保証するものではない。未指定または false は従来の局全体置換。

### epgRetentionTime

#### 過去の番組表データを残す時間 (時間)

終了した番組の情報をどれだけ残すかを指定する。`0` なら終了した番組を順次削除する (従来の動作)。
`-1` を指定すると削除せず**無期限に保存**する (過去の番組表を遡って見られるが DB は増え続ける)。

保存期間内の番組は EPG の全件更新時にも削除されない。

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 0            | no   |

```yaml
# 過去 30 日分を残す
epgRetentionTime: 720
```

```yaml
# 無期限に残す
epgRetentionTime: -1
```

### epgDeleteIntervalTime

#### 過去の番組表データを削除する間隔 (分)

省略時は `epgUpdateIntervalTime` と同じ間隔で削除する。`epgRetentionTime` が `-1` (無期限) の場合は削除自体が行われない。

| 種類   | デフォルト値                 | 必須 |
| ------ | ---------------------------- | ---- |
| number | epgUpdateIntervalTime と同じ | no   |

```yaml
epgDeleteIntervalTime: 60
```

### reservation

#### 予約の競合判定・チューナー割当方式

| 子項目 | 種類 | デフォルト値 | 必須 | 説明 |
| ------ | ---- | ------------ | ---- | ---- |
| scheduler | string | `planner` | no | `planner` は区間単位の予約スケジューラ、`legacy` は従来方式 |
| samePriorityOrder | string | earlier | no | 同優先度・同種内で先登録または小さいルールIDを優先。laterで逆順 |
| tunerHandoffMaxTailLossSec | number | 15 | no | 末尾欠け許可の上限 (秒)。0〜60。0で途中の明け渡し無効 |
| tunerHandoffEpgTimeoutMs | number | 3000 | no | 明け渡し前のEPG照合総待ち時間 (ms)。100〜5000 |
| allowedHeadLossSec | number | 15 | no | plannerの先頭欠け許可上限 (秒)。0〜60 |
| onAirReserveWindowMinutes | number | 15 | no | EIT 更新時に直近予約を追従する範囲 (分)。10〜120 |
| broadcastStatusFallbackTtlSec | number | 300 | no | 放送波情報の補完キャッシュ保持時間 (秒)。10〜3600 |
| broadcastStatusFallbackTimeoutMs | number | 3000 | no | 補完取得の応答待ち上限 (ms)。100〜3000 |

```yaml
reservation:
    scheduler: planner
    samePriorityOrder: earlier
    tunerHandoffMaxTailLossSec: 15
    tunerHandoffEpgTimeoutMs: 3000
    allowedHeadLossSec: 15
    onAirReserveWindowMinutes: 15
    broadcastStatusFallbackTtlSec: 300
    broadcastStatusFallbackTimeoutMs: 3000
```

追加の数値設定は Web 設定から変更でき、次回の処理から適用される。Web API は範囲外・非数値を拒否する。YAML 直接編集では範囲外・非数値を既定値に戻し、小数は整数に丸める。補完取得の待ち上限を超えても DB の取得自体は中断せず、古い補完値またはチューナー由来の値を返す。追従範囲を広げると DB の対象予約が増える。

新スケジューラへ切り替えると、予約の競合判定と録画側のチューナー計画に同じ計画結果を使う。
`planner` が既定の予約スケジューラ。`reservation:` がある場合も `scheduler` を省略すれば planner を使う。従来方式へ戻す場合は `reservation.scheduler: legacy` を指定する。`plannedEndAt` は planner のときだけ有効。`legacy` では予約の `endAt` を使う。

### dlna

DLNA 録画機の探索とコンテンツ一覧のキャッシュを有効にする設定。既定では無効で、sidecar は起動しない。有効にする前に `dlna-sidecar/README.md` に従い Python 3.13 以上と依存パッケージを準備する。設定変更には Operator の再起動が必要。

```yaml
dlna:
    enabled: false
    pythonPath: python3 # Windows の既定は python
    sidecarDir: dlna-sidecar
    discoverIntervalSec: 600
    # interface: 192.168.0.10
```

`pythonPath` は Python の実行ファイル、`sidecarDir` は sidecar のディレクトリで、相対パスはリポジトリ直下を基準にする。探索間隔は秒単位で 60〜86400 に丸める。`interface` は探索に使う LAN 側 IPv4 アドレスで、省略すると OS に任せる。

### transfer

DLNA 録画機との転送ジョブ (Move と、録画機からのダビング受信) の設定。`dlna.enabled` が true のときだけ動く。値は実行時に読み直すため、Operator の再起動は要らない。転送は録画機のコピー回数を消費するため、実機で確認してから使う。

```yaml
transfer:
    maxConcurrent: 1
    waitWhileRecordingCount: 1
    finalizeDelaySec: 0
    receivePort: 57000
```

- `maxConcurrent`: 同時に実行する転送の上限 (1〜4、既定 1)。同じ機器への転送は常に 1 件ずつ。
- `waitWhileRecordingCount`: 録画中の本数がこの値以上なら新規の転送を開始しない (既定 1、0 で録画を待たない)。実行中の転送は止めない。
- `finalizeDelaySec`: FINALIZE の前に待つ秒数 (0〜60、既定 0)。機器によっては待ちが要る。
- `receivePort`: ダビング受信の待受ポート (既定 57000)。

### 取り込みフォルダーの監視 (importDirs / importWatch*)

EDCB など EPGStation の外で録画したファイルを、フォルダーごと監視して取り込み、追加・削除に追従させる設定。画面は **録画済み > 「取り込み」タブ** の「監視設定」から編集できる (保存した値は GUI の差分として保存され、`config.yml` には書き戻さない)。**値は実行のたびに読み直すため、Operator の再起動は要らない**。`featureFlags.externalFileImport` が有効なときだけ使える。

```yaml
importDirs:
    - name: edcb
      path: '/mnt/edcb/recorded'
importDefaultMode: register
importWatch: true
importWatchIntervalSec: 300
importWatchRealtime: true
importWatchOnMissing: mark
importWatchMissingGraceSec: 3600
importWatchOnDirRemoved: keep
```

- `importDirs`: 監視するフォルダーの一覧。`name` は英数字と `_ . -` の 64 文字まで (録画の登録に親ディレクトリ名として保存される。`tmp` と録画ディレクトリ名は使えない。名前を変えると、そのフォルダー由来の録画は「設定から外れた」扱いになる)、`path` は絶対パス。配下のサブフォルダーも対象。
- `importDefaultMode`: `register` は元ファイルを動かさず登録だけを行う (既定)。`move` は録画ディレクトリへ移動する。**追加・削除への追従の対象は `register` で取り込んだファイルだけ** (`move` は録画ディレクトリへ移した時点で EPGStation の管理下になる)。
- `importFileNamePatterns`: EDCB のファイル名から放送日時・番組名・局名を推定するときの、独自の正規表現の一覧 (既定 `[]`)。名前付きキャプチャグループ `year` / `month` / `day` / `hour` / `min` / `sec` / `name` / `channel` を使う。
- `importWatch`: `true` にすると、フォルダーを自動で監視する (既定 `false`)。画面の「今すぐ再走査」は、これが `false` でも使える。
- `importWatchIntervalSec`: 定期走査の間隔 (秒、30〜86400、既定 300)。
- `importWatchRealtime`: ファイルの変更通知 (`fs.watch`) でも監視し、追加・削除をすぐ検知する (既定 `true`)。**NAS などの共有フォルダーでは変更通知が届かないことがある**が、定期走査が働くので追従できる。通知が使えないフォルダーは、「取り込み」タブに「定期走査のみ」と表示する。
- `importWatchOnMissing`: 取り込み済みの元ファイルが無くなったときの扱い。`mark` (既定) は「ファイルなし」の印を付けて残す。`delete` は印を付けてから猶予 (`importWatchMissingGraceSec`) が過ぎたとき、**登録だけ**を削除する。元ファイルが戻れば、印は自動で外れる。
- `importWatchMissingGraceSec`: `delete` のとき、無くなってから登録を削除するまでの猶予 (秒、0〜2592000、既定 3600)。
- `importWatchOnDirRemoved`: フォルダーを `importDirs` から外したときの扱い。`keep` (既定) は「設定から外れた」の印を付けて残す (フォルダーを設定へ戻せば再生できる)。`delete` は印を付けてから猶予が過ぎたとき、**登録だけ**を削除する。

**安全装置** (実ファイルには一切触れず、登録だけを扱う):

- フォルダーに触れない間 (共有フォルダーの切断・マウント解除) は、何も判断しない。
- 1 つのフォルダーで一度に大半 (5 件以上かつ 80% 以上) のファイルが無いと判定されたときは、フォルダーの切断とみなし、削除しない (印だけを付ける)。
- 削除は、印を付けてから猶予が過ぎたときだけ行う (config の一時的な読み違いでも、登録を失わない)。
- プロテクトされた録画は削除せず、印のまま残す。
- 書き込み中のファイル (最後の更新から 30 秒未満) は取り込まず、落ち着いてから取り込む。

### edcb

#### EDCB 連携のベース URL (読み取り専用)

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| object | -            | no   |

- `url`: EDCB サーバのベース URL (例: `http://192.168.0.10:5510`)。`http` / `https` のみ許可し、それ以外は拒否する。
- `showReserves`: EDCB の予約を画面に表示するか (既定 `false`)。表示はクライアントが `GET /api/edcb/reserves` の計画を使う。
- `allowImport`: EDCB の予約を EPGStation に取り込むかを許可するか (既定 `false`)。`true` でない限り `POST /api/edcb/reserves/import` は何も書かずに 403 (`EdcbImportNotAllowed`) で拒否する。既存ツールが EDCB の録画完了時に録画ファイルを EPGStation へ登録しているため、予約を取り込むと同じ番組が二重録画になる。**EDCB の予約を EPGStation に引き継ぐ用途のみ**で有効にする。
- `ctrlUrl`: EDCB の TCP 接続先 (例: `tcp://127.0.0.1:4510`)。予約の制御 (追加・変更・削除) でのみ使う。`tcp://` 以外・解析不能は拒否する。EDCB 側 (EpgTimerSrv) で TCP/IP サーバを有効にする必要がある。
- `allowControl`: EDCB の予約の操作 (追加・変更・削除) を許可するか (既定 `true`)。`ctrlUrl` 設定時だけ `/api/edcb/control/*` が実行できる。`false` のときは制御 API は EDCB へ一切接続せず 403 (`EdcbControlNotAllowed`) で拒否する。**制御は本番の予約に直接影響する**ため、`ctrlUrl` を設定するのは EDCB を操作させたいときだけにし、外部公開する場合は認証や接続元制限を行うこと。
- `dropSyncIntervalMin`: EDCB のドロップ情報を定期的に EPGStation の録画へ同期する間隔 (分、既定 `0` = 無効)。1 以上で有効 (5〜1440 分に丸める)。同期の中身は `POST /api/edcb/drops/sync` と同じで、録画ファイル名が一致し、まだドロップ情報が無い録画にだけ書く (既にあるものは上書きしない)。EDCB へは読み取り (GET) しか送らない。起動の 1 分後に最初の同期を行い、以降は設定した間隔で行う。設定は実行のたびに読み直す。何か同期した・失敗したときだけシステムログに出る。
- `notifyRecResults`: EDCB の録画結果に失敗・注意が増えたとき、`notification.targets` へ通知するか (既定 `true`)。通知先が無ければ何もしない。通知の種類は `edcb.recordingFailed` (チューナー不足・録画開始に失敗・保存でエラーなど) と `edcb.recordingWarning` (一部のみ録画・別フォルダへ保存など) で、通知先の `events` に書けば選べる。起動時は過去の結果を通知せず、以降に増えたものだけを通知する (開始が 24 時間より前のもの、一度に 11 件目以降は通知しない)。
- EDCB API (`/api/edcb/status`・`/api/edcb/reserves`・`/api/edcb/reserves/import`・`/api/edcb/drops`・`/api/edcb/drops/sync`) は、この URL に対して EDCB の `/api/EnumReserveInfo` と `/api/EnumRecInfo` へ **GET だけ** (読み取り専用) を送る。POST は送らない。予約の制御 API (`/api/edcb/control/reserves`・`/api/edcb/control/reserves/{reserveId}`) は `ctrlUrl` に対して CtrlCmd (TCP) の予約一覧・追加・変更・削除・サービス一覧・番組表取得を送る。
- `edcb` 未設定なら EDCB API は 503 を返す。URL が http/https 以外でも 503 で拒否する。ただし `GET /api/edcb/status` は未設定でも 200 で `configured: false` を返す (表示・取り込み・制御の許可の実効値も一緒に返す)。
- リクエストのタイムアウトは 30 秒、応答サイズの上限は 64MiB、リダイレクトは追わない。
- 予約の取り込み (`/api/edcb/reserves/import`) は実行時に EDCB から取得し直して計画を再計算し、取り込み可能なものだけを手動予約として登録する。eventId があり同じ局の番組が DB にあれば programId 指定、なければ時刻指定予約。EDCB のマージンが null でなければ秒をそのまま引き継ぐ。1 件の失敗で残りを止めず、ID ごとに成否と理由を返す。
- 予約の制御 (`/api/edcb/control/reserves`) は EDCB の予約を直接追加・変更・削除する。追加は EPGStation の DB の番組を基準に EDCB のサービス一覧・番組表 (開始の前後 5 分) と突き合わせ、同じイベント ID かつ開始時刻差 5 分以内のイベントが必須 (一致しなければ 404)。同じ局・同じイベントの予約が既にあれば 409。終了済み番組は 400。変更は取得した予約オブジェクトをそのまま使い指定項目だけを置き換える (有効な recMode は 0〜4、無効は 0→9 / 1→5 / 2→6 / 3→7 / 4→8)。削除は存在確認 (無ければ 404) してから削除する。追加・変更・削除は 1 本の直列キューで実行するため、同時実行による二重予約が起きない。優先度は 1〜5、マージンは -3600〜3600 秒 (開始と終了は両方指定か両方なし)。成功と失敗はシステムログに reserveId / programId 付きで残る。
- ドロップの同期 (`/api/edcb/drops/sync`) は **ファイル名** (EDCB の filePath のベースネームと登録済み動画ファイルのベースネーム。`\` と `/` の両方を区切りとする) で対応づける。時刻は使わない。同じベースネームが EDCB 側・EPGStation 側のどちらかで複数ある場合は対象外。dropLogFileId が既にある録画は上書きせずスキップする。
- 保存されるドロップログは `dropLog` ディレクトリの `edcb-{recordedId}.log` (EDCB の情報を記した短いテキスト) で、DropLogFile (errorCnt=0, dropCnt=drops, scramblingCnt=scrambles) として録画に紐づく。途中で失敗したら作ったファイルと行を戻す。
- 値は実行のたびに読み直すため、再起動は要らない。

```yaml
edcb:
    url: 'http://192.168.0.10:5510'
    showReserves: false
    allowImport: false
    ctrlUrl: 'tcp://127.0.0.1:4510'
    allowControl: true
    dropSyncIntervalMin: 60
```

### dlnaMediaServer

同じ宅内ネットワークのテレビで EPGStation を選びます。**既定は ON**。アカウントや外部サイドカーは不要です。テレビのホームネットワーク再生で「EPGStation」を選び、ライブなら「ライブ → 地上波 → 宮城 → 放送局」、録画なら「録画 → シリーズ別」または「録画 → 地域別」へ進みます。地域は既存の番組表と同じ局情報から判定し、分からなければ「地域未設定」と表示します。以前の録画 ID と配信 URL は引き続き利用できます。

```yaml
dlnaMediaServer:
    enabled: true
    friendlyName: EPGStation
    port: 8200
    # interface: 192.168.0.10  # 複数 NIC のときはテレビから届く宅内 IPv4 を明示
```

- 設定変更は Service の次回起動で反映。無効化は `enabled: false`。外部レコーダーの `dlna.enabled` とは別設定です。
- SSDP (UDP 1900) と専用 HTTP (TCP 8200) は宅内向けで、通常の Web ポートではありません。未指定時は識別できる宅内 IPv4 が一つの場合だけ起動。候補無し・複数の場合はログを確認し `interface` を指定します。**更新前に 0.0.0.0 を指定していた場合は宅内 IPv4 への変更が必要です。** localhost の明示指定は同一ホスト内のテスト専用です。Docker などでは探索パケットが実 LAN に届く構成が必要です。
- 独自ログインは追加していません。同じ対象サブネットの機器から見えるので、招待客や隔離したい機器と共用しない LAN を選んでください。Cloudflare Access や Tailscale の既存設定は変更せず、ポート転送・公開トンネルは作らないでください。SSDP はルーターを越すことを前提にしていません。
- ライブは、テレビが読める形 (REGZA で確認) で配信します。項目は放送番組として表示し (`videoBroadcast` クラス、チャンネル番号、`arib:objectType`)、`res` には必ず `DLNA.ORG_PN` を付けます (付いていない項目は REGZA が一覧から外します)。映像は 188 バイトの TS に 4 バイトのタイムスタンプを付けた 192 バイトの形式 (`/live/<局 ID>.m2ts`、`video/vnd.dlna.mpeg-tts`) で返します。従来の `/live/<局 ID>.ts` (188 バイト) も使えます。
- `liveSi` (既定 true): ライブの TS から番組情報 (EIT)・局名 (SDT)・ロゴ (CDT)・時刻などの表を覚え、新しい接続の先頭と、ロゴが流れてこない間に差し込みます。テレビの番組情報・ロゴの表示を早めます。映像の本体は変えません。`false` で放送波のままにします。
- `liveSiFormat` (既定 `sit`): `liveSi` が有効なときの SI の形です。`sit` は Panasonic のレコーダーが REGZA へ送る「部分 TS」と同じ形で、PAT のプログラム 0 を SIT (PID `0x1f`、table_id `0x7f`) に付け替え、現在の番組の記述子 (番組名・概要・詳細・ジャンル・音声・映像の情報) と局名をそこへ入れ、NIT・SDT・EIT・時刻・BIT・CDT は配信から外します (Panasonic の TS にそれらは無いため)。`broadcast` は放送波の SI を整えて渡します。REGZA の「番組説明」の表示は、SIT から作られます。
- `liveSiNormalize` (既定 true、`liveSiFormat: broadcast` のとき): `liveSi` が有効なとき、配信する SDT・EIT を「1 サービスだけの TS」の形に整えます (他のサービス・他の TS の分を除き、現在の番組を実行中、次の番組を未実行にします。CRC は付け直します)。Panasonic のレコーダーなど、作り直した TS に近い形にして、REGZA が番組情報を読めるようにするためです。
- `showUnencrypted` (既定 false): DTCP-IP が使えるときにも、暗号化なしの `res` を一覧へ出すか。既定では保護付きだけを出します (REGZA は放送番組の項目を保護付きの `res` で再生します)。TS の録画も同じで、保護付きの `res` だけを出します (MP4 の録画は従来どおり通常の `res` を出します)。DTCP-IP が使えないとき (無効、認証情報なし、起動失敗) は、`res` が無くならないよう暗号化なしを常に出します。
- `compatDeclarations` (既定 false): 機器記述 (description.xml) へ `X_DLNADOC` (DMS-1.50)、`X_JLABSDOC` (SERVER-1.0)、`X_JLABSCAP` (serve-1.0) を足します。Panasonic のレコーダーの宣言のうち配信に当たるものだけで、REGZA で番組情報などが出るかを確かめるためのものです。規格の適合試験は行っていないので、必要なときだけ有効にしてください。
- `trace` (既定 false): DLNA の要求 (Host、UA、SOAP 本文、応答状態) を `system.log` に出す診断用です。
- `dtcpSource`: DTCP-IP の保護配信。許諾済みの認証情報を、EPGStation を動かすプロセスの環境変数 `DTCP_SOURCE_CERTIFICATE` (証明書 88 バイトの 16 進) と `DTCP_SOURCE_PRIVATE_KEY` (秘密鍵 20 バイトの 16 進) に設定し、`enabled: true` と `interface` (テレビへ広告する宅内 IPv4) を書くと、ライブの項目に暗号化 `res` を足します。認証情報は設定ファイルへ書かないでください。未設定・不正・起動失敗のときは暗号化 `res` を出さず、暗号化なしの配信だけを続けます。`akePort` / `httpPort` を固定し、ファイアウォールで宅内だけに許可してください。認証済みの鍵は `data/dtcpSourceState.json` に保存し、再起動しても引き継ぎます (鍵を含むため、`data` の他のファイルと同じ扱いで管理してください)。**録画の暗号化配信は未対応**で、現在はライブだけです。
- 一覧表示と HEAD はチューナーを使いません。ライブ選局時に既存の Mirakurun / mirakc バックエンドから 188 バイト MPEG-TS を受け、映像は変換せず (`.m2ts` はタイムスタンプを付けるだけで) 返します。現在のライブ配信は同時 2 本までで、録画より低い優先度。シーク非対応、切断時は解放します。宅内テレビへの配信も省電力判定の視聴数に含めます。非対応の入力や保護された入力は配信せず、テレビ側の対応コーデックが必要です。
- 録画は録画中・失敗・管理外の参照ファイルを除き、登録済み録画フォルダー内の通常ファイルのみ。録画では HEAD / HTTP Range を利用できます。保護付き外部録画を取り込んだり、中継する機能ではありません。機器識別子 (UDN) は `data/dlnaMediaServer.json` に保持します。

### epgRealtime

### power

#### 録画後の省電力

`power.enabled` を `true` にし、`afterRecording` を `standby` / `hibernate` / `shutdown` にすると省電力が動きます。録画・録画準備・エンコード・配信がなく、指定したアイドル時間が続き、次の予約の張り付き開始まで `minGapMinutes` 以上ある場合に実行します。既定は無効 (`enabled: false`, `afterRecording: none`) です。休止前 60 秒に `power.suspending` 通知を送り、Web UI から取消できます。取消後は次に稼働状態からアイドル状態へ移るまで休止を見送ります。

| 子項目 | 種類 | デフォルト値 | 説明 |
| --- | --- | --- | --- |
| enabled | boolean | false | 省電力を有効にする |
| afterRecording | string | `none` | `none` / `standby` / `hibernate` / `shutdown` |
| idleMinutes | number | 10 | 無稼働状態が続く時間 (分) |
| minGapMinutes | number | 30 | 次の予約までに必要な時間 (分) |
| wakeBeforeSec | number | 300 | 次の予約開始より何秒早く復帰するか |
| commands | object | `{}` | `windows` / `linux` の `standby` / `hibernate` / `shutdown` / `wake` コマンド上書き。コマンド文字列はシェルで実行。復帰コマンド内の `%WAKE_AT%` は ISO 時刻、`%WAKE_AT_UNIX%` は Unix 秒へ置換 |

```yaml
power:
    enabled: false
    afterRecording: hibernate
    idleMinutes: 10
    minGapMinutes: 30
    wakeBeforeSec: 300
```

転送・取り込み・サムネイル・EPG更新・保存先復旧中や活動状態が不明なときは休止しません。休止直前にも設定・予約・稼働状況を再確認します。Linux/Windowsのみ対応し、他OSではコマンドを実行しません。idleMinutesは1〜1440、minGapMinutesは1〜10080、wakeBeforeSecは0〜3600。

OS のウェイクタイマー設定と権限は `windows-setup.md` / `linux-setup.md` を参照してください。

### epgRealtime

#### EPG のリアルタイム同期

災害発生時の特別番組への差し替えや前番組の延長による番組情報の変更を、`epgUpdateIntervalTime` の周期を待たずに DB へ反映する。

Mirakurun / recisdb-proxy の event stream から受け取った更新イベントのうち、次のいずれかに該当するものだけを先行して反映する (それ以外は従来どおり周期反映のままなので DB の負荷は増えない)。

- 番組の消滅・付け替え (`remove` / `redefine`)
- 放送時間未定 (ARIB の `duration = 0xFFFFFF`) への変更 — 放送時刻に関わらず対象
- `urgentWindowMinutes` 以内に始まる、または放送中の番組の更新

機能の有効・無効は機能フラグ `featureFlags.epgRealtimeSync` で切り替える (未指定なら有効)。この項目は反映の細かい挙動を調整するためのもので、すべて省略できる。

| 子項目              | 種類   | デフォルト値 | 必須 | 説明                                                             |
| ------------------- | ------ | ------------ | ---- | ---------------------------------------------------------------- |
| debounceMs          | number | 500          | no   | 連続して届く更新を 1 回の DB 更新にまとめるための待ち時間 (ミリ秒) |
| minIntervalMs       | number | 500          | no   | 先行反映同士の最小間隔 (ミリ秒)                                  |
| urgentWindowMinutes | number | 180          | no   | これ以内に始まる番組の変更を即時反映の対象とする (分)            |

```yaml
epgRealtime:
    debounceMs: 500
    minIntervalMs: 500
    urgentWindowMinutes: 180
```

mirakc を使っている場合、番組情報の更新は元々 serviceId 単位で 10 秒ごとに反映されるため、この設定は影響しない。

recisdb-proxy のような Mirakurun 互換実装を使う場合は、`tunerServerType: mirakurun` を明示して自動判定を無効にすること (`/api/config/server` を返さない実装は mirakc と誤判定される)。

### observability

#### OpenTelemetry traces / metrics

既定では無効。`enabled: true` のときだけ Node SDK を読み込み、OTLP/HTTP で traces と metrics を送信する。ログは従来どおり log4js で記録する。Operator と Service は別プロセスとして個別に初期化し、`service.name` には `operator` / `service` の種別を付加する。

| 子項目 | 種類 | デフォルト値 | 必須 | 説明 |
| ------ | ---- | ------------ | ---- | ---- |
| enabled | boolean | false | no | OpenTelemetry を有効にする |
| endpoint | string | — | 有効時 | OTLP/HTTP Collector の base URL。例: `http://localhost:4318` |
| serviceName | string | `epgstation` | no | `service.name` のアプリケーション名 |

```yaml
observability:
    otel:
        enabled: true
        endpoint: 'http://localhost:4318'
        serviceName: epgstation
```

有効化と endpoint 変更は再起動後に反映される。

### isSuppressReservesUpdateAllLog

#### 予約定期更新時のログ出力を抑えるか

| 種類    | デフォルト値 | 必須 |
| ------- | ------------ | ---- |
| boolean | false        | no   |

```yaml
isSuppressReservesUpdateAllLog: true
```

### channelOrder

#### チャンネルの並び順を指定

| 種類     | デフォルト値 | 必須 |
| -------- | ------------ | ---- |
| number[] | -            | no   |

- `http://<MirakurunAddress:port>/api/services` もしくは `http://<EPGStationAddress:port>/api/channels` で確認できる
  id を入力

```yaml
channelOrder:
    - 3273601024
    - 3273701032
    - 3273801040
    - 3274101064
    - 3273901048
    - 3274201072
    - 3274001056
```

### sidOrder

#### sid でチャンネルの並び順を指定

| 種類     | デフォルト値 | 必須 |
| -------- | ------------ | ---- |
| number[] | -            | no   |

- `http://<MirakurunAddress:port>/api/services` もしくは `http://<EPGStationAddress:port>/api/channels` で確認できる
  serviceId を入力

**channelOrder が存在する場合はそちらが優先されるため注意**

```yaml
sidOrder:
    - 1024
    - 1032
    - 1040
    - 1064
    - 1048
    - 1072
    - 1056
```

### excludeChannels

#### 除外するチャンネルを指定

| 種類     | デフォルト値 | 必須 |
| -------- | ------------ | ---- |
| number[] | -            | no   |

- `http://<MirakurunAddress:port>/api/services` もしくは `http://<EPGStationAddress:port>/api/channels` で確認できる
  id を入力

```yaml
excludeChannels:
    - 3239123608
    - 400231
```

### excludeSids

#### sid で除外するチャンネルを指定

| 種類     | デフォルト値 | 必須 |
| -------- | ------------ | ---- |
| number[] | -            | no   |

- `http://<MirakurunAddress:port>/api/services` もしくは `http://<EPGStationAddress:port>/api/channels` で確認できる
  serviceId を入力

```yaml
excludeSids:
    - 23608
    - 231
```

### gid

#### EPGStation が利用するグループ ID or グループ名

| 種類             | デフォルト値 | 必須 |
| ---------------- | ------------ | ---- |
| string \| number | -            | no   |

```yaml
gid: hoge
```

### uid

#### EPGStation が利用するユーザー ID or ユーザー名

| 種類             | デフォルト値 | 必須 |
| ---------------- | ------------ | ---- |
| string \| number | -            | no   |

```yaml
uid: fuga
```

### isEnabledDropCheck

#### 録画時のドロップチェックを有効化する

| 種類    | デフォルト値 | 必須 |
| ------- | ------------ | ---- |
| boolean | false        | no   |

```yaml
isEnabledDropCheck: true
```

### dropLog

#### ドロップチェック時に生成される .log ファイルの保存先

| 種類   | デフォルト値                                                          | 必須 |
| ------ | --------------------------------------------------------------------- | ---- |
| string | /hoge/EPGStation/drop (EPGStation 直下の drop ディレクトリのフルパス) | no   |

- フルパスで指定する

```yaml
dropLog: '/hoge/fuga',
```

### subDirectory

#### サブディレクトリとして動作させる (リバースプロキシ利用時を想定)

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | -            | no   |

- `http://<IPaddress>:<Port>/<subDirectory>`として動作する

```yaml
subDirectory: subdir
```

### apiServers

#### Suagger UI で使用するサーバリスト

| 種類     | デフォルト値                | 必須 |
| -------- | --------------------------- | ---- |
| string[] | [ 'http://localhost:8888' ] | no   |

```yaml
apiServers:
    - http://localhost:8888
    - http://xxx.xxx.xxx.xxx:8888
```

[WebAPI Document](./webapi.md)

### isAllowAllCORS

#### CORS ヘッダーをすべて許可する (いずれ真面目に実装した際に削除する予定)

| 種類    | デフォルト値 | 必須 |
| ------- | ------------ | ---- |
| boolean | false        | no   |

---

## ファイル保存先

### recorded

#### 録画ファイルの保存先

| 種類               | デフォルト値           | 必須 |
| ------------------ | ---------------------- | ---- |
| 子プロパティの配列 | 下記デフォルト値を参照 | no   |

- デフォルト値

```yaml
recorded:
    - name: recorded
      path: /hoge/huge/EPGStation/recorded # EPGStation 直下にある recorded のフルパス
```

- 子プロパティは以下の通り

| 子プロパティ名 | 種類               | 必須 | 説明                                                                          |
| -------------- | ------------------ | ---- | ----------------------------------------------------------------------------- |
| name           | string             | yes  | Web インターフェイス上で表示される名前                                        |
| path           | string             | yes  | 保存先ディレクトリパス (フルパスで指定すること)                               |
| limitThreshold | number             | no   | 空き容量限界閾値 (単位 MB)。これを超えると action, limit で指定した動作を行う |
| action         | 'remove' \| 'none' | no   | 下記の limitThreshold 説明を参照                                              |
| limitCmd       | string             | no   | limitThreshold を超えた時に実行するコマンド                                   |
| mountMarker    | string             | no   | 保存先に事前作成するマウント確認ファイルの名前 (例: .epgstation-volume)。自動作成しない |

- フルパスで指定する

##### limitThreshold 説明

- remove
    - 空き容量が閾値以下の間、確認のたびに古い録画を 1 件削除する (recording.storageAutoDeleteEnabled: false で停止)
- none
    - 何もしない

```yaml
recorded:
    - name: hoge-name
      path: 'HOGE-HUGA'
```

### recordedTmp

#### 録画ファイルの一時保存先

録画が完了したら recorded で指定したディレクトリへ移動する。NAS利用時は一時保存先をローカルSSDに配置すれば、録画中にNASへ書き込まずに済む。移動失敗時は原本を保持する。

各保存先に mountMarker を設定する場合は、実際のボリュームが接続されている状態で確認ファイルを手動作成する。空ファイルでもよい。マーカーが無ければ選択・録画開始・再開時の切り詰め・自動削除を抑止する。マーカーは完全なマウント識別や継続監視ではない。ストレージ画面ではマウント未確認と容量取得不能を区別する。

保留原本の復旧は既定で無効。明示的な復旧先とマーカーを指定すると、録画・配信・encode・転送等が停止しているときに1周期1件ずつコピーを試みる。ファイル名は recovered-録画ID-動画ID.ts (元の拡張子を維持)。同名ファイルはSHA-256が一致する場合だけ再利用し、DBの参照先と復旧状態を同一トランザクションで更新する。元の一時録画ファイルは削除しない。元の予約のフォルダ/命名規則と異なる場合があり、後処理は自動再実行しない。コピー途上の障害で内容不一致の同名ファイルが残る場合は管理者の確認が必要。原本削除と参照リースは未実装。

一時保存先の容量不足時も通常保存先に録画してよい場合に限り storageTmpFallbackEnabled を有効にする。この切替は録画開始前のみで、録画中の書込エラーから無欠損で再開する機能ではない。

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | -            | no   |

- フルパスで指定する

```yaml
recordedTmp: '/hoge/fuga'
```

### recordedFormat

#### 録画ファイルのファイル名テンプレート

| 種類   | デフォルト値                                           | 必須 |
| ------ | ------------------------------------------------------ | ---- |
| string | %YEAR%年%MONTH%月%DAY%日%HOUR%時%MIN%分%SEC%秒-%TITLE% | no   |

- 使用可能な変数は以下の通り

| 変数名              | 説明                          |
| ------------------- | ----------------------------- |
| %YEAR%              | 年                            |
| %SHORTYEAR%         | 年 (下２桁)                   |
| %MONTH%             | 月                            |
| %DAY%               | 日付                          |
| %HOUR%              | 時                            |
| %MIN%               | 分                            |
| %SEC%               | 秒                            |
| %DOW%               | 曜日                          |
| %TYPE%              | "GR" \| "BS" \| "CS" \| "SKY" |
| %CHID%              | Channel ID                    |
| %CHNAME%            | チャンネル名                  |
| %HALF_WIDTH_CHNAME% | チャンネル名 (半角)           |
| %CH%                | チャンネル番号                |
| %SID%               | サービス ID                   |
| %ID%                | Program ID                    |
| %TITLE%             | 番組タイトル                  |
| %HALF_WIDTH_TITLE%  | 番組タイトル (半角)           |

```yaml
recordedFormat: '%TITLE% [%CHNAME%] %YEAR%年%MONTH%月%DAY%日(%DOW%曜日)'
```

### recordedFileExtension

#### 録画ファイルの拡張子

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | .ts          | no   |

- MPEG2-TS の拡張子は`.ts` `.mts` `.m2t` `.m2ts`のいずれかが望ましい
- ピリオド`.`を付け忘れないように

```yaml
recordedFileExtension: .m2ts
```

### storageLimitCheckIntervalTime

#### ストレージの空き容量をチェックする間隔 (秒)

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 60           | no   |

```yaml
storageLimitCheckIntervalTime: 120
```

### thumbnail

#### サムネイル画像ファイルの保存先

| 種類   | デフォルト値                                                                    | 必須 |
| ------ | ------------------------------------------------------------------------------- | ---- |
| string | /hoge/EPGStation/thumbnail (EPGStation 直下の thumbnail ディレクトリのフルパス) | no   |

```yaml
thumbnail: '/hoge/thumbs'
```

### thumbnailCmd

#### サムネイル生成時のコマンド

| 種類   | デフォルト値                                                                                        | 必須 |
| ------ | --------------------------------------------------------------------------------------------------- | ---- |
| string | '%FFMPEG% -ss %THUMBNAIL_POSITION% -y -i %INPUT% -vframes 1 -f image2 -s %THUMBNAIL_SIZE% %OUTPUT%' | no   |

- 置換される変数は以下の通り

| 変数名               | 説明                                    |
| -------------------- | --------------------------------------- |
| %FFMPEG%             | EPGStation が利用している ffmpeg のパス |
| %INPUT%              | 入力ファイルパス                        |
| %OUTPUT%             | 出力ファイルパス                        |
| %THUMBNAIL_POSITION% | サムネイル再生位置 (秒)                 |
| %THUMBNAIL_SIZE%     | サムネイルの画像のサイズ                |

```yaml
thumbnailCmd: '%FFMPEG% -ss %THUMBNAIL_POSITION% -y -i %INPUT% -vframes 1 -f image2 -s %THUMBNAIL_SIZE% %OUTPUT%'
```

### thumbnailSize

#### サムネイル画像の解像度

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | 480x270      | no   |

- 横解像度 x 縦解像度で記載する（x は小文字のエックス）

```yaml
thumbnailSize: '320x180'
```

### thumbnailPosition

#### サムネイル画像を生成する再生位置（秒）

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 5            | no   |

```yaml
thumbnailPosition: 30
```

### thumbnailSearchDuration

#### サムネイル候補を探す時間範囲（秒）

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 1200         | no   |

録画先頭から指定秒数までを候補探索範囲にする。既定は20分。録画が設定値より短い場合は録画全体を使う。`0` は全編、負値も `0` に丸めて全編を使う。設定画面から変更でき、再起動不要。

```yaml
thumbnailSearchDuration: 1200
```

### thumbnailFormat

#### サムネイルの画像形式

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | `jpeg`       | no   |

`jpeg` または `webp`。設定画面から変更でき、再起動不要。

```yaml
thumbnailFormat: jpeg
```

### thumbnailProfile

#### サムネイルの品質プロファイル

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | `balanced`   | no   |

`fast` / `balanced` / `quality`。`fast` は候補画像の解析をせず、候補を 5 枚にして速く作る。`quality` は候補を 50 枚にして選ぶ。`balanced` は `thumbnailCandidateCount` の枚数 (既定 20) で選ぶ。API で再生成するときにプロファイルを指定した場合は、そちらを優先する。設定画面から変更でき、再起動不要。

```yaml
thumbnailProfile: balanced
```

### thumbnailCandidateCount

#### サムネイルの候補数 (`balanced` のとき)

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 20           | no   |

`thumbnailProfile` が `balanced` のときに、`thumbnailSearchDuration` の範囲から選ぶ候補画像の枚数。`fast` は 5、`quality` は 50 に固定される。設定画面から変更でき、再起動不要。

```yaml
thumbnailCandidateCount: 20
```

### thumbnailStorageRoot

#### サムネイルの保存先

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | (空)         | no   |

サムネイル画像の保存先ディレクトリ。空のときは `thumbnail` と同じ場所を使う。**変更には再起動が必要。** 既存のサムネイルは移動されないので、変えるときは手動で移す。

```yaml
thumbnailStorageRoot: '%ROOT%/thumbnail'
```

### thumbnailPosterWidth

#### サムネイル (poster) を保存するときの横幅

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 1280         | no   |

録画一覧などに使う poster 画像の保存幅 (px)。設定画面から変更でき、再起動不要。

```yaml
thumbnailPosterWidth: 1280
```

### heavyAnalysis

#### Whisper 文字起こし・OCR テロップ索引

```yaml
heavyAnalysis:
    windowStart: '01:00'
    windowEnd: '06:00'
    recordingStartGuardMinutes: 15
    maxActiveRecordings: 0
    d1:
        enabled: false
        command: ''
        args: []
    d2:
        enabled: false
        command: ''
        args: ['%INPUT%', 'stdout']
        programGenres: [0, 2]
```

既定は D1 / D2 とも無効です。どの拠点でも録画と解析はその拠点の中だけで行い、録画ファイルを別拠点へ送る処理はありません。Whisper は `ffmpeg` で音声をローカルの mono 16 kHz WAV にし、管理者が指定した Whisper プログラムへ渡します。音声や画像を外部 API へ送信しません。OCR は C2 のシーンタイルを再利用して各フレームの上下 20% だけを切り出し、D2 の設定コマンドへ渡します。D2 は `programGenres` に含まれる番組だけを処理します (0 はニュース・報道、2 は情報・ワイドショー)。

`command` と `args` は配列引数で実行され、シェルを介しません。値は画面・API の応答では伏せられ、画面や API から変更できません。`config.yml` に管理者が設定してください。

- D1 は `%INPUT%` に一時 WAV、`%OUTPUT%` に拡張子なしの SRT 出力先を渡します。完了後に `%OUTPUT%.srt` を読みます。whisper.cpp では `-f %INPUT% -osrt -of %OUTPUT%` を指定できます。faster-whisper CLI では `%INPUT%` と `--output_dir` を指定してください (一時 WAV の名前は `audio.wav` です)。
- D2 は `%INPUT%` に一時 PNG を渡します。`%OUTPUT%` は任意のファイル出力先で、空の場合は標準出力を読みます。Tesseract では `['%INPUT%', 'stdout']` を使えます。
- `windowStart` を含み `windowEnd` を含まないサーバーのローカル時刻です。開始・終了が同じなら終日、開始が終了より遅ければ日をまたぎます。録画中の件数が `maxActiveRecordings` を超えたときや、開始が `recordingStartGuardMinutes` 以内にあるときは待ちます。D1 / D2 は既存のサムネイル・字幕索引・シーンタイルと同じ直列キューで 1 件ずつ実行します。
- `enabled: true` にする前に、短い録画 1 本で試験します。D1 は字幕トラックがない録画、D2 は C2 タイルがあるニュース・情報番組を使います。試験結果は `data/d12-analysis-benchmark.json` に保存され、Operator は次の解析判定から再起動なしで読み込みます。

ログイン認証が無効な拠点では、サーバー上で次のコマンドを実行します。CLI は設定済みのコマンドだけを使い、録画 DB を読み取り専用で開いて通常の索引処理を試します。録画中の件数が上限を超えている場合と、録画開始ガード時間内に予約がある場合は試験を開始しません。DB の各読み取りは短い処理として閉じ、Whisper / OCR 実行中に読み取り transaction を保持しません。生成した字幕・OCR 索引は保存しません。

```sh
node dist/HeavyAnalysisBenchmarkTool.js <recordedId> <d1|d2>
# または
npm run benchmark-heavy-analysis -- <recordedId> <d1|d2>
```

例えば録画 ID 123 の D1 を試す場合は `npm run benchmark-heavy-analysis -- 123 d1` です。完了時に所要時間、番組長、CPU/GPU 使用率、合否を表示します。終了コード 0 は合格、1 は不合格または実行失敗です。GPU 非対応時は `unavailable` と表示します。CLI と稼働中 Operator は同じ結果ファイルを原子的に更新し、コマンドの設定・引数を変えた場合は再試験が必要です。

```http
POST /api/recorded/{recordedId}/heavy-analysis-benchmark
Content-Type: application/json

{"kind":"d1"}
```

応答の `jobId` を使って進捗と結果を取得します。

```http
GET /api/heavy-analysis-benchmarks/{jobId}
```

`status` が `completed` かつ `passed` が `true` で、`elapsedMs` が `programDurationMs` の半分以下のときだけ、その種類を有効にできます。CPU / GPU 使用率は合否判定に使いません。D1 と D2 は別々に試験します。試験実行中は 2 秒間隔で標本を取り、状態 API に平均と最大 (%) を返します。CPU は `os.cpus()` の時間差分から計算するホスト全体の使用率です。GPU は `nvidia-smi` が使える NVIDIA GPU のみ対応し、複数 GPU がある場合は各標本で最も高い値を使います。`gpuUtilizationAvailable` が `false` の場合は GPU 値を返しません。NVIDIA 以外の GPU は未対応です。結果は拠点ローカルの `data/d12-analysis-benchmark.json` に設定のハッシュ、時間、取得できた使用率を保存します。以前の使用率項目がない保存結果も読み込めます。コマンド、引数、ffmpeg 設定を変えると再試験が必要です。API は認証が有効な環境の管理者だけが使えます。API 経由の一時ジョブ状況は Operator の再起動後に消えます。

検索結果には「字幕」「文字起こし」「OCR テロップ」の由来を表示します。録画字幕を使う AI 補助は従来どおり字幕由来の行だけを読みます。

### analysisBackfill

#### 過去録画の字幕索引・シーンタイル

```yaml
analysisBackfill:
    enabled: false
    windowStart: '02:00'
    windowEnd: '05:00'
    maxPerNight: 20
```

既定では無効です。有効にすると、字幕索引またはシーンタイルがない録画を `windowStart` から `windowEnd` までのサーバーのローカル時刻に、新しい録画から順に 1 件ずつ処理します。終了時刻を過ぎると次の録画を始めません。録画中は新しい処理を始めず、既存の字幕・シーンタイル用キューを通します。`maxPerNight` は失敗した録画も含めた 1 夜の最大試行数です。

処理済み・失敗の状態とその夜の試行数を `data/analysis-backfill.json` に保存します。字幕トラックがなく字幕索引が空になった録画も処理済みとして記録し、再起動後や次の夜に繰り返し処理しません。以前の設定がない既存録画も対象です。失敗した録画は失敗として保存して後続録画へ進みます。無効にした場合は次の処理を始めません。

### uploadTempDir

#### ファイルアップロード時の利用する一時領域

| 種類   | デフォルト値                                                                        | 必須 |
| ------ | ----------------------------------------------------------------------------------- | ---- |
| string | /hoge/EPGStation/data/upload (EPGStation 直下の data/upload ディレクトリのフルパス) | no   |

```yaml
uploadTempDir: '/hoge/tmp/upload'
```

### captureStorageRoot

#### キャプチャライブラリの画像保存先

| 種類   | デフォルト値                                                                          | 必須 |
| ------ | ------------------------------------------------------------------------------------- | ---- |
| string | /hoge/EPGStation/data/captures (EPGStation 直下の data/captures ディレクトリのフルパス) | no   |

キャプチャライブラリ (`/captures`) に保存する画像ファイルのディレクトリ。保存名は画像の sha256 から決まる。DB を失っても EXIF が残っていれば `POST /api/captures/rebuild` (管理者限定) で再構築できる。再構築はこのディレクトリを走査するので、`.` で始まるファイルとフォルダ (一時ファイルと `.thumbnails` のサムネイルキャッシュ) は対象外になる。設定画面から変更でき、再起動不要 (次回の保存・走査から反映)。

```yaml
captureStorageRoot: '/hoge/EPGStation/data/captures'
```

---

## 外部コマンド実行

### reserveNewAddtionCommand

- 録画予約の新規追加時に実行されるコマンド

### reserveUpdateCommand

- 録画情報の更新時に実行されるコマンド

### reservedeletedCommand

- 録画予約の削除時に実行されるコマンド

### recordingPreStartCommand

- 録画準備の開始時に実行されるコマンド

### recordingPrepRecFailedCommand

- 録画準備の失敗時に実行されるコマンド

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | -            | no   |

- 実行時に渡される環境変数は以下の通り

| 変数名                 | 種類           | 説明                          |
| ---------------------- | -------------- | ----------------------------- |
| PROGRAMID              | number         | Program ID                    |
| RESERVEID              | number \| ''   | 予約 ID                        |
| RULEID                 | number \| ''   | ルール ID。手動予約は空文字    |
| CHANNELTYPE            | string         | 'GR' \| 'BS' \| 'CS' \| 'SKY' |
| CHANNELID              | number         | Channel ID                    |
| CHANNELNAME            | string \| null | 放送局名                      |
| HALF_WIDTH_CHANNELNAME | string \| null | 放送局名(半角)                |
| STARTAT                | number         | 開始時刻 (UNIX time)          |
| ENDAT                  | number         | 終了時刻 (UNIX time)          |
| DURATION               | number         | 長さ (ms)                     |
| NAME                   | string         | 番組名                        |
| HALF_WIDTH_NAME        | string         | 番組名(半角)                  |
| DESCRIPTION            | string \| null | 番組概要                      |
| HALF_WIDTH_DESCRIPTION | string \| null | 番組概要(半角)                |
| EXTENDED               | string \| null | 番組詳細                      |
| HALF_WIDTH_EXTENDED    | string \| null | 番組詳細(半角)                |

```yaml
reserveNewAddtionCommand: '/bin/node /home/hoge/fuga.js reserve'
reserveUpdateCommand: '/bin/node /home/hoge/piyo.js update'
reservedeletedCommand: '/bin/bash /home/hoge/bar.sh deleted'
recordingPreStartCommand: '/bin/bash /home/hoge/foo.sh prestart'
recordingPrepRecFailedCommand: '/usr/bin/logger prepfailed'
```

### recordingStartCommand

- 録画開始時に実行するコマンド

### recordingFinishCommand

- 録画終了時に実行するコマンド

### recordingFinishCommands

- 予約・ルールごとに選択できる録画終了コマンドの一覧
- `/api/config` には `name` のみ返す。設定 API では `cmd` を伏せ字にする
- `finishCommandName` が null・未指定、または登録名が見つからない場合は `recordingFinishCommand` を使う

```yaml
recordingFinishCommands:
  - name: move-to-archive
    cmd: '/bin/bash /home/hoge/archive.sh'
```

### recordingFailedCommand

- 録画中のエラー発生時に実行するコマンド

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | -            | no   |

- 実行時に渡される環境変数は以下の通り

| 変数名                 | 種類           | 説明                          |
| ---------------------- | -------------- | ----------------------------- |
| RECORDEDID             | number         | recorded id                   |
| RESERVEID              | number \| ''   | 予約 ID。予約なしは空文字      |
| RULEID                 | number \| ''   | ルール ID。手動予約は空文字    |
| PROGRAMID              | number         | program id                    |
| CHANNELTYPE            | string         | 'GR' \| 'BS' \| 'CS' \| 'SKY' |
| CHANNELID              | number         | channel id                    |
| CHANNELNAME            | string \| null | 放送局名                      |
| HALF_WIDTH_CHANNELNAME | string \| null | 放送局名(半角)                |
| STARTAT                | number         | 開始時刻 (UNIX time)          |
| ENDAT                  | number         | 終了時刻 (UNIX time)          |
| DURATION               | number         | 長さ (ms)                     |
| NAME                   | string         | 番組名                        |
| HALF_WIDTH_NAME        | string         | 番組名(半角)                  |
| DESCRIPTION            | string \| null | 番組概要                      |
| HALF_WIDTH_DESCRIPTION | string \| null | 番組概要(半角)                |
| EXTENDED               | string \| null | 番組詳細                      |
| HALF_WIDTH_EXTENDED    | string \| null | 番組詳細(半角)                |
| RECPATH                | string         | 録画ファイルのフルパス        |
| LOGPATH                | string\| null  | ログファイルのフルパス        |
| ERROR_CNT              | number \| null | エラーカウント                |
| DROP_CNT               | number \| null | ドロップカウント              |
| SCRAMBLING_CNT         | number \| null | スクランブルカウント          |

```yaml
recordingStartCommand: '/bin/node /home/hoge/fuga.js start'
recordingFinishCommand: '/bin/bash /home/hoge/foo.sh end'
recordingFailedCommand: '/usr/bin/logger recfailed'
```

### encodingFinishCommand

エンコード完了時のサムネイル生成はEPGStationが自動で実行する。サムネイル更新専用スクリプトをこの設定へ登録する必要はない。

- エンコード終了時に実行するコマンド

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| string | -            | no   |

- 実行時に渡される環境変数は以下の通り

| 変数名                 | 種類           | 説明                                   |
| ---------------------- | -------------- | -------------------------------------- |
| RECORDEDID             | number         | recorded id                            |
| VIDEOFILEID            | number \| null | video file id                          |
| OUTPUTPATH             | string \| null | エンコードしたビデオファイルのフルパス |
| MODE                   | string         | エンコードモード名                     |
| CHANNELID              | number         | channel id                             |
| CHANNELNAME            | string \| null | 放送局名                               |
| HALF_WIDTH_CHANNELNAME | string \| null | 放送局名(半角)                         |
| NAME                   | string         | 番組名                                 |
| HALF_WIDTH_NAME        | string         | 番組名(半角)                           |
| DESCRIPTION            | string \| null | 番組概要                               |
| HALF_WIDTH_DESCRIPTION | string \| null | 番組概要(半角)                         |
| EXTENDED               | string \| null | 番組詳細                               |
| HALF_WIDTH_EXTENDED    | string \| null | 番組詳細(半角)                         |

```yaml
encodingFinishCommand: '/bin/node /home/hoge/fuga.js finish'
```

### encodeProcessNum

#### 録画ファイルのバックグラウンドエンコードで使用されるプロセスの上限数

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 1            | no   |

```yaml
encodeProcessNum: 3
```

### streamProcessNum

#### ライブ視聴・録画再生ストリーミングで使用されるプロセスの上限数

`encodeProcessNum` とは独立した上限です。ライブ視聴および録画再生（HLS・通常ストリーミング）の
プロセス数を合計して制限します。録画ファイルのバックグラウンドエンコードが上限まで実行中でも、
この値に空きがあれば視聴を開始できます。

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 4            | no   |

```yaml
streamProcessNum: 4
```

### concurrentEncodeNum

#### 同時エンコード数

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 0            | no   |

```yaml
concurrentEncodeNum: 1
```

### audioBoost

配信時の音声ブースト倍率。既定値は `2.0`、`1.0`〜`4.0` の範囲に丸める。`1.0` では無効。
ライブ・録画再生の再エンコード配信だけに適用し、保存用 `encode` と音声コピーには適用しない。

### encodePresets

#### エンコードプリセット表の一括有効化フラグ

「ハードウェア × コーデック × 画質 × 用途」の組み合わせから、録画エンコード (`encode`) と
配信プリセット (`stream.profiles.live` / `stream.profiles.recorded.ts` / `stream.profiles.recorded.encoded`)
を自動生成する。1 つずつ手書きしてコメントアウトで管理する代わりに、使いたい軸をフラグで
指定するだけで該当する組み合わせがまとめて有効になる。

> 注意: `GET /api/config` のレスポンスにも `encodePresets` というフィールドがあるが、
> これは `encode` から作られるクライアント表示用の解決済み一覧 (配列) であり、
> ここで説明する config.yml の一括有効化フラグ (オブジェクト) とは別物である。

| 子プロパティ名 | 種類     | デフォルト値                             | 必須 | 説明                                                                            |
| -------------- | -------- | ---------------------------------------- | ---- | ------------------------------------------------------------------------------- |
| hwaccel        | string   | `software`                               | no   | `software` \| `qsv` \| `vaapi` \| `nvenc` \| `qsvencc` \| `nvencc` \| `vceencc` |
| codecs         | string[] | `[h264]`                                 | no   | `h264` \| `hevc` の配列                                                         |
| qualities      | string[] | `[1080p, 720p, 480p]`                    | no   | `2160p` \| `1080p` \| `720p` \| `480p` \| `240p` の配列                         |
| targets        | string[] | `[recorded, liveHLS, recordedStreaming]` | no   | 生成対象の配列 (下記参照)                                                       |

- `hwaccel`
    - `software`: libx264 / libx265 (CPU エンコード)
    - `qsv`: Intel Quick Sync Video (`h264_qsv` / `hevc_qsv`)
    - `vaapi`: AMD/Intel VAAPI (`h264_vaapi` / `hevc_vaapi`)。**Linux 専用**、`/dev/dri/renderD128` への
      アクセス権限が必要 (Docker では `--device /dev/dri` を渡す)。ffmpeg が対応エンコーダ付きで
      ビルドされている必要がある
    - `nvenc`: NVIDIA NVENC (`h264_nvenc` / `hevc_nvenc`)
    - `qsvencc` / `nvencc` / `vceencc`: rigaya 氏製の QSVEncC / NVEncC / VCEEncC を使う。
      実行ファイルパスは [qsvencc / nvencc / vceencc](#qsvencc) で指定する (省略時は PATH 上のコマンド名)。
      録画エンコードは `config/enc.js` が直接呼び出し、配信は「rigaya 系エンコーダ →
      パイプ → ffmpeg で remux」の 2 段構成になる (デコード・デインタレース・リサイズ・
      エンコードは rigaya 側、fMP4 / HLS のコンテナ処理は ffmpeg 側)
    - 未対応の値を書いた場合は `software` として扱われる (`codecs` / `qualities` / `targets` の
      未対応要素も同様に無視され、すべて無効なときは既定値が使われる)
- `qualities`
    - `2160p` は新4K8K衛星放送 (`BS4K` / `CS4K`) 向け。映像 15000kbps / 音声 256kbps の
      **HEVC 前提のビットレート**なので `codecs: [hevc]` と組み合わせて使う
      (H.264 で 4K を出す場合は Level 5.2 が指定されるが、同じビットレートでは画質が落ちる)
- `targets`
    - `recorded`: 録画ファイルのバックグラウンドエンコード (`config/enc.js` 経由、`encode` 相当)
    - `liveHLS`: ライブ視聴の HLS 配信 (in-memory LL-HLS、`stream.profiles.live` の container: hls 相当)
    - `recordedStreaming`: 録画再生の mp4 / HLS 配信 (`stream.profiles.recorded.{ts,encoded}` 相当)。
      HLS も in-memory LL-HLS で配信する
    - webm (vp9) はこのプリセット表の対象外。従来通り `stream.profiles` に手書きする

#### 生成されるコマンドの iOS / Safari 互換

`encodePresets` が生成するコマンドは、iPhone / iPad / Safari でそのまま再生できる形に揃えてある。

- **HLS はライブ・録画済みとも fMP4 セグメントの LL-HLS (`#EXT-X-PART`) で配信する** (メモリ上で
  セグメント化するのでディスクへは書き出さない)。Apple の HLS は **HEVC を fMP4 でしかサポートしない**ため、
  MPEG-TS セグメントでは HEVC を再生できない
- **HEVC には `hvc1` タグを付ける**。ffmpeg の既定は `hev1` で、そのままでは iOS / Safari で映像が出ない。
  rigaya 系 (QSVEncC / NVEncC / VCEEncC) はエンコーダ側にコーデックタグを指定する手段が無いため、
  後段の ffmpeg remux (`-c:v copy -tag:v hvc1`) で付ける
- **HEVC は Main プロファイル・8bit 4:2:0 に固定する**。Main10 は端末世代によってハードウェアデコードできない
  (地上波・BS/CS は元が 8bit なので Main で足りる)
- **H.264 は 720p 以上で High プロファイル**、レベルは解像度に応じて設定される (1080p で 4.1)。
  4K の H.264 は iOS のハードウェアデコード対象外なので、`2160p` を使うなら `codecs: [hevc]` にすること。H.264 出力は10bit入力でも起動できるよう `-pix_fmt yuv420p` で8bitへ変換する (QSV/VAAPI は入力フィルタの `format=nv12`、rigaya は `--output-depth 8`)。

MPEG-TS セグメントをディスクへ書き出す従来方式で運用したい場合は、`stream.profiles.recorded.*` を
手書きする (`cmd` に `%streamFileDir%` を含めるとディスク方式になる)。

#### ビットレートと速度プリセット

映像ビットレートは**画質優先**の値にしてある (H.264 基準)。HEVC は同じ画質をより低いビットレートで
出せるため、内部で 0.65 倍した値が使われる。

ただし **`qualities` の中で一番解像度が高いものだけは HEVC でも 0.65 倍せず、H.264 と同じ
ビットレートを使う**。画質一覧の先頭は「帯域を使ってでも綺麗に見たい」ときに選ぶものなので、
削った帯域ではなく画質差として出すため。対象は `qualities` の内容で決まり、
`[2160p, 1080p]` なら 2160p が、`[1080p, 720p]` なら 1080p が該当する。

| quality | 解像度 | H.264 | HEVC | 音声 |
| ------- | ------ | ----- | ---- | ---- |
| 2160p   | 2160   | 24000 kbps | 15600 kbps | 256 kbps |
| 1080p   | 1080   | 8000 kbps  | 5200 kbps  | 256 kbps |
(HEVC 列は最高解像度でない場合の値。最高解像度に当たるものは H.264 列と同じになる)
| 720p    | 720    | 4500 kbps  | 2900 kbps  | 192 kbps |
| 480p    | 480    | 2000 kbps  | 1300 kbps  | 128 kbps |
| 240p    | 240    | 1000 kbps  | 700 kbps   | 96 kbps  |

速度プリセットは用途で変わる。ライブ視聴は遅延がそのまま体感を損なうので速度優先、
録画済みファイルの配信は 1 段重いプリセットにして画質を優先する
(録画中ファイルの配信は実況と合わせて見るため低遅延側のまま)。

| 用途 | ソフトウェア | QSVEncC | NVEncC | VCEEncC |
| ---- | ------------ | ------- | ------ | ------- |
| ライブ視聴 / 録画中ファイル | `-preset veryfast` + `-tune zerolatency` 系 | `--quality faster` | `--preset P3` | `--preset fast` |
| 録画済みファイル | `-preset faster` (`-tune` なし) | `--quality balanced` | `--preset P5` | `--preset balanced` |

帯域や CPU 負荷を抑えたい場合は `codecs: [hevc]` にするか、1 段下の quality を使うこと。

#### 音声トラックの切り替え

再生中に音声トラックを切り替えられる。ストリーム API のクエリ `audioTrack` で指定する。

| 値 | 意味 |
| -- | ---- |
| `main` (既定) | 主音声 |
| `sub` | デュアルモノラル (二か国語放送) の副音声 |
| 数字 | 音声 ES のインデックス (0 始まり) |

`cmd` の中では 2 つのプレースホルダとして展開される。

- `%DUALMONOMODE%` → `-dual_mono_mode main` または `-dual_mono_mode sub` (**入力オプションなので `-i` より前に置く**)
- `%AUDIOMAP%` → 音声 ES を指定したときだけ `-map 0:v:0 -map 0:a:<n>` (出力オプション)
- `%AUDIOSELECTMAP%` → 既に映像 map がある cmd 用の `-map 0:a:<n>` (tsreadex 正規化 m2tsll など)

> **注意**: `-dual_mono_mode main` を直書きした手書きの `cmd` では音声を切り替えられない
> (置換対象が無いだけで再生自体は従来どおり動く)。切り替えたい場合は `%DUALMONOMODE%` へ置き換えること。
> `-map 0` を使う `cmd` (m2ts / m2ts-ll / ディスク方式の HLS) に `%AUDIOMAP%` を入れてはいけない
> (map 指定が二重になる)。

録画ファイルの音声トラック一覧は `GET /api/videos/{videoFileId}/audio-tracks` で取得できる。
**音声 ES が 1 本のステレオは主音声・副音声の 2 件へ展開される** (ffprobe からは二か国語放送か
ただのステレオ放送かを判別できないため)。ライブ視聴は事前に構成が分からないので、
Web UI が主音声・副音声の 2 択を常に表示する。

**優先順位 (手書き優先)**: `encode` 配列、`stream.profiles.live`、`stream.profiles.recorded.ts`、
`stream.profiles.recorded.encoded` はそれぞれ独立した単位で判定され、1 件でも手書きの設定が
既にあるセクションには自動生成を行わない (上書きしない)。旧形式 (`stream.live` / `stream.recorded`)
に手書きの設定がある場合も、対応する新形式セクションへは生成しない (新形式が優先されて
旧形式の設定が無視されてしまうのを防ぐため)。

```yaml
# Intel QSV で H.264 / HEVC の 1080p / 720p をすべての用途に対して有効化する例
encodePresets:
    hwaccel: qsv
    codecs: [h264, hevc]
    qualities: [1080p, 720p]
    targets: [recorded, liveHLS, recordedStreaming]
```

### encode

#### エンコード設定

| 子プロパティ名 | 種類               | 必須 | 説明                                                         |
| -------------- | ------------------ | ---- | ------------------------------------------------------------ |
| id             | string             | no   | プリセットを一意に識別する id (省略時は name を id とみなす) |
| name           | string             | yes  | Web インターフェイス上で表示される名称                       |
| cmd            | string             | yes  | 実行するコマンド                                             |
| suffix         | string             | no   | 出力ファイルに付加される拡張子                               |
| rate           | number             | no   | 録画時間 \* rate 後にタイムアウトする ( デフォルト値は 4.0 ) |
| video          | 映像設定プロパティ | no   | クライアント表示用の参考情報 (下記参照)                      |
| audio          | 音声設定プロパティ | no   | クライアント表示用の参考情報 (下記参照)                      |

- `suffix` を定義しなければ、非エンコードコマンドとして実行される
- `id` を省略すると `name` がそのまま識別子として扱われるため、**`name` (表示名) をリネームすると
  録画予約やクライアントに保存済みの設定が無効になる**。運用中に表示名を変更する可能性がある場合は
  `id` を明示的に指定しておくことを推奨する
- `video` / `audio` の子プロパティは `stream.profiles` の映像設定プロパティ・音声設定プロパティ (下記参照) と同じ形式
- `cmd` 内で置換される変数は以下の通り

| 変数名   | 説明                    |
| -------- | ----------------------- |
| %NODE%   | node のファイルパス     |
| %INPUT%  | 入力ファイルパス        |
| %OUTPUT% | 出力ファイルパス        |
| %ROOT%   | EPGStation の root パス |

- 実行時に渡される環境変数は以下の通り

| 変数名                 | 種類           | 説明                                                                          |
| ---------------------- | -------------- | ----------------------------------------------------------------------------- |
| RECORDEDID             | number         | recorded id                                                                   |
| INPUT                  | string         | 入力ファイルパス                                                              |
| OUTPUT                 | string         | 出力ファイルパス                                                              |
| FFMPEG                 | string         | ffmpeg パス                                                                   |
| FFPROBE                | string         | ffprobe パス                                                                  |
| DIR                    | string         | 予約時に設定した directory 文字列                                             |
| SUBDIR                 | string \| null | サブディレクトリ文字列                                                        |
| NAME                   | string         | 番組名                                                                        |
| HALF_WIDTH_NAME        | string         | 番組名(半角)                                                                  |
| DESCRIPTION            | string \| null | 番組概要                                                                      |
| HALF_WIDTH_DESCRIPTION | string \| null | 番組概要(半角)                                                                |
| EXTENDED               | string \| null | 番組詳細                                                                      |
| HALF_WIDTH_EXTENDED    | string \| null | 番組詳細(半角)                                                                |
| VIDEOTYPE              | string \| null | "mpeg2" \| "h.264" \| "h.265"                                                 |
| VIDEORESOLUTION        | string \| null | "240p" \| "480i" \| "480p" \| "720p" \| "1080i" \| "2160p" \| "4320p" \| null |
| VIDEOSTREAMCONTENT     | number \| null | video streamType                                                              |
| VIDEOCOMPONENTTYPE     | number \| null | video componentType                                                           |
| AUDIOSAMPLINGRATE      | number \| null | 16000 \| 22050 \| 24000 \| 32000 \| 44100 \| 48000                            |
| AUDIOCOMPONENTTYPE     | number \| null | audio componentType                                                           |
| CHANNELID              | number         | ChannelId mirakurun:40772/api/services で ID を確認できる                     |
| CHNNELNAME             | string         | チャンネル名                                                                  |
| HALF_WIDTH_CHANNELNAME | string         | チャンネル名 (半角)                                                           |
| GENRE1                 | number         | genre1                                                                        |
| GENRE2                 | number         | genre2                                                                        |
| GENRE3                 | number         | genre3                                                                        |
| SUBGENRE1              | number         | sub genre1                                                                    |
| SUBGENRE2              | number         | sub genre2                                                                    |
| SUBGENRE3              | number         | sub genre3                                                                    |
| START_AT               | number         | 番組開始時刻                                                                  |
| END_AT                 | number         | 番組終了時刻                                                                  |
| DROPLOG_ID             | number \| null | ドロップログ id                                                               |
| DROPLOG_PATH           | string \| null | ドロップログファイルパス                                                      |
| ERROR_CNT              | number \| null | エラーカウント                                                                |
| DROP_CNT               | number \| null | ドロップカウント                                                              |
| SCRAMBLING_CNT         | number \| null | スクランブルカウント                                                          |

```yaml
encode:
    - name: H.264
      cmd: '%NODE% %ROOT%/config/enc.js'
      suffix: .mp4
      rate: 4.0
```

- `id` / `video` / `audio` を指定する例 (`name` をリネームしても録画予約やクライアント保存済み設定が壊れない)

```yaml
encode:
    - id: h264-1080p
      name: H.264 (1080p)
      cmd: '%NODE% %ROOT%/config/enc.js'
      suffix: .mp4
      rate: 4.0
      video:
          codec: libx264
          height: 1080
          bitrate: 3000
      audio:
          codec: aac
          bitrate: 192
```

---

## 視聴設定

### streamingPriority

#### ストリーミング視聴時に Mirakurun へ渡されるプライオリティ

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 0            | no   |

```yaml
streamingPriority: 1
```

### urlscheme

#### 視聴 URL Scheme 設定

| 子プロパティ名 | 種類         | 必須 | 説明                                       |
| -------------- | ------------ | ---- | ------------------------------------------ |
| m2ts           | 孫プロパティ | no   | m2ts 形式視聴時の URL Scheme 設定          |
| video          | 孫プロパティ | no   | 録画ビデオ視聴時の URL Scheme 設定         |
| download       | 孫プロパティ | no   | 録画ビデオダウンロード時の URL Scheme 設定 |

| 孫プロパティ名 | 種類   | 必須 | 説明                                                  |
| -------------- | ------ | ---- | ----------------------------------------------------- |
| ios            | string | no   | iOS の URL Scheme 設定                                |
| android        | string | no   | Android の URL Scheme 設定                            |
| mac            | string | no   | [Mac の URL Scheme 設定](./mac-url-scheme.md)         |
| win            | string | no   | [Windows の URL Scheme 設定](./windows-url-scheme.md) |

- 設定内で置換される変数は以下の通り

| 変数名   | 説明                           |
| -------- | ------------------------------ |
| PROTOCOL | プロトコル                     |
| ADDRESS  | EPGStation の MPEG-TS 配信 URL |
| FILENAME | 出力されるファイル名           |

```yaml
urlscheme:
    m2ts:
        ios: 'vlc-x-callback://x-callback-url/stream?url=PROTOCOL://ADDRESS"'
        android: 'intent://ADDRESS#Intent;package=org.videolan.vlc;type=video;scheme=PROTOCOL;end'
    video:
        ios: 'infuse://x-callback-url/play?url=PROTOCOL://ADDRESS'
        android: 'intent://ADDRESS#Intent;package=com.mxtech.videoplayer.ad;type=video;scheme=PROTOCOL;end'
    download:
        ios: 'vlc-x-callback://x-callback-url/stream?url=PROTOCOL://ADDRESS'
```

### streamFilePath

#### HLS 配信時に使用される一時領域

| 種類   | デフォルト値                                                                                 | 必須 |
| ------ | -------------------------------------------------------------------------------------------- | ---- |
| string | hoge/EPGStation/data/streamfiles (EPGStation 直下の data/streamfiles ディレクトリのフルパス) | no   |

```yaml
'streamFilePath': '/tmp/hlsfile'
```

### liveTimeshiftMinutes

#### ライブ HLS の巻き戻し保持時間

| 種類   | デフォルト値 | 必須 |
| ------ | ------------ | ---- |
| number | 0            | no   |

```yaml
liveTimeshiftMinutes: 10
```

`0` は無効で、今までどおり in-memory LL-HLS を使います。1〜30 分を指定すると、Web/DPlayer のライブ HLS 保持窓を `streamFilePath` にディスク保存し、設定した範囲まで戻せます。30 分を超える値は 30 分に制限します。`streamFilePath` の空き容量が 5 GiB 未満、または OS から空き容量を取得できない場合は、通常の in-memory LL-HLS に戻ります。ネイティブプレイヤーはシーク可能窓の時計を公開できないため開始要求で opt-out し、M2TS-LL やその他のライブ配信方式も対象外です。timeshift 中は LL-HLS、ARIB 字幕 ID3、再接続なしの複数音声切替を提供しません。視聴終了時に該当 stream ID の HLS ファイルを削除します。

### stream

#### ストリーミング設定

| 子プロパティ名 | 種類               | 必須 | 説明                       |
| -------------- | ------------------ | ---- | -------------------------- |
| live           | ライブプロパティ   | no   | ライブストリーミング設定   |
| recorded       | 録画番組プロパティ | no   | 録画番組ストリーミング設定 |

- ライブプロパティは以下の通り

| ライブプロパティ名 | 種類                           | 必須 | 説明                    |
| ------------------ | ------------------------------ | ---- | ----------------------- |
| ts                 | ライブストリーミングプロパティ | no   | m2ts ストリーミング設定 |

- 録画番組プロパティは以下の通り

| ライブプロパティ名 | 種類                         | 必須 | 説明                                   |
| ------------------ | ---------------------------- | ---- | -------------------------------------- |
| ts                 | 録画ストリーミングプロパティ | no   | m2ts ストリーミング設定                |
| encoded            | 録画ストリーミングプロパティ | no   | エンコード済みビデオストリーミング設定 |

- ライブストリーミングプロパティは以下の通り

| ライブストリーミングプロパティ名 | 種類               | 必須 | 説明                              |
| -------------------------------- | ------------------ | ---- | --------------------------------- |
| m2ts                             | コマンドプロパティ | no   | m2ts コマンド設定                 |
| m2tsll                           | コマンドプロパティ | no   | m2tsll コマンド設定 (mpegts.js)用 |
| webm                             | コマンドプロパティ | no   | webm コマンド設定                 |
| mp4                              | コマンドプロパティ | no   | mp4 コマンド設定                  |
| hls                              | コマンドプロパティ | no   | hls コマンド設定                  |

- 録画ストリーミングプロパティは以下の通り

| 録画ストリーミングプロパティ名 | 種類               | 必須 | 説明              |
| ------------------------------ | ------------------ | ---- | ----------------- |
| webm                           | コマンドプロパティ | no   | webm コマンド設定 |
| mp4                            | コマンドプロパティ | no   | mp4 コマンド設定  |
| hls                            | コマンドプロパティ | no   | hls コマンド設定  |

- コマンドプロパティは以下の通り

| 録画ストリーミングプロパティ名 | 種類   | 必須 | デフォルト値 | 説明                                   |
| ------------------------------ | ------ | ---- | ------------ | -------------------------------------- |
| name                           | string | yes  | -            | Web インターフェース上で表示される名前 |
| cmd                            | string | no   | -            | 変換コマンド                           |

- `cmd` が指定されない場合は無変換配信
- `cmd` に `|` を含めるとシェル経由 (Windows: cmd.exe / その他: /bin/sh) で実行される (tsreadex などの前処理用)
- ライブ HLS (`live.ts.hls`) の `cmd` が `%streamFileDir%` を含まない場合は、fragmented MP4 を標準出力へ書き出す in-memory 配信モードとなり、ディスクに一時ファイルを作成しない (低遅延・字幕非対応。詳細は `doc/streaming-refresh.md`)
- `cmd` で置換される変数は以下の通り

| 変数名          | 説明                                            |
| --------------- | ----------------------------------------------- |
| %FFMPEG%        | EPGStation が利用している ffmpeg のパス         |
| %TSREADEX%      | config の `tsreadex` で指定した tsreadex のパス |
| %streamFileDir% | `streamFilePath` で指定したパス名               |
| %streamNum%     | 一時ファイルのストリーム番号                    |
| %SS%            | 読み取り位置(秒)                                |
| %SPACE%         | 半角スペース                                    |

```yaml
stream:
    live:
        ts:
            m2ts:
                - name: 720p
                  cmd: '%FFMPEG% -re -dual_mono_mode main -i pipe:0 -sn -threads 0 -c:a aac -ar 48000 -b:a 192k -ac 2
                      -c:v libx264 -vf yadif,scale=-2:720 -b:v 3000k -preset veryfast -y -f mpegts pipe:1'
                - name: 無変換

            webm:
                - name: 720p
                  cmd:
                      '%FFMPEG% -re -dual_mono_mode main -i pipe:0 -sn -threads 3 -c:a libvorbis -ar 48000 -b:a 192k -ac
                      2 -c:v libvpx-vp9 -vf yadif,scale=-2:720 -b:v 3000k -deadline realtime -speed 4 -cpu-used -8 -y -f
                      webm pipe:1'
    recorded:
        ts:
            mp4:
                - name: 720p
                  cmd: '%FFMPEG% -dual_mono_mode main -i pipe:0 -sn -threads 0 -c:a aac -ar 48000 -b:a 192k -ac 2 -c:v
                      libx264 -vf yadif,scale=-2:720 -b:v 3000k -profile:v baseline -preset veryfast -tune
                      fastdecode,zerolatency -movflags frag_keyframe+empty_moov+faststart+default_base_moof -y -f mp4
                      pipe:1'
        encoded:
            hls:
                - name: 720p
                  cmd: '%FFMPEG% -dual_mono_mode main -ss %SS% -i %INPUT% -sn -threads 0 -ignore_unknown
                      -max_muxing_queue_size 1024 -f hls -hls_time 3 -hls_list_size 0 -hls_allow_cache 1
                      -hls_segment_filename %streamFileDir%/stream%streamNum%-%09d.ts -hls_flags delete_segments -c:a
                      aac -ar 48000 -b:a 192k -ac 2 -c:v libx264 -vf scale=-2:720 -b:v 3000k -preset veryfast -flags
                      +loop-global_header %OUTPUT%'
```

特定の配信方式を無効化したい場合は以下の例のように空配列を定義すること

例): ライブ視聴の m2ts 配信方式を無効化する場合

```yaml
stream:
    live:
        ts:
            m2ts: []
```

- (旧形式の暗黙仕様) 配信 API (`/api/streams/...`) の `mode` クエリパラメータは、上記配列の **index** (0 始まり) を指定する。
  例えば `stream.live.ts.hls` に `1080p` / `720p` / `480p` / `無変換` の順で 4 件定義した場合、`mode=0` は `1080p`、
  `mode=3` は `無変換` を指す。この対応関係は Web UI が `GET /api/config` の `streamConfig` (各エントリの `name` のみを
  表示名として並べた配列) を使って自動的に構築するため、通常は意識する必要はない

### stream.profiles (新形式)

#### id ベースの配信プリセット設定

上記の `stream.live` / `stream.recorded` (旧形式) の代わりに、id を持つ配信プリセットとして定義できる新形式。
旧形式と併存可能で、同じスコープ (`live` / `recorded.ts` / `recorded.encoded` 単位) に新形式が定義されている場合は
そちらが優先され、旧形式は無視される (スコープ単位の切り替えのため、live だけ新形式にして recorded は旧形式のまま、
という混在も可能)

`live` / `recorded.ts` / `recorded.encoded` を手書きせず、`encodePresets` (前述) の一括有効化フラグから
自動生成することもできる。各セクションに手書きの設定 (この新形式・旧形式のいずれか) が既にある場合は
そちらが優先され、自動生成は行われない

| 子プロパティ名 | 種類                         | 必須 | 説明                           |
| -------------- | ---------------------------- | ---- | ------------------------------ |
| live           | 配信プリセット配列           | no   | ライブ配信の配信プリセット一覧 |
| recorded       | 録画配信プリセットプロパティ | no   | 録画配信の配信プリセット設定   |

- 録画配信プリセットプロパティは以下の通り

| プロパティ名 | 種類               | 必須 | 説明                                       |
| ------------ | ------------------ | ---- | ------------------------------------------ |
| ts           | 配信プリセット配列 | no   | 元 TS ファイルの配信プリセット一覧         |
| encoded      | 配信プリセット配列 | no   | エンコード済みファイルの配信プリセット一覧 |

- 配信プリセット (StreamProfile) は以下の通り

| プロパティ名  | 種類               | 必須 | デフォルト値 | 説明                                                              |
| ------------- | ------------------ | ---- | ------------ | ----------------------------------------------------------------- |
| id            | string             | yes  | -            | プリセットを一意に識別する id。`?profile=` クエリで指定する       |
| name          | string             | yes  | -            | Web インターフェース上で表示される名前                            |
| container     | string             | yes  | -            | `m2ts` \| `m2tsll` \| `mp4` \| `webm` \| `hls`                    |
| video         | 映像設定プロパティ | no   | -            | 省略した場合、他に `audio` も無ければ無変換扱いとなる             |
| audio         | 音声設定プロパティ | no   | -            | 省略した場合、他に `video` も無ければ無変換扱いとなる             |
| cmd           | string             | no   | -            | 変換コマンド。指定した場合 `video` / `audio` の内容より優先される |
| isUnconverted | boolean            | no   | -            | 無変換か (通常は自動判定されるため明示指定は不要)                 |

- 映像設定プロパティ (video) は以下の通り

| プロパティ名 | 種類   | 必須 | 説明                                             |
| ------------ | ------ | ---- | ------------------------------------------------ |
| codec        | string | no   | 映像コーデック (省略時 container に応じた既定値) |
| width        | number | no   | 出力幅 (省略時アスペクト比を保持)                |
| height       | number | no   | 出力高さ (省略時アスペクト比を保持)              |
| bitrate      | number | no   | ビットレート (kbps)                              |

- 音声設定プロパティ (audio) は以下の通り

| プロパティ名 | 種類   | 必須 | 説明                                             |
| ------------ | ------ | ---- | ------------------------------------------------ |
| codec        | string | no   | 音声コーデック (省略時 container に応じた既定値) |
| bitrate      | number | no   | ビットレート (kbps)                              |

- `cmd` / `video` / `audio` をすべて省略した場合は無変換配信となる (旧形式の `cmd` 省略時と同じ挙動)
- `cmd` を省略し `video` / `audio` のいずれかを指定した場合、`container` と合わせて ffmpeg コマンドを自動生成する。
  自動生成されるコマンドで使われるプレースホルダは旧形式と同じ (`%FFMPEG%` `%INPUT%` `%OUTPUT%` `%SS%` `%streamFileDir%` `%streamNum%`)
- `cmd` を明示指定する場合は旧形式と同じプレースホルダ規約に従うこと

```yaml
stream:
    profiles:
        live:
            - id: live-hls-1080p
              name: 1080p (HLS)
              container: hls
              video:
                  codec: libx264
                  height: 1080
                  bitrate: 3000
              audio:
                  codec: aac
                  bitrate: 192
            - id: live-hls-unconverted
              name: 無変換 (HLS)
              container: hls
        recorded:
            ts:
                - id: recorded-ts-mp4-720p
                  name: 720p
                  container: mp4
                  video:
                      height: 720
                      bitrate: 3000
            encoded:
                - id: recorded-encoded-mp4-720p
                  name: 720p
                  container: mp4
                  video:
                      height: 720
                      bitrate: 3000
```

- 配信 API を新形式のプリセットで呼び出す場合は `?profile={id}` クエリを指定する (例: `?profile=live-hls-1080p`)。
  `mode` / `profile` のどちらも指定しない場合は 400 応答となる

### kodiHosts

#### kodi への配信時に使用するオプション

| 種類               | デフォルト値           | 必須 |
| ------------------ | ---------------------- | ---- |
| 子プロパティの配列 | 下記デフォルト値を参照 | no   |

- 子プロパティは以下の通り

| 子プロパティ名 | 種類   | 必須 | 説明                                   |
| -------------- | ------ | ---- | -------------------------------------- |
| name           | string | yes  | Web インターフェイス上で表示される名前 |
| host           | string | yes  | kodi が動作しているホストの URL        |
| user           | string | no   | kodi のユーザー名                      |
| password       | string | no   | kodi のパスワード                      |

```yaml
kodiHosts:
    - name: kodi1
      host: http://xxx.xxx.xxx.xxx:8080
    - name: kodi2
      host: http://xxx.xxx.xxx.xxx:8080
      user: kodi
      password: pas
```

[kodi.md](./kodi.md)

### トル数連携（`torne`）

サーバー設定の「設定ファイル → トル数 (Torne)」から、管理者が認証情報を入力できます (設定ファイルタブの検索欄で「トル数」と入力すると該当項目だけに絞れます)。GUIで入力した認証情報はサーバーのDBに暗号化して保存され、表示時には伏せ字になります。変更の反映にはEPGStationの再起動が必要です。

`enabled` の既定値は `true` です。連携には `username`、`password`、`mobileIdAuth`、`userId`、`deviceId`、`version` の6項目が必要です。既存の `EPGSTATION_TORU_ENABLED` と `EPGSTATION_TORNE_*` 環境変数は対応項目ごとに優先します。[設定方法と環境変数一覧](toru-integration.md#有効化と認証情報)

保存前に「接続テスト」で入力中の値を試せます (値は保存されず、管理者だけが実行できます)。


#### 録画中の保存先障害からの分割保全（実験的）

storageContinuationEnabled は既定無効であり、実NASや長時間での検証前なので本番有効化は推奨しない。既に録画開始済みの管理終了型録画で再接続有効、元のfilesystem識別・旧ファイルの実close・別filesystemの容量/マウント/DB確定を確認できた場合のみ、指定したrecorded保存先の `.epgstation-continuation-<recordedId>-<UUID>/` に manifest.json と segment-0002.ts を保存する。書き込みエラー時の未確定データは再送しない。元TSと継続TSを上書き・削除・自動結合せず、終了時の照合成功ならfinished.jsonを残す。途中で失敗してもファイルを消去しない。Windowsでは継続しない。通常再生は元TSのみで、連結再生・自動エンコードは未対応。storage-segmentedの録画は削除/自動後処理を抑止し、手動確認を要する。設定変更や再起動後の断片自動復帰、物理デバイス故障の全経路、無欠損録画を保証しない。


#### 分割保全の再起動復帰と派生ファイル作成

再起動復帰には別途 storageContinuationRestartEnabled を有効にする必要がある。時刻指定予約を基本とする。予約の局、開始・終了、ID、収録先の同一性を照合し、PAT/PMT/ONID照合後のTSだけを新規断片へ書く。第2〜第8断片、既存断片の追記・切詰め・未確定状態の推測更新は禁止。番組指定予約はさらに storageContinuationProgramRestartEnabled を有効化した場合のみ、同一番組ID・局・予約開始終了時刻、service stream、確定時間のEIT現在番組（running_status=4、開始秒一致、現在時刻が放送区間内）を確認し、確認後のPAT/PMTから新しいTSへ書き込む。時刻変更・番組ID再利用・未定時間・EIT欠落・従来program stream・Windowsでは復帰しない。実受信で未検証のため既定無効。

派生ファイル作成は storageContinuationMergeEnabled の明示許可が必要。全索引の終了・元TSの識別・マウント・容量・AV構成の一致を確認し、FFmpegで別MKVを作成、全編デコードと時間・出力同一性を検証後に登録する。欠落時間、字幕、データ放送は復元しない。旧TSは保持する。未確定断片や旧形式索引は拒否し、失敗時は生成途中のファイルを保全する。処理状態はOperator内で保持するため再起動後は未取得となる。Windows、実NAS、長時間耐久、ネイティブ端末は未検証。これらの実験機能は既定の無効のままで使うことを推奨する。

原本回収証跡の画面には原本・復旧先の所在とファイル識別情報の照合結果を表示する。メタデータの一致は内容hash一致や回収完了の証明ではない。確認不能・中断を自動でreclaimedに変えない。
中断した証跡を明示確認する場合、設定を次のように指定する（例のID/hashは実際の証跡に置換する）。

```yaml
recording:
    storageReclaimEnabled: false
    storageReclaimReceiptId: 123
    storageReclaimSha256: "<証跡の64桁SHA256>"
    storageReclaimReviewMode: retained
```

retained は原本と復旧先のファイル識別情報・サイズ・SHA256を検証して review-retained にする。missing はマーカー・既存の親ディレクトリ・filesystemを再確認して原本が所在しないことを観測し、復旧先の内容を再検証して review-missing にする。どちらも確認時刻を記録するだけで、削除完了・将来の存在を証明しない。原本の削除、再回収許可、回収状態のretainedへの巻戻しは行わない。両方の設定を同時に有効にした場合は回収も確認も実行しない。設定の選択解除は none。確認は録画・視聴等のidle時だけ、単一Operatorの全体参照排他内で行う。確認後はnoneに戻す。親ディレクトリ消失、マーカー未確認、設定変更、DB不一致、復旧先改変は確認未完了とする。長時間I/O待ちはOSによって中断できない。複数Operatorや外部からのファイル変更と原子的には排他できず、実NAS・Windowsは未検証（Windowsでは実行不可）。

別保存先再公開は、原本を残していた未回収・未確認の既存復旧証跡のみ対象。実環境での有効化は推奨しない。storageRepublishEnabled は既定false。明示の元証跡ID・SHA256・旧先と異なる保存先名、storageReclaimEnabled: false、回収確認noneが同時に必要。選択不正や回収競合時はその周期すべての復旧/回収処理を拒否する。録画・Service・転送等のidleと全体参照排他を確認し、マーカー・容量lease・原本の同一FD・完全hashを検証して排他的にコピー、旧証跡を終端republishedにし、現在動画pathと独立した新旧証跡履歴を同一DB transactionで確定する。旧復旧先は参照せず原本・旧コピーを書き換えない。旧証跡は再回収しない。コピー途中の設定変更・停止・障害・DB確定失敗では候補を保全し既存候補を自動再利用・削除しない。対処には管理者による候補/履歴確認が必要。実Mac合成素材・SQLiteで検証済みだが実NAS、MySQL、OS I/O停止、非協調writer、長時間が未検証。Windowsでは実行しない。

分割保全の個別読取は storageContinuationReadEnabled: true を明示指定した場合のみ利用できる。録画結果で終了記録済みの断片を選択し、対応ブラウザでMPEG-2を端末変換して再生するか、元TSを保存する。各断片内でのシークと、前後の終了記録済み断片への切替に対応する。未終了の断片は配信しない。手動切替では飛ばせるが、順番再生では未確定・取得不能な断片で停止する。欠落を補間しないため、録画全体の連続した放送時刻としては扱わない。ARIB字幕レンダラーを有効化するが、実字幕とiOS/Androidの実端末再生は未検証。データ放送、HLSによる全断片の連続再生、H.264/HEVCの断片個別プレイヤーは未実装。元のTS保存時に字幕・データ放送を含む内容を書き換えない。

配信では録画・セッション・索引の同一性を再確認し、主TSに紐づく録画参照をOperatorで保持する。マウント・終了証跡・サイズ・inodeを確認した同一のfdからGET/Range/HEAD応答を生成し、終了まで参照を保持する。照合のメタデータ一致は内容完全性の保証ではない。同一索引の並行照合を共有し、異なる索引の照合は同時4件、Serviceあたりの要求は同時16件。準備30秒・配信無出力60秒で打ち切り要求を出すが、OS I/Oが停止した場合は実終了まで参照・枠を保持する。Windowsでは利用不可。実NAS、実端末、実放送の検証前のため既定無効。

順番再生は、主TSの識別情報が第2断片計画にあれば主TSから、なければ再生候補の第2断片から開始する。主TSは分割前の部分録画であり正常終了を保証しない。保存先マーカー、DB相対パス・サイズ、計画のdevice/inode、同一fdを再照合し、識別不足や不一致は拒否する。正常なmedia ended・有限動画長・実再生を条件に次の連番へ進む。欠番・未終了・取得不能・再生エラー・確認情報の変化で停止。開始時の候補を自動拡張しない。各断片でプレイヤーを再生成し、連続放送時刻・シームレス再生・字幕連続性を保証しない。自動再生制限により再生操作が必要な場合がある。既存storageContinuationReadEnabledの既定falseは維持する。

分割録画の計測済み時間軸は変換器のseekable durationまたはcompletedの有限media durationを合算する。先頭の主TSまたは第2断片起点を固定し、未計測・未確認・欠番の手前まで表示する。移動先を指定した場合は断片を再取得して動画長を照合し、停止状態で実際の時刻到達を確認する。30秒で確認不能なら中止する。放送時刻、欠落区間、全編の復号品質、字幕連続性を保証しない。計測は画面内のみで永続保存しない。

### Gガイド番組情報連携 (`gGuide`)

許可済み利用者向けの Gガイド連携設定です。既定では無効で、設定変更には EPGStation の再起動が必要です。`intervalMinutes` の既定値は 360 分で、最小値は 15 分です。`types` の既定値は `[otd, bsd, cs1, cs2, b4k]` です。`types` は `otd`、`bsd`、`cs1`、`cs2`、`b4k`、`cmc`、`jcn` から指定します。`cmc` を含める場合は `operator` が必須です。`jcn` は STB 固有の媒体タイプのため既定には含めません。対象の種別で取得した局が 0 件の場合、その取得全体が失敗します。

`globeSTBAPIBaseURL` と `roviAPIBaseURL` は利用環境の API ベース URL を指定します。省略時は `initRemotePlus` の接続先を使います。`userKeySeed` は許可済み利用者が指定する40桁の16進文字列で、未指定時は空です。`userId` は省略時に `/katana/getid` から取得してプロセス内で再利用します。`cacheDir` の既定値は `data/gguide` です。URL、key seed、user ID は設定画面および API 応答でマスクされ、伏せ字のまま保存すると既存値を保持します。実鍵をテンプレートや共有文書へ記載しないでください。

```yaml
gGuide:
    enabled: false
    intervalMinutes: 360
    types: [otd, bsd, cs1, cs2, b4k]
    globeSTBAPIBaseURL: ''
    roviAPIBaseURL: ''
    cacheDir: data/gguide
    userKeySeed: ''
    userId: ''
    operator: ''
```

応答の一部の局・番組の形式が違う場合は、その要素だけを読み飛ばし、件数を `G-GUIDE skipped invalid elements:` のログに記録します。番組一覧から欠けた局は前回の取得分を残します。応答全体の形式が違う場合と、番組を 1 件も読めず欠落だけがある場合は取得失敗とし、前回のキャッシュを残します。番組詳細の応答はメモリに 5 分間キャッシュします。期限後の再取得に失敗した場合は前回の応答を返します。

取得対象は JST 当日の登録済みチャンネルです。同じ局で放送波の番組情報と放送時間が重なる番組は表示しません。放送時間が未定の放送波の番組は、開始から 5 分間だけを放送時間とみなします。理由は、番組表で使う暫定の終了時刻 (開始の 3 時間後) が実際の放送予定ではなく、そのまま比べると後続の補完番組がすべて隠れるためです。開始から 5 分より後に始まる補完番組は表示し、放送波の番組の終了表示はその開始時刻までにします。5 分間は、時刻が少しずれた同じ番組の二重表示を防ぎます。放送が延長して時間未定になった場合は、補完番組の時刻が実際の放送とずれることがあります。放送波の EIT[p/f] で未定の番組が放送中と確認できる間は、放映中の一覧でそちらを現在番組にします。補完番組の無料・有料区分は未確認のため無料番組だけの絞り込みでは表示しません。出典は番組表と詳細で「Gガイド」と表示します。番組指定予約・自動予約には使えません。

`GET /api/schedules/gguide/status` は有効状態、DB の対応局数・補完番組数（保存中の過去分を含む）、直近取得成功時刻（Unix ミリ秒）と失敗時のエラー種別を返します。`Unconfigured` は鍵の未設定・形式不正・復号失敗、`RefreshFailed` は取得・解析・保存失敗、`StatusUnavailable` は状態ファイルの読み取り失敗です。`RefreshFailed` の原因は EPGUpdater のログに `G-GUIDE refresh failed:` で始まる行として、認証情報を含めずに記録します。接続先は HTTPS を指定してください。隔離試験に限りループバックの HTTP も使用できます。

`GET /api/schedules/detail/{programId}` は補完番組の `gGuide` に `gcn` と `eid`、取得できた場合に `longDesc`、`talents`、`ebisId` を返します。外部サービスの番組 JSON、出演者と公開用 ID の提供状況は未確認です。公開用 ID が得られない場合は番組名の検索リンクを使います。

### Service終了時の録画参照保留

Serviceの録画参照はOperatorのローカルSQLite記録 `data/recording-reference-journal.db` に、付与成功応答前に記録する。参照は次の場合に解放し、記録から消す。

- 読み込みの終了
- Serviceの正常終了 (終了コード 0)
- Operator自身の停止・再起動・更新でServiceを止める場合

Serviceの異常終了やOperatorの強制終了 (電源断、Windows のサービス停止で強制終了された場合を含む) で残った行は保留になる。保留は該当する録画だけに働き、自動削除、ファイルの整理 (cleanup)、電源休止を止める。利用者が指定した録画の削除、起動時の録画の再開と終了処理は止めない。録画IDが分からない参照 (外部登録ファイルなど) は、どの録画の削除も止めない。

#### 保留を解除する

EPGStation を停止し、ffmpeg・エンコーダなどの子プロセスが残っていないことを確認してから、インストール先で実行する。

```
node dist/RecordingReferenceMaintenance.js --force-review
node dist/RecordingReferenceMaintenance.js --force-resolve <digest> --confirm-operator-and-all-resources-stopped
```

`--force-review` は対象件数、録画ID、`digest` を表示する。`digest` は確認した内容と同じ場合だけ解除するための値。Operatorが動いている間は実行に失敗する。Linux と macOS では、OSを再起動した後に `--review` / `--resolve <digest> --confirm-same-host-reboot-and-all-resources-stopped` を使うと、再起動前の行だけを解除できる。Windows では `--force-review` / `--force-resolve` を使う。

記録の消失を防ぐため、dataディレクトリは信頼できる永続ローカルストレージに置き、記録を手動で削除・改変・古いバックアップで上書きしない。

#### 記録を利用できない場合

`better-sqlite3` を読み込めない、記録を開けない、書き込めない場合は、警告ログを出して参照管理を無効にし、参照管理の無い従来の動作にする。起動、再生、エンコード、削除、一時保存先からの移動は止めない。自動エンコードは録画完了の通知から直接依頼する。保存先の原本を削除する任意機能 (公開保留の再試行と回収、分割録画の結合) は実行しない。`better-sqlite3` を読み込めない場合、エンコードキューは `data/encodeQueue.fallback.json` に保存する。

別の Operator がロック (`data/operator-lock.db`) を保持している場合は、15秒待ってから起動を中止する (二重の録画と削除を防ぐため)。ロックの仕組み自体が使えない場合は警告して起動する。

### MySQL / MariaDB のトリガー

更新時の migration はトリガーを作る (自動エンコード依頼の保護と、ダウンロード共有の停止確認・監査)。次の場合は作れない。

-   DB 利用者に対象データベースの `TRIGGER` 権限が無い
-   binlog が有効で、DB 利用者に `SUPER` が無く、`log_bin_trust_function_creators` が `0` (MySQL 8 の既定)

作れなくても migration と起動は続行し、警告を出す。録画の削除と復元はアプリ側で自動エンコード依頼を確認する。ダウンロード共有は、発行時にトリガーを作り直し、作れない間は発行しない。共有を使う場合は次を実行してから発行する。

```sql
GRANT TRIGGER ON <database>.* TO '<user>'@'<host>';
SET GLOBAL log_bin_trust_function_creators = 1; -- binlog が有効な場合
```

migration が途中で失敗した場合は、原因を直して再起動すれば続きから適用する。

## データベースに PostgreSQL を使う

`dbtype: postgres` と `postgres:` (host / port / user / password / database) を `config.yml` に書く。17 以降で確認している。

- 空のデータベースを用意すれば、起動時に表を作る。
- SQLite / MySQL からのデータは移行されない。
- パスワードの誤りやデータベースが無い場合は、起動時のログに出る。
