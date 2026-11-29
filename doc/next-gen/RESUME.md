> **2026-11-29: PR #44 で main へ統合済み。以降の正本は [TASKS_V2.md](TASKS_V2.md)。以下は v1 当時の記録。**

# 再開手順 (最新: f2561231 時点、2026-11-28 19:30 JST ごろ Haiku が利用上限)

ブランチ feature/next-gen-platform (ローカルのみ、push していない)。リセット: Haiku 23:30 / Codex 23:42 (JST)。**Codex 優先** (利用者指示)。

統合済み: W1 全件、放送回分離、TS 品質監視器、ライブバッファプロファイル、録画品質アイコン (一覧・詳細・欠落秒)、バックエンド抽象段階1、キャプチャ EXIF、CaptureManager、実況描画スケジューラ、話数単位シリーズ表示、NextUp 話数単位、レビュー指摘修正 R1/R2、DLNA RPC クライアント (TS)、DLNA sidecar (Python)、再生セッション + サーバ診断、Media Session / Wake Lock / Document PiP、放送回コメント修復ツール。

## 運用 (2026-11-29 08:40 更新)
- **Codex の effort は medium / low だけ** (利用者指示)。実行: `/Users/ayumu/prog/EPGStation-wt/_tasks/run.sh <name> <model> medium` (タスク文 `_tasks/<name>.md`、作業は worktree `EPGStation-wt/<name>`)。統合: `_tasks/integrate.sh <name>` (メインをコミット済みにしてから)
- 隔離 E2E: `_tasks/e2e/` (偽 Mirakurun 41772 / 41773 = mira.js、隔離サーバ 18888 = worktree e2e、deploy.sh / start.sh / stop.sh、実 Chrome の試験 pages.js / play.js / keys.js / cut.js)。利用者の設定・DB・録画は使わない

## 実測済み (隔離環境)
17 画面 x 2 幅の描画、ライブ m2tsll / HLS・録画 HLS の再生、既存キーとキャプチャ (変更前と比較)、EXIF (Pillow で読取)、ライブの候補切替 (503: 0.05s、無データ: 10.1s)、録画の切替 (復帰 0.57s、188 境界・デコードとも異常 0)

## 実行中
- live-recover2: 自動復帰の残り (両系停止の m2tsll、無言停止、ミュート維持、画面表示)。`hard.js` で測る
- 実 Mirakurun (recisdb-proxy) での確認は real.js / start-real.sh。**利用者の共有チューナーなので、ストリームは空きを確認して短時間だけ**

## 統合後に着手
- DLNA: 外部録画のシリーズ判定 (DIDL メタデータ)、外部録画の視聴 (Direct Play / Remux)、外部ライブの BackendProvider 化、EPGStation の DLNA MediaServer 公開
- バックエンド: Operator と Service の健全性共有 (IPC)、Warm / Hot Standby、Dual Recording、論理チャンネルの重複表示抑止
- 外部機器の録画を含めた欠番・品質補完 (DLNA 録画のシリーズ紐付け後)、シリーズ保存ポリシー、重複整理
- 関数カバレッジ (79%) の回復、PROJECT_OVERVIEW.md の主要機能表の更新 (DLNA / 転送 / キャプチャ / 診断 / マルチバックエンド)
- 総合検証: test:itb、実機 (指示役)
