---
name: performance-review
description: 通信量、CPU、メモリ、処理時間、再生・更新の負荷や解放を測定して性能回帰を調べるときに使う。
---

# performance-review

## 適用条件

性能に関わる改修や、遅延・二重取得・メモリ増加・再生断の性能レビュー。

## 事前確認事項

固定入力、対象端末や OS、測定時間、測定項目、ウォームアップ、許容値を定義する。

## 実装手順

変更前後を同じ条件で複数回測り、要求件数・バイト数、CPU/RSS、初回描画または初回フレーム、停止回数、離脱後の残存資源を記録する。揺らぎも残す。

## 禁止事項

平均だけで長時間の停止を隠さない。録画や視聴中の本番に負荷を掛けない。資源上限を上げるだけで原因を隠さない。

## 典型的な失敗パターン

表示内容が同じでも自動更新が多重化する。初回が速くてもセッション終了後にプロセスやメモリが残る。

## 検証コマンド

リポジトリルートで実行する。

```bash
node tools/playback-harness/run.js --help
```

## 完了判定

入力・試行回数・測定時間と修正前後の値を示し、対象外の OS・端末・動作条件を記録する。

## 参照ファイル

- [doc/development/TESTING_POLICY.md](../../../doc/development/TESTING_POLICY.md)
- [tools/playback-harness/README.md](../../../tools/playback-harness/README.md)
