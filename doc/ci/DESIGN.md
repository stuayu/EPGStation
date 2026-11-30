# CI/CD 設計契約 (指示役が確定。各担当はこれに従い、変える必要があれば報告に書く)

## 原則
1. 一度ビルド・検証した成果物を Release で再利用する。再ビルドは最後の手段で、そのときも main の共通キャッシュを使う。
2. キャッシュは速度のためだけ。未命中でも通り、検査は省略しない。node_modules は lock・package.json・.npmrc・OS image・arch・node と npm の完全な版が一致するときだけ共有し、復元後に lock との一致と native addon の動作を検査する (不一致なら npm ci)。.venv / 秘密情報は保存しない。
3. permissions は既定 `contents: read`。checkout は `persist-credentials: false`。外部 Action は pins.md の SHA 固定 + バージョンコメント。`${{ }}` の利用者入力を run に直接展開せず env 経由。`pull_request_target` は使わない。
4. 全 job に timeout-minutes。再利用 workflow は `on: workflow_call` のみ。

## ファイルの担当 (他担当のファイルを編集しない)
| 担当 | ファイル |
| --- | --- |
| A | `.github/workflows/{ci,nightly}.yml`, `_web.yml`, `_test.yml`, `_build.yml`, `.github/actions/**`, `scripts/ci/{detect-changes,summary}.js`。`build-validation.yml` と `mobile.yml` は ci.yml へ統合して削除 |
| B | `package.json` / `package-lock.json` / `client/package.json` の scripts、tsconfig、`scripts/` 直下 (create-build-manifest.js を除く)、`src/model/update/**` (ビルド手順の呼び出しが変わる場合のみ)、`test/` の CI 用テスト |
| C | `mobile/package.json`・lock、`mobile/android/**`、`.github/workflows/_android.yml` |
| D | `mobile/ios/**`、`.github/workflows/_ios.yml`、`scripts/ci/ios-*` |
| E | `Dockerfile.*`, `.dockerignore`, `.github/workflows/{_docker,docker}.yml`, `scripts/ci/docker-*` |
| F | `.github/workflows/release.yml`, `scripts/create-build-manifest.js`, `scripts/ci/{release,artifact}-*` |
| G | `dlna-sidecar/**` (製品コードは変更しない), `.github/workflows/_sidecar.yml` |
| H | `.github/workflows/security.yml`, `.github/dependabot.yml`, `doc/ci/OPERATIONS.md` |

## npm scripts (B が用意。他担当は呼ぶだけ)
`lint` (検査のみ) / `lint:fix` / `format:check` / `format` / `typecheck` / `compile` / `build-server` (dist 掃除 + compile のみ。ソースを書き換えない) / `build-client` / `build` / `build-win`。
`test:ut` `test:ita` `test:itb` は従来どおり compile 込み。`test:ut:run` `test:ita:run` `test:itb:run` は dist 済み前提で compile しない (カバレッジ 80% は test:ut:run でも有効)。

## 再利用 workflow の入出力
- 共通入力 `ref` (string, 既定 github.sha)。checkout は必ずこの ref。
- `_web.yml`: client を 1 回だけ build → artifact `web-dist` (client/dist、retention 3 日)。
- `_test.yml`: compile 1 回 → artifact `server-dist` を共有し lint / format:check / ut / ita / itb / mysql migration。
- `_build.yml`: 入力 `ref`, `web-artifact`。3 OS で server + Mirakurun を build し、artifact **`release-<os>`** (os = ubuntu-latest / windows-latest / macOS-latest) に `EPGStation-<os>.7z`, `Mirakurun-<os>.7z`, `build-manifest.json`, `SHA256SUMS` を入れる (`compression-level: 0`、main は retention 30 日、それ以外 3 日)。**.git・node 以外の秘密・実 config を含めない** (現行 Release と同じディレクトリ構造。`EPGStation/` `Mirakurun/`)。7z は `-mx=3` から実測で決める。
- `_android.yml` / `_ios.yml`: 入力 `ref`, `web-artifact` (同じ run の web-dist を使う)。
  - iOS は同じ macOS ランナーでビルドを完了してから Simulator を起動し、ビルド直後のアプリをスモークテストする。
  - アプリの artifact (保持は main 30 日、それ以外 14 日): `android-debug-apk` (Secret の固定鍵で署名し証明書を照合。鍵の登録は管理者が `scripts/android-signing-setup.sh` で 1 回行う。Secret が無い run は `android-debug-apk-throwaway-key`) / `ios-apps` (`EPGStation-ios-simulator.zip` と未署名の `EPGStation-ios-unsigned.ipa`。実機へ入れるには利用者自身の署名が必要)。
