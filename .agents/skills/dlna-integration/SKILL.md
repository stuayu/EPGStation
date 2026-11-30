---
name: dlna-integration
description: DLNA 機器探索・外部録画・配信・転送を調べ、DTCP-IP の認証・認可・コピー制御とセッションの整合性を維持する。
---

# dlna-integration

## 適用条件

外部機器との探索、録画一覧・メタデータ、再生可否、ストリーム、転送、切断処理の変更。

## 事前確認事項

機器、探索・キャッシュ、サイドカー、配信、プレイヤーのどこで観測された症状かを記録する。模擬環境と実機の証拠を分ける。

## 実装手順

探索・一覧・再生可否・配信を別々に観測する。再生開始と停止時のセッション数、異常終了・再接続・タイムアウト・背圧を確認する。

## 禁止事項

認証・認可・コピー制御を回避しない。本再生の前にストリーム GET でセッションを作って切断しない。ログに認証情報を含めない。

## 典型的な失敗パターン

取得したメタデータを配信済みフレームと誤認する。試行と本再生が競合する。切断後も上流が送信を続ける。

## 検証コマンド

リポジトリルートで実行する。

```bash
npm run test:itb
node tools/playback-harness/run.js --help
```

## 完了判定

模擬機器で通信と解放を立証し、対象機器で映像・音声・再生進行・離脱後の解放を測る。実機条件が揃わなければ未検証とする。

## 参照ファイル

- [doc/development/PLAYBACK_POLICY.md](../../../doc/development/PLAYBACK_POLICY.md)
- [doc/development/SECURITY_POLICY.md](../../../doc/development/SECURITY_POLICY.md)
- [test/itb/dlna-playback-proxy.test.js](../../../test/itb/dlna-playback-proxy.test.js)
