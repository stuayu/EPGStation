---
name: native-player
description: Capacitor の Android/iOS プレイヤー選択と、ライブ・外部録画・録画・オフライン素材の再生を実機確認するときに使う。
---

# native-player

## 適用条件

ネイティブプレイヤー利用条件、フォールバック、再生制御、ゲートウェイ連携の変更。

## 事前確認事項

OS、ソース、コンテナ、コーデック、認可、実際の再生ルートと利用できる操作を表にする。

## 実装手順

再生状態と機能をルートに接続し、最初の映像、音声、再生位置、連続再生、バッファからの復帰、選択後の操作、離脱時の解放を実機で測る。

## 禁止事項

外部録画へ通常録画の videoFileId を流用しない。利用できない操作を表示しない。Web UI の API URL をアプリ向けに分岐しない。

## 典型的な失敗パターン

ブリッジが応答しても Web 再生へ落ちる。端末で映像だけ黒い。終了時にプレイヤーや上流要求が残る。

## 検証コマンド

リポジトリルートで実行する。

```bash
node tools/playback-harness/run.js --help
npm --prefix client run build
```

## 完了判定

対象の Android/iOS とソースの組み合わせごとに実再生を判定し、未所持の端末や未検証ルートを記載する。

## 参照ファイル

- [doc/development/PLAYBACK_POLICY.md](../../../doc/development/PLAYBACK_POLICY.md)
- [doc/mobile/test-plan.md](../../../doc/mobile/test-plan.md)
- [client/src/platform/NativePlayer.ts](../../../client/src/platform/NativePlayer.ts)
