# DLNA sidecar RPC 仕様 (protocolVersion 1)

sidecar (`python -m epgstation_dlna_sidecar`) と EPGStation (Node) の JSON Lines RPC。
型の正は `src/model/dlna/sidecar/DlnaSidecarProtocol.ts` (TypeScript 側)。本書はその Python 側の実装記録で、
食い違いが見つかったら TypeScript 側の型に合わせて Python を直す。

## 基本

- 1 行 1 JSON、UTF-8、LF 区切り。標準出力は RPC 専用 (応答と通知だけ)。ログは標準エラーへ出す。
- 要求: `{"id": number, "method": string, "params": object}` (`params` 省略時は `{}`)
- 応答: `{"id", "result"}` または `{"id", "error": {"code", "message", "data"?}}`
- 通知 (id を持たない): `{"event": "transfer", ...}` (転送の進捗・状態。詳細は後述)、`{"event": "playback", ...}` (再生の終了。後述)
- 不正な JSON は `{"id": null, "error": {"code": "PARSE_ERROR"}}`、要求の形が不正なら `INVALID_REQUEST`。プロセスは落ちない。
- 要求の処理は要求ごとに並行。長い `startMove` / `startSave` / `resumeMove` / `startReceive` の応答は完了まで保留される。
- stdin が閉じたら終了する。終了時は受信を止め、FINALIZE 前の転送を取り消す。

## メソッド

| method | params | result |
| --- | --- | --- |
| `ping` | `{}` | `{protocolVersion: 1, pydtcpipVersion: "1.0.3"}` |
| `discover` | `{timeoutMs, interface, port, includeAnnouncements}` | `{devices: DlnaDevice[]}` |
| `describe` | `{location}` | `{device: DlnaDevice}` |
| `browse` | `{location, objectId, start, count}` | `{objects: DlnaObject[], numberReturned, totalMatches, updateId}` |
| `getMetadata` | `{location, objectId, withChapters}` | `{object: DlnaObject, chapters: DlnaChapterList \| null}` |
| `probe` | `{location, objectId, resourceIndex, timeRange}` | `{probe: DlnaProbeResult}` |
| `startMove` | `{transferId, location, objectId, resourceIndex, outputPath, reconnectWithoutAuthentication, finalizeDelaySec}` | `DlnaMoveResult` |
| `startSave` | `{transferId, location, objectId, resourceIndex, outputPath}` | `DlnaMoveResult` |
| `resumeMove` | `{transferId, outputPath}` | `DlnaMoveResult` |
| `cancel` | `{targetId}` | `{accepted, reason}` |
| `startReceive` | `{receiveId, interface, port, name, allowedSources, outputDir}` | `{receiveId, baseUrl}` |
| `stopReceive` | `{receiveId}` | `{stopped}` |
| `startPlayback` | `{playbackId, location, objectId, resourceIndex, feedPort, feedToken, timeRange}` | `{playbackId}` |
| `stopPlayback` | `{playbackId}` | `{stopped}` |

### 引数の詳細

