# KonomiTV 参照仕様 (互換実装調査)

調査対象: `konomitv/`、コミット `af98b172eb7a0e9df7683435c706c84bedd9231e`。行番号は同梱ソースの当該コミットに対するもの。ここでは挙動の要点だけを記す。

## A. キャプチャ EXIF とサーバー読込

- 型定義は `client/src/workers/CaptureCompositor.ts:33-50`。共通フィールドは `captured_at: string` (Day.js `format()` の ISO 8601、JST環境では `+09:00` を含む)、`network_id/service_id/event_id: number`、`title/description: string`、`start_time/end_time: string` (ISO日時)、`duration: number` (秒)、`is_caption_composited/is_comment_composited: boolean`。録画再生では追加 `captured_playback_position: number` (秒)。放送視聴では番組未取得値に network/service/event `-1`、title「放送休止」、description空、日時 `2000-01-01T00:00:00+09:00`、duration `0` を用いる。録画の欠損IDは `-1`、番組データの欠損はそのモデル値を使用 (`CaptureManager.ts:185-265`)。
- 描画側で2つの合成フラグを実結果で上書きする。通常キャプチャは字幕表示モードおよびコメントデータ有無でキャプチャ分岐し、直接出力モードはコメント合成なし。字幕キャプチャは字幕を焼き込み、コメントは取得済みデータがある時のみ焼き込む (`CaptureCompositor.ts:192-356`)。コメント焼込結果は `capture_comment_data !== null`。生成物ごとに metadata 内のフラグを更新。
- XPCommentは `JSON.stringify` したメタデータを `Buffer.from(json, 'ucs2')` でUTF-16LEバイト化し、バイト配列として Exif `ImageIFD.XPComment (0x9C9C)` に渡す (`CaptureCompositor.ts:357-426`)。`ucs2` は終端NULを自動追加しない。piexifjs のXPタグ出力処理に適合する配列であり、独自のNUL追加はしない。
- EXIFの `DateTime`, `DateTimeOriginal`, `DateTimeDigitized` は `YYYY:MM:DD HH:mm:ss` (タイムゾーンなし、元のISO文字列をDay.jsで変換)。Software は `KonomiTV version ${Utils.version}`。追加のIFD値は解像度72/1、ResolutionUnit=2、YCbCrPositioning=1、ExifVersion `0230`、ComponentsConfiguration `01 02 03 00`、FlashpixVersion `0100`、ColorSpace=1 (`CaptureCompositor.ts:364-404`)。
- JPEG/Blobにpiexifjsを適用。`client/package.json:37` は `piexifjs: ^2.0.0-beta.9`、Buffer polyfill `^6.0.3`。実装はBlob→binary string→`piexif.insert`→各文字を `charCodeAt(i)&0xff` でUint8Array化しBlobへ戻す (`CaptureCompositor.ts:404-426`)。
- ファイル名は設定 `capture_filename_pattern` をテンプレートとして生成し、利用可能な日時/チャンネル/番組マクロを置換する (`CaptureManager.ts:543-713`)。通常は `{filename_base}.jpg`、字幕付きは `{filename_base}_caption.jpg` (`CaptureManager.ts:434-435`)。サーバー側の旧形式認識用 `Capture_YYYYMMDD-HHMMSS[-または_任意文字].(jpg|jpeg|png)` は `CaptureScanTask.py:313-327`。
- サーバーはPillowでEXIFを読み、XPCommentバイト列をUTF-16LEとしてJSON復号し、Pydanticモデルで検証する。旧キー`capture_time`も`captured_at`の別名として受理。日時はISOとしてパースしJSTへ正規化、再生位置が欠ける旧形式では `captured_at-start_time` 秒を補う (`CaptureScanTask.py:40-108,243-336`)。読み出し優先順位はメタデータ日時→DateTimeOriginal→ファイルmtime、ファイル名時刻がmtime等と5分以内なら時刻補正にも使う。メタデータ不正でも画像自体を受理し得る (`:271-336`)。DBモデルには `broadcast_at`, `is_caption_composited`, `is_comment_composited` 等を保存 (`models/Capture.py:20-60`)。

流用注意: KonomiTVのMIT LICENSE (`konomitv/License.txt`) は著作権表示と許諾文をコピー/実質部分に含める条件。EXIF仕様だけを独自実装する場合、piexifjs/Buffer依存は不要。既存互換にはXPCommentのUTF-16LEと欠損sentinelを揃える。

## B. ライブコメント (NX-Jikkyo)

