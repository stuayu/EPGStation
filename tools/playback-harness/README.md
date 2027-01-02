# 実機計測ハーネス

実サーバと実録画ファイルを使う手動・実機計測用ツール。`npm test`、ITA、CIへは含めない。

## 前提

- EPGStation が稼働中であること。サーバの起動・停止はハーネスから行わない。
- 再生対象の `videoFileId`、`recordedId`、必要なら `mode` と録画先頭時刻を指定すること。
- Playwright シナリオは `playwright-core` と対象ブラウザが必要。未導入時は次で一時導入する。

```sh
npm install --no-save playwright-core
```

`playwright-core` は `package.json` に追加しない。実サーバ・実ブラウザを要求する手動計測であり、通常の依存へ入れると CI の依存解決と実行環境を不要に広げるため。

## 入口

```sh
EPGSTATION_BASE_URL=http://<server-host>:8888 \
node tools/playback-harness/run.js --help
```

`--base-url` は環境変数より優先。`--hash` で既存の hash route を直接渡せる。`--video-file-id` と `--recorded-id` を渡すと通常録画画面を自動生成する。HLS / m2tsll は `--streaming-type` と `--mode` を追加する。

合否は終了コードで返す。`0` は PASS、`1` はしきい値不合格、`2` は引数・依存・外部コマンド不足。

`video.currentTime` が進むことは映像が出ている証拠にならない。ハーネスは各採取時に `video` 要素を
160x90 の canvas へ描画し、全画素の輝度平均・最大値・標準偏差を測定する。`videoWidth === 0`、
`drawImage` / `getImageData` の失敗、真っ黒フレーム、画面変化不足は不合格とする。

## シナリオと合否条件