- `location`: 機器記述 URL (SSDP の LOCATION、または手動指定)。`http` / `https` で、ホストが私的 IP またはリンクローカルに解決される場合だけ受理する (全解決結果を確認)。違えば `URL_NOT_ALLOWED`。
- `discover.timeoutMs`: 100〜60000。`interface`: 検索に使うローカル IPv4 (私的アドレスのみ)、`null` で OS 任せ。`port`: UDP 応答ポート (0 は OS 任せ)。`includeAnnouncements`: 広告も集める。
- `browse.start` (0 以上)、`browse.count` (0〜1000、0 は機器の既定件数)。
- `getMetadata.withChapters`: 録画のとき章を取る。フォルダでは `chapters: null`。
- `objectId` は ContentDirectory の objectId (文字列)。
- `resourceIndex`: **1 始まり** (pydtcpip の resource 番号と同じ。`DlnaResource.index` も 1 始まり)。`null` で既定 (原本)。
- `timeRange`: `{startMs, endMs | null}` (ミリ秒、`startMs` ≥ 0、`endMs` > `startMs`。終了が開始以前の空の範囲は `INVALID_PARAMS`)。`probe` と `startPlayback` が受ける。
- `startSave` (ストリーム保存): 機器が配信する原本画質のストリームを保存する。**Move ではない** (機器の録画も残りコピー回数も変わらず、FINALIZE も送らない)。DTCP-IP の録画は pydtcpip の `save_stream` (原本画質の版だけ。DTCP 認証情報が必要)、保護されていない録画は HTTP の複製 (機器と同じホストの私的アドレスだけ。リダイレクトは追わず、長さが分かるときは全体を受け取れたことを確かめる。DTCP 認証情報は不要。録画自体が保護されているものは拒否)。許可するかの判定は呼び出し側 (`StreamSavePolicy`) で行い、sidecar は原本画質・保護の有無を確かめて、満たさなければ `RESOURCE_UNAVAILABLE` で拒否する。進捗通知は `startMove` と同じ。
- `startMove.transferId`: クライアントが採番する文字列 (128 文字以内)。進捗通知の `transferId` と同じ値。同時に 1 件だけ有効。
- `startMove.outputPath`: 絶対パス。親ディレクトリが存在し、`..` を含まないこと。既に保存先・`.part`・再開情報がある場合は `OUTPUT_IN_USE`。
- `startMove.reconnectWithoutAuthentication`: 機器の既定を上書きする真偽値。`finalizeDelaySec`: 0〜60 秒。
- `resumeMove`: 保存済みの再開情報 (`<outputPath>.pydtcpip-resume.json`) で最終化だけを再試行する。受信データは再取得しない。再開情報が無いと `NOT_FOUND`。
- `cancel.targetId`: 取り消したい `startMove` / `resumeMove` の**要求 id**。転送 id ではない。
- `startReceive.interface`: 待受に使う**私的 IPv4 アドレス** (必須。`null` と `0.0.0.0` は不可)。`port`: 0〜65535 (既定 57000、0 で OS 任せ)。`allowedSources`: 受け入れる録画機の私的アドレス (1 件以上必須)。`outputDir`: 既存の絶対ディレクトリ。`name`: 録画機の一覧に出る名前。
- `stopReceive.receiveId` が現在の受信と一致しなければ `{stopped: false}` (何もしない)。

## 互換性

- `protocolVersion` は 1 のまま。今回の変更 (`moveSupport` / `transactionMoveSupport` / resource の `isMoveOnly` / `variantKind`、`isConverted` の null 保持) は**追加のみ**で、既存フィールドの削除・意味変更はしていない。
- 旧 sidecar の応答には新フィールドが無い。TypeScript 側はこれらを optional として扱い、無いときは `unknown` とする。
- `resource.supportsTimeSeek` (追加): DLNA.ORG_OP の先頭桁が 1 のときだけ true (機器の広告に基づく。HTTP の Byte Range とは別)。旧 sidecar は省略。`startPlayback` の `timeRange` は、この値が true の resource にだけ指定できる (追加。省略・null は先頭から全体)。
- `startPlayback` / `stopPlayback` / `playback` 通知 (追加)。既存メソッドの意味は変えていない。
- `isConverted` は `false` への読み替えをやめ、不明なら `null` を返す (旧 sidecar は常に bool)。

## 結果の型

- `DlnaDevice`: `{location, udn, friendlyName, manufacturer, modelName, modelNumber, profile: {name, unverified}}`。`profile.unverified` は実機検証が不足している機器族。
- `DlnaObject`: フォルダは `{kind: "container", objectId, parentId, title, childCount}`、録画は `{kind: "item", objectId, referenceId, title, upnpClass, date, durationMs, writeStatus, isBroadcast, isProtected, resources, remainingCopies, isMoveSupported, isTransactionMoveSupported, moveSupport, transactionMoveSupport, ...}` (番組情報は後述)。
- `DlnaResource`: `{index (1 始まり), url, protocolInfo, isDtcp, isOriginal (null = 不明), isConverted (null = 不明), isMoveOnly (null = 版の情報なし), variantKind ("main" / "mobile" / null), qualityLabel, durationMs, resolution, videoCodec, bitrate, sizeBytes, cleartextSizeBytes}`。`url` は機器が返した値 (認証情報を含みうるためログへ出さない)。`isMoveOnly` は Move 専用の版 (コピーできず移動だけ可能) かどうかで、pydtcpip の `ResourceVariant.is_move_only` を写す。
- `ProtectionValue` (残りコピー回数): `{copyCount: number | null, known: boolean, source: string}`。
  - `known: true` かつ `copyCount: 0` は「残りコピー不可 (最後の Move のみ)」。
  - `known: false` は機器が報告しなかった・非対応。`copyCount` は必ず `null`、`source` は空文字列。
  - 「不明」と「0」を取り違えない (テスト `test_dto.py` / `test_media_server.py` で確認)。
