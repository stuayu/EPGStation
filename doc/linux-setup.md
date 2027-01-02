# Linux / macOS 用 セットアップマニュアル

本マニュアルでは、Linux / macOS 環境におけるセットアップ手順を解説します

## セットアップ

### OpenTelemetry Collector の例

OpenTelemetry を有効にする場合、Collector の OTLP/HTTP receiver を起動し、`config.yml` に endpoint を指定する。次の最小構成は HTTP の 4318 番ポートで traces / metrics を受け取る。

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

Collector と同じホストなら `observability.otel.endpoint: 'http://127.0.0.1:4318'` を指定する。

1. **Node.js 24.x / 26.x (npm 11.x), Git, FFmpeg/FFprobe, Mirakurun** を用意する

    ```bash
    $ node --version
    $ npm --version
    $ git --version
    $ ffmpeg -version
    $ ffprobe -version
    $ curl http://<MirakurunのIPアドレス>:40772/api/version
    ```

    - EPGStation は Node.js 24.x / 26.x で動作する。フォーク版 Mirakurun と同じ PC で使う場合も 26.x で動かせる
    - FFmpeg/FFprobe は PATH に追加する。見つからない場合は `config.yml` の `ffmpeg` / `ffprobe` に絶対パスを書く
    - better-sqlite3 のビルド済みバイナリを取得できない場合は、Python 3.x と GCC も必要

    **Mirakurun** は[フォーク版 (stuayu/Mirakurun)](https://github.com/stuayu/Mirakurun) との組み合わせが前提。PM2 で動かす例:

    ```bash
    $ git clone https://github.com/stuayu/Mirakurun.git -b stuayu-main
    $ cd Mirakurun
    $ git submodule update --init --recursive
    $ npm install
    $ npm run build
    $ sudo npm install pm2 -g
    $ sudo pm2 startup
    $ sudo pm2 start processes.json
    $ sudo pm2 save
    $ cd ..
    ```

    設定ファイルは Mirakurun のフォルダ内の `local_config/` (`server.yml`、`tuners.yml`、`channels.yml`)。
    本家の資料にある `/usr/local/etc/mirakurun/` は、このフォークの標準の場所ではない。

2. EPGStation のインストール

    ```bash
    $ git clone https://github.com/stuayu/EPGStation.git -b main
    $ cd EPGStation
    $ npm run all-install
    $ npm run build
    ```

    `mirakurun` は GitHub リポジトリを git 参照 (`git+https://...#<タグ>`) で固定しているため、npm の依存元制限
    (`allow-git`) が許可されていないと `npm run all-install` が失敗します。
    リポジトリの `.npmrc` で `allow-git=all` を設定済みですが、それでも失敗する場合は
    環境変数で明示してください

    ```bash
    $ NPM_CONFIG_ALLOW_GIT=all npm run all-install
    ```

3. 設定ファイルの作成

    **この手順は省略できます。** 用意されていない場合は初回起動時に
    テンプレート (`*.template` / `*.sample.yml`) から自動生成されます。
    先に内容を確認・編集しておきたい場合のみ実行してください。

    ```bash
    $ cp config/config.yml.template config/config.yml
    $ cp config/operatorLogConfig.sample.yml config/operatorLogConfig.yml
    $ cp config/epgUpdaterLogConfig.sample.yml config/epgUpdaterLogConfig.yml
    $ cp config/serviceLogConfig.sample.yml config/serviceLogConfig.yml
    $ cp config/enc.js.template config/enc.js
    ```

4. 設定ファイルの編集

    - 詳細な設定は [詳細マニュアル](conf-manual.md) を参照

    ```yaml
    port: 8888
    mirakurunPath: 'http+unix://%2Fvar%2Frun%2Fmirakurun.sock/'
    ```

    Mirakurun が別ホストで動作している場合は `mirakurunPath: 'http://<MirakurunURL>:<Port>'`

## EPGStation の起動 / 終了

- 手動で起動する場合

    ```
    $ npm start
    ```

- 自動で起動する場合

    - [pm2](http://pm2.keymetrics.io/) を利用して自動起動設定が可能です
    - 初回のみ以下の起動設定が必要です

    ```
    $ sudo npm install pm2 -g
    $ pm2 startup          # 表示されたコマンドを実行する
    $ pm2 start dist/index.js --name "epgstation"
    $ pm2 save
    ```

- 手動で終了する場合

    ```
    $ npm stop
    ```

- 自動起動した EPGStation を終了する場合

    ```
    $ pm2 stop epgstation
    ```

- 自動起動登録した EPGStation を削除する場合

    ```
    $ pm2 delete epgstation
    ```

## MySQL 使用時の注意

EPGStation 使用中は MySQL のバイナリログが大量に生成されてディスクを圧迫するので、MySQL の設定を変えることを推奨します

```
expire_logs_days = 1
```
# 省電力のウェイクタイマー

Linux では `rtcwake -m no` で RTC wake alarm を登録し、`systemctl suspend` / `hibernate` または `shutdown -h now` で休止します。`rtcwake` が利用可能で、RTC wake alarm と電源操作の権限が必要です。環境に応じて sudoers で実行コマンドを限定するか、`power.commands.linux` でコマンドを上書きしてください。systemd-logind のポリシーやコンテナ環境では利用できないことがあります。復帰時刻の登録に失敗した場合はログに警告し、その回は休止しません。
