# ビルド済み Web UI の検証

リポジトリのルートで実行する。

```sh
npm --prefix client run build
npm --prefix test/e2e ci
npm --prefix test/e2e exec playwright -- install chromium webkit
npm --prefix test/e2e test
```

CI は同じ run で生成した `web-dist` を利用する。Playwright は `127.0.0.1:41739` で静的ファイルだけを配信する専用サーバーを起動し、終了時に停止する。API をブラウザ内でスタブし、外部通信・サービスワーカー・Socket.IO を遮断する。既存設定、録画、データベース、実機は検証に使わない。未定義の API 呼び出しと JavaScript の未処理例外は失敗にする。

| 検証 | 観測する結果 |
| --- | --- |
| Chromium の録画一覧、320〜1920 CSS px の標準 10 幅 | 長い日本語タイトルが描画される。意図しないページ横スクロールがなく、並べ替えボタンを押すと表示が変わる |
| Chromium と WebKit の iPhone SE、iPhone 14 Pro、iPad Mini | 長い外部機器名と製造元が重ならない。機器と長いフォルダ名のボタンがビューポートに収まり、空フォルダを開いて戻れる |
| 設定取得の 503 応答 | 理由と再取得ボタンが表示され、正常応答へ戻すとサーバー設定への導線が復旧する |
| Chromium の設定画面、390px ライト、1280px ダーク | 保存済みテーマを表示し、承認済み PNG と比較する |

## 視覚比較

比較には macOS arm64 の Chromium を使う。ローカルの基準画像は macOS 27.0.1（26A434）で作成し、CI は同じ系統の `xcode-27` イメージで実行時の OS 版をログに残す。Playwright とブラウザの版はロックファイルで固定し、ロケール、タイムゾーン、表示幅、配色を指定する。画像比較時の日本語フォールバックは同梱の Kosugi フォントを追加して固定する。OS の合成・描画には差が出る場合があるため、失敗時の expected / actual / diff 画像を確認する。

通常実行では基準画像を更新しない。意図した見た目の変更をレビューした場合だけ次のコマンドで更新し、PNG を差分に含める。

```sh
npm --prefix test/e2e test -- --project=chromium-visual --update-snapshots
```

Linux ではブラウザ依存が必要な場合に `npm --prefix test/e2e exec playwright -- install --with-deps chromium webkit` を実行する。OS が異なる環境で DOM と操作だけを検証するコマンドは以下のとおり。

```sh
npm --prefix test/e2e test -- --project=chromium --project=webkit-iphone-se --project=webkit-iphone-14-pro --project=webkit-ipad
```

ローカルの HTML レポートは `test/e2e/playwright-report/` に生成する。CI の失敗時はスクリーンショット・トレース・HTML レポートを `ui-test-results` から取得できる。

## 設定・主要画面の回帰確認

端末設定は、ダークテーマの初回表示に未保存表示が出ないこと、変更を保存して再読込しても値が残ること、端末のオフラインデータ消去を確認画面で取り消せることを検証する。主要画面の起動と横幅を 320・768・1280 CSS px で確認する。スタブ環境の結果を、録画や実機 DLNA、端末プレイヤーの再生結果と区別する。
