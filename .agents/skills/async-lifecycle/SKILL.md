---
name: async-lifecycle
description: 自動更新、購読、タイマー、非同期要求の競合、タイムアウトと破棄時の解放を扱う変更に使う。
---

# async-lifecycle

## 適用条件

socket、ポーリング、画面遷移、取消し、非同期ジョブ、再試行やタイマーの実装・レビュー。

## 事前確認事項

起動の所有者、終了の契機、共有状態、並列実行数、失敗時の再試行条件を確認する。

## 実装手順

登録と解除、開始と取消しを対にする。古い完了を無効化し、同時更新を制御する。手動再読込・再接続・離脱が重なる順序を、制御できる Promise や時計で固定する。

## 禁止事項

クラスフィールドの callback へ Vue の this を束縛しない。失敗を無視して永久待ちにしない。無限に再試行しない。

## 典型的な失敗パターン

遅い応答が新しい画面を上書きする。画面に戻るたびに購読が二重になる。終了後も更新要求が続く。

## 検証コマンド

リポジトリルートで実行する。

```bash
npm run test:ut
npm run test:itb
```

## 完了判定

競合する操作の結果、離脱後のタイマー・購読・リクエストの残数と再試行の上限を示す。

## 参照ファイル

- [doc/development/DATA_INTEGRITY_POLICY.md](../../../doc/development/DATA_INTEGRITY_POLICY.md)
- [doc/development/TESTING_POLICY.md](../../../doc/development/TESTING_POLICY.md)
- [client/src/views/Guide.vue](../../../client/src/views/Guide.vue)
