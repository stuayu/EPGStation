# CI/CD の運用手順

この文書は CI/CD の運用者 (リポジトリ管理者) 向け。設計の正は [DESIGN.md](DESIGN.md)、Action の固定 SHA は [pins.md](pins.md)。
ここに書くのは設計で決めた内容と、その運用手順。**実装の進み具合は workflow ファイルと各 PR が正**なので、
ここに書いた workflow 名・job 名・入力名は、実際のファイルで確認してから使う。

## 1. workflow の役割

| workflow | 起動 | 役割 |
| --- | --- | --- |
| `ci.yml` | PR / main への push / 手動 | 通常の検査とビルド。最後の job `gate` (表示名 `CI Gate`) が全体の結果 |
| `nightly.yml` | 定期 | 夜間の結合テスト (ITB など) |
| `security.yml` | PR / main への push / 週次 / 手動 | 依存の脆弱性レビュー、CodeQL、actionlint、npm audit |
| `docker.yml` | main / タグ | Docker イメージの build と push (push は main とタグのみ) |
| `release.yml` | タグ push / 手動 | 3 OS の成果物を作って GitHub Release を作成 |

通常 CI と `security.yml` は独立して並列に走る。`security.yml` は通常 CI の時間を延ばさない。

### security.yml の検査

- **dependency-review** (PR のみ): high 以上の脆弱性を含む依存の追加・更新で失敗する。
- **codeql** (push(main) / 週次 / 手動): `javascript-typescript` と `python` を解析する。結果は Code scanning へ送る。
- **actionlint**: 公式配布の固定版 (`ACTIONLINT_VERSION`) を取得し、GitHub Releases の checksums ファイルで SHA-256 を検証してから実行する。
- **npm audit** (`--audit-level=critical`): server (ルート) / client / mobile の lockfile を検査する。`npm ci` は行わない。

権限は job ごとに最小にしている (既定 `contents: read`、CodeQL だけ `security-events: write`)。
すべて `pull_request` で起動し、秘密情報を参照しない。fork PR には秘密情報が渡らない。

## 2. キャッシュ一覧

キャッシュは速度のためだけに使う。キャッシュが無くても処理は通り、検査は省略しない。
`node_modules` は復元後に lock との一致と native addon の動作を検査し、使えなければ `npm ci` へ戻る。`.venv` / 秘密情報は保存しない。

GitHub の既定の保持ルール: 7 日アクセスが無いものは削除される。リポジトリ全体の上限は 10 GB で、超えると古いものから削除される。

| キャッシュ | 対象 | キー | 保存条件 | 復元条件 | 保持 |
| --- | --- | --- | --- | --- | --- |
| node_modules | `.github/actions/node-install` | `modules-v1-<OS image>-<arch>-node<版>-npm<版>-<dir>-<hash(lock, package.json, .npmrc)>` | main と、同じリポジトリの PR (PR の分はその PR だけが読める。fork・dependabot は保存しない) | 完全一致だけ。CI・Release・nightly で共通 | GitHub の既定 |
| npm のダウンロード | 同上 (node_modules が使えないときだけ復元) | `npm-<os>-<arch>-<lock hash>` | main のみ保存 | 完全一致 | GitHub の既定 |
| Mirakurun のダウンロード | `_build.yml` | `mirakurun-npm-<os>-<arch>-<revision>-<package.json hash>` | main のみ保存 | 完全一致 (lock が無いため node_modules は保存しない) | GitHub の既定 |
| Gradle | `gradle/actions/setup-gradle` | ライブラリが管理 (手動の cache は重ねない) | main のみ書き込み (`cache-read-only` は main 以外で true) | ライブラリが管理 | GitHub の既定 |
| SwiftPM | iOS の依存 | `swiftpm-<os>-<arch>-xcode<ver>-<hash(Package.resolved, Package.swift)>` | main のみ保存 | 同じ xcode 版の最新 (restore-keys は `xcode<ver>` まで) | GitHub の既定 |
| pip | `setup-python` の `cache: pip` | ライブラリが管理 | main のみ保存 | ライブラリが管理 | GitHub の既定 |
| Docker BuildKit | `type=gha`、`scope=<distro>-<arch>`、`mode=max` (npm ci の層まで) | scope ごと | main のみ書き込み (PR・タグは読むだけ) | scope が一致するもの | GitHub の既定 |

注意:
- 保存は原則 main のみ。restore と save は分ける。
- タグの run が読めるのは **main のキャッシュだけ**。保存は main のみなので、タグの run はキャッシュを保存しない。
- キャッシュの削除は利用者の判断。キャッシュが消えると次の run が遅くなるだけで、結果は変わらない。

## 3. 成果物 (artifact) の保持と期限切れ時の動作

