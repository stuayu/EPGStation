# 再開手順 (最新: 2ea7409c 時点)

ブランチ feature/next-gen-platform (ローカルのみ、push していない)。統合済み: W1 全件、放送回分離、TS 品質監視器、ライブバッファプロファイル、録画品質アイコン、バックエンド抽象段階1、キャプチャ EXIF、実況描画スケジューラ、話数単位シリーズ表示、レビュー指摘修正 (R1/R2)、DLNA RPC クライアント (TS)。

## 実行中 (worktree: /Users/ayumu/prog/EPGStation-wt/<name>、タスク文: scratchpad/codex/<name>.md もしくは会話内)
- session-server (再生セッション + エラー通知 + TS 監視の配線) — Haiku
- dlna-sidecar (Python sidecar 本体。プロトコルの正は src/model/dlna/sidecar/DlnaSidecarProtocol.ts) — Haiku
- quality-fix (録画詳細の品質アイコン・一覧の欠落秒) — Haiku
- series-repair (旧コメントの修復ツール) — Haiku
- capture-mgr (CaptureManager に EXIF を組み込み) — Haiku
- nextup (NextUpPanel の話数単位化) — Haiku
- media-session (Media Session / Wake Lock / Document PiP) — Haiku
途中で止まったら、同じ worktree で「途中の差分を捨てず続きから」と指示して流し直す。Codex 優先 (利用者指示)。

## 統合後に着手
- FIX-R3: 放送回分離のレビュー指摘 (doc/next-gen/review-series-findings.md)。series-repair 統合後
- 話数表示の暫定品質判定 (SeriesRecordingSelector 周辺の TODO) を RecordedQualityUtil へ置換。series-repair 統合後
- 診断 GUI (再生セッション API 利用)、バックエンド段階2 (複数登録・死活監視・ライブのフェイルオーバー)、DLNA の Operator 組み込み・機器管理 GUI・DTCP 認証情報 GUI・転送ジョブ、実況の onError を画面へ接続
