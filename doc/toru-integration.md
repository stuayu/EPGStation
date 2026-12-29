# トル数サーバー統合

本書はトル数機能のサーバー側契約と永続化を記録する。トル数データは外部サービスから直接録画開始処理で取得せず、Toru コアが管理する最新の正常キャッシュを参照する。

## 録画スナップショット

`recorded` に `toruCount`、`toruHighlightBase`、`toruCapturedAt` を保存する。トル数 0 は取得済みの有効値で、未取得は 3 列を `NULL` にする。`toruCapturedAt` は元データの正常取得時刻であり、録画開始時刻と混同しない。既存録画を推測値で埋めない。

現在の `toruCount` と `toruHighlightBase` は全国集計値を保存する。全国集計への切り替え前に保存した録画は、当時のその局の値であり、全国計へ置き換えたり再計算したりしない。

SQLite / MySQL / PostgreSQL の migration は同じ nullable 列を追加する。録画 API は値がある場合だけこれらを返す。コアキャッシュが stale なら録画時点情報として保存しない。

## 有効化と認証情報

管理者でログインし、サーバー設定の **設定ファイル → トル数 (Torne)** から、正規に取得したユーザー名・パスワード・モバイル認証情報・ユーザーID・デバイスID・バージョンを入力して保存する。入力した値はサーバーの DB に暗号化して保存し、再表示や API 応答では伏せ字にする。保存後に EPGStation を再起動すると Operator と Service の両方へ反映される。

設定ファイルの `torne` でも指定できる。既存の環境変数設定は項目ごとに優先する。認証情報が6項目揃うと既定で有効になる。

```sh
EPGSTATION_TORNE_USERNAME=...
EPGSTATION_TORNE_PASSWORD=...
EPGSTATION_TORNE_MOBILE_ID_AUTH=...
EPGSTATION_TORNE_USER_ID=...
EPGSTATION_TORNE_DEVICE_ID=...
EPGSTATION_TORNE_VERSION=...
```

各項目の意味は設定画面の項目の説明に出ている。保存前に **接続テスト** で入力中の値を試せる。値は保存されず、伏せ字のままの項目は保存済みの値を使う。認証有効時は管理者だけが実行でき、認証無効時は全利用者が実行できる。結果は「接続できました」「認証に失敗しました」「通信に失敗しました」のいずれかと理由の種類だけで、入力値や Torne の応答は表示もログにも出さない。連続した実行は 1 分以上あけること。保存後の反映には再起動が必要で、設定画面の再起動の案内から「更新」タブの再起動へ進める。

うまくいかないときは次を確認する。
- 6 項目すべてが入っているか (1 つでも空だと接続しない)
- 値の前後に余分な空白や改行が入っていないか
- 「認証に失敗しました」が出る場合は、ユーザー名とパスワード、モバイル認証情報が同じ組で入っているか
- 「通信に失敗しました」が続く場合は、EPGStation を動かしている機器がインターネットに出られるか

停止するには画面の「トル数連携を有効にする」をオフにするか、`EPGSTATION_TORU_ENABLED=false` を設定する。既存の `true` は引き続き使える。6項目のいずれかが未設定・空の場合や、フラグに未対応の値を指定した場合は通信しない。

連携の状態は `/api/schedules/toru-status` の `setupState` で返す。`ready` は有効で認証情報が揃っている状態、`disabled` は利用者が無効にしている状態、`unconfigured` は有効だが認証情報が未入力・復号できない状態を表す。`enabled` は `setupState === 'ready'` と同じ意味で、従来どおり残す。画面は `unconfigured` と `disabled` で文言を分ける。管理者が見るときは「サーバー設定を開く」導線 (`/settings/system?tab=config&keyword=トル数`) を出し、一般ユーザーには管理者への案内だけを出す。保存直後は起動時に読んだ状態のまま表示されるため、再起動後に `ready` へ変わる。資格情報はログへ出さない。キャッシュは `data/toru-cache.json` に一時ファイルから rename する方式で保存し、Operator が生成、Service が読み取る。キャッシュ破損・読み書き失敗・Torne 障害は録画や起動を止めない。

初回取得は Operator 起動後の EPG 更新完了を待って開始する。以降は成功時3時間、失敗時15/30/60/180分で再試行し、手動更新は15分間隔。EPG 更新完了時はキャッシュの再照合だけを行う。手動更新 API は `POST /api/schedules/toru-refresh`、データは `/api/schedules/toru-counts` と `/api/schedules/toru-ranking`、状態は `/api/schedules/toru-status` で取得する。

地上波は地域番号 10〜62 を順に取得する。構成チャンネルの有無では対象地域を絞らず、存在しない地域や応答が失敗した地域は飛ばして他地域の取得を続ける。1 地域以上を取得できればその部分データを保存し、すべて失敗したときだけ更新失敗として再試行する。更新間隔と直列取得は変えない。BS / CS は Torne が返す全国値をそのまま使う。