| artifact | 作る workflow | 中身 | 保持 |
| --- | --- | --- | --- |
| `web-dist` | `_web.yml` | client の `dist` | 3 日 |
| `server-dist` | `_test.yml` | compile 済みのサーバ | 設計上は同じ run 内の共有 (保持は既定) |
| `release-<os>` (os = ubuntu-latest / windows-latest / macOS-latest) | `_build.yml` | `EPGStation-<os>.7z`、`Mirakurun-<os>.7z`、`build-manifest.json`、`SHA256SUMS` | main は 30 日、それ以外は 3 日 |
| `docker-digest-<distro>-<arch>` | `_docker.yml` | イメージの digest | 既定 |

`release-<os>` は `compression-level: 0` で保存する (7z を二重に圧縮しないため)。

### 期限切れ・欠損時の動作

- **期限切れ・欠損・条件不一致**: 再利用せず、Release で再ビルドする。失敗にはしない。
- **チェックサム不一致**: 失敗させ、Release を公開しない。再ビルドで隠さない。

Release が成果物を再利用するための条件 (すべて満たすこと):
1. 同一 SHA。
2. main への push による `ci.yml` の成功 run。
3. `CI Gate` が success。
4. head repository が本リポジトリ (fork の成果物は使わない)。
5. `build-manifest.json` の os / arch / node / npm / lockfile hash / Mirakurun revision / ビルド設定 hash が一致する。
6. `SHA256SUMS` が一致する。

## 4. Release の手順

版の形は `X.Y.Z-stuayu[-YYMMDD][(-alpha|-beta|-rc)...]` (例: `2.17.0-stuayu-261013`。`v` は付けない)。
版の判定は `scripts/ci/release-version.js` の `classify()` / `compare()` で行い、素の semver 比較や文字列比較はしない。

### 手順 1: dry run

1. 対象の SHA で `CI Gate` が success になっていることを確認する。
2. 本番用のタグを切る前に、release.yml の手動実行 (`workflow_dispatch`) で dry run を行う。dry run の入力名は実装を確認して指定する:
   ```bash
   gh workflow view release.yml --yaml | sed -n '/workflow_dispatch/,/^[a-z]/p'
   ```
   dry run の入力が実装されていなければ、タグを切る前に検証する手段が無い。その場合は先に release.yml へ dry run を実装する。
3. dry run の結果を確認する:
   - 3 OS の `release-<os>` artifact が揃っている。
   - `SHA256SUMS` の検証が通っている。
   - 版の判定 (`classify`) と Docker タグの計画が想定どおりである。

### 手順 2: 本番

1. 版のタグを main の確認済み SHA に付けて push する:
   ```bash
   git tag 2.17.0-stuayu-261013 <確認済み SHA>
   git push origin 2.17.0-stuayu-261013
   ```
2. release.yml の実行を待つ:
   ```bash
   gh run list --workflow release.yml --limit 3
   gh run watch <run-id> --exit-status
   ```
3. Release が作られ、添付ファイルと `SHA256SUMS` が揃っていることを確認する:
   ```bash
   gh release view 2.17.0-stuayu-261013 --json tagName,isDraft,isPrerelease,assets --jq '{tagName,isDraft,isPrerelease,assets:[.assets[].name]}'
   mkdir -p "$HOME/Downloads/epgs-check" && gh release download 2.17.0-stuayu-261013 --dir "$HOME/Downloads/epgs-check" --pattern 'SHA256SUMS' --pattern 'EPGStation-ubuntu-latest.7z'
   ```
   ダウンロードした `SHA256SUMS` で検査する場合は、同じディレクトリで `sha256sum -c SHA256SUMS` を実行する (macOS は `shasum -a 256 -c SHA256SUMS`)。

チェックサム不一致は公開を止める理由になる。Release を手で編集して直さない。

## 5. Docker タグの規則

| 版 | タグ |
| --- | --- |
| main | `main`、`main-<distro>` |
| 正式版 | `<ver>`、`<ver>-<distro>`、`<distro>`。debian だけ `latest` も付ける |
| alpha / beta / rc | `<ver>`、`<ver>-<distro>` のみ |

- `latest` と `<distro>` は、既存の正式タグの中で最大の版のときだけ更新する (古い版の再ビルドで戻さない)。比較は `compare()` を使う。
- タグ付けは全 4 digest (distro x arch) の検証後に `docker buildx imagetools` で行う。

## 6. 利用者が GitHub 設定で行う操作

**ここに書いた操作は指示役・利用者が手で行う。この文書を読んでも自動では実行されない。**