- **Move 対応の三値** (`moveSupport` / `transactionMoveSupport`): `{status: "supported" | "unsupported" | "unknown", source: string | null}`。
  - `supported`: 機器のコピー制御情報 (DTCP.COM_FLAGS) で対応と確認できた。`source` は取得元 (`protocol_info`)。
  - `unsupported`: 機器が非対応と示した (フラグが 0)、または形式を解釈できなかった。
  - `unknown`: 機器が値を省略した、または未観測。pydtcpip は「省略は非対応を意味しない」と明記しているため、**非対応とは区別する**。`source` は null。
  - 旧フィールド `isMoveSupported` / `isTransactionMoveSupported` は `supported` のときだけ true (意味は変えていない。省略を false に読み替えない)。利用側は三値の方を使う。
- `DlnaChapterList`: `{known: boolean, chapters: {positionMs, isEstimated}[]}`。`known: false` のとき `chapters` は空。
- `DlnaProbeResult`: `{host, port, contentLength (null = 不明), isDtcp}`。
- `DlnaMoveResult`: `{transferId, outputPath, bytes, sha256}`。`sha256` は保存済みファイルの 16 進 SHA-256。
- `cancel` の結果: `{accepted: true, reason: null}` で取り消しを要求した。`{accepted: false, reason: "FINALIZE_SENT"}` は FINALIZE 送信後で取り消せない。`{accepted: false, reason: "NOT_FOUND"}` は対象が無い (既に終了)。FINALIZE 後の取り消しは**エラーではなく結果**で返す。

### DTCP-IP 再生 (`startPlayback` / `stopPlayback`)

- 保護された録画 (DTCP-IP) を **GET のストリームとして復号**し、EPGStation (Service) の受け口へ送る。**Move / FINALIZE / COMPLETE は呼ばない** (録画機のコピー回数を消費しない)。
- `feedPort` は EPGStation が `127.0.0.1` で開いた受け口のポート。sidecar はそこへ 1 回だけ接続し、**先頭に `feedToken` (64 文字の 16 進) を送り、続けて復号データを流す**。接続先のホストは `127.0.0.1` に固定し、params からは変えられない。
- `startPlayback` の応答は、受け口への接続とトークンの送信が済んだ時点で返す。以後の終了は通知で知らせる。
- `resourceIndex` は 1 始まりで、`DTCP-IP` の resource だけを受理する (`select_resource(for_move=False)` で、move-only は除外)。
- `timeRange` (省略・null 可) は pydtcpip の `stream(time_range=...)` へ渡す (DLNA の TimeSeekRange)。resource が時間シークを広告しない (`supportsTimeSeek` が false) のに指定すると、受け口へ接続せず `RESOURCE_UNAVAILABLE`。形が不正なら `INVALID_PARAMS`。HTTP の Byte Range とは別の仕組みで、sidecar は Range を扱わない。
- `playbackId` の重複は `DUPLICATE_TRANSFER`。受け口への接続に失敗すると `IO_ERROR`。
- 復号データはディスクへ書かない。受け口が読まないあいだは `drain` で止める (メモリに溜めない)。
- `stopPlayback` は取り消しを依頼する (結果は通知で届く)。`{stopped: false}` は対象が無いこと。sidecar 終了時は全件取り消す。

### 再生の通知 (`event: "playback"`)

```json
{"event":"playback","playbackId":"...","state":"COMPLETED","bytes":1048576}
{"event":"playback","playbackId":"...","state":"FAILED","bytes":0,"error":{"code":"DLNA_ERROR","message":"Device request failed"}}
```

- `state`: `COMPLETED` (最後まで流した) / `FAILED` (機器・DTCP・受け口の失敗。`error.code` は上のエラー表の値) / `CANCELLED` (`stopPlayback` または終了で止めた)。
- 各再生につき終了時に 1 回だけ送る。`error` は失敗時のみ。URL・トークン・鍵は含めない。
- TypeScript 側では転送通知 (`'event'`) と分けて `'playback'` で受ける (転送の購読者へ混ぜない)。

## 転送通知 (`event: "transfer"`)

```json
{"event":"transfer","transferId":"t1","state":"TRANSFERRING","bytes":1048576,"total":1073741824,"finalizeSent":false}
```

