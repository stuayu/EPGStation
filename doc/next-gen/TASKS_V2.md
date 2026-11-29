# 次期改修 v2 — タスク表 (指示役だけが編集)

- 基準: main `bb79e20d` (PR #44)。作業ブランチ `feature/next-gen-platform-v2`。実装は worktree で行い、指示役が統合する
- Codex は effort low / medium のみ。共有契約は CONTRACTS.md、v2 で決めたものはこの文書
- 状態: 調査中 / 実装中 / 統合済み / 完了 / 待ち (理由) / 除外 (根拠)

## ベースライン (2026-11-29、bb79e20d、macOS)

compile / lint / format:check / client build 成功。UT 2955 件 (成功 2954・skip 1・失敗 0、行 81.83% / 関数 79.38%)、ITA 231 件、ITB 74 件すべて成功。
main の初回 CI (run 46230407769) は **Docker publish だけ失敗**、ほかは成功。原因は digest-run-id の判定条件で、修正は PR #45 (v2 では触らない)。Security は成功。

## 確定した契約

- **健全性共有 (P0-06)**: ローカル監視を残し、相手の遮断状態は 60 秒で失効するヒントとして使う。録画候補からは外さず後ろへ回す。既定構成では送信しない
- **外部録画のシリーズ (P0-03)**: 専用表 `external_series_link`。recorded 系の表へ書かず、シリーズを新規作成しない
- **外部録画の再生 (P0-04)**: 段階 1 は非保護リソース、段階 2 は DTCP 保護録画 (2026-11-29 利用者が承認)。段階 2 は段階 1 の後に着手する
  - 経路: Operator の sidecar が `DTCPClient.stream` (Move ではないのでコピー回数を消費しない) で受信し、ループバックで待つ EPGStation へ 1 回限りの token を付けて接続する。sidecar は待受を増やさない
  - 保護録画はログイン済み利用者だけ (匿名・media token・外部プレイヤー URL は不可)。`Cache-Control: no-store`、オフライン保存・ダウンロード・キャプチャ用の別保存を作らず、復号データをディスクへ書かない
  - 認証情報・鍵・機器 URL をログと応答に出さない。切断時は受信も止める。コピー回数が変わらないことを実機で確かめるまで「動作確認済み」としない
- **シーク索引 (P2-01/02)**: `src/model/recorded/seekIndex/`。部品を先に検証し、配信への配線は別タスク。索引が無い・古いときは従来の推定へ戻る
- **キャプチャ Worker (P2-06)**: 保存結果 (EXIF バイト列) を変えない。失敗時は従来経路で同じ 1 枚を保存する
- **DLNA MediaServer 公開 (P0-10)**: 2026-11-29 利用者が承認、IP 制限は不要 (ローカル専用)。Web ポートはリバースプロキシや Tunnel で外部公開されることがあるため、DLNA は**専用ポート**で待ち受け、Web ポートには一切載せない。UPnP は認証が無く LAN の全端末から録画が見える。設定の既定は有効 (2026-11-29 利用者の指示)、`interface: 0.0.0.0` も可。公開するのは自前の録画だけ (DLNA 外部録画・ライブは再配信しない)、読み取りだけ
- transport 型は既存の `mpegts | mmt-tlv | mp4 | other` を使い、重複定義しない

## 状態

| ID | 担当 | 状態 |
| --- | --- | --- |
| P0-01 | 指示役 | 完了 |
| P0-02 | 指示役 | 未着手 (隔離 E2E で実施) |
| P0-03 (サーバ) / P0-06 | Codex Terra medium | 統合済み (差し戻し各 1 回)。実機器・実録画は未検証 |
| P2-01・02 (部品) | Codex Terra medium | 統合済み (差し戻し 1 回)。配信への配線は未着手 |
| P2-06 | Codex Luna medium | 不採用 (実測で UI 停止が減らない) |
| P3-01 | Codex Luna → Haiku medium → 指示役 | 統合済み (差し戻し 1 回、配置と状態遷移 3 点を指示役が修正)。実サーバ・Safari は未検証 |
| P3-06 / P3-08 | Codex Terra low | 統合済み |
| P0-04 段階 1 (サーバ) | Codex Terra → Haiku medium → 指示役 | 統合済み (一時停止で切れる不具合を指示役が修正)。実機器は未検証。Codex のレビュー待ち |
| P0-04 段階 2 (DTCP) | - | 待ち (段階 1 のレビュー後) |
| P0-05 | - | 待ち (放送中 item と channelId の対応契約、実機器) |
| P0-07 / P0-08 | - | 待ち (P0-06 後に直列。P0-08 は「1 予約 1 videoFile」前提を崩すため設計が先) |
| P0-09 | - | 除外 (channel 表へ入るのは既定 Mirakurun の getServices だけ。追加バックエンドの局は取り込まれず重複の発生源が無い) |
| P0-10 | Haiku medium → 指示役 | 統合済み (枠の漏れ・UDP 例外・一覧の位置ずれを指示役が修正)。実 LAN は未検証。Codex のレビュー待ち |
| P0-11 | - | 待ち (P0-03 後。品質評価の呼び出しは全て source:local) |
| P2-03 | - | 待ち (ThumbnailExtractor を流用。P2-01 後) |
| P2-04 | - | 待ち (材料は無音だけ。正解付き評価データが先) |
| P2-05 / P2-07 | - | 契約作成 (Queue は transient でサムネイル・CM・外部コマンドが別々。エンコードは録画の有無を見ない) |
| P2-08 | - | 待ち (再生開始時間の計測シナリオが先) |
| P1-02 DPlayer | - | 候補決定。libratechw dogfood/integration の `e0c3389b` (現行の子孫、ahead 16 / behind 0)。1 件だけ更新し、画質切替・シーク・一時停止維持・MPEG-2 Original を実ブラウザで比較してから採用 |
| P1-03 mpegts.js | - | 待ち。3506fc23 は現行の子孫 (ahead 130)。build 時パッチの置換元が 0 件になるため、ADTS 偽同期対策の要否を実音声で確かめてから |
| P1-04 mpeg2toh264 | - | 待ち。9cde78d9 は現行の 24 コミットを含まない |
| P1-05 web-bml | - | 据え置き (47fec53 以降は `./worker` と Node stream の decodeTS が無くなる) |
| P1-06 字幕 v2 | - | 待ち (DPlayer の全候補が aribb24.js ~1.11.5。v2 は単独で上げられない) |
| P1-07〜09 | - | 待ち。Media3 と Capacitor patch は個別に、OkHttp 5 / AGP 9 / Kotlin / Gradle は混ぜない |
| P1-10 | 指示役 | patch だけ先行。lockfile は指示役が専用 worktree で更新する |
| P3-02 | - | 契約作成 (現状の「放送中」は直近 45 日の録画で判定) |
| P3-03 / P3-04 | - | 契約作成 (まとめて) |
| P3-05 | - | 除外 (再放送候補・予約提案は実装済み) |
| P3-07 / P3-09 | - | 待ち (効果の実測後 / P3-01 後) |
| P4-01・02 字幕 | - | 契約作成。ネイティブは PTS と字幕データだけを送り、WebView の canvas で描く案。Android の PTS、iOS の emsg 受信、original の ID3 有無を先に測る |
| P4-03〜10 | - | 待ち (P4-05 は一部、P4-06 は既存、P4-09 は無し) |
| P5-01 | Haiku medium | 完了 |
| P5-02〜12 | - | 待ち (入力形式 decode=1&format=tlv の可否と BS4K 受信環境が先) |
| P6-01 | Haiku medium | 完了 |
| P6-02〜06 | - | 待ち (受信機の認証 scope・WS 経路・状態 schema の契約。media token は流用しない) |
| P6-07 / P6-08 | - | 契約作成 (既存 /api/iptv の拡張) |
| P0-12 | 指示役 | 各統合時に更新 |

## 調査で決めたこと・見つけたこと

- P0-04: Service が機器 URL へ接続するなら sidecar の security.py と同等の制限 (プライベート IP のみ・メタデータ IP 拒否・リダイレクト非追従) を必ず入れる。名前解決後の IP へ固定して接続し、検証後の差し替えを防ぐ
- 既存の疑い: `TransferRegistrar.resolveChannelId()` の局名照合は最初の 1 件を採る。同名局が複数あると誤った局へ登録しうる (コード上の指摘、実害は未確認)。P0-03 は一意のときだけ採る契約なので同じ処理を流用しない
- ライブの候補切替は `LiveStreamSourceManageModel`。`LiveStreamBaseModel` の `[0]` は既定 1 件だけの Registry を自前で作る旧経路であり、切替漏れではない
- 統合フォーク (stuayu/DPlayer) は不要。dogfood が現行の独自修正をすべて含む。tsukumijima v1.33.4 と makeding は現行の 3 コミットを含まないため採らない
- 依存更新の規則: 公開から 14 日未満の版は採らない。node_modules は worktree 間で共有しているため、更新は実体を持つ専用 worktree で行う
- MMT/TLV: 標準 FFmpeg 9.1 (手元) に mmt / tlv の demuxer は無い。`TsPacketFramer` は 0x47 が 188 間隔で 3 つ並ぶまで出力しないため、raw TLV を既定経路 (reconnectEnabled=true) へ流すと録画データが捨てられる。P5-03 は専用経路が必須
- `src/model/api/series/SeriesMaintenanceApiModel.ts.orig` が git に入っている (不要ファイル。v2 では消していない)
- **P2-06 の実測** (headless Chrome、1920x1080 JPEG 783KB、10 枚、各 6 回の中央値、他の作業で負荷あり): 等速は変更前から longtask 0 ms。CPU 1/6・並列 10 で longtask 102 → 116 ms、最大停止 114.5 → 124 ms。出力は 1 byte も変わらない。JPEG 圧縮は toBlob で元から別スレッドのため効かない
- PR #45 は利用者がマージ済み。v2 へ取り込んだ
- CI (2026-11-29): main `5d0b70bb` は成功し、Docker publish も成功 (PR #45 の修正を実地で確認)。v2 `f52ef358` は成功したが、**ブランチへの push では Windows / Linux / macOS ビルド・Android・iOS・Docker・sidecar は実行されない** (skip)。実行されたのは compile / lint / format / UT / ITA / MySQL / web。3 OS の確認には PR が要る
- P0-10 の実測 (2026-11-29, macOS): ループバックでは実 UDP 1900 の M-SEARCH に 5 件応答、Browse → 再生 (206)、停止後に資源 0。LAN の実アドレス宛ては、**測れていない**。実装を通さない素の Node の UDP / TCP も届かない。macOS のファイアウォールを無効にしても変わらず (当初の推定は誤り)、`nc` は同じアドレスで届くためアプリ単位の遮断。ESET の Network Access Protection が有効で、これが有力 (未確定。macOS のローカルネットワーク許可の可能性も残る)
- PR #47 は全 CI 成功 (3 OS / iOS / Android / Docker / ITB) を確認して 2026-11-29 に main へマージ
- P0-10 の LAN アドレスでの実測 (2026-11-29 16:43、macOS、main `e431c18e`、隔離した本体・設定なし): 遮断が解けた後、素の Node も届くことを確認してから測定。pydtcpip の探索で en0 / en1 とも発見、一覧表示、全量一致、ffmpeg で全編デコードと 20 秒シーク。停止で byebye 10 件・待受 0・残プロセス 0。`0.0.0.0` / `enabled: false` / `port` だけの指定も期待どおり。**送受信とも同じ Mac**で、別の機器 (テレビ・VLC)・Windows・Docker は未検証。8200 の使用中は macOS では別 IP として両立し、競合時の動作は確かめられていない
