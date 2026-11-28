# 再開手順 (最新: 9a79b71f 時点、2026-11-28 19:30 JST ごろ Haiku が利用上限)

ブランチ feature/next-gen-platform (ローカルのみ、push していない)。リセット: Haiku 23:30 / Codex 23:42 (JST)。**Codex 優先** (利用者指示)。

統合済み: W1 全件、放送回分離、TS 品質監視器、ライブバッファプロファイル、録画品質アイコン (一覧・詳細・欠落秒)、バックエンド抽象段階1、キャプチャ EXIF、CaptureManager、実況描画スケジューラ、話数単位シリーズ表示、NextUp 話数単位、レビュー指摘修正 R1/R2、DLNA RPC クライアント (TS)、DLNA sidecar (Python)、再生セッション + サーバ診断、Media Session / Wake Lock / Document PiP、放送回コメント修復ツール。

## 実行中または中断 (2026-11-29 00:10 時点、worktree: /Users/ayumu/prog/EPGStation-wt/<name>、タスク文: scratchpad/codex/<name>.md)
Codex は 04:48 まで利用上限。以下は Haiku で実行中。止まっていたら同じ worktree で「途中差分を捨てず続きから」と指示して流し直す (Codex 優先)。
- transfer: 永続転送ジョブ + 取り込み (migration 1794500000000 / 1794500020000、契約 §6)
- dlna-gui: DLNA 機器ブラウズ + 転送管理画面 (pydtcpip TUI 全機能の対応表を PYDTCPIP_FEATURE_MATRIX.md へ)
- backend-s3: 録画の Cold Standby 切替 + ライブ切替の診断記録 (migration 1794400000000 / 1794400020000)
- video-followup: 実況状態の接続・ネイティブ EXIF・キャプチャ設定・オフライン番組情報・Media Session 次話/アートワーク
- capture-library: キャプチャ画像ライブラリ (migration 1794300000000 / 1794300020000)

## 統合後に着手
- DLNA: 外部録画のシリーズ判定 (DIDL メタデータ)、外部録画の視聴 (Direct Play / Remux)、外部ライブの BackendProvider 化、EPGStation の DLNA MediaServer 公開
- バックエンド: Operator と Service の健全性共有 (IPC)、Warm / Hot Standby、Dual Recording、論理チャンネルの重複表示抑止
- 話数単位の再生位置引き継ぎの画面接続 (EpisodePlaybackPositionUtil は実装済み)
- 欠番・品質補完、ヒートマップ、話数単位視聴履歴、キャプチャライブラリ、保存ポリシー
- Media Session の nexttrack / アートワーク接続