- `state`: `PREPARING` → `TRANSFERRING` → `VERIFYING` → `FINALIZING` → `COMPLETED` / `FAILED` / `CANCELLED`。
- `bytes`: 書き込み済みバイト数。`total`: 総量 (不明なら `null`)。
- `finalizeSent`: FINALIZE を送信済みなら `true`。`true` になった後は取り消せない。途中で切れた場合は `resumeMove` で最終化する。
- 完了時のみ `path` (保存先の絶対パス) を付ける。失敗時は `error: {code, message}` を付ける (`TRANSFER_FAILED` など)。
- 完了通知 (`COMPLETED`) は `sha256` も持つ (16 進)。TypeScript 側の `DlnaTransferEvent.sha256` がこれを受ける。
- 進捗通知は状態が変わったとき、または前回通知から 8 MiB 以上進んだときだけ出す (通知が毎パケットで出ないように間引く)。
- `startReceive` の受信も同じ形式。`transferId` は `receiveId` と同じ値。完了時は `path` と `sha256` を付ける。

## エラーコード

sidecar が返すコード (`error.code`)。`data` は値が文字列・数値・真偽・null の辞書。

| code | 意味 |
| --- | --- |
| `PARSE_ERROR` | 行が JSON でない (`id` は null) |
| `INVALID_REQUEST` | 要求の形が不正 (`id` / `method` / `params`) |
| `METHOD_NOT_FOUND` | 未知のメソッド |
| `INVALID_PARAMS` | 項目の欠落・型違い・範囲外 (項目名だけを示し、値は含めない) |
| `URL_NOT_ALLOWED` | 接続先が私的 IP / リンクローカルの HTTP(S) でない |
| `CREDENTIALS_REQUIRED` | DTCP が要るメソッドで環境変数 `PYDTCPIP_CERTIFICATE` / `PYDTCPIP_PRIVATE_KEY` が無い |
| `INVALID_CREDENTIALS` | 環境変数の値が不正 (値は出さない) |
| `DLNA_ERROR` | 機器の応答が想定外 (`data.reason` に例外名) |
| `DTCP_ERROR` | DTCP-IP の処理が失敗 (`data.reason` に例外名) |
| `NOT_A_RECORDING` | `objectId` がフォルダ、または録画でない |
| `RESOURCE_UNAVAILABLE` | 指定の resource が使えない (`resourceIndex` 不正、Move 不可など) |
| `OUTPUT_IN_USE` | `outputPath` / `.part` / 再開情報が既にある |
| `DUPLICATE_ID` | 同じ要求 id が処理中 |
| `DUPLICATE_TRANSFER` | 同じ `transferId` が処理中 |
| `TRANSFER_FAILED` | 転送失敗 (`data.reason` と `data.finalizeSent`) |
| `NOT_FOUND` | 再開情報が無い (`resumeMove`) |
| `RESUME_STATE_INVALID` | 再開情報が読めない、または接続先が不許可 |
| `ALREADY_RUNNING` | 受信が既に動いている (1 sidecar につき 1 受信) |
| `LISTEN_FAILED` | 受信の待受を開始できない (アドレスが無い、ポート使用中など) |
| `IO_ERROR` | ファイル・ネットワークの操作失敗 (例: 存在しない interface で SSDP を送れない) |
| `CANCELLED` | 取り消された (`cancel` の対象だった要求) |
| `INTERNAL_ERROR` | 想定外の例外 (詳細はログのみ) |

## 安全性

- 接続先は全解決結果がプライベート IP / リンクローカルでなければ接続しない。リダイレクトは追従しない。
- 機器記述・SOAP 応答 XML は 4 MiB で打ち切る (pydtcpip には上限が無いため sidecar 側で行う)。
- `startMove` は FINALIZE を送信する前に取り消せる。送信後は `cancel` を拒否する (`finalizeSent` で判断できる)。
- 認証情報 (`PYDTCPIP_CERTIFICATE` / `PYDTCPIP_PRIVATE_KEY`) は環境変数からだけ読み、例外・ログ・通知に値を出さない (ログ出力の段階でも値を伏せる)。
- 受信 (`startReceive`) は明示的な開始でのみ動かし、指定された私的 IPv4 アドレスだけに bind する。`stopReceive` と sidecar 終了で閉じる。待受の開始・終了・接続元は標準エラーへ出る。

### DlnaItem の番組情報 (追加)

`channelName` / `channelNumber` / `description` / `longDescription` / `scheduledStartTime` / `scheduledEndTime` (いずれも string | null、機器の書式のまま) と `genres` (string[])。pydtcpip の `Recording` の同名項目をそのまま渡す。
