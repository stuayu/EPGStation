# pydtcpip 機能対応表・API 調査 (W1-R-PYDTCPIP)

調査対象: `https://github.com/tsukumijima/pydtcpip` の commit `ee2cd4adc174139485d233c9e47bc107d6ce646a` (タグ `v1.0.3`、2026-11-27 コミット「Release: version 1.0.3」)。
ライセンス: MIT (`License.txt`、`pyproject.toml` の `license = "MIT"`)。
要件: Python `>=3.13` (`requires-python`)。依存: aiohttp>=3.14.5 / cryptography>=50.0.2 / ecdsa>=0.19.2,<1.0.0 / ifaddr>=0.2.0 / pydantic>=2.14.3 / pydantic-settings>=2.16.2 / rich>=15.0.0 / textual>=8.2.8 / typer>=0.29.1。

本書のファイル参照 (`pydtcpip/...:行`) は上記コミットの `pydtcpip/` 配下を指す。コードの全文転載はせず、要点と行番号だけを書く。認証情報・鍵・DTLA 公開鍵の値、フィクスチャ内の実値は記載しない。

---

## 0. 結論の要約

- pydtcpip は **DTCP-IP の Sink (受信側) 専用** である。保護コンテンツを配信する Source (再生配布側) は実装されていない (`AGENTS.md` の Purpose and scope、`pydtcpip/dtcp/ake.py:1` が「as a sink」と明記)。
- 実装の中核は `DTCPClient` (GET Move / ストリーム受信)、`DubbingReceiver` (POST Move 受信の NAS 風宛先)、`DLNAClient` / `MediaServer` (UPnP ContentDirectory 閲覧)。すべて asyncio の非同期 API。
- 録画 Move は **録画機器側のコピー回数を 1 消費する**。コピー残数が最後の 1 回 (最終 Move) の場合は録画が削除される。EPGStation 連携では、この副作用を前提にした確認・再開・キャンセルの設計が必須。
- Move は受信データを永続化 → 再開情報を保存 → FINALIZE → 保存確定 → COMPLETE の順。FINALIZE 送信後はキャンセル不可で、途中断絶時は `pydtcpip resume` (または TUI の再開操作) で再 FINALIZE する。
- EPGStation からは Python 3.13 の sidecar (薄いラッパースクリプト) として呼ぶのが現実的。進捗は `on_event` の pydantic イベント (JSON 化可能)、キャンセルは asyncio タスクの `cancel()` で行う。CLI の進捗は stderr (Rich) であり、機械可読な進捗 JSON は CLI には無い。

---

## A. TUI (`pydtcpip tui`) 全機能表

起動: `pydtcpip tui [OUTPUT_DIR]` (`pydtcpip/__main__.py:1013`)。TUI は stdin/stdout が端末でないと起動しない (`__main__.py:1029`)。画面は左 (機器一覧)・中央 (録画一覧)・右 (詳細) の 3 ペイン、下部にキュー・ログ・ステータス行。キーバインドは `pydtcpip/tui/app.py:272-290`。

凡例: 「認証」= DTCP-IP 認証情報 (秘密鍵入り) の要否。「機器」= 機器側の前提。