1. **`main` のブランチ保護 (ruleset) で必須チェックを `CI Gate` にする。** `CI Gate` は ci.yml の最後の job で、必要な job が成功した場合だけ成功する。個々の job を必須にすると、job 名の変更で保護が外れる。
2. **PR の dependency-review を必須にする** (任意)。`security.yml` の `dependency-review` は PR でだけ動く。
3. **Settings > Code security で Dependency graph を有効にする。** dependency-review は依存グラフが無いと動かない。
4. **Settings > Code security で CodeQL の "Default setup" を無効にする。** `security.yml` の高度な設定と二重になり、結果が衝突する。
5. **Dependabot alerts と Dependabot security updates を有効にする。** 更新 PR の頻度は `.github/dependabot.yml` で制御する。
6. **Settings > Actions > General で fork PR の workflow 実行を承認制にする** (外部からの PR で workflow を走らせる前に確認するため)。
7. **既定の GITHUB_TOKEN 権限を読み取りにする。** workflow ごとに権限は明示しているので、これは保険。

コンテナの公開先は GitHub Container Registry (ghcr.io) だけで、認証は実行ごとの GITHUB_TOKEN を使う (Docker Hub の認証情報は持たない)。ほかの認証情報を追加する場合は、使う job にだけ渡し、main とタグの run からだけ読めるようにする。この点は設計 (DESIGN.md) に明記されていないため、設定時に確認する。

## 7. 性能の測り方

計測は `gh` で run の時間を取り、Job Summary と合わせて比べる。ログは期限で消えるため、比較用の数値は計測後すぐに記録する。

### 共通: 直近の run と job の時間を取る

```bash
# 直近の main の run
gh run list --workflow ci.yml --branch main --limit 10 \
  --json databaseId,headSha,conclusion,event,createdAt,updatedAt \
  --jq '.[] | [.databaseId, .headSha[0:8], .conclusion, .event, .createdAt, .updatedAt] | @tsv'

# 1 run の job ごとの開始・終了
gh run view <run-id> --json jobs \
  --jq '.jobs[] | [.name, .conclusion, .startedAt, .completedAt] | @tsv'

# 1 run の step ごとの時間 (Install / Compress の内訳を見る)
gh run view <run-id> --json jobs \
  --jq '.jobs[] | .name as $j | .steps[]? | [$j, .name, .startedAt, .completedAt] | @tsv'

# 完了まで待つ
gh run watch <run-id> --exit-status
```

### 測るシナリオ

| シナリオ | 前提 | 操作 |
| --- | --- | --- |
| Cold | キャッシュを全部消す | 下の「キャッシュの削除」で全削除し、`gh workflow run ci.yml --ref <branch>` |
| Warm | 同じ SHA で再実行 | `gh run rerun <run-id>` (キャッシュが効く) |
| 依存変更 | lockfile だけ変える | lockfile を変えたコミットを push し、run の時間を取る |
| ソースのみ変更 | 依存は変えない | `src/` のコメントだけ変えたコミットを push し、run の時間を取る |
| Artifact 再利用 | main の `CI Gate` 成功後にタグ | タグ push 後の release.yml の Job Summary で「再利用」か「再ビルド」かを確認する |

各シナリオは 3 回ずつ取り、中央値を記録する。Cold は 1 回目だけを使う。
記録は `SHA`、`run-id`、job 名、所要秒数、キャッシュ命中の有無 (`gh run view <run-id> --log | grep -i 'cache'`) をそろえる。

`gh workflow run` と `gh run rerun` は run を実行する操作。計測時だけ行い、通常の作業では使わない。

## 8. キャッシュの削除

```bash
# 一覧 (最終アクセスの新しい順)
gh cache list --limit 100 --json id,key,ref,sizeInBytes,createdAt,lastAccessedAt \
  --jq '.[] | [.id, .key, .ref, .sizeInBytes, .lastAccessedAt] | @tsv'

# キーで絞る
gh cache list --key npm --limit 100

# 1 件削除 (ID またはキー)
gh cache delete <cache-id>
gh cache delete <cache-key>

# 特定のブランチのキャッシュだけ
gh cache delete --all --ref refs/heads/<branch>

# 全削除 (Cold 計測の前だけ)
gh cache delete --all --succeed-on-no-caches
```

キャッシュを消しても結果は変わらない。次の run が遅くなるだけ。

## 9. 古い成果物の整理方針

- artifact は保持期限で自動的に消える。手で消す必要は通常ない。
- **Release の再利用は main の最新成功 run の成果物を使う。** その run の成果物を消すと、次の Release は再ビルドになる (失敗はしない)。
- run を消すと、その run の artifact も消える (`gh run delete <run-id>`)。古い run をまとめて消す場合も、main の最新成功 run は残す。
- GitHub Container Registry 上の古い digest の整理は、この設計 (DESIGN.md) に含まれていない。必要になったら別途決める。
