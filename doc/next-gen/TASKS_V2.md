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
- **外部録画の再生 (P0-04)**: 対象は非保護リソースだけ。DTCP 保護コンテンツの再配信は利用者の判断待ち
- **シーク索引 (P2-01/02)**: `src/model/recorded/seekIndex/`。部品を先に検証し、配信への配線は別タスク。索引が無い・古いときは従来の推定へ戻る
- **キャプチャ Worker (P2-06)**: 保存結果 (EXIF バイト列) を変えない。失敗時は従来経路で同じ 1 枚を保存する
- transport 型は既存の `mpegts | mmt-tlv | mp4 | other` を使い、重複定義しない

## 状態

| ID | 担当 | 状態 |
| --- | --- | --- |
| P0-01 | 指示役 | 完了 |
| P0-02 | 指示役 | 未着手 (隔離 E2E で実施) |
| P0-03 (サーバ) / P0-06 / P2-01・02 (部品) | Codex Terra medium | 実装中 |
| P2-06 | Codex Luna medium | 実装中 |
| P0-04・05・07〜11、P2-03〜05・07・08 | Haiku medium | 調査中 (未実装の裏取り) |
| P1-01〜10 | Haiku medium | 調査中 (更新 SHA の選定) |
| P3 / P4 / P5-01 / P6-01 | Haiku medium | 調査中 |
| P0-12 | 指示役 | 各統合時に更新 |