| 機能 | TUI での操作 | 実装箇所 (ファイル:行) | 使うライブラリ API | WebGUI での対応先 (案) | 前提 |
| --- | --- | --- | --- | --- | --- |
| 起動時の機器検索 | 起動時に自動。3 秒の検索 + 35 秒の告知待受 | `tui/app.py:369-386` (on_mount), `:427-484` (_discover_recorders), 検索 3.0 秒 `:462`、告知 35.0 秒 `:458` | `DLNAClient.discover(timeout=3.0, interface, port, include_announcements=False)`、`DLNAClient.listen_for_servers(on_server, timeout=35.0)` | 録画機器一覧の自動検出 (設定画面に「検索」ボタン) | 認証: 不要。UDP 応答ポート (既定 57000、`--search-port`) の受信許可が必要。0 件時は警告 `:479-484` |
| 機器の再検索 | `F5` | `tui/app.py:508-511` (action_discover), バインド `:289` | `DLNAClient.discover` | 「再検索」ボタン | 認証: 不要 |
| 機器を URL で追加 | `+` → 機器記述 URL 入力ダイアログ (Enter で確定、Esc で取消) | `tui/app.py:513-538`、`tui/screens.py:289-309` (AddDeviceScreen) | `DLNAClient.get_server(location)` | 機器 URL の手動登録 | 認証: 不要。失敗は通知 `:535` |
| 機器一覧とフォーカス時の機器情報 | 左ペインで移動すると右ペインに機器情報。Enter で開く。未検証プロファイルは `(unverified)` 表示 | `tui/app.py:486-506` (_add_server), `:540-550`、`tui/display.py:420` (device_sections) | `MediaServer.description`、`MediaServer.profile`、`profile.is_unverified` | 機器一覧 (プロファイル名と「未検証」バッジ) | 認証: 不要 |
| フォルダ閲覧 (階層移動) | Enter でフォルダへ、Backspace で親へ。フォルダごとのカーソル位置を記憶 | `tui/app.py:552-566` (_open_device), `:579-589` (_show_folder), `:859-866` (_row_selected), `:868-877` (action_parent) | `MediaServer.browse(object_id, start, count)` | 録画一覧のパンくず + フォルダ遷移 | 認証: 不要 |
| ページング取得 | フォルダを 100 件ずつ段階表示 (「loading N of M」) | `tui/app.py:592-622` (_browse, `count=100` は `:607`) | `MediaServer.browse` (`count=0` は機器の上限、`dlna/client.py:93-117`) | 無限スクロール or ページネーション | 認証: 不要。取得失敗は通知 `:616` |
| フォルダ再取得 | `r` (キャッシュ破棄、メタデータ取り直し) | `tui/app.py:879-888` | — | 「再読込」ボタン | 認証: 不要 |
| 録画一覧の表示列 | 列: マーク / タイトル / 日時 / 長さ / 画質 / サイズ / 残コピー / 局 | `tui/app.py:624-644` (_setup_columns), `:748-781` (_row)、`tui/display.py:29-260` | `Recording`、`Resource.quality_label`、`Resource.duration`、`Resource.size`、`ProtectionValue` | 録画一覧テーブル (残コピーは「不明」を「-」等で区別) | 認証: 不要。欠落値は `-` / `Unknown` 等で表示 |
| 行マーク (選択・キュー状態) | ■ 緑 (既定画質) / ■ 黄 (画質を指定) / Q 待機 / M 転送中 / D 完了 / R 再開要 / C 完了拒否 / F 失敗・移動拒否 / S その他 | `tui/app.py:720-746` (_transfer_label)、`:748-770` | `QueueItem.status` (`tui/state.py:79-130`) | 録画一覧の状態バッジ | 認証: 不要 |
| タイトル絞り込み | `/` (全角スラッシュ・カタカナ中点も可)。現在フォルダの部分一致、全半角・大小文字を無視 | `tui/app.py:682-694` (_matches_filter)、`:890-909` (action_filter / 入力イベント)、NFKC 正規化 `:108-119` | 純 Python | 検索ボックス (NFKC 正規化を踏襲) | 認証: 不要 |
| 並べ替え | `s` で 日付 → タイトル → サイズ → 残コピー を循環。見出しクリックでも可 | `tui/app.py:71` (_SORT_ORDERS)、`:696-718` (_sort_key)、`:910-930` (action_sort / _header_selected / _sort_by)、`:915-919` | 純 Python (サイズ・残コピーは画質選択の結果に依存) | 列ヘッダのソート | 認証: 不要。残コピー不明は末尾 |
| 詳細ペイン (録画情報・画質一覧・追加メタデータ) | 行を移動すると即表示。追加メタデータは 0.4 秒のデバウンス後に取得 (`_METADATA_DELAY`、`:67`) | `tui/app.py:845-855` (_row_highlighted)、`:938-955` (_fetch_metadata)、`:964-993` (_show_details)、`tui/display.py:280-420` | `MediaServer.collect_metadata(recording, additional=True)` (`dlna/client.py:199-251`) | 録画詳細ページ (機器固有の追加情報は「取得失敗/未対応」を明示) | 認証: 不要。追加問い合わせは機器ごと (nasne / Sony / Toshiba / REC-ON の extension) |
| 生 XML の表示 | `i` で詳細ペインに DIDL-Lite 原文を追加/非表示 | `tui/app.py:956-962`、`:991-992` | `Recording.raw_xml` | 開発者向けの「原文を見る」 | 認証: 不要 |
| 画質 (リソース) の選択 | `v` → 画質一覧ダイアログ。0 で既定 (原本)。放送中チャンネルと変換版は選択可否が異なる | `tui/app.py:1136-1168` (action_choose_resource)、`tui/screens.py:243-286` (ResourceScreen)、既定選択 `tui/display.py:175-190` | `Recording.resources`、`Resource.quality_label`、`Resource.is_original_quality`、`Resource.protocol_info.is_dtcp` | 録画詳細の画質選択 (注意文「他の版は画質が下がる場合がある」を流用) | 認証: 不要 (ただし移動時は DTCP) |
| 複数選択 | `Space` (選択/解除)、`a` (表示中の移動可能なものを一括。放送・保護・原本なし・絞り込み外は除外) | `tui/app.py:1024-1054` (action_toggle_selection)、`:1056-1066` (_select)、`:1105-1134` (action_select_all)、Enter も選択 `:865-866` | `Recording`、`is_broadcast`、`is_protected` (`operations.py`)、`default_move_resource` (`tui/display.py:175`) | 録画一覧のチェックボックス + 一括操作 | 認証: 不要 |
| 選択の除外理由の警告 | 「Live channels cannot be moved.」(放送)、保護中の録画 (「Release the protection on the recorder…」)、「no original-quality resource」 | `tui/app.py:1035-1049` | `is_broadcast` (`operations.py:132-144`)、`is_protected` (`operations.py:147-158`、`writeStatus == PROTECTED`) | 選択不可の理由をツールチップ表示 | 機器: 保護は機器側で解除が必要 |
| 別機器の選択を置換 | 別機器の選択がある状態で新たに選ぶと「Replace the selection?」(Deselect them / Back) | `tui/app.py:1068-1103` (_clear_other_device) | — | 「別の機器の選択を解除しますか」確認 | 認証: 不要。移動は 1 機器ずつ |
| 移動の開始 | `m` (選択なしならカーソル行を移動対象)。認証情報が読めなければ「Credentials required」で停止 | `tui/app.py:1225-1271` (action_move)、`:1241-1252` (認証確認)、`:1273-1282` (_credentials_hint) | `DeviceStore.load_credentials()` (`store.py:63-86`) | 移動ボタン + 認証未設定の案内 | 認証: 必要 (移動時のみ。閲覧・選択は不要) |
| 移動の確認画面 | 対象一覧 (タイトル / 画質 / サイズ / 残コピー / 警告 / 保存名)、警告凡例、除外理由、保存先の編集 (`~` 展開)、「Move N recordings」ボタン (0 件で無効) | `tui/app.py:1254-1271` (未検証プロファイルの注意 `:1254-1262`)、`:1304-1397` (_confirm_entries)、`tui/screens.py:115-241` (ConfirmMoveScreen)、`tui/screens.py:22-36` (ConfirmEntry)、`:36-54` (_expand_directory) | `recording_output_path` (`operations.py:211`)、`existing_move_outputs` (`operations.py:117`) | 移動確認モーダル (コピー消費・録画削除の警告を必ず表示) | 認証: 必要 (確認画面表示前に読み込み検査) |
| 確認画面の警告 | 「Final Move」(残 0、録画が削除される)、「Copies unknown」(残数不明)、「Not original」(原本でない)、「Original unconfirmed」(原本か不明)、「Converted」(変換版は実機未検証) | `tui/app.py:1334-1371` | `ProtectionValue`、`Resource.is_original_quality`、`Resource.is_converted` | 警告バッジ (CLI の `move` と同じ文言規則) | 機器: 残数は機器の応答依存 |
| 確認画面の除外理由 | no resource / protected / 前回の移動が再開待ち or 確認待ち / 既に待機中 / 同じ保存先 / 保存先に既存ファイル (`existing_move_outputs`) | `tui/app.py:1372-1385` | `existing_move_outputs` (`operations.py:117-129`) | 除外行の理由表示 | — |
| 移動キュー (直列実行) | 確定した録画は待機キューに入り 1 件ずつ実行。キューは行がある時だけ表示 (高さ 9) | `tui/app.py:1399-1427` (_enqueue)、`:1429-1434` (_start_queue)、`:1484-1508` (_run_queue)、`:1856-1901` (_refresh_queue)、`:70`、`tui/state.py:29-75` (状態ラベル) | `DTCPClient.move(...)` / `run_move`、`TransferEvent` (`events.py:180-201`) | 転送ジョブ画面 (P7 の永続ジョブ、直列・1 機器 1 本) | 認証: 必要 |
| 進捗表示 | 進捗 (受信済み / 書き込み済み / 割合、HTTP 総量を基準) | `tui/state.py:228-246` (progress_text)、`tui/state.py:143-188` (apply)、`tui/app.py:1856-1901` | `TransferStarted` / `TransferProgressed` / `TransferReceived` / `SinkPersisted` | 進捗バー (HTTP バイトと書き込みバイトを区別) | — |
| キュー中の状態遷移 | 認証 → 受信 → 保存 → 最終化 → 完了 (状態は `STATUS_LABELS`) | `tui/state.py:53-75`、`:132-141` (start) | `MoveFinalizeRequested` 等 | 同左 | — |
| 中断 Move の検出 | 起動時と完了後に保存先の `*.pydtcpip-resume.json` を走査し「Resume required」として積む | `tui/app.py:1436-1471` (_scan_resume_states)、`:402-410` (outputs_requiring_resume)、再開情報の接尾辞 `:65` | `load_resume_state`、`load_resume_sidecar` (`operations.py:77-115`) | 「未完了の移動」一覧 | 認証: 再開時に必要 |
| 中断 Move の再開 | キューの R 行で Enter → 待機に戻して再実行 (受信し直さず最終化のみ) | `tui/app.py:1474-1481` (_queue_selected)、`:1552-1575` (_transfer の再開分岐) | `run_resume` (`operations.py:317-367`)、`DTCPClient.resume_move` (`client.py:331`) | 再開ボタン | 認証: 必要 (機器が切断後も受理できる期間に限る) |
| 移動失敗時の判断 (再開) | 「Resume now / Continue with the next recording / Stop the queue」 | `tui/app.py:1615-1628` (resume_required の選択肢) | — | 失敗時ダイアログ | 機器: 受信データは保存済み |
| 移動失敗時の判断 (最終化拒否) | 「may_be_committed」に応じて文言分岐。Continue / Stop | `tui/app.py:1629-1638` | `MoveCommitmentRejectedError` (`errors.py:56`) | 同左 | — |
| 移動失敗時の判断 (移動拒否 → ストリーム保存) | 機器が移動 (ダビング) を拒否した録画は「Save in original quality」(ストリーム保存。コピー数は変わらない)、Skip、Stop。同一機器の以後の拒否も同じキューで同様に扱うチェック | `tui/app.py:1639-1661`、`:1672-1687` (stream 実行)、`tui/screens.py:56-113` (ChoiceScreen) | `MoveInitiationRejectedError` (`errors.py:52`)、`save_stream` (`operations.py:369-423`)、`DTCPClient.stream` (`client.py:121`) | 「ストリーム保存」の選択肢 (原本画質に限る) | 認証: 必要。`is_original_quality is True` のみ提示 |
| その他の失敗 | 「Continue with the next recording / Stop the queue」。文言は「移動要求前ならコピーは消費されていない」「最終化要求後なら消費の可能性」 | `tui/app.py:1662-1671` | — | 同左 | — |
| 移動の取消 | `c`。最終化 (FINALIZE) 要求前のみ可。確認ダイアログ (Cancel the transfer / Keep transferring)。ストリーム保存の取消は録画に影響しない | `tui/app.py:1715-1751` (action_cancel_transfer)、取消不可の通知 `:1722-1724`、`:1730-1732` | `MoveTransaction.cancel` (`dtcp/move.py`、受信中のみ)、`asyncio` タスクの `cancel()` | 転送キャンセル (最終化後は非表示 or 無効) | 認証: 不要 (取消の応答は機器による) |
| 終了 (q / Ctrl+C) | 転送中なら「Quit while transferring?」。最終化中は完了まで待機し終了 (通知)。最終化前なら取消して終了 | `tui/app.py:1753-1796` (action_quit)、`:1760-1762` (最終化中の待機)、`tui/app.py:220-229` (TransferRunner.settle) | `asyncio.wait` | 終了時の確認と待機表示 | — |
| 終了時の後始末 | 完了しなかった移動が残れば「`pydtcpip resume <output>` で再開」を案内 | `pydtcpip/__main__.py:1036-1046`、`tui/app.py:402-410` | — | 起動時の再開通知 | — |
| コピー残数の再確認 | 移動完了後、キューが空になってから 10 秒間隔・最大 12 回 (約 2 分) で残数を再取得。変化すると「before -> after」、消えると「Not found on source」 | `tui/app.py:68-70` (定数)、`:1798-1854` (_requery_copy_counts)、`:1284-1302` (_is_count_stale) | `query_copy_count` (`operations.py:425-451`) | 完了後のコピー数の更新表示 (機器ごとに更新遅延あり) | 認証: 不要 (メタデータ取得) |
| 移動後の一覧キャッシュ破棄 | 移動したフォルダのキャッシュを捨てて再取得 | `tui/app.py:1851-1853` | — | 同左 | — |
| ログパネル | `l` で表示/非表示。ライブラリのログ (INFO 以上) を表示 | `tui/app.py:232-241` (_LogHandler)、`:412-421` (write_log)、`:1903-1907` (action_toggle_log)、バインド `:287` | `logging` | 管理ログの閲覧 | — |
| ステータス行 | 選択数と推定合計サイズ、保存先、並び順、転送状態 (待機件数) | `tui/app.py:1197-1221` (_update_status) | `display.format_bytes` など | 転送ステータス表示 | — |
| 保存先ディレクトリ | 起動引数 `tui [OUTPUT_DIR]` (既定はカレント)、確認画面で変更可 (保存先が存在しないとエラー) | `pydtcpip/__main__.py:1013-1034`、`tui/screens.py:209-235` | `Path` | 保存先設定 | — |
| 検索の詳細設定 | `--interface` (ローカル IPv4)、`--search-port` (UDP 応答ポート、既定 57000、0 で OS 任せ) を TUI も共有 | `pydtcpip/__main__.py:716-738`、`tui/__init__.py:52`、`tui/app.py:456` (既定 1900 以外では listen を並走) | `DLNAClient.discover(port=...)` | 検索ポート設定 | — |
| 端末マウス | 座標をセル単位にする独自ドライバ (非 Windows)。ホイールでカーソル移動、ダブルクリックで Enter 相当 | `tui/driver.py:1-19`、`tui/app.py:142-181` (_CursorTable)、`:312-318` (driver 選択) | Textual `LinuxDriver` | (WebGUI では不要) | — |
| TUI に無い操作 | 録画の詳細 JSON 出力、直接 URL での移動・ストリーム、受信 (POST Move)、ダンプ、時刻範囲指定のストリーム | — (CLI のみ。C 節) | — | — | — |

補足:

- TUI の移動キューは「同一機器の移動を 1 件ずつ」。複数機器の同時移動は未対応 (`tui/app.py:1068-1070` のコメント)。
- 移動の対象は 1 機器の録画に限る。放送 (`videoBroadcast`) は移動不可 (`operations.py:132-144`)。
- 保存名は `recording_output_path()` (`operations.py:211-228`) が「タイトル + 機器 UDN と録画 ID 由来の一意値」で作る。同名衝突は `existing_move_outputs` で除外。

---

## B. ライブラリ公開 API

表記: `async` = コルーチン。`raises` は関数内で明示的に送出するもの (下流の `DLNAError` 等の伝播は含む)。例外階層は `pydtcpip/errors.py`: `PyDTCPIPError(Exception)` → `DLNAError` (`UnsupportedActionError`、`ClientNotAllowedError`)、`DTCPError` (`MoveInitiationRejectedError`、`MoveCommitmentRejectedError`)。`OSError` / `TimeoutError` は素通し。

### B-1. DLNA / 閲覧 (`pydtcpip/dlna/client.py`)

