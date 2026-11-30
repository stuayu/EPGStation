# 開発基盤の棚卸し

比較対象はリモート main と作業開始時の HEAD が一致した `26a02f4fc0d6f063e74d24528dd9468400b995de`。
既存の Android ローカル変更は今回の対象外。

| 対象 | 確認結果と移行 |
| --- | --- |
| CLAUDE.md / AGENTS.md | CLAUDE.md に実機ガード、再生、番組表、UI、Service Worker などの追記が先行していた。共通本文を生成し、既存の詳細を [実装時の注意点](IMPLEMENTATION_NOTES.md) に移した |
| .agents/skills / .claude/skills | 各10件を別々に管理していた。Vue のフィールドコールバック例と委譲先変更の指示を解消し、.agents 側を正本、.claude 側を生成物とした |
| .codex/skills | Claude 側に向くシンボリックリンクだった。Codex に .agents/skills を直接認識させる構成へ移行した |
| .codex/agents | implementer の「テストは存在しない」を解消。implementer / scout ともに Luna を明示 |
| .claude/agents | Haiku の委譲定義が複数あり、個別の検証条件が共通規約と分かれていた。検証条件は共通規約へ集約 |
| PROJECT_OVERVIEW.md / testing.md | アーキテクチャ、落とし穴、node:test/DI、実機計測の既存資料。作業分野ごとの規約と相互に参照する |
| tools/playback-harness | watch、シーク、音声、オフライン、failover 等の計測基盤。実機・メディアの検証を引き続き担当する |
| .github/workflows | Web、サーバ検査、OS 別ビルド、モバイル、Docker、リリースを再利用 workflow で運用。PR / main の Gate と再ビルド時のリリース検証へ規約・Playwright を統合した |
| ルート / client / mobile の package.json | ルートは compile・lint・UT/ITA/ITB、client は vue-tsc と Vite、mobile は Capacitor。Playwright は専用の lockfile で管理し、既存ツールチェーンを維持した |

## 規約を更新する手順

1. 共通本文は [COMMON_RULES.md](COMMON_RULES.md)、スキルは .agents/skills、分野別手順はこのディレクトリで編集する。共通本文のリンクは生成先であるリポジトリ直下から解決する。
2. `node tools/ai-governance/sync.mjs --write` で生成し、`node tools/ai-governance/sync.mjs --check` と `node --test tools/ai-governance/sync.test.mjs scripts/ci/*.test.js` を実行する。スキル削除時は対応する同期先を確認して削除する。
3. 参照先の検査対象は Markdown の相対リンクと単独行のインポート。コード片・コマンド中のパスや外部 URL の有効性はレビューで確認する。
4. CI が規約や UI のジョブを失敗または必須条件でスキップした場合、CI Gate を失敗させる。GitHub のマージには既存 `CI Gate` を必須ステータスチェックとするルールが必要になる。運用設定の読み取り確認と Hosted Runner 実行は作業ツリーでの検証と区別する。

## リリースと GitHub 設定

再利用できるのは同一 SHA で規約・UI を含む CI Gate が成功した成果物。再ビルド時は両ジョブを検証してから公開へ進む。新ゲート導入前のタグを新しいワークフローで再公開しようとした場合は、検証に必要なファイルがない旨を先に通知する。

2026-11-30 の読み取り確認では main の必須ステータスチェックは取得できなかった。GitHub 上でマージを拘束するには、反映後に `CI Gate` を main のルールで必須に設定する。
