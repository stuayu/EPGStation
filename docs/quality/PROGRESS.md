# 進捗と再開位置

基準 `f1e2a182`（ローカルと origin/main の一致を開始時に確認）。ユーザーの Android 作業差分を保護した。修正は作業ツリーにあり、[台帳](backlog.yaml) の修正コミット欄は未採番。

- 緊急対応を先行し、録画移動、エンコード差し替え、バックアップと復元、視聴履歴、IndexedDB、オフライン保存キュー、ディスク HLS、DLNA 完了通知、依存ライブラリを変更した。
- 予約・録画、認証、API 契約、クライアントの既存回帰試験を再実行する。個別の検証は [検証記録](TEST_RESULTS.md) を参照。
- 次に実行するのは既存 MySQL マイグレーションの中断再試行、バックアップの残り参照表と MySQL の同時書き込み、録画移動後の回収である。QC-009 の匿名枠は SQLite で修正・確認した。MySQL 実サーバーを用意できる場合は復元の途中失敗を SQLite と同じ入力で測る。
- 残る予約の競合、WebSocket と認可境界、プレイヤーの停止・再読み込み、GUI の個別操作は [計画](PLAN.md) に従って調べる。実機制約は [検証の制約](BLOCKERS.md) に記録した。

```sh
git status --short -b
npm run compile
npm run test:ut:run
npm run test:ita:run
npm run test:itb:run
npm run lint
npm run format:check
npm run build-client
CI=1 npm --prefix test/e2e test
node tools/ai-governance/sync.mjs --check
```
