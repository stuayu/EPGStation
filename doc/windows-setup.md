# Windows 用 セットアップマニュアル

本マニュアルでは、Windows 環境におけるセットアップ手順を解説します

**なお、Windows 版は現時点で実験的であり、安定動作を保証するものではありません  
また、今後のアップデート等で非対応となる可能性があります**

本マニュアル内では、以下のソフトウェアを利用したセットアップを行います

- [TeraPad](http://www5f.biglobe.ne.jp/~t-susumu/), [VSCode](https://code.visualstudio.com/) など
    - config.yml 等のファイルを編集するため
    - Windows 標準のメモ帳では正しく改行されません
- [Git for Windows](https://git-for-windows.github.io/)
    - EPGStation をアップデートするときに便利です
- Windows PowerShell もしくは コマンドプロンプト

## フォーク版 Mirakurun のセットアップ

本フォークは[フォーク版 Mirakurun (stuayu/Mirakurun)](https://github.com/stuayu/Mirakurun) との組み合わせが前提。
EPGStation と共用する環境では Node.js 24.x と npm 11.x を用意する。最新版 LTS がこの範囲外なら、24.x を明示して選ぶ。次で確認できる。

```powershell
node --version
npm --version
```

1. クローンしてビルドする

    ```powershell
    git clone https://github.com/stuayu/Mirakurun -b stuayu-main
    cd Mirakurun
    npm install
    npm run build
    ```

2. 設定ファイルを編集する

    - チューナー・サーバ・チャンネルの設定: `Mirakurun\local_config`
    - ログ・ロゴ・番組情報・チャンネル情報の保存先: `Mirakurun\local_data` (新規インストール時は中身を消しておくとよい)

3. サービス登録に使う `node-windows` を用意する

    ```powershell
    npm install -g node-windows
    npm link node-windows
    ```

4. サービスとして登録する (**管理者権限の PowerShell / コマンドプロンプト**)

    ```powershell
    npm run install-win-service
    ```

    - 実行中に**サービスを動かすアカウントのパスワード**を聞かれる (入力は伏せ字になる)。
      既定は**ログオン中のユーザー**として登録される。LocalSystem ではユーザー環境に置いた
      BonDriver・録画コマンド・設定へ手が届かないため
    - パスワードを持たないアカウントで動かしたい場合は `--system` を付けて LocalSystem として登録する

        ```powershell
        node bin/install-win-service.js --system
        ```

    - 実行アカウントを明示する場合は `--user` / `--password`

        ```powershell
        node bin/install-win-service.js --user=".\mirakurun"
        ```

    - 1 台で複数の Mirakurun を動かす場合は `--name` で表示名を変える
      (**解除・状況確認でも同じ `--name` を渡す**)

5. `http://localhost:40772` にアクセスできることを確認する
   (開かない場合は Mirakurun のログに理由が出ている)

登録状況とサービスから見える実行環境は、管理者権限なしで確認できる。

```powershell
npm run status-win-service
```

アンインストールは管理者権限で次を実行してからフォルダを削除する
(`uninstall` は内部でサービスを停止してから削除する)。

サービス停止時、EPGStation は受信した `SIGTERM` / `SIGINT` で録画 sink の書き込み完了を最大 10 秒待ち、録画セッションを再起動後に再開できる状態で残す。node-windows の `wrapper.js` は停止時に子 Node プロセスへ `child.kill()` を行うが、Windows では POSIX シグナルハンドラの実行を保証しない。サービス停止で graceful shutdown が動かない場合は、次回起動時の異常終了復旧が残った録画を処理する。Windows サービス停止時の flush はベストエフォート。

```powershell
npm run uninstall-win-service
```

## セットアップ

### OpenTelemetry Collector の例

OpenTelemetry を有効にする場合、Collector の OTLP/HTTP receiver を起動し、`config.yml` に設定する。次の最小構成は HTTP の 4318 番ポートで traces / metrics を受け取る。

```yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
exporters:
  debug:
    verbosity: basic
service:
  pipelines:
    traces:
      receivers: [otlp]
      exporters: [debug]
    metrics:
      receivers: [otlp]
      exporters: [debug]
```

Collector と同じ PC なら `observability.otel.endpoint: 'http://127.0.0.1:4318'`、別 PC なら Collector の到達可能なアドレスを指定する。

ここでは Windows PowerShell を用いたセットアップを解説します

1. **Node.js 24.x / 26.x (npm 11.x), Git, FFmpeg/FFprobe, Mirakurun** がインストール済みであることを確認する

    ```
    > node --version
    > npm --version
    > git --version
    > Invoke-WebRequest http://<MirakurunIP>:<Port>/api/version
    ```

    FFmpeg/FFprobe については config.yml でファイルの場所を指定するので適切な場所に配置すること。
    better-sqlite3 のビルド済みバイナリを取得できない場合は [Visual Studio Build Tools](https://visualstudio.microsoft.com/ja/downloads/) も必要

2. EPGStation のインストール

    ```powershell
    > git clone https://github.com/stuayu/EPGStation.git -b main
    > cd EPGStation
    > npm run all-install
    > npm run build-win   # Windows は build-win (Linux/Mac は build)
    ```

    `mirakurun` は GitHub リポジトリを git 参照 (`git+https://...#<タグ>`) で固定しているため、npm の依存元制限
    (`allow-git`) が許可されていないと `npm run all-install` が失敗します。
    リポジトリの `.npmrc` で `allow-git=all` を設定済みですが、それでも失敗する場合は
    環境変数で明示してください

    ```
    > $env:NPM_CONFIG_ALLOW_GIT="all"
    > npm run all-install
    ```

3. 設定ファイルの作成

    **この手順は省略できます。** 用意されていない場合は初回起動時に
    テンプレート (`*.template` / `*.sample.yml`) から自動生成されます。
    先に内容を確認・編集しておきたい場合のみ実行してください。

    ```
    > copy .\config\config-win.yml.template .\config\config.yml
    > copy .\config\operatorLogConfig.sample.yml .\config\operatorLogConfig.yml
    > copy .\config\epgUpdaterLogConfig.sample.yml .\config\epgUpdaterLogConfig.yml
    > copy .\config\serviceLogConfig.sample.yml .\config\serviceLogConfig.yml
    > copy .\config\enc.js.template .\config\enc.js
    ```

4. 設定ファイルの編集

    - 詳細な設定は [詳細マニュアル](conf-manual.md) を参照
    - 以下の最低限の動作に必須な項目について編集する

    ```yaml
    port: 8888
    mirakurunPath: 'http://localhost:40772'
    ffmpeg: 'C:\ffmpeg\ffmpeg.exe'
    ffprobe: 'C:\ffmpeg\ffprobe.exe'
    ```

    - Mirakurun について、名前付きパイプを使用するなら `\\\\.\\pipe\\mirakurun`

## EPGStation の起動/終了

- 手動で起動する場合

    ```
    > npm start
    ```

- 自動で起動する場合

    - [node-windows](https://github.com/coreybutler/node-windows) を利用して自動起動設定が可能です
    - **node-windows はグローバルインストールしたものを link して使います**

        ```
        > npm install -g node-windows
        > npm link node-windows
        ```

    - その上で、以下のコマンドを**管理者権限**で実行するとサービス化できます

        ```
        > npm run install-win-service
        > net start epgstation
        ```

    - 実行中に**サービスを動かすユーザー名とパスワード**を聞かれます。既定はログオン中のユーザーで、そのまま Enter を押せば構いません (パスワードの入力は伏せ字になり、Windows のサービス設定へ渡す以外の用途には使いません)
        - **ログインしているユーザーの権限でサービスを動かします**。LocalSystem では録画先のネットワーク共有 (UNC パス) やユーザー環境に置いた設定・実行ファイルへ手が届かず、`git` もリポジトリの所有者と一致しないためです
        - Microsoft アカウントでサインインしていてパスワードを持たない場合は、ローカルアカウントに切り替えてパスワードを設定してから実行してください。どうしても LocalSystem で動かす場合は `--system` を付けます
        - 指定したアカウントには**録画先・ログ出力先への書き込み権限**が必要です (「サービスとしてログオン」権限は登録時に自動で付与されます)

        ```
        > node scripts/win-service.js install --user=".\<ユーザー名>"
        > node scripts/win-service.js install --system
        ```

    - サービスの登録に加えて、サービスとして動かすために必要な設定を行います (`scripts/win-service.js`)
        1. サービス専用の環境変数 `Path` に node / git と、`config.yml` に絶対パスで書かれた ffmpeg / ffprobe / tsreadex 等のディレクトリを追加 (サービスは**ユーザースコープの PATH を参照できない**ため、これが無いと git やエンコーダが見つかりません)
        2. `git config --system --add safe.directory <EPGStation のパス>` の登録 (リポジトリの所有者と実行アカウントが違うと `dubious ownership` で git が全て失敗します)
        3. プロセスが終了したときの自動再起動 (ワンクリック更新はプロセスを終了して入れ替わる方式のため必須です)
        4. ワンクリック更新が参照する環境変数 (`EPGSTATION_SERVICE_MANAGER` / `EPGSTATION_WIN_SERVICE_NAME`)

    - 登録状況と、サービスから見える node / git / PATH を確認できます (管理者権限は不要です)

        ```
        > npm run status-win-service
        ```

    - 1 台で複数の EPGStation を動かす場合は `--name` でサービスの表示名を変えられます。アンインストール・状況確認でも同じ `--name` を渡してください

        ```
        > node scripts/win-service.js install --name="EPGStation Sub"
        > node scripts/win-service.js uninstall --name="EPGStation Sub"
        > node scripts/win-service.js status --name="EPGStation Sub"
        ```

    - **winser を使って登録していた場合は先に解除してください**。サービス名が同じ (`epgstation`) ため、残っていると登録に失敗します

        ```
        > npm install winser -g
        > winser -r -x
        ```

- 手動で終了する場合

    起動したコンソールで Ctrl+C を一度押し、終了するまで待つ。ポートと子プロセスが解放されたことを確認してから再起動する。

- 自動起動した EPGStation を終了する場合

    ```
    > net stop epgstation
    ```

    - サービスから削除する場合は以下のコマンドを管理者権限で実行します

    ```
    > npm run uninstall-win-service
    ```

## Tips

### サービスとして動かしているときにワンクリック更新が失敗する

Web UI の「更新」タブからの更新は git と npm を実行します。まず `npm run status-win-service` で
サービスから git が見えているかを確認してください。症状ごとの原因は次のとおりです。

- `EPERM, Permission denied: ...\dist` (`npm run clean` で失敗する) — 実行中のサービス本体を消そうとしています。以前のバージョンはサービスの実体を `dist\daemon` に置いていたためで、`npm run uninstall-win-service` → `npm run install-win-service` で登録し直すと `daemon` がリポジトリ直下へ移り解消します (残った `dist\daemon` は手動で削除してください)
- `CommandFailed: git (spawn git ENOENT)` — サービスの PATH に git がありません。Git for Windows を「すべてのユーザー」向けに入れ直してから、サービスを登録し直してください
- `detected dubious ownership in repository` — リポジトリの所有者とサービスの実行アカウントが違います。`git config --system --add safe.directory <EPGStation のパス (区切りは /)>` を管理者権限で実行してください
- 更新後にサービスが起き上がらない — winser で登録したままの可能性があります。`npm run status-win-service` に `(winser / nssm 由来)` と出る場合は `winser -r -x` で解除し、`npm run install-win-service` で登録し直してください

### ファイアウォールの設定

EPGStation を別のコンピュータから使用する場合はファイアウォールを開放してください

### パス名区切り文字

unix 系では `/` を使用するため \*.sample.json では `/hoge/huga/piyo` と書かれていますが、windows では
`\\hoge\\huga\\piyo` このように書いてください

### config.yml

#### encode

enc.js へのファイルパスを修正してください。

```
encode:
    - name: H.264
      cmd: '%NODE% %ROOT%/config/enc.js'
      suffix: .mp4
      rate: 4.0
```

## MySQL / MariaDB を使う場合

winget で MariaDB を入れられる。Windows で `mysql` コマンドが見つからない場合は
[この記事](https://zenn.dev/stuayu/articles/412f3faf5713a0) を参考に環境変数を設定するか、GUI から設定する。

```powershell
winget install MariaDB.Server
mysql -u root -e 'CREATE DATABASE epgstation CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;'
mysql -u root -e 'CREATE USER "epgstation"@"localhost" IDENTIFIED BY "epgstation";'
mysql -u root -e 'GRANT ALL ON epgstation.* TO "epgstation"@"localhost";'
```

EPGStation 使用中は MySQL のバイナリログが大量に生成されてディスクを圧迫するので、MySQL の設定 (my.ini) を変えることを推奨します

```
expire_logs_days = 1
```

## 本家 EPGStation からの移行 (バックアップの互換性)

**ルール予約のバックアップだけは本家と互換性が無い**。本フォークはチャンネル種別に `NW1`〜`NW40` を追加しているため。

1. 移行前に本家でバックアップを取る (`npm run backup <ファイル名>.sql`)
2. バックアップファイルの予約データを手で消すか、`GR` / `BS` / `CS` の箇所に `NW1`〜`NW40` のチャンネル空間を追加する
3. すでに MySQL (MariaDB) を使っていた場合はテーブルを drop して作り直す
4. **Web UI から正常にアクセスできることを確認してから** リストアする (`npm run restore <ファイル名>.sql`)

`rule` の部分で失敗する場合は sql ファイルを手で修正する。
# 省電力のウェイクタイマー

省電力機能を使う場合は、Windows の電源オプションで「スリープ解除タイマー」を許可してください。EPGStation は `Register-ScheduledTask` の `-WakeToRun` を使うため、サービス実行アカウントにタスク登録権限が必要です。電源プランでスリープ解除タイマーを「有効」にし、復帰予定時刻が休止状態を解除できることを確認してください。権限不足や登録失敗は警告ログとなり、その回は休止しません。

`node-windows` サービスを使う場合、サービスの実行アカウントで PowerShell からタスク登録ができることを事前に確認してください。LocalSystem での登録・電源ポリシーは対話ユーザーと異なる場合があります。シャットダウン後の自動起動には UEFI/BIOS の RTC wake 対応が必要です。`power.commands.windows` で環境固有のコマンドを指定できます。