| 対象 | シグネチャ (要点) | async | 戻り値 | 例外 | 備考 |
| --- | --- | --- | --- | --- | --- |
| `DLNAClient` | `__init__(*, timeout=10.0, http_session=None)` (`:452`) | — | — | — | `async with` 対応 (`:466-475`)。`close()` (`:477`) |
| `DLNAClient.discover` | `(*, timeout=3.0, interface=None, port=0, include_announcements=True)` (`:497`) | async | `list[MediaServer]` | `OSError`、`PyDTCPIPError` 系 | SSDP 検索後に機器記述を取得。`port=0` は OS 任せ |
| `DLNAClient.listen_for_servers` | `(*, on_server: Callable[[MediaServer], None], timeout, interface=None)` (`:549`) | async | `None` | — | 告知を受けた機器を到着順に `on_server` へ |
| `DLNAClient.get_server` | `(location: str)` (`:616`) | async | `MediaServer` | `DLNAError` | 機器記述 URL から作成 |
| `DLNAClient.http_session` | プロパティ (`:485`) | — | `aiohttp.ClientSession` | — | — |
| `MediaServer` | `__init__(description, *, http_session, timeout, manages_soap_connections=False)` (`:55`)。公開属性: `description: DeviceDescription`、`profile: Profile`、`extension: MetadataExtension` (単数形) | — | — | — | 通常は `DLNAClient` 経由で得る |
| `MediaServer.content_directory` | プロパティ (`:85`) | — | `ServiceInfo` | `DLNAError` | 録画一覧の ContentDirectory |
| `MediaServer.browse` | `(object_id='0', *, start=0, count=0)` (`:93`) | async | `BrowseResult` | `DLNAError`、`OSError`、`TimeoutError` | `count=0` は機器の上限 |
| `MediaServer.browse_all` | `(object_id='0')` (`:119`) | async | `list[Container \| Recording]` | 同上 | 内部で 100 件ずつ。件数が減る機器に対応 |
| `MediaServer.browse_metadata` | `(object_id)` (`:361`) | async | `BrowseResult` | 同上 | BrowseMetadata 応答 |
| `MediaServer.get_metadata` | `(object_id)` (`:140`) | async | `Container \| Recording` | `DLNAError` | 1 件取得 |
| `MediaServer.iter_recordings` | `(object_id=None)` (`:156`) | async generator | `AsyncIterator[Recording]` | `DLNAError` | 再帰的に video item を列挙。参照情報と機器メタデータを保持 |
| `MediaServer.get_chapters` | `(recording)` (`:186`) | async | `ChapterList` | `DLNAError` | 機器 extension 経由。明示的に呼ぶ必要あり |
| `MediaServer.collect_metadata` | `(recording, *, additional=True)` (`:199`) | async | `RecordingMetadata` | 例外を握り `MetadataQuery` に記録 | 録画を消費する前に保存する用途。`additional=False` は追加問い合わせなし |
| `MediaServer.fetch_metadata` | `(url: str)` (`:253`) | async | `MetadataResponse` | `DLNAError` | 任意の付随 URL 取得 |
| `MediaServer.get_service_description` | `(service: ServiceInfo, *, refresh=False)` (`:285`) | async | `ServiceDescription` | `DLNAError` | SCPD (アクション一覧)。成功結果は接続内でキャッシュ |
| `MediaServer.call_action` | `(service, action, arguments: dict[str,str], *, extra_headers=None)` (`:314`) | async | `SOAPResult` (`arguments`, `raw_xml`) | `DLNAError` | 任意 UPnP アクション。機器ごとの明示的選択 |
| `MediaServer.interpret_http_error` | `(error: DLNAError, url)` (`:386`) | sync | `DLNAError` | — | 機器固有の HTTP エラー解釈 (nasne 403、Panasonic 720) |
| `BrowseResult` | pydantic。`objects: tuple[Container \| Recording, ...]`、`number_returned`、`total_matches`、`update_id: int \| None`、`raw_didl: str` (`:37-46`) | — | — | — | — |

### B-2. DTCP-IP (`pydtcpip/client.py`、`pydtcpip/dtcp/crypto.py`)

| 対象 | シグネチャ (要点) | async | 戻り値 | 例外 | 備考 |
| --- | --- | --- | --- | --- | --- |
| `DTCPClient` | `__init__(credentials: DeviceCredentials, *, srm=None, on_srm_update=None, timeout=30.0, http_session=None)` (`client.py:55`) | — | — | — | 認証情報とSRMを保持する状態つきクライアント。`async with` 対応 (`:85-94`)、`close()` (`:96`) |
| `DTCPClient.probe` | `(target: Resource \| str, *, time_range=None)` (`:103`) | async | `MediaInfo` | `DLNAError` 系、`DTCPError` | HEAD で転送情報を取得 |
| `DTCPClient.stream` | `(target, on_data: DataCallback, *, time_range=None, on_event=None)` (`:121`) | async | `int` (受信バイト数) | `DTCPError` | 認証して復号データを `on_data` に順番に渡す。`on_data` は await されバックプレッシャーになる |
| `DTCPClient.move` | `(target, sink: Sink, *, on_resume_state=None, on_event=None, reconnect_without_authentication=False, finalize_delay=0.0)` (`:208`) | async | `int` (書き込みバイト数) | `DTCPError`、`MoveInitiationRejectedError`、`MoveCommitmentRejectedError`、`DLNAError` | GET Move。消費される 1 コピー。FINALIZE 前に失敗すると `sink.discard()` |
| `DTCPClient.resume_move` | `(resume_state: MoveResumeState, sink: Sink \| None, *, on_resume_state=None, on_event=None, reconnect_without_authentication=None)` (`:331`) | async | `int` | `DTCPError` | 受信済みデータの最終化のみ。`sink=None` は完了通知の再送のみ |
| `DeviceCredentials` | pydantic `BaseModel` (frozen)。`certificate: bytes` (88 バイト)、`private_key: bytes` (20 バイト、`repr=False`) (`dtcp/crypto.py:104-136`) | — | — | 構築時に検証: `DTCPError` (証明書)、`ValueError` → `ValidationError` (鍵長・不一致) | `max_srm_generation` プロパティ (`:138`)。内容の検証は構築時に行う |
| `verify_certificate` | `(certificate: bytes) -> VerifyingKey` (`dtcp/crypto.py:69`) | sync | 機器公開鍵 | `DTCPError` | 88 バイト・種別・世代を確認し DTLA 署名を検証 |
| `verify_authority_signature` | `(data, signature)` (`dtcp/crypto.py:49`) | sync | `None` | `DTCPError` | DTLA 公開鍵 (2 個) のいずれかで検証 |
| `device_id_of` | `(certificate) -> int` (`dtcp/crypto.py:90`) | sync | 5 バイトの機器 ID | — | SRM 失効判定用 |
| `derive_content_key` | `(exchange_key, encryption_mode, nonce)` (`dtcp/crypto.py:145`) | sync | `(key, iv)` | — | 内部寄り。通常は直接使わない |

`DTCPClient` の戻り値・イベントは `on_event` (`events.py:207-220` の `dispatch_event`) で配られる。`on_event` は同期でも非同期でもよい。

### B-3. 受信 (`pydtcpip/receiver.py`)

| 対象 | シグネチャ (要点) | async | 戻り値 | 例外 | 備考 |
| --- | --- | --- | --- | --- | --- |
| `DubbingReceiver` | `__init__(credentials, sink_factory: SinkFactory, *, interface='0.0.0.0', allowed_sources=None, port=57000, name='pydtcpip', udn=None, srm=None, on_srm_update=None, on_resume_state=None, on_event=None, timeout=60.0)` (`receiver.py:107`) | — | — | — | `sink_factory(recording) -> Sink \| Awaitable[Sink]` (型 `receiver.py:74`) |
| `DubbingReceiver.start` | `()` (`:168`) | async | `None` | `OSError` | HTTP 待受を開始し宛先として広告 |
| `DubbingReceiver.stop` | `()` (`:210`) | async | `None` | — | 広告を取り下げ、進行中の転送を待ってから停止 |
| `DubbingReceiver.base_url` | プロパティ (`:163`) | — | `str` | — | 待受 URL (ワイルドカードは広告不可) |

### B-4. 保存・状態 (`pydtcpip/sinks.py`、`pydtcpip/store.py`、`pydtcpip/operations.py`)

| 対象 | シグネチャ (要点) | async | 戻り値 | 例外 | 備考 |
| --- | --- | --- | --- | --- | --- |
| `Sink` (Protocol) | `write(chunk: bytes)`、`persist()`、`commit()`、`discard()` (`sinks.py:9-30`) | 全て async | `None` | — | `persist` は書いたデータを永続化するまで戻らない。`commit` は保存を確定 (完了後に利用可能) |
| `FileSink` | `__init__(path: Path)` (`:39`)。`resume(cls, path)` (`:54`) | `write` / `persist` / `commit` / `discard` は async | `commit` は `None` | `FileExistsError` (`write`)、`OSError` (`commit`)、`FileNotFoundError` (`resume`) | 一時ファイル `.<name>.part` に書き、`commit` で上書きせず移動 (`:48`、`:103-128`) |
| `DeviceStore` | `__init__(data_dir: Path \| None = None)` (`store.py:46`)。属性 `data_dir` | sync | — | — | 既定: macOS/Windows は `typer.get_app_dir('pydtcpip')`、Linux は `$XDG_DATA_HOME/pydtcpip` (`:46-61`) |
| `DeviceStore.load_credentials` | `(path: Path \| None = None) -> DeviceCredentials` (`store.py:63`) | sync | 検証済み認証情報 | `FileNotFoundError`、`ValueError`、検証例外 | 環境変数が dotenv より優先 (`:20-37`) |
| `DeviceStore.load_srm` | `() -> SRM \| None` (`store.py:88`) | sync | `SRM` または `None` | — | 検証失敗は警告して `None` (version 0 で認証) |
| `DeviceStore.save_srm` | `(srm: SRM)` (`store.py:105`) | sync | `None` | `OSError` | `on_srm_update` へそのまま渡せる。原子的置換 |
| `run_move` | `(client, target, output, *, media_server=None, sidecar=None, on_event=None) -> int` (`operations.py:269`) | async | 書き込みバイト数 | `DTCPError` 系、`media_server.interpret_http_error` 経由 | 再開情報を FINALIZE 前に保存 |
| `run_resume` | `(client, output, resume_state, *, sidecar=None, on_event=None) -> int` (`operations.py:317`) | async | 書き込みバイト数 | `DTCPError` 系 | 再受信せず最終化 |
| `save_stream` | `(client, target: Resource, output, *, sidecar, on_event) -> int` (`operations.py:369`) | async | 書き込みバイト数 | `DTCPError` | ストリームとして保存。コピー数を消費しない (録画は残る) |
| `query_copy_count` | `(media_server, recording, resource_url: str \| None) -> ProtectionValue[int] \| None` (`operations.py:425`) | async | 残数 (`None` はフォルダ化) | `DLNAError` (削除済みを含む) | 1 回だけ問い合わせ |
| `collect_move_metadata` | `(media_server, recording, output) -> tuple[RecordingMetadata, MetadataSidecar]` (`operations.py:230`) | async | メタデータと保存用 sidecar | — | 録画を消費する前に sidecar を保存 |
| `select_resource` | `(recording, *, for_move=False, resource_index=None) -> Resource` (`operations.py:161`) | sync | `Resource` | `ResourceSelectionError` | 既定は原本。Move は Move 専用エンドポイントを優先 |
| `resume_state_path` | `(output) -> Path` (`operations.py:48`) | sync | `<output>.pydtcpip-resume.json` | — | — |
| `load_resume_state` | `(output) -> MoveResumeState` (`operations.py:77`) | sync | `MoveResumeState` | 読めなければ例外 | 秘密を含む。内容を表示・記録しない |
| `load_resume_sidecar` | `(output) -> MetadataSidecar \| None` (`operations.py:95`) | sync | sidecar または `None` | — | 失敗しても再開を妨げない |
| `is_broadcast` / `is_protected` | `(recording) -> bool` (`operations.py:132`, `:147`) | sync | `bool` | — | 放送 item / `writeStatus == PROTECTED` |
| `existing_move_outputs` | `(output) -> list[Path]` (`operations.py:117`) | sync | 既存ファイル一覧 | — | 上書き衝突の確認 |
| `recording_output_path` | `(directory, device_udn, recording) -> Path` (`operations.py:211`) | sync | 保存先 | — | タイトルを安全なファイル名に |