- `_sidecar.yml`: 入力 `ref`。
- `_docker.yml`: 入力 `ref`, `push` (bool)。distro x arch の 4 job → digest を artifact `docker-digest-<distro>-<arch>` に保存。`push: false` は build + smoke のみ。
- `ci.yml` 最後の job **`gate`** (表示名は PR と main だけ `CI Gate`、それ以外は `CI Gate (branch)`。`if: always()`): 必要 job が success または意図した skipped のときだけ成功。main では `gate` の成功が Release での再利用条件。

## キャッシュキー
- npm: `.github/actions/node-install` が node_modules (`modules-v1-…`、CI・Release・nightly で共通) とダウンロード (`npm-…`) を扱う。node_modules の保存は main と同じリポジトリの PR (PR の分はその PR からしか読めない)。Mirakurun は lock を持たないためダウンロードだけを revision と package.json で保存する。
- Gradle: gradle/actions/setup-gradle のみ (`cache-read-only: ${{ github.ref != 'refs/heads/main' }}`)。手動 cache を重ねない。
- SwiftPM: `swiftpm-${{ runner.os }}-${{ runner.arch }}-xcode<ver>-${{ hashFiles(Package.resolved, Package.swift) }}`、restore-keys は xcode<ver> まで。
- pip: setup-python `cache: pip`。
- Docker: gha `scope=<distro>-<arch>`、`mode=max` (npm ci の層まで)。書き込みは main のみ。
- 保存は原則 main のみ (restore / save を分離)。タグの run が読めるのは main のキャッシュだけである点に注意。

## Release の再利用条件 (F)
同一 SHA・main への push による ci.yml の成功 run・`CI Gate` success・head repository が本リポジトリ・manifest の os/arch/node/npm/lock hash/Mirakurun revision/ビルド設定 hash 一致・SHA256SUMS 一致。**欠損・期限切れ・条件不一致 → 再ビルド。チェックサム不一致 → 失敗 (公開しない)。**

## Docker タグ (E)
main → `main`, `main-<distro>` / 正式版 → `<ver>`, `<ver>-<distro>`, `<distro>`, (debian は) `latest` / alpha・beta・rc → `<ver>`, `<ver>-<distro>` のみ。`latest` と `<distro>` は、既存の正式タグの中で最大の版のときだけ更新する。タグ付けは全 4 digest の検証後に imagetools で行う。

## 版の判定
形は `X.Y.Z-stuayu[-YYMMDD][(-alpha|-beta|-rc)...]` を `src/util/VersionUtil.ts` の規則に合わせて `scripts/ci/release-version.js` (F が作成、E も使う: `classify(tag)`, `compare(a, b)`) で判定する。素の semver 比較・文字列比較をしない。

## 改善前の実測 (2026-10〜11 の既存 run)
build 1,690〜2,449 秒 (成功時) / Release 1,942 秒 / Docker 584〜1,380 秒 (1 回 21,654 秒でキャンセル)。内訳は baseline-steps.txt。

## 重点 (実測に基づく)
- Windows の `Install all` (server + client の npm ci) が 1,427〜1,526 秒で全体の約 8 割 (Linux 63〜88 秒)。git 参照の依存 (client: mpegts.js, dplayer, web-bml, mpeg2toh264, aribts, css / server: mirakurun, web-bml, aribts, css, webworkify-webpack) の取得・梱包が主因。ログでは git 依存の梱包 (gitignore-fallback 警告) の前後に 90〜450 秒の無出力が並ぶ (どの依存が何秒かは未確定)。
- よって **3 OS の build job は client の npm ci をせず** `web-dist` artifact を展開する。client/node_modules は配布物に入れない (実行時に不要)。`_build.yml` は server の npm ci の所要時間を git 依存とそれ以外に分けて Job Summary へ出し、次に原因を確定できるようにする (`npm ci --timing` 等)。
- 圧縮 155〜510 秒: `-mx=9 -md=256m` をやめる。
- Docker に timeout が無く 21,654 秒の run があった。
