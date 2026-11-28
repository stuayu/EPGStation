# 次世代統合メディア管理基盤 — タスク DAG

指示役 (Opus) だけが編集する。基準コミット: `4073d875` (main, native-mobile-app 統合済み)。作業ブランチ: `feature/next-gen-platform`。

状態: TODO / READY / RUNNING / BLOCKED / IMPLEMENTED / REVIEWING / INTEGRATED / DONE (実機検証は別欄)

| taskId | 領域 | 依存 | 担当 | 状態 | 編集範囲 (要旨) |
| --- | --- | --- | --- | --- | --- |
| P0-BASE | 基盤 | - | main | RUNNING | テストベースライン、agent 定義 |
| W1-SERIES-BCAST | SERIES/SYOBOCAL | - | Haiku high (wt) | RUNNING | SeriesBroadcast 追加、ProgComment を放送回単位へ |
| W1-JIKKYO-CONN | JIKKYO | - | Codex Terra high (wt) | RUNNING | JikkyoCommentClient の接続状態機械・再接続 |
| W1-STALL | PLAYER | - | Haiku high (wt) | RUNNING | PlaybackStallDetector のバッファありフリーズ検出、手動画質時の同一画質復旧 |
| W1-FANOUT | STREAM | - | Codex Terra high (wt) | RUNNING | LiveStreamSourceManageModel の枝ごとの有界バッファ |
| W1-GW-CLASS | MOBILE | - | Codex Luna medium (wt) | RUNNING | Gateway 通信分類 (/api/videos 漏れ) |
| W1-R-PYDTCPIP | DLNA 調査 | - | Haiku medium (ro) | RUNNING | PYDTCPIP_FEATURE_MATRIX.md |
| W1-R-KONOMI | CAPTURE/PLAYER 調査 | - | Codex Luna medium (ro) | RUNNING | KonomiTV キャプチャ EXIF 仕様・LiveComment/Buffer 要点 |
| C-PLAYBACK-SESSION | 契約 | W1-STALL, W1-FANOUT | main | TODO | playbackSessionId / 診断イベント / エラーコード型 |
| C-BACKEND | 契約 | - | main | TODO | IBackendProvider / Router / Lease 型 (Operator⇔Service 共有方式) |
| C-DLNA-SIDECAR | 契約 | W1-R-PYDTCPIP | main | TODO | Python sidecar ⇔ TS の内部 API |
| C-CAPTURE | 契約 | W1-R-KONOMI | main | TODO | CaptureManager / EXIF メタデータ型 |
| P1-DIAG-* | 診断 | C-PLAYBACK-SESSION | - | TODO | セッション API、Socket.IO、TS 品質監視、診断 GUI |
| P2-ENGINE-* | 再生基盤 | C-PLAYBACK-SESSION | - | TODO | PlaybackEngine 抽象化、CommentScheduler 共通化 |
| P3-BACKEND-* | マルチバックエンド | C-BACKEND | - | TODO | Provider / Router / 死活 / フェイルオーバー / 設定 GUI |
| P4-SERIES-REPAIR | 放送回 | W1-SERIES-BCAST | - | TODO | 既存 DB 修復 (ドライラン・再開・ロールバック) |
| P5-SERIES-UI-* | シリーズ GUI | W1-SERIES-BCAST | - | TODO | 話数単位表示、品質アイコン、NextUp、録画候補選択 |
| P6-DLNA-* | DLNA | C-DLNA-SIDECAR | - | TODO | sidecar、機器管理、DTCP 認証 GUI、TUI 全機能 |
| P7-TRANSFER-* | 転送 | P6 | - | TODO | 永続ジョブ、取り込み、外部録画/ライブ、DLNA 公開 |
| P8-CAPTURE-* | キャプチャ | C-CAPTURE | - | TODO | EXIF、Worker 合成、ネイティブ統合 |
| P9..P11 | 自動補完・視聴 UX・冗長録画 | 各 P0 | - | TODO | |
| P12 | 総合検証 | 全体 | - | TODO | |