### B-5. データモデル (`pydtcpip/models.py`)

| 対象 | 要点 | 戻り値・型 |
| --- | --- | --- |
| `ProtectionValue[T]` (`:24-36`) | `status: AcquisitionStatus` (`known` / `not_observed` / `omitted` / `unsupported`)、`value: T \| None`、`source` (`metadata` / `protocol_info` / `http_header` / `pcp_header`)、`observed_at`。省略を 0 にしない | pydantic frozen |
| `ReportedCopyCount` (`:38-76`) | 機器の生のコピー欄。`includes_final_move` を持ち、`remaining_copies` プロパティで「最終 Move を除いた残数」に正規化 (`:56-76`)。`includes_final_move is None` や無制限値は `unsupported` | pydantic |
| `Recording` (`:484-564`) | `id`, `reference_id`, `title`, `upnp_class`, `date`, `duration`, `write_status`, `resources`, `protection`, `raw_xml` 等。プロパティ `original_resource` (`:521`)、`original_move_resource` (`:533`)、`copy_count_for(resource)` (`:543`) | — |
| `Resource` (`:235-416`) | `url`、`protocol_info: ProtocolInfo`、`attributes`、`conversion`、`variant`、`recording_mode`、`frame_rate`。プロパティ: `is_converted` (`:251`)、`is_original_quality` (`:259`)、`duration` / `resolution` / `video_codec` / `quality_label` / `bitrate` / `audio_channels` 他、`size` (`:400`)、`cleartext_size` (`:409`) | — |
| `ProtocolInfo.is_dtcp` | プロパティ (`:200`) | `bool` |
| `RecordingProtection` (`:452-469`) | `remaining_copy_count: ProtectionValue[int]`、`reported_copy_counts`、`is_move_supported`、`is_transaction_move_supported` | — |
| `ChapterList` / `Chapter` (`:99-122`) | `status`、`chapters` (`position_ms`、`source_position`、`is_estimated`)、`sources`、`raw_responses`、`observed_at`。推定と機器値を区別 | pydantic |
| `TimeRange` (`:148-183`) | `start_ms`、`end_ms`。`to_header()` で `TimeSeekRange.dlna.org` を作る | — |
| `MediaInfo` (`:587-604`) | HEAD 結果 (`host`, `port` 等) | pydantic |
| `RecordingMetadata` (`:566-586`) | 保存用アーカイブ。`device_declarations`、`chapters`、`queries`、`responses`、`transfer_events` | pydantic |
| `MoveResumeState` (`:606-625`) | 再開用。`host`、`port`、`exchange_key`、`exchange_key_label`、`nonce`、`state` (`finalizing` / `finalized`)、`written_bytes`、`reconnect_without_authentication` | 秘密を含む |

### B-6. イベント (`pydtcpip/events.py`)

`TransferEvent` は `type` で判別する pydantic 判別共用体 (`events.py:180-201`)。`model_dump_json()` で JSON 化できる。各イベントは `transfer_id` を持つ (`:23-28`)。

- 認証・検証: `MediaInfoReceived`、`AuthenticationStarted`、`PeerCertificateVerified`、`SRMReceived`、`SRMSent`、`ProximityCheckResponded`、`AuthenticationCompleted`
- 転送: `TransferStarted` (`total_http_bytes`、`total_content_bytes`)、`TransferProtectionObserved`、`TransferProgressed` (`http_bytes`、`content_bytes`、`written_bytes`)、`TransferReceived`、`SinkPersisted` (`written_bytes`)
- 移動: `MoveFinalizeRequested`、`MoveFinalized`、`MoveCompleted`、`MoveCancelRequested`、`MoveCancelled`、`MoveResumeRequired` (`state`)、`MoveFinalizeRejected` (`may_be_committed`)

---

## C. CLI にあって TUI に無い機能

CLI は `pydtcpip/__main__.py` の typer コマンド (`app`、`:85`)。全コマンド共通のグローバルオプション: `--data-dir`、`--interface`、`--search-port` (既定 57000、`:716-738`)。

| CLI コマンド | 行 | 内容 | TUI の対応 |
| --- | --- | --- | --- |
| `discover [--timeout]` | `:741` | 機器を表形式で列挙 (Name / Manufacturer / Model / Profile / 記述 URL)。見つからない場合は終了コード 1 (`:754-755`) | TUI は自動検索で同等 (表形式の出力は無い) |
| `info [--server] [--id] [--additional/--basic] [--json] [-v]` | `:776` | 録画の情報表示。`--additional` で章・詳細を問い合わせ (既定 true)。`--json` は完全メタデータを標準出力へ | TUI の詳細ペインに相当。`--json` と `--basic` は TUI に無い (TUI は常に追加情報を取得) |
| `move OUTPUT [--url] [--server] [--id] [--resource N] [--yes] [-c] [-v]` | `:811` | GET Move。確認 (既定) → メタデータ保存 → 受信 → 最終化 → コピー数の再確認 (最大約 2 分)。`--yes` と非端末 stdin で確認省略 | TUI の `m`。`--url` (直接指定) と `--yes` は TUI に無い |
| `resume OUTPUT [-c] [-v]` | `:975` | 最終化の再開 (受信し直さない) | TUI の再開操作 (R 行の Enter、起動時スキャン) |
| `stream [URL] [--server] [--id] [--resource N] [--start-ms] [--end-ms] [-c] [-v]` | `:1050` | 復号した映像を標準出力へ。`--start-ms` / `--end-ms` で範囲指定。`BrokenPipeError` は正常終了扱い (`:1106-1112`) | TUI に無い (移動拒否時のストリーム保存 `save_stream` のみ)。直接 URL 指定も TUI に無い |
| `receive DIRECTORY [--interface] [--source (繰り返し可)] [--port 57000] [--name pydtcpip]` | `:1128` | 宛先 (NAS 風) として待受し、機器から送られた録画を保存。`--source` で送信元 IPv4 を制限 | TUI に無い |
| `dump OUTPUT_DIR [--max-recordings 5] [--mask-private]` | `:1240` | 機器応答 (機器記述、SCPD、一覧、HEAD 応答) を保存。認証情報不要・コピーを消費しない。`--mask-private` で識別子を置換 | TUI に無い |
| `tui [OUTPUT_DIR]` | `:1013` | TUI 起動 | — |

CLI 共通の挙動:

- 進捗と警告は stderr (Rich)、録画データ (`stream`) は stdout (`console` は `stderr=True`、`:90`)。`info --json` は stdout に JSON。
- 失敗は `PyDTCPIPError` / `OSError` を赤字で表示し終了コード 1 (`_execute`、`:693-712`)。再開情報がある場合は `pydtcpip resume` を案内。
- `move` の確認プロンプトは `Confirm.ask(... default=False)` (`:895-900`)。
- `--credentials` (`-c`) で認証情報ファイルを指定可 (TUI は既定の `data_dir/credentials.env` と環境変数のみ、`store.py:63-86`)。
- `--verbose` (`-v`) は詳細な通信ログを表示 (`_setup_logging`、`:144-157`)。

---

## D. メーカー別プロファイル (`pydtcpip/dlna/profiles/`、`extensions/`)

プロファイルは木構造。ルートは `generic` (標準 DLNA)。深い一致を採用し、同じ深さで複数一致した場合はテストで失敗させる設計 (`profiles/__init__.py:53-72`、`AGENTS.md` Device compatibility)。登録は `profiles/__init__.py:37-53` の `PROFILES` (15 件)。`is_unverified` は実機検証の不足を示し、TUI で「(unverified)」表示・移動前の注意 (`tui/app.py:1254-1262`) に使われる。