- `native-player`: サーバ不要。`--dist` の client/dist を静的配信し、`/api/*` と `/streamfiles/*` をモックする。Capacitor のブリッジ (`nativePromise` / `nativeCallback`) をスタブし、`--check blackout` (読み込み前の矩形送信と位置だけの遷移後の追従)、`layout` (DPlayer 視聴との映像枠差・操作ボタンのクリック可否)、`keys` (キーごとのブリッジ呼び出し・HLS 再読み込みの ss・DOM 状態)、`autohide` (再生中に 4 秒後の操作バーと左上の詳細統計ボタンが隠れ、タップで再表示されて再び隠れるか。`autohide-dplayer` は DPlayer 側の比較用で、モックでは再生しないため参考値) を測る。`--device` (既定 iPhone SE)、`--browser chromium|webkit`、`--shot-dir` でスクリーンショットを残す。`--debug 1` で API 呼び出しとコンソールを出す。
- `watch`: 指定時間の `currentTime`、`buffered`、`readyState`、canvas フレーム輝度を採取。既定は停止回数0、最長停止0秒、再生進行1秒以上、真っ黒フレーム比率0、画面変化1回以上。結果に `blackFrameCount`、`blackFrameRatio`、`frameChangeCount`、`frameFailureCount` を含む。`--max-stops`、`--max-stall-seconds`、`--min-progress-seconds`、`--max-black-ratio`、`--min-frame-changes`、`--black-luma-max`、`--frame-change-threshold` で上書き。静止画番組は `--min-frame-changes 0`。
- `jikkyo-seek`: 再生中35%、一時停止中65%、再開後、画質切替後、巻き戻し20%を測定。実況の突き合わせ標本を1件以上集め、最大絶対ずれを既定2秒以内。`--video-start-at` は録画先頭の Unix ms。
- `m2ts-seek`: 録画ストリーミング (通常は `m2tsll`、`original` / `hls` も指定可) を80%前方・30%後方・90%前方へ順にシーク。各シーク後8秒以内に `currentTime` が進み、`paused=false`、`error=null`、`readyState >= 2`、canvas フレームが黒でなく必要回数変化することと `pageerror=0` を要求。
- `m2ts-deep`: 35%シーク後の `buffered`、`readyState`、Resource Timing 受信バイトを測定。既定1KiB以上の受信、バッファ・再生可能状態を要求。
- `duplicate-player`: 画質切替中の `.dplayer`、`video`、`.dplayer-ptime`、`.dplayer-played` を監視。各最大数が1、画質候補が存在すれば合格。
- `ptime`: シーク後・画質切替後の `.dplayer-ptime` を採取。全標本が時刻形式として解析可能なら合格。
- `hls-subtitle`: HLS の m4s/mp4 応答を採取。既定で3セグメント以上、全セグメントに `emsg` があれば合格。`--min-emsg-ratio` で比率を緩和可能。
- `emsg`: ブラウザ不要。curl で録画 HLS を開始し、プレイリストのセグメントを取得、ffprobe で読めることと `emsg` 比率を確認。既定で3セグメント以上・全セグメントに `emsg`。
- `subtitle`: canvas の不透明ピクセルを測定。既定1ピクセル以上を字幕描画ありと判定。字幕が実際に存在する録画を使うこと。
- `quality-switch`: 画質候補を切替え、現在の DPlayer 内 video 要素を毎回取り直して `currentTime` が2回連続で進み、切替後の canvas フレームが黒でなく必要回数変化するまで測定。video 要素が再生成されても古い要素を参照しない。既定40秒以内。
- `recording-stress`: `--stress long|seeks|pause|tail` と `--parallel N`。長時間、シーク連打、一時停止放置・再開、終端近傍を複数ページで測定し、既定しきい値で停止なしを要求。
- `ipad-audio`: WebKit の iPad Mini 相当で音声・画質候補を確認。既定で各1項目以上。
- `mms`: WebKit の `MediaSource` を隠し、`ManagedMediaSource` 経路で再生進行を確認。既定1秒以上、`readyState >= 2`。
- `offline-records`: 実 TS または自動生成した60秒 MPEG-2 1080i + AAC を録画 HLS 相当の ffmpeg → `Fmp4Packager` → `EPGODL2` レコード経路へ通し、レコード数・継続時間・Node RSS・ローカル HLS の ffprobe 結果を測定。生成物は `/private/tmp` 相当の一時ディレクトリへ残す。
- `original-hevc`: `--input-ts` の HEVC MPEG-TS を `original-hevc` 相当の fMP4 へ remux し、ARIB 字幕専用 reader → `AribId3Extractor` → `Fmp4Packager` の emsg 件数と対応video sampleとの時刻差を測定する。`--without-subtitles` で修正前相当、`--offline` で `OfflineFmp4RecordStream` に保存されたemsgを測定する。
- `hevc-dual-audio`: 本番 URL と `--video-file-id` を受け、`profile=original-hevc&audioTrack=all` の Offline 保存ストリームを先頭の init/master/各 role の最初の segment まで読み、`video` / `audio0` / `audio1` と master の `#EXT-X-MEDIA` / `CODECS` を検査して切断する。
- `audio-es-compare`: `--input-ts` の音声 ES 0/1 を同じ 3 秒窓・16 kHz mono PCMへデコードし、各振幅・平均絶対差を出す。2 本目が無音または 1 本目と同一なら失敗にする。
- `offline-app`: `offline.mjs` で保存済みの Chromium 永続プロファイルを `--profile-dir` で指定し、オンライン再生 → 回線断 reload → オフライン再生 → 回線断の新規タブ起動を同じ流れで測定する。`offline.mjs` は保存処理専用として残し、再生・機内モード確認はこちらへ集約する。
- `ui-original-flow`: 録画詳細で「配信」→録画ファイル→配信方式→画質→視聴を操作し、再生進行と80%/30%シークを測定する。`--profile` と遷移後 URL の `profile` が一致することも判定する。
- `watch-history-flow`: `--video-file-id` の履歴行を選び、視聴履歴ダイアログから配信再生する。履歴位置からのレジューム、再生進行、`profile` 一致を判定する。
- `container-switch`: 再生中の DPlayer 画質メニューで M2TS-LL → オリジナル (MPEG-2) → M2TS-LL を切り替え、位置継承と再生進行を測定する。
- `live-original`: ライブ Original を指定時間 (既定60秒)、4秒間隔で測定する。各 currentTime 増分と paused、15秒相当の連続停止を JSON へ出す。
- `live-hls-buffer`: 実サーバへ接続せず、127.0.0.1 の HTTP スタブだけで `POST /api/streams` → LL-HLS playlist → ffmpeg `testsrc2` + 997Hz sine → `Fmp4Packager` → `HLSMemoryStoreModel` → Chromium/hls.js または WebKit native HLS を通す。GOP 8、30000/1001 fps、既定60秒 (最大180秒)。POST から最初の完成セグメント、実 `playing` イベント、最初の decoded frame、意味ある currentTime 進行を別々に測るため、playing 前の待ちは起動時間として出る。buffered、canvas 輝度/時間変化、playing 後の停止回数、hls.js error と pageerror も記録する。hls.js のバッファ設定は `client/src/util/LiveBufferProfileUtil.ts` を実行時 transpile し、PART-HOLD-BACK に対する実プレイヤーと同じ clamp を使う。RSS、external、store の segment/part 二重保持 byte 数も記録するが、これらは合否しきい値ではない。メモリ値は記載した合成素材条件の値で、8K素材の実測・予測とは区別する。`--base-url` または `EPGSTATION_BASE_URL` がある場合は拒否し、外部接続を防ぐ。
- `offline-hevc`: HEVC 録画を録画詳細のオフライン保存 UI から Original (HEVC・無変換) で保存し、同一コンテキストをオフラインにして `/offline-videos` の再生を測定する。WebKit 前提。
- `offline-audio-switch`: HEVC Original をオフライン保存し、保存 master の `#EXT-X-MEDIA` から生成された DPlayer 音声メニューで副音声へ切り替える。`video.audioTracks` (ネイティブ HLS) または音声項目の選択結果 (hls.js) と再生進行を測定する。`--profile-dir`、`--recorded-id`、`--video-file-id` が必要。
- `capability-report`: `/settings` の `data-testid="client-capability-report"` から、現在のブラウザーが判定した `hevc` / `hevcMain10` / `hdr` / `mpeg2toh264` を JSON で採取する。
- `offline-navigation`: `/offline-videos` の2件を順に「再生」し、各回で `/offline-videos/:key/watch` の再生が進み、戻った後に次の再生ボタンを押せることを測定する。
- `offline-detail`: `/offline-videos` の行から `/offline-videos/:key` へ遷移し、スナップショット表示と回線断後の視聴画面遷移・再生を測定する。
- `recorded-detail-offline-play`: 録画詳細の「保存データで再生」から `/offline-videos/:key/watch` へ遷移し、`/api/streams` と `/streamfiles/` の要求が0件で再生が進むことを測定する。
- `live-failover`: 127.0.0.1 の2つの指定ポートで偽 Mirakurun を起動し、主系 `ok` / `fail` (503) / `silent` (無データ) / `cut` の各ケースで HTTP 状態、最初のデータまでの秒数、接続先、終了後の上流数を出力する。開始前に `GET /api/backends` が指定した偽サーバ2台を示すことを確認し、不一致なら配信 API を呼ばず終了する。ffmpeg が必要。
- `recording-failover`: 時刻指定予約を作り、予約開始後に偽主系を切断し、録画結果の attempt (`backendId` / `failoverReason`)、TS の `mod188` / 同期バイト不正数、gapSec を出力する。`--start-at` / `--end-at` は未来の Unix ms、`--channel-id` は EPGStation のチャンネル ID。安全ガードを通過した後に予約を作成するため、専用の検証サーバでのみ実行する。ffmpeg が必要。

