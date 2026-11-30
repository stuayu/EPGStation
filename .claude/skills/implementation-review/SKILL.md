---
name: implementation-review
description: 実装担当とは別のレビュー担当が、要件・実際の呼び出し、回帰と完了判定を独立に検証する。
---

# implementation-review

## 適用条件

実装の統合前に変更内容と証拠を点検する場合。

## 事前確認事項

対象コミット、差分、タスクの許可範囲、適用ゲート、再現手順とテスト結果を受け取る。

## 実装手順

要件と差分を照合し、呼び出し元・設定・旧データ・失敗・互換性をたどる。対象テストと代表的な再現を独立して実行する。報告に重大度、相対ファイル位置、再現手順を付ける。

## 禁止事項

実装担当の成功報告だけで了承しない。失敗の回避を目的としたスキップと期待値変更を許容しない。

## 典型的な失敗パターン

型チェックだけ通過し DI が未登録。窓幅が狭いとボタンが操作できない。再生エンドポイントの HTTP 200 だけで完了扱い。

## 検証コマンド

リポジトリルートで実行する。

```bash
npm run compile
npm test
npm run lint
```

## 完了判定

適用ゲートの結果と未検証事項を説明でき、要修正事項は担当へ戻して更新差分を再確認する。

## 参照ファイル

- [doc/development/DEFINITION_OF_DONE.md](../../../doc/development/DEFINITION_OF_DONE.md)
- [doc/development/AI_DEVELOPMENT_POLICY.md](../../../doc/development/AI_DEVELOPMENT_POLICY.md)