| プロファイル (`name`) | 親 | 一致条件 (要点) | 未検証 | このプロファイルが変えること (1 行) |
| --- | --- | --- | --- | --- |
| `generic` (`generic.py`) | (根) | 他に一致しない機器 | — | 標準 DLNA のみ。残コピー数は `unsupported`、HTTP エラーは解釈しない、一覧と詳細の情報を同じ扱い |
| `toshiba` (`toshiba.py`) | generic | 製造元が TOSHIBA / TVS REGZA | — | `regza:copycount` (名前空間の末尾 `/` の有無の両方) から残数を読み、表示値に合わせて 1 減らす。章は Toshiba 拡張の SOAP。`framerate` 属性を採用 |
| `toshiba_regza_tv` (`toshiba_regza_tv.py`) | toshiba | 製造元 REGZA、かつ model description に RECORDER を含まない | — | 一覧応答 (BrowseDirectChildren) にだけ放送の network_id / service_id が現れる機種向けに「一覧のみのメタデータ」を許可 (`has_listing_only_metadata=True`)。REGZA 43Z570L 向け |
| `nasne` (`nasne.py`) | generic | model が `nasne` / `buffalo-nasne` / `buffalo-nasne2` | — | `av:COGCount` を読んで残数に変換。画質 (`quality=dr/x3/mobile`) と `cp` (Move 専用) から版を判別。HTTP 403 は「この PC をクライアントとして許可する」案内に変換。拡張 `nasne` (タイトル一覧・サムネイル・章の推定)。認証後に切断する機種なので Move 最終化は新しい接続で再認証なしに行う (`move_reconnect_without_authentication`) |
| `sony_bdz` (`sony_bdz.py`) | generic | 製造元 SONY かつ model が `SONY-BDZ` / `BDZ-*` | ○ | `av:COGCount` を複製数の欄として登録 (残数の正規化は複製数欄の `includes_final_move` 経由)。章は Sony 形式。`SONY.COM_PN` / `DLNA.ORG_PN` で版を判別。拡張 `sony` (タイトル詳細・実開始時刻・保存先) |
| `sony_pctv` (`sony_pctv.py`) | generic | 製造元 SONY かつ model `PC TV Plus` (録画機 nasne ではない) | ○ | `av:COGCount` を登録。SOAP 接続の再利用を無効化 (機器が要求の `close` と無関係に切断するため) |
| `panasonic` (`panasonic.py`) | generic | 製造元 PANASONIC、かつ STB 型番 (`CATV DIGITAL STB` / C01AS3 / STW2000 / IS1050) ではない | ○ | リソース単位の `pxn:CopyCount` (`cf` / `-1` は無制限、有限値は最終 Move 込み)。変換版を `CI=1`・`EncContentURI`・HD/VGA 参照から判別。携帯版 (`DTV_MVP_PN`) を判別。`recMode` を画質名に。一覧のみにコピー数がある機種向けに親一覧の再取得 (`needs_listing_metadata`)。`720` は「保護録画の一覧を拒否」として説明。DMR-BRW1060 は最終化前に 5 秒待つ (`move_finalize_delay`) |
| `sharp` (`sharp.py`) | generic | 製造元 SHARP | ○ | `shp:ccnum` (`0xff` は無制限) を複製数欄に登録。章は Sharp 形式 |
| `recon` (`recon.py`) | generic | model が GV-NTX1 / GV-NTX2 / HVTR-BCTX3 / EX-BCTX2 | ○ | リソース単位の `allowedUse` (`-1` は無制限) を複製数に。拡張 `shared_tags` (章タグ) |
| `recbox` (`recbox.py`) | generic | model に RECBOX、または I-O DATA かつ名前に RECBOX | ○ | `linkstation` と同じ複製数・章の欄。録画機の情報を保持する保存先機器 (録画機からの転送を受ける側の特徴) |
| `linkstation` (`linkstation.py`) | generic | model に LINKSTATION、または BUFFALO かつ名前に LINKSTATION / `[LS4` (nasne を除く) | ○ | `COGCount` / `copycount` / `ccnum` / リソースの `pxn:CopyCount` を複製数欄に。章 (Sony / Sharp / Panasonic 形式) |
| `stb` (`stb.py`) | generic | 既知の STB 型番群 (STREAMCRUISER SMART TV、STW2000、IS1050、AM900 (三菱)、TT01 (Huawei)、TT02 (Sumitomo)、KS-6100 (Kaon)、SKYPERFECT TV!、SPTVHD、XA401 (KDDI)、HUMAX、BDV (Pioneer)、CATV DIGITAL STB (Panasonic) 等) | ○ | リソースの `allowedUse` と `pxn:CopyCount` を複製数欄に。拡張 `shared_tags`。以下の子が録画の置き場所 (`recording_roots`) を変える |
| `stb_am900` (`stb_am900.py`) | stb | model `AM900` | ○ | 録画コンテナのルートを `0-0-0-0` に限定 |
| `stb_hikaritv` (`stb_hikaritv.py`) | stb | STREAMCRUISER SMART TV / TT01 / TT02 / KS-6100 | ○ | 録画コンテナのルートを `0/video/rec/all` に |
| `stb_stw2000` (`stb_stw2000.py`) | stb | model `STW2000` | ○ | 録画コンテナのルートを `0/rec/all` に |

拡張 (`pydtcpip/dlna/extensions/`): `create_extension()` (`extensions/__init__.py:23-36`) がプロファイルの `extension` 名で選ぶ。`nasne` → `NasneExtension`、`sony` → `SonyExtension`、`toshiba` → `ToshibaExtension`、`shared_tags` → `SharedTagsExtension`。いずれも `MediaServer` の接続を共有する。未指定は基底 `MetadataExtension` (追加問い合わせなし)。

- `base.py:12-65`: 基底 (`get_details` は「未対応」、`get_chapters` は章の参照がある場合のみ)。
- `xml_chapters.py`: 章 XML の解析 (`parse_chapters`、`:18`)、SOAP 章取得 (`SOAPChapterExtension`、`:87`)、Toshiba (`:126`)、Shared tags (`:164`)。
- `nasne.py`: タイトル一覧 (`get_title_list`、`:108`)、章 (`:154`)、サムネイル (`:211`)。
- `sony.py`: `X_PvrControl` / `X_ScheduledRecording` のアクション選択 (`_find_action`、`:60`)、詳細 (`:79`)、タイトル一覧 (`:229`)、タイトル詳細 (`:260`)、タイトル情報 (`:275`)、保存先情報 (`:289`)。

---

## E. DTCP-IP 認証情報 (機器証明書・秘密鍵)

### E-1. 入力形式

- 保存場所: 既定は `data_dir/credentials.env` (`store.py:63-86`)。`data_dir` は `DeviceStore(data_dir)` (`store.py:46`)、CLI の `--data-dir`、既定は macOS/Windows で `typer.get_app_dir('pydtcpip')`、Linux で `$XDG_DATA_HOME/pydtcpip`。CLI は `--credentials` / `-c` でファイル指定可 (`__main__.py:97-104`)。
- 形式: dotenv。キーは `PYDTCPIP_CERTIFICATE` と `PYDTCPIP_PRIVATE_KEY` (`store.py:20-37`、`env_prefix='PYDTCPIP_'`)。値は **16 進文字列** で `bytes.fromhex()` される (`store.py:81-84`)。
- 長さ: 証明書は 88 バイト (16 進 176 文字)、秘密鍵は 20 バイト (16 進 40 文字) (`dtcp/crypto.py:81`、`:127`)。
- 環境変数 `PYDTCPIP_CERTIFICATE` / `PYDTCPIP_PRIVATE_KEY` は dotenv より優先 (`store.py:20-37`)。
- `DeviceCredentials` は `bytes` を受け取る。保管方法は呼び出し側に委ねられる (`crypto.py:104-115`、`AGENTS.md` Credentials and API)。

### E-2. 読み込み箇所

- `DeviceStore.load_credentials()` (`pydtcpip/store.py:63`) → `DeviceCredentials(certificate=..., private_key=...)`。
- 利用箇所: CLI の `_load_credentials()` (`__main__.py:159-174`) と `move` / `stream` / `resume` / `receive` (`__main__.py:835`、`:1067`、`:983`、`:1147`)。`info` / `discover` / `dump` は読まない。
- TUI は起動時には読まず、`m` (移動) の前に検査 (`tui/app.py:1241-1252`)、実際の `DTCPClient` は `TransferRunner.client()` で初回に作る (`tui/app.py:205-218`)。

### E-3. 検証方法 (ネットワーク不要・秘密を表示しない)

1. `DeviceCredentials` の構築時に自動検証する (`crypto.py:116-136`):
   - 証明書: 88 バイト、先頭が種別 1、世代ビットが 1 以下 (`:81`)、先頭 48 バイトに対する署名を DTLA 公開鍵 (2 個、`:32-35`) のいずれかで検証 (`:49-66`)、`[8:48]` を機器公開鍵として読む (`:85`)。
   - 秘密鍵: 20 バイト (`:127`)、その鍵から導いた公開鍵が証明書の公開鍵と一致 (`:134-135`)。
2. 手順 (値は表示しない): Python 3.13 の環境で `DeviceStore().load_credentials()` を呼ぶ。例外が出なければ検証成功。`FileNotFoundError` (ファイル無し)、`ValueError` (未設定・鍵不一致)、`DTCPError` (証明書の不正・署名不一致) を区別できる。
3. テストでは DTLA 公開鍵を試験用の権限鍵に差し替える (`tests/conftest.py:16-23` の `authority` フィクスチャ、`tests/fakes.py:109` の `FakeAuthority`)。実機の証明書をテストに使わない。
4. 未検証: 本調査では実機の認証情報を使っていない。実際の DTCP-IP 認証 (AKE) の成否は実機でのみ確認できる。

### E-4. 保護コンテンツの送信 (Source) 機能

- **無い。** 受信側 (Sink) 専用。`dtcp/ake.py:1` が「Perform DTCP-IP Full Authentication over TCP as a sink」と明記し、`AGENTS.md` (Purpose and scope) は「DTCP Source for playback distribution」を実装しないと明記している。
- テストの `FakeSourceAKE` (`tests/fakes.py:194`) はテスト専用の模擬 Source で、製品コードには含まれない。
- 受信用の `DubbingReceiver` (`receiver.py`) は「宛先」であり、録画機から送られる POST Move を受けるもの。配信側にはならない。

### E-5. 秘密の扱い

- `DeviceCredentials.private_key` は `repr=False` (`crypto.py:114`)。`AGENTS.md` の規定により、秘密鍵・交換鍵・再開情報の秘密をログ・イベント・例外文へ出さない。
- SRM (`srm.bin`) は `data_dir` に 0600 で保存し、署名を検証してから使う (`store.py:88-111`)。SRM は同梱しない。

---

## F. Move / コピー回数 (ProtectionValue) / 完了処理の流れ

### F-1. コピー回数の意味