`subtitle` は `--streaming-type original --profile original-mpeg2` (MPEG-2)、`--streaming-type original --profile original-hevc` (HEVC) を指定できる。字幕区間の開始は `--ss SEC` で指定する。保存済みオフライン動画は `--offline --profile-dir PATH --browser webkit --ss SEC` を使う。

## 実行例

```sh
BASE='http://<server-host>:8888'
VF='<video-file-id>'
RID='<recorded-id>'

EPGSTATION_BASE_URL="$BASE" node tools/playback-harness/run.js watch \
  --video-file-id "$VF" --recorded-id "$RID" --duration 300 \
  --browser chromium --max-stops 0 --max-black-ratio 0 --min-frame-changes 1

EPGSTATION_BASE_URL="$BASE" node tools/playback-harness/run.js m2ts-seek \
  --video-file-id "$VF" --recorded-id "$RID" --streaming-type m2tsll --mode 0 \
  --browser chromium

EPGSTATION_BASE_URL="$BASE" node tools/playback-harness/run.js hls-subtitle \
  --video-file-id "$VF" --recorded-id "$RID" --streaming-type hls --mode 0 \
  --browser webkit --device 'iPad Mini' --duration 64

EPGSTATION_BASE_URL="$BASE" node tools/playback-harness/run.js emsg \
  --video-file-id "$VF" --mode 0 --seek-seconds 300

node tools/playback-harness/run.js offline-records
node tools/playback-harness/run.js offline-records --input-ts /path/to/recorded.ts
NODE_PATH="$(npm root -g)" node tools/playback-harness/run.js live-hls-buffer --browser chromium --duration 60
NODE_PATH="$(npm root -g)" node tools/playback-harness/run.js live-hls-buffer --browser webkit --duration 180
node tools/playback-harness/run.js original-hevc --input-ts recorded/hevc_tsreplace.ts --seek-seconds 300
node tools/playback-harness/run.js original-hevc --input-ts recorded/hevc_tsreplace.ts --seek-seconds 300 --without-subtitles
node tools/playback-harness/run.js original-hevc --input-ts recorded/hevc_tsreplace.ts --seek-seconds 300 --offline
EPGSTATION_BASE_URL='https://<server-host>' node tools/playback-harness/run.js hevc-dual-audio --video-file-id <videoFileId>
EPGSTATION_BASE_URL='https://<server-host>' node tools/playback-harness/run.js hevc-dual-audio --video-file-id <videoFileId>
EPGSTATION_BASE_URL=http://127.0.0.1:8888 node tools/playback-harness/run.js offline-app --profile-dir /path/to/profile

# failover 検証サーバ専用。2ポートを空けて EPGStation の設定を先に合わせておく。
# mirakurunPath: http://127.0.0.1:41772/
# backends:
#   - id: backup
#     name: Playback harness backup
#     kind: mirakurun
#     url: http://127.0.0.1:41773/
#     priority: 10
#     useForLive: true
#     useForRecording: true
#     enabled: true
node tools/playback-harness/run.js live-failover --base-url http://127.0.0.1:8888 \
  --mirakurun-path http://127.0.0.1:41772/ --backend-url http://127.0.0.1:41773/ --channel-id <channelId>
node tools/playback-harness/run.js recording-failover --base-url http://127.0.0.1:8888 \
  --mirakurun-path http://127.0.0.1:41772/ --backend-url http://127.0.0.1:41773/ \
  --channel-id <channelId> --start-at <future-unix-ms> --end-at <future-unix-ms> --duration 30

E2E_NODE_PATH=/path/to/playwright/node_modules
NODE_PATH="$E2E_NODE_PATH" EPGSTATION_BASE_URL="$BASE" node tools/playback-harness/run.js ui-original-flow \
  --recorded-id <recordedId> --video-file-id <videoFileId> --file-label TS --browser chromium \
  --streaming-type original --profile original-mpeg2 --quality 'オリジナル (MPEG-2・端末で変換)'

NODE_PATH="$E2E_NODE_PATH" EPGSTATION_BASE_URL="$BASE" node tools/playback-harness/run.js watch-history-flow \
  --recorded-id <recordedId> --video-file-id <videoFileId> --browser chromium \
  --profile original-mpeg2 --quality 'オリジナル (MPEG-2・端末で変換)'

NODE_PATH="$E2E_NODE_PATH" EPGSTATION_BASE_URL="$BASE" node tools/playback-harness/run.js container-switch \
  --recorded-id <recordedId> --video-file-id <videoFileId> --browser chromium

NODE_PATH="$E2E_NODE_PATH" EPGSTATION_BASE_URL="$BASE" node tools/playback-harness/run.js live-original \
  --channel-id <channelId> --mode 0 --duration 60 --interval 4 --browser chromium

NODE_PATH="$E2E_NODE_PATH" EPGSTATION_BASE_URL="$BASE" node tools/playback-harness/run.js offline-hevc \
  --recorded-id <recordedId> --video-file-id <videoFileId> --file-label HEVC_tsreplace --browser webkit \
  --profile original-hevc --quality 'オリジナル (HEVC・無変換)'

NODE_PATH="$E2E_NODE_PATH" EPGSTATION_BASE_URL="$BASE" node tools/playback-harness/run.js subtitle \
  --video-file-id <videoFileId> --recorded-id <recordedId> --streaming-type original --mode 0 \
  --profile original-mpeg2 --ss 300 --browser chromium

NODE_PATH="$E2E_NODE_PATH" EPGSTATION_BASE_URL="$BASE" node tools/playback-harness/run.js subtitle \
  --video-file-id <videoFileId> --recorded-id <recordedId> --streaming-type original --mode 0 \
  --profile original-hevc --ss 300 --browser webkit

NODE_PATH="$E2E_NODE_PATH" EPGSTATION_BASE_URL="$BASE" node tools/playback-harness/run.js subtitle \
  --profile-dir /path/to/saved-webkit-profile --offline --ss 300 --browser webkit
```

`watch` の通常録画画面はブラウザのネイティブ再生経路、`m2ts-seek` は録画 m2tsll 経路、`hls-subtitle` は録画 HLS 経路を測定する。`video.play()` を直接呼び、再生領域クリックによる再生・一時停止トグルは使わない。
