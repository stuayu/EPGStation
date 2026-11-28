# 再開手順 (最新: f2561231 時点、2026-11-28 19:30 JST ごろ Haiku が利用上限)

ブランチ feature/next-gen-platform (ローカルのみ、push していない)。リセット: Haiku 23:30 / Codex 23:42 (JST)。**Codex 優先** (利用者指示)。

統合済み: W1 全件、放送回分離、TS 品質監視器、ライブバッファプロファイル、録画品質アイコン (一覧・詳細・欠落秒)、バックエンド抽象段階1、キャプチャ EXIF、CaptureManager、実況描画スケジューラ、話数単位シリーズ表示、NextUp 話数単位、レビュー指摘修正 R1/R2、DLNA RPC クライアント (TS)、DLNA sidecar (Python)、再生セッション + サーバ診断、Media Session / Wake Lock / Document PiP、放送回コメント修復ツール。

## 実行中または中断 (2026-11-29 00:35 時点、worktree: /Users/ayumu/prog/EPGStation-wt/<name>)
Codex は 04:48 まで利用上限。以下は Haiku で実行中 (タスク文は会話内。worktree の差分と changelog から内容を把握できる)。止まっていたら同じ worktree で「途中差分を捨てず続きから」と Codex 優先で流し直す。
- align-transfer: 画面の転送 API の型・パスをサーバに揃える、DLNA の channelName、/api/dlna/status の capability
- heatmap: シリーズの収集状況ヒートマップ (GET /api/series/{id}/collection) と品質補完の提案
- shortcuts: 視聴画面のキーボードショートカット、同じ話数の別録画への再生位置引き継ぎの画面接続

## 統合後に着手
- DLNA: 外部録画のシリーズ判定 (DIDL メタデータ)、外部録画の視聴 (Direct Play / Remux)、外部ライブの BackendProvider 化、EPGStation の DLNA MediaServer 公開
- バックエンド: Operator と Service の健全性共有 (IPC)、Warm / Hot Standby、Dual Recording、論理チャンネルの重複表示抑止
- 外部機器の録画を含めた欠番・品質補完 (DLNA 録画のシリーズ紐付け後)、シリーズ保存ポリシー、重複整理
- 関数カバレッジ (79%) の回復、PROJECT_OVERVIEW.md の主要機能表の更新 (DLNA / 転送 / キャプチャ / 診断 / マルチバックエンド)
- 総合検証: test:itb、実機 (指示役)