- `ProtectionValue[int]` の `value` は **最終 Move を除いた残数** に正規化する (`models.py:56-76`、`ReportedCopyCount.remaining_copies`)。`includes_final_move=True` の欄は値 - 1 (0 は「未観測」として `unsupported`)。
- 残数 0 は「最後の Move のみ残る」で、移動すると録画が削除される (`tui/app.py:1338-1341`、`__main__.py:884-889`)。
- 機器別の欄: Toshiba `regza:copycount` (`profiles/toshiba.py`)、nasne / Sony `av:COGCount` (`profiles/nasne.py`)、Panasonic リソース単位 `pxn:CopyCount` (`profiles/panasonic.py`)、Sharp `shp:ccnum`、REC-ON `allowedUse`。値の意味は各プロファイルの `CopyCountField` を参照。
- 保持する情報: 値 / 状態 (`known` 等) / 出所 (`metadata`、`protocol_info`、`http_header`、`pcp_header`) / 観測時刻。省略値を 0 や非対応へ変換しない (`AGENTS.md`)。

### F-2. GET Move の流れ (`DTCPClient.move`、`client.py:208-329`)

1. HEAD で転送情報を取得 (`probe`、`client.py:243`)。`MediaInfoReceived` イベント。
2. 認証 (Move 用 AKE) で交換鍵を得る (`client.py:245-255`)。`MoveTransaction` を作る (`:259-275`)。
3. GET (`BLKMove.dtcp.com` に鍵ラベル) (`:279-283`)。HEAD と GET の認証先が一致しなければ中止 (`:287-288`)。
4. 長さ不明 (Content-Length も chunked も無く、メタデータの復号サイズも無い) は **FINALIZE 前に取り消す** (`:290-298`)。
5. 本体を受信し sink へ書く (`transfer.py:50` の `receive_move_body`)。`TransferProgressed` で HTTP / 復号 / 書き込みバイトを別々に報告。
6. `finish_move` (`transfer.py:110-168`):
   a. `sink.persist()` で全データを永続化 (`:143`) → `SinkPersisted`。
   b. `finalize_delay` 秒待つ (機器による; `:148-150`)。
   c. 再開情報を保存 (`:152`)。`before_finalize` (`:153`)。
   d. `transaction.finalize()` (FINALIZE、`:156`)。拒否されたら再開情報を消して例外 (`:157-160`)。
   e. 検証できた最終化応答の後に再開情報を更新 (`:161`)。
   f. `sink.commit()` (録画を利用可能にする、`:166`)。
   g. `transaction.complete()` (COMPLETE、`:167`)。拒否されても最終化が検証できていれば完了扱い (`move.py:239-243`)。
   h. 再開情報を削除 (`:168`)。
7. 例外時 `abort_move` (`transfer.py:171-200`):
   - 受信中 (`receiving`) → 取消要求 (`MoveCancelRequested`) → `sink.discard()`。最終化は要求していないので録画は消費されていない扱い。
   - 最終化中・最終化済み → 何もしない。`MoveResumeRequired` を出し、受信データと再開情報を残す。
   - 最終化拒否 (`rejected`) → `may_be_committed` を判定。不明な場合はデータを残す (`:192-200`)。

### F-3. 取消・キャンセルの規則

- 取消は受信中 (`MoveTransaction.cancel`、`move.py` の `receiving` のみ) に限る。FINALIZE 送信後は取消できない (TUI の `app.py:1722-1724`、`AGENTS.md` の「Distinguish a cancellation request from its acknowledgment」)。
- 取消の応答が無ければ結果不明として警告 (`transfer.py:184-187`)。取消要求の送信と受理確認を区別する (`events.py` の `MoveCancelRequested` / `MoveCancelled`、`tui/state.py:180-183`)。

### F-4. 再開 (`resume_move` / `run_resume`)

- 再開情報: `<出力名>.pydtcpip-resume.json` (`operations.py:48-59`)。所有者のみ読み書き (`write_private_file`、`operations.py:30-45`)。内容は秘密を含むため表示しない。
- 受信データ: `.<出力名>.part` (`sinks.py:48`)。`FileSink.resume()` で再開 (`sinks.py:54-68`)。
- sidecar (メタデータ): `<出力名の拡張子を .metadata.json に置換>` (`metadata.py:28`)。`.xml` も同様 (`metadata.py:30`)。
- 再開手順: CLI `pydtcpip resume <出力>` (`__main__.py:975-1009`)、TUI は起動時スキャン・キューの R 行 Enter (`tui/app.py:1436-1481`)。
- `reconnect_without_authentication` は機器ごとの既定 (nasne 系) を持つ (`dtcp/move.py`、`profiles/nasne.py`)。
- DBR-Z620 は FINALIZE 受理後に制御接続が切れると再開情報を即座に破棄する (`AGENTS.md`、Device compatibility)。その場合は再開不可。

### F-5. 再起動後の復旧に使える情報

| 情報 | 場所 | 用途 | 注意 |
| --- | --- | --- | --- |
| 受信データ | `.<出力名>.part` | 再受信せず最終化 | 削除しない |
| 再開情報 | `<出力名>.pydtcpip-resume.json` | `run_resume` / `resume` | 秘密を含む。権限 0600 |
| 完了済みの録画 | `<出力名>` | — | `commit` 後のみ存在 |
| メタデータ | `<出力名>.metadata.json` / `.xml` | 機器名・番組情報・コピー数の観測 | 録画を消費する前に保存される |
| 機器の残数 | `ProtectionValue` (録画一覧の再取得) | 完了後の確認 | 機器の更新に最大約 80 秒 (DBR-Z620) |
| 転送イベント | `MetadataSidecar` 内の `transfer_events` | 状況の追跡 | — |

- 録画機は、FINALIZE 後の最終化成否を後から照会できない場合がある。`may_be_committed` が true の状態を「完了」と見なさない (`tui/app.py:1629-1636`)。

### F-6. 受信 (POST Move、`DubbingReceiver`)

- 受信側の宛先作成時に既存の出力・`.part` があれば拒否 (`__main__.py:1168-1169`)。
- 再開情報は受信側の出力名から保存 (`__main__.py:1190-1192`)。
- 認証 → `100 Continue` → 受信 → FINALIZE 前に HTTP 応答を返す、など機器ごとの規定は `AGENTS.md` (Device compatibility) を参照。

---

## G. EPGStation (TypeScript) から sidecar として使う観点

### G-1. 長時間処理

- 1 本の移動は数 GB・数十分〜数時間になりうる (TUI の表示例: 1 時間 8 分の AVC TS が 2.0 GB、`tests/test_tui.py:688`)。
- 1 プロセス 1 移動の運用が妥当。TUI も移動を直列化する (`tui/app.py:1484-1508`)。
- Python 3.13 以上が必要 (`pyproject.toml` の `requires-python`)。EPGStation の実行環境 (Node 24) とは別に Python 3.13 を用意する必要がある。
- 未検証: Windows (LocalSystem 等のサービス実行) での sidecar 運用は未確認。TUI は非 Windows で独自ドライバを使う (`tui/app.py:312-318`)。CLI は Windows 対応を謳う (classifiers) が本調査では動作未確認。

### G-2. 進捗の取り方

- CLI の `move` / `resume` の進捗は Rich の `Progress` で stderr に描く (`__main__.py:567-672` の `ProgressReporter`、`:655-671`)。機械可読ではない。
- 機械可読にするには **ライブラリを直接呼ぶラッパー** が必要。`DTCPClient.move(..., on_event=...)` の各イベントを `event.model_dump_json()` で 1 行 JSON にして標準出力 (または別の制御経路) へ流す。イベントは pydantic で JSON 化できる (`events.py:23-28`、判別子 `type` `:180-201`)。
- 主要な進捗値: `TransferStarted.total_http_bytes` / `total_content_bytes` (総量、`TransferStarted` の定義 `events.py:83`)、`TransferProgressed.http_bytes` / `content_bytes` / `written_bytes` (`events.py:102`)、`SinkPersisted`、`MoveFinalizeRequested`、`MoveCompleted` など。
- 総量が不明な場合 (`total_*` が None) はバイト数のみ表示する (`tui/state.py:238-246`)。
- 注意: 進捗は HTTP バイト (暗号化後) と復号バイトが異なる。割合は HTTP 総量で計算する (`tui/state.py:241`)。

### G-3. キャンセル

- 取消は asyncio タスクの `cancel()` で行う (TUI と同じ。`tui/app.py:1733-1734`)。
- ただし `MoveFinalizeRequested` 以降は取消してはならない。EPGStation 側の「停止」ボタンは、FINALIZE 送信前だけ取消に変換し、以後は完了 (または再開情報の保存) を待つ設計が必要。
- プロセス強制終了 (SIGKILL / taskkill) は FINALIZE 途中だと再開情報だけが残る。その場合は `pydtcpip resume <出力>` で最終化する。
- 停止要求の受け口 (stdin 行、シグナル、ローカル制御ソケット) は EPGStation 側で決める。Windows でシグナルによる停止が機能するかは未検証。
- 未検証: 実機での取消応答・タイムアウトの挙動。

### G-4. Sink の出力先 (ローカルソケット / ファイル)

- **ストリーム (非移動)**: `DTCPClient.stream(target, on_data)` の `on_data` は任意の非同期関数でよい (`client.py:121`)。ローカルソケットや標準入力へ書き、`await` でバックプレッシャーがかかる。コピーは消費されない。
- **移動 (GET Move)**: `Sink` の `persist()` は「書いたデータを永続化するまで戻らない」契約 (`sinks.py:20-22`、`AGENTS.md`)。ソケットは永続化できないため、移動の保存先としては **ファイル (`FileSink`) を使う**。ソケットに流すだけの Sink を移動に使うと、FINALIZE 後に録画が失われる恐れがある。
- 既製の `save_stream` (`operations.py:369`) は出力先をファイルに限定する。
- 受信 (POST Move) の保存先もファイル前提 (`__main__.py:1153-1166`)。

### G-5. 終了コードと出力

- 成功 0、`PyDTCPIPError` / `OSError` で 1 (`__main__.py:693-712`)。
- `stream` の標準出力は録画データそのもの。ログと進捗は必ず stderr (`__main__.py:90`、`AGENTS.md`)。
- `info --json` は標準出力に JSON (`__main__.py:798`)。移動の結果 JSON は無い。

### G-6. 並行性