地上波の全国計は、番組名・開始・終了・説明が一致する同時ネット番組をまとめて算出する。番組名と説明は全角 / 半角、空白、`[字]`・`[解]`・`[デ]`・`[二]`・`[新]`・`[再]`・`[終]` などの番組記号差を正規化して比較する。時差放送は時刻が異なるためまとめない。地域応答をまたいで同じ `(serviceId, eventId)` が現れる場合は、その最大値を 1 回だけ数え、局ごとの値を合算する。局数はこの合算に含めた局数を表す。EPG に登録されていない局は番組を照合できないため全国計に含められない。

応答の `count` は全国計、`stationCount` は全国計に含めた局数、`localCount` はこの局の地域別トル数を表す。`highlightBase` / `ratio` / `popularityLevel` は全国の番組グループ分布で判定する。`localHighlightBase` / `localRatio` / `localPopularityLevel` は従来どおり地域ごとの全レコードの分布で判定する。広域局が複数地域で一致する場合は最大 `localCount` を採用し、その値を持つ地域の統計を使う。同値なら先に照合した地域を使う。人気度の段階境界 3 / 6 / 12 は維持する。追加された地域別 API 項目は省略可能で、旧クライアントとの互換性を保つ。

キャッシュの `schemaVersion` は 2。既存の version 2 キャッシュも起動時に保存済み `regionalRecords` と現在の EPG を使って再照合し、地域別人気度を再構築する (Torne への追加取得はしない)。version 1 のキャッシュは読み込まず、起動後または次の通常更新で取り直す。

## 番組検索

`POST /api/schedules/search` は `toruSort` (`popularity` / `toruCount`)、`toruDisplayMode` (`national` / `local`、省略時 national)、`toruRegionId`、`toruGroupId` を受け付ける。Toru ソート時は通常の検索候補をすべて取得し、選択した集計範囲の値で並べ替え・地域/グループ絞り込みをした後に `limit` を適用する。トル数未取得の番組はトル数順検索に含めない。ルール検索の入力型・通常検索順は変更しない。

## API

`GET /api/schedules/toru-counts` は任意の `programIds` (カンマ区切り、最大500件) と `regionId` を受け付ける。地域指定は従来どおり、その地域の局に属する番組を拾い、返す `count` は全国計とする。`toruRegionId` を使う番組検索でも地域内の局の番組を拾う。未取得番組は items に含めず、0 は count=0 で返す。対応放送波は GR / NW1〜NW40、BS、CS に限り、BS4K や SKY などを BS / CS へ読み替えない。ランキングウィジェットの既定ソートは全国計のトル数順。保存済みの人気度順・放送開始順は維持し、画面に現在の順位指標を表示する。

ランキング API は `toruDisplayMode` (`national` / `local`、省略時 national) と、`startAt` / `endAt`、放送グループ、地域、genre、無料放送、放送中の除外、予約カテゴリ (`reserved` / `unreserved` / `conflict` / `skipped` / `duplicate`)、sort、offset、limit を受け付け、フィルターとソート後にページングする。トル数順と人気度順は選択した集計範囲に基づく。`groupBroadcasts=true` は番組名・説明・放送開始・終了が一致する異なる局の同時放送をページング前に集約する。代表局も選択した集計範囲の値で選び、応答の `broadcasts` に局別の番組時刻・全国計・局ごとのトル数・予約状態を残す。説明または時刻が異なる番組は集約しない。期間は express-openapi が数値へ変換しないため、サーバが数字の文字列を数値に直してから判定する (数字として読めない値は 400)。並べ替えと絞り込みは番組エンティティとトル数だけで行い、番組詳細 (`getSchedule`) はページに載る番組だけ取得する (期間内の全番組へ取得を掛けると 1 週間分で約 50 秒かかっていた)。予約と録画状態は番組IDをまとめて検索し、N+1 の状態照会はしない。`recordingStatus=completed` の録画だけを `recorded` とし、失敗・部分録画・中止・状態不明は `unknown` にする。ランキングの未取得値は `toru: null`。

手動更新は管理者のみ。認証情報不足・機能無効は 503、15 分内の再要求は 429、上流取得失敗は資格情報や応答内容を含めず 502 とする。更新中の同時要求は同じ更新 Promise を共有する。

## 検証

`test/ita/recorded-toru-snapshot-migration.test.js` が SQLite の up/down/up、既存行の NULL 維持、0 の保存、および MySQL/PostgreSQL の SQL 形状を確認する。`test/ita/toru-ranking-batch-query.test.js` は実 SQLite で録画状態の番組 ID 一括検索を確認する。PostgreSQL migration SQL は形状検査であり、PostgreSQL サーバ実行は未検証。`test/ut/torne-environment.test.js` は環境変数による既定有効化・明示停止と6項目必須を fixture で確認する。`test/ut/toru-count-manage-model.test.js` は同時手動更新の共有と15分制限を fixture で確認する。`test/ut/toru-api-model.test.js` は地域・放送波・番組 ID のフィルター、ランキングの予約一括照会とページ条件を確認する。`test/ut/recorded-toru-snapshot.test.js` は API の 0 / 未取得の区別、`test/ut/toru-schedule-search.test.js` は limit 前ソートを確認する。