- 実装 `client/src/services/player/managers/LiveCommentManager.ts`。まず動画視聴APIから視聴セッション情報を取得し視聴WebSocketを確立、接続情報を受けてコメントWebSocketへ接続する二段階。視聴側の `stream` / `ping` 等制御メッセージとコメント側の `chat` を区別して処理。具体的なJSON形は `initWatchSession`, `initCommentSession`, `onmessage` 周辺 (`:100-350`)。
- コメントWS接続時に `rs:0`, `ps:0`, thread(version=`20061206`, `res_from=-100`), `pf:0`, `rf:0` を送る。`rf:0` 応答で過去コメントの一括受信完了を確定し、初期コメント群を一度に通知する。`chat`を処理し、空本文、自分の投稿、ミュート対象を除外。明示的な重複排除集合はなく、初期コメントバッファと333ms throttle用通常バッファで処理 (`:470-620`)。
- 視聴WSは `ping`, `message`, `data`, `reconnect` 等を処理し、vpos基準時刻を保持 (`:150-468`)。通常コメントは動画の先読み量 `max(buffered.end(0)-currentTime,0)` 秒だけ待って描画・通知 (`:624-650`)。コメントWS close時は3秒待って再接続。多重再接続を抑止し、回数を数え、最大3回判定と成功時リセットを行う (`:89-105,794-856`)。

流用注意: MIT表示条件を守る。NX-Jikkyo接続には外部サービス/APIとWebSocket処理が必要で、画面コメント機能を持たないEPGStationにコード依存を追加するだけでは動かない。

## C. ライブバッファと追従

- `PlayerController.ts:219-228` で品質プロファイル/低遅延モードから目標秒数を選択し、追加0.3秒の余裕を加える。mpegts.jsでは `liveSyncTargetLatency` に同値、`liveSyncMinBufferSize` に目標-0.1秒を設定 (`:371` 等)。HLS.jsでは低遅延同期を低遅延設定時だけ有効化、最大遅延3秒、超過時1.1倍速で目標へ戻す (`:773-780`)。
- `CustomBufferController.ts:55-140` はサーバーの `/playlist` URLを `/buffer` に変えて `type` クエリを除去し、SSE `buffer_range_update` からライブバッファ範囲を同期する。再生位置が範囲外なら有効なライブ範囲に追従する。録画再生ではSSEエンドポイントがないので標準HLS buffer controllerを利用 (`PlayerController.ts:800-802`)。
- 再生開始時は `canplay` 後も目標バッファ秒数に届くまで100ms間隔で待ち、途切れやすさを避ける (`PlayerController.ts:1562-1581`)。停滞回復はbuffering中にreadyState<3を確認してplayを再試行し、繰り返し失敗/ネイティブエラー時にプレイヤー再起動、HLSエラー時は条件付き再接続 (`:1275-1310,1696-1756`)。バッファ30秒以上を伴うpaused状態も復旧対象 (`:1332-1334`)。

流用注意: MIT表示条件を守る。mpegts.js/HLS.jsの設定値は依存ライブラリ固有で、EPGStationの配信方式に合わせて再設計が必要。

## D. 配信状態イベントとエンコーダー監視

- SSEイベントは `initial_update`, `status_update`, `detail_update`, `clients_update`。payloadは `status`, `detail`,開始/更新Unix時刻、client数 (`LiveEventManager.ts:12-25,54-289`)。初期状態を反映後、status遷移に応じてローディング/バッファ表示、再生再試行、Offline時の扱いを切り替える。接続が初期化後3秒以内にできない時は遅延接続として表示状態を補正 (`:291-305`)。
- 状態名は `Standby`, `ONAir`, `Idling`, `Offline`, `Restart`。詳細文言はサーバーが生成しクライアントが一部の完全一致文字列（例「ライブストリームは Offline です。」）を条件分岐に使うため、互換APIでは日本語文言も維持する (`LiveEventManager.ts:82-279`, `LiveEncodingTask.py:575` およびstatus更新箇所)。状態の意味はStandby=起動/待機、ONAir=配信、Idling=視聴者なし待機、Offline=停止、Restart=再起動要求。
- エンコーダー停滞は出力TS最終書込時刻 `stream_data_last_write_time` と単調時計の差で監視。Standbyで20秒、ONAirで通常5秒、VCEEncCなら10秒を超えると停止扱いとして復旧経路へ (`LiveEncodingTask.py:59-64,1390-1480`)。ログ文面監視だけでなく、出力の無進捗を閾値判定する。

流用注意: MIT表示条件を守る。状態名/文字列はクライアント互換性を持つAPI契約として扱い、EPGStation独自の配信状態モデルへ写像する必要がある。

## E. Picture-in-Picture / Media Session / キー操作

- `DocumentPiPManager.ts:79-121,207-281,389-413`: Document Picture-in-Picture対応を機能検出し、専用windowを要求。サイズ・アスペクト比追従、mousemove/touch/clickで操作UIを維持し、PiP内にもキーボード管理を接続。終了時にリスナー等を破棄。
- `MediaSessionManager.ts:48-162,177-237` はMedia Session APIを機能検出し、再生/一時停止・前後移動・シーク・PiP action handler、メタデータ、位置状態をOSメディアUIへ同期。非対応ブラウザでは何もしない。
- `KeyboardShortcutManager.ts:21-31,120-420,430-868` は `KeyboardEvent.code`、再生モード、修飾キー、repeat可否を持つ定義配列から操作をdispatch。入力欄フォーカス時などは除外し、PiPでは別documentにlistenerを付ける。操作群は再生/音量/シーク、コメント、キャプチャ、同期等。

流用注意: MIT表示条件を守る。ブラウザ標準API中心で移植時に同じ依存は不要だが、プレイヤーUI/操作モデルとの結合を切り離して使う。