- `DTCPClient` は状態つき (接続・認証情報・SRM を保持)。1 プロセスで 1 クライアントを共有し、移動は直列化する (`tui/app.py:184-229` の `TransferRunner` が参考)。
- `DLNAClient` / `MediaServer` は同時利用を想定した設計 (`dlna/client.py:449-` の `DLNAClient`)。ただし録画一覧の同時取得は機器負荷を考慮して直列が無難 (推奨、未検証)。

### G-7. テストで気を付ける点

- 移動 (コピー消費) は自動テストに含めない (`AGENTS.md` Implementation and testing)。EPGStation のテストでも実機の移動を呼ばない。
- 検証は `FakeMediaServer` / `FakeSourceAKE` 相当のテスト用模擬で行う (`tests/fakes.py:194`、`:711`)。

---

## H. 既存テストとフィクスチャ

フィクスチャ (機器応答の保存例。値は本書に転載しない):

| フィクスチャ | 中身 | 利用テスト |
| --- | --- | --- |
| `tests/fixtures/toshiba/dbr-z620/` (`description.xml`、`recording.xml`) | TOSHIBA DBR-Z620 (レコーダ)。残数 = `regza:copycount` 10 - 1 = 9 (`test_profiles.py:34`) | `tests/test_profiles.py:32-38`、`tests/test_tui.py:684-690` (行: 1:00:08 / AVC 4.36 Mbps / 2.0 GB / 残 9 の表示) |
| `tests/fixtures/toshiba_regza_tv/43z570l/` | REGZA 43Z570L (テレビ)。`copycount` は省略 (`omitted`)、放送の network_id / service_id は一覧応答のみ | `tests/test_profiles.py:35`、`tests/test_tui.py:691-695` (`Device metadata (network_id)` 等) |
| `tests/fixtures/panasonic/dmr-brx2060/` | Panasonic DIGA DMR-BRX2060。全リソースが `CI=1` (変換版) のため「No original」、`CopyCount` は 10 (最終 Move 込み) | `tests/test_profiles.py:37`、`tests/test_tui.py:696-700`、`tests/test_tui.py:727` (`dmr-brx2060` 直接利用) |

その他のテスト基盤:

- `tests/conftest.py:8-32`: `anyio_backend` (asyncio)、`authority` (DTLA 公開鍵の差し替え)、`sink_device`、`source_device`。
- `tests/fakes.py`: `FakeAuthority` (`:109`)、`FakeSourceAKE` (`:194`、テスト用 Source)、`encrypt_packets` (`:659`)、`FakeMediaServer` (`:711`)、`FakeTelevision` (`:859`)、`MemorySink` (`:1023`)、`FakeRecorder` (`:1112`)、DIDL・リソースの組み立て (`:1051-1110`)。
- テスト数 (関数単位、`grep -c "def test_"`): `test_client.py` 24、`test_tui.py` 26、`test_metadata.py` 29、`test_ssdp.py` 15、`test_resource_selection.py` 13、`test_profiles.py` 13、`test_dump.py` 13、`test_receiver.py` 11、`test_ake.py` 6、`test_cli.py` 4、`test_store.py` 3、`test_sinks.py` 3、`test_known_values.py` 2 (計 162 関数、パラメータ化で増える)。
- `tests/test_profiles.py:41-` `_fixture_devices()`: フィクスチャから機器を列挙し、深い一致が 1 つだけになることと、保護値 (残数・状態) を検査する。
- `tests/test_dump.py:331`: フィクスチャにプライベートな IP・識別子が無いことを検査する。
- `tests/test_profiles.py:22-28`: プロファイルが import してよいモジュールの制限 (`pydtcpip.dlna.description` / `errors` / `models` のみ)。

---

## 付録: EPGStation 連携の未決事項 (指示役判断用)

1. sidecar の形態: (a) 同梱 Python ラッパー (`python -m` で `DTCPClient` を呼び JSON Lines を出す) 推奨。(b) CLI の `move` を子プロセスで呼び stderr を解析 (非推奨: 機械可読でない)。
2. Python 3.13 の導入: Windows 本番機への導入手順と uv / pip の選定 (未調査)。
3. 認証情報の置き場所: `credentials.env` (16 進) を EPGStation の `data/` へ置くか、環境変数で渡すか。秘密鍵は EPGStation の暗号化鍵 (`data/key/secret.key`) の扱いと揃えるか要検討。
4. 停止・再開の UI: 「FINALIZE 前のみ停止可能」「再開情報の表示」を WebGUI のどこに出すか。
5. 実機検証: 移動はコピーを消費するため、実機の検証は指示役が判断し、テスト録画の残数を把握してから行う。

## 未検証の一覧

- 実機での移動・ストリーム・受信・再開の動作 (本調査はソース読解のみ。pydtcpip のテスト実行もしていない)。
- Windows での CLI / sidecar 動作。
- ストリームの出力コンテナ形式 (TS か否か) の実機確認。
- DTCP 認証情報の実値による検証 (秘密の扱いのため、本書は手順のみ)。

---

## I. WebGUI 対応状況 (P6-DLNA-GUI、2026-11-28)

A 節の各行について、WebGUI での対応先を実装したか、未対応ならその理由を書く。画面は録画済み画面の「外部機器」タブ (`client/src/components/dlna/DlnaBrowser.vue`、DLNA 有効時だけ出す) と、ナビの「転送管理」(`client/src/views/Transfers.vue`、管理者専用) に分かれる。

状態の凡例: **実装** = 対応する操作がある / **部分** = 一部だけ / **未対応** = 作っていない (理由を書く) / **対象外** = WebGUI で意味がない。

| # | TUI の機能 (A 節) | WebGUI での対応先 (操作名) | 状態 | 理由・補足 |
| --- | --- | --- | --- | --- |
| 1 | 起動時の機器検索 | 外部機器タブ > 機器一覧「機器を探索」。画面を開いても自動探索はしない | 部分 | 定期探索は Operator 側の `discoverIntervalSec` が行う。画面の「最終探索」で時刻を見られる |
| 2 | 機器の再検索 (F5) | 機器一覧「機器を探索」 | 実装 | — |
| 3 | 機器を URL で追加 (`+`) | — | 未対応 | 機器の手動登録 API が契約・api.yml に無い。探索で見つからない機器は録画機側の設定を確認する |
| 4 | 機器一覧と機器情報 | 機器カード (製造元・型番・プロファイル・未検証チップ・オンライン)、情報ボタンで型番・ファームウェア・最終確認 | 実装 | — |
| 5 | フォルダ閲覧 (階層移動) | 特定機器の画面。パンくずで上位へ戻る、フォルダを開く | 実装 | — |
| 6 | ページング取得 (100 件) | 「続きを読み込む」ボタン | 実装 | 無限スクロールではなくボタン式 |
| 7 | フォルダ再取得 (`r`) | 「再読込」アイコン | 実装 | — |
| 8 | 録画一覧の表示列 | テーブル列: タイトル / 放送局 / 放送日時 / 長さ / コピー制御 / 録画モード・画質 (狭い端末は放送局・長さ・録画モードを落とし、日時は見出し下へ) | 部分 | 放送局は DIDL から保存していない (`channelName` は常に null) ため「—」。録画モードは既定リソースの画質名 (`qualityLabel`) で代用。残数 (不明 / 0 / 数値 / 未取得) は区別して表示 |
| 9 | 行マーク (選択・キュー状態) | 行のチェック、移動できない理由、古い情報 (stale) の表示。キューの状態マークは転送管理の状態チップ | 部分 | 行マークの「Q / M / D / R」相当は転送管理の一覧で見る |
| 10 | タイトル絞り込み (`/`) | 「タイトルで絞り込み」欄。全角半角・大小文字を無視 | 実装 | 読み込み済みの行だけが対象 (TUI と同じ) |
| 11 | 並べ替え (`s`) | 並べ替え欄 (放送日時 / タイトル / サイズ / 残りコピー回数) + 昇順降順ボタン | 実装 | 列見出しクリックでは並べ替えない。フォルダは常に先頭 |
| 12 | 詳細ペイン | 録画の詳細ダイアログ (放送日時・長さ・残数と取得元・書き込み状態・移動可否・画質一覧) | 実装 | 章・サムネイルは API が無く未対応 (詳細ダイアログに明記) |
| 13 | 生 XML の表示 (`i`) | — | 未対応 | 開発者向け機能。キャッシュは DIDL の生データを保存しない (機器や認証の情報を残さない方針) |
| 14 | 画質 (リソース) の選択 (`v`) | 転送の確認ダイアログの画質選択 (1 件選んだときだけ) | 部分 | 複数件の転送は原本画質で固定。転送 API が単一の `resourceIndex` しか受けないため |
| 15 | 複数選択 (Space / `a`) | 行のチェック、「表示中を全選択」(移動できるものだけ)、「解除」 | 実装 | — |
| 16 | 選択の除外理由の警告 | 選べない行に理由を表示 (放送・保護・原本なし・フォルダ) | 実装 | — |
| 17 | 別機器の選択を置換 | 別の機器を開くときに確認 (解除してよいか) | 実装 | 確認は `window.confirm` |
| 18 | 移動の開始 (`m`) | 一覧の「転送」ボタン / 詳細の「転送」→ 確認ダイアログ | 実装 | 認証情報が無い・sidecar 停止中の理由は受信の理由として外部機器タブに表示 |
| 19 | 移動の確認画面 | 転送の確認ダイアログ (対象・画質・警告・同意チェック・開始) | 部分 | 保存先の編集は未対応 (下記 38) |
| 20 | 確認画面の警告 | 「最後の移動」「コピー回数が不明」「保護録画」(契約 §6 の 3 種) | 部分 | 「Not original」「Original unconfirmed」「Converted」は契約に無いため未対応。画質選択の注記で代用 |
| 21 | 確認画面の除外理由 | 事前確認の対象ごとの除外理由を表示 | 実装 | 除外の判定は事前確認 API (サーバ側) に依存する。既存ファイルとの衝突判定は未確認 |
| 22 | 移動キュー (直列実行) | 転送管理の一覧 (進行中・完了・失敗・要確認) | 部分 | 直列化はサーバの責務。画面にキューの待ち順は出さない |
| 23 | 進捗表示 | Socket.IO `transferProgress` で進捗バー・速度・残り時間を更新 | 実装 | 速度は通知が来たジョブだけ表示。残り時間は概算 |
| 24 | キュー中の状態遷移 | 状態ラベル (待機中 / 準備中 / 転送中 / 検証中 / 最終化中 / 完了 / 失敗 / 取消済み / 要確認) | 実装 | — |
| 25 | 中断 Move の検出 | 転送管理の「要確認」フィルタ、詳細の注意文 | 部分 | 起動時の走査はサーバの復旧処理に依存する。実機未検証 |
| 26 | 中断 Move の再開 (R 行 Enter) | — | 未対応 | 再開 (resumeMove) の転送 API が契約 §6 に無い。要確認は「手動で解決」のみ |
| 27 | 失敗時の判断 (再開) | 詳細ダイアログのエラー表示と操作ボタン | 部分 | 「再開する / 次へ / 停止」の選択肢は無い (再開 API が無いため) |
| 28 | 失敗時の判断 (最終化拒否) | 詳細のエラー表示 (イベントログ) | 部分 | 契約に分岐の定義が無い |
| 29 | 失敗時の判断 (移動拒否 → ストリーム保存) | — | 未対応 | ストリーム保存は契約・sidecar の RPC に無い |
| 30 | その他の失敗 | 詳細のエラー表示 + 「再試行」(最終化を送っていないものだけ) | 実装 | 最終化後の失敗は再試行できず、理由を表示 |
| 31 | 移動の取消 (`c`) | 詳細の「取り消す」。最終化後は押せず理由を表示 | 実装 | — |
| 32 | 終了 (q / Ctrl+C) | — | 対象外 | Web 画面を閉じてもジョブは Operator が続ける |
| 33 | 終了時の後始末 (再開案内) | — | 未対応 | 起動時の再開案内は無い (要確認のフィルタで見つける) |
| 34 | コピー残数の再確認 | 機器一覧「同期」で取り直す | 部分 | 完了後に自動で残数を再取得しない |
| 35 | 移動後の一覧キャッシュ破棄 | 「同期」後に表示中のフォルダを取り直す | 部分 | — |
| 36 | ログパネル (`l`) | 詳細ダイアログのイベント一覧 | 部分 | sidecar の詳細ログは管理者向けのログ画面 (設定 > ログ) で見る |
| 37 | ステータス行 | 転送管理の件数表示と外部機器の状態 (有効・sidecar・認証情報) | 部分 | 推定合計サイズは出さない |
| 38 | 保存先ディレクトリ (起動引数・確認画面で変更) | — | 未対応 | 転送 API に保存先の指定が無い。保存先は EPGStation の録画保存先設定に従う |
| 39 | 検索の詳細設定 (`--interface` / `--search-port`) | — | 未対応 | `config.yml` の `dlna.interface` で設定する。画面からは変えない |
| 40 | 端末マウス | — | 対象外 | TUI 固有 |
| 41 | TUI に無い操作 | 受信 (ダビング受信) は転送管理の受信パネル (開始・停止) | 部分 | 詳細 JSON・直接 URL 移動・ストリーム・ダンプは未対応 (CLI 専用) |

