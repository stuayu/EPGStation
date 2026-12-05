EPGStation は日本の DTV 録画管理ソフトウェア。Windows と県外地上波（NW1〜NW40）を含む既存の利用経路を維持する。

## 作業と権限

- 着手時に既存コード、実際の利用経路、テスト、影響範囲を確認する。[プロジェクト概要](doc/PROJECT_OVERVIEW.md)と[実装時の注意点](doc/development/IMPLEMENTATION_NOTES.md)は変更箇所に該当する節を読む。
- 共通コンポーネント・型・ユーティリティを再利用する。既存機能や設定との互換性を保ち、根本原因と同型の不具合を調べる。暫定値の直書き、エラーの握り潰し、未実装の操作の表示、検証を通すための無根拠な期待値変更を禁止する。
- 正常系、異常系、境界、競合、再試行、後片付けを確認する。API、DI、設定、DB、配信の変更はそれぞれ該当スキルを使う。
- 実環境の `config/config.yml`、`data/`、`logs/`、`recorded/`、秘密情報、作業中の差分を保護する。指示役の明示承認なくコミット、プッシュ、本番反映、動作中サーバの起動・停止、Issue/PR の投稿や close をしない。ローカルのビルド、テスト、修正の反復と、隔離したスタブでの検証は進めてよい。
- アプリ (Capacitor の Android / iOS) の事象を指摘されたら、必ず Android と iOS の双方で、同じ事象が起きるかを確認して対応する。片方だけ再現した場合も、もう一方は同じ処理を読み、起きない根拠か修正を示す。実機・エミュレータ・Simulator で確認できなかった側は、未検証として報告する。
- 実機へのブラウザ自動操作は [読み取りガード](tools/test-server-guard/proxy.mjs) を使用し、操作前の状態を記録する。読み取りでもストリームを起動する経路がある。実機再生・録画・機器状態に影響する計測は個別承認を得る。認可・コピー制御を維持し、資格情報と利用者データをログ・fixture・成果物に入れない。[セキュリティ規約](doc/development/SECURITY_POLICY.md)

## 適用スキル

該当するものだけを開く。正本は `.agents/skills/<name>/SKILL.md`、Claude は同期済みの `.claude/skills/` を使う。

| 作業 | スキル |
| --- | --- |
| API・設定・DB | `add-api-endpoint`、`add-config-option`、`db-migration` の該当項目 |
| 画面・コンポーネント追加 | `add-client-page` |
| UI 設計・表示幅・視覚回帰・デザインレビュー | `ui-design-system`、`responsive-ui`、`visual-regression`、`design-review` の該当項目 |
| ホーム・番組抽出・人気ランキング | `dashboard-widget`、`epg-data-integrity`、`ranking-integrity` の該当項目 |
| 再生・外部機器・アプリ内再生 | `debug-playback`、`dlna-integration`、`native-player` の該当項目 |
| 自動更新・非同期処理・負荷計測 | `async-lifecycle`、`performance-review` の該当項目 |
| テスト・修正後の横展開・差分レビュー | `write-tests`、`sweep-similar-bugs`、`implementation-review` の該当項目 |
| 本番反映・Issue・Codex 委譲 | `deploy-production`、`handle-github-issue`、`delegate-to-codex` の該当項目 |

## 運用と完了条件

- [AI 開発規約](doc/development/AI_DEVELOPMENT_POLICY.md)に沿って対象ファイルと検証条件を明示し、独立する作業を分担する。Claude の上位モデルが統括する。Codex への委譲は環境で確認した Luna を使い、難度に応じて推論強度を上げるか再分割する。Haiku 5.5 は範囲の明確な作業に medium を基本として使う。同じファイルの並行編集を避け、実装と最終レビューの担当を分ける。
- [完了判定](doc/development/DEFINITION_OF_DONE.md)の G0〜G8 を適用する。修正前の再現・回帰ケース、実装、静的検証、機能検証、該当するブラウザ・実機検証、独立レビュー、文書更新の証拠を残す。適用外の理由も記録する。
- コード変更では `npm run compile`、`npm run lint`、`npm test`、変更に対応したテストを揃える。通信変更は ITB、クライアント変更は `npm run build-client` と実ブラウザを追加する。再生変更は [playback-harness](tools/playback-harness/README.md) と対象端末の映像・音声・再生位置・後片付けを測る。
- 挙動変更は [変更ログ](doc/changelog-fork.md)、設計変更はプロジェクト概要、API は `api.yml` と `api.d.ts`、設定は設定マニュアルと両テンプレート、配信は配信ガイド、セットアップは対象 OS の手順を更新する。文書更新が不要なら理由を報告する。
- 必須検証を揃えた場合のみ SUCCESS。未完了または未検証は PARTIAL、環境・権限・依存で先へ進めない場合は BLOCKED。日本語で相対パス、検証コマンド、測定値と修正前後の差、未検証項目を報告する。

共通規約の正本は `doc/development/COMMON_RULES.md`。生成は `node tools/ai-governance/sync.mjs --write`、検査は `node tools/ai-governance/sync.mjs --check`。
