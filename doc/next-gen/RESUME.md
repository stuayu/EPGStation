# 再開手順 (2026-11-28 14:45 JST 時点で Haiku・Codex とも利用上限で中断)

上限のリセット: Haiku 18:20 / Codex 18:27 (JST)。基点コミット 32f80e7d (feature/next-gen-platform)。
途中の変更はすべて未コミットで worktree に残っている。**消さない**。

## Codex worktree (/Users/ayumu/prog/EPGStation-wt/<name>、タスク文は scratchpad/codex/<name>.md)
途中まで書いて中断したもの。再開は同じ worktree で「前回のタスク文 + 途中の差分があるので続きから仕上げる」と指示して codex exec を流し直す。
- capture-exif (EXIF 生成・読取。ほぼ完成、テスト実行前)
- comment-sched (実況の共通描画スケジューラ。BaseVideo 置換途中)
- dlna-sidecar (Python sidecar。骨格のみ)
- live-buffer (バッファプロファイル。設定・適用途中)
- quality-icon (録画品質アイコン。途中)
- series-episodes (話数単位表示。API 途中)
- review-fix1 (共有受信上限・実況無通信のレビュー指摘修正。途中)
- review-fix2 (固まり検出のレビュー指摘修正。未着手)
- ts-health (統合済み。worktree は削除してよい)

## Haiku worktree (/Users/ayumu/prog/EPGStation/.claude/worktrees/agent-<id>)
Agent の worktree は統合前の基点で作られることがあるので、Codex 用に 32f80e7d から作り直し、途中の差分を移してから Codex で続ける。
- agent-ac3056f4cdf9ef8da: W2-BACKEND-S1 (src/model/backend/ を作成途中)
- agent-a83ca7e0b741e801d: W2-DLNA-CLIENT (src/model/dlna/ を作成途中、基点 4073d875)
- agent-aa5551eec506ed0d7: W2-SESSION-SERVER (未着手)
- agent-ad91319a76310fad6: W2-SERIES-REPAIR (未着手。series の API パスは各ハンドラの inline apiDoc で定義、という調査メモあり)

## 統合後に着手するもの
FIX-R3 (放送回分離のレビュー指摘 6 件、scratchpad/codex/review-series.report.md)。LiveStreamBaseModel の source error リスナを processManager.create より前に付ける (Haiku レビュー指摘、指示役が直す)。