### I-1. 転送 API の仮定 (統合時の確認点)

契約 §6 に無い形は `client/src/model/api/transfer/TransferTypes.ts` にローカル定義し、各型のコメントに「仮定」と書いた。サーバ実装と食い違う場合は、この型を先に直す。

- `GET /api/transfers` の応答を `{ total, items }`、状態フィルタは `state` にカンマ区切りで渡す
- `GET /api/transfers/{id}` の応答を `{ job, events }` とする
- `POST /api/transfers/preview` の応答を `{ entries: [{ objectId, title, resourceIndex, warnings, excludedReason }] }` とする
- `POST /api/transfers` は作成したジョブの配列を返す
- ダビング受信は契約 §6 に記載が無いため、`POST /api/transfers/receive` (開始) と `DELETE /api/transfers/receive` (停止) を仮置きした。受信の状態を返す API は無いため、受信パネルは結果を通知で示すだけ

### I-2. 未検証

- 実機の録画機・実 sidecar・実転送は未検証 (モックの応答で画面の描画と操作の流れだけを確認)
- 管理者以外・認証有効時の転送管理の出し分けは未検証
- 受信 (ダビング) の開始・停止、転送の取り消し・再試行・手動解決の実通信は未検証

---

## J. 現行実装との差分判定 (W00、2026-12-02)

I 節 (2026-11-28 時点) 以降に実装が進んだため、コードを読み直して判定し直した。根拠はファイル:関数。実機・実通信は未検証 (静的に確認した範囲)。判定: **済** / **部分** / **未** / **対象外**。

### J-1. Sidecar RPC (`dlna-sidecar/epgstation_dlna_sidecar/server.py:149-161`)

現行の RPC は `ping` `discover` `describe` `browse` `getMetadata` `probe` `startMove` `resumeMove` `cancel` `startReceive` `stopReceive` `startPlayback` `stopPlayback` の 13 個。

| pydtcpip の機能 | 判定 | 現状と差分 |
| --- | --- | --- |
| `discover` (SSDP 検索) | 済 | `_discover`。定期実行は `DlnaSyncModel` |
| `listen_for_servers` (告知の継続監視) | 未 | RPC なし。定期探索のみ |
| `get_server(location)` (URL 手動登録) | 済 (実機未) | `describe` RPC を使い、`DlnaSyncModel.registerDevice` と `POST /api/dlna/devices`、機器一覧の「URL で機器を追加」(2026-12-02)。登録の解除 (DELETE) は未対応: 手動登録を示す印と、転送ジョブ・シリーズ紐付けなどの後始末の設計が要る |
| `browse` / `get_metadata` | 済 | `_browse` `_get_metadata` |
| `get_chapters` | 部分 | `getMetadata` の `withChapters` 経由で取得可。独立 RPC・API・GUI は無い (I-12) |
| `collect_metadata` (additional=True) | 未 | RPC なし。移動前の追加メタデータ保存が無い |
| `query_copy_count` (移動後の残数再確認) | 済 (実機未) | 専用 RPC は作らず、既存の `getMetadata` で 1 件を取り直す (`DlnaSyncModel.refreshItem`)。転送の完了後に `TransferJobManageModel` が 10 秒間隔・最大 12 回、残数が変わるまで呼ぶ (2026-12-02、TUI と同じ間隔) |
| `probe` | 済 | `_probe` は `timeRange` を受ける (`dto.time_range`) |
| `stream` + `time_range` | 部分 | 2026-12-02 に `startPlayback` へ `timeRange` を通し、stream API に `startMs` / `endMs` を追加し、視聴画面の「開始位置を指定して再生」から使えるようにした。シークバーの操作との統合と実機は未 |
| `move` / `resume_move` | 済 | `_start_move` `_resume_move`。再開は `TransferJobManageModel` の `executeResume` と起動時 `recoverOnStartup` が使う |
| `save_stream` (移動拒否時のストリーム保存) | 未 | RPC・契約なし (I-29) |
| 受信 (`DubbingReceiver`) | 済 | `_start_receive` `_stop_receive` と `receive/{start,status,stop}.ts`。I-1 の「状態 API 無し」は解消済み |
| `dump --mask-private` (診断出力) | 未 | RPC・API なし |
| `DeviceStore` / SRM 永続化 | 部分 | 認証情報は `src/model/dlna/credentials/` と `api/dtcp/credentials*` で管理。SRM の永続化は未確認 |

### J-2. 転送 (`src/model/transfer/`)

| 項目 (I 節の番号) | 判定 | 現状と差分 |
| --- | --- | --- |
| 26 中断 Move の再開 | 済 (実機未) | 2026-12-02 に `POST /api/transfers/{id}/resume` と詳細ダイアログの「再開」を追加。`RECOVERY_REQUIRED` の Move が対象で、保存済みの再開情報 (転送 ID・保存先) を使って `resumeMove` で最終化だけをやり直す。`retry` (最終化前の失敗を新しい試行で再転送) とは別 |
| 14 画質選択 | 部分 | `ITransferJobManageModel.ts:9` の `resourceIndex` は 1 つ。録画ごとの指定は未 |
| 38 保存先の指定 | 未 | `chooseOutputDir` は設定から自動選択。指定引数なし |
| 34 完了後のコピー残数再取得 | 済 (実機未) | `completeMove` 後の登録完了で `scheduleCopyCountRefresh` が `refreshItem` を呼ぶ。受信ジョブと取り込み失敗では呼ばない |
| 29 ストリーム保存 | 未 | 上記 `save_stream` と同じ |

### J-3. 機器・メタデータ・再生・診断

| 項目 | 判定 | 現状と差分 |
| --- | --- | --- |
| 機器の手動登録 API (`POST /api/dlna/devices`) | 済 (実機未) | 2026-12-02 に追加。`DELETE /api/dlna/devices/{deviceId}` は未 |
| 録画の追加メタデータ・チャプターの API/GUI | 未 | `api.yml` に `.../items/{itemId}/metadata` `chapters` 無し |
| 時間指定再生 (TimeSeekRange) の API パラメータ | 済 (実機未) | `stream` に `startMs` / `endMs` を追加済み。再生可否 API は版ごとの `supportsTimeSeek` を元から返す (先に「返していない」と書いたのは誤り)。視聴画面は開始位置の指定で使う |
| 診断データ出力 | 未 | RPC・API・GUI なし |
| 探索設定 (interface・port) の GUI 化 | 未 | `config.yml` のみ (I-39) |

### J-4. 追加で確認したい点 (未検証)

- `ProtectionValue` の 4 状態 (known / not_observed / omitted / unsupported) が `dto.protection_value` (`dto.py:39`) から欠落なく API・DB・GUI に届くか
- 時間指定再生と HTTP Range の区別 (`DlnaPlaybackProxy` 側)
- 計画書 (W01〜W08) の行番号は現行とずれがある。実装時は関数名で探す
- 作業ツリーに `TransferJobManageModel.ts` などの未コミット差分があり、転送系の作業はこの差分を前提にする

### J-5. 次の作業の候補 (小さい順)

1. 時間指定再生 (2026-12-02 に Sidecar〜API〜視聴画面の開始位置指定まで完了)。残り: シークバー操作との統合 (表示時間の補正を含む) と実機確認
2. (完了) 機器の手動登録。残り: 登録の解除 (DELETE)
3. (完了) 移動後のコピー残数再取得
4. (完了) 再開 API: 実装した。`retry` は最終化前の再転送、`resume` は確認待ちの最終化のやり直し
