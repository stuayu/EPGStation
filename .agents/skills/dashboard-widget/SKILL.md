---
name: dashboard-widget
description: ホーム画面のウィジェット、レイアウト、表示状態、配置の永続化を追加・変更するときに使う。
---

# dashboard-widget

## 適用条件

Dashboard の部品、データ取得、並び替え、既定レイアウトや保存設定を変更する場合。

## 事前確認事項

ウィジェットレジストリ、組み込みレイアウト、レイアウト検証、同期経路と利用できる表示条件を追う。

## 実装手順

既存定義に登録し、変更前の保存レイアウト、既定値・非表示・並べ替え・復帰を確認する。予約や放送時刻を扱う部品は対象データと更新の起点を定義する。

## 禁止事項

画面や端末ごとに業務ロジックを複製しない。保存済みの配置を黙って上書きしない。

## 典型的な失敗パターン

ウィジェットがレジストリだけに存在してホームに出ない。再読み込みで順序が消える。通信がなくても時刻の経過で変わるべき表示が残る。

## 検証コマンド

リポジトリルートで実行する。

```bash
npm run test:ut
npm --prefix client run build
```

## 完了判定

現行画面から操作し、保存・再読み込みとデータの読み込み・空・失敗・更新を確認する。

## 参照ファイル

- [doc/development/UI_DESIGN_SYSTEM.md](../../../doc/development/UI_DESIGN_SYSTEM.md)
- [client/src/views/Dashboard.vue](../../../client/src/views/Dashboard.vue)
- [src/shared/dashboard/DashboardWidgetRegistry.ts](../../../src/shared/dashboard/DashboardWidgetRegistry.ts)