## クライアント UI

番組表・人気番組ランキング・検索・予約・録画済み・視聴画面がトル数を表示する。判定と表示の純粋関数は `client/src/util/ToruDisplayUtil.mjs`、キャッシュは `client/src/util/ToruCountCache.mjs`、ランキング条件は `client/src/util/RankingQueryUtil.mjs` にある。取得は `ToruApiModel` (`/api/schedules/toru-counts` / `toru-ranking` / `toru-status`) と共有の `ToruState` が行い、同じ番組を重複取得しない。

- **未取得と 0 トルを区別する**。キャッシュに無い番組は未取得で、0 トルは有効値として表示する。通信失敗時は既存の表示を消さず、未取得を未予約として描かない。
- **集計範囲**はブラウザーの `ToruDisplaySettingStorageModel` に保存し、番組表メニュー「トル数の表示」で national (既定) / local を選ぶ。local は `localCount` と地域別の人気度を使う。録画済みの `toruCount` / `toruHighlightBase` / `toruCapturedAt` は録画時点の全国値として保持し、表示設定の対象外。
- **番組表**は選択した集計範囲を表示し、既存の番組 DOM 索引 (`programDomIndex`) を使って対象要素だけを更新する (`GuideState.applyToruCounts()`)。番組表の再生成は行わない。セルの背景色は人気度で変えず、アイコン・数値・左端の細いアクセントで示す。放送時間 15 分未満の番組は省く。
- **予約状態**は `ReservationSummary` の列挙で扱う。競合・スキップ・重複は正常予約として描かない (`ReserveStatusChip`)。番組表の既存 class (`reserve` / `conflict` / `skip` / `overlap`) は `summaryFromReserveType()` で同じ列挙へ写す。
- **ランキング** (`/ranking`) の絞り込み・並び替え・ページングはすべてサーバ側。画面は 20 件ずつ、最大 100 件まで読み込む。詳細・予約は既存の `ProgramDialog` を使う (予約状態は `toDialogReserve()` で渡す)。
- **検索** は `ScheduleSearchOption.toruSort` と集計範囲を送り、並び替えは次の検索からサーバ側で行う。取得済みページだけを並べ替えない。
- **録画済み** は録画開始時点の `toruCount` / `toruHighlightBase` / `toruCapturedAt` を「録画時 トル」として表示する。値が null の録画には何も出さず、現在値で補完しない (`RecordedToruSnapshot`、`getRecordedToruSnapshot()`)。
- **番組詳細** は national では「全国 N トル (M局計)・この局 n」、local では「この地域 n トル・全国 N トル」と表示する。ランキング・検索のトル数順と人気度順も選択した集計範囲を使う。
- 録画一覧のタイトルバーの並べ替えボタンで、通常の録画日時順と録画スナップショットのトル数順を切り替える。トル数順は DB がページ取得前に並べ、未取得を末尾、同数を録画日時・録画 ID の降順で安定させる。
- **視聴画面** は放送中・次番組のトル数を番組一覧に表示する。プレイヤー・再生処理には触れない。
- **未設定・無効・取得失敗の導線**: 人気番組ランキング (`/ranking`)、ホームの「人気番組」「注目番組」ウィジェット、番組表の「トル数の表示」ダイアログは `client/src/util/ToruSetupUtil.mjs` の `resolveToruSetupGuide()` / `resolveToruErrorLink()` で案内と導線を決める。導線の可否は `client/src/util/ServerSettingsAccessUtil.ts` (`isServerSettingsOpenable()` と同じ基準: 機能 `systemSettings` が有効かつ認証無効または管理者) で判定し、一般ユーザーには出さない。設定ファイルの検索は、セクション名に一致したとき入力欄をすべて出す (`ConfigSearchUtil.mjs`)。
- **ダッシュボードのトル数ウィジェット** (人気番組ランキング・注目の番組) は取得に 15 秒の制限時間を持つ。超えると「時間内に応答がありませんでした」と再試行ボタンを出し、読み込み中のまま止めない (`client/src/util/AsyncTimeoutUtil.ts`)。
- **更新のタイミング**: 番組表は再接続・タブの前面復帰時に全件を取り直す (10 分以内は省略)。予約一覧・ランキングは既存の `onUpdateState` (予約変更の通知) で読み込み済みの範囲を取り直す。

検証は `test/ut/client-toru-display-util.test.js`、`test/ut/client-toru-count-cache.test.js`、`test/ut/client-ranking-query.test.js`、`test/ut/client-toru-state.test.js` (偽 API を使う単体テスト。本番の取得処理には入れない)。未設定・無効の文言と導線は `test/ut/client-toru-setup-util.test.js`、状態の判定は `test/ut/torne-environment.test.js` と `test/ut/toru-count-manage-model.test.js`、設定一覧に `torne` が出ることは `test/ut/app-setting-api-model.test.js` で確認する。
