# 再開手順 (最新: 8c99bf18 時点、2026-11-28 19:30 JST ごろ Haiku が利用上限)

ブランチ feature/next-gen-platform (ローカルのみ、push していない)。リセット: Haiku 23:30 / Codex 23:42 (JST)。**Codex 優先** (利用者指示)。

統合済み: W1 全件、放送回分離、TS 品質監視器、ライブバッファプロファイル、録画品質アイコン (一覧・詳細・欠落秒)、バックエンド抽象段階1、キャプチャ EXIF、CaptureManager、実況描画スケジューラ、話数単位シリーズ表示、NextUp 話数単位、レビュー指摘修正 R1/R2、DLNA RPC クライアント (TS)、DLNA sidecar (Python)、再生セッション + サーバ診断、Media Session / Wake Lock / Document PiP、放送回コメント修復ツール。

## 実行中または中断 (worktree: /Users/ayumu/prog/EPGStation-wt/<name>)
タスク文は会話内のもの。中断していたら同じ worktree で「途中の差分を捨てず、git status / git diff を確認して続きから」と指示し、元の要件をそのまま渡して Codex で流し直す。
- fix-r3: 放送回分離のレビュー指摘 (doc/next-gen/review-series-findings.md) + SeriesRecordingSelector の暫定品質判定を RecordedQualityUtil へ置換 (型検査まで済み、テスト修正中に中断)
- diag-gui: 再生診断のクライアント (playbackSessionId 発行・診断表示・詳細統計・実況の onError 表示)
- backend-s2: 複数バックエンド設定・死活監視 (Circuit Breaker)・ライブの自動切替・GET /api/backends
- dlna-core: sidecar の Operator 組み込み・external_device / external_item (migration 1794000000000 / 1794000020000)・同期・読み取り API
- dtcp-cred: DTCP 認証情報プロファイル (migration 1794100000000 / 1794100020000)・reveal は再認証必須・GUI

## 統合後に着手
- P8-CAPTURE-2: NativeVideo.vue から composeNativeCapture へ番組スナップショットを渡す、キャプチャ設定 (メタデータなし / PNG)、オフライン保存動画の番組情報 (diag-gui 統合後)
- DLNA: 機器ブラウズ GUI (pydtcpip TUI 全機能の WebGUI 化、PYDTCPIP_FEATURE_MATRIX.md A 節が対応表)、永続転送ジョブ (Move 受信・ダビング受信、二重 Move 防止・再起動復旧)、取り込み、外部録画のシリーズ判定 (DIDL)
- バックエンド段階3: Operator と健全性共有、録画のフェイルオーバー (Cold Standby)
- 欠番・品質補完、ヒートマップ、話数単位視聴履歴、キャプチャライブラリ、保存ポリシー
- Media Session の nexttrack / アートワーク接続
