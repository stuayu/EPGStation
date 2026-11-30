---
name: visual-regression
description: Playwright で実ビルド画面の画像回帰を検証し、視覚差分と DOM の操作可否を評価するときに使う。
---

# visual-regression

## 適用条件

見た目の回帰カバレッジを加えるとき、または既存のスナップショットが変化したとき。

## 事前確認事項

CI のブラウザ、フォント、テーマ、ビューポート、ロケール、時刻、フィクスチャを確認する。

## 実装手順

画面の状態と読み込み完了を待ってキャプチャする。差分画像と DOM の位置・寸法・操作を調べる。意図した差分だけをレビューして同じ環境で基準を更新する。

## 禁止事項

スナップショットを一括更新して差分を見落とさない。閾値を広げて重なりや操作不能を隠さない。

## 典型的な失敗パターン

フォント待ちやアニメーションで再実行ごとに画像が変わる。ページ全体が収まって見えるが開いたメニュー内のボタンを押せない。

## 検証コマンド

リポジトリルートで実行する。

```bash
npm --prefix test/e2e test
```

## 完了判定

再実行で結果が安定し、意図しない見た目と DOM 上の破損をそれぞれ確認できる。

## 参照ファイル

- [doc/development/TESTING_POLICY.md](../../../doc/development/TESTING_POLICY.md)
- [doc/development/RESPONSIVE_UI.md](../../../doc/development/RESPONSIVE_UI.md)
- [test/e2e/README.md](../../../test/e2e/README.md)
