# テスト方針

`node:test` ベース。テストは `dist/` の JS を `require()` する。通常の `test:ut` / `test:ita` / `test:itb` は先に `npm run compile` を実行する。
テストコード自体は **JavaScript (`.test.js`)** で書く。

| レベル | コマンド | 置き場所 | 対象 |
| --- | --- | --- | --- |
| UT | `npm run test:ut` | `test/ut/` | 純粋ロジック。**行カバレッジ 80% がゲート** |
| ITA | `npm run test:ita` | `test/ita/` | 実 sqlite でのマイグレーション、複数モジュールの結合 |
| ITB | `npm run test:itb` | `test/itb/` | 外部 API 契約・通信系 (ローカルスタブサーバを使う) |

- `npm test` = UT + ITA。**コミット前に必ず通す**
- `npm run test:ci` = UT + ITA + ITB
- コンパイル済みの `dist/` を共有するときは `npm run test:ut:run` / `test:ita:run` / `test:itb:run` を使う。UT の 80% ゲートは同じ。
- `npm run lint` と `npm run format:check` は検査のみ。修正はそれぞれ `npm run lint:fix` と `npm run format`。`npm run typecheck` は出力せず型検査し、`npm run build-server` は `dist/` を消去してコンパイルする。

## 手動・実機計測: playback harness

`tools/playback-harness/` に、実サーバと実録画ファイルを要求する再生計測ハーネスを置く。UT / ITA / ITB とは別レベル。`npm test` と CI へは含めない。

測定対象は、再生停止回数・最長停止、録画 m2tsll の前方 / 後方シーク、シーク後の `buffered` / `readyState` / 受信バイト、画質切替時間と DPlayer 要素二重化、`.dplayer-ptime`、実況コメント同期、HLS の ARIB 字幕 `emsg`、canvas 字幕描画、iPad/WebKit の音声候補、ManagedMediaSource 経路、録画連続・並列相当ストレス。

前提は稼働中の EPGStation、実在する `videoFileId` / `recordedId`、実録画ファイル。ハーネスはサーバを起動・停止せず、`config/config.yml` も変更しない。Playwright 系シナリオは任意依存の `playwright-core` と対象ブラウザが必要。依存を `package.json` へ追加しないため、CI の通常依存へ実機ブラウザを持ち込まない。HLS `emsg` の確認だけは `curl` + `ffprobe` で完結し、ブラウザ不要。

`video.currentTime` が進むことは映像が出ている証拠にならない。黒画面でも時刻だけ進む場合があるため、ブラウザシナリオは `video` 要素を canvas へ描画し、輝度の最大値で真っ黒フレームを、平均輝度のサンプル間差分で画面変化を判定する。`videoWidth === 0` や描画取得失敗も不合格とする。

入口は次の1つ。`--help` はサーバ不要でシナリオ一覧を表示する。合否は終了コード `0` (PASS)、`1` (しきい値不合格)、`2` (引数・依存不足) で返す。

```sh
EPGSTATION_BASE_URL=http://<server-host>:8888 \
node tools/playback-harness/run.js --help

EPGSTATION_BASE_URL=http://<server-host>:8888 \
node tools/playback-harness/run.js watch \
  --video-file-id <video-file-id> --recorded-id <recorded-id> --duration 300

EPGSTATION_BASE_URL=http://<server-host>:8888 \
node tools/playback-harness/run.js m2ts-seek \
  --video-file-id <video-file-id> --recorded-id <recorded-id> \
  --streaming-type m2tsll --mode 0 --browser chromium
```

シナリオごとの目的・合否条件・しきい値は [`tools/playback-harness/README.md`](../tools/playback-harness/README.md) に記載。

## 規約

- 新機能は実装と同じコミットにテストを含める。新規モジュールを足したらテストも足す (足さないとカバレッジゲートで全体が落ちる)
- 不具合修正は、**先に再現するテストを書いてから**直す
- 外部サービスへは実アクセスしない。HTTP は `test/support/HttpStubServer.js` またはプロバイダ固有のスタブを使う
- DB マイグレーションを含む変更は、`test/ita` で **sqlite** の up / down を検証する (対応 DB は sqlite / mysql のみ)
- テスト名は「何が保証されるか」を日本語で書く

## DI クラスのテスト

DI クラスはコンストラクタ引数を**位置指定**で組み立てる (inversify のコンテナは使わない)。
`require('reflect-metadata')` を DI クラスの `require` より前に置くこと。

**依存を追加するときは引数を末尾に足す。** 途中に挿入すると、位置指定で組み立てている既存テストが
別の引数を別の役割で受け取り、静かに壊れる。

書き方の詳細は Skill `write-tests` (`.claude/skills/write-tests/SKILL.md`) にまとまっている。

## Mirakurun 録画ストリーム試験

`test/support/MirakurunRecordingStub.js` は `/api/services/<id>/stream` を受け、各接続へ順番にシナリオを割り当てる。`sendThenReset(nPackets, partialBytes)` は TS パケットと指定バイト数の断片を送って接続を切り、`sendThenEnd` は正常 EOF、`sendAndHold` は停止まで応答を保持、`status(503)` は指定 HTTP status を返す。`tsPackets(n, { pid, cc, conn })` の payload には接続番号とパケット通番が入り、`X-Mirakurun-Priority` も記録する。停止時は保持中のレスポンスを destroy してからサーバを閉じる。

`test/support/RecorderHarness.js` は実物の `RecordingStreamCreator` と `RecorderModel` を組み立て、Mirakurun クライアントの host / port をスタブへ向ける。録画 DB はメモリ実装、録画先はテストごとの一時ディレクトリ。記録係から `emitStartRecording` / `emitFinishRecording` / `emitRecordingFailed` の回数と引数を確認できる。使用例は `test/itb/recorder-reconnect-baseline.test.js` を参照。保持ストリームを含む場合も harness の `stop()` を呼び、接続と一時ファイルを片付ける。

## 機能フラグ

`featureFlags` は **opt-out** (未指定 = 有効)。テストで「無効」を表すときは `featureFlags: {}` ではなく、
該当キーに `false` を明示する。

## AI 開発基盤と UI 品質ゲート

規約・スキルの生成物は `node tools/ai-governance/sync.mjs --check` で検査する。
Playwright の手順は [UI テスト](../test/e2e/README.md)、必須条件と判定は
[テスト規約](development/TESTING_POLICY.md) と [完了判定](development/DEFINITION_OF_DONE.md) を参照する。
GitHub の `CI Gate` は PR と main で規約検査と UI テストの成功を要求する。
画面テストではビルド済みクライアントを使い、スタブの結果と実機の再生結果は個別に報告する。


### ヘッドレス Chromium 音声出力の切り分け

通常のE2Eは音声出力経路を変更しない。音声デバイスが利用できない環境では `EPG_E2E_FAKE_AUDIO=1 npm --prefix test/e2e test -- --project=chromium --workers=4` を比較用に実行できる（Chromium の --disable-audio-output）。映像の変換・表示・時刻進行の検証条件は維持するが、実際に音声が出ることは確認しない。通常試験の失敗を隠さず別々に結果を記録する。MPEG-2再生位置試験の失敗時にはmediaイベントとbuffered/readyState/errorをtrace添付に記録する。
