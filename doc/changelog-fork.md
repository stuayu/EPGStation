# フォーク版の変更ログ

stuayu フォークで加えた変更を**新しい順**に記録したもの。1 項目が「背景 → 何をしたか → 実装場所 → 注意点」の形で書かれている。

> [!IMPORTANT]
> ここは**履歴**であって現在の仕様書ではない。「今どうなっているか」を知りたい場合は先に
> [PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md) を読むこと。このファイルは
> **その機能がなぜそうなっているのかを調べるとき**に、目的の項目だけを探して読む。

## アプリのネイティブ録画再生で、全長と再生位置がずれる不具合

背景: 変換中の録画 HLS では、端末の時計の長さは配信開始位置からの変換済み分でしかありません。Android はこれで録画の全長を上書きし、10 秒送りで戻る、途中の録画が視聴済みになるおそれがありました。また古いセグメントが消えて再生窓の先頭が進むと、Android の再生位置が約 72 秒で止まったままになりました (エミュレータで 3 分半の停止を確認)。

何をしたか: 変換 HLS では全長を番組の情報のまま保ちます。Android の時計・シーク・字幕の時刻は、窓から消えた分を足した位置にそろえます。修正後はエミュレータで約 190 秒連続して位置が実時間どおり進み、終端に達しました。

実装場所: `NativePlaybackOperationUtil.ts`、`NativeVideo.vue`、`NativePlayerEngine.kt`、`PlayerClockMath.kt`。

## アプリで Web プレイヤー (DPlayer) の全画面表示が画面いっぱいにならない不具合

背景: Android の WebView は要素の全画面表示を端末へ反映しません (Capacitor が全画面要求を取り消します)。そのため全画面ボタンを押しても、映像は画面内で広がるだけで、ステータスバー・ナビゲーションバー・カメラ切り欠き部分の白い帯が残りました。iOS は全画面になりますが、全画面中に端末を回すと要素の全画面が外れ、映像の周り (セーフエリア) が白くなりました。

何をしたか: Android は全画面の出入りに合わせて、横向き・システムバー非表示・余白を黒にします (画面の回転後に Capacitor が背景色を戻すため、塗り直します)。iOS は向きとバーを変えず、余白の色だけを黒にします。エミュレータ (API 36) と iOS Simulator で確認しました。実機は未確認です。

実装場所: `WebPlayerFullscreenSync.ts`、`VideoContainer.vue`、`EpgsNativePlayerPlugin.kt`、`EpgsNativePlayer.swift`、`GatewayApp.swift`。アプリの更新が必要です。

## Android アプリのネイティブプレイヤーで HLS が再生できない不具合

背景: Android アプリの依存に `media3-exoplayer-hls` が無く、録画 (HLS) をネイティブプレイヤーで開くと `NativePlayer failed: IllegalStateException` になっていました (原因は `HlsMediaSource$Factory` の ClassNotFoundException。エミュレータで確認)。ライブは MPEG-TS を直接読むため再生できていました。

何をしたか: `androidx.media3:media3-exoplayer-hls:1.7.1` を追加しました。

実装場所: `mobile/android/app/build.gradle`。

## アプリのネイティブ再生で、複数音声の録画が「HLS の準備がタイムアウトしました」になる不具合

背景: 録画の HLS は音声が複数あると `stream{id}.m3u8` が master playlist (完成セグメントの記述なし) になります。アプリの準備待ちは録画ではこの 1 本しか見ないため、30 秒待って失敗していました (Android エミュレータで二か国語・解説放送の録画を再生して確認)。

何をしたか: 録画でも完成セグメントが揃わなければ映像の変種 `stream{id}v.m3u8` を確認します。Android・iOS 共通の処理です。

実装場所: `NativeHlsSession.ts`。回帰テスト: `test/ut/client-native-hls-session.test.js`。

## アプリで背景から戻ると映像が停止したままになる不具合

背景: アプリでバックグラウンド音声から前面へ戻ると映像を作り直すが、再生・停止の状態を引き継ぐのはネイティブプレイヤーだけだった。iOS の WebView は自動再生しないため、再生中に退避しても停止して戻った (iOS Simulator の M2TS-LL で再現)。

何をしたか:

- 作り直した WebView のプレイヤーへ、背景へ移る前の再生状態を 1 回だけ引き継ぐ (再生中なら再開、停止中なら停止)。
- iOS・Android では、WebView のライブや録画を一時停止したままホームへ戻っても、背景音声を開始しない。OS が非表示の直前に止めた場合と区別するため、画面が表示されたまま一時停止が 500ms 続いた時点でネイティブへ通知する。番組情報が更新されても停止状態を保つ。
- iOS の WebView で映像データが届いて再生ボタンの操作を待っているときに、配信開始待ちの診断が出る不具合を修正した。データが届いていない場合は従来どおり表示する。

実装場所: `NativeResumeIntent.ts`、`VideoContainer.vue`、`WatchOnAir.vue`、`WatchRecordedStreaming.vue`、`BackgroundAudio.ts`、`BackgroundAudioSession.ts`、`EpgsBackgroundAudio.swift`、`BackgroundAudioPlugin.kt`、`MainActivity.kt`。

注意点: 一時停止から 500ms 以内にホームへ戻ると、背景音声が始まる場合がある。確認: iOS Simulator と隔離した Windows サーバーの実放送で、録画 HLS・ライブ HLS・ライブ M2TS-LL・ネイティブ映像プレイヤー (ライブ) の退避と復帰を確認した。Android はコンパイル・単体テスト・lint と、エミュレータ (API 36、H.264) でのライブ HLS とネイティブ映像プレイヤーの退避と復帰を確認した。Android の HEVC 再生、Android・iOS の実機は未確認。

再生ボタンの操作を待っている (一度も再生していない) 映像のまま退避した場合も、停止として扱い、背景音声を始めない。iOS の WebView はこの状態で pause イベントを出さないため、映像が再生可能になった時点で停止していれば、ネイティブ側へ停止を伝える。

## Android / iOS アプリのネイティブ再生の、背景移行・再接続・解放の不具合を修正

背景: 録画のシークや画質切替で全画面と PiP が解除され、一時停止してホームへ戻ると音声が鳴り、背景音声なしで戻るとライブが再開せず、終了・エラー後も配信が残っていました。

変更: 読み直しの解放 (`release({ keepPresentation: true })`) は全画面と PiP を保ちます。ネイティブプレイヤーを一時停止していれば背景音声を始めず、背景音声を停止して戻れば映像も停止のままにします。前面復帰で再生が止まっていればライブ (録画の変換 HLS は 10 秒以上の非表示) を読み直します。ライブの終了・エラーは 1 / 3 / 10 秒後に 3 回まで再接続し、断念・失敗・録画の終端では配信と keep を解放します。背景音声は選択中の音声を使い、iOS は自分で有効にした audio session だけを無効にします。ネイティブ HLS の準備待ちは、ライブも録画も完成セグメント 2 本です (実機未確認のため。サーバーの READY 条件は変えていません)。視聴先の切替中に前の局の実況 ID が入る競合も直しました。

実装場所: `NativeVideo.vue`、`native/`、`WatchOnAir.vue`、`WatchRecordedStreaming.vue`、`mobile/ios`、`mobile/android`。回帰テスト: `test/ut/client-native-lifecycle.test.js`、`client-native-hls-session.test.js`。

注意点: iOS Simulator ではライブのネイティブ再生の退避・復帰を確認しました。Android はエミュレータ (H.264) でライブと録画のネイティブ再生、退避・復帰を確認しました。PiP 中の読み直し、Android の HEVC 再生、Android・iOS の実機は未確認です。Web プレイヤー (DPlayer) の一時停止への対応は、上の「アプリで背景から戻ると…」の項目を参照してください。

## Web プレイヤーの再接続・再生再開まわりの不具合を修正

背景: コード調査で、再開位置の適用前に離脱すると視聴位置が 0 で上書きされる、配信を作り直した後に停止したままになる (Safari の音声切替、復帰後の再接続)、自動再生を拒否されると再接続を繰り返す、映像の無い配信や再生できない MP4 ライブで再接続が終わらない、などが見つかりました。

変更: 再開準備前は離脱時の位置を保存しません。作り直した映像は利用者が止めていなければ再生し、拒否されたら再接続をやめて再生ボタンを案内します (録画 HLS のシーク後も同じ)。再接続中の Space による停止は利用者の操作として扱います。M2TS-LL の作り直し直後の読み込み待ちは「自動」バッファの停滞に数えません。映像フレームが無くても再生位置が進めば再接続を終えます。MP4 ライブは作り直しの失敗をまたいで音量・ミュート・再生速度を保ち、一度も再生できないまま形式・デコードのエラーが 3 回続けば理由を表示して打ち切ります。

実装場所: `client/src/components/video/` (`VideoContainer.vue`、`BaseVideo.ts` の `resumeAutomatically`、`LiveHLSVideo.vue`、`LiveMpegTsVideo.vue`、`RecordedHLSStreamingVideo.vue`)。回帰テスト: `test/ut/player-recovery-fixes.test.js`。注意点: 実機 (Safari / iOS) での確認は未実施です。

## ハードウェアエンコーダ検出の制限時間を 15 秒にし、時間切れだけ 1 回再試行する

背景: 起動直後の高負荷で QSVEncC の `--check-hw` が 3 秒を超えると QSV が「使えない」と固定され、再起動まで自動生成の配信が ffmpeg になり、BS8K は再生できなかった。変更: ハードウェア確認 (rigaya の `--check-hw`、ffmpeg の試し変換) の制限時間を 15000ms にし、時間切れのときだけ 1 回再試行する (起動できないプロセスは再試行しない)。時間切れは warn ログと検出要約の `timeout` で分かる。起動時の `detect()` 待ちは最悪で増える。
実装場所: `src/model/encoder/HardwareEncoderDetector.ts`、`HardwareEncoderProcessExecutor.ts`、`IHardwareEncoderProcessExecutor.ts`。回帰テスト: `test/ut/hardware-encoder-detector.test.js`。

## HEVC 放送波の rigaya ライブ入力だけ probe を広げ、M2TS / M2TS-LL の出力開始を早めた

背景: rigaya 系 (QSVEncC 等) は `--input-analyze 1` があっても `--input-probesize` の byte 数を読み切るまで出力を始めない。地デジ約 16Mbps の実測では、初出力は 2000000 で約 2.5 秒、8000000 で 8〜10 秒、32000000 で 20〜28 秒だった。一方 BS8K (HEVC) は 2000000 だと音声の形式が確定せず、`avout: failed to write header` が 6 回中 4 回起きた (8000000 は 4 回中 4 回成功)。

変更: 自動生成のライブ rigaya 入力は 2000000 のままとし、放送波が HEVC のときだけ、実行時にライブコマンドの `--input-probesize N` を max(N, 8000000) へ置き換える。手書き cmd と全ライブコンテナに適用する。録画ファイル入力、ffmpeg の `-probesize`、rigaya 以外は変えない。

M2TS / M2TS-LL の自動生成コマンドには `--input-analyze 1` を付け、後段 ffmpeg の解析を 0.5 秒 (`-analyzeduration 500000 -probesize 500000`) にした。これにより出力開始は約 6〜7 秒から約 2.5 秒になった (Windows 実機サーバーの地デジでの実測値)。

実装場所: `src/util/UhdStreamUtil.ts` (`raiseHevcLiveInputProbesize`)、`src/model/service/stream/base/LiveStreamBaseModel.ts`、`src/model/stream/builder/LiveCommandBuilder.ts`、`src/model/stream/StreamProfileManageModel.ts`。回帰テスト: `test/ut/live-input-probesize.test.js`、`test/ut/stream-command-builder.test.js`、`test/ut/stream-profile-manage.test.js`。

注意点: 放送波が HEVC かはチャンネル種別 (BS4K / CS4K) で判別する。`--input-probesize` を指定していない手書き cmd には何も追加しない。

## ライブ M2TS-LL の停滞への余裕と、MP4 ライブの回復を改善

背景: M2TS-LL の「バランス」は前方バッファが 2 秒を超えると末尾の 0.5 秒手前へシークするため、受信が 0.5 秒遅れるだけで停止しました (実測の前方は平均 0.7〜1.3 秒、最小 0.1〜0.2 秒)。「自動」は起動中の読み込み待ちを停滞に数え、最初の接続から一段上がることがありました。MP4 ライブ (video 要素の直接再生) は録画と同じ扱いで、配信の終了やエラーから再接続せず、再読み込みは古い配信の再生位置へシークしていました。

変更: 「バランス」と「自動」の初期段は残り 1.5 秒・上限 4 秒にします (低遅延は 0.5 / 1.5 秒、安定性と自動の上位段は据え置き)。遅延は最大で約 2 秒増える可能性があります。M2TS-LL の「自動」は一度再生が始まった後の waiting だけを数えます。MP4 / WebM のライブは、終了とエラーで指数間隔の再接続を行い、再生位置と一時停止を引き継がずに video を作り直します。

実装場所: `LiveBufferProfileUtil.ts`、`LiveMpegTsVideo.vue`、`VideoContainer.vue`、`NormalVideo.vue`、`BaseVideo.ts`、`WatchOnAir.vue`。

注意点: 端末の実機では未測定です。実放送の地上波 HEVC M2TS-LL (Windows サーバー + デスクトップ Chrome、各 55 秒を 10 回) では、2 回で約 7〜8 秒の停止と配信の作り直しが残りました。別の時間帯にサーバー出力と上流を 50 秒ずつ 8 回同時に比較した範囲では 1 秒を超える途切れは無く、原因は未確定です。BS8K の M2TS-LL は受信経路の途切れにより安定再生を確認できていません。受信が長く止まる場合の停止は残ります。追加の同時測定 (3 回) では、1 回でサーバー内の受信にも 7〜8 秒の途切れが 4 回出ました (測定元から経路上の機器への応答は途切れていません)。サーバー起動直後の回で、起動時の処理の影響は切り分けていないため、原因は未確定のままです。MP4 ライブの途中の読み込み待ちはブラウザが管理し、クライアントからは調整できません。

## ライブ HLS の起動待ちと短い GOP での保持窓を改善

背景: GOP が約 0.267 秒の場合、従来の 2 パート確定・6 セグメント公開では窓が約 3.2 秒しかなく、hls.js の 3 秒後方追従に対する取得猶予がほとんどありませんでした。

変更: ライブの完成セグメントは累積 1 秒以上、公開窓は 12 秒以上かつ 6 本以上、保持は公開窓にさらに 12 秒の取得猶予を加える時間基準にしました。異常入力向けに各 rendition の完成データを 64 本・512 MiB で制限します。パートの GOP 単位公開、録画済みとディスク巻き戻しのサーバー側の動作は維持します。ライブの TARGETDURATION は仕様の整数丸めに合わせ、約 1.068 秒セグメントで 2 秒へ増える待ちを避けます。時間の進まない入力による未完成データの蓄積にも安全弁を設けました。

起動は init と最初の完成セグメントで有効化し、複数音声では全 rendition の準備を確認します。Web の音声情報取得は開始処理と並行化し、有効化ポーリングは 200 ms から 100 ms へ短縮しました。アプリのネイティブ HLS の準備待ちは、ライブも録画も完成セグメント 2 本です。単一音声ライブは通常プレイリストへフォールバックし、存在しない `v.m3u8` だけを待つ経路も修正しました。

hls.js の目標遅延は低遅延 1 秒・バランス 1.8 秒・安定性 6 秒、自動は 1.8 → 3 → 6 秒です。各目標は PART-HOLD-BACK を安全下限にします。自動調整は既存プレイヤーへ反映し、開始時の waiting を停滞に数えません。枯渇からの再接続は、過去の正常再生を除いた連続 5 秒の無進行を根拠にします。

実装場所: `HLSMemoryStoreModel.ts`、`Fmp4Packager.ts`、`LiveStreamBaseModel.ts`、`LiveHLSVideo.vue`、`LiveBufferProfileUtil.ts`、`LiveStreamRecoveryUtil.ts`、`NativeHlsSession.ts`。秒数は公開済みメディアの端からの目標であり、放送から画面までの遅延保証ではありません。Safari / AVPlayer / Media3 の蓄積は各プレイヤーに依存します。実機の BS8K / QSVEncC による起動・連続再生は別途検証が必要です。

## Windows で rigaya 系の配信がすぐ終了する不具合を修正

背景: cmd.exe はパイプの段にある引用符なしの `C:/...` を実行できない (単独の実行は通る)。`ffmpeg` のパスを `/` 区切りで設定し、`QSVEncC` などから `ffmpeg` へパイプするコマンドは `'C:' is not recognized` で起動直後に終了していた。

何をしたか: Windows でシェル経由の起動をするとき、各段の先頭にある引用符なしの実行ファイルだけ区切りを `\` に直す。引用符で囲んだ実行ファイルと引数は変えない。

実装場所: `ProcessUtil.normalizeCmdPipelineExecutables`、`EncodeProcessManageModel.ts`。

注意点: 検証機 (i3-8100T / UHD 630) の BS8K は、この修正後も実時間に届かない (サーバーの出力は約 0.78 倍、ffmpeg の QSV では変換が追いつかず約 20 秒ごとに配信が作り直される)。

## ライブ・録画の再生で配信が残る、止まる、音声がずれる不具合をまとめて修正

背景: 画面を離れた後に配信が開始される、起動直後に終了した配信が残る、応答の無い要求で準備待ちや延長が止まる、番組や音声の切り替えで選択と実際の音がずれる、といった競合が再生経路にあった。

何をしたか:

- 配信の開始は順番待ちと開始処理にそれぞれ 60 秒の期限を設け、開始中・順番待ち中の停止を受け付ける。停止に失敗した配信は自動で再試行する。上流の応答待ちは切り替え先がない構成でも 30 秒で打ち切る。
- 配信 ID を同じプロセス内で再利用しない (開始値は乱数の int32)。異常終了で残った HLS ファイルは、サービス起動時に待ち受けポートを確保した後で削除する。
- HLS の延長要求 (keep) をライブ・録画・外部録画・アプリで共通化した。期限は 2 秒、重複させず、通信の失敗は 1 秒間隔で再送し、404 で配信の消失を通知する。
- 画面を離れた後や取り消した後に届いた開始応答は、その配信だけを停止する。ライブの音声切り替えは、新しい配信の準備ができるまで旧配信を再生し続ける。録画の音声切り替えは一時停止を保ち、失敗したら元の音声へ戻す。
- 音声トラック API に `known` を追加し、番組情報がまだ無い場合に主音声へ戻さないようにした。
- 外部録画のサービス一覧は現在の録画の応答だけを反映する。アプリの購読は部分失敗や離脱の後に残らないようにした。
- 音声が 3 本以上ある配信で、3 本目以降を選んでも主音声が鳴る不具合を直した。3 本目以降は番号を指定して配信を作り直し、「主音声 + 選んだ音声」の 2 本目を選ぶ (ライブ・録画、HLS・M2TS-LL で共通)。
- 録画 HLS の音声切り替えで、レンディションの確認中に画面を離れるとエラーになる不具合を直した。確認中のシークは目標の音声を引き継ぐ。
- 録画 HLS を終端で作り直すと中身が 0 秒の配信になり黒画面のままになる不具合を直した。開始位置を終端の 3 秒手前に抑える。

実装場所: `StreamManageModel.ts`、`LiveStreamSourceManageModel.ts`、`ServiceExecutor.ts`、`client/src/util/HlsKeepAlive.ts`、`LiveHLSVideo.vue`、`RecordedHLSStreamingVideo.vue`、`native/NativeSubscriptions.ts`、`WatchExternalDlna.vue`。

注意点: 実機、実放送、Windows の配信環境での確認は別途必要。画面ロックやバックグラウンドで延長が間引かれる影響は実測していない。

## 番組詳細の同時放送を 3 局以上で折りたたむ

背景: 全国の局を受信する環境では同時放送が数十局になり、番組の内容と予約の操作が画面の外へ押し出されていた。

何をしたか: 番組詳細の局の切り替えは、まとまり (同時放送・遅れネット確実・遅れネット候補) ごとに 3 局以上なら選択中の局だけを出し、「ほか N 局を表示」で開く。局を選ぶと折りたたみに戻る。

実装場所: `client/src/components/guide/ProgramDialog.vue`。

## 番組 ID の重複で番組表の全件更新が失敗し続ける不具合を修正

背景: Mirakurun の番組 ID は transportStreamId を含まないため、NID を再利用する CATV 事業者の番組が混ざると ID が重複する。全件更新は主キーの重複で全体を rollback し、再試行の抑制が既定で無効だったため、約 1 分おきに失敗を繰り返していた。

何をしたか: 全件更新では同じ ID の番組を後勝ちで 1 件にまとめ、警告ログを 1 回出す (差分更新と同じ結果になる)。全件更新が連続して失敗したときは 1→2→4→8→16→30 分 (上限 30 分) 待ち、`epgPolling.fullRefreshRetrySec` を指定した場合は長いほうを使う。

実装場所: `src/model/db/ProgramDB.ts`、`src/model/epgUpdater/EPGUpdater.ts`、`src/model/epgUpdater/FullUpdateDecision.ts`。

注意点: 待っている間も event stream の差分更新は続く。長い障害の後は、全件更新の再開が最大 30 分遅れる。どちらの事業者の番組が正しいかは EPGStation では判別できないため、混在そのものは番組を返す側 (recisdb-proxy) で除く必要がある。

## 番組詳細を開いたときだけ本文を表示

番組詳細ダイアログで、詳細本文が閉じた状態から見えていた不具合を修正。本文のみの番組でも詳細ボタンを表示し、展開後は既存の `ProgramText` で URL をリンク化する。

## 4K/8K の配信監視と音声切替、録画後エンコードを修正

背景: 下流の詰まりや接続前の準備が無データと誤判定され、4K では実際に除去した tsreadex を音声切替能力の判定に含めていた。録画後エンコードでは走査方式が不明な 59.94p HEVC に不要な解除処理を指定していた。

何をしたか: 入力監視で接続前と下流の詰まりを区別し、音声切替は調整後のコマンドで判定する。録画後エンコードのテンプレートは共通の走査方式判定を使う。

実装場所: `LiveTsHealthMonitor.ts`、`LiveStreamBaseModel.ts`、`PlaybackApiModel.ts`、`config/enc.js.template`、`config/enc-enhance.js.template`。

注意点: 既存の `config/enc.js` にはテンプレート変更が自動反映されない。Windows 実機と実放送での再生・変換は未検証。

## BS8K の配信がカクつく不具合と、4K/8K の記号が文字化けする不具合を直した

背景: 8K の 59.94fps は Intel UHD 630 で約 32fps しかデコードできず、変換が放送に追いつかなかった。番組名の 8K・22.2 などの記号 (U+1F19B〜U+1F1AC) は iOS のフォントに字形が無い。

何をしたか: 8K を rigaya 系で変換するときだけ、最上位の時間階層の非参照ピクチャを TS から落として 29.97fps にする (解像度は SPS で判定し、4K は変えない)。記号は `[8K]` のような表記へ置き換える。

実装場所: `src/model/service/stream/util/UhdFrameDropTransform.ts`、`src/util/StrUtil.ts`、`client/src/util/aribGaiji.ts`。

注意点: 8K の変換配信は 30fps になる。無変換の配信と録画の再生は対象外。保存済みの番組名は EPG の更新で置き換わる。

## BS4K/8K の配信で音が出ない不具合と、色が落ちる不具合を直した

背景: 4K の放送は音声が AAC LATM で、tsreadex はこれを音声と認識せず無音の AAC に差し替えていた。rigaya 系のエンコーダーは色の指定が無いと BT.2020/HLG の情報を落とす。

何をしたか: 素材が BS4K/CS4K の場合だけ、配信の開始時にコマンドを調整する。tsreadex の段とインターレース解除を外し、rigaya 系は色の指定を入力から引き継ぎ、HEVC は 10bit で出す。自動生成と手書きの両方のプロファイルに効く。地デジ・BS・CS のコマンドは変わらない。

実装場所: `src/util/UhdStreamUtil.ts`、ライブと録画の `createProcessOption`。

注意点: 入力ファイルを tsreadex に直接読ませる手書きコマンド (`%INPUT%` を含む段) は調整しない。再生画面の音声切り替えの表示は調整前のコマンドから決まるため、4K では切り替えが効かない場合がある。実機の再生は未確認。

## Gガイドで既存チャンネルの番組情報を補完できるようにした

[設定の gGuide](conf-manual.md#gガイド番組情報連携-gguide) を有効にすると、番組表に補完番組を表示する。同一局で EIT と放送時間が重なる補完番組は表示しない。放送時間未定の EIT は開始から5分だけを占有とし、後から始まる補完番組を表示する (暫定3時間は放送予定ではないため)。応答の局・番組単位の形式違いは読み飛ばして件数をログに出し、番組詳細は5分間キャッシュする。番組表と詳細で出典を示し、取得できた長文説明と出演者を詳細に表示する。公開用 ID がない場合は番組名で検索する。補完番組は表示専用。既定では外部通信を行わない。SQLite / MySQL の起動時マイグレーションで対応表と出典列を追加する。

## 番組表の ARIB 外字をバッジ化し、番組詳細にサムネイルと番組表.Gガイドのリンクを加えた

番組表セルの番組名と番組詳細のタイトルで、外字 (囲み文字) を色分けしたバッジとして表示するようにした。DB 保存形式が設定で `[字]` 形式と Unicode のどちらになるか変わるため、両方を `client/src/util/aribGaiji.ts` で同じバッジへ寄せる (対応表は `src/util/StrUtil.ts` の `enclosedCharactersConvertTable` と揃えた)。番組詳細は拡張説明を `番組詳細` ボタンで開閉し、開くと見出し・出演者・スタッフに分け直す (`client/src/util/programText.ts`)。開くときに `/program-thumbnail` でしょぼいカレンダーの放送日 Range から作品を特定し、公式サイトの og:image とリンクを出す (24 時間キャッシュ、内部ネットワーク宛ての取得は避ける)。Gガイドへのリンクは番組名の検索語だけに絞る。録画設定 (開始前通知・エンコード) はフッターの `録画設定` メニューへ寄せた。注意点: サムネイルの特定は開始時刻 ±15 分と作品名の包含判定のみで、公式サイトの Comment に `[[公式 ...]]` が無い作品は作品ページへリンクする。
## 2026-12-30: 局ロゴを同梱

- **背景**: 放送波からロゴを受信できていない局 (県外の局など) は局名だけの表示になっていた。
- **何をしたか**: KonomiTV の局ロゴ 380 枚を 16:9 にして同梱した。受信したロゴがあればそれを表示し、無ければ同梱ロゴを返す。画面設定「局ロゴの優先」で同梱を優先できる (ブラウザごと)。M3U など URL に指定が無い取得は受信優先。
- **実装場所**: `img/logos/`、`src/model/api/channel/BundledChannelLogo.ts`、`GET /api/channels/{channelId}/logo?prefer=received|bundled`、`client/src/util/ChannelLogoUtil.ts`。
- **注意点**: 受信ロゴへの切り替えはブラウザのキャッシュ (1 時間) が切れてから反映される。

## 2026-12-29: 同時放送は大規模な局を代表にする

- **何をしたか**: ランキングとホームの放送予定で、同時放送をまとめたときに表示する局を、受信できる中で一番大規模な局にした (関東広域 → 東京 → 近畿 → 大阪 → 中京 → 愛知 → 北海道 → 福岡 → 宮城 → 広島 → その他の地域 → BS → CS)。番組詳細の同時放送の一覧も同じ順で並べる (開いた局と同じ系列を先に出すのは従来どおり)。
- **実装場所**: `src/util/StationScaleUtil.ts`。地域はサービス ID の上位ビットから判定する。

## 2026-12-29: 画面評価で見つけた不具合の修正

- **人気番組ランキングの絞り込みと同時放送のまとめが効いていなかった**: `GET /api/schedules/toru-ranking` の `apiDoc` にパラメータ定義が無く、クエリが文字列のまま渡っていた。`groupBroadcasts` `isFree` `includeOnAir` `genre` `groupId` `regionId` が無視されていた。定義を追加して型変換する (実装: `src/model/service/api/schedules/toru-ranking.ts`)。**注意点**: クエリで型を使う API は `apiDoc.parameters` を必ず書く。モデルの単体テストは値を直接渡すため、この種の不具合を検出できない。
- **同時放送の局一覧**: 集約が効くと数十局が 1 枚のカードに並ぶので、「同時放送 N 局」を押すと開く形にした (`RankingItemCard.vue`)。
- **同じ番組が複数の順位に並ぶ**: 同時放送の判定が詳細・ジャンルの一致まで求めていたため、局ごとの告知文で分かれていた。全国のトル数合算と同じ基準にした (`RankingBroadcastKey.ts`。番組詳細の同時放送候補にも効く)。\n- **スマホの録画一覧**: メニューボタンが題名に重なるので、題名の右側を空けた (`RecordedSmallCard.vue`)。
- **放映中**: 読み込めないロゴは壊れた画像を出さずに隠す (`OnAirCard.vue`)。

## 2026-12-29: トル数を全国集計に変更

- **何をしたか**: 地上波は全地域の応答を取得し、番組名・説明・放送時刻が一致する同時ネット番組の局ごとのトル数を合算する。地域応答間で重複する局は二重計上しない。ランキング・検索・番組表・番組詳細は全国計を使い、番組詳細には全国計・集計局数・この局の数を表示する。録画開始時のスナップショットも全国計にする。
- **注意点**: EPG に無い局は番組を特定できないため集計対象外。時差放送は合算しない。全国集計への切り替え前に録画へ保存した `toruCount` は当時の局の値であり、全国計ではない。古い schemaVersion 1 キャッシュは使わず再取得する。
- **仕様**: [toru-integration.md](toru-integration.md)

## 2026-12-29: 録画の削除で CM 検出の判定ファイルが残る不具合を修正

- **何をしたか**: CM が 0 件でチャプターを書かなかった録画を削除すると `.cm-detection.json` が残っていた。判定 JSON は常に EPGStation が作るので削除対象にする。チャプターは書いたときだけ削除する (利用者のものは残す)。
- **実装場所**: `CmDetectionFileUtil.getOwnedSidecarPaths`。
## 2026-12-29: 広域局にトル数が表示されない不具合を修正

- **何をしたか**: 関東・近畿・中京・北海道・岡山香川・島根鳥取の広域局はサービス ID の地域番号が 1〜6 で、都府県番号 (10〜62) を前提にした照合から外れていた。データは届いているのに、系列の中で県域局だけにトル数が出ていた。含まれる都府県へ読み替えて照合し、取得する地域にも加える。
- **実装場所**: `ToruRegion.ts`、`ToruCountMatcher`、`ToruCountModel`。
## 2026-12-29: 番組表のトル数の見せ方を KonomiTV に合わせる

- **何をしたか**: 番組表のトル数を、1 行を使う表示から、時刻の行の右端に置く小さな「アイコン 1,234 トル」に変えた。多い番組 (基準値の 3 / 6 / 12 倍) だけ色と太字にする。番組詳細などの表記も「N トル」に揃えた。
- **実装場所**: `GuideState.renderToruElement`、`Guide.vue`、`ToruBadge.vue`。参考は KonomiTV の `ToruCount.vue`。

## 2026-12-29: 配信ファイルのキャッシュ禁止と、解析試験コマンドの不具合修正

- **何をしたか**: `/streamfiles` を `Cache-Control: no-store` にした。配信はファイル名を使い回すので、CDN (Cloudflare は弱い指定を 4 時間に書き換える) やブラウザに残った古い初期化セグメントを読み、ライブ巻き戻しが再生できなかった (実機で確認)。
- **解析試験コマンド**: ロガー未初期化で起動直後に終了する不具合と、終了後もプロセスが残る不具合を直し、失敗の理由を表示する。
- **実装場所**: `ServiceServer`、`HeavyAnalysisBenchmarkTool`。

## 2026-12-29: 全サービス録画の SI 保持・局名復号・Whisper/OCR 試験 CLI・巻き戻しの音声

- **何をしたか**: サブサービス切り出しでは NIT / SDT・BAT / EIT / TDT・TOT の PID を残し、`TsInfoAnalyzer` が派生 TS から局・番組情報を読めるようにした。配信とドロップ検査は従来どおり SI を除外する。サービス一覧は SDT の ARIB 文字列を復号し、名称が無い・安全に読めない場合は `サービス <serviceId>` と表示する。録画一覧 API と DLNA 外部録画が同じ復号経路を使う。
- **Whisper / OCR 試験**: `npm run benchmark-heavy-analysis -- <recordedId> <d1|d2>` を追加した。認証のない拠点でもサーバー上で試験でき、SQLite は読み取り専用、MySQL / PostgreSQL はクエリごとの読み取り専用 transaction で開く。試験中は読み取り transaction を保持せず、録画中の件数と録画開始ガードも Operator と同じ条件で確認する。合否、計測時間、CPU / GPU 使用率は Operator と同じ署名で `data/d12-analysis-benchmark.json` に原子的に保存し、稼働中 Operator が次の判定で読み込む。
- **ライブ巻き戻し**: ディスク HLS は映像と音声を 1 つの fMP4 にまとめるので、`audioTrack=all` でも主音声 1 本だけを map する。2 本入ると Chrome が初期化セグメントを拒んで再接続を繰り返した (実機で確認)。
- **実装場所**: `TsServiceFilter` / `RecordedManageModel`、`ExternalServiceProbe` / `ExternalServiceUtil`、`HeavyAnalysisBenchmarkTool` / `HeavyAnalysisGate`、`AudioTrackUtil.resolveForDiskHls`、`doc/conf-manual.md`。
- **注意点**: 実機 TS ではなく合成 TS で SI 解析を確認した。外部 Whisper / OCR、実 MySQL / PostgreSQL、GPU の実動作も未確認。sandbox では listener を開始できないため、listen を使う既存 UT / ITA は `EPERM` で失敗した。

## 2026-12-29: 字幕検索再生と録画ストリーミングのシーンサーチを修正

- **何をしたか**: 字幕検索から視聴するときに録画 ID・配信方式・mode・位置を引き継ぐ。シーンタイルの縮小画像とシーン一覧を共通化し、直接再生、録画の MP4 / WebM / M2TS-LL / Original / HLS と NativeVideo で使う。
- **時間軸と後片付け**: 録画ストリーミングは API が返す録画全体の尺と各プレイヤーの `setCurrentTime()` を使い、配信開始位置からの video 要素時間へ置き換えない。タイル未生成時は操作を出さず、DPlayer 破棄時に DOM・リスナーを解除する。シーン一覧ボタンは「詳細統計」と重なる場合に下へ移す。
- **実装場所**: `RecordedSearchMenu.vue`、`BaseVideo.ts`、`SceneSearchControls.ts`、直接再生・録画ストリーミングの各 video component。
- **注意点**: Playwright のスタブ E2E は sandbox が `127.0.0.1:41739` の listen を `EPERM` で拒否したため未実行で、字幕回帰の修正前失敗・修正後成功も未確認。実録画・実機での再生も未検証。

## 2026-12-29: 字幕索引・シーンタイルの取り込み起動と夜間バックフィル

- **何をしたか**: 取り込み TS も録画完了 TS と同じ字幕索引・シーンタイル・設定済み Whisper/OCR の対象にした。過去録画の不足分は `analysisBackfill` で夜間に新しい録画から 1 件ずつ処理できる。
- **上限と再開**: バックフィルは既定無効、既定時間帯 02:00〜05:00、既定上限 20 件/夜。録画中と時間帯外では次を開始せず、処理済み・失敗と試行数を `data/analysis-backfill.json` に保存する。字幕なしも処理済みに含める。
- **実装場所**: `EventSetter`、字幕・シーン・Heavy Analysis の適格性、`AnalysisBackfillManageModel`、`analysisBackfill` 設定と両 YAML テンプレート、`doc/conf-manual.md`
- **注意点**: 設定は既定無効。実録画での外部コマンドと長時間の運用動作はローカル単体検証の対象外。

## 2026-12-29: ライブ HLS の巻き戻し保持 (D4)

- **何をしたか**: `liveTimeshiftMinutes` (既定 0、最大 30 分) で、Web のライブ HLS セグメントを `streamFilePath` に保持する。5 GiB 未満または空き容量を確認できない場合は従来の in-memory LL-HLS へ戻る。
- **後片付けと制約**: streamId prefix で該当配信のファイルだけを終了時に削除する。ネイティブプレイヤーはシーク可能窓の時計がないため開始 API で opt-out。timeshift disk mode は LL-HLS / ARIB 字幕 ID3 / 複数音声 rendition を保証しない。
- **実装場所**: `LiveTimeshiftPolicy.ts`, `LiveStreamBaseModel.ts`, `/streams/live/{channelId}/hls`, 両 YAML テンプレート、`doc/conf-manual.md`
- **注意点**: 設定 0 の ffmpeg command と in-memory playlist はそのまま。実放送波・実端末での再生確認は未実施。
## 2026-12-29: Whisper 文字起こしと OCR テロップ検索を追加した (計画 D1 / D2)

- **何をしたか**: D1 は字幕トラックのない録画だけをローカル Whisper に渡し、D2 は C2 シーンタイルの上下帯だけをローカル OCR に渡す。由来を `subtitle` / `transcription` / `ocr` で保存し、既存の録画内検索に統合した。
- **安全・実行条件**: D1 / D2 は既定無効。外部コマンドと引数は config.yml 専用で、`spawn` の引数配列と `shell: false` で実行する。管理者専用の試験 API で番組長の半分以内と確認した設定だけを有効にできる。サムネイル・字幕索引・タイルと共有する直列キューで、時間帯、録画中件数、予約開始前のガードを適用する。
- **実装場所**: `src/model/recorded/analysis/`、`src/model/recorded/caption/CaptionIndexDB.ts`、Operator / Service IPC、`src/model/service/api/recorded/`、`client/src/components/recorded/RecordedSearchMenu.vue`
- **注意点**: 試験状況は Operator のメモリー内、合否だけは設定ハッシュと時間を `data/d12-analysis-benchmark.json` に保存する。試験 API は CPU / GPU 使用率を測らず所要時間だけを返す。字幕索引は本体 DB とは別の SQLite ファイルなので DB migration は不要。外部エンジンの導入と実録画での処理速度は利用者側で確認する。

## 2026-12-29: AI 自然文検索・番組要約・録画字幕への質問 (C7)

- **何をしたか**: 自然文を番組検索条件に変換し、番組・録画を要約し、録画字幕について質問できる `/ai-assist` 画面と API を追加した。各機能は既定で無効。送信前の確認内容と宛先を表示し、確認後の本文・宛先・モデルが変われば送信を止める。字幕は既存の `data/caption-index.sqlite` から時刻付きで間引き、上限文字数を超えない範囲だけ使う。
- **安全・上限**: API キーは設定画面から保存すると `ISecretCrypto` で暗号化し、環境変数は各項目で優先する。API キー・送信本文・応答本文はブラウザー応答やログへ出さない。自然文検索と編集後の条件は許可した検索フィールド・登録済み局 ID だけを検証して通常検索へ渡し、録画予約やルールを AI 応答だけで作らない。東京日付で全機能共通の日次上限を `app_setting` へ CAS 保存する。
- **実装場所**: `src/model/aiAssist/`、`src/model/service/api/ai-assist/`、`src/model/series/LlmTitleExtractor.ts` (共通 Chat Completions transport)、`client/src/views/AiAssist.vue`、`client/src/components/aiAssist/AiAssistDisclosure.vue`、`src/model/config/ConfigSchema.ts`、両 YAML テンプレート、`doc/conf-manual.md`
- **注意点**: 番組情報・字幕の要約結果は Vue のテキスト表示だけで扱い、検索条件もサーバーで再検証する。外部 API の実呼び出し・E2E・実ブラウザでの操作はこの変更では実施していない。
## 2026-12-29: 番組詳細から遅れネット局を選べるようにした (B1 step 3)

- **背景**: 番組表・検索・ランキングから開いた番組詳細で、系列局や受信可能な NW 局の遅れネットも録画先に選べるようにする。
- **何をしたか**: 既存の alternatives API が同時放送に加えて、対象番組の前後 8 日にある保存済み番組表を局単位で検索する。保存済みシリーズ・話数の一致を「確実」、番組名・説明・放送時間の一致を「候補」として根拠と日時を返す。録画予約の初期値は対象番組のままにする。
- **実装場所**: `ProgramAlternativesApiModel`、`ProgramDialog`、`GuideProgramDialogState`、`api.yml` / `api.d.ts`。
- **注意点**: 実ブラウザ、360px 実測、実環境での候補精度と予約操作は未検証。
## 2026-12-29: L 字放送の情報帯を切り落として映像を拡大する (計画 D5)

- **背景**: L 字放送は画面の左・下などに情報帯が出るため、映像の見える部分が小さくなる。
- **何をしたか**: 再生画面の DPlayer 設定メニューに「L 字クロップ」(オン・オフ)、切り取り量 (5〜25%)、情報帯の位置 (左と下 / 左と上 / 右と下 / 右と上) を追加した。既定はオフ。選択は端末ごとに localStorage へ保存する (同期しない)。有効のときは映像の要素だけに `transform` を当てて拡大し、字幕・コメントの層は拡大しない。
- **データ放送との関係**: データ放送が映像枠を BML ブラウザへ移している間は切り取りを外し、戻ったときに当て直す。BML 側の縮小とは重ねない。
- **実装場所**: `src/util/LShapeCropUtil.ts` (計算)、`client/src/components/video/BaseVideo.ts` (メニューと適用)、`DataBroadcastingManager.ts` (映像枠の移動イベント)、設定モデル。
- **注意点**: ネイティブ再生は映像をネイティブ側の面に描くため、Web 側の transform が効かない。切り取りはネイティブ再生では出さない。実機・実ブラウザでの見え方、字幕の位置が切り取り後の映像と合うかは未検証。
## 2026-12-29: 視聴数ランキングを追加した (計画 D6)

- **背景**: 複数ユーザーで使う拠点で、よく見られている録画を一覧したい。視聴履歴は録画ファイル単位の 1 行で、回数を持っていなかった。
- **何をしたか**: 視聴履歴に `viewCount` (視聴完了回数) を足した。位置の保存で状態が完了 (`watched`) へ遷移したときだけ 1 増やし、完了済みの行の定期保存では増やさない。加算は保存と同じトランザクションで行い、条件 `status <> 'watched'` を DB 側で判定する。`GET /api/watch-history/ranking` は録画ごとの回数を集計し、回数の多い順・最後に見た新しい順・録画 ID の大きい順で並べる。同じ回数は同順位にする (1, 2, 2, 4)。録画中の録画と回数 0 の録画は含めない。返すのは順位・回数・録画情報だけで、利用者や視聴箇所は含めない。ダッシュボードに「視聴数ランキング」ウィジェットを追加した。既定の配置には入れない。視聴履歴機能が無効なら 404 を返し、ウィジェットは「機能が無効」と表示する。
- **migration**: SQLite / MySQL / PostgreSQL に `1798700100000-WatchHistoryViewCount` を追加した。既存の完了行は 1 として数える。それ以前の回数は分からないため、既存の録画は実際より少なく出る。
- **実装場所**: `src/model/db/WatchHistoryDB.ts` (`upsert` の加算、`findViewCountsByRecorded`)、`src/model/api/video/ViewRanking.ts` (順位付け)、`src/model/api/video/WatchHistoryApiModel.ts`、`src/model/service/api/watch-history/ranking.ts`、`client/src/components/dashboard/widgets/ViewRankingWidget.vue`、`src/shared/dashboard/DashboardWidgetRegistry.ts`。
- **注意点**: 回数は「完了」の回数で、途中で止めた再生は数えない。ウィジェットは表示時に取得するだけで、録画の追加・完了の変化では自動で更新しない。実機・3 種の DB 上での migration と、ブラウザでの表示は未検証 (SQLite のみ自動試験)。

## 2026-12-29: 録画のシーンサーチを追加した (計画 C2)

- **背景**: 再生位置を画像で探し、録画のシーン一覧から移動できるようにする。
- **何をしたか**: 録画完了後、ffmpeg の単一デコードで 10 秒刻みの 320×180 WebP スプライトと JSON を生成する。通常サムネイル、字幕索引、シーンタイルは Operator の直列キューで処理し、シーンタイルを最後に置く。Windows では ffmpeg を idle 優先度で起動する。
- **再生と削除**: `GET /api/videos/{videoFileId}/scenes` と `/scenes/tile` を追加し、録画と同じ認証経路で metadata と画像を配信する。DPlayer と NativeSeekBar に縮小画像プレビュー、両プレイヤーにシーン時刻一覧を追加した。録画削除は sidecar をサムネイルと同じステージ退避・ロールバック経路に乗せる。
- **実装場所**: `src/model/operator/scene/SceneTileGenerator.ts`、`ThumbnailManageModel`、`CaptionIndexJob`、video API と再生 UI。
- **注意点**: 実録画の生成時間・CPU 負荷、ブラウザ実表示と Android / iOS の実機再生は未検証。

## 2026-12-29: 予約単位の全サービス録画 (C1-core)

- **背景**: 臨時サブチャンネルやマルチ編成へ移る番組の TS を取りこぼさないようにする。
- **何をしたか**: 手動予約と録画ルールに `recordAllServices` を追加した (既定 false)。有効な予約は物理チャンネル単位のストリームを要求し、`recording.shareUpstreamStream` が有効なら同じ backend / multiplex / priority / decode 条件の全サービス予約で上流を共有する。優先度の異なる予約は別上流とし、高い priority を低い要求へ吸収しない。バックエンド非対応または HTTP 404 の場合は本編サービスへ縮退して理由を警告ログと録画試行情報に残す。予約単位の開始・終了判定は本編サービスを使う。
- **録画後の処理**: `recorded` に全サービス録画フラグと予約時 serviceId を保存する。録画 HLS は `TsServiceFilter`、stock エンコードテンプレートは `SERVICEID` による FFmpeg program map / rigaya 入力用 TS remux、サムネイル・無音 CM 検出・TS 解析・データ放送・ドロップ検査は本編 serviceId を使う。Amatsukaze CM 検出にも serviceId を渡す。
- **DB/API/画面**: SQLite / MySQL / PostgreSQL migration、`api.yml` / `api.d.ts`、手動予約とルール編集画面を更新した。番組詳細からの手動予約も詳細設定で指定できる。録画済みメタデータの migration は既存行を通常録画 (`recordAllServices=false`) として保つ。
- **注意点**: Mirakurun / mirakc の実機で物理チャンネル stream が動くかは未確認。利用者独自のエンコードコマンドは `SERVICEID` を使わないと本編選択を保証できない。Amatsukaze エンコード連携にはサービス選択の指定口を確認できていない。

## 2026-12-29: 全サービス録画のサービス選択と切り出し (C1 7〜9)

- **何をしたか**: 録画詳細で TS 内のサービス名・映像/音声の有無・取得できた EIT 番組名と開始時刻を一覧し、再生・エンコードで使う既定サービスを変更できるようにした。選択したサービスだけを別 TS と新しい録画行へ切り出す。
- **安全性**: 切り出し元は録画 ID に紐づく VideoFile から解決し、利用者入力のパスを受け取らない。元 TS は読むだけにし、出力は排他的に新規作成する。失敗時は一時ファイル・派生ファイル・未完成の録画行を掃除する。Channel 行がまだ無い臨時サービスは TS の networkId / serviceId から channelId を構成する。
- **ルール**: `recordAllServices` は検索ルールのジャンル条件と併用できる (ルール画面の既存入力を確認)。
- **未検証**: API の実ブラウザ操作、実録画 TS でのサービス名/EIT 検出、実機再生・エンコード、失敗時の DB 応答不明を含む ITB / e2e。
## 2026-12-29: 新番組の検出と、ルールの下書き (計画 C5)

- **背景**: 新しく始まる番組を見落とさないようにしたい。ルールは利用者が確認してから登録する。
- **何をしたか**:
  - `GET /api/series/new-programs` を追加し、今から 7 日先まで (直前 1 時間の猶予つき) の新番組の候補を、作品ごとに 1 件にまとめて返す。候補は番組表の番組名の「[新]」と、保存済みの初回放送 (しょぼいカレンダーの `first`) から作る。外部への問い合わせはしない。
  - ダッシュボードのウィジェット「新番組」を追加した。各行の「ルールの下書き」は、既存の検索画面 (ルール作成) を `newRule=1`・検索語・局つきで開くだけで、ルールは作らない。
  - シリーズ詳細に「このシリーズを自動で録画」を足した。同じく検索画面をシリーズ名の検索語で開くだけ。
- **判定の決め方**:
  - 番組名は `normalizeSeriesTitle` で照合キーにし、同じ作品は最も早い放送を代表にする。検索語は `displaySeriesTitle` で作る。
  - 放送開始が「直前 1 時間〜7 日先」の範囲に入るものだけを候補にする。再放送・記号の無い番組は含めない。
  - 局名が引けないときは「局不明」と出し、ほかの局へ寄せない。
- **実装場所**: `src/model/series/NewProgramDetector.ts` (判定の純粋関数)、`src/model/api/series/NewProgramApiModel.ts`、`src/model/service/api/series/new-programs.ts`、`ProgramDB.findNewMarkedPrograms`、`SeriesDB.listFirstBroadcastsInRange`、`client/src/components/dashboard/widgets/NewProgramsWidget.vue`
- **注意点**: 通知はまだ送らない (ダッシュボードのウィジェットだけ)。ウィジェットは既定の配置に入れていないため、必要なら編集画面から追加する。番組表の取得が先行する期間しか候補は出ない。

## 2026-12-29: 今期番組のカレンダー (`/series/season`) を追加した

- **背景**: 今期のアニメやドラマを曜日ごとに並べ、録画済み・欠番の話数をひと目で分かるようにする (計画 C4)。
- **何をしたか**: `GET /api/series/season` を追加し、クール (省略時は今期) のシリーズを曜日・時刻・局ごとに返す。画面は `/series/season` で、シリーズ一覧の上部から開く。外部への問い合わせはせず、保存済みのシリーズ・放送回・録画・局の一覧だけを使う。欠番は録画一覧と総話数から `analyzeSeriesContinuity` で求める。
- **判定の決め方**:
  - クールは 1・4・7・10 月で区切る (JST の月)。
  - 放送日は JST 05:00 で切り替える。05:00 より前の放送は前日の曜日の 24〜28 時台として並べる (日曜 0:30 → 土曜 24:30)。
  - 代表の放送は初回放送 (`first` / `unknown`) のうち、(局・曜日・時刻) の件数が最も多いもの。初回が無ければ再放送・遅れ放送を含めて選ぶ。
  - 放送局の名前が引けないもの・放送予定が保存されていないものは「局不明」にまとめ、局名の近さで別の局へ寄せない。
- **実装場所**: `src/model/series/SeasonCalendar.ts` (判定の純粋関数)、`src/model/api/series/SeasonCalendarApiModel.ts`、`src/model/service/api/series/season.ts`、`client/src/views/SeriesSeason.vue`、`client/src/components/series/SeasonCalendarCard.vue`
- **注意点**: 放送予定は保存済みの放送回から求めるため、録画の解析が済んでいないシリーズは「局不明」に入る。局の保存は放送予定の取り込みに依存する。
## 2026-12-29: ライブ視聴画面から番組を録画予約できるようにした

- **背景**: 視聴中の番組を録画したいとき、番組表へ戻って探す必要があった (計画書 C6)。
- **何をしたか**: 視聴画面の番組情報パネルに「この番組を録画」を足し、既存の番組詳細ダイアログ (`ProgramDialog`) を開く。予約・取り消しはダイアログの操作で行う。録画が始まっていれば「録画を追いかけ再生」で録画の詳細 (`/recorded/detail/:id`) へ移れる。
- **実装場所**: `client/src/components/watch/WatchRecordProgramAction.vue`、`client/src/util/WatchProgramRecordUtil.ts`、`client/src/views/WatchOnAir.vue`、`client/src/components/guide/ProgramDialog.vue` (`allowNavigation` プロパティ)
- **注意点**: 視聴画面のダイアログでは「詳細・編集・ルール・シリーズ・検索」を出さない (別の画面へ移ると再生が止まるため)。再生のコンポーネントは変えていない。番組は視聴中の開始時刻で番組表から引く。

## 2026-12-29: 番組表・検索から開いた番組詳細でも同時放送の局を選べるようにした

- **何をしたか**: `GET /api/schedules/{programId}/alternatives` を追加し、番組詳細を開いたときに同時放送の局の切り替えを出す。判定はランキングと同じ (番組名・説明・詳細・ジャンル・開始・終了が一致。説明が空の番組は対象外)。
- **実装場所**: `src/model/api/schedule/ProgramAlternativesApiModel.ts`、`client/src/model/state/guide/GuideProgramDialogState.ts`

## 2026-12-29: 録画字幕の索引と検索を追加した

- **何をしたか**: 録画完了イベントから字幕抽出を 1 件ずつ実行し、`data/caption-index.sqlite` の FTS5 trigram へ保存する。字幕検索 API と録画検索メニューからの検索・該当位置再生を追加した。検索語は FTS5 のフレーズとして引用し、3 文字未満は録画 ID で絞ってから `LIKE` を使う。
- **実装場所**: `src/model/recorded/caption/`、`src/model/service/api/recorded/captions.ts`、`client/src/components/recorded/RecordedSearchMenu.vue`
- **注意点**: 録画完了時の字幕抽出は ffmpeg の ASS 出力を読む。検索から開く再生は TS ファイルを選ぶ。起動時は削除済み録画の索引行だけを掃除する。3 文字未満の検索は録画 ID 指定が必要で、過去の録画への一括索引作成は未実装。

## 2026-12-29: 同時放送の局の選択と、放映中・検索・トル数設定の改善

- **背景**: 利用者の要望 (系列局から録画する局を選びたい、トル数の設定方法が分かりにくい) と、画面の使い勝手の改善。
- **何をしたか**:
  - ランキングの局ごとの行から番組詳細を開き、同時放送の局を切り替えて予約できるようにした。番組詳細に局ロゴを出す。
  - トル数の各項目に説明を足し、管理者向けの接続テスト (`POST /api/schedules/toru-test`) を追加した。認証が無効な環境では使えない。認証情報の取得手順は載せない。
  - 番組検索に「放送中のみ」、録画一覧に「未視聴のみ」と曜日の絞り込みを追加した。録画のメニューを日本語にした。
  - 放映中画面をカードのグリッドにした (コンパクト表示に切り替えられる)。録画の放送波バッジ、視聴再開の残り時間、番組表の局ヘッダーの 3 桁番号 (既定はオフ) を追加した。
- **実装場所**: `client/src/components/`、`src/model/torne/`、`src/model/db/RecordedDB.ts`、`src/model/db/ProgramDB.ts`
- **注意点**: 曜日と未視聴の絞り込みは SQLite と PostgreSQL で確認した。MySQL の実データベースでは確認していない。

## 2026-12-27: PostgreSQL に対応した

- **背景**: 設定項目はあったが接続する処理が無く、`dbtype: postgres` は起動できなかった。
- **何をしたか**:
  - 接続を追加した。表と列の名前は小文字で作る。
  - 初期スキーマを 1 本の migration にした。それまでの PostgreSQL 用 migration は空のデータベースで失敗し、一度も使えなかったので削除した。
  - SQLite / MySQL 前提だった SQL (分単位の時間指定、手動予約の抽出、再生位置などの上書き保存、集計の列名) を直した。
  - バックアップの復元で id が変わらないように、自動採番列を identity にして、復元後に採番位置を進める。
  - 録画ダウンロード共有も使える。発行停止と監査はトリガー、同時接続数と帯域は行ロックで守る。
- **使えないもの**: SQLite / MySQL からのデータ移行ツールは無い。
- **実装場所**: `src/db/PostgresSchema.ts`、`src/db/migrations/postgres/`、`src/model/db/`

## 2026-12-27: 録画ライブラリが大きいと動画の登録が失敗する不具合を直した

- **背景**: アップロードや一時フォルダーからの移動の前に、同じ実体を指す登録済みファイルが無いかを確かめる。この確認が登録済みの全ファイルを 1 件ずつ `stat` / `realpath` していて、約 2 万件の環境では制限時間の 3 秒を超え、`RecordingFileIdentityCheckTimeout` で毎回失敗した。
- **何をしたか**: フォルダーごとに 1 回だけ一覧を読み、個別に調べるのはリンクと一覧に無い名前だけにした。
- **実装場所**: `src/model/operator/storage/ManagedVideoPathGuard.ts`

## 2026-12-27: しょぼいカレンダーへの要求で EPGStation のバージョンと配布元を名乗るようにした

- **何をしたか**: 本家とミラーへの要求の User-Agent を `EPGStation/<バージョン> (+https://github.com/stuayu/EPGStation)` にした。
- **実装場所**: `src/model/metadata/syobocal/SyobocalSource.ts`。ほかの取得先の User-Agent は変えていない。

## 2026-12-27: 番組表と録画一覧の検索に索引を追加した

- **背景**: `program` は主キー以外の索引がなく、`recorded` も開始時刻などに索引がなかったため、番組表や録画一覧の取得が全件走査になっていた。
- **何をしたか**: `program` の `startAt`、`endAt`、`channelId + endAt` と、`recorded` の `startAt`、`channelId + startAt`、`ruleId`、`programId`、`reserveId`、`isRecording` に索引を追加した。
- **実装場所**: `src/db/migrations/{mysql,sqlite,postgres}/1797600140000-AddQueryIndexes.ts` と `Program` / `Recorded` エンティティ。
- **検索条件の調整**: 番組のキーワード検索 (`ProgramDB.findRule`) は、索引を使うと全件走査より遅くなったので、`startAt + 0` / `endAt + 0` として時刻の索引を使わせないようにした。
- **録画一覧**: 件数の集計、並べ替え、ページの切り出しを `recorded` だけで DB に行わせ、関連表はページに載る録画の分だけ読むようにした (`RecordedDB.findAll`)。以前は全件を結合した結果から ID を `DISTINCT` で取り直していて、索引が効かなかった。
- **注意点**: 起動時の migration で索引を作るので、番組や録画が多い環境では初回の起動が遅くなる。

## 2026-12-26: バージョンを 2.20.0-stuayu にした

- 録画の堅牢化と録画ダウンロード共有の統合、視聴中の固まりの修正を含むリリース。アプリは 1.1 (ビルド 2)。
- 自動削除が 1 回の確認で、空きが回復するまで削除し続ける不具合をリリース前に直した。別の保存先の録画は消しても空きが増えないため、多数の録画を失うおそれがあった。以前のリリースと同じく、1 回の確認で 1 件だけ削除する。
- Windows で再生やエンコード中に強制終了すると、その録画への参照が残り、自動削除、cleanup、自動スリープが止まる。解除方法は設定マニュアルを参照。
- アプリから Tailscale の接続先へ繋がらない不具合を直した。スキームを省くと常に `https` を補っていたのを、LAN と Tailscale の直接接続は `http` にした。認証情報を使う場合も `100.64.0.0/10` と `*.ts.net` への `http` を許可する (Tailscale を切った状態では、この範囲への認証情報が暗号化されずに別のネットワークへ出る可能性がある)。iOS は `*.ts.net` への `http` を OS が止めていたので、ATS の制限を外した。
- シリーズ画面のしょぼいカレンダーへのリンク先を、ミラーサイト (`https://bangumi.stuayu.com/titles/{TID}`) に変更した。
- **更新前の注意**: エンコードキューを空にする。データベースは起動時に移行されるので、先にバックアップする。詳しくは次の項目を参照。

## 2026-12-26: 録画の堅牢化と録画ダウンロード共有を統合した

- **背景**: 別系統で開発した録画の堅牢化と録画ダウンロード共有を main に取り込んだ。取り込んだままでは、設定を書き換えていない環境の挙動が変わる箇所があった。
- **何をしたか**: 追加した制限は、指定した環境でだけ働くようにした。以下の 2026-12-13〜18 の項目に書いた既定値と食い違う場合は、この項目が正しい。
    - 未指定は従来どおり: `recording.storageAutoDeleteEnabled` (空き容量が閾値以下の間、確認のたびに保存先ごとに古い順で 1 件削除する。`false` で停止。使用中・エンコード待ち・転送中・保全中の録画だけは飛ばす)、`storageFlushOnClose` (終了時の fsync を必須にせず、10 秒で失敗扱いにしない。分割保全は常に fsync する)、`externalCommandTimeoutSec` (期限なし)、`connectTimeoutMs` (期限なし)、`tunerBusyGraceMs` (上限なし)、`reconnectJitterPercent` (0)、`dropDetailLogLimit` (無制限)、`epgPolling.preserveUncovered` (false)、`requestTimeoutMs`・`cycleBudgetMs`・`fullRefreshRetrySec` (制限なし)、`silentStreamPollingSec` (0)。
    - エンコード後の元ファイル削除は従来どおり有効。出力の登録とサイズ確認が確定した後だけ削除し、確定できないときは残す。
    - 自動エンコードの依頼が送達待ちや要確認で残っても、保護するのはその録画だけで、他の録画の削除、自動削除、ファイル整理は止めない。`concurrentEncodeNum: 0` では従来どおり依頼を捨てる。
    - 参照台帳や `better-sqlite3` が使えない場合は、警告を出して参照管理を無効にし、従来どおり起動、再生、エンコード、削除する。起動を止めるのは、別の Operator がロックを保持している場合だけ。
    - MySQL / MariaDB の migration は途中失敗後に再実行できる。TRIGGER 権限や binlog 設定でトリガーを作れない環境でも起動する (ダウンロード共有の発行だけはトリガーが必要)。
    - 録画完了の確定が繰り返し失敗する場合は12回で打ち切り、自動エンコードを要確認にして録画を閉じる。
    - 動画ファイルを削除しても、その動画を元にしない自動エンコード依頼は残る。
    - 従来と異なる点が残る。再生やエンコードで使用中の録画は、利用者の削除も拒否する。同じ録画ファイルへの削除操作が重なると後の操作を拒否する。異常終了で残った参照の保留中はスリープを抑止する。解除方法は設定マニュアルを参照。
    - 録画ダウンロード共有は既定で無効。有効にすると放送 TS も共有できる。権利を持つ録画の共有に限る。
    - 認証の判定で API と配信ファイルのパスの大文字小文字を区別しない。以前は大文字を混ぜた URL が認証を通らずに届いた。分割録画の結合開始は管理者だけが実行できる。
- **実装場所**: `src/model/operator/recording/`、`src/model/operator/storage/`、`src/model/service/encode/`、`src/model/downloadShare/`、`src/model/auth/AuthGuard.ts`
- **注意点**:
    - 更新前にエンコードキューを空にする。従来の `data/encodeQueue.json` に項目が残っていると、エンコードは保留になる (`tools/review-encode-queue.cjs` で確認して解除する)。
    - 再起動や停止の時点で実行中だったエンコードは再実行しない。ログに残るので、必要なら手動で追加する。
    - 再生やエンコードの最中に異常終了すると、その録画への参照が残り、その録画の自動削除と、cleanup・スリープが止まる。利用者の削除と録画の再開は止まらない。解除は EPGStation を停止してから `dist/RecordingReferenceMaintenance.js` で行う (Windows は `--force-review` と `--force-resolve`。[設定マニュアル](conf-manual.md) の「保留を解除する」)。
    - 再生・エンコード中の録画は、画面からの削除を受け付けない。
    - DLNA の直接配信は録画への参照を持たない。配信中の録画は削除できてしまう。
    - 実 MySQL / MariaDB、Windows、NAS、実チューナー、実 EDCB では確認していない。

## 視聴中の固まり・映像停止を直した

- **背景**: データの来ないチューナー接続を掴んだまま映像が出ない、画面ロックから戻ると止まったまま、iOS Safari で映像が出ない、という経路があった。
- **何をしたか**: ライブの上流は、10 秒データが来なければサーバ側から閉じて配信を作り直させる。画面が隠れたときの一時停止は利用者の操作にせず、戻ったら配信を作り直す。iOS の ManagedMediaSource で初期化セグメントが失われないよう mpegts.js を置換する。録画 HLS は配信がサーバで消えたら同じ位置から作り直す。終了済みの番組が返ったときの放送中一覧の取り直しは 1 秒から 10 秒にした。`stop stream` のログに停止理由を出す。
- **実装場所**: `LiveStreamSourceManageModel.ts`、`VideoContainer.vue`、`client/mpegtsAdtsPatch.js`、`RecordedHLSStreamingVideo.vue`、`OnAirState.ts`
- **注意点**: サーバの時計がずれていると番組情報の表示と予約の時刻もずれるので、時刻同期を有効にしておく。

## しょぼいカレンダーのミラーへの問い合わせを JSON だけにした

- **背景**: 作品名検索だけがミラーの `db.php` を使い、キャッシュが効きにくかった。
- **何をしたか**: 作品名検索は、ミラーの作品一覧 (6 時間保持) を作品名と略称で絞り込む。辞書の差分同期は、変わった作品が 100 件以下なら 1 件ずつ取る。放送局の対応表には、内蔵の表に無く直近 4 週間の放送が 10 件以上ある局をミラーから足す。
- **実装場所**: `src/model/metadata/syobocal/SyobocalSource.ts`、`SyobocalChannelMap.ts`
- **注意点**: 対応表が内蔵の表と食い違うときは内蔵の表を使う。放送予定の無い局を足すと、系列のキー局での代用が効かなくなる。本家に切り替わったときは従来どおり `db.php` を使う。

## Node.js 26 LTS に移行し、サポートが終了した版を自動で除外する

- **背景**: Node.js 26 が LTS になった。
- **何をしたか**: CI・Docker・devcontainer を Node.js 26 にした。`engines.node` は稼働中の環境を考えて `>=24 <27` にした。`scripts/ci/node-support.js` が nodejs/Release の `schedule.json` を見て、サポートが終了した major を下限から外す。`.github/workflows/node-support.yml` が週 1 回実行し、変更があれば PR を作る。
- **注意点**: PR の作成には、リポジトリ設定で GitHub Actions による PR 作成を許可しておく必要がある。上限と CI の major は自動では上げない。
## しょぼいカレンダーの 2026-10 の仕様変更に対応した

- **背景**: 本家の `TitleLookup` が、TID の指定を 100 件までに、`TID=*` で取れる項目を `TID` / `Title` / `LastUpdate` だけにし、`Title` による検索を終了した。作品辞書の同期と作品名検索がエラーになっていた。
- **何をしたか**: 辞書の同期は、一覧を取ってから 100 件ずつ詳細を引くようにした。作品名検索は、一覧 (6 時間保持) から部分一致で探し、当たった作品だけ詳細を引く。放送局と開始時刻から作品を特定する問い合わせは、放送日 1 日分に絞った (期間なしは古い順に 5,000 件で打ち切られる)。
- **実装場所**: `src/model/metadata/syobocal/SyobocalSource.ts`、`SyobocalProvider.ts`

## しょぼいカレンダーの取得先の既定をミラーにした

- **背景**: 本家への問い合わせを減らし、キャッシュの効く応答を使うため。
- **何をしたか**: 既定の取得先を `https://bangumi.stuayu.com/db.php` に変えた。同じ場所の JSON (`/api/v1/`) を優先し、作品検索など JSON に無い問い合わせはミラーの `db.php` を使う。サーバーエラー・接続失敗・想定外の応答、ミラーの全件取り込みが未完了の場合は本家 `cal.syoboi.jp` へ問い合わせる。作品辞書の同期は 500 件ごとの区分を読み、差分は更新のあった区分だけを取る。
- **実装場所**: `src/model/metadata/syobocal/SyobocalSource.ts`
- **注意点**: 取得先を画面や `config.yml` で指定済みの環境はその指定が優先する。本家を指定すればミラーは使わない。ミラーはアニメの作品名やチャンネル ID などの問い合わせ内容を受け取る。ミラーの更新が本家より遅れる間は、直前の変更が反映されないことがある。

## リリースと CI が通らない原因をまとめて直した

- **背景**: `2.19.0-stuayu` のリリースと `main` の CI が失敗していた。原因は複数あった。
- **itb が 1 時間止まる**: `recorder-service-stream.test.js` の予約開始が固定の未来日時 (2027-01-15) だった。`setTimeout` の上限 (約 24.8 日) を超える間はタイマーが即時発火して通り、2026-12-21 以降は実際に待ち続けた。現在時刻基準に直した。テストスクリプトに `--test-timeout` と `--test-force-exit` を付け、CI の job の上限を 20 分にした。
- **ui-test**: 設定画面の説明文の簡素化とメニュー追加 (`[skip ci]` のコミット) で基準画像が古くなっていた。CI の macOS ランナーが描いた画像へ更新した。
  画面内かを確かめる補助関数 (`expectInViewport`) は、描き直しで要素が DOM から外れると失敗したため、取り直して繰り返すようにした。
- **android**: Kotlin の整形違反を直した。その後ろで未実行だった lint が、API 28 の `longVersionCode` を minSdk 24 で呼ぶ箇所 (Android 7〜8 で落ちる) を検出したので `PackageInfoCompat` にした。
- **ios**: Swift の整形違反を直した。
- **Release**: `sidecar` のテストを公開の必須条件に加えた。`ios` の失敗 (macOS ランナーを確保できない場合を含む) では公開を止めず、IPA 無しで公開して警告を残す。後の再実行で IPA ができた場合は、公開済みの他の資産がすべて一致するときに限り IPA だけを追加する。再利用 workflow が要求する権限を呼び出し側が許可しているかをテストで検査する。

## sidecar の pydtcpip を非公式ミラーから取得するようにした

- **背景**: `pydtcpip==1.0.3` を配布元から取得できず、sidecar の CI と新規インストールが失敗していた。
- **何をしたか**: `dlna-sidecar/pyproject.toml` と `constraints.txt` を、`tototaku-k/pydtcpip_mirror` のコミット `3358a3bed6e78a4d497b2df9fbd0190123648e7d` への git 参照にした。パッケージの `.py` 56 ファイルは、稼働中の機器の 1.0.3 と一致した (改行コードを除いて比較)。
- **注意点**: 第三者の非公式ミラーなので、SHA を固定し、更新するときは差分を読む。インストールには git が必要。ミラーが消えると取得できなくなる。

## ドキュメントを実装に合わせて更新した (README・設定マニュアル・概要)

- `Readme.md`: DLNA MediaServer / DTCP-IP 送出、EDCB 連携、モバイルアプリを機能一覧へ追加。廃止した `test` ブランチのバッジを削除。
- `doc/conf-manual.md`: 載っていなかった `thumbnailFormat` / `thumbnailProfile` / `thumbnailCandidateCount` / `thumbnailStorageRoot` / `thumbnailPosterWidth` と `importFileNamePatterns` を追加。
- `doc/PROJECT_OVERVIEW.md`: DTCP-IP 送出の構成と、AKE の TTL 3 固定 (変更禁止) を追記。`doc/README.md` に DLNA / EDCB の入口を追加。`dlna-sidecar/README.md` に DTCP-IP 送出の節を追加。
- 設定マニュアルに `notifications` / `metadataDefaults` (`metadata*` と `seriesDefaults` を含む) / `seriesStartup` の節を追加。`postgres` は `dbtype` が `mysql` / `sqlite` だけを案内しているため触れていない。

## REGZA に TS の録画を出す (Panasonic のレコーダーの形式に合わせる)

- **背景**: ensei の録画が REGZA の一覧に出なかった。res が `http-get:*:video/mpeg:*` で `DLNA.ORG_PN` が無く、REGZA はこの項目を隠す。Panasonic のレコーダー (DMR-BRW) の録画一覧を DLNA で取って比べると、録画も `video/vnd.dlna.mpeg-tts` (192 バイトのタイムスタンプ付き TS) を DTCP-IP で包んだ res で、`DLNA.ORG_PN` と `DLNA.ORG_OP` を持つ。
- **何をしたか**: TS (MP4 以外) の録画を、配信時に 188 → 192 バイトへ変換する `/media/{id}.m2ts` を足した (`DlnaTtsFile.ts`、`DlnaMediaStreamer.serveMedia`)。見せる大きさは `floor(元の大きさ / 188) * 192`。到着時刻は録画の平均ビットレート (大きさ ÷ 長さ) で一定として、パケット番号から決める。同じ番号なら Range 要求でも同じ値になるため、シークしても食い違わない。res は `DLNA.ORG_PN=MPEG_TS_JP_T` (暗号化では `DTCP_MPEG_TS_JP_T`) を付け、保護付きを先頭に並べ、暗号化なしは `showUnencrypted` のときだけ出す (ライブと同じ)。`GetProtocolInfo` の Source にも足した。
- **DTCP-IP**: sidecar に `registerDtcpContent` の `mediaUrl` を足した。sidecar は EPGStation 自身の `/media/{id}.m2ts` (この機器の LAN アドレスかループバックだけ) を Range 付きで読みに行き、PCP にして返す。変換は Node 側の 1 か所だけ。EPGStation の再起動後も、テレビが覚えている数字の ID はそのまま解決する。
- **番組情報**: 録画の item に、Panasonic のレコーダーの録画一覧と同じ属性を足した。`dc:date` は放送開始の時刻まで (`YYYY-MM-DDTHH:MM:SS`)、`upnp:genre` は ARIB の大分類の文言 (「アニメ／特撮」など)、`arib:objectType` (ARIB_TB / ARIB_BS / ARIB_CS) と `regza:network_id` / `regza:service_id` は channelId (ネットワーク ID × 100000 + サービス ID) から、`upnp:writeStatus` は NOT_WRITABLE。Panasonic には無いが標準の `dc:description` に、番組の概要と詳細を載せる (`DlnaDidl.ts`、DB の取得は `RecordedDB.toDlnaVideoFileRows`)。映像の中の SI (SIT) は、録画では書き換えない (サイズと Range の対応を変えないため)。REGZA レコーダーの配信との突き合わせは未了。
- **MP4 の録画**は従来どおり (通常の res、`.mp4`、実サイズ)。REGZA には引き続き出ない見込み。
- **未確認**: `DLNA.ORG_FLAGS` の値は実機で確かめていない。REGZA での一覧表示・再生・シークは実機確認が要る。到着時刻は一定ビットレートの近似で、放送時の実際の到着時刻ではない。

### バージョンを 2.19.0-stuayu へ上げた (DTCP-IP 送出・REGZA 向け配信)

内蔵 DLNA MediaServer の DTCP-IP 送出 (sidecar)、REGZA 向けのライブ (SIT 形式) と録画 (192 バイトの TS、番組情報) の配信、REGZA レコーダーの DTCP-IP 認証 (AKE の TTL 3) をまとめて main へ入れたため、マイナーを上げた。`package.json` / `package-lock.json` と `client/package.json` / `client/package-lock.json` の 4 ファイルだけを更新する。ネイティブアプリの版 (`mobile/app-version.xcconfig`) は本体の版と連動しないので変えない。

## 宅内テレビのライブ・地域別録画

内蔵 MediaServer を拡張し、「ライブ → 地上波 → 地域 → 局」「録画 → 地域別／シリーズ別」から選べるようにした。既定 ON を維持し、HTTP と SSDP は選択した宅内インターフェースに限定する。従来のワイルドカード待受は廃止。実機互換性は機種・形式ごとに異なる。設定と更新時の注意は [マニュアル](conf-manual.md#dlnamediaserver)。

## 読み方

- 全体を通読する必要はない。**下の索引で項目名を探し、その文字列でファイル内を検索**する (エディタの検索 / `grep -n "<項目名>" doc/changelog-fork.md`)
- 該当箇所の前後 30〜60 行がその変更の全体になる
- 設計の結論だけが欲しい場合は [PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md)、設定値は [conf-manual.md](conf-manual.md)、配信周りは [streaming-refresh.md](streaming-refresh.md) にまとまっている

### 索引

- Gガイドで既存チャンネルの番組情報を補完できるようにした → 2026-12-30

- 番組表の ARIB 外字をバッジ化し、番組詳細にサムネイルと番組表.Gガイドのリンクを加えた → 2026-12-30
- DTCP-IP の外部録画を Web 画面で再生できない不具合 (動画 MIME 型の取り出し漏れ) → 2026-12-02
- DTCP-IP 再生の開始失敗の理由を Service のログへ残す → 2026-12-02
- ホームの「放送予定の番組」を放送波別のタブで切り替えられるようにした → 2026-12-03
- 番組表を「番組」を指定して開いたとき、その番組へスクロールして目印を付けるようにした → 2026-12-03
- DTCP-IP の外部録画を Web 画面で再生できない不具合 (動画 MIME 型の取り出し漏れ) → 2026-12-02
- DTCP-IP 再生の開始失敗の理由を Service のログへ残す → 2026-12-02
- 録画共有リンク・アクセス上限・緊急停止 → 2026-12-15


- EDCB相当の録画堅牢化・設定統合（T01–T10 最終工程） → 2026-12-13

- EDCB 録画堅牢化: EIT 追従範囲と放送波補完の設定化、イベントリレーの個別マージン継承 → 2026-12-13

- EDCB の自動予約の条件で選ばれる番組を、EDCB 自身の番組検索で確認できるようにした (保存前の編集も確認可) → 2026-12-12
- ルール一覧に EDCB の自動予約を表示し、EPGStation の画面だけで編集・有効/無効・削除・ルールへのコピーができるようにした → 2026-12-12
- EDCB 連携の画面拡張 (チューナー時間割・録画ログの整形・録画結果の保護と削除・予約の詳細設定・引き継ぎ・EPG 取得・番組表の差・ルールのコピー) → 2026-12-12
- EDCB 連携の拡張 (段階 1・3 のサーバー側): 失敗の要約と通知、チューナー時間割 API、番組表の予約印、自動予約・録画結果の操作、EPG 取得の要求、予約の引き継ぎ、予約の詳細設定 → 2026-12-12
- EDCB の録画結果 (失敗の理由・ドロップ・ログ) と自動予約を EDCB 連携ページに表示する → 2026-12-12
- ダッシュボードに「EDCB の状況」ウィジェットを追加した → 2026-12-12
- EDCB の動作状況 (録画中・EPG 取得中)・チューナーの状態・通知メッセージ (チューナーのオープン失敗など) を予約画面に表示する (GET /api/edcb/control/activity) → 2026-12-12
- EDCB の予約一覧を、EDCB の更新通知で破棄するキャッシュにした (連続リクエストで問い合わせ直さない) → 2026-12-12
- EDCB のドロップ情報を定期的に自動同期できるようにした (edcb.dropSyncIntervalMin、既定無効) → 2026-12-12
- 番組ダイアログで予約する録画先 (EPGStation / EDCB) を選べるようにし、既定の録画先を設定画面で変えられるようにした → 2026-12-12
- EDCB の予約を予約画面と番組ダイアログから操作できるようにした (クライアント。edcb.allowControl) → 2026-12-12
- EDCB の予約制御 API を追加した (CtrlCmd 経由の予約の追加・変更・削除。既定無効) → 2026-12-12
- EDCB の予約を予約画面 (表示のみ) と EDCB 連携画面の取り込みゲートへ反映した (クライアント) → 2026-12-10
- EDCB 連携に showReserves / allowImport を追加し、GET /api/edcb/status を追加した (予約の取り込みは既定無効) → 2026-12-10
- EDCB 連携の画面を追加した (予約の取り込み・ドロップ情報の同期。管理者限定で一覧はページ分割) → 2026-12-09
- EDCB 連携のサーバー API を追加した (予約の取り込み・ドロップログの同期。読み取り専用で EDCB へは GET だけ) → 2026-12-09
- DTCP-IP の外部録画を Web 画面で再生できない不具合 (動画 MIME 型の取り出し漏れ) → 2026-12-02
- DTCP-IP 再生の開始失敗の理由を Service のログへ残す → 2026-12-02
- ホームの「放送予定の番組」を放送波別のタブで切り替えられるようにし、同じ番組を 1 行にまとめた → 2026-12-03
- REGZA でライブを見られるようにし、DTCP-IP の暗号化配信 (ライブ) を足した → 2026-12-20
- 番組表を「番組」を指定して開いたとき、その番組へスクロールして目印を付けるようにした → 2026-12-03
- ホームの「放送予定の番組」を放送波別のタブで切り替えられるようにし、同じ番組を 1 行にまとめた → 2026-12-03
- 番組表を「番組」を指定して開いたとき、その番組へスクロールして目印を付けるようにした → 2026-12-03
- 録画一覧 (小カード) でサムネイルが上端へ寄る表示を直した → 2026-12-03
- モバイルアプリのモンキー打鍵で見つけた不具合 (ソケットの再接続連打・画面破棄後の TypeError ほか) を直した → 2026-12-03
- DLNA sidecar のセットアップ手順に依存版の固定 (constraints.txt) を加えた → 2026-12-03
- ネイティブプレイヤーの全画面を、横向きへの回転とシステムバーの非表示まで行うようにした → 2026-12-02

- 確認待ちの転送を再開できるようにした (resume) → 2026-12-02

- DLNA 機器を機器記述 URL で手動登録できるようにした → 2026-12-02

- 転送完了後に元録画のコピー残数を取り直す → 2026-12-02

- DTCP-IP の外部録画再生に時間範囲 (TimeSeekRange) を通した → 2026-12-02

- DB バックアップ取得と復元の整合性を改善 → 2026-12-02

- 録画ファイル保護・配信の分離と品質調査の開始 → 2026-12-01

- 放送予定、ランキング、外部録画と設定画面の検証・改善 → 2026-12-01

- 共通開発規約の同期と Playwright 品質ゲート → 2026-11-30

- 録画の再生先設定・ネイティブ録画経路・説明文リンクの安全化 (PLAYER-04/06) → 2026-11-29
- ネイティブ操作バー・再読み込み・画質メニューと視聴画面の操作 UI 同期 (PLAYER-01/02/03/05/07/08) → 2026-11-29
- ネイティブ視聴で左上の詳細統計ボタンが自動非表示されない不具合 (AUTOHIDE-01) → 2026-11-30
- ダッシュボードのホームを KonomiTV の見せ方に寄せた (局ロゴ・放送中の進捗帯・スケルトン・空状態) (DASH-KONOMI) → 2026-11-30
- ダッシュボードの注目番組・人気番組の行 (局名・時刻・トル数バー・放送中・予約・番組詳細) と、枠の見切れ・サムネイルのずれ (DASH-LAYOUT) → 2026-11-30
- ダッシュボードの放送予定が BS4K / CS4K 未送信で 400、人気番組・注目番組ウィジェットが応答待ちで止まる不具合 (DASH-FOLLOWUP) → 2026-11-30
- 人気番組ランキングの期間指定の無視と遅延 (TORU-RANKING) → 2026-11-30
- ネイティブ録画のシーク不能 (Android の直接再生・変換 HLS の時計基準) (NATIVE-SEEK) → 2026-11-30
- ネイティブ再生の初回ブラックアウト (矩形の追従不足)・キーボード操作・CM 自動スキップ・Android の画質番号 (NATIVE-PARITY) → 2026-11-30
- シリーズ話数一覧の誤結合修正と品質判定・自動修復・自動検査 (SERIES-01〜06) → 2026-11-29
- DLNA: Move 対応の三値化・再生可否 API・DTCP-IP 録画の再生・外部録画の再生 UI (DLNA-01〜05) → 2026-11-29
- ページ送りが狭い・中程度の幅で画面外へはみ出す不具合を直した → 2026-11-29
- 実機テストサーバへ読み取りだけを通すプロキシを追加 → 2026-11-29
- 視聴画面の設定パネル・録画の再読み込み・番組表の読み込み表示・録画詳細の横はみ出しを修正 → 2026-11-29
- バージョンを 2.18.0-stuayu へ上げた (次期改修 v3) → 2026-11-29
- ネイティブアプリのアイコンを Web UI のアイコンへ揃えた → 2026-11-29
- DLNA MediaServer (録画の LAN 公開) → 2026-11-29
- ホームに「視聴を続ける」「次の話」を追加 → 2026-11-29
- DLNA 外部録画 (非保護) の直接再生 API → 2026-11-29
- 録画 TS のキーフレーム索引の部品 → 2026-11-29
- DLNA 外部録画のシリーズ紐付け → 2026-11-29
- Operator と Service のバックエンド健全性共有 → 2026-11-29
- 放送局ロゴのキャッシュと条件付き GET → 2026-11-29
- 話数内の「おすすめ」録画の表示 → 2026-11-29
- ライブ配信の上流切断から同一画質で再接続 → 2026-11-29
- 再生診断のバックエンド識別と再放送検索失敗の表示を修正 → 2026-11-29
- 偽 Mirakurun によるライブ / 録画バックエンド切替の計測シナリオ → 2026-11-29
- CI のキャッシュを node_modules と Docker の途中の層まで広げ、Release と共有 → 2026-11-29
- CI/CD を検査・3 OS ビルド・Release 再利用の workflow に分離 → 2026-11-29

- 視聴画面のキーボードショートカットと、話数の別録画への再生位置引き継ぎ → 2026-11-29
- シリーズ詳細の収集状況ヒートマップ (話数ごとの欠番・品質異常・未放送と再放送候補の提案) → 2026-11-29
- 外部機器 (DLNA) の WebGUI と転送管理画面 → 2026-11-28
- レコーダーとの転送ジョブ (Move / ダビング受信) → 2026-11-28
- 録画のバックエンド切替 (Cold Standby) と切替の診断記録 → 2026-11-28
- キャプチャライブラリ (サーバ保存・検索・アルバム・録画への遷移) を追加 → 2026-11-29
- 話数単位の視聴履歴 (話数の視聴状態・手動の視聴済み・別録画への再生位置引き継ぎ判定・Annict 重複防止) → 2026-11-28
- DTCP-IP 認証情報の管理 → 2026-11-28
- DLNA 機器とコンテンツのキャッシュ・読み取り API → 2026-11-28
- 複数バックエンドのライブ切替と死活監視 → 2026-11-28
- 視聴画面の残り (実況の状態接続・キャプチャ EXIF と設定・Media Session の次話・視聴 URL の position) → 2026-11-28
- 再生診断のクライアント表示 → 2026-11-28
- キャプチャ生成を CaptureManager に集約し KonomiTV 互換 EXIF を付与 → 2026-11-28
- 放送回の所属競合と録画品質の判定を修正 → 2026-11-28
- DLNA sidecar (Python) の RPC 実装と受信境界 → 2026-11-28
- 放送回コメントの旧データを放送回へ移す修復 (ドライラン・再開・ロールバック) を追加 → 2026-11-28
- Media Session / 画面スリープ抑止 / Document PiP を Web 視聴画面へ追加 → 2026-11-28
- 再生セッションとサーバ側診断を追加 → 2026-11-28
- 視聴画面の NextUp シリーズタブを話数単位にし、次話を話数で判定する → 2026-11-28
- DLNA sidecar との JSON Lines RPC クライアントと機器 capability を追加 → 2026-11-28
- シリーズ詳細を話数・放送回・録画候補で表示 → 2026-11-28
- Web 実況コメントの描画を有界スケジューラに集約 → 2026-11-28
- マルチバックエンド抽象の差し込み口を追加 → 2026-11-28
- KonomiTV 互換のキャプチャ EXIF を依存なしで生成・読み取り → 2026-11-28
- 録画品質の評価と一覧の警告表示 → 2026-11-28
- 録画品質の詳細表示と結果の一括取得 → 2026-11-28
- ライブのバッファプロファイルを追加 → 2026-11-28
- ライブ TS の品質監視器を追加 → 2026-11-28
- しょぼいカレンダーの放送回コメントを話数から放送回単位へ分離 → 2026-11-28
- ライブ共有受信の枝ごとに有界キューを設ける → 2026-11-28
- 実況ライブコメントの接続復旧を状態管理 → 2026-11-28
- モバイル Gateway が録画直接再生を映像として分類するよう修正 → 2026-11-28
- 映像の固まりを検出して同一画質で復旧 → 2026-11-28
- モバイルのネイティブ録画再生を追加 → 2026-11-28
- ネイティブプレイヤーのキャプチャを SNS 添付・保存・共有へ接続 → 2026-11-28
- ネイティブライブ再生に実況弾幕を追加 → 2026-11-28
- モバイルのネイティブ映像プレイヤー (実験的) と PiP・フレームキャプチャを追加 → 2026-11-28
- モバイルの複数サーバ・CF Access ブラウザログイン・ネットワーク変化への追従を追加 → 2026-11-28
- iOS モバイルのローカルゲートウェイを追加 → 2026-11-28
- Android モバイルのローカルゲートウェイ PoC を追加 → 2026-11-28

- PiP 中の視聴画面を映像だけの全面表示にする → 2026-11-28
- ライブ・録画の音声専用 AAC 配信 API を追加 → 2026-11-28
- 録画再接続・あいまい検索・ルール排他・作品辞書同期・話数解析・一覧ページング・MySQL 時刻検索の監査不具合を修正 → 2026-10-24
- CM 自動スキップの再進入対応とシークバーへの CM 区間表示を追加 → 2026-10-24
- 作品辞書の一時障害で推測確定せず、未確定録画を日次再試行 → 2026-10-24

- オリジナル画質でデータ放送の映像小窓が縮まない問題を修正 → 2026-10-23
- データ放送の文書遷移後に地上波ライブ映像が消える問題を修正 → 2026-10-22
- Amatsukaze のエンコード停止時にキューのタスクも取り消す → 2026-10-21
- 予約・保存先の推定容量表示から振り替え判定用の余裕を除外 → 2026-10-20
- feature/port-reference の2回目レビュー指摘10件を修正 → 2026-10-20
- 映像をクリックした後に独自ショートカットが効かない不具合と、弾幕のミュートが効かない不具合を修正 → 2026-10-20
- feature/port-reference 全体レビュー指摘の修正 (コメントミュート、再生ショートカット、CM検出/API/副ファイル、キャプチャ) → 2026-10-20
- オフライン状態をタイトルバーと各画面の本文へ表示 → 2026-10-20
- 録画視聴の HEVC 画質名重複、SNS 非表示時のキャプチャ横取り、画質切替計測の旧 video 参照を修正 → 2026-10-20
- 時刻条件の違うオフライン応答を再利用し、番組表・放映中の補助取得失敗でも番組を表示 → 2026-10-20

- 番組表・予約・ルールなどの読み取り専用オフラインキャッシュを追加 → 2026-10-20
- 字幕・実況コメント合成キャプチャと端末別の保存設定を追加 → 2026-10-20
- ffprobe の尺・ビットレート欠落で録画 TS の再生開始が失敗する問題を修正 → 2026-10-20
- CM チャプターの自動スキップ、DPlayer 設定メニュー、再生ショートカットを追加 → 2026-10-20
- BML の映像要素スタイル復元、字幕 renderer の破棄時停止、端末別 NVRAM 受信機設定を追加 → 2026-10-20
- クライアント設定を許可リスト方式でユーザー単位にサーバー同期 → 2026-10-20
- NX-Jikkyo のライブコメント投稿と端末単位のコメントミュートを追加 → 2026-10-20
- 予約一覧と保存先画面に推定録画容量と予約による空き容量の見通しを追加 → 2026-10-20
- 録画 TS の無音区間から CM チャプターを推定する機能を追加 → 2026-10-20
- 録画詳細の CM チャプター推定をタイトルバーのメニューへ集約 → 2026-10-20
- PR #42 のルール重複除外を修正し、録画完了後の再評価・planner 重複判定・更新キューを改善 → 2026-10-17
- CI の単体テストが毎晩失敗していたのを直し、main への push と PR で CI が走るようにした → 2026-10-10
- 予約 planner の未採番予約・同一番組の重複割当を修正し、ルール重複除外を結合検証 (Issue #41) → 2026-10-10
- 画面の一斉点検で見つかった不具合の修正と、録画プリセット管理のサーバー設定への移動 → 2026-10-10
- 録画結果の行を押しても詳細が開かないのを修正し、ストレージ画面に使用率を表示 (Issue #39, #40) → 2026-10-09
- feature/edcb-parity 全体レビュー指摘の修正 → 2026-09-28
- API 定義不備による全ルート停止と dist 残留を防止 → 2026-09-28
- feature/edcb-parity 本番検証で見つかった検索・スクロール復元の不具合修正 → 2026-09-28
- 録画後コマンド Phase H → 2026-09-28
- 自動予約の時刻指定枠と単局番組表の期間を拡張 → 2026-09-28
- 省電力 Phase G → 2026-09-28
- 番組開始前リマインダー Phase F → 2026-09-28
- チューナー別予約一覧 Phase E → 2026-09-28
- 録画プリセットとルール複製 → 2026-09-28
- 自動予約ルール検索の除外条件・表記ゆれ・時間帯指定を改善 → 2026-09-28
- 予約・ルールごとの録画マージン → 2026-09-28
- 録画結果一覧と開始前失敗通知 → 2026-09-28
- 再起動後に手動・番組・ルール予約のタイマーを再設定し、準備中 session を中断扱いで閉じる → 2026-09-28
- 既定設定での録画共有・予約 planner・再開結果を修正 → 2026-09-28
- 再起動後の録画復帰で空白時間・開始通知・チューナー台帳を修正 → 2026-09-28
- recisdb-proxy の GR チューナーへ NW1〜NW40 予約を割り当て → 2026-09-28
- OpenTelemetry を opt-in で導入 (録画セッション・予約計画の traces / metrics) → 2026-09-28
- 録画 session / attempt の永続化と span を RecordingSessionTracker へ分離 → 2026-09-28
- 録画セッション再設計の実機再接続・開始ゲート検証 → 2026-09-28
- 連続録画の上流共有と既定値変更 → 2026-09-28
- 放送時間未定の終了時刻を表示・Planner・安全上限に分離 Phase 8 → 2026-09-28
- 予約優先度と競合ポリシー Phase 7 → 2026-09-28
- 予約スケジューラ Phase 6: SchedulePlanner と競合詳細 → 2026-09-28
- 録画セッション再設計 Phase 5: 再起動後の同一録画復帰と shutdown flush → 2026-09-28
- 録画セッション再設計 Phase 5-3: 更新時の録画中件数表示と再開確認 → 2026-09-28
- 録画セッション再設計 Phase 3: RecordingSession / Attempt の永続化と partial 結果表示 → 2026-09-28
- 録画セッション再設計 Phase 2: 終了理由・偽リトライ・開始失敗分類 → 2026-09-28
- 録画セッション再設計 Phase 0/1: 予約安全網と EIT / ロック不具合修正 → 2026-09-28
- 音声 ES 2 本の HLS で副音声へ切り替わらない (Issue #31、再接続後にレンディションを選び直していなかった) → 2026-09-27
- 配信・録画エンコードの HW 自動選択、4K 色変換、起動時フレーム欠落対策 → 2026-09-27
- config.yml テンプレートの初期設定を汎用化 → 2026-09-27
- ログイン認証の既定値を無効 (opt-in) へ戻した → 2026-09-24
- 複数音声 ES の録画で副音声が配信に乗らない (HLS の probe 不足) → 2026-09-24
- Docker などのラッパー経由で AmatsukazeAddTask を起動 → 2026-09-24
- オフライン original-hevc を macOS Safari 以外すべて fMP4 保存に・シーク後の再生再開 → 2026-09-18
- オフライン元 TS の backpressure・全体長・音声切替 → 2026-09-17
- オフライン original-hevc の offset 再生成シーク・位置復元 → 2026-09-17
- iOS / iPadOS のオフライン original-hevc fMP4 保存 → 2026-09-17
- Safari / tsreplace HEVC / AAC ADTS 偽同期対策 → 2026-09-16

## 2026-12-18

### 録画共有の動的負荷保護

- 省略で無効のbusyTotalMbpsを追加。録画・視聴時および負荷不明時に、個別リンク上限と通常合計帯域上限を保ったまま共有転送を保守的に制限する。接続毎で上限を掛け合わせない。管理画面で実効上限・負荷状態を更新する。単一Service内のベストエフォート制御。
- UT/ITA/ITB合計4216件、Chromium実ブラウザfixture1件合格。0失敗、2skip。本番の録画負荷と実WANは未検証。

### 録画参照の旧boot確認・保留解決

- Linux/Macの同一ホストで異なるbootが証明できる新規参照のみに、停止中の排他取得、全リソース停止確認、レビューdigestを要求するCLIを追加。旧行/同じboot/別host/未知は保護を維持。journal DBと耐久markerの片側消失・不一致は失敗側。
- UT/ITA/ITB計4794件合格・0失敗・2skip。実再起動・実機・耐久は未検証。

### Operator同時起動の保護

- 同じ信頼済みローカルdataディレクトリを使用する2つのOperatorが同時に起動しないよう、専用SQLiteのOSロックを取得してから外部接続・録画処理を開始する。別のOperatorがロックを保持している場合は起動中止（ロックの仕組み自体が使えない場合は警告して起動）。強制終了後は再取得可能だが、永続参照保留は維持される。異なるdata・実NAS・非協調writerは保証外。
- UT/ITA/ITB計4788合格・0失敗・2skip。実環境/実機/耐久は未検証。

## 2026-12-13

### 録画中の保存先障害からの分割保全（実験的）

- 既定無効の1回限りの別filesystemへの継続録画。容量/マウント/旧fd終了を確認し、元TSを保持したまま永続マニフェストと独立した継続TSを作成。分割保全をDBへ記録し、誤追記・自動後処理・削除を抑止。
- 録画結果と詳細に警告を表示。通常再生は元TSのみ。連結再生・断片DB索引・再起動後の継続・実NAS試験は未完了。
- UT/ITA/ITB/対象E2E計4721件合格・1skip・0失敗。

### 復旧原本の個別回収と永続状態管理

- 既定無効の個別回収に証跡ID・SHA256・24時間以上の経過・両保存先マーカー・実ファイル/DB再検証・全体参照排他を要求。開始意図を永続化し、元TSのみ削除後にdir syncと完了CAS。状態不明は自動再試行なし。
- ストレージ画面に確認用証跡と回収状態を表示。外部OS操作との完全排他、実NAS・実DB試験は未完了のため本番有効化非推奨。
- UT/ITA/ITB/対象E2E計4717件合格・1skip・0失敗。

### NASコピー復旧の永続証跡と原本保持

- 復旧時の原本・コピーのSHA256、所在、ファイル同一性を独立テーブルに記録し、動画パス変更と一括確定。録画削除後も証跡を残す。通常cleanupから証跡・一時保存領域・未確定コピーを保護。原本の自動削除はしない。
- ストレージ画面に復旧証跡数（原本の現存数ではない）を表示。UT/ITA/ITB/対象E2E計4709件合格、1skip、0失敗。

### 動画解析・サムネイル・品質検査の録画参照と共有パス保護

- メタデータ/TS解析・サムネイル・CM検出・品質検査に録画参照を追加。候補更新や参照競合は延期し、子プロセスのcloseまで参照を保持。
- 削除と通常tmp移動前に別DB行の同一正規化絶対パスを確認。重複・DB失敗なら原本を保持。物理aliasや同時登録までの完全な排他ではない。
- UT/ITA/ITB/全E2E合計4846件合格・1skip・0失敗。

### 録画単位の参照排他・保存先復旧と原本削除確認

- IPC参照を録画ID別に変更。同じ録画の別動画は一括保護し、別録画の読み取り中の手動削除を許可。外部登録/所属不明と全体cleanupは全体保護。lookup中の取消/終了で参照を復活させない。通常tmp移動・保留コピー復旧にも録画排他を適用。
- エンコード原本削除は専用IPCでOperatorが代替出力のDB行・実ファイル・期間・映像音声・サイズ・保存先を排他内で再確認する。確認不能なら元TSを保持。
- UT/ITA/ITB合計4695件合格・1skip・0失敗。実ファイルalias・転送/解析・復旧原本の削除管理・実機試験は未完了。

### EDCB相当の録画堅牢化・設定統合（T01–T10 最終工程）

- EIT追従・イベントリレー循環対策、チューナー割当、上流再接続・サービス同一性、EPG突合、保存先障害対策、原本保持、容量予約、電源抑止を強化。追加の危険操作・監視は既定無効（空き容量の自動削除は従来どおり動く）。設定範囲・適用条件は設定マニュアルを参照。
- 外部EDCBの予約設定に字幕・データ放送とrevisionによる更新前後の確認を追加。原子的CASは未提供。録画診断画面に受信系・切替・欠落推定・保存障害を表示。
- 最終自動試験4798件合格、1skip、0失敗（全ブラウザ143件含む）。直接ストレージ障害中の継続録画・全参照の排他・実機/実DB・独立レビューは未完了。


### EDCB 録画堅牢化: EIT 追従範囲と放送波補完の設定化、イベントリレーの個別マージン継承

- **背景**: EDCB の設定・録画制御を調査し、EPGStation の既存機構に残る固定値と仕様の不一致を整理した。
- **設定**: `reservation.onAirReserveWindowMinutes` (既定15、10〜120分)、`broadcastStatusFallbackTtlSec` (既定300、10〜3600秒)、`broadcastStatusFallbackTimeoutMs` (既定3000、100〜3000ms)。次回処理から反映、不正値は既定へ戻す。従来の予約の挙動を既定で維持する。
- **修正**: リレー先予約に元予約の個別開始・終了マージンを継承する。明示0と共通設定を使うnullを区別する。録画マージンの説明と追加バックエンドの録画利用に関する古い説明も訂正した。
- **実装場所**: `ReservationRuntimeConfig.ts`、`ReservationManageModel.ts`、設定型・スキーマ・両テンプレート・設定マニュアル。
- **追加**: イベントリレーの自己参照・重複・終了済み・識別子不一致・予約変更を検出し、個別 DB エラーで他の候補を止めない。終了時刻未定の計画延長幅・判定余裕・リレー確認先行時間を設定化した。強制終了上限は維持。
- **追加の堅牢化**: 未定終了の計画延長を予約スナップショットの一致を条件とする DB 更新に変更。保存失敗・並行変更時に古い計画でメモリを上書きしない。開始ゲートの長時間タイマーは既存 LongTimer を使い、Node の 32bit 上限を超えた即時発火を防ぐ。
- **注意**: EDCB 本体の設定を書き換える機能ではない。実際の放送波・チューナー・録画機を使う検証は別途必要。

## 2026-12-12

### EDCB の予約制御 API を追加した (CtrlCmd 経由の予約の追加・変更・削除。既定無効)

- **背景**: EDCB が本番の録画機として動いているため、EPGStation からの予約の追加・変更・削除は安全側に倒す必要があった。通信層 (`src/model/api/edcb/ctrlcmd/` の CtrlCmdClient: enumReserve / addReserve / chgReserve / delReserve / enumService / enumPgInfoEx / parseCtrlUrl) は実機検証済みなので変更せず、その上にビジネスロジックを載せた
- **設定**: `edcb.ctrlUrl` (例: `tcp://127.0.0.1:4510`。EDCB 側 EpgTimerSrv で TCP/IP サーバを有効にする必要がある) と `edcb.allowControl` (既定 false) を追加。`IConfigFile`・設定スキーマ (`ConfigSchema.ts`)・両テンプレート・設定マニュアル (`conf-manual.md` の `### edcb`) を揃えた。値は実行のたびに読み直すため再起動は要らない
- **モデル**: `src/model/api/edcb/EdcbControlModel.ts` + `IEdcbControlModel.ts` を追加し DI 登録した。クライアント生成は `EdcbCtrlCmdClientProvider` (`IEdcbCtrlCmdClientProvider`) に隔離し、設定の読み直しとテストでの差し替えを可能にした。**追加・変更・削除は 1 本の直列キューで実行する** (同時実行による二重予約を防ぐ。既存の `EdcbApiModel` の書き込みキューと同じ形)
- **許可ゲート**: `edcb.allowControl` が true でない限り 4 つの制御 API は EDCB へ一切接続せず 403 (`EdcbControlNotAllowed`)。許可されていても `ctrlUrl` が空なら 503 (`EdcbIsNotConfigured`)。`GET /api/edcb/status` に `allowControl` (allowControl === true かつ ctrlUrl 非空) を追加した
- **追加** (`POST /api/edcb/control/reserves`): programId の番組を DB (`IProgramDB`) から引き (無ければ 404、終了済みは 400)、局 (`IChannelDB`) の networkId / serviceId を得る。`enumService()` で tsid と serviceName を引き (無ければ 404)、`enumPgInfoEx` で番組開始の前後 5 分の FILETIME 窓 (`BigInt(unixMs + 9h) * 10000n + 116444736000000000n`) を検索し、**eid === 番組の eventId かつ開始時刻差 5 分以内**のイベントを必須にする (無ければ 404。別の番組へのフェイルオーバーはしない)。同じ onid/tsid/sid/eid の予約が `enumReserve()` にあれば 409。予約は EDCB のイベントの値 (無ければ番組の値) で組み立て、recSetting の既定は recMode=1 / priority=2 / tuijyuu=true / serviceMode=0 / pittari=false / batFilePath='' / recFolderList=[] / suspendMode=0 / reboot=false / useMarginFlag=false (マージン指定時 true) / startMargin=0 / endMargin=0 / continueRec=false / partialRecFlag=0 / tunerId=0 / partialRecFolder=[]。生値フィールド (raw*) は参照実装の書き込みと同じ 0/空。追加後に同じ局・イベントの予約を探して reserveId を返す (無ければ null)
- **変更** (`PUT /api/edcb/control/reserves/{reserveId}`): `enumReserve()` で予約を引き (無ければ 404)、**取得したオブジェクトをそのまま使い指定された項目だけを書き換えて** `chgReserve`。他のフィールドは一切変えない。enabled の表現: 有効な recMode は 0..4、無効は 0→9 / 1→5 / 2→6 / 3→7 / 4→8 (逆変換で元のモードに戻す)。指定された enabled が現状と同じなら recMode は変えない。`useDefaultMargin: true` は useMarginFlag=false
- **削除** (`DELETE /api/edcb/control/reserves/{reserveId}`): `enumReserve()` で存在確認 (無ければ 404) してから `delReserve([id])`
- **一覧** (`GET /api/edcb/control/reserves`): `enumReserve()` を制御用形式 (reserveId / title / startAt / endAt / stationName / channelId / programId / enabled / priority / tuijyuu / pittari / startMarginSec / endMarginSec / comment / overlapMode) で返す。channelId は EPGStation の局 (networkId/serviceId 一致)、programId は eid が 65535 でなく同じ局・同じ eventId で開始時刻差 5 分以内の番組があるときだけ
- **入力検証**: priority は 1〜5、マージンは -3600〜3600 の整数、開始・終了マージンは両方指定か両方なし。api.yml のスキーマ (minimum / maximum) とモデル (`EdcbControlModel` 内の検証) の両方で拒否する
- **エラー**: `EdcbApiErrors.ts` に `EdcbControlNotAllowed` (403) / `EdcbControlBadRequest:` (400) / `EdcbControlNotFound:` (404) / `EdcbControlConflict:` (409) を追加し、`resolveEdcbErrorStatus` の振り分けに組み込んだ。通信層の `CtrlCmdError` は `EdcbRequestFailed: ...` に包んで 502 へ振り分ける。未許可 403・不正 ctrlUrl 503・通信失敗 502
- **ログ**: 追加・変更・削除の成功と失敗をシステムログに reserveId / programId 付きで残す
- **型・配線**: `api.yml` にパスとスキーマ (`EdcbControlReserveItem` ほか) を、`api.d.ts` に型を追加。`/edcb` は既に管理者限定の prefix のため制御 API も管理者限定
- **テスト**: `test/ut/edcb-control-model.test.js` に偽の CtrlCmdClient で — 未許可時にクライアントが一切呼ばれないこと、追加の各拒否条件 (番組なし・終了済み・局なし・イベント不一致・重複) で addReserve が呼ばれないこと、正常追加の送信内容 (探索窓の FILETIME・recSetting 既定・生値フィールド・返り値) 、変更が指定項目以外を変えないこと (元オブジェクトとの差分検査)、enabled の往復 (全モード)、削除の 404、入力検証、直列キュー、ログ、一覧のマッピング、プロバイダの検証を追加。既存の `edcb-api-model.test.js` の getStatus 期待値に allowControl を追加
- 注意: 実 EDCB 機器での確認は未実施 (通信層は実機検証済みだが、この層の組み合わせは未確認)。クライアントは未変更 (制御 API はサーバー側のみの機能)。制御は本番の予約に直接影響するため、既定では無効

### 福島の実機での書き込み試験の結果 (2026-12-12)

- **方法**: 数日先の予約・予約件数 0 の自動予約・古い録画結果を 1 件ずつ使い、EPGStation の API で変更 → EDCB から CtrlCmd で読み直してバイト列を比較 → 元に戻して再比較した (予約 292 件・自動予約 53 件・録画結果の全体を試験前後で比較)。
- **成功**: 自動予約の優先度の変更と復元 (変わったのは対象 1 件だけ、復元後は全件一致)。録画結果の保護と解除 (復元後に一致)。予約の詳細設定 (連続録画・録画後の動作) の変更と復元 (対象 1 件だけが変わり、復元後に一致。存在しないチューナーの指定は 400 で拒否)。自動予約の検索条件の編集 (除外キーワード・あいまい検索) と復元。条件で選ばれる番組の確認 (読み取り専用) が、実際の予約件数と一致。
- **分かったこと (EDCB の挙動)**: 自動予約を**有効にする・検索条件を変える**と、EDCB が自動予約を再評価し、条件に合う番組をすぐ予約する (試験では「EPG 自動予約(PS純金)」の予約が 1 件作られた。優先度だけの変更や無効化では作られない)。作られた予約は削除して試験前の状態に戻した。EDCB が数える自動予約の「予約件数」(addCount) は、予約を削除しても戻らない (表示上の件数のみで、条件や優先度には影響しない)。画面の説明と通知文にこの挙動を追記した。
- **試験で行わなかったこと**: 保護中の録画結果の削除 (拒否はテストで確認済み)、予約の引き継ぎ・ルールのコピー・EPG 取得の要求・自動予約の削除は、実機に影響が残るため実施していない。

### EDCB の自動予約の条件で選ばれる番組を確認できるようにした (2026-12-12)

- **目的**: EPGStation のルール編集画面が条件に合う番組を出すのと同様に、EDCB の自動予約でも「この条件で何が予約されるか」を、保存する前に確かめられるようにする。
- **取得元**: EDCB 自身の番組検索 (CtrlCmd `CMD_EPG_SRV_SEARCH_PG` = 1025)。EPGStation の検索への変換ではなく EDCB の結果そのものなので、EDCB が実際に選ぶ番組と一致する。福島の実機で、自動予約の条件を検索した結果の件数が、その自動予約の予約件数 (50 件・9 件) と一致することを確認済み (応答は 73 ミリ秒以内)。
- **API**: `POST /api/edcb/control/autoadd-preview` `{ id, ...編集 }`。id の自動予約の条件に、保存前の編集 (キーワード・除外・フラグ・局・ジャンル) を重ねて検索し、これから放送される (放送中を含む) 番組を開始が早い順に最大 50 件と総数で返す。何も書き込まない。無効な自動予約も調べられる。録画済みの確認 (重複の除外) は反映されない。
- **画面**: ルール一覧の EDCB の自動予約の各行に「対象番組」、編集ダイアログに「この条件で予約される番組」(「確認する」を押したときだけ検索。条件を変えたら結果を薄くして「もう一度確認してください」)。
- **テスト**: `test/ut/edcb-control-model.test.js`、`test/ut/edcb-ctrlcmd.test.js`、`test/ut/client-edcb-view-util.test.js`、`test/e2e/edcb-rules.spec.mjs`。

### ルール一覧で EDCB の自動予約を編集・反映できるようにした (2026-12-12)

- **目的**: EDCB を直接操作しなくても、EPGStation の画面だけで EDCB の自動予約を見て・直して・反映できるようにする。
- **画面**: ルール一覧 (`/rule`) の下に「EDCB に登録されている自動予約」(`EdcbRuleAutoAdds.vue`)。キーワードで絞り込み、各行に 有効化/無効化・編集・ルールにコピー・削除。EDCB の操作が許可されているとき (`edcb.allowControl`) だけ出し、取得に失敗したら出さない。EDCB 連携ページの自動予約の欄からここへ案内する。
- **編集 (`EdcbAutoAddEditDialog.vue`)**: キーワード・除外キーワード・正規表現・番組名のみ・大文字小文字・あいまい検索・優先度・有効/無効・放送局 (EPGStation の局から選ぶ)・ジャンル (大分類と任意の中分類)。変更した項目だけを `PUT /api/edcb/control/autoadds/{id}` に送り、変更がなければ保存できない。EPGStation に無い局が条件に含まれているときは、局を変更しない限り局の条件は送らない (それらを外してしまわないため)。時間帯・番組の長さなど編集できない条件は読み取り専用で表示し、EDCB の値のまま保つ。
- **サーバー**: `PUT /api/edcb/control/autoadds/{id}` が `keyword` `notKeyword` `regExp` `titleOnly` `caseSensitive` `aimai` `channelIds` `genres` を受ける。読んだ検索条件から組み立て直し (組み立て関数は福島の実機の自動予約 53 件すべてで元のバイト列と一致することを確認済み)、指定された項目だけを差し替えて書き戻す。日時・長さ・映像/音声・重複確認などは読んだ値のまま。局は EPGStation の局 ID → EDCB のサービス (onid/tsid/sid)、ジャンルは ARIB の大分類/中分類 (中分類なしは 0xFF) へ変換する。条件がすべて空になる編集は 400。一覧 (`GET /api/edcb/control/autoadds`) の各項目に `channelIds` `unmappedServiceCount` `genres` `notContent` `times` `timesComplex` `notDate` `durationMinSec` `durationMaxSec` を追加した。
- **ルール ⇄ 自動予約のコピー**: `GET/POST /api/edcb/control/rule-copy` (`EdcbRuleSyncModel`、変換は `src/util/EdcbRuleConvert.ts`)。ルール → EDCB と EDCB → ルールの両方向で、変換できる条件 (キーワード・除外・正規表現・番組名のみ・大文字小文字・あいまい・局・ジャンル・時間帯 (曜日ごとの窓に展開。日をまたぐ窓も)・番組の長さ・優先度・マージン) だけをコピーし、変換できない条件 (時刻指定・無料のみ・局の除外・除外を「すべて含む」で除く指定・検索期間・24 時間以上の時間帯など) があるときはコピーせず理由を返す。下見 (GET) で内容と理由を確認でき、コピー元を無効にする指定 (既定) で二重録画を避ける。コピー元を無効にできなければコピー先を削除して元に戻し (`RolledBack`)、それにも失敗したら `DuplicateRisk`。同じ検索条件がすでに EDCB にあれば 409。
- **ルール一覧のメニュー**: 各ルールのメニューに「EDCB へコピー」(EDCB の操作が許可されているときだけ)。
- **テスト**: `test/e2e/edcb-rules.spec.mjs`、`test/e2e/edcb-takeover.spec.mjs`、`test/ut/edcb-rule-convert.test.js`、`test/ut/edcb-rule-sync-model.test.js`、`test/ut/edcb-control-model.test.js`、`test/ut/client-edcb-view-util.test.js`。

### EDCB 連携ページの拡張 (画面) (2026-12-12)

- **チューナー時間割 (`EdcbTunerTimeline.vue`)**: チューナーごとの予約を 12/24/48 時間の横軸のバーで出し、地域 (BonDriver 名) ごとの使用中の台数と重なり (一部のみ録画・チューナー不足) を要約する。30 秒おきに更新。
- **録画ログの整形 (`EdcbRecLogView.vue`、`util/EdcbRecLogParser.ts`)**: 録画結果の詳細で、ドロップ・スクランブル・信号レベルの要約、時間経過 (サンプルごとの増加量)、ドロップのある PID、使用 BonDriver、そのほかのメッセージに分けて出す。原文は折りたたみで残す。
- **録画結果の保護と削除**: 詳細ダイアログで保護の切替と「一覧から削除」(確認つき。EDCB の一覧から外すだけで録画ファイルは削除されないことを明記。保護中は削除できない)。
- **番組表の差 (`EdcbEpgDiffPanel.vue`)**: `GET /api/edcb/control/epg-diff` (局を 10 局ずつ順に EDCB へ問い合わせ、一度に比べるのは最大 40 局・最大 12 時間先まで)。ボタンを押したときだけ調べる。
- **予約の詳細設定・引き継ぎ・EPG 取得**: 予約画面の設定ダイアログに 録画モード・連続録画・部分受信・チューナー固定・録画後の動作・再起動を追加 (変更した項目だけを送る。録画後バッチと録画フォルダは変更できない旨を明記)。各行に「EPGStation へ引き継ぐ」(確認 → 結果の文)。番組ダイアログの EPGStation の手動予約には「EDCB へ引き継ぐ」。「EDCB の状況」に「EPG を取得」(確認つき。EPG 取得中は押せない)。
- **テスト**: `test/e2e/edcb-manage.spec.mjs`。

### EDCB 連携の拡張: 失敗の通知・チューナー時間割・自動予約と録画結果の操作・引き継ぎ・詳細設定 (2026-12-12)

- **失敗の要約と通知 (A1)**: `GET /api/edcb/control/activity` に `recent` (直近 24 時間の失敗・注意の件数と新しい失敗・注意 5 件) を追加し、予約画面の「EDCB の状況」とダッシュボードのウィジェットに出す。さらに、EDCB の録画結果に失敗・注意が**増えたとき**、既存の通知の仕組み (`notification.targets`。Discord / Webhook、リトライ・SSRF ガード付き) へ `edcb.recordingFailed` / `edcb.recordingWarning` を送る。起動時は基準を決めるだけで過去の結果は通知せず、開始が 24 時間より前のもの・一度に 10 件を超える分は通知しない。`edcb.notifyRecResults: false` で止められ、通知先の `events` で種類を選べる。通知先が無ければ何もしない。
- **チューナー時間割 (A3・A7 の API)**: `GET /api/edcb/control/tuners?hours=1..72` — チューナーごとに割り当て予約 (開始が早い順、範囲内のみ)、使用中か、重なり (overlapMode) を返す。割り当ては更新通知で入れ替えるキャッシュ。
- **番組表の印 (A4)**: EDCB で予約済み (有効) の番組のセルに小さな「EDCB」の印を出す (`edcb.allowControl` のときだけ。60 秒おきに更新、予約が変わる操作のたびにも更新)。
- **自動予約の操作 (B1)**: `PUT /api/edcb/control/autoadds/{id}` (有効/無効・優先度) と `DELETE`。EDCB の自動予約の検索条件は、キーワードの文字列と**生のバイト列**をそのまま保持して書き戻す (福島の実機の自動予約 53 件 = 51,670 バイトで、読んだものを書き戻すと元と完全に一致することを確認済み)。無効は EDCB の「検索を無効にする」(キーワード先頭の `^!{999}` の印) の付け外しだけで行う。
- **録画結果の操作 (B5)**: `PUT /api/edcb/control/results/{id}` (保護の変更)、`DELETE` (EDCB の一覧から外すだけで、**録画ファイルは削除しない**。保護中は 409)。実機の録画結果の書き戻しも元と一致することを確認済み。
- **EPG 取得 (B6)**: `POST /api/edcb/control/epgcap`。
- **予約の引き継ぎ (B3)**: `POST /api/edcb/control/takeover` `{ direction: 'toEpgstation' | 'toEdcb', reserveId }`。引き継ぎ先を先に作り、成功してから元の予約を片づける (EDCB → EPGStation は取り込み後に EDCB 側を無効に、EPGStation → EDCB は EDCB に追加後に EPGStation 側を取り消し)。片づけに失敗したら引き継ぎ先を削除して元に戻し (`RolledBack`)、それにも失敗したら `DuplicateRisk` (同じ番組が両方に残る) を返す。EDCB → EPGStation の取り込みは `edcb.allowImport` の許可なしで動く (EDCB 側を無効にするので二重録画にならない前提) が、通常の取り込み API は従来どおり許可が必要。
- **予約の詳細設定 (B4)**: `PUT /api/edcb/control/reserves/{id}` に `recMode` (0〜4。有効・無効の状態は保つ)・`continueRec`・`partialRec`・`tunerId` (0 = 自動。EDCB が把握しているチューナーのみ)・`suspendMode`・`reboot` を追加。一覧にも同じ項目を返す。**録画後バッチ (batFilePath) と録画フォルダは変更できない** (任意のプログラム実行・任意のフォルダへの書き込みを防ぐため。読んだ値はそのまま書き戻す)。
- **許可**: 書き込み系はすべて `edcb.allowControl` が false のとき EDCB へ接続せず 403。追加・変更・削除と同じ直列キューで実行し、書き込みのあとは録画結果・自動予約のキャッシュを破棄する。
- **テスト**: `test/ut/edcb-control-model.test.js`、`test/ut/edcb-ctrlcmd.test.js`、`test/ut/edcb-takeover-model.test.js`、`test/ut/edcb-rec-notify.test.js`、`test/ut/edcb-api-model.test.js`、`test/e2e/edcb.spec.mjs`、`test/e2e/epg-dashboard.spec.mjs`。

### EDCB の録画結果と自動予約を表示する (2026-12-12)

- **API (すべて読み取り専用。`edcb.allowControl` が false のときは EDCB へ接続せず 403)**
  - `GET /api/edcb/control/results?filter=all|problem|error&limit&offset`: EDCB の録画済み情報 (CtrlCmd `ENUM_RECINFO_BASIC2` = 2020) を新しい順に返す。状態を 正常 / 注意 / 失敗 に分類し (`describeEdcbRecStatus`)、全件の失敗・注意の件数も返す。録画ファイルはファイル名だけ返す (フォルダは返さない)。
  - `GET /api/edcb/control/results/{id}`: 1 件の詳細 (`GET_RECINFO2` = 2024)。録画中のドロップ・スクランブル・信号レベルのログ (`errInfo`) と番組情報を含む。無ければ 404。
  - `GET /api/edcb/control/autoadds`: EDCB の自動予約 (`ENUM_AUTO_ADD2` = 2131) と曜日・時刻指定の自動予約 (`ENUM_MANU_ADD2` = 2141)。キーワード・除外キーワード・条件の数・予約した件数・優先度・無効の印。
- **状態の分類**: 福島の実機 (録画結果 44,676 件) で確認した 11 種類の状態 — 1 録画終了 / 3 録画中にキャンセル / 4 次の予約のためキャンセル / 5 録画時間に未起動 / 6 開始時間変更 / 7 チューナー不足 / 9 番組情報を確認できず / 11 空き容量不足で別フォルダへ保存 / 12 録画開始処理に失敗 / 13 一部のみ録画 / 15 ファイル保存で致命的エラー。7・12・15 を失敗 (error)、3・4・5・9・11・13 を注意 (warn) にする。「空き容量不足」を含む 11 は別フォルダへ保存できているので失敗にしない。未知の状態はコメントの語で判定する。
- **キャッシュ**: 一覧 (4 万件超でも約 1.4 秒) は EDCB の更新通知 (録画済み情報の更新 = 3、自動予約の更新 = 4/5) で破棄し、通知の監視が正常なあいだは 10 分、そうでなければ 30 秒保持する。同時の取得は 1 回の問い合わせを共有する。
- **画面**: EDCB 連携ページの上部に「EDCB の録画結果」(失敗・注意・全件の件数、絞り込み、20 件ずつのページ、行を開くとログと番組情報) と「EDCB の自動予約」(キーワード・検索方法・条件・予約件数、除外キーワードは折りたたみ、曜日指定の自動予約) を追加。`edcb.allowControl` が true のときだけ出し、取得に失敗したら欄を出さない。
- **テスト**: `test/ut/edcb-ctrlcmd.test.js` (CMD 2020/2024/2131/2141 の要求と解析)、`test/ut/edcb-control-model.test.js` (分類・件数・絞り込み・ページング・キャッシュ・通知での破棄・404/400)、`test/ut/edcb-notify.test.js` (状態の分類)、`test/ut/client-edcb-view-util.test.js`、`test/e2e/edcb.spec.mjs`。

### ダッシュボードに「EDCB の状況」ウィジェットを追加した (2026-12-12)

- **内容**: 予約画面の「EDCB の状況」と同じ情報 (待機中 / 録画中 / EPG 取得中、起動中のチューナーの番組・ドロップ・スクランブル・信号、最近の通知。失敗は赤) を、ダッシュボードのウィジェット (種別 `edcbActivity`、設定は通知の件数 1〜20・既定 5) として出す。予約情報の更新など目立たない通知は出さない。10 秒おきに更新、開いたあとの失敗はスナックバーでも知らせる。
- **標準レイアウト**: 組み込み初期レイアウト (クライアントの `builtinDashboardLayout.ts` と、サーバーが共通の既定として返す `src/shared/dashboard/BuiltinDashboardLayout.ts` の両方) の最下段 (desktop / tablet / mobile) に入れた。保存済みのレイアウト (利用者・共通の既定) には自動で追加されないので、ビルダーの「システム」から追加する。
- **許可**: `edcb.allowControl` が true でない (または `edcb.ctrlUrl` 未設定) ときは「EDCB の操作が許可されていません」を出し、EDCB の状況は取りに行かない。
- **変更箇所**: `src/shared/dashboard` (種別・レジストリ)、`api.yml` (種別の enum)、`client/.../widgets` (本体・設定の正規化・登録)。
- **テスト**: `test/ut/dashboard-widget-settings.test.js`、`test/e2e/epg-dashboard.spec.mjs`。

### EDCB の動作状況・チューナーの状態・通知メッセージを表示する (2026-12-12)

- **取得元**: すべて EDCB 本体 (EpgTimerSrv) の CtrlCmd から読む (読み取り専用)。録画を回している子プロセス (EpgDataCap_Bon) へ直接つながず、EDCB が把握している状態を使う。
  - 動作状態 (待機中 / 録画中 / EPG 取得中) と通知メッセージ: 通知取得 (CMD 2200。更新通知の監視と同じ接続) で受けた通知を、サービス起動時から常時メモリに最新 100 件保持する (再起動で消える)。録画の準備・開始・終了・追従・EPG 取得の通知に付く EDCB のログ用メッセージをそのまま出し、「失敗・エラー・できません・見つかりません・開けません」などを含むものは error (赤、システムログにも残す)、追従などは warn にする。予約情報の更新など頻繁なものは minor として既定で隠す (失敗を含むなら隠さない)。
  - 起動中のチューナー: `CMD_EPG_SRV_ENUM_TUNER_PROCESS` (1066) でドロップ・スクランブル・信号レベル・録画中/EPG 取得中フラグを、`CMD_EPG_SRV_ENUM_TUNER_RESERVE` (1016) でチューナー名と割り当ての予約を取り、今録画している予約 (番組名・局) を付ける。3 秒の短時間キャッシュ。
- **API**: `GET /api/edcb/control/activity` (`edcb.allowControl` が false のときは EDCB へ接続せず 403)。応答は `{ watching, serverStatus, events (新しい順), tuners }`。
- **画面**: 予約画面の一覧の上に「EDCB の状況」欄 (`EdcbActivityCard.vue`)。状態のチップ、起動中のチューナー (名前・番組・ドロップ/スクランブル/信号)、最近の通知 (失敗は赤)、「予約情報の更新も表示」スイッチ。10 秒おきに更新 (非表示のタブでは更新しない)。取得に失敗したら前回の内容を残して「更新できません」を出し、画面を開いたあとに起きた失敗はスナックバーでも知らせる。通知を受け取れていないとき (`watching: false`) は注意を出す。
- **未確認**: 実際に録画中のチューナーの情報 (ドロップ数・信号レベルの単位) と、「チューナーのオープンに失敗」の通知がどの種類に載って届くかは、実機に録画がない時間帯に実装したため未確認。
- **テスト**: `test/ut/edcb-notify.test.js` (通知の分類)、`test/ut/edcb-ctrlcmd.test.js` (CMD 1066/1016 の解析)、`test/ut/edcb-control-model.test.js` (通知の記録・状態・チューナーへの予約の付与)、`test/ut/client-edcb-view-util.test.js`、`test/e2e/edcb.spec.mjs`。

### EDCB の予約一覧を更新通知で破棄するキャッシュにした (2026-12-12)

- **背景**: 番組ダイアログを開くたび・予約画面を開くたびに EDCB の全予約を問い合わせ直していた。予約一覧の取得を高速化 (番組の主キー一括検索) したうえで、問い合わせ自体を減らす。
- **キャッシュ**: `EdcbControlModel` が予約一覧を保持する。同時に来た取得は 1 回の問い合わせを共有し、追加・変更・削除の前後で必ず破棄する。
- **更新通知**: EDCB の CtrlCmd `CMD_EPG_SRV_GET_STATUS_NOTIFY2` (2200。KonomiTV の sendGetNotifySrvInfo と同じ。ロングポーリング) で「予約情報が更新された」通知 (種類 2) を待ち、来たらキャッシュを破棄する。EPGStation を通さない EDCB 側の変更もすぐ反映される。監視が正常なあいだの有効期限は 5 分、通知が取れないあいだは 10 秒に戻る。接続先が変わった・制御が無効になった・30 分使われなかったときは監視をやめ、次の取得で再開する。失敗しても一覧の取得は止めず、10 秒おきに再試行する。
- **注意**: EDCB に差分だけを返す機能はない。「変更があったか」を知らせる通知なので、変更があれば一覧は全件取り直す。
- **テスト**: `test/ut/edcb-control-model.test.js` (キャッシュ・通知で破棄・予約以外の通知では破棄しない・失敗時の TTL)、`test/ut/edcb-ctrlcmd.test.js` (CMD 2200 の要求・解析・タイムアウトは null)。

### EDCB のドロップ情報を定期的に自動同期できるようにした (2026-12-12)

- **設定**: `edcb.dropSyncIntervalMin` (分。既定 0 = 無効、1 以上で有効、5〜1440 分に丸める)。設定は実行のたびに読み直し、再起動なしで有効・無効や間隔を変えられる。
- **動作**: Operator プロセスのタイマー (`src/model/operator/edcb/EdcbDropAutoSyncModel.ts`) が、起動の 1 分後と以降は設定した間隔で、手動の同期と同じ `syncDrops` を呼ぶ。ファイル名が一致しドロップ情報が無い録画にだけ書き、既存は上書きしない。EDCB へは GET しか送らない。失敗しても止めず次の周期で再試行する。何か同期した・失敗したときだけログに出す。
- **テスト**: `test/ut/edcb-drop-auto-sync.test.js` (間隔の丸め、無効時は呼ばない、周期の入れ直し、失敗しても継続)。

### 番組ダイアログで予約する録画先を選べるようにした (2026-12-12)

- **操作**: EDCB の予約操作が許可されている (`edcb.allowControl` が有効かつ `edcb.ctrlUrl` 設定済み) とき、番組ダイアログに「録画先」(EPGStation / EDCB) の切替が出る。予約ボタンは選んだ録画先に応じて「EPGStation で予約」/「EDCB で予約」になる。EDCB を選んで予約すると `POST /api/edcb/control/reserves` を呼ぶ。失敗 (重複 409 など) は理由つきのスナックバーで、ダイアログは開いたままにする。
- **既定値**: 設定画面の「予約」に「既定の録画先」を追加した (`defaultRecorder`、既定 `epgstation`。クライアント設定の同期対象)。ダイアログを開くたびにこの値から始まる。EDCB の操作が許可されていないときは設定が EDCB でも EPGStation の「予約」だけを出す。
- **整理**: 以前の「EDCB で予約」ボタンは録画先の選択に統合した。EDCB で予約済みの番組では、従来どおり予約済みの表示・無効化・削除を出し、EDCB 側の予約ボタンは無効にする。
- **テスト**: `test/e2e/edcb.spec.mjs` に録画先の切替・既定が EDCB・許可なしの各ケースを追加した。

### EDCB の予約を予約画面と番組ダイアログから操作できるようにした (クライアント。edcb.allowControl)

- **背景**: 前項で完成した EDCB 予約制御 API (`GET`/`POST`/`PUT`/`DELETE /api/edcb/control/reserves`) をクライアントから使う。既存の表示専用 (`showReserves`) はそのままに残し、操作は `edcb.allowControl` が true のときだけ出す
- **API モデル**: `client/src/model/api/edcb/` の `IEdcbApiModel` / `EdcbApiModel` に `getControlReserves` / `addControlReserve` / `chgControlReserve` / `delControlReserve` を追加 (パスは api.yml のルートと一致)。型は `api.d.ts` の `apid.EdcbControl*`
- **予約画面**: `client/src/components/edcb/EdcbReservesOverview.vue` が `GET /api/edcb/status` の `allowControl` を読み、true のときだけ `GET /api/edcb/control/reserves` の一覧を「EDCB の予約」(説明「EDCB が録画します」) として出す。終了済み (`endAt <= now`) を除き開始日時の昇順、無効は薄表示 +「無効」チップ、`overlapMode` 1/2 は「一部録画」「チューナー不足」のチップ。各行に 有効/無効切替・設定・削除。設定ダイアログは 優先度 (1〜5)・追従・ぴったり・マージン (「EDCB の既定を使う」チェックまたは開始/終了の秒 -3600〜3600) で、**変更した項目だけを PUT** (マージンは開始・終了の両方指定か両方なし)。削除は番組名と日時を出して確認。操作後は一覧を取り直す。先頭 20 件 +「すべて表示」は表示専用と同じ。`allowControl` が false なら従来の表示専用 (`showReserves`) のまま。取得失敗では何も出さずページを壊さない。`showReserves` が false でも `allowControl` が true なら出す
- **番組ダイアログ**: `client/src/components/edcb/EdcbProgramControl.vue` を追加し、`ProgramDialog.vue` が `allowControl` のときだけ描画する。開いたとき (と番組が変わったとき) に一覧を取り、`programId` が一致する予約があれば「EDCB で予約済み」(無効なら「EDCB で予約済み (無効)」) + 有効化/無効化 + 「EDCB の予約を削除」、なければ「EDCB で予約」。終了済みの番組には予約ボタンを出さない。`allowControl` のときは既存の「予約」ボタンを「EPGStation で予約」に変えてどちらで録画するか分かるようにする (false なら従来どおり「予約」)。操作の失敗は既存のスナックバーに理由を出す (409/404/502/403/400 は `describeEdcbControlError` の日本語)。実行中はボタンを無効にして二重送信しない。削除は確認ダイアログ。操作後は一覧を取り直し、番組が変わったときの古い応答で表示を上書きしないよう世代番号を持つ。状態・一覧の取得失敗では EDCB の部分だけ何も出さず、ダイアログの既存機能を壊さない
- **純粋関数**: `client/src/util/EdcbViewUtil.ts` に `shouldShowEdcbControl` / `isEdcbControlReserveEnded` / `describeEdcbControlChips` / `buildEdcbControlOverviewRows` / `findEdcbControlReserve` / `buildEdcbControlChgOption` (変更差分の組み立て) / `describeEdcbControlError` を追加。表示判定・整形・差分・エラーの振り分けを 1 か所に揃えた
- **テスト**: `test/ut/client-edcb-view-util.test.js` に判定・チップ・行の絞り込み/並び替え・番組 ID 引き・差分・エラーのテストを、`test/e2e/edcb.spec.mjs` に 予約画面の制御 (無効化の PUT 本文 `{enabled:false}`・削除の確認とキャンセルなら未送信・設定の差分送信・`allowControl:false` で操作なし・320/390px の横はみ出し) と 番組ダイアログ (「EPGStation で予約」+「EDCB で予約」の POST 本文 `{programId}`・予約済みの表示・`allowControl:false` で従来どおり・409 のスナックバー) を追加。既存スタブ (`edcb.spec` / `mobile` / `screen-audit`) の status に `allowControl` を明示
- 注意: 実 EDCB 機器での確認は未実施 (サーバー側と同じく未確認)。制御は本番の予約に直接影響するため `edcb.allowControl` の既定は false

## 2026-12-10

### EDCB の予約を予約画面 (表示のみ) と EDCB 連携画面の取り込みゲートへ反映した (クライアント)

- **予約画面**: `client/src/views/Reserves.vue` の一覧表示の下に `client/src/components/edcb/EdcbReservesOverview.vue` を追加 (編集モード中は出さない)。マウント時に `GET /api/edcb/status` を 1 回呼び、`configured && showReserves` のときだけ `GET /api/edcb/reserves` の結果 (終了 = ended を除き開始日時の昇順、先頭 20 件 + 「すべて表示」) を「EDCB の予約 (表示のみ)」として出す。各行は EDCB バッジ・日時・局名 (`IChannelModel` から引く)・番組名で、duplicate は「EPGStation でも予約済み」、disabled は「EDCB 側で無効」のチップ。取得失敗 (403 = 管理者でない、503、502、ネットワーク) では何も描画せずページを壊さず、エラーも画面に出さない。オフライン起動 (`isOfflineStartup()`) では呼ばない。ポーリングしない。表示判定と行の絞り込み・並び替え・チップ種別は `client/src/util/EdcbViewUtil.ts` の純粋関数 (`shouldShowEdcbReserves` / `buildEdcbOverviewRows` / `EDCB_OVERVIEW_LIMIT`)
- **EDCB 連携画面**: `client/src/views/Edcb.vue` がマウント時に `GET /api/edcb/status` を読み (`IEdcbApiModel` / `EdcbApiModel` に `getStatus` を追加)、`allowImport === true` が確認できたときだけ予約の選択チェックボックス・「すべて選択」「取り込む」ボタン・確認ダイアログを出し (取得失敗でも取り込みを出さない安全側)、「取り込んでも二重録画になる」注意を 1 行出す。無効なときは警告 v-alert「予約の取り込みは無効です。…引き継ぐ場合のみ config.yml の edcb.allowImport: true で有効にしてください」を出し、予約一覧のプレビュー (状態ラベル付き) は残す。既存の 503 / 502 の未設定案内はそのまま
- **テスト**: `test/ut/client-edcb-view-util.test.js` に表示判定・行の絞り込み/並び替え/チップ・先頭 20 件のテストを、`test/e2e/edcb.spec.mjs` に `GET /api/edcb/status` のスタブ (既定 allowImport:true, showReserves:true) と allowImport:false の警告・予約画面の概要 (ended 除く・昇順・チップ・局名)・20 件制限・showReserves:false と 403 で出ないこと・320 / 390px の横はみ出しのテストを追加。`mobile.spec.mjs` と `screen-audit.spec.mjs` のスタブにも status を追加

### EDCB 連携に showReserves / allowImport を追加し、GET /api/edcb/status を追加した (予約の取り込みは既定無効)

- **背景**: 既存ツールが EDCB の録画完了時に録画ファイルを EPGStation へ登録しているため、EDCB の予約を取り込むと同じ番組が二重録画になる。予約の取り込みを既定で無効にし、「引き継ぎ用」として明示的に有効化しない限り使えないようにする。EDCB の予約を表示だけする機能 (showReserves) はクライアントが `GET /api/edcb/reserves` を使って実現する
- **設定**: `edcb.showReserves` / `edcb.allowImport` を追加 (どちらも既定 false)。`IConfigFile`・設定スキーマ (`ConfigSchema.ts`)・両テンプレート・設定マニュアル (`conf-manual.md` の `### edcb`) を揃えた。値は実行のたびに読み直すため再起動は要らない
- **API**: `GET /api/edcb/status` を追加 (`src/model/service/api/edcb/status.ts`)。`{ configured, showReserves, allowImport }` (`api.d.ts` / `api.yml` の `EdcbStatus`) を返す。`configured` は `edcb.url` が設定されていること (空文字・空白のみは EdcbClient と同じく未設定扱い)。未設定でも 200 で `configured: false` を返す。`/edcb` は既に `ADMIN_API_PREFIXES` に含まれるため、既存の EDCB API と同じく管理者限定
- **取り込みゲート**: `POST /api/edcb/reserves/import` は `edcb.allowImport` が true でないとき、何も書かずに `EdcbImportNotAllowed` (`EdcbApiErrors.ts` の `EDCB_IMPORT_NOT_ALLOWED`) を投げる。`resolveEdcbErrorStatus` は 403 に解決し、ハンドラ (`reserves/import.ts`) が 403 を返す。api.yml と apiDoc に 403 を追記
- **テスト**: `test/ut/edcb-api-model.test.js` に getStatus (未設定・設定済み・各フラグ・空文字 URL・ホットリロードで読み直し)、allowImport 未設定 / false の拒否 (予約の追加も EDCB 取得も発生しない)、allowImport true での従来どおりの取り込みを追加。既存の取り込みテストは config スタブに `allowImport: true` を足して通す
- 注意: クライアントは未変更 (表示制御はクライアント側で `GET /api/edcb/reserves` を使う現有の経路のまま)。ゲートはサーバー側で効くため、クライアントが何を送っても `allowImport` が無ければ取り込みは 403 になる

## 2026-12-09

### EDCB 連携の画面を追加した (予約の取り込み・ドロップ情報の同期)

- **画面**: `client/src/views/Edcb.vue` を追加し、ルーティングは `/#/edcb` (`client/src/router.ts`)、ナビゲーションは「転送管理」の直後に「EDCB 連携」(`mdi-video-box`) を追加 (`client/src/model/state/navigation/NavigationState.ts`)。2 つの区画にした — (1) 予約の取り込み、(2) ドロップ情報の同期
- **管理者限定**: 転送管理 (`client/src/views/Transfers.vue`) と同じ扱いで、最初に `IAuthApiModel.getStatus()` を読み、認証が有効で管理者でなければ警告を出して API を呼ばない。サーバー設定を開けるかは既存の `canOpenServerSettings()` (`client/src/util/ServerSettingsAccessUtil.ts`) で判定する
- **予約の取り込み**: 「EDCB から読み込む」で `GET /api/edcb/reserves` の計画を一覧する (開始日時・番組名・局名・状態)。状態は `importable` / `duplicate` / `unknownChannel` / `ended` / `disabled` を「取り込み可 / 重複 / 局が不明 / 終了 / 無効」のチップで出し、**選べるのは importable の行だけ** (それ以外の行はチェックボックスと行クリックの両方が無効)。「すべて選択」「選択を解除」があり、**初期状態は何も選択しない**。「選択した N 件を取り込む」は確認ダイアログを出し、中に「EDCB 側の予約は残るので、両方で録画されます。チューナー数と空き容量を確認してください。」とそのまま表示する。実行後は成功 / 失敗の件数と失敗理由 (ID と理由文) を結果パネルへ出し、一覧を読み直して選択を初期状態へ戻す
- **ドロップ情報の同期**: 「確認」で `GET /api/edcb/drops` の対応づけ予定を (番組名・drops・scrambles、補足として録画 ID とベースネーム) と件数で一覧する。「N 件を同期」は確認ダイアログ付きで `POST /api/edcb/drops/sync` を呼び、保存件数と未保存の理由を表示する。`synced: false` はスキップと失敗の区別が API 上で返らないため、文言を「未保存」にして理由文をそのまま並べた
- **ページ分割**: 件数が数百〜数千になるため表示は 50 件 / ページ (`EDCB_PAGE_SIZE`)。`v-pagination` を使い、狭い画面では表示ボタン数を 3 に減らす (`client/src/views/SeriesPending.vue` と同じ形)。送られてきた配列は並べ替えも切り出しもせず、予約は開始日時の昇順で安定化してから切り出す
- **二重実行**: 読み込み・取り込み・同期すべてを `busy` にまとめ、実行中は両区画の操作ボタンと確認ダイアログの送信ボタンを無効にする。取得は世代番号を持っており、古い応答が新しい一覧を上書きしない (`client/src/model/state/edcb/EdcbState.ts`)
- **未設定の案内**: 503 (`EdcbIsNotConfigured`) と URL 不正 (`EdcbUrlIsInvalid`) は `client/src/util/EdcbViewUtil.ts` の `describeEdcbApiError` で振り分け、`client/src/components/edcb/EdcbUnconfiguredGuide.vue` が config.yml の `edcb.url` の書き方 (例・http/https 制限・再起動不要) と「サーバー設定を開く」導線 (`/settings/system?tab=config&keyword=edcb`) を出す。502 (`EdcbRequestFailed` / ページング途中打ち切り) は再試行を促す文言へ分ける
- **狭い画面**: 表は `client/src/components/reserves/ReservesTableItems.vue` と同じ作りで、`smAndDown` では日付・時間・局名列を隠し、番組名の下に 1 行へまとめて出す。列は `min-width: 0` と `word-break` で折り返し、320 / 390 / 768 / 1280px で横はみ出しがないことを検証した
- **型・DI**: `client/src/model/api/edcb/` (`IEdcbApiModel` / `EdcbApiModel`) と `client/src/model/state/edcb/` (`IEdcbState` / `EdcbState`) を追加し、`client/src/model/ModelContainerSetter.ts` に登録。表示用の行モデルは `client/src/model/api/edcb/EdcbViewTypes.ts`。局名はクライアント側の `IChannelModel` から半角表示設定に従って引く
- **テスト**: `test/ut/client-edcb-view-util.test.js` (状態の文言・エラーの振り分け・結果の集計・ページ分割・日時整形)。`test/e2e/edcb.spec.mjs` (読み込み・選択制限・確認文言・結果と読み直し・同期・503 と 502・二重実行・4 幅ではみ出し)。`test/e2e/mobile.spec.mjs` に WebKit (iPhone SE / iPhone 14 Pro / iPad) での操作確認を 1 件追加。`test/e2e/screen-audit.spec.mjs` の画面一覧とスタブに `/edcb` を加えた
- 注意: 実 EDCB 機器での確認は未実施 (サーバー API と同じく応答 XML とドロップ数値の意味は EDCB 側の仕様に依存)。局名は EPGStation の局情報から引くため、EDCB 側の局が EPGStation に無ければ「局不明」となる (その行は取り込み不可)。ドロップ同期のスキップと失敗は API が区別しないため、画面上も区別できない

### EDCB 連携のサーバー API を追加した (予約の取り込み・ドロップログの同期)

- **設定**: `edcb.url` (例: `http://192.168.0.10:5510`) を追加。任意項目で、未設定なら EDCB API は 503 相当の明確なエラーを返す。http / https 以外の URL は拒否する。設定スキーマ (`ConfigSchema.ts`)・`IConfigFile`・両テンプレート・設定マニュアル (`conf-manual.md` の `### edcb`) を揃えた
- **EDCB 取得**: `IEdcbClient` / `EdcbClient` (`src/model/api/edcb/`) が **GET だけ**を送る (POST は実装しない)。`GET {url}/api/EnumReserveInfo` と `GET {url}/api/EnumRecInfo?index=N&count=500` (total まで繰り返す。ページが空のまま total に届かなければ途中打ち切りをエラーにする)。タイムアウト 30 秒、応答サイズ上限 64MiB、リダイレクトは追わない (`maxRedirects: 0`)。XML は既存の `parseEdcbReserves` / `parseEdcbRecInfos` (`src/util/EdcbXml.ts`) でパースする
- **API**: `GET /api/edcb/reserves` (取り込み計画。DB は変更しない)、`POST /api/edcb/reserves/import` (実行時に取得し直して計画を再計算し、指定 ID のうち importable のものだけを手動予約追加 `ReserveApiModel` → IPC で登録。eventId があり同じ局の番組が DB にあれば programId 指定、なければ時刻指定予約。EDCB のマージンが null でなければ秒を引き継ぐ。1 件の失敗で残りを止めず ID ごとに成否と理由を返す。同一 ID の重複指定は 1 回だけ処理する)、`GET /api/edcb/drops` (対応づけ予定。DB は変更しない)、`POST /api/edcb/drops/sync` (予定の保存)
- **ドロップの対応づけ**: 時刻ではなくファイル名。EDCB の filePath のベースネーム (`\` と `/` の両方を区切り) と登録済み video file のベースネームが一致する録画だけ。同じベースネームが EDCB 側か EPGStation 側で複数ある場合は対象外。`EdcbMatcher.ts` の `matchRecInfos` / `RecordedKey` をファイル名ベースの `matchRecInfosByFileName` / `RecordedFileKey` (+ `getFileNameBasename`) に置き換えた (テストも置き換えた)
- **保存方法**: 既存のドロップログ出力先 (`config.dropLog`) に `edcb-{recordedId}.log` (EDCB の情報を記した短いテキスト) を作り、`DropLogFile` (errorCnt=0, dropCnt=drops, scramblingCnt=scrambles, filePath はベースネームのみ。RecorderModel の保存形式に合わせる) を挿入して `recorded.dropLogFileId` に紐づける (`IRecordedDB.updateDropLogFileId` を追加)。dropLogFileId が既にある録画は上書きしない。途中で失敗したら作ったファイルと行を戻す
- **型・仕様**: `api.d.ts` に `EdcbReserves` / `EdcbReserveImportOption` / `EdcbReserveImportResult` / `EdcbDrops` / `EdcbDropSyncResult` ほか、`api.yml` にパスとスキーマを追加。DI は `ModelContainerSetter.ts` に `IEdcbClient` / `IEdcbApiModel` を登録
- **テスト**: `test/ut/edcb-api-model.test.js` (HTTP と DB はスタブ。未設定・重複実行・部分失敗・dropLogFileId ありはスキップ・同名複数はスキップ・保存とロールバック)。`test/ut/edcb-matcher.test.js` のマッチャ部を `matchRecInfosByFileName` へ置き換えた
- 注意: 実 EDCB 機器での確認は未実施 (応答 XML・ページング・ドロップ数値の意味は EDCB 側の仕様に依存)。ベースネーム的一致は大文字小文字を区別する
## 2026-12-20

### REGZA でライブを見られるようにし、DTCP-IP の暗号化配信 (ライブ) を足した

- **背景**: DLNA のライブを REGZA で開くと一覧が空で、再生もできなかった。REGZA の実機の応答と、Panasonic / REGZA のレコーダーの応答を取って比べた。
- **一覧が空だった原因**: REGZA は、`res` の第 4 フィールドに `DLNA.ORG_PN` が無い項目を一覧から外す (MIME の種類は関係しない)。`video/mpeg:*` の形だったため、ライブも録画も出ていなかった。
- **再生できなかった原因**: ① ライブは 188 バイトの TS だったが、REGZA が受け付けるのはタイムスタンプ付き 192 バイトの形式 (`video/vnd.dlna.mpeg-tts`)。② 同じ URL を短い間隔で 2 回取りに来る (1 本しか許さない枠で 2 回目が 503 になっていた)。③ 映像の取得に成功してからヘッダーを返していたため、選局に 1〜2 秒かかる間に REGZA が諦めていた。
- **やったこと**: ライブの `res` を PN 付きの TTS (`/live/<局 ID>.m2ts`) にし、同時配信を 2 本、ヘッダーを先に返す。SOAP の `SortCriteria` は 709 で拒否せず無視する。DIDL に `arib` と `regza` の名前空間を宣言し、ライブの項目を放送番組の形 (`videoBroadcast`、チャンネル番号、`arib:objectType`) にした。ライブの TS の表 (番組情報・局名・ロゴ・時刻) を覚えて先頭へ差し込む (`liveSi`、`DlnaTsSi.ts`)。
- **DTCP-IP (ライブ)**: Python sidecar に Source を実装し (`dlna-sidecar/epgstation_dlna_sidecar/dtcp_source/`)、REGZA との認証 (AKE)・暗号化配信を実機で確認した。実機で分かった要点: 送出側のコマンドの `role` は 0、AKE の前後に REGZA が送る `0x20` は未実装、`0x80` は認証の記録の有無で受理/拒否、配信中の `0x13` (受信した PCP の nonce を含む 26 バイト) は受理する。認証済みの鍵は `data/dtcpSourceState.json` に保存して再起動後も引き継ぐ (REGZA は鍵を覚えていて認証をやり直さないため)。
- **番組情報・ロゴ (REGZA)**: Panasonic のレコーダーでは出る番組情報 (番組名・概要・詳細・ジャンル・映像形式) が EPGStation では出なかった。REGZA の画面は EIT の記述子から作られているため、配信する TS の SI を Panasonic の「1 サービスだけの TS」に近づけた。ライブの TS から PAT・PMT・SDT・NIT・EIT (現在と次、番組表)・BIT・CDT を覚え (`DlnaSiTracker`、`data/dlnaSiCache.json` へ保存)、新しい接続の先頭と、ロゴが流れてこない間に差し込む (`liveSi`)。さらに SDT・EIT から他のサービス・他の TS の分を除き、現在の番組を実行中 (4)、次を未実行 (1) にして CRC を付け直す (`liveSiNormalize`)。時刻は保管せず、そのときの TDT を作る。DIDL は Panasonic と同じ放送番組の形 (`videoBroadcast`、`channelNr`、`arib:objectType`、`regza:network_id`/`service_id`) にし、機器記述の JLabs 宣言は `compatDeclarations` で足せる。
- **REGZA の番組情報は SIT から作られる**: pydtcpip の `stream` で Panasonic のライブ (NHK 総合1・仙台) の TS を取って構造を比べた。Panasonic の TS は 192 バイトの TTS で、PID は PAT・SIT (`0x1f`)・PMT・PCR・H.264・AAC×2・字幕の 8 本だけ。**SDT・EIT・NIT・TOT・CDT は無く**、PAT のプログラム 0 が SIT を指す。SIT (table_id `0x7f`) の送出情報ループに部分 TS 記述子 (`0x63`)・ネットワーク識別 (`0xc2`、`JPNTB` + ネットワーク ID)・TS 情報 (`0xcd`)、サービスのループに部分 TS 時刻 (`0xc3`)・サービス記述子 (`0x48`) と現在の番組の記述子 (短形式・拡張形式・コンポーネント・音声・内容など) が入っている。そこで既定 (`liveSiFormat: sit`) で、放送波の EIT・SDT・NIT から同じ SIT を作って 0.5 秒おきに PID `0x1f` へ入れ、PAT を付け替え、NIT・SDT・EIT・時刻・BIT・CDT を外す (`DlnaTsSi.ts`)。従来の形は `liveSiFormat: broadcast`。
- **暗号化なしの res**: DTCP-IP が使えるときは出さない (既定。`showUnencrypted: true` で出す)。使えないときは、再生できるよう常に出す。
- **未対応・未確認**: 録画の暗号化配信 (188→192 バイトの変換とシークの換算が必要)、`0x13` の内容の検証、ロゴ (CDT) を放送波から一度も受けていないときの表示。
- **注意**: `dtcpSource` の認証情報は環境変数で渡し、設定ファイル・ログへ出さない。許諾の範囲は利用者が確認する。

## 2026-12-07

### タグの Release に Android・iOS のアプリを載せ、アプリの版を 1 か所で決める

- **Release の資産**: 従来のサーバー用アーカイブと Docker に加え、`EPGStation-android.apk` (Release ビルド、debug 鍵で署名。CI に鍵が登録されていれば固定の鍵、なければ使い捨ての鍵) と `EPGStation-ios-unsigned.ipa` (未署名。実機へ入れるには利用者自身の署名が必要) を載せる。アプリは再利用せず、毎回そのタグから作る。`publish` は両方の成功を待つ
- **アプリの版**: `mobile/app-version.xcconfig` の `APP_VERSION_NAME` と `APP_BUILD_NUMBER` が、Android (`versionName` / `versionCode`) と iOS (`MARKETING_VERSION` / `CURRENT_PROJECT_VERSION`) の両方の正本。本体の版とは連動しない。配信ごとに `APP_BUILD_NUMBER` を増やす
- **CI の整理**: `nightly.yml` の毎日の定期実行を止めた (main への push ごとの CI と同じ内容。手動実行は残す)。Release の `verify` の OS 行列は、OS ごとの期待値の照合のため残した

### 外部機器 (DLNA) の録画を開いたときの既定の再生方式を、設定で決められるようにした

- **設定 (設定画面の再生まわり、端末ごと)**: 「MPEG-2 の録画」と「H.264 などその他の録画」で、既定の再生方式を選ぶ。選択肢は「そのまま再生 (端末で変換)」と、サーバーの配信設定 (録画 (元 TS)) にある HLS / M2TS-LL の各画質。既定は MPEG-2 が HLS 1080p、それ以外はそのまま再生
- **判定**: 機器が広告した映像コーデック (`videoCodec`) が MPEG-2 かどうかで選ぶ。不明はその他の側。指定の配信設定がサーバーに無ければ、同じ方式の 1080 を含む設定、無ければ先頭、圧縮できる設定が無ければそのまま再生にする (`resolveExternalPlaybackDefault`)
- **変わらないこと**: 再生中にプレイヤーの設定メニューで方式を変える操作はそのまま使える。DTCP-IP の認可・コピー制御の経路は変えない

### 外部機器 (DLNA) の録画を、ストリーム保存でサーバーへ取り込む (オフライン再生の前提)

- **方針**: コピー消費 (Move) は使わない。録画機が配信する原本画質のストリームを保存する、pydtcpip の「ストリーム保存」(`save_stream`) を使う。機器の録画も残りコピー回数も変わらない。保存した録画は通常の録画として扱え、既存のオフライン保存 (他の録画と同じ) が使える。
- **許可の判定**: `StreamSavePolicy.canSaveStream(input): boolean` に集約した (`src/model/transfer/StreamSavePolicy.ts`)。pydtcpip の TUI は「機器が Move の開始を拒否し、かつ原本画質のストリームを配信している」ときだけストリーム保存を出すが、Move を試すとコピーを消費しうるため、録画一覧のメタデータで同じ条件を判定する。DTCP-IP の録画は、**原本画質と機器が示した版**で、**移動専用でなく**、**機器が Move 非対応と広告**しているときだけ許可する (Move に対応している・対応が不明・原本画質の証拠なしは許可しない)。保護されていない録画 (版も録画も保護なし) は許可する。版は保護なしでも録画が保護ありのものは許可しない。理由の一覧は `getBlockReasons` で取れる (画面・ログ用。判定そのものは真偽)。
- **実装**: 転送の種別に `stream` を追加した (`TransferMode`、`MediaTransferJob.mode`、`api.yml`)。作成時の事前確認で `STREAM_SAVE_NOT_ALLOWED` として拒否する。sidecar に `startSave` を追加した (`server.py`、保護されていない録画の複製は `plain_copy.py`)。Move と違い FINALIZE を送らず、取消・失敗は安全にやり直せる。再起動時に途中だったジョブは失敗にして (要確認にはしない)、実行待ちは続ける。完了後の機器のコピー回数の取り直しはしない。
- **画面**: DLNA 録画の取り込みダイアログは、Move をやめてストリーム保存だけにした。許可されない録画は、理由つきで拒否される。
- **不具合の修正**: ジョブの作成が種別を常に `move` に固定していたため、種別を引き継ぐようにした (固定のままだと、ストリーム保存のつもりのジョブが Move として実行されるところだった)。
- **検証**: UT `stream-save-policy` (判定の全分岐、事前確認、再起動の復旧)、`transfer-job-manage-model` (事前確認は Move を試さない、`startSave` だけを送り `startMove` を送らない、FINALIZE なし、失敗後の再試行、再起動の復旧)。sidecar の pytest `test_save.py` (保護録画のストリーム保存、原本画質でない版・保護の食い違い・認証情報なしの拒否、保護されていない録画の複製、ホストの確認、全体を受け取れなかった場合の破棄)。**実機 (録画機) でのストリーム保存は未検証**。
- **Move の API**: `mode: move` は API に残っている (画面からは使わない)。

### 全サービスで録画された外部録画を、サービスを選んで再生できるようにする

- **背景**: stuayu-ensei の外部録画は全サービス (複数番組) で録画されており、そのまま再生すると再生側がワンセグのデータを優先して選んでしまう。
- **サーバー**: 機器のデータから、指定したサービス (TS の `program_number`) だけを残す TS フィルターを追加した (`TsServiceFilter.ts`)。PAT をそのサービス 1 つだけの内容に作り直し (CRC を計算し直す)、そのサービスの PMT・映像・音声・字幕・PCR だけを通す。188 バイトと 192 バイト (BDAV、先頭 4 バイトを保つ) の両方に対応し、PAT / PMT が見つからない・指定のサービスが無いときはデータを変えずに流す。`GET /api/dlna/devices/{deviceId}/items/{itemId}/services?resource=N` で、データの先頭 (8 MiB) を ffprobe に渡してサービスの一覧を返す (保存しない。結果は 10 分覚える)。ワンセグ (映像が 320 画素幅以下、または名前) を避け、最も大きい映像のサービスを `defaultServiceId` にする (`ExternalServiceUtil.ts`)。`service` クエリを、`stream` (そのまま再生)・`m2tsll`・`hls` に追加した。
- **画面**: 外部録画の視聴画面で、MPEG-TS の録画が **2 サービス以上**のときだけ「サービス」の選択を出す。既定は最も大きい映像のサービスで、選び直すと今の開始位置から作り直す。再生方式 (そのまま / サーバー圧縮) を変えても、選んだサービスを保つ。1 サービスだけの録画・MPEG-TS 以外・調べられないときは、従来どおり指定しない。
- **検証**: UT `ts-service-filter` (手作りの 2 サービス TS で PID・PAT・CRC・チャンク境界・192 バイト・フォールバック、ffmpeg で作った実物の 2 サービス TS で ffprobe の番組数と実際の復号)、`external-service` (分類・既定の選び方・ffprobe による調査・フィルターを通した入力)、`client-dlna-playback-util`。実ブラウザの E2E (`external-mpeg2.spec.mjs`) で、既定のサービスで再生・選び直し・1 サービスでは出さないことを確認。
- **未検証**: stuayu-ensei の実録画 (全サービス、保護あり) での確認。ワンセグを実際に避けられるか、サービス名が取れるか (ffprobe の `service_name`)。調査は先頭 8 MiB だけを読むため、番組の途中から現れるサービスは一覧に出ない場合がある。

### 外部機器 (DLNA) の録画を、サーバーで圧縮して再生できるようにする (画質選択・M2TS-LL・HLS)

- **目的**: 外出先で外部録画 (機器のデータをそのまま流すと通信量が多い) を見るため、他の録画と同じ配信設定の画質で、サーバーが圧縮してから配信する。
- **サーバー**: 録画の配信 (`RecordedStreamBaseModel`) に、動画ファイルの代わりに機器のデータを入力にする口 (`RecordedStreamOption.externalSource`) を追加した。入力はエンコーダの標準入力へ流すだけで、**復号したデータをファイルに保存しない** (保護録画の保存は、機器が許す移動 (コピー消費) の経路だけ)。DTCP-IP の復号中継 (`IDlnaDtcpFeed`) と HTTP 中継 (`IDlnaPlaybackProxy`) は、応答の代わりに受け皿 (`ResponseSink`) へ書き込ませて再利用する (`DlnaExternalStreamSource.ts`)。
- **認可の変更**: `/dlna` 配下の API (機器・録画の一覧、再生可否、配信、サーバー圧縮の配信、探索・同期・機器登録) を、管理者限定から **ログインが必要** (管理者でなくてよい) に変えた。匿名アクセスの設定が有効でも、`/dlna` は匿名で通さない (`isLoginRequiredApiPath`、`ServiceServer.ts`)。転送ジョブ (`/transfers`、Move・ダビング受信) と DTCP 認証情報 (`/dtcp`) は従来どおり管理者限定。
- **API**: `GET /api/dlna/devices/{deviceId}/items/{itemId}/m2tsll` (MPEG-TS を直接返す)、`GET .../hls` (`streamId` を返し、再生は `/streamfiles/stream{id}.m3u8`)。画質は録画 (元 TS、`recorded.ts`) と同じ `mode` / `profile`。`ss` (開始位置) は機器が時間シークを広告した版だけ (未広告は 400)。ログインが必要 (管理者限定ではない。匿名アクセスは許可しない)。エラーは 404 (録画なし)・409 (利用不可)・502・503 に対応させた (`responseStreamStartError`)。
- **画面**: 外部録画の視聴画面に「再生方式」(そのまま再生 / サーバーで圧縮 (M2TS-LL) / サーバーで圧縮 (HLS)) と「画質」を追加した。サーバーに該当の配信設定が無い方式は選べない。方式・画質を変えると、今の開始位置から作り直す。HLS は 5 秒ごとに保持 (`keep`) を伝え、方式を戻す・画面を離れると停止する (`NormalVideo.vue`)。
- **検証**: UT `external-stream-source` (12 件: 受け皿、工場、画質の解決、配信本体の入力・時間シークの扱い)、`client-dlna-playback-util`。実際の ffmpeg で、既存の M2TS-LL プロファイルのコマンドが、標準入力の MPEG-2 TS (640x360) を H.264 (1280x720) + AAC に変換することを確認。実ブラウザの E2E (`external-mpeg2.spec.mjs`、45 回の繰り返しで失敗なし) で、方式の切り替え・配信 URL・HLS の開始/保持/停止・映像の描画を確認。
- **未検証**: 実機 (保護録画 DTCP-IP) からの変換配信。HLS・M2TS-LL の画面での再生位置の指定 (機器が時間シークを広告した保護録画のみ) の実機確認。同時に復号できるのは 2 件までで、上限を超えると 503。
- **未対応 (フェーズ 3)**: 外部録画のオフライン再生 (飛行機内など)。保護録画は、視聴配信で復号したデータを保存してオフラインへ配る方式にはできない (コピー制御の迂回になるため)。機器が許す移動 (コピー消費) でサーバーへ取り込み、通常の録画としてオフライン保存する経路で対応する。

### 外部機器 (DLNA) 録画のサーバー圧縮で、映像と音声がずれる・ブロックノイズが出る・M2TS-LL が固まる不具合を直す

- **症状と原因** (stuayu-ensei の東芝 REGZA の DTCP-IP 録画で再現):
  - **HLS のブロックノイズ・音の欠け・ずれ**: 機器は TS を **192 バイト (BDAV、先頭 4 バイトの時刻付き)** で送る。HLS の経路の ARIB 字幕変換 (`AribSubtitleTimedMetadataTransform` / `AribId3Extractor`) は 188 バイト固定で読むため、映像・音声のパケットが壊れた。実データを通すと、MPEG-2 のエラー 394 件・AAC のエラー 118 件。サーバーの HLS 出力では、音声のパケット欠落が約 9%、映像のコマ落ちが 44 箇所。生データ自体にパケットの連続性エラーはない。
  - **M2TS-LL が途中で固まる**: 外部録画の mpegts.js の設定が空 (`{}`) で、既定の lazyLoad が前方バッファの上限 (約 170 秒先) で接続を切るため、再生位置がそこへ着くと止まる。Chrome へサーバーと同じ供給 (先頭 45 秒を一気に、以降 1.5 倍速) で 703 秒分を流すと、再生位置 440.4 秒で停止した。
- **修正**: 機器の入力を 188 バイトにそろえる `TsPacketNormalizer` を新設し、外部入力 (`DlnaExternalStreamSource`) で常に通す (188 バイトは変えず、TS でないデータは壊さず通す)。外部録画の mpegts は、録画の M2TS-LL と同じ追従型 (`isLive`、再生済み領域の解放) にした (`NormalVideo.vue`)。
- **その他**: M2TS-LL の配信 URL に必須の `ss` を常に付ける (開始位置 0 で 400)。HLS は配信が有効になるまで待ってから `m3u8` を渡す (404 を再取得されず映らなかった)。再生方式・画質の切り替えを、動画の下のセレクトから、プレイヤーの設定 > 画質へ移した (診断表示の「配信方式を変更」も同じメニューを開く)。
- **検証**: UT `ts-packet-normalizer` (6 件)、`external-stream-source`、`client-dlna-playback-util`。修正後の経路へ実データを通すと、MPEG-2・AAC のエラーは 0 件 (末尾の切断由来の 4 行のみ)。同じ mpegts.js の追従型の設定では、400 秒まで止まらなかった。
- **未検証**: 反映後の実再生 (HLS・M2TS-LL)。「そのまま再生 (端末で変換)」の映像と音声のずれ (192 バイトのままクライアントの変換器へ渡している点は未確認)。複数サービスの録画での HLS。

### アプリの接続先の切り替えを、全画面共通のタイトルバーに置く

- **背景**: 接続先の切り替えは「設定 > 接続先の設定を開く > 一覧 > 選択」と深い所にあり、使いづらかった。
- **変更**: アプリ (Android・iOS) で接続先が **2 件以上**あるときだけ、全画面共通のタイトルバー (`TitleBar.vue`、トップ画面を含む) の右に、現在の接続先の名前のボタンを出す (`ConnectionSwitcher.vue`)。押すと一覧 (現在の接続先に印) が開き、1 回の選択で切り替わる。一覧の最後に「接続先を管理」(従来の設定画面) がある。接続先が 1 件のときは何も出さない。Web ブラウザでは出ない。
- **ネイティブ**: `EpgsApp` プラグインに `getConnectionProfiles` (id・名前・URL・選択中。認証情報と Cookie は返さない) と `selectConnectionProfile` (保存して、その接続先でアプリ本体の画面を作り直す) を追加した (`EpgsAppPlugin.kt`、`EpgsAppPlugin.swift`、`GatewayApp.swift`、`SceneDelegate.swift`)。
- **検証**: UT `client-connection-switcher` (1 件以下で出さない・応答の整形)。Android エミュレータで、2 件目を登録すると右上にボタンが出て、一覧から切り替えると保存されて画面が作り直され (選択中の印が移る)、再起動後も選択が保たれることを確認 (接続先は GET のみ通す読み取りガードのプロキシ経由)。iOS は Simulator 向けのビルドが通ることまで確認し、**iOS の実行は未確認**。

### Android アプリの接続先設定画面を作り直す

- **背景**: 入力欄が装飾のない素の見た目で、ステータスバーと重なり、説明もエラーの表示もなく、使いにくかった。
- **変更**: 編集画面を「接続先 (表示名・外部 URL・サブディレクトリ)」「自宅の LAN」「認証 (Cloudflare Access・Basic、必要なときだけ開く)」のカードに分け、ラベル・入力例・説明・欄ごとのエラー表示を付けた。外部 URL は `https://` を省略すると補い、保存前に「接続を確認」で `GET /api/version` を送って届くか・EPGStation か・認証が要るかを表示する (外部 URL と、入力があれば LAN URL)。パスワード欄は表示の切り替え付き。システムバー・キーボードの分だけ余白を取り、保存ボタンは下に固定。一覧画面もカード化し、使用中の印・「開く」「編集」「削除」・認証の種類 (値は出さない) を表示する。端末の明暗に合わせた配色。
- 実装: `SettingsUi.kt` (共通部品)、`ConnectionTester.kt`、`ProfileEditActivity.kt`、`SettingsActivity.kt`。検証: `ConnectionTesterTest` (Android 単体テスト)、エミュレータで一覧・追加・入力エラー・接続確認 (`https://fuku-epgs.stuayu.com` への GET のみ)・認証の開閉を目視。実機 (Xiaomi) の見た目は未確認。

### 外部機器 (DLNA) の MPEG-2 録画を、ブラウザで映像が黒くならないように再生する

- **不具合**: 外部録画 (DLNA) をブラウザで再生すると、MPEG-2 の録画 (例: 映像 MPEG-2 / 14.7 Mbps / 60i、原本・保護) は音声と再生時間だけ進み、映像が黒いままだった。ブラウザは MPEG-2 の映像を復号できないが、外部録画の配信は機器のデータをそのまま mpegts.js へ渡すだけで、変換する経路が無かった。
- **修正**: 再生候補 (`GET /api/dlna/devices/{deviceId}/items/{itemId}/playback`) に、機器が広告した映像コーデック `videoCodec` を追加した (`api.yml`、`IDlnaSyncModel.ts`、`DlnaPlaybackAvailability.ts`)。クライアントは、MPEG-TS で映像が MPEG-2 のとき、端末が `mpeg2toh264` に対応していれば、録画の Original MPEG-2 と同じ端末側の H.264 変換で再生する (`getExternalDlnaWebPlaybackType`、`NormalVideo.vue`)。端末が非対応、またはコーデックが不明なときは従来どおり mpegts.js へ渡す。
- 検証: ffmpeg で作った MPEG-2 の TS を使う実ブラウザの E2E (`test/e2e/external-mpeg2.spec.mjs`)。修正前の経路 (コーデック不明) は `videoWidth = 0` で黒いまま、修正後は 640x360 で再生位置が進む。UT `client-dlna-playback-util` / `dlna-playback-availability`。**実機の保護録画 (DTCP-IP) をブラウザで再生しての確認は未実施**。
- 未対応: サーバー側で圧縮して配信する方式 (画質選択・HLS・M2TS-LL) は別途対応する。

### Android のネイティブプレイヤーで、全画面の映像が引き伸ばされる不具合と、字幕ボタンが無い不具合を直す

- **映像の縦横比**: SurfaceView は与えられた大きさへ映像を引き伸ばすだけで、縦横比を保たなかった。全画面で映像の枠が端末の比率 (例 2.16:1) になると、16:9 の映像が横へ伸びていた。映像の表示上の縦横比 (`videoSize` の幅 × 画素の縦横比 / 高さ) を `NativePlayerEngine` から `NativePlayerSurface.setVideoAspect` へ渡し、`fitRectToAspect` (`PixelRect.kt`) で矩形の中へ収めて中央に置く。余白は SurfaceView の背面に置いた黒い View で塗る (窓の背景が白く、余白が白く見えるため)。縦横比が分からないとき・矩形と一致するときは従来どおり矩形いっぱい。
- **字幕ボタン**: 字幕の切り替えは設定メニュー (歯車) の中にしか無かった。字幕が使えるとき (`hasSubtitles`) に、操作バーの右側へ切り替えボタン (`native-video-subtitle-toggle`) を出す。設定メニューの項目も残す。
- 検証: Android 単体テスト `PixelRectTest` (収め方 3 件を追加)、UT `client-native-video-wiring` (字幕ボタンの配線)。**実機 (Xiaomi 2602EPTC0R) での全画面の見た目は未確認** (アプリの再ビルドが必要)。
- 未対応: 全画面の画面左端に見えた白い帯 (切り欠き側の余白とみられる) は、原因を確かめていない。

### CM 検出に Amatsukaze の CM 解析を使えるようにし、外部録画の取り込み時にも実行する

- **方式の追加 (`cmDetection.engine`)**: 既存の「主音声の無音だけ」の方式 (`silence`、既定) に加えて、Amatsukaze の CM 解析 (`amatsukaze`) を選べる。`AmatsukazeCLI --mode cm` (エンコードをしない CM 解析だけのモード) を、EPGStation から子プロセスとして起動し、無音・シーンチェンジの解析 (`chapter_exe`)、ロゴ (あれば)、`join_logo_scp` のコマンドファイル (`jlsCommand`、既定 `JL_標準.txt`) の結果から、Amatsukaze が「カットする」と判断した区間 (Trim AVS の補集合) を CM とする。番組の先頭・末尾の短い切り落とし (10 秒未満) は CM にしない。
- **時間軸の補正**: Amatsukaze のフレーム番号は映像の先頭が 0。TS は音声が映像より約 0.3 秒先に始まるため、ffprobe で映像の開始位置を求め、プレイヤーの時間軸へそろえてからチャプターにする (補正なしでは、境界が約 0.3 秒早くなる)。
- **ロゴ**: 放送局 (サービス ID) が一致するロゴ (`logoDir` の `SID<サービス ID>-<番号>.lgd` と、EPGStation が作ったロゴ `generatedLogoDir`) だけを渡す。ロゴの無い局は、無音とシーンチェンジだけで判定する。
- **ロゴの自動生成 (`autoGenerateLogo`、既定 `auto` = 地上波・BS・CS すべて)**: ロゴの無い放送局を初めて解析するとき、その録画から `AmatsukazeGenLogo -i <録画> -o <ロゴ>` でロゴを作り (30 分の録画で約 2.5〜6 分)、続けてそのロゴで解析する。作ったロゴは `data/cm-logos/SID<サービス ID>-1.lgd` に置き、2 回目からは作らない。**Amatsukaze のロゴフォルダーには置かない** (置くと、Amatsukaze のエンコードでもロゴ消しの対象になる)。
- **取り込み時にも実行 (`cmDetection.runOnImport`、既定 true)**: 取り込みフォルダーの自動監視・手動の取り込み・アップロードで追加した動画も、録画完了時と同じ検出を行う (`ICmDetectionManageModel.addImported`)。
- **安全**: 動画のあるフォルダーには何も書かず、作業用ファイルは専用の一時フォルダーに作って終わったら消す (`--copy-trimavs` は入力の隣へ書くため使わない)。解析は 1 件ずつ実行し、上限時間 (`timeoutMs`) を超えたときは自分で起動したプロセスだけを止める。Amatsukaze で解析できなかったときは、無音のみの方式で続ける (`fallbackToSilence`、既定 true)。
- **作り直し**: 方式を切り替えたあとの検出では、EPGStation が作った前回の結果 (証拠 JSON `.cm-detection.json` がある) を作り直す。証拠の無いチャプター (Amatsukaze のエンコードや利用者が置いたもの) には触れない。証拠 JSON に、使った方式・区間・ロゴ・各区間の種別・映像の開始位置のずれを残す (version 2)。
- **実測 (Windows、Amatsukaze 1.1.1.6、stuayu-ensei の録画 30 分 5 番組)**: 各番組を 30 秒おきに 60 コマ抜き出し、検出した CM 区間を赤枠にしたコンタクトシートで、CM と本編の取り違えを目視で確認した。解析は 1 番組あたり 2〜4 分 (TS 解析 2 分強、無音・シーンチェンジ 50 秒、join_logo_scp 46 秒)。
    - 地上波 (ミヤギテレビ「薬屋のひとりごと」・「名探偵コナン」、仙台放送「東京リベンジャーズ」、TBC「追放された転生重騎士…」): **ロゴ無しで、CM と本編の切り替わりを取り違えなく検出**できた (番組・CM の境界は、先頭・末尾の CM を含めて合っていた)。
    - BS 局: **ロゴ無しでは CM を取りこぼした** (BS12「アポカリプスホテル」は 3 か所中 2 か所を未検出、BS 日テレ「薬屋のひとりごと」は 1 か所を未検出・1 か所を途中まで)。録画から作ったロゴを使うと、BS12 はすべて検出でき、BS 日テレも 3 か所とも検出できた (番組末尾の「次回予告」も CM として切られる場合がある)。
    - 地上波でも作ったロゴを使うと、同じ結果 (コナン) か、CM の末尾 15 秒を取りこぼす (東京リベンジャーズ) 例があった。利用者の指示で、ロゴの自動生成は地上波にも行う (取りこぼす局は `never` かロゴの差し替えで避ける)。
    - 実機で、この変更のコード (`AmatsukazeCmDetector`、ロゴ生成を含む) を直接動かして、解析 (ロゴ生成約 2.5 分 + 解析 142 秒) と結果 (CM 3 か所) を確認した。
- 設定: `cmDetection.engine` / `runOnImport` / `amatsukaze.{root,jlsCommand,logoDir,generatedLogoDir,autoGenerateLogo,timeoutMs,fallbackToSilence,extraArgs}` を追加 (`extraArgs` は config.yml のみ)。画面 (システム設定) から編集できる。
- 注意: Amatsukaze 方式は Windows で、Amatsukaze が同じマシンにあるときだけ使える。

## 2026-12-06

### 取り込みフォルダーの監視を GUI で管理でき、追加・削除に追従するようにした

- **録画済み画面に「取り込み」タブを追加**: 監視の状況 (自動監視の有効・無効、直近の走査の結果、次の走査)、フォルダーごとの状態 (アクセスできるか、変更通知で監視できているか、取り込み済み・ファイルなしの件数)、取り込み済みの外部ファイルの一覧 (状態・フォルダー・キーワードで絞り込み) を見られる。「今すぐ再走査」と「監視設定」(フォルダーの追加・削除、監視の設定) もここから行う。変更は再起動なしで反映される。
- **追加・削除への追従**: 定期走査に加え、ファイルの変更通知 (`fs.watch`) でも走査する (`importWatchRealtime`、既定 ON)。通知が届かない NAS などの共有フォルダーは、定期走査だけで追従する (どちらのフォルダーでも使える)。元ファイルが無くなったとき (`importWatchOnMissing`: `mark` = 「ファイルなし」の印を付けて残す / `delete` = 猶予の後に登録だけを削除) と、フォルダーを設定から外したとき (`importWatchOnDirRemoved`: `keep` / `delete`) の扱いを設定で選べる。**実ファイルには一切触れない**。
- **安全装置**: フォルダーに触れない間は何も判断しない。一度に大半のファイルが無いと判定されたときはフォルダーの切断とみなして削除しない。削除は印を付けてから猶予 (`importWatchMissingGraceSec`、既定 3600 秒) が過ぎたときだけ。プロテクトされた録画は削除しない。書き込み中のファイル (更新から 30 秒未満) は取り込まない。
- **DB**: `video_file` に `importStatus` (`missing` / `detached` / null) と `importStatusAt` を追加 (sqlite / mysql のマイグレーション `AddVideoFileImportStatus`)。
- **API**: `GET /api/recorded/import/watch` (状況)、`POST /api/recorded/import/watch/scan` (再走査)、`GET /api/recorded/import/items` (一覧)。状況は Operator のメモリ上の状態を IPC (`getImportWatchStatus` / `scanImportWatch`) で取る。`PUT /api/settings/system` の `config.importDirs` は、名前の形式・重複・録画ディレクトリ名との衝突・相対パスを保存前に検証する (`ImportDirsInvalid`)。
- **不具合の修正**: 監視が複数の取り込みフォルダーの先頭の名前を、すべての新規ファイルの親ディレクトリ名にしていた (2 つ目以降のフォルダーのファイルが、1 つ目のフォルダーのものとして登録されていた)。見つけたフォルダーの名前を使う。`VideoUtil` と `RecordedManageModel` は取り込みフォルダーを構築時のコピーで持っていたため、画面で変えても反映されなかった。`IConfiguration.getImportDirs()` から都度読む。
- 設定項目: `importWatchRealtime` / `importWatchOnMissing` / `importWatchMissingGraceSec` / `importWatchOnDirRemoved` を追加。`importDirs` / `importWatch` / `importWatchIntervalSec` は再起動不要になった (`importDirs` は GUI 編集可能 (`customEditor`) になった)。
- 注意: 実機の NAS・SMB・NFS での変更通知の挙動は未確認 (定期走査で追従する設計)。実サーバーでの確認は未実施。

## 2026-12-05

### PiP・バックグラウンド移行で、音声が切れる・映像が出なくなる不具合を直した

- **原因 1 (PiP 中に配信が止まる)**: サーバーは 15 秒間 keep (停止タイマーの更新) が来ないと HLS 配信を止める。keep は WebView の JS が送るが、アプリが背景・PiP に回ると WebView の JS は止まる (実測: `WebContent ... updateFreezerStatus: isFreezable=1`)。そのため、PiP の映像と音声が約 15 秒で途切れた。ネイティブ側 (iOS: `NativeStreamKeeper`、Android: `StreamKeeper`) でも keep を 5 秒ごとに送り、JS が止まっても配信を保つ。JS の keep を遮断しても、配信が 15 秒を超えて 38 秒生きることをシミュレーターで確認した。
- **原因 2 (背景から戻ると配信を作り直す)**: `NativeStallWatchdog` は、JS が止まっていた間 (10 秒以上) を「再生が止まっていた」と数え、復帰した最初の確認で配信を作り直していた (映像が出ない・音声が切れる)。確認の間隔が 3 秒を超えたとき (`isSuspendedGap`) と、画面が見えるようになったとき (`visibilitychange`) に、計測を仕切り直す。
- **音声専用へ切り替えたとき**: 見えない映像の配信を保持し続けないよう、ネイティブ keep を止める (iOS: 通知 `audioOnlyDidStart`、Android: `MainActivity.onStop`)。背景では音声専用の配信だけが残り、復帰すると映像が再開することをシミュレーターで確認した。
- **iOS の PiP から戻る操作**: `restoreUserInterfaceForPictureInPictureStop...` を実装した (未実装だと、戻る操作の完了がシステムへ返らない)。
- 注意: PiP そのものはシミュレーターで起動できず、実機での確認は未実施。
- **Android: 音声専用から前面へ戻っても映像が戻らない不具合**: 音声専用へ切り替わると映像の配信が切られ、ネイティブの映像プレイヤー (ExoPlayer) が通信エラーになる。JS はこれを固定の失敗状態にし、復帰しても再開しなかった。音声専用の間のエラーは保留し (`audioOnlyPlayerError`)、前面へ戻ったところで読み直す (録画は音声側の再生位置から)。
- **PiP 窓に診断 UI が残る不具合**: PiP 窓 (約 228x128) に、診断オーバーレイ・「詳細統計」ボタン・タッチ操作・統計パネルが残り映像を覆っていた (Android エミュレーターで確認)。PiP 中は `WatchPictureInPicture.css` で隠す。エミュレーターは HEVC をソフトウェアで復号するため映像自体は判定できず、ネイティブプレイヤーの PiP と実機は未確認。

### iOS: 録画のスキップで映像が出なくなる不具合と、字幕の枠のずれを直した

- **録画のスキップで映像が消える (iOS)**: 録画 HLS はスキップのたびに配信を作り直し、ネイティブの映像の描画先 (`hostView`) を解放して作り直す。作り直した描画先は大きさが空で、JS は前回と同じ矩形を送り直さないため、音声と再生位置が正常でも映像だけが 0x0 になっていた。ネイティブ側で最後の矩形を保持して作り直し時に適用し (`EpgsNativePlayer.applyRect`)、JS 側も読み込みの前に矩形を送り直す (`startRecordedHls`)。Android は `NativePlayerSurface` が矩形を保持するため該当しない。
- **字幕の枠のずれ**: 字幕の canvas が映像枠 (黒い余白を含む) いっぱいに広がり、縦長の全画面で字幕が映像の外へはみ出して大きくなりすぎていた。映像が表示される 16:9 の範囲へ中央寄せする (`fitSubtitleBox`)。
- **診断ログ (iOS)**: 実機でライブ HLS が 10〜30 秒ごとに作り直される症状の特定用に、ゲートウェイの HLS 要求ごとの開始・応答・完了と所要時間 (`HLSDiagnostics`、3 秒を超える未完了の要求は 2 秒ごとに `pending`) と、AVPlayer の再生状態・待機理由・エラーログを `os.Logger` (subsystem `epgs.gateway`) へ出す。認証値・Cookie は出さない。症状の原因が判明したら外す。
- 注意: 実機・シミュレーターでの確認は未実施 (コード・ビルド・単体テストまで)。

### アプリ内ログ画面 (設定 > アプリのログ) と、クライアントで検知できる事象のログ化

- **画面**: 設定のアプリ設定に「アプリのログ」を追加。分類のチップ・警告以上だけ・文字列の絞り込み・自動更新 (2 秒)・消去・コピー (先頭に作成時刻・アプリ・OS・端末・行数を付ける) を持つ。Mac や PC につながなくても、症状が出たらコピーして送れる。
- **仕組み**: ネイティブ側 (iOS: `AppLog.swift`、Android: `AppLog.kt`) と JS 側 (`AppLog.ts`) に、最大 2000 行のリングバッファを持つ。`EpgsApp.getLogs` / `clearLogs` で取り、時刻順に並べる。メモリ上だけに持ち、アプリの再起動で消える。Cookie・Authorization・ゲートウェイの secret・URL のトークンは、保存時とコピー時に伏せる (3 実装で同じ規則)。
- **JS**: 画面の表示・凍結と復帰・回線・向き・全画面・電池・長い処理・メモリ・タイマーの遅れ・読み込み失敗・CSP 違反・画面遷移・socket.io・API の失敗と遅い通信・`<video>` のイベントと落としたフレーム・hls.js / mpegts.js のエラー・再生診断・ネイティブ映像 (開始・状態・エラー・停止の検知と復旧・シーク・背景と復帰・HLS の準備待ち)。
- **iOS**: 前面・背景・ロック・メモリ警告・発熱・低電力・電池・音声の割り込みと経路・回線・PiP・背景音声・WebContent の停止・ゲートウェイ (上流・認証・WebSocket・HLS の要求と所要時間・HLS 以外の失敗と遅い要求)・AVPlayer の転送実績。
- **Android**: ライフサイクル・メモリ・構成の変化・発熱・省電力・Doze・電池・音声機器・回線・ゲートウェイ・ExoPlayer (デコーダ・映像サイズ・最初のフレーム・HLS の読み込みエラー・アンダーラン・帯域・一時停止の理由・落としたフレーム)・背景音声サービス。
- 注意: iPad 実機での確認は未実施。Android エミュレーターで画面・コピー・ライフサイクル・回線・遅い API の記録を確認した。

### 外部録画 (pydtcpip) の視聴画面を簡素化し、録画の視聴画面に合わせた

- 映像を `VideoContainer` のまま置き (確認中・エラーは同じ 16:9 の枠の中に出す)、映像の上に帯が出て画面が動くのをやめた。右パネルは録画と同じ `WatchPanelProgram` (放送局・番組名・長さ・映像) にそろえた。
- 「再生元」「画質」の一覧と、タイトルの重複を削除。開始位置の入力は 1 行に、「この画面で使えない機能」は折りたたみにした。機能 (開始位置の指定・再生可否の判定・エラー表示) は変えていない。

## 2026-12-04

### 録画のデータ放送で時計が崩れる不具合を直した

- **原因**: サーバーは録画ファイルを decodeTS へ全速で流し、TS 内の TDT/TOT から得た `currentTime` も WebSocket で送る (実測: 放送時刻 50 秒分を 6.9 秒、約 7 倍速)。クライアントも再生位置から計算した時刻を 250ms ごとに BML へ送るため、2 種類の時刻が交互に届き、時計が飛び跳ねていた。
- **対応**: 録画で再生位置の放送時刻を送れるときは、サーバーの `currentTime` を捨てる (`DataBroadcastingClock.ts` の `shouldDropStreamClock`)。ライブ・録画の開始時刻が無い場合・オフライン再生は従来どおり。

### ネイティブプレイヤーで ARIB 字幕を表示できるようにした (iOS で表示を確認、Android は実装とユニットテストまで)

- HLS (fMP4) の emsg に入った ID3 PRIV (`aribb24.js`) を、iOS は `AVPlayerItemMetadataOutput`、Android は ExoPlayer の `onMetadata` で受け取り、`timedMetadata` イベントで JS へ渡す。JS は aribb24.js の `CanvasProvider` で canvas に描く (`NativeSubtitleCueStore` / `NativeSubtitleRenderer`)。AVFoundation は PRIV の owner と中身を分けて持つため、Swift で「owner + 0x00 + 中身」に連結して渡す。
- 設定メニューに「字幕表示：オン/オフ」を追加 (端末ごとに記憶)。描画設定は DPlayer と共通 (`Aribb24Options.ts`)。
- 注意: Android は実機・エミュレーターでの再生を未確認。

### ネイティブプレイヤーのデータ放送 (実験的・既定はオフ)

- `DataBroadcastingManager` を DPlayer 以外でも使えるようにし (`DataBroadcastingPlayer`)、ネイティブ用の窓口 (`NativeBmlHost`)・視聴画面との連携・操作バーのボタンを組み込んだ。BML は閉じた shadow DOM へ映像枠を取り込むため、映像枠の配置はインラインスタイルで持つ。
- **未検証**: BML の表示と映像の切り抜きの重なりを、BML が確実に出る番組で確認できていない。映像が黒くなる場合があるため、`localStorage` の `epgstation.native.dataBroadcasting` が `true` の端末だけで有効にする (既定はオフ。オフのときは操作バーのボタンも出さない)。

### iOS ネイティブプレイヤーの録画再生・映像位置・再生ボタンの不具合を直した

- **録画 HLS が 0:00 で止まる (「HLS の準備がタイムアウトしました」)**: 準備待ちが常に `stream{id}v.m3u8` を見ていたが、`v` 付きはライブだけ (映像と音声を別プレイリストに分ける)。録画は `stream{id}.m3u8` の 1 本だけで、`v` 付きは 404 のまま 30 秒でタイムアウトしていた。待つ先を配信の種類で切り替えた (`NativeHlsSession.ts` / `NativeVideo.vue`、UT 4 件)。
- **映像が 62pt 上へずれ、バーの下に黒い余白が出る**: `contentInset: 'always'` で WebView のコンテンツが safe area の内側に入るのに、映像の位置へ `adjustedContentInset` を足していなかった。足した (`EpgsNativePlayer.swift` の `setRect`)。映像が正しい位置に戻ると、透明化された祖先の背景で上部バーが黒地に暗い文字になるため、上部バーに自前の背景を持たせた (`WatchLayout.vue`)。
- **外部録画一覧 (スマホ幅) のタイトルが 1 文字ずつ折り返される**: Vuetify のチェックボックスが grid-area を持つため、grid の列が 4 本に増えていた。flex に変えた (`DlnaItemList.vue`、e2e 1 件)。
- **録画詳細の再生ボタン**: iOS のネイティブプレイヤーは変換 HLS の 1 種類だけなので、「play」「streaming」の 2 つを「再生」1 つにした (エンコード済み優先)。DPlayer・Web・Android は従来どおり (`nativePlayerSettingsUtils.ts` の `resolveRecordedPlayButtonLayout`、UT 2 件)。
- 注意: iOS アプリ側 (Swift) の修正は、アプリの再ビルドと再インストールが必要。シリーズ・視聴履歴・次の話・キャプチャの再生が外部アプリ設定を無視する点は未対応 (方針待ち)。

## 2026-12-02

### 録画開始・録画一覧・配信停止の競合を修正
### 人気ランキング API の同時要求で Service が詰まるのを防ぐ (同条件の計算共有・短時間の再利用・同時 2 件まで)

- 背景: 本番 (福島) への読み取り打鍵で、ランキング画面を複数クライアントが同時に開いた直後に Service が約 20 秒応答せず、Operator が再起動した。ランキングの 1 回の計算は期間内の全番組 (最大 8 日分) を読み込み、予約・録画を 500 件ずつ照会するため、重なるとメモリと CPU を使う。**ログに例外は無く、原因は未確定** (再現は未確認。ハング前に処理されていたランキング要求は 7 件)。
- 対応: 同じ条件の要求は 1 回の計算を共有し、完了後 5 秒だけ結果を再利用する。異なる条件の計算は同時 2 件までに絞る。失敗した計算は共有・再利用しない (`ToruApiModel.ts` の `ranking` / `runRankingLimited` / `computeRanking`)。
- 注意: 予約状態は最大 5 秒古くなりうる。ランキングの計算内容 (順位・絞り込み) は変えていない。

### CI Gate が、GitHub の macOS runner 容量不足によるキャンセルで毎回失敗するのを直した

- 録画開始時に新規ファイル名を排他的に確保する。同時に同じ名前を求める予約には連番付きの別ファイルを割り当てる。
- 録画一覧は最新の検索条件・ページの応答のみ適用し、初回読み込み中に届くソケット更新を保留する。画面破棄後に旧要求から通知しない。
- Unix のシェルパイプラインを専用のプロセスグループで停止する。停止待ちでエンコーダー管理リストの順序が変わっても、対象以外の登録を削除しない。

### 画面遷移に伴う遅延応答を整理

## 2026-12-02

### 録画開始・録画一覧・配信停止の競合を修正

- 録画開始時に新規ファイル名を排他的に確保する。同時に同じ名前を求める予約には連番付きの別ファイルを割り当てる。
- 録画一覧は最新の検索条件・ページの応答のみ適用し、初回読み込み中に届くソケット更新を保留する。画面破棄後に旧要求から通知しない。
- Unix のシェルパイプラインを専用のプロセスグループで停止する。停止待ちでエンコーダー管理リストの順序が変わっても、対象以外の登録を削除しない。

### 画面遷移に伴う遅延応答を整理

- 録画ルールの読み込みが終わるまで更新を拒否する。別ルールや新しい検索に切り替えた後の応答は反映しない。
- 番組表の番組、予約、シリーズ補助表示を同じ取得世代から更新する。遷移後の応答で以前の表示やスクロール位置を適用しない。
- 録画詳細、録画セッション、ドロップログは表示対象が変わった時に未完了の要求を無効化する。
- シリーズ一覧では、新しい検索やページ移動がある場合に旧応答による表示更新・ページ補正を止める。統合先は利用者が選んだ値を保持する。

### 番組表を、番組を指定して開いたとき該当の番組へ合わせるようにした

- 人気番組ランキングの「番組表」と、録画予約ダイアログの「番組表へ飛ぶ」は、時刻 (`time`) しか渡しておらず、開いた番組表の先頭 (その時刻の左端の局) が出るだけで、押した番組に合わなかった。放送波別表示のときの放送波 (`type`) も渡していなかったため、別の放送波の番組表が開くこともあった。
- `/guide` に `programId` クエリを追加した。番組表は描画後に、その番組の列を画面中央へ、時間を上端の少し下へスクロールし、番組に目印 (枠と点滅) を付ける。番組が表示中の番組表に無いとき (放送波や時間帯が違う) は何もしない。画面の履歴からスクロール位置を復元するときは、復元を優先する。
- ランキングと予約ダイアログは、`programId` と、放送波別表示のときの `type` を渡す。
- 検証: Chromium (390×820 相当) で福島サーバの実データ (読み取りだけを通すプロキシ経由) を使い、ランキングの先頭の番組の「番組表」を押して、該当の番組が画面内に入り目印が付くことを確認した (ページエラー 0 件)。

### 録画一覧 (小カード) で、本文が高いときにサムネイルが上端へ寄る表示を直した

- 説明文や視聴状態で本文が高くなると、サムネイルだけがカード上端に張り付き、下に空きが出ていた。サムネイルを縦中央に置くようにした (`RecordedSmallCard.vue`)。

### DLNA sidecar のセットアップ手順に、依存版の固定 (constraints.txt) を加えた

- `dlna-sidecar/README.md` の `pip install` に `-c dlna-sidecar/constraints.txt` を付けた。付けないと CI と異なる版 (確認時は cryptography 51.0.0、CI は 50.0.2) が入る。

### ホームの「放送予定の番組」を、放送波別のタブで切り替えられるようにした

- 放送波を「すべて」にしているウィジェットに、「すべて」と予定のある放送波 (地上波・BS・CS・スカパー・BS4K・CS4K。県外地上波 NW1〜NW40 は地上波にまとめる) のタブを件数つきで出す。タブで切り替えても再取得はせず、取得済みの予定を絞って表示する (件数制限はタブごとに適用)。
- 設定で放送波を 1 つに絞っているときはタブを出さず、従来どおりその放送波だけを表示する。選んだ放送波の予定が更新で無くなったときは「すべて」へ戻す。
- 放送波が 1 種類しかないときはタブを出さない。
- 同じ放送波で番組名・開始・終了が同じ番組 (NHK 総合の県域別の同時放送、同名の別サービスなど) は 1 行にまとめ、局名を「先頭の局名 ほか N 局」と表示する (放送波や時刻が違えばまとめない)。

### モバイルアプリのモンキー打鍵で見つけた不具合を直した

Android エミュレータで `adb shell monkey` を 6 回 (計約 7,100 イベント) 流し、ネイティブのクラッシュ・ANR は 0 件だった。開発者ツールで記録したエラーから、次を直した。

- オフラインのとき、ソケットの接続先候補の切り替えが毎秒約 2 回の再接続を撃ち続けていた (約 140 秒で 264 回)。候補を一巡するまでは待たず、一巡しても繋がらなければ 1 秒から倍々で最大 30 秒まで待つようにした (修正後は同条件で 7 回)。待ち中も購読は失われない (`SocketIOModel.ts`)。
- 番組表などで、画面の破棄後に `$refs` が `null` になり TypeError になっていた。`typeof ... === 'undefined'` だけの確認が `null` を通すためで、同じ書き方の 12 か所 (`Guide.vue`・`Search.vue`・`SearchOption.vue`・`SearchGenreOption.vue`・`Popover.vue`・`RecordedSearchMenu.vue`) を直した。
- 番組が 1 件もない局で、視聴画面の `getToruItem` が `undefined` を参照して落ちていた (`WatchPanelChannels.vue`)。
- 検索の「時刻指定」スイッチを操作すると、`this` を失って必ず TypeError になっていた (`SearchOption.vue`。以前からの不具合)。
- ServiceWorker の `registration.update()` の失敗が、未処理の例外になっていた (`PWAConfigModel.ts`)。
- 回帰テスト: `test/ut/client-vue-pitfalls.test.js` (括弧なしのメソッド渡しと `$refs` の `undefined` だけの確認を検出)、`client-socketio-switch-backoff.test.js`。
- 未実施: iOS の打鍵。

### ネイティブプレイヤーの全画面を、横向きへの回転とシステムバーの非表示まで行うようにした

- アプリのネイティブプレイヤーで全画面ボタンを押しても、縦向きのまま画面いっぱいに広がるだけで、端末は横向きにならず、ステータスバーとナビゲーションバーも残っていた (Android エミュレータで確認)。
- `EpgsNativePlayer` に `setFullscreen({ enabled })` を追加した。Android は横向き (センサー) へ回してシステムバーを隠し (端からのスワイプで一時表示)、解除で向きの固定とバーを戻す。iOS は横向きへ回し (iOS 16 以降)、ステータスバーを隠す。プレイヤーの解放・画面からの離脱時にも元へ戻す。
- クライアントは `NativeVideo` の全画面切替で `setNativeFullscreen` を呼ぶ。この機能を持たない古いアプリでは例外にせず、従来どおり画面いっぱいの表示だけになる。回転後の寸法は遅れて確定するため、映像の矩形は 400 ms 後にも取り直す。
- 検証: Android エミュレータで、開発者ツール経由の `setFullscreen` により横向き化・バー非表示・解除での復帰を確認。iOS はシミュレータ向けビルドの成功まで (実行時の確認は未実施)。`test/ut/client-native-fullscreen.test.js` を追加。

### DTCP-IP 再生の開始失敗の理由を Service のログへ残す

- 福島サーバの実機で、BS の無料局を連続して開いたときに最初の 1 回だけ 502 や無応答になることがあった。`stream` API は 502 しか返さず、Service のログにも理由が無く、原因を切り分けられなかった。
- `DlnaDtcpFeed` が開始に失敗したとき、`DLNA の DTCP 再生を開始できなかった (理由, HTTP ステータス)` を Service の system ログへ出す。理由は固定の語だけ (`FEED_NOT_CONNECTED`・`FEED_REJECTED`・`NO_DATA`・`FEED_CLOSED_EARLY`・`FEED_LISTEN_FAILED`・`IPC_TIMEOUT`・`IPC_ERROR` と、Operator の既知のエラー名)。機器 URL・再生 ID・トークン・機器の文言は出さない。
- 利用者への応答 (HTTP ステータス) は変えない。`test/itb/dlna-dtcp-feed.test.js` に理由ごとのログと、成功時にログを出さないことの検証を追加した。

### DTCP-IP の外部録画を Web 画面で再生できない不具合

- 背景: 福島サーバの実機 (DMR-BRW/BCW560) で確認したところ、API では録画・放送波とも受信・デコードできるのに、Web 画面の `<video>` が `DEMUXER_ERROR_COULD_NOT_OPEN` で再生できなかった。機器の映像は 192 バイトの BDAV 形式 TS (`video/vnd.dlna.mpeg-tts`) で、DTCP-IP の `protocolInfo` では 3 番目の項目が `application/x-dtcp1;DTCP1HOST=...;CONTENTFORMAT="video/vnd.dlna.mpeg-tts"` の形になり、動画の型が `CONTENTFORMAT` の中にある。再生可否 API は `mimeType: null` を返し、画面は通常の動画として `<video>` に直接渡していた。
- `videoMimeFromProtocolInfo` が `CONTENTFORMAT` の動画型を取り出すようにした (再生可否 API の `mimeType` と、配信 (`stream`) の `Content-Type` の両方)。画面は MPEG-TS と明示された型を `mpegts.js` で再生するため、これで 192 バイト TS をブラウザで再生できる。機器の IP・ポートは MIME 型に含めない。
- 検証: 応答の `mimeType` を補った状態で、実機の録画を Chromium + `mpegts.js` で再生し、再生位置が進み映像が出ることを確認した (修正前の画面は再生できなかった)。UT は実機の `protocolInfo` の形で追加。

### 配信リソースの終了処理と認証入力を検証

- 直接配信の応答終了時に keep タイマーを解除し、起動中に切断した場合も配信を停止する。子プロセスの終了は実際の exit を待つ。
- データ放送の接続準備を実行枠に含め、切断後に届いた元ストリームとデコーダ障害時の元ストリームを解放する。字幕 PES の組み立てを PID ごとに1 MiB、全体で2 MiBに制限する。PAT と PMT の更新で古い字幕 PID を解除する。
- Range 付き HEAD はファイル本文を読み出さない。GET の Range 終端はファイル末尾までに丸め、読み出し途中の異常は応答を打ち切る。キャプチャ画像はブラウザーのキャッシュ保存を禁止する。
- セッショントークンと OAuth state は署名の形式を確認してから比較する。

### 確認待ちの転送を再開できるようにした (resume)

- 背景: FINALIZE を送った後に中断した Move (`RECOVERY_REQUIRED`) は、「取り込む (完了扱い)」「失敗として閉じる」の手動解決しか選べなかった。pydtcpip の `resume_move` は受信済みのデータを再取得せず、最終化だけをやり直す想定された復旧経路である (TUI の「Resume now」)。
- `POST /api/transfers/{id}/resume` (管理者限定) と、転送の詳細ダイアログの「再開 (最終化をやり直す)」を追加。確認のあと、保存済みの再開情報 (sidecar の転送 ID と保存先) で `resumeMove` を呼ぶ。成功すれば `VERIFYING` → `COMPLETED` と進み、取り込みまで行う。結果は状態の変化で知る。
- 断る場合: 確認待ち以外の状態・受信ジョブ・すでに再開中は `NOT_RESUMABLE`、再開情報が無いものは `RESUME_UNAVAILABLE`、同じ機器で別の転送が動いている間は `DEVICE_BUSY` (いずれも 409)、sidecar 停止は 503。いずれも機器へ何も送らない。
- 機器が最終化を受け付けない場合は確認待ちのまま残し、イベントに「再開に失敗した (コード)」を記録する。あとで再度の再開や手動解決ができる。コピー回数の二重消費を起こさない (同じ取引の最終化を再送するだけ) が、機器によっては切断後の再開を受け付けない (DBR-Z620 など。対応表 F-4)。
- 自動復旧 (`recoverOnStartup`) は変えていない: FINALIZE 後のジョブは従来どおり確認待ちにし、利用者の判断で再開する。
- 実装: `TransferJobManageModel.resume`、IPC `resume`、`TransferApiModel.resume`、`transfers/{id}/resume.ts`、`api.yml`、クライアントの `getResumeAvailability` / `describeResumeFailure` と `TransferJobDetailDialog.vue`。実機での再開は未検証。

### DLNA 機器を機器記述 URL で手動登録できるようにした

- 背景: SSDP で見つからない機器 (別セグメント・応答しない機器) は、画面から追加する手段が無かった (pydtcpip の TUI は `+` で URL 追加できる)。
- `POST /api/dlna/devices` (`{location}`、管理者限定) を追加。新規は 201、同じ UDN の既存機器の更新は 200。機器記述を取得できたときだけ保存し、保存済みの録画やキャッシュには触れない。URL は http / https、ホストあり、認証情報なし (`isValidDeviceLocation`)。私的アドレスかどうかは sidecar が全解決結果で判断する。エラーは 400 (形式・私的アドレス以外)・409 (DLNA 無効)・502 (機器記述を取得できない・UDN 不正)・503 (sidecar 停止) で、機器 URL を応答に含めない。
- 定期探索は、SSDP に応答しなかったオンラインの機器に機器記述で到達確認をし、届く機器 (同じ UDN) はオフラインにしない (`findReachableMissingDevices`)。手動登録した機器が次の探索でオフラインになるのを防ぐ。一時的な SSDP の応答欠落にも効く。届かない機器、別の機器に入れ替わった場所はこれまでどおりオフライン。確認は並行して行い 4 秒で打ち切る (`REACHABILITY_TIMEOUT_MS`)。
- 画面: 外部機器タブの機器一覧に「URL で機器を追加」(`DlnaDeviceList.vue`)。入力の形式エラーは送信前に表示し、サーバの失敗は理由を入力欄の下に出してダイアログを閉じない。
- 実装: `DlnaSyncModel.registerDevice` / `upsertDevice` (探索と保存を共通化)、IPC `registerDevice`、`DlnaApiModel.registerDevice`、`devices/index.ts`、`api.yml`、`api.d.ts` (`DlnaRegisterDeviceResult`)。
- 注意: 登録の解除 (`DELETE`) は未対応。手動登録を示す印の列 (DB マイグレーション) と、転送ジョブ・シリーズ紐付けの後始末の設計が要るため見送った。DB の列は追加していない。実機 (レコーダー) での確認は未検証。

### 転送完了後に元録画のコピー残数を取り直す

- 背景: Move の完了後も、一覧のコピー残数は次の機器同期まで古いままだった (pydtcpip の TUI は完了後に 10 秒間隔で最大 12 回取り直す)。
- `DlnaSyncModel.refreshItem(deviceId, objectId)` を追加。専用の RPC は作らず、既存の `getMetadata` で 1 件だけ取り直し、残数などの変化を保存する (同期 id は変えず、stale にもしない)。機器の失敗・録画の消失・DLNA 無効・sidecar 停止は例外にせず `unavailable` を返し、保存内容は書き換えない。機器から消えた録画 (最後の Move) の stale 化は次の機器同期に任せる。
- `TransferJobManageModel` は Move が COMPLETED になった後、残数が変わるまで `refreshItem` を呼ぶ (間隔 `COPY_COUNT_REFRESH_INTERVAL_MS` = 10 秒、上限 `COPY_COUNT_REFRESH_MAX_ATTEMPTS` = 12 回)。受信ジョブと取り込み失敗では呼ばない。待機中のタイマーは `stop()` で解除し、`unref` する。不明 (known=false) は 0 と区別して比べる。
- 注意: `TransferJobManageModel` のコンストラクタに `IDlnaSyncModel` を末尾引数として追加した (省略時は何もしない)。画面は次の一覧取得で新しい残数を表示する (プッシュ通知はしない)。実機での更新遅延は未検証。

### DTCP-IP の外部録画再生に時間範囲 (TimeSeekRange) を通した

(`client/src/util/DlnaPlaybackUtil.ts`、`ExternalDlnaParamUtil.ts`、`ViedoParam.ts` も変更。ブラウザ試験は `test/e2e/external-playback.spec.mjs`)

- 背景: sidecar の `probe` は `timeRange` を受けていたが、再生 (`startPlayback`) には通っておらず、DTCP-IP の録画は常に先頭からの全体再生だった (pydtcpip の `stream(time_range=...)` は対応済み)。
- `GET /api/dlna/devices/{deviceId}/items/{itemId}/stream` に任意の `startMs` / `endMs` (ミリ秒、`endMs` > `startMs`) を追加。DTCP-IP の録画だけが対象で、sidecar の `startPlayback` まで伝える。HTTP の Range とは別で、応答は従来どおり `Accept-Ranges: none`。
- 拒否する場合: 形が不正・終了が開始以前は 400。非保護の中継に時間指定をしたときは、黙って全体を返さず 400。機器が時間シークを広告しない版 (`supportsTimeSeek` が false) への指定は、受け口へ接続せず 409。
- 実装: `dlna-sidecar/epgstation_dlna_sidecar/server.py` (`_start_playback` / `_run_playback`)、`dto.time_range` (空の範囲を拒否)、`DlnaSidecarProtocol.ts`、`DlnaDtcpPlaybackModel.ts` (形の検証)、`DlnaDtcpFeed.ts`、`.../items/{itemId}/stream.ts`、`api.yml`。
- 画面: 外部録画の視聴画面 (`WatchExternalDlna.vue`) のサイドパネルに「開始位置を指定して再生」を追加。DTCP-IP かつ機器が時間シークを広告し、長さが分かる版だけに入力欄を出す (`canStartAtPosition`)。「分:秒」「時:分:秒」「秒数」を受け、長さ以上や不正な値は理由を表示して再生し直さない (`parseStartPosition`)。それ以外の版は入力欄の代わりに理由を出す。指定すると `startMs` 付きの URL で `VideoContainer` を作り直す。
- 注意 (実機確認で判明): `express-openapi` は `startMs` / `endMs` (integer) を数値へ型変換して渡すため、`stream.ts` の解析は数値と文字列の両方を受ける。文字列だけを想定すると、有効な時間指定がすべて 400 になる (2026-12-02 に福島サーバの実機確認で見つけて修正)。
- 注意: シークバーは従来どおりロックしたまま。時間シークの再生は先頭を 0:00 として数えるため、画面の時間表示は開始位置ぶんずれる (パネルに明記)。シークバー操作との統合 (表示時間の補正) と、実機 (DMR-BRW560 など) の時間シークは未検証。再生可否 API は元から版ごとの `supportsTimeSeek` を返しており、変更していない。

### 話数の共有視聴状態を一意化

SQLite と MySQL の一意索引に非 NULL の所有者キーを使う。匿名枠は共有したまま、ログインユーザーごとの状態を分離する。既存の重複は更新時刻が最新の行を残し、同時刻では最大 ID の行を残す。

### DB バックアップ取得と復元の整合性を改善

- バックアップの各テーブルを同じスナップショットから読み、ファイルを完成後に置き換える。タグの紐付け、TS 解析情報、共有視聴履歴をバックアップに含める。
- 復元は SQLite と MySQL で一つのトランザクションに載せる。旧形式に含まれないデータが復元先で ID を参照しているときは、誤紐付けを避けて中止する。CLI は診断を出力して終了コード 1 を返す。
- SQLite の二接続試験とバックアップ CLI の往復試験を実施した。実測と対象外は [品質検証記録](../docs/quality/TEST_RESULTS.md) を参照。

## 2026-12-01

### 録画ファイル保護・配信の分離と品質調査の開始

- コピー先の衝突、録画パスの DB 更新失敗、エンコード結果の登録失敗から元録画を保護する。元データと同一の物理ファイルを指すエンコード出力は削除対象から外す。
- HLS の終了処理と準備完了判定はファイル名から配信 ID を厳密に比較する。オフライン保存の開始待ちをクライアント切断時に打ち切る。
- IndexedDB は個別要求の成功の後もコミットを待つ。API キャッシュは既存データの読み取り、退避、新規保存を同じ書き込みトランザクションで処理する。
- Axios、Multer、Vue、Vite を同じメジャー版の修正版へ更新する。 [品質調査](../docs/quality/AUDIT.md)

### 放送予定、ランキング、外部録画と設定画面の検証・改善

- 放送予定は応答を受けた時点より後に始まる番組を表示する。データ専用サービスと明示的な試験・休止・案内タイトルを除外する。番組更新、画面復帰、タイマーで取り直し、破棄後や古い要求の応答を適用しない。
- 人気番組の初期順をトル数順に揃え、ソートの指標と表示を対応付ける。複数局の同一タイトル・説明・詳細・ジャンル・放送枠の集約では代表を最大トル数で決め、局ごとの予約状態とトル数を保持する。最近の録画は絞り込みを件数制限より前に適用する。
- 外部機器は狭い画面で録画とフォルダの専用リストを表示する。検索・選択・転送・詳細・再生は同じ状態を使う。再生可否は視聴画面で確定し、ストリームの試し読みで再生セッションを起動しない。
- 端末、番組表、SNS、サーバー設定で共通の設定セクションを使用する。端末の OS ダーク表示は保存用の手動テーマ値を変更しない。オフライン用データの消去は確認画面を経由する。
- 完了判定には Playwright、回帰試験と [受入シナリオ](development/NEXT_PHASE_BACKLOG.md) を用いる。外部録画の実機確認は配信可否、映像、音声、継続再生と終了後の解放を測る。

## 2026-11-30

### 共通開発規約の同期と Playwright 品質ゲート

規約と実装手順の差分を解消するため、共通規約と Skills の正本から Claude・Codex 向けに配布する。CI Gate は生成物と参照先の整合性、およびビルド済み UI の Playwright 検証を要求する。外部録画やランキングなどの製品改修は [次フェーズのバックログ](development/NEXT_PHASE_BACKLOG.md) で追跡する。詳細は [開発基盤の棚卸し](development/AUDIT.md) を参照。


### ダッシュボードを KonomiTV のホームの見せ方に寄せる (DASH-KONOMI)

**参考**: KonomiTV (MIT License、`Copyright (c) 2021-2026 tsukumijima`) のホーム画面 (`client/src/views/TV/Home.vue`)。**設計思想と見た目の方針だけを取り入れ、コードはコピーしていない**。

**取り入れた点 (6 項目)**:
1. 局ロゴを行の左に置く (KonomiTV は局ごとのカードの先頭にロゴ)。既存の `hasLogoData` と `./api/channels/{id}/logo` を使い、ロゴが無い・読めない局は汎用アイコンで同じ幅を保つ。`ToruRankingRows.vue` と `UpcomingProgramsWidget.vue`。
2. 放送中の進捗帯 (KonomiTV は下端の細い帯で放送の進み具合を示す)。3px の帯を行の下端に置く。進捗は `resolveProgramProgressPercent()` (純粋関数、`client/src/util/ToruRankingRowUtil.ts`)。
3. 情報の階層: 太字の番組名、小さい灰色の局名・時刻、補足 (ジャンル) を 3 行目。
4. スケルトン: 読み込み中は回転表示ではなく `v-skeleton-loader` (Vuetify の標準部品、新規依存なし)。`WidgetStatus.vue`。
5. 空状態・取得失敗・機能無効・権限なし: 状態ごとのアイコンと説明文の組。`WidgetStatus.vue`。
6. タッチ端末では hover の色変化を出さない (`@media (hover: none)`)。角丸は 10px。

**見送った点と理由**:
- 局ごとのピン留め: 利用者の要望に無く、ホームの設定とピン留めの保存先を別に増やすため見送り。
- Swiper による局種別タブ: 新規依存が要るため見送り。既存のダッシュボードは種別をウィジェットの設定 (放送波) で選ぶ。
- 勢い (実況コメント数) と視聴数: EPGStation にはその値が無く、トル数で代替している。
- 番組説明の HTML 装飾 (`v-html`): 外部入力の安全性のため採らない。説明文はテキストのまま出す。
- 色・余白の大きな作り替え: 既存テーマ (`appTheme` と `ThemeColorUtil`) と Vuetify 4 を維持するため、トークン (`--v-theme-surface-variant`、`--v-theme-success`) だけを使う。

**実測 (fuku-epgs、ガード経由 GET、Playwright)**: 393 / 768 / 1280px × ライト / ダーク の 6 条件を撮影。修正前 `scratchpad/kt/before-*.png`、修正後 `scratchpad/kt/after-*.png` (数値は `before.json` / `after.json`)。全条件で、タイトルの見切れ 0 件、画面外へのはみ出し 0 件、本体の内側スクロール 0 件、コンソールエラー 0 件。注目の番組・人気番組は 10 行ずつ描画された。

**注意点**: スケルトンは全ウィジェットの読み込み中表示 (`WidgetStatus`) に効く。行の高さは内容で伸びる。ダッシュボードの画像は fullPage で撮影。

**未検証**: 320px の撮影 (この回は 393 / 768 / 1280 のみ)。タッチ操作での hover 無効化の実機確認。ダーク表示の細部 (コントラスト比) の数値測定。Android アプリでの見た目。

**実装場所**: `client/src/components/dashboard/widgets/{ToruRankingRows.vue,WidgetStatus.vue,UpcomingProgramsWidget.vue}`、`client/src/util/ToruRankingRowUtil.ts`、テスト `test/ut/client-toru-ranking-row-util.test.js` (8 件)、ドキュメント `doc/customizable-dashboard.md` (第 2 部 19 節)。

### ダッシュボードの注目番組・人気番組の行と枠の見切れ (DASH-LAYOUT)

**症状 (注目の番組)**: 局が数字 (`放送局 3239123608`) で出る、同名の別局が同じ見た目で 2 行並ぶ、時刻・ジャンル・放送中・予約が出ない、タップしても番組詳細へ行けない。`ProgramDialog` はランキング・番組表など一部の画面にしかマウントされておらず、ダッシュボードでは開けなかった。

**症状 (レイアウト)**: 「最近の録画」「ストレージ」のタイトルが上下で見切れる。録画のサムネイルが本文の左端より 8px 左にずれる。行高が固定 (モバイル 88px) のため、録画 780px・ストレージ 572px の内容が 252px・157px の枠に収まり、内側スクロールでも 3 本目以降が途中で切れて見えた。

**原因 (レイアウト)**: (a) タイトルが枠内で縮む (flex の既定の縮み + `overflow: hidden`) → 実測で `titleH 26.6px` に対し内容 44px。(b) 録画 `px-2` とストレージ `px-3` が、タイトルの `px-4` (本文の左端 24px) と揃っていない。(c) グリッド行を `72px` / `88px` で固定していた。

**修正**:
- 行: `ToruRankingRows.vue` を新設 (注目の番組・人気番組で共通)。番組 ID で重複を除き、局名 (局一覧で解決、引けなければ `不明な放送局 (NID / SID)`)、「今日 HH:mm〜HH:mm」の時刻、トル数バー (一覧内の最大値を基準)、放送中チップ、予約チップ (`ReserveStatusChip`)、ジャンルを出す。タップで番組詳細を開く。順位は人気番組のみ。計算は `client/src/util/ToruRankingRowUtil.ts` (純粋関数)。
- 番組詳細: `views/Dashboard.vue` に `ProgramDialog` を置く (ランキング画面と同じ部品)。
- 局一覧 (`IChannelModel.fetchChannels`) を番組取得の前に読む。局一覧が取れなくても番組は出す。
- レイアウト: 枠のタイトルは `flex: 0 0 auto` と `line-height: 28px` (`DashboardWidgetFrame.vue`)。グリッドの行は `minmax(72px, auto)` / モバイル `minmax(88px, auto)` (内容に合わせて伸びる、`DashboardWidgetRenderer.vue`)。録画は `px-4`、ストレージは `px-4` (タイトルと同じ左端)。

**実測 (fuku-epgs、ガード経由 GET、Playwright)**: 修正前後の枠の寸法 (`scratchpad/dash/before.json` / `after.json`)。タイトル `titleH` 26.6 / 27.8px → 48px (内容 48px と一致)。本体の内容 `bodyScroll` と `clientHeight` が一致 (録画 780/780、ストレージ 572/572、放送予定 568/568)。サムネイル左端 16px → 24px (タイトル文字の左端 24px と一致)、iPad 396 → 404px (タイトル 404px と一致)。注目番組・人気番組は 393 / 320 / 768px すべてで `outside` 0 件、コンソールエラー 0 件、先頭行のタップで番組詳細が開く。

**注意点**: 行の高さは内容に合わせて伸びるため、同じ行にある他の枠も高くなる。ダッシュボードが縦長になる。注目番組・人気番組の修正前の Web 版は撮影していない (利用者の Android スクリーンショットが修正前の基準)。

**テスト**: `test/ut/client-toru-ranking-row-util.test.js` (7 件)。

**実装場所**: `client/src/components/dashboard/widgets/{ToruRankingRows.vue,FeaturedProgramsWidget.vue,ToruRankingWidget.vue,RecentRecordingsWidget.vue,StorageWidget.vue}`、`client/src/components/dashboard/{DashboardWidgetFrame.vue,DashboardWidgetRenderer.vue}`、`client/src/views/Dashboard.vue`、`client/src/util/ToruRankingRowUtil.ts`。

### ダッシュボードの放送予定 400・人気番組ウィジェットの応答待ち (DASH-FOLLOWUP)

**原因 1 (放送予定が 400)**: ダッシュボードの放送予定ウィジェットは `createBroadcastWaveFlags()` で番組表 API の放送波フラグを作っていたが、`BS4K` / `CS4K` を含めていなかった。`/api/schedules` は全放送波フラグを必須とするため、実機 (`fuku-epgs`) で 400 になり「放送予定の番組を取得できませんでした」と出ていた。ヘルパの戻り値が `as unknown as` で型を握りつぶしていたため、コンパイルでは検出されなかった。同じ列挙を持つ箇所は他に無いことを検索で確認した (番組表 `GuideState.BROADCAST_TYPES` は `BS4K` / `CS4K` を含む)。実測: 全フラグ (BS4K / CS4K を含む) で GET が 200、旧形式で 400。

**修正 1**: `BROADCAST_WAVE_FLAG_KEYS` を定義し、ヘルパは全キーを必ず作る。放送波の絞り込みに `BS4K` / `CS4K` を追加 (BS / CS へ読み替えない)。`client/src/components/dashboard/widgets/widgetScheduleFlags.ts`、`widgetSettings.ts`。UT は api.yml の必須定義 (`requiredXxx`) と一致することを確認する (`test/ut/dashboard-broadcast-wave-flags.test.js`)。

**原因 2 (人気番組・注目番組が読み込み中のまま)**: `ToruRankingWidget` / `FeaturedProgramsWidget` は応答の制限時間が無く、サーバが遅いと `loading` のまま止まった。実機では旧サーバのランキングが約 49 秒かかっていた (`TORU-RANKING` 参照)。

**修正 2**: 取得 (設定・状態・ランキング) を 15 秒の制限時間 (`withTimeout()`) で打ち切り、タイムアウトは「時間内に応答がありませんでした。再試行してください」と表示して再試行ボタンを出す。古い取得の応答で新しい表示を上書きしないよう世代番号で捨てる。`client/src/util/AsyncTimeoutUtil.ts` (UT: `test/ut/client-async-timeout-util.test.js`)。

**注意点**: 制限時間を過ぎた通信は中断しない (サーバ側では完了する)。再試行は同じ取得を取り直す。サーバ側の遅延そのものは `TORU-RANKING` で直す。

**実装場所**: `client/src/components/dashboard/widgets/{widgetScheduleFlags.ts,widgetSettings.ts,ToruRankingWidget.vue,FeaturedProgramsWidget.vue}`、`client/src/util/AsyncTimeoutUtil.ts`。

### 人気番組ランキングの期間指定の無視と遅延 (TORU-RANKING)

**症状**: 番組表・検索のトル数は表示されるのに、ダッシュボードの「人気番組ランキング」「注目の番組」が読み込み中のまま長く止まり、ランキング画面も一覧が出るまで約 50 秒かかった。実機 (`fuku-epgs`) の `GET /api/schedules/toru-ranking` は、1 時間・6 時間・24 時間のどの期間を指定しても同じ件数 (約 13.8 万件) を約 49 秒で返していた。

**原因 1 (期間が無視されていた)**: `startAt` / `endAt` は `api.yml` で `$ref` 付きスキーマのため、express-openapi が数値へ変換せず文字列のまま届く。`ToruApiModel.ranking()` は `typeof query.startAt === 'number'` で判定していたため、期間指定が黙って無視され、既定の 7 日窓になっていた。`endAt < startAt` でも 400 にならず 200 が返ることで確認した (`/api/schedules` は `parseInt` で自前に数値化している)。

**原因 2 (期間内の全番組に詳細取得を掛けていた)**: 並べ替え・ページングの前に、期間内の全番組へ `schedules.getSchedule()` を呼んでいた。7 日窓では約 13.8 万回で、応答が約 49 秒かかった。

**修正**: `normalizeRankingWindow()` で `startAt` / `endAt` の数字文字列を数値にする (数字として読めない値は `ToruRankingQueryInvalid` の 400)。並べ替え・絞り込み・ページングはトル数と番組エンティティだけで行い、`getSchedule()` はページに載る番組だけを呼ぶ。応答の形 (`total` / `items` / 各項目) は変えていない。

**実装場所**: `src/model/api/toru/ToruApiModel.ts` (`ranking()`、`normalizeRankingWindow()`)、テスト `test/ut/toru-api-model.test.js` (期間の文字列指定、数字以外の 400、ページ分だけの詳細取得)。

**注意点**: クライアント側 (番組表・検索・番組詳細・ウィジェット) は実機の数値で正しく表示されることを確認しており、変更していない。`ToruRankingWidget` / `FeaturedProgramsWidget` は応答を待つ間 `loading` のまま、タイムアウトは無い。修正後の応答時間は未計測 (サーバ反映後に `time curl ...toru-ranking?...` で確認する)。ダッシュボードの「放送予定の番組」は別件で `/api/schedules` に `BS4K` / `CS4K` を送らず 400 になる (本項目とは無関係)。

### ネイティブ録画のシークが効かない不具合 (NATIVE-SEEK)

**原因 (Android の直接再生)**: `mobile/android/.../gateway/HttpProxyHandler.kt` がゲートウェイ経由の上流応答から `Content-Length` を落としていた。ExoPlayer は長さが分からない応答をシーク不可として扱うため、`/api/videos/{id}` の元ファイル再生は Range 要求で飛べなかった。Range の 206 応答は `Content-Range` で長さが分かるが、最初の要求 (200) が長さ不明のため再生全体がシーク不能になっていた。修正後は上流の `Content-Length` を中継する。OkHttp が透過的に展開した応答 (`Content-Encoding` が残らない) だけ残っている `Content-Length` を使い、展開後の本文と食い違う場合は中継しない。

**原因 (Android の変換 HLS)**: 録画 HLS は `ss` (整数秒に切り捨て) の位置から配信され、プレイリストの時間軸は開始位置からの相対値になる。`NativeVideo.vue` の `getHlsOffset()` は iOS だけ開始位置を足していたため、Android では時計が相対値のまま、シークが絶対位置の `seekNativePlayer()` で送られ、プレイリストの範囲外へ飛んでいた。`getHlsOffset()` は OS によらず「ライブ以外は `hlsOffset`」にした。変換 HLS の範囲外へのシーク (`seekRecorded()`) は OS によらず配信を作り直す (`reloadRecordedHls()`)。元ファイルの読み込みでは `hlsOffset` を 0 に戻す (前の HLS の開始位置を持ち越さない)。

**原因 (iOS の変換 HLS)**: `startRecordedHls()` が開始位置を小数のまま `hlsOffset` に持っていたが、サーバは `ss` を整数秒へ切り捨てるため、時計が最大 1 秒ずれた。開始位置を `Math.floor` にそろえた。

**実装場所**: `client/src/components/video/NativeVideo.vue` (`recordedSourceKind`、`getHlsOffset()`、`seekRecorded()`、`startRecordedHls()`、`startPlayback()`)、`mobile/android/app/src/main/java/io/github/stuayu/epgstation/gateway/HttpProxyHandler.kt`。テストは `test/ut/client-native-recorded-seek.test.js` と `mobile/android/app/src/test/java/io/github/stuayu/epgstation/gateway/GatewayTest.kt` (Content-Length の中継 2 件と展開応答の非中継 1 件。修正前は中継 2 件が失敗することを確認済み)。

**注意点**: iOS のゲートウェイ (`mobile/ios/EPGSGateway/Sources/EPGSGateway/HTTPProxyHandler.swift`) も上流の `Content-Length` を落とす。iOS の録画は変換 HLS だけを読み、元ファイルは読まないため現状は影響しないが、元ファイル再生を有効化するときは同じ修正が要る。実機 (Android / iOS) での確認は未実施。

### ネイティブ再生の初回ブラックアウト・映像位置ずれと DPlayer 同等の操作 (NATIVE-PARITY)

**ブラックアウト・位置ずれの原因**: 映像は WebView の背面に置くため、`NativeRectTracker` が渡す矩形 (placeholder の `getBoundingClientRect()`) が映像の位置そのものになる。従来の追従は placeholder の大きさの変化 (ResizeObserver)・scroll・resize・orientationchange だけで、**位置だけが動く変化** (祖先の移動・CSS transition の完了) を拾えなかった。視聴画面は読み込み中にレイアウトが動くため、最初に送った矩形が古いまま残り、映像が本来の位置から外れて placeholder の背景 (黒) だけが見えた。操作バーの再読み込みで矩形と読み込みを一度やり直すと直ったのは、この古い矩形を捨てられたから。読み込み直前に矩形を確定させる経路も無かった。

**修正**: `NativeRectTracker` は `transitionend` / `animationend` を見て、250ms ごとに矩形を測り、前回送った値と 0.5px 以上違うときだけ送る。`NativeVideo.startPlayback()` は読み込みの前に `resend()` で矩形を必ず送る。

**DPlayer 同等の操作** (正は DPlayer):
- キーボード: 矢印キー (録画 5 秒 / Ctrl 15 秒 / Shift 30 秒)、Ctrl + 上下の音量、`,` `.` のコマ送り (録画・一時停止して 1/30 秒)、`[` `]` のチャプター移動、`+` `-` の速度、`Q` ミュート、`F` 全画面、`E` PiP、`D` 実況表示、`i` 統計、`Shift + C` キャプチャ、`Space` 再生。判定は `client/src/util/NativeHotkeyUtil.ts` (純粋関数)。K / M / P / N は既存の全プレイヤー共通処理を使う
- 映像領域のクリックで再生・一時停止 (マウスのみ。タッチは操作バーを出すだけ)
- 設定メニューに CM 自動スキップ (録画・設定値 `isEnableCmAutoSkip` と共通)。判定は `client/src/util/NativeCmAutoSkipUtil.ts`
- 既存の不具合: M キーが native で何もしない、P キーが native の PiP に届かない → `VideoContainer.vue` の handler を native へ回した

**画質一覧の不具合**: 画質一覧は `modes.hls` だけを見ていたが、Android のライブは m2tsll を読むため、画質を選ぶと hls の番号を m2tsll に渡して別の画質を読んでいた。`buildNativeQualityOptions(..., container)` を追加し、ライブの Android は `modes.m2tsll` で組み立てる。

**移植しないもの** (ネイティブ制約): データ放送 (BML)、ARIB 字幕 (`c` キー・字幕切替)、Document PiP (`P` の別窓)、AirPlay、DPlayer の `dplayer-speed` 保存 (ネイティブは端末側で持たない)。

実装場所: `client/src/components/video/NativeVideo.vue`、`native/NativeRectTracker.ts`、`native/NativeVideoControls.vue`、`VideoContainer.vue`、`client/src/util/{NativeHotkeyUtil,NativeCmAutoSkipUtil,PlayerQualityOptionsUtil}.ts`。テスト: `test/ut/client-native-player-parity.test.js`、`test/ut/client-native-frame-step.test.js`。検証: `node tools/playback-harness/run.js native-player --check all --device "iPhone SE"` (`--dist` で比較対象の client/dist を指定)。

注意点: 矩形は「送った値」と「現在の値」を比べるので、placeholder が動かないのに映像だけ動く変化を追うには定期確認が必要。`resend()` は前回と同じ値でも送る (読み込み直前の確定用)。

**Playwright による実測 (`tools/playback-harness` の `native-player`、サーバ不要・ブリッジはスタブ)**:
- 位置だけの遷移 (視聴画面の映像枠の直前に高さ 0 の余白を置き、後から 60px 広げる): 修正前は 118 フレーム・約 1.97 秒のあいだ映像が古い位置に残り、最後まで 45〜60px ずれたまま (Chromium iPhone SE / WebKit iPhone SE・iPhone 14 Pro・iPad Mini)。修正後は 18〜19 フレーム・約 300ms で追従し、最終ずれは 0px。
- 読み込み直前の矩形送信: 修正前は 4 回中 2 回で `load` 時点に矩形が未送信だった。修正後は 4 回とも送信済みで、`load` 時点の矩形と映像枠の差は 0px。
- 映像枠 (`.video-area` / 映像領域) は DPlayer と差 0px。操作ボタン 6 個は全端末でビューポート内にあり、中心点でクリックできる。シークバーの線はネイティブが約 6px 高い (操作バーを上下 2 段にした設計の差で、映像や操作の妨げにはならないため未修正)。
- キー操作 (修正後は 19 キーのうち `d` を除く 18 キーを確認): Space (一時停止・再開)、矢印 (5 秒、Ctrl 15 秒、Shift 30 秒、HLS 再読み込みの開始位置が一致)、`,` `.`、`+` `-` (速度 1.0 → 1.1 → 1.0)、Ctrl + 上下 (音量)、`[` `]` (チャプターへ 300 秒 / 0 秒)、`m` `q` (ミュートと復元)、`f` (全画面の状態)、`i` (統計を開く)、Shift + C (キャプチャ)。修正前はネイティブ経路にキー操作の処理が無く、確認対象の 18 キーは呼び出しが出なかった。
- **コマ送りの不具合を直した (iOS の録画 HLS)**: 録画 HLS の開始位置 (ss) は API で整数秒へ切り捨てられるため、1/30 秒のコマ送りを `seekBy` で再読み込みすると位置が動かなかった (実測: 145 秒の位置で `.` も `,` も再読み込みの ss が 145 のまま)。`resolveNativeFrameStep()` (純粋関数) で移動先を決め、読み込み済みの映像の中はネイティブのシーク (`seekNativePlayer`) で動かす。iOS の時計は開始位置からの相対値なので `target - hlsOffset` を渡す。開始位置の手前へは行かず、その位置で止める (読み直すと 1 秒ぶん戻るため)。Android (開始位置 0) は従来どおり絶対位置。

未検証: ライブ視聴 (モックのライブ fixture が未作成のため、ネイティブ視聴画面が描画されなかった)、Android (EpgsCodecs のスタブ未作成)、PiP (`e`)、`d` (実況の fixture が無く判定不能)、実機の描画 (ブラウザ上の映像プレイヤーは描画されないため、映像の出力そのものは見ていない)。

### 録画の再生先設定・ネイティブ録画経路・説明文リンクの安全化 (PLAYER-04/06)

ネイティブアプリの端末設定に「録画の再生先」(アプリ内 / 外部アプリで開く、既定アプリ内。旧設定の `enabled` は変えない) を追加。ネイティブアプリの録画詳細の再生はアプリ内の視聴画面へ移り、外部アプリへ渡すのは明示選択時だけ。ネイティブ録画は「直接再生 → 変換 HLS → DPlayer」の順で、Android は HW デコーダが無くても変換 HLS を使い、通常録画 (Normal 型) もネイティブ再生の対象にした。iOS の無変換再生はプラグインが `.m3u8` 以外を拒否し API に container も無いため有効化していない。番組詳細の URL 自動リンクを `innerHTML` の文字列置換から DOM 描画へ変更 (修正前は `http://a.b/x'onmouseover='alert(1)` で `onmouseover` 属性が付いた。headless Chrome で実測)。

実装場所: `client/src/platform/nativePlayerSettingsUtils.ts` (`resolveDirectPlaybackRoute`)、`nativePlayerSourceUtils.ts`、`client/src/util/LinkifyTextUtil.ts`、`VideoContainer.vue`。注意点: 録画 TS をアプリ内で開くと DPlayer の Normal 再生になり、ブラウザの `<video>` で再生できない TS は従来の外部 URL 逃げが無くなった。

### ネイティブ操作バー・再読み込み・画質メニューと視聴画面の操作 UI 同期 (PLAYER-01/02/03/05/07/08)

- ネイティブの再読み込みで一時停止中なのに再生が始まる不具合を直した (`reloadSource` が `wantsPlayback` を無条件に true にし、`autoplay: true` を直書きしていた)。利用者の再生意図を引き継ぎ、iOS のシークでバッファリング中の再生希望を落とす点、連打された再試行の二重起動も直した。バッファリング中に一時停止できない不具合も直した。
- ネイティブ操作バーを DPlayer 同等の上下 2 段にし (シークバー: 再生済み・バッファ・チャプター・CM 区間、ドラッグ中はつまみ保持、確定は 1 回)、統計文言と字幕未対応の注意を外した。3 秒の自動非表示は `NativeVideo` がタイマーの唯一の所有者。歯車の画質メニューを追加し、選択で `mode` が変わって配信元が読み直される。字幕・音量・速度・音声・PiP・全画面はネイティブプラグインの TS API が無いためボタンを作っていない。
- 詳細統計ボタンを操作 UI の表示状態 (`controlsVisible`) に同期させ、隠れている間は押せない・フォーカスできない状態にした。DPlayer の右アイコン先頭に再読み込みボタンを追加し、診断オーバーレイの再試行と同じ `requestPlayerReload()` へ一本化。画質一覧が無い直接再生は同じ要素の再初期化で位置・一時停止・音量・ミュート・速度を保つ。ネイティブでも外付けキーボードの K / N と次の話への位置引き継ぎが動く。

実装場所: `NativeVideo.vue` / `native/*`、`VideoContainer.vue`、`BaseVideo.ts`、`client/src/util/{NativeReloadIntentUtil,NativeControlsVisibilityUtil,NativePlaybackOperationUtil,NativeSeekBarUtil,PlayerControlsVisibilityUtil,PlayerReloadUtil,PlayerQualityOptionsUtil,NativePlaybackAdapter}.ts`。注意点: 実機 (iOS / Android) は未検証。ネイティブのシークバーのバッファ帯は統計の更新間隔 (5 秒) だけ遅れる。

### ネイティブ視聴で左上の詳細統計ボタンが自動非表示されない (AUTOHIDE-01)

- 背景: ネイティブ視聴では下の操作バーは 3 秒で隠れるのに、左上の `.playback-status-tools` (詳細統計ボタン) は出続けた。ハーネス (`native-player --check autohide`) で、4 秒後に操作バーは隠れる一方、ボタンは `is-controls-hidden` が付かないまま、と数値で再現した。
- 原因: `VideoContainer` の毎秒の診断 tick が `syncControlsObservation()` → `disconnectControlsObservation()` を呼び、ネイティブ (監視なし) のとき `controlsVisible = true` を無条件に代入していた。NativeVideo が 3 秒後に隠した状態を、1 秒以内に表示へ戻していた。
- 修正: 表示へ戻すのは「DPlayer の監視を実際に外したとき」だけにした (`shouldRestoreControlsVisibleOnDisconnect()`、`PlayerControlsVisibilityUtil.ts`)。監視を付け直すときは controller の実値で揃えるため、先に表示へ戻してから `refreshControlsVisible()` を呼ぶ。
- 実測 (chromium、iPhone 14 Pro 相当、再生中): 修正前は 4 秒後に操作バー hidden = true、左上ボタン hidden = false。修正後は 4 秒後に両方 hidden = true、タップで両方再表示、もう一度 4 秒後に両方 hidden = true。
- 未検証: DPlayer 側の自動非表示はモックで映像が再生されないため比較できなかった (DPlayer は再生中だけ隠れる)。実機 (Android の WebView) での実測は未実施。
- 実装場所: `client/src/components/video/VideoContainer.vue` (`disconnectControlsObservation` / `syncControlsObservation`)、`client/src/util/PlayerControlsVisibilityUtil.ts`、検証 `tools/playback-harness/lib/native-player.js` の `checkAutohide` (`--check autohide`)、UT `test/ut/client-player-controls.test.js`。

### シリーズ話数一覧の誤結合修正と品質判定・自動修復・自動検査 (SERIES-01〜06)

- 話数不明・放送回不明の録画が全部 1 グループに束ねられていた不具合を直した (同じ放送回を共有するものだけ束ね、それ以外は録画単位)。放送回の無い録画は録画由来の局・開始時刻を出し `metadataStatus: 'recording-only'`。サブタイトルは trim して空白だけを無効にし、画面に表示する。話数不明グループ同士が同時に開閉する不具合も直した。API に `episodeGroupKey` / `broadcastGroupKey` / `metadataStatus` を追加 (既存項目は不変)。
- 録画品質の正常相当に根拠を持たせ、品質不明の理由 (Drop ログなし / 録画セッション情報なし / 品質検査待ち / 保存先オフライン / ファイル解析失敗 / 判定材料不足) を表示する。旧: 外部録画は根拠なしで正常相当。
- 話数・サブタイトル・放送回が欠けた録画だけを自動で補完する修復バッチ (`seriesRepair`、既定有効・LLM 無し・欠落項目だけ・手動確定は不変) と、録画品質の自動検査 (`seriesQualityInspection`、ffprobe の軽量検査、同一ファイルは再検査しない)。管理 API は `/api/series/repair`・`/api/series/quality-inspection`、管理画面はサーバー設定 > シリーズ管理。バックフィルの二重起動 (実行中判定と `running` 設定の間の `await`) を再現して塞いだ (修正前は 2 本が並走)。

実装場所: `src/model/api/series/SeriesEpisodesApiModel.ts`、`src/util/RecordedQualityUtil.ts`、`src/model/operator/series/*`、`src/model/series/{SeriesRepairPolicy,SeriesRecordingRepairer,SeriesQualityInspectionPolicy}.ts`、migration `1794700000000` / `1794800000000` (sqlite / mysql)。注意点: MySQL の migration は実 DB で未実行。保守ジョブの排他はプロセス内のみ。

### DLNA: Move 対応の三値化・再生可否 API・DTCP-IP 録画の再生・外部録画の再生 UI (DLNA-01〜05)

機器が省略した Move 対応を「非対応」ではなく「不明」として扱い、移動を拒否するのは明示的な非対応だけにした (旧キャッシュは再同期で更新)。再生可否 API (`GET /api/dlna/devices/{deviceId}/items/{itemId}/playback`) を追加し、保護ビットによる再生拒否を削除 (利用者の決定。非保護と同じ条件)。DTCP-IP 録画は sidecar が `DTCPClient.stream` で受信し、`127.0.0.1` の 1 回限りの受け口へ復号データを流す (Move / FINALIZE / COMPLETE は呼ばない、ディスクへ書かない、同時 2 件)。録画行の再生ボタンと詳細ダイアログの画質選択、外部録画用の視聴画面 `/dlna/watch` (`VideoParam.type = 'ExternalDlna'`、Range 非対応のためシーク無効) を追加。録画タイトル直下の移動不可の赤文字の常時表示をやめた。

実装場所: `dlna-sidecar/epgstation_dlna_sidecar/{dto,server}.py`、`src/model/dlna/playback/*`、`DlnaSyncModel.ts`、`client/src/components/dlna/*`、`client/src/views/WatchExternalDlna.vue`、`client/src/util/DlnaPlaybackUtil.ts`。注意点: **実機 (DMR-BRW560 等) での復号再生とコピー回数不変は未検証**。受け口は 1 接続だけ受けるため、同じ端末の別プロセスが先に誤った token で接続すると再生が 502 になる。視聴画面は開く前に配信 URL へ 1 回 GET して状態を確認する (DTCP は再生枠を一瞬使う)。

### ページ送りが狭い・中程度の幅で画面外へはみ出す不具合を直した

共通の `Pagination.vue` が幅 500〜860px でも 12 件を固定表示して前後ボタンが画面外へ出ていた (`/recorded` 768px で scrollWidth 811 / 768)。幅に応じて表示数を 5 / 7 / 12 に減らした。視聴履歴のページ送りは 320 / 393px で先頭・最終ボタンを出さない。実ブラウザで修正前後を実測。

### 実機テストサーバへ読み取りだけを通すプロキシを追加

`tools/test-server-guard/proxy.mjs`。ブラウザ自動操作が書き込みを送る事故 (V1 検証で保留中のシリーズ割り当てが実サーバへ書かれた) を、ボタン名の除外リストではなくリクエストの遮断で防ぐ。GET / HEAD / OPTIONS とストリームの keep / 停止、socket.io の送信だけを通し、他は 405 にして記録する。
### 視聴画面の設定パネル・録画の再読み込み・番組表の読み込み表示・録画詳細の横はみ出しを修正

- **録画 M2TS-LL の再読み込みで再生が止まる**: DPlayer の `qualityCanplayHandler` は canplay 時に `!options.live && video.currentTime !== prevVideoCurrentTime` なら `seek(prev)` する。`resetCurrentTime` の画質切替 (再読み込みボタン・画質メニュー・自動復旧) は `options.live` を切替中だけ true にしていたが、canplay の時点では戻っており、mpegts.js の先頭 PTS ぶん `currentTime` が 0.06 秒などだと `seek(0)` が VirtualTimeline に「ストリーム範囲外」と判定され、同じ `ss` でストリームが二重に作り直されて `t=0` / paused のまま止まった (実測: 再読み込み 5 回中 1〜2 回、ss 要求 2 本)。`BaseVideo` で canplay ハンドラを `live=true` で実行するよう包み、再生位置は新しい `ss` から始まるものとして扱う。修正後は 10 回 (再生中 5 + 一時停止中 5) すべて ss 要求 1 本、再生/一時停止の意図を保持。
- **設定 (最上位) パネルの下側の項目が押せない**: `.dplayer-setting-box` の既定の高さ `calc(100% - 72px)` が狭いプレイヤーで項目より低かった。`BaseVideo.applySettingsPanelSize()` が開いた瞬間に `resolveSettingsPanelMaxHeight()` (`src/util/PlaybackQualityOptionUtil.ts`) で高さを決め、収まらない分はパネル内でスクロールさせる。画質の副パネルは箱の高さも上限へ揃える (393x660 で箱 145px / パネル 204px だった)。
- `Guide.vue`: 初回取得中 (番組 0 件) の白画面に読み込みスピナー (`.guide-initial-loading`) を出す。
- `RecordedDetail.vue`: 番組詳細の長い文字列で 320px 幅が 4px 横はみ出していたため `overflow-wrap: anywhere` を追加。

### バージョンを 2.18.0-stuayu へ上げた (次期改修 v3)

プレイヤー統合 (ネイティブ操作バー・再読み込み・直接再生)、シリーズ情報の自動修復と表示修正、DLNA 外部録画の再生をまとめた大規模改修のため、マイナーを上げた。`package.json` / `package-lock.json` と `client/package.json` / `client/package-lock.json` の 4 ファイルだけを更新する (リリースタグ `X.Y.Z-stuayu-YYMMDD` は従来どおり公開時に別に付ける)。モバイルアプリ自体の版 (`mobile/package.json` の 0.1.0、Android `versionName` / iOS `MARKETING_VERSION` の 1.0) は別系統のため変えていない。

### ネイティブアプリのアイコンを Web UI のアイコンへ揃えた

ネイティブアプリ (Capacitor) のアイコンが Capacitor 既定の画像のままで、ブラウザのタブや PWA に出ているアイコン (白地に青いテレビ) と違っていた。`client/public/icon/ios-large.png` を元に、`tools/mobile/generate-app-icons.py` で iOS (1024px、アルファ無し) と Android (レガシー・丸・アダプティブ前景の 5 密度) を生成して置き換えた。再生成は `uv run --with pillow python tools/mobile/generate-app-icons.py`。

注意点: Android のアダプティブ前景は、ランチャーが円形に切り抜いても欠けないよう、テレビを 66% に縮小して中央へ置く (81% だと四隅が円からはみ出した)。背景は `values/ic_launcher_background.xml` の白のまま。元画像を差し替えたときだけ再実行する。実機のランチャーでの見え方は未確認。

### DLNA MediaServer (録画の LAN 公開)

`dlnaMediaServer.enabled` (**既定 true**、利用者の指示) で、Service が専用ポート (既定 8200) の HTTP と SSDP を起動し、完了した録画を読み取り専用で公開する。認証は無く、LAN の全端末から見える。Web ポートはプロキシや Tunnel で外部公開されることがあるため絶対に載せない。Host ヘッダーの一致を必須にし DNS rebinding を防ぐ (IP 許可リストは無い)。`interface: 0.0.0.0` のときは IPv4 直書きの Host だけを受け付ける。SSDP の LOCATION は送信元と同じサブネットの自分の IP (Node の dgram は受信 interface が分からない)。実装は `src/model/dlna/server/`。

注意点: 録画を調べている間に切断されると `close` は二度と来ないため、同時配信の枠を取る前に `res.destroyed` を見る (見ないと 8 回で以後ずっと 503)。一覧は実ファイルの有無で抜かない (続きの取得位置がずれる)。dgram は同期例外を投げるので必ず `sendSafely()` を通す。実 LAN・実クライアント・Windows は未検証。

### ホームに「視聴を続ける」「次の話」を追加

既存の視聴履歴・next-up API だけを使い、3 枠の上へ高さ 88px の 1 行 (横スクロール) で出す。次話の解決は待たず、既存 3 枠の表示を遅らせない。次話は視聴済み・視聴中・「続ける」と同じ録画を除き、シリーズごとに 1 件。行の高さは `Dashboard.vue` の `.dashboard-history + .app-content` と揃える (揃えないと PC で二重スクロールになる)。実サーバ・Safari・ダーク表示は未検証。

### DLNA 外部録画 (非保護) の直接再生 API

`GET / HEAD /api/dlna/devices/{deviceId}/items/{itemId}/stream?resource=N` を追加 (管理者限定、media token 不可)。Operator が sidecar の getMetadata で配信 URL を解決し、Service は検査済み IP へ固定して中継する (全アドレス検査・再解決なし・リダイレクト非追従・http のみ・機器 location と同一 IP)。保護または不明は 403。無データ 30 秒で切るが、**視聴側の一時停止 (res が drain 待ち) は無データと数えない** — 区別しないと 30 秒の一時停止で再生が切れる (実測で再現)。DTCP 復号・remux・UI は未実装、実機器は未検証。

### 録画 TS のキーフレーム索引の部品

`src/model/recorded/seekIndex/` に解析・保存・検索・増分走査を追加した。**配信へは未配線**。録画中に伸びるファイルは開始時サイズまで読んで続きを追記する。標識の無い PTS 跳躍 (逆行または 10 秒超) は epoch を分け、直前の RAP 間隔で継ぐ。実録画・Windows では未検証。

### DLNA 外部録画のシリーズ紐付け

`external_series_link` (migration 1794600000000) を追加し、DLNA 同期の完了後に既存シリーズへだけ紐付ける (recorded 系の表へは書かず、シリーズも作らない)。放送回の一致 0.95 → 正規化タイトルが 1 件だけ一致 0.85。作品辞書は同じキーの複数候補を 1 件にまとめるため使わない。シリーズの統合・削除でリンクも移動・削除し、シリーズ全件リストアでは ID 再利用の誤参照を避けるため手動固定を含めて消す。実機器では未検証。

### Operator と Service のバックエンド健全性共有

遮断状態を IPC で通知し、60 秒で失効するヒントとして使う。ライブは候補から外し (全滅なら外さない)、録画は後ろへ回すだけ。heartbeat で古い障害が新しく見えないよう、自プロセスの受信成功とは通知時刻ではなく遮断開始時刻 (`openedAt`) を比べる。追加バックエンドが無い構成では送信も判定もしない。実プロセス間・実録画では未検証。

### 放送局ロゴのキャッシュと条件付き GET

成功 6 時間・404 は 60 秒・最大 300 局をサーバで保持し、同時取得を 1 回にまとめる (同時 20 要求で上流 20 → 1 回)。`ETag` と `Cache-Control: private` を返し、一致すれば 304。

### 話数内の「おすすめ」録画の表示

再生可能な録画が 2 件以上あり、既存の選別器の 1 位が正常 / 正常相当のときだけ示す。選別器は「録画欠落」を「品質不明」より上に置くため、品質で絞らないと欠落のある録画を勧めてしまう。

### ライブ配信の上流切断から同一画質で再接続

視聴中の上流 EOF は HTTP が正常終了するため、手動画質ではバッファが尽きても配信が再生成されなかった。ライブ配信の停止診断、プレイヤーの配信終了・致命的エラー、継続するバッファ枯渇を検知し、同一画質・方式で再接続する。HLS は新しい streamId を取得し、映像フレームの進行で復帰を判定する。上流 EOF の停止診断を補い、候補順変更だけの障害通知を抑止する。録画再生は対象外。

共有上流が EOF を出さずに停止した場合、新規取得時に最後の受信から 5 秒以上経過していれば既存の枝と上流を閉じ、新しい上流を開く。初回受信前は上流の生成時刻を基準とする。

再接続の準備中に古い hls.js の 404 で試行を取り消し続けていた点、破棄済み mpegts.js の `off()` の例外で新しいプレイヤーを監視できなかった点、`PlaybackDiagnosticOverlay` / `PlaybackStatsPanel` が `components` に未登録で診断が一度も表示されなかった点、復帰後に待機表示が残る点を修正した。実 Chrome と偽 Mirakurun (予備あり) で映像が止まる時間は、HLS の切断が約 16 秒 → 約 5 秒、HLS の無言停止が約 24 秒 → 約 8 秒 (途中で 2 秒ほど映る)、M2TS-LL の無言停止が約 5 秒、両系停止中のページ例外が 112 件 → 5 件。両系が落ちた場合は、主系の復旧から映像が出るまで遮断器 (30 秒) と再試行間隔のため約 24〜32 秒かかる (未改善)。

ライブ Web プレイヤーの開始失敗や再生成中の内部 pause でも再試行を続け、8 秒の切替ガードで再生成する際は音量・ミュート・字幕などを引き継ぐ。HLS の開始要求は世代管理し、無効化後に届いた streamId を停止する。再接続中の表示は閉じた後の新しい障害でも再表示する。

### 再生診断のバックエンド識別と再放送検索失敗の表示を修正

ライブ配信の診断は世代ごとに実際の受信バックエンドを保持する。今回の上流 open で優先候補から別候補へ移った場合は、前回の選択にかかわらず切替を通知し、共有上流への相乗りでは重複通知しない。切替抑制の制御は変更しない。シリーズ収集状況では再放送検索の失敗を API の任意項目で示し、候補なしと区別して画面に表示する。
### 偽 Mirakurun によるバックエンド切替の計測

`tools/playback-harness` に `live-failover` と `recording-failover` を追加。ローカルの指定ポートで ffmpeg を使う偽 Mirakurun を2台起動し、ライブの正常 / 503 / 無データ / 配信中切断と、時刻指定録画中の主系切断を計測する。開始前に `GET /api/backends` の登録先が指定 URL 2台と一致するか確認し、不一致なら対象 API を呼ばず安全停止する。ライブは HTTP 状態・初回データ時間・接続先・残留上流数、録画は TS の 188 byte 整合・同期バイト・録画 attempt・gapSec を出力する。実サーバを使う前に隔離された検証環境と専用ポートを用意する。

### CI のキャッシュを node_modules と Docker の途中の層まで広げ、Release と共有

npm のダウンロードをキャッシュしても `npm ci` は git 依存 (mirakurun / web-bml 等) を毎回組み立て直し、Windows では 10 分を超えていた。`.github/actions/node-install` が node_modules を完全一致のキーで共有し、復元後に lock との一致と native addon の動作を検査して、使えなければ `npm ci` へ戻る。キーは ref に依存しないため、タグの Release と nightly も main のキャッシュを使う。Docker は `mode=max` で npm ci の層まで保存し、iOS の smoke test は別の runner で Simulator の起動を先に進める (同じ runner で並べると CPU を取り合い 492 → 626 秒に悪化した)。

Release の再利用経路は、`docker-build` が skipped になるため `docker-publish` と `publish` も自動で skipped になり、公開まで進まなかった。`!cancelled()` と明示の条件に直した。再ビルドの経路は検査とビルドを並行させ、検査と成果物の検証が成功するまで Docker タグも公開しない。

### CI/CD を検査・3 OS ビルド・Release 再利用の workflow に分離

`build-validation.yml` と `mobile.yml` を `ci.yml` へ統合して削除した。`ci.yml` は `_web.yml` (client を 1 回だけビルドして `web-dist` を保存)、`_test.yml` (lint / format:check / ut / ita / itb / mysql migration)、`_build.yml` (ubuntu / windows / macOS の server ビルドと配布 7z)、`_android.yml` / `_ios.yml` / `_sidecar.yml` / `_docker.yml` を呼び、最後の `CI Gate` が必要 job の成否をまとめる。3 OS の build job は client の `npm ci` をせず `web-dist` を展開する。Windows の依存取得が全体時間の大半を占めていたため、server の `npm ci --timing` の所要時間を Job Summary に出す。

Release は同じ SHA の main CI 成功 run が `CI Gate` を通り、成果物の manifest と `SHA256SUMS` が一致するときだけ成果物を再利用する。条件を満たさない・期限切れの場合は再ビルドし、チェックサム不一致は公開せず失敗させる。Mirakurun は `.github/mirakurun-revision` の固定 revision だけを取得し、`npm ci` と `git status` の追跡ファイル検査を通す。permissions は既定 `contents: read`、checkout は `persist-credentials: false`、全 job に timeout を置く。配布 7z は `-mx=3` にし、`config/config.yml` と `.git` は含めない。

実装場所は `.github/workflows/`、`.github/actions/node-install/`、`scripts/ci/`、`scripts/create-build-manifest.js`。設計契約は `doc/ci/DESIGN.md`、運用は `doc/ci/OPERATIONS.md`。GitHub Actions 上での全 job の成功は本作業時点では未確認。

## 2026-11-28

### モバイルのネイティブ録画再生を追加

実験的なネイティブプレイヤーを録画にも拡張。Android は映像コーデックに対応する HW デコーダがある場合に元ファイルを Range 再生し、非対応時は DPlayer に戻す。iOS は録画 HLS の準備を待ち、シーク時は指定位置から配信を作り直す。再生位置の保存・背景音声との同期、チャプターマーカーと過去ログ実況を接続した。Android / iOS の実機動作は未検証。

### ネイティブプレイヤーのキャプチャを SNS 添付・保存・共有へ接続

ネイティブ映像のフレームに実況弾幕を合成し、SNS パネルがある場合は添付へ、無い場合は写真ライブラリへの保存と共有へ渡す。Web UI 側の実装は `client/src/components/video/NativeVideo.vue` と `client/src/platform/`。統合後の Android / iOS 実機動作は未検証。

### ネイティブライブ再生に実況弾幕を追加

ネイティブ映像の上に単一 canvas でライブ実況を表示する。DPlayer と遅延計算・ミュート判定を共有し、ネイティブの再生時計に同期する。一時停止・バッファリング・バックグラウンド音声中は進行を止める。字幕は未対応。Android・iOS の実機での表示と同期は未検証。

### PiP 中の視聴画面を映像だけの全面表示にする

Android で視聴中にホームへ戻ると PiP に入るが、小窓 (約 228x128dp) に視聴画面全体が縮小表示され、番組情報パネルが見えて映像が見えなかった。PiP の出入りを Android は `MainActivity.onPictureInPictureModeChanged()` → `EpgsApp` の `pip` イベント、iOS は既存の `EpgsNativePlayer` の `pip` イベントで Web UI へ送り、PiP 中だけ html に `app-pip-active` を付ける。`WatchPictureInPicture.css` が映像領域を全面へ広げ、上部バー・左ナビ・右パネル・DPlayer / ネイティブのコントローラを隠す。ネイティブプレイヤーの映像は placeholder の矩形を ResizeObserver で追従して全面になる。PiP を出るとクラスを外して元へ戻る。Web では購読しない。実装は `client/src/platform/pictureInPicture.ts` (購読)、`pictureInPictureUtils.ts` (純粋関数、`test/ut/client-picture-in-picture.test.js`)、`client/src/components/watch/WatchLayout.vue`。未検証: 実機 Android での PiP 窓の見え方 (ビルドと単体テストのみ確認)。

### iOS モバイルのローカルゲートウェイを追加

Android と同じ同一オリジン方式を iOS に追加。Swift Package のループバックゲートウェイが同梱 Web UI を配信し、認証付き HTTP と WebSocket を中継する。設定とポートは Keychain に保存し、Capacitor の初回ロードは secret Cookie の注入完了まで待つ。モバイル専用 CI を追加した。ローカル上流を使う Swift テストで HTTP・Cookie・リダイレクト・WebSocket を検証したが、Simulator ビルドと実機動作は実行環境の制限により未検証。詳細は `doc/mobile/progress.md` を参照。

### Android モバイルのローカルゲートウェイ PoC を追加

既存 Web UI の同一オリジン前提とヘッダー認証を維持するため、Capacitor の同梱資材を端末内のループバックゲートウェイから配信し、API・動画・WebSocket を接続先へ中継する。起動ごとの secret と上流 Cookie の分離、Keystore による設定の暗号化を導入した。対応範囲と検証状態は `doc/mobile/progress.md` を参照する。

### ライブ・録画の音声専用 AAC 配信 API を追加

モバイルアプリのバックグラウンド再生向けに、ライブと録画の `/api/streams/.../aac` を追加した。ADTS 音声を1本だけ返し、既存の音声トラック選択とライブ受信の上流共有、録画入力とシークを再利用する。ビットレート指定または副音声の分離・フィルタが必要な場合は AAC 再エンコードし、それ以外はコピーする。64 / 96 / 128 / 192 kbps を指定でき、`audioTrack=all` は受け付けない。外部プレイヤーの query token 認証に対応し、直接配信中はサーバー側で keep を継続する。配信設定の画質プロファイルや Web UI には追加しない。

### モバイルのネイティブ映像プレイヤー (実験的) と PiP・フレームキャプチャを追加

- **背景**: モバイルアプリのライブ映像は WebView 内の DPlayer で再生していたが、Android エミュレータでは映像フレームが描画されず、映像の性能を端末側の経路で測れていなかった
- **変更**: Android は ExoPlayer、iOS は AVPlayer で映像を描画し、WebView を透過させて背面へ重ねる `EpgsNativePlayer` を追加した。Web UI の設定「ネイティブプレイヤーを使う (実験的)」(既定 OFF、端末ごと) が有効なときだけ、ライブ視聴でこれを使う。録画・オフライン保存は従来の経路のまま。Android は MPEG-2 の HW デコーダがあれば元 TS (`original`)、無ければ `m2tsll`、iOS は HLS を読む。実況・字幕は未対応 (画面に注記)
- **変更**: Android は視聴中にホームへ戻ると PiP に入り、映像の配信を続ける。iOS の PiP はネイティブプレイヤー使用時だけ動き、PiP 中は背景音声へ切り替えず映像を維持する。PiP 中は視聴画面を映像だけの全面表示にする (前項目)
- **変更**: フレームキャプチャは Android (PixelCopy) と iOS (AVPlayerItemVideoOutput) のネイティブ層に実装した。Web UI からはまだ呼んでいない (SNS 添付は従来の経路)
- **実装場所**: `client/src/components/video/NativeVideo.vue`、`client/src/components/video/VideoContainer.vue` (`nativeLiveSource`)、`client/src/platform/` (`NativePlayer.ts`、`nativePlayerSettingsUtils.ts`、`nativePlayerSourceUtils.ts`、`pictureInPicture.ts`)、`mobile/android/app/src/main/java/io/github/stuayu/epgstation/player/`、`mobile/android/app/src/main/java/io/github/stuayu/epgstation/PipController.kt`、`mobile/ios/App/App/EpgsNativePlayer.swift`、`mobile/ios/App/App/NativePlayerSession.swift`
- **注意点**: 検証は `doc/mobile/progress.md` の第 3 波を参照。Android エミュレータで映像表示と PiP での配信継続を確認し、iOS は Simulator で実サーバのライブ HEVC 1080p を再生しフレームを取得した。iOS の PiP と Android の PiP 窓の見え方、実機は未検証。Android の BG⇄FG 100 回試験では WebView の renderer がクラッシュする事象が出ており、修正中

### モバイルの複数サーバ・CF Access ブラウザログイン・ネットワーク変化への追従を追加

- **背景**: 接続先は 1 件しか保存できず、接続先を変えるにはアプリのデータを消す必要があった。Cloudflare Access の認証切れも再認証の入口が無かった。LAN と外部の切替は起動時に 1 回だけ判定していた
- **変更**: 接続先を複数保存でき、一覧から選んで接続・編集・削除できるようにした (Android・iOS。旧形式の 1 件は移行)。Cloudflare Access のログイン画面へ転送されたときは認証画面を開き、取り込んだ Cookie で Web UI を読み直す (Android・iOS)。LAN の応答は初回登録時の指紋 (`/api/channels` から作る) と一致したときだけ使い、既定ネットワークの変化を 1 秒まとめて受けて上流を選び直す (Android: ConnectivityManager、iOS: NWPathMonitor)。背景音声の既定は原音 (再エンコードなし) に変えた
- **実装場所**: `mobile/android/app/src/main/java/io/github/stuayu/epgstation/{ServerProfileModel.kt,ServerProfileJson.kt,ProfileEditActivity.kt,CloudflareLoginActivity.kt,CloudflareAccessCookies.kt,MainActivity.kt}`、`mobile/android/app/src/main/java/io/github/stuayu/epgstation/gateway/Gateway.kt`、`mobile/ios/App/App/{ProfileList.swift,ProfileStore.swift,CloudflareAccessLogin.swift,NetworkChangeMonitor.swift}`、`client/src/platform/backgroundAudioSettingsUtils.ts`
- **注意点**: LAN の確認は 1.5 秒で打ち切る。実 Cloudflare Access 環境での認証と、実ネットワークでの LAN ↔ 外部の切替は未検証。Managed OAuth は未実装

## 2026-10-24

### 録画再接続・あいまい検索・ルール排他・作品辞書同期・話数解析・一覧ページング・MySQL 時刻検索の監査不具合を修正

再接続 attempt の間に TS 未受信の retry が挟まると、受信済み attempt の終了と次の受信時刻が隣接しないため transport gap の終端を復元できなかった。attempt 履歴を走査して受信済み attempt 間の gap を結び、最終 retry 後に再受信しなかった場合も終端未確定の gap として partial 結果へ引き継ぐ。再起動時に `RECONNECTING` の録画も未完了として扱う。fuzzy 検索では正規化後に語が空になる記号語を一致扱いせず、空欄検索の従来の意味は保つ。SQLite の候補抽出には Unicode の混在大小文字候補を含め、候補数が多すぎる語は SQL で絞らず正規化後の判定へ委ねる。ルール追加 DB エラーは呼び出し元へ再送出し、ルール追加・更新・有効化・無効化・削除の DB 操作は Promise キューで直列化する。3辞書の自動同期は設定 interval を使い、0以下なら同期をせず60秒ごとに設定変更を確認する。長大な interval を Node.js timer に直接渡さず、最大60秒ごとに設定と同期期限を確認する。稼働中の interval 変更は次の確認時に反映する。話数解析は `第百話` のように「第」が付いた場合だけ百を数値化し、`百回記念` や `百一話` のような「第」のない表記は話数として削らない。シリーズ一覧で件数減少により現在ページが範囲外になった場合、URL の `page` query も残存する最後のページへ置き換える。MySQL の時刻条件は `FROM_UNIXTIME()` が接続セッションの `time_zone` に依存して曜日・時刻をずらす可能性があるため、epoch ミリ秒値の JST 固定オフセットに MySQL の整数除算 `DIV` を使い、小数の丸めによる境界超過を避ける。

ルーターのスクロール位置復元は画面データ取得の完了を最大5秒待つ。遅い初回表示が上限を超えた場合、完了イベント待ちを解除してルート遷移を続け、未処理の `ScrollPositionDataTimeout` rejection を出さない。

実装箇所: `RecordingGapUtil`、`RecordingResumeCoordinator`、`ProgramDB`、`RuleManageModel`、3辞書クラス、`SeriesNormalizer`、`PaginationOffset`、`ScrollPositionState`、`ScrollPositionWait`、`SeriesPending.vue`、`Series.vue`。

### 作品辞書の一時障害で推測確定せず、未確定録画を日次再試行

- **背景**: 録画完了・動画アップロード後のシリーズ判定で、放送予定や作品辞書の取得例外が「該当なし」と同じ扱いになり、タイトル類似度などの推測へ進む場合があった。上位参照先が一時的に落ちた状態での確定を避ける必要がある
- **変更**: 放送予定照会と統合作品辞書照会の例外を `source-unavailable` として未確定キューへ保存し、その解決を打ち切る。通常の正常な未検出は既存の判定順を維持する。キューは毎日、辞書同期完了後に未リンク分だけを再判定する。キュー画面には一時障害由来で自動再試行予定と表示する
- **実装**: `SeriesResolver`、`SeriesStartupPipeline`、pending-only バックフィル、`series_pending_match.reason` と SQLite / MySQL migration、未確定 API / UI
- **注意**: DB migration 適用が必要。手動確定と手動ロックは再試行対象から除外する。Annict と Wikidata に更新カーソルがないため、その全件同期周期は従来どおり 7 日であり、日次処理は失敗した録画判定の再試行を行う

## 2026-10-23

### オリジナル画質でデータ放送の映像小窓が縮まない問題を修正

- インターレース解除用 wrapper に包まれた video も BML 小窓のサイズへ合わせる。style の保存・復元対象に wrapper と video を加え、DPlayer へ戻すときに元の値 (wrapper の `display: inline-block` 等) へ戻す。字幕用 canvas の scaleY 補正は mediaElement 直下だけに適用する。

## 2026-10-22

### データ放送の文書遷移後に地上波ライブ映像が消える問題を修正

- web-bml の文書遷移で古い body ごと映像要素が外れる場合、load 時に現在の video object へ再配置する。再配置では初回の inline style snapshot を保持し、新しい文書に video object が無ければ DPlayer へ映像を戻す。

## 2026-10-21

### Amatsukaze のエンコード停止時にキューのタスクも取り消す

- Windows では子プロセスへの `SIGINT` が終了処理として届かないため、非 TTY の stdin 終了も停止要求として扱い、タスク投入前に受けた要求も投入後に取り消す。cancel RPC は最大 5 秒待つ。AmatsukazeEncodeTool は stdin 終了後最大 8 秒だけ自然終了を待ち、終了しなければ従来どおり停止する。

## 2026-10-20

### 予約・保存先の推定容量表示から振り替え判定用の余裕を除外

- `estimatedSize` と `reservedEstimatedSize` は番組本体の見積もりだけを表示する。容量シミュレーションの保存先選択と空き容量消費は従来どおり余裕込みとし、録画時の振り替え判定も変更しない。

### feature/port-reference の2回目レビュー指摘10件を修正

- `.bind(this)` を使うフィールドコールバックをインスタンスメソッドへ変更し、検出テストを拡張。CM 検出の副ファイルに動画名とチャプター作成状態を記録し、同名動画が残る場合の削除・移動を防止。判定 JSON とチャプターを一時ファイル経由で確定し、証拠ファイルのパス生成を共通化
- コメントミュート設定のマージ基準を保存済みの最新値に統一し、破棄後のリスナー登録を防止。クリップボード書き込みはユーザー操作中に開始し、白色判定を共通化。ショートカット判定の重複分岐を削除

### 映像をクリックした後に独自ショートカットが効かない・弾幕のミュートが効かない

- **独自ショートカット (`,` `.` `[` `]` `c` `i` と P5-2 で足したもの) が、映像部分をクリックした後は効かなかった** (以前から)。ハンドラは DPlayer の container の keydown に付いているが、映像の `div` はフォーカスを受け取れず、クリックしてもフォーカスが `body` に残るため keydown が届かない。DPlayer 標準のショートカット (スペース・矢印) は document で受けているので効き、気づきにくかった。container に `tabindex="-1"` を付け、プレイヤー内のフォーカスを持たない要素を押したら container へフォーカスを移す。実測 (通常の Chrome): 修正前は映像クリック後の `i` が無反応 (本番のリリース版でも同じ)、修正後は反応
- **弾幕のミュートが効いていなかった** (P1-2 の実装時から)。ミュート設定の読み込みを `BaseVideo.mounted()` で行っていたが、映像コンポーネントの大半が `mounted()` を上書きして `super.mounted()` を呼ばないため、一度も読み込まれていなかった (コメント一覧からの除去だけ効いていた)。弾幕を描く直前に初回だけ読み込む形にした。実測: ミュートしたユーザーのコメントは 0 件、白は残り、色付きをミュートにすると赤は 0 件
- `BaseVideo` の基底でライフサイクル (`mounted` 等) に処理を足しても、サブクラスが上書きしていると動かない。必ず通る経路 (`createPlayer()` や描画処理) に置く

### feature/port-reference 全体レビュー指摘の修正

Vue コンポーネントのイベントコールバックをインスタンスメソッドへ統一し、コメントミュート設定・設定同期・ショートカットヘルプの `this` 参照を修正。コメントミュート色の白を無色として扱い、ミュート設定ダイアログは開くたびに最新値を読み、画面で変更した項目だけを反映する。ショートカット一覧とキー照合を揃え、未掲載の Ctrl / Meta / Alt 操作を横取りしない。キャプチャはクリップボードへ PNG を渡し、コピー失敗を保存失敗と区別する。

Config API から CM 検出設定を公開。CM 検出は ffmpeg の終了コード 0 のみ受け入れ、無音も CM も無い場合はチャプターを書かず判定 JSON を残す。判定 JSON がある動画では EPGStation が所有するチャプターと JSON を録画の削除・移動時に一緒に扱う。再発防止テストを追加。

実装: `client/src/components/video/BaseVideo.ts`、`client/src/components/video/VideoContainer.vue`、`client/src/components/recorded/watch/NextUpPanel.vue`、`client/src/views/AppContent.vue`、`client/src/components/watch/JikkyoCommentMuteDialog.vue`、`src/model/api/config/ConfigApiModel.ts`、`src/model/operator/cmDetection/CmDetectionManageModel.ts`、`src/model/operator/recorded/RecordedManageModel.ts`、`src/util/CommentMuteUtil.ts`、`src/util/VideoShortcutUtil.ts`、`src/util/CmDetectionFileUtil.ts`。

### オフライン状態をタイトルバーと各画面の本文へ表示

保存済み応答の日時はタイトルバーの短い「オフライン」chip を押したメニューで表示する。保存データがない番組表・放映中・予約・ルールは本文の空表示位置に案内し、オフライン操作拒否は一時 snackbar で知らせる。アプリ共通のバナーを除去し、本文の上端をタイトルバー直下に保つ。

実装: `client/src/views/AppContent.vue`、`client/src/components/titleBar/TitleBar.vue`、`client/src/views/Guide.vue`、`client/src/views/OnAir.vue`、`client/src/views/Reserves.vue`、`client/src/views/Rule.vue`、`src/util/OfflineUxUtil.ts`。

### 視聴画面の画質ラベル・SNS キャプチャ・切替計測を修正

録画配信の「オリジナル」方式名から MPEG-2 固定表記を外し、方式名を省くのは `original` 方式だけに限定する。HLS の original-hevc は「標準 (HLS) > オリジナル (HEVC・無変換)」と表示する。視聴画面の番組名を VideoContainer 経由で BaseVideo に渡し、キャプチャ名へ反映する。視聴画面では右パネルが開き SNS タブを選択中の場合だけ SNS 添付がキャプチャを引き取る。それ以外は通常の保存処理へ委ねる。画質切替ハーネスは現在の DPlayer 内 video 要素を毎回取得し、切替後に要素が再生成されても新しい映像を測る。

実装: `client/src/util/PlaybackLabelUtil.ts`、`client/src/components/video/BaseVideo.ts`、`client/src/components/video/VideoContainer.vue`、`client/src/views/WatchRecordedStreaming.vue`、`client/src/views/WatchOnAir.vue`、`client/src/views/OfflineVideoWatch.vue`、`src/util/SnsCaptureUtil.ts`、`tools/playback-harness/lib/browser.js`。

### 時刻条件の違うオフライン応答を再利用し、補助取得失敗でも番組を表示

オフライン API キャッシュは完全一致 URL を優先し、`startAt` / `endAt` / `time` が UnixtimeMS として異なる場合に限り、時刻以外のクエリが一致する最新応答を返す。放映中と番組表では予約索引の取得がオフライン中に失敗しても空の予約表示で番組を描画する。オンライン時の予約取得失敗は従来どおり画面エラーとして扱う。

実装: `src/util/OfflineApiCacheUtil.ts`、`client/src/util/OfflineApiCache.ts`、`client/src/model/api/RepositoryModel.ts`、`client/src/model/state/onair/OnAirState.ts`、`client/src/model/state/guide/GuideState.ts`。

### 番組表・予約・ルールなどの読み取り専用オフラインキャッシュ

許可した GET 応答を専用 IndexedDB に保存し、通信失敗時だけ URL と端末内ユーザー識別子が一致する応答を返す。保存は最大30MiB・500件で LRU 削除し、iOS 等の容量エラー時は古い応答を削除して再試行する。POST / PUT / DELETE はオフラインまたはキャッシュ応答後に拒否する。共通画面へ保存日時・データ未保存・拒否状態を表示。番組表、放映中、予約、ルールへのオフライン導線を追加し、Socket.IO / status polling の停止は既存動作を維持。設定は端末ごとで既定 ON。

### 字幕・実況コメント合成キャプチャと端末別の保存設定

DPlayer のカメラ操作と Shift+C で、映像・表示字幕・表示中の実況コメントを実解像度へ合成した JPEG を保存できるようにした。字幕やコメントの合成に失敗した場合は映像のみで再試行する。SNS 投稿パネルにも同じキャプチャ関数を渡す。設定で映像のみ / 字幕 / 字幕と実況コメント、クリップボードコピーを選べる。iOS / iPadOS などで `navigator.canShare({ files })` が使える場合は共有シートを開く。キャプチャ設定は端末固有としてサーバー同期対象から除外。

実装: `client/src/components/video/BaseVideo.ts`、`src/util/CaptureUtil.ts`。参照元: KonomiTV MIT `client/src/services/player/managers/CaptureManager.ts`。

### ffprobe の尺・ビットレート欠落時も録画 TS を先頭から配信

ffprobe が `duration=N/A` / `bit_rate=N/A` を返す TS では開始 byte が NaN になり、再生位置 0 秒の配信でも `FileStreamSetError` になる問題を修正。`VideoUtil.getInfo()` は値を有限数として検証し、不明値を既存の流儀に合わせて 0 とする。ビットレートが無く尺とサイズがある場合は `size * 8 / duration` で補う。録画配信は保存済み VideoFile の尺・ビットレートを利用し、それも無い場合は再生位置にかかわらず先頭から読み、0 秒以外では warn を出す。

本番実測: 録画 2 本で `GET /api/streams/recorded/<id>/hls?ss=0&mode=0` が 500 `FileStreamSetError`。ffprobe は両方 `nb_streams=11|duration=N/A|bit_rate=N/A`。probesize 100 MB では mpeg2video / aac / arib_caption を検出。修正後の同一ファイル実配信は未検証。

### クライアント設定を許可リスト方式でユーザー単位にサーバー同期

端末ごとに localStorage へ保存していた表示・実況などの設定を、任意でサーバーへ同期できるようにした。同期対象は `ClientSettingsSyncKeys.ts` の許可リストで管理し、画面サイズ・再生環境・端末固有 URL・サーバーパスなどは除外する。同期設定は端末ごとに既定 OFF。初回有効化時はサーバー設定を適用するか端末設定を送るか選べる。起動時と前面復帰時に pull、StorageModel の保存から 2 秒後に push し、更新競合はサーバー優先で解決する。他端末からの pull は再読み込みせず localStorage と一時値を更新し、通知する。テーマ色とダークテーマは即時適用。利用者がサーバー設定を選んだ場合だけ再読み込みし、視聴中は維持する。匿名共有枠は userId=0 の一意行としてトランザクション内で保存する。

`ClientSetting` は認証ユーザーごとに保存し、認証無効・匿名時は共有枠を使う。匿名 PUT は拒否。設定 JSON は 256 KiB まで。SQLite / MySQL の migration、`GET/PUT /api/client-settings`、409 競合応答を追加。

参照元: KonomiTV MIT `client/src/stores/SettingsStore.ts`、`server/app/routers/SettingsRouter.py`。実装: `client/src/model/storage/ClientSettingsSyncKeys.ts`、`ClientSettingsSyncModel.ts`、`src/db/entities/ClientSetting.ts`、`src/model/service/api/client-settings.ts`。

### CM チャプターの自動スキップ

CM 判定を `src/util/CommercialChapterUtil.ts` に集約し、サムネイル候補除外と再生時で共有。`CmSkipUtil` が隣接 CM チャプターをブロック化し、録画の通常再生で開始を跨いだ場合に終端へ移動する。手動シークで CM 区間外へ戻った場合はスキップ済み記録を解除し、同じ区間への再進入でも再度スキップする。シークバーには同じ CM 区間を赤い帯で表示する。設定は端末別・既定 OFF。設定画面と DPlayer の設定メニューから切替可能。シーク後は判定基準を取り直す。スキップ時は通知と5秒間の「CM を戻す」ボタンを表示し、ボタン位置を下端から92pxにしてコントロールバーとシークバーを避ける。ライブは対象外。

録画・ライブ共通の独自ショートカットを `src/util/VideoShortcutUtil.ts` に一覧化。矢印キーで録画を5/15/30秒移動、Ctrl+矢印で音量、Qでミュート、Fで全画面、Eで PiP、Cでキャプチャ、Dでコメント表示を操作する。既存のコマ送り・チャプター移動・字幕・情報キーを維持し、`?` で一覧を Vuetify ダイアログに表示する。入力欄フォーカス中は横取りしない。

### 録画詳細の CM チャプター推定をタイトルバーのメニューへ集約

再生ボタン横の独立ボタンを削除し、タイトルバー右上の既存メニューへ「CM チャプターを推定 (試験的)」を追加。メニューを開いたときだけ TS のチャプター有無を問い合わせる。TS が1本なら即時依頼し、複数ならスマホで全画面になる選択ダイアログを表示する。409 の機能無効と既存チャプター、400 の TS 以外を日本語で案内する。

実装: `client/src/components/recorded/detail/RecordedDetailMoreButton.vue`、`client/src/views/RecordedDetail.vue`。

### BML・ARIB 字幕の破棄処理と受信機設定を改善

データ放送表示中に移動する DPlayer の video / canvas 要素について、BML が変更する style プロパティだけを保存・復元する。表示中に作り直された子要素も対象プロパティを解除し、プレイヤー側の他の style は維持する。プレイヤー破棄では対象 DPlayer の字幕・文字スーパー renderer を先に `hide()` し、画質切替で遅延破棄する場合も保持した旧 renderer だけを停止する。新プレイヤーの renderer は維持する。KonomiTV (MIT) `client/src/services/player/managers/LiveDataBroadcastingManager.ts` のスタイル退避方式と `9af9e808` の renderer 停止を参考にした。

設定画面に端末ごとの郵便番号 (7 byte)・都道府県コード (1 byte)・地域コード (2 byte) を追加。web-bml の `client/node_modules/web-bml/client/nvram.ts` と同じ Base64 byte 列と `nvram_prefix=receiverinfo%2F...` キーを使う。保存データ消去は `nvram_` キーに限定し確認を挟む。BML style 復元、遅延 renderer 停止、receiverinfo 符号化の単体テストを追加。

### 録画 TS から CM チャプターを推定

試験的機能として実装。`silencedetect` の無音中央を境界候補にし、15 秒単位の区間が連続する長さから CM ブロックを推定する。無音のみで判定するため精度に限界がある。既定無効。判定材料を `<動画ベース名>.cm-detection.json` に保存する。

本番録画 3 本を Amatsukaze のロゴ判定チャプターと比較した現行設定 (-50 dB、境界無音 0.8 秒、許容誤差 ±0.6 秒) の CM 秒数再現率 / 適合率: 5 分番組 (tvk) 29% / 53%、5 分番組 (TVh) 36% / 100%、30 分アニメ (BS フジ) 69% / 81%。無音閾値 -40 dB / -35 dB、境界無音 0.15〜0.8 秒、許容誤差 0.3〜1.0 秒の調整でも改善せず、再現率は最大 51%、適合率は約 20% まで低下。ロゴ判定は別フェーズ。

### NX-Jikkyo へのコメント投稿とコメントのミュート

KonomiTV (MIT) の `client/src/services/player/managers/LiveCommentManager.ts` (`sendComment`・コメントセッション)、`client/src/utils/CommentUtils.ts`、`client/src/components/Settings/CommentMuteSettings.vue` を移植した。

- **投稿はライブだけ・NX-Jikkyo へ匿名で**。ニコニコ実況本体への投稿は KonomiTV 専用の OAuth クライアント (`app.konomi.tv` 経由) が必要で、EPGStation からは使えないため対象外。DPlayer 標準のコメント入力を使い、色・位置・サイズを `postComment` の形式へ変換、vpos は room の `vposBaseTime` から求める。75 文字・改行禁止・連投 1 秒、応答待ちは 10 秒でタイムアウト
- **自分の投稿の二重表示を防ぐ**。NX-Jikkyo は room メッセージで `yourPostKey` を直接返す (実測。`hashedUserId` は返さない) ので、それを threadkey にしてコメントセッションへ参加し、初期コメント受信後の `yourpost=1` を捨てる。threadkey が無い場合は送信後 5 秒以内の同一本文のエコーを 1 回だけ捨てる。threadkey が null / 省略 / yourPostKey のどれでもスレッド参加は成功する (resultcode=0) ことを確認済み
- 投稿できない視聴 (録画・オフライン・実況チャンネル無し・設定 OFF) では DPlayer のコメントボタン (`.dplayer-comment`、入力ボックスを含む) ごと隠す
- **ミュートは弾幕を描く直前の 1 か所で判定**し、一覧はその結果だけを受け取るので、ライブ・過去ログ・オフラインで弾幕と一覧が食い違わない。判定は `src/util/CommentMuteUtil.ts` (辞書は `CommentMuteDictionary.ts`)。設定は端末ごと (localStorage) で、保存時と別タブの `storage` イベントのときだけ正規化・正規表現のコンパイルをやり直す (コメント 1 件ごとに localStorage を読まない)
- コメント一覧は行をタップしたときだけメニュー (このユーザーをミュート / このコメントをミュート / コピー) を出す。全行にボタンを並べると狭い端末で一覧が読めなくなるため
- 実測: iPhone SE / iPhone 14 Pro (WebKit)、320px / 1280px (Chromium) でメニューとミュート設定ダイアログの操作対象がすべて画面内に収まり、クリックできる。ユーザーをミュートすると一覧 30 件 → 20 件。実際の投稿は公開されるため試験していない

### 予約一覧と保存先画面に推定容量を表示

EDCB / EMWUI の考え方を参考に、EPGStation 独自の見積もりを追加。参照元のコードは使用していない。予約 API は `estimatedSize` (byte) を返す。番組の実効終了時刻は `ProgramDuration` で求め、予約固有または全体設定の開始・終了マージンを加算する。放送種別ごとの想定ビットレートと容量余裕は既存の `recording.storageFallback*` を使う。

保存先 API は空き容量を取得し、開始時刻順の将来予約を録画時と同じ `selectRecordedDir()` で割り当てる。skip と競合予約を除外し、legacy scheduler のチューナー未割当予約も含める。未来予約と番組情報は一括取得する。保存先ごとの予約見込み容量と、空きが不足する最初の予約の番組名・開始時刻を返す。予約固有の保存先指定と `storageFallbackEnabled` も録画時の選択規則に合わせる。

予約一覧のカード・テーブルと保存先画面に推定値を表示。サイズ表記は `client/src/util/EstimatedSizeUtil.ts` にまとめ、狭い画面でも予約名の下に表示する。

実装: `src/model/operator/recording/RecordedDirCapacity.ts`、`src/model/api/reserve/ReserveApiModel.ts`、`src/model/api/storage/StorageApiModel.ts`、`client/src/components/reserves/`、`client/src/views/Storages.vue`。

テスト: `test/ut/recorded-dir-capacity.test.js`、`test/ut/reserve-api-model-planned-tuner.test.js`、`test/ut/storage-api-model-capacity.test.js`。

## 2026-10-17

### PR #42 のルール重複除外を修正し、録画完了後の再評価・planner 重複判定・更新キューを改善

コードレビュー候補10件を調査し、成立した不具合を修正。既存実装で満たしていた候補はその根拠をテストで確認した。

- 録画完了後、同じ局・`shortName` の番組へ実際に一致する有効ルールを抽出して即時再評価する。予約行を持たないルールも対象に含める。全ルールの予約再生成は行わず、RuleDB の局指定候補を絞ってから `ProgramDB.findRule()` で一致を確認する
- 録画完了したルール予約自身は、同局・同じ `shortName` の番組が検索結果に無くても必ず再評価する
- `failed` 録画は重複除外履歴へ保存しない。既存の扱いに合わせて `partial` は保存対象にする
- planner と legacy の同一番組予約統合で `isConflict` を重複キーから外す。ただし他用途の `getRuleProgramIdKey()` の意味は維持する
- 録画完了時の重複再評価はサムネイル生成・エンコード投入を待たせない。ルール単位で失敗を記録し、後続ルールを続ける
- 予約差分の順序直列化は維持し、録画停止待ちだけをキュー外へ出す。provider 準備中に古い通常予約の差分が後続の重複化差分を追い越す問題を防ぐ目的は保つ
- 波及元ルール検索結果を `updateAll()` / 関連ルール再評価の呼び出し単位でキャッシュし、`updateAll()` 内の二重評価を抑える。評価順で重複状態変更を取りこぼすルールは最後に再評価する
- `removeOverlap()` 後の関連ルール再評価失敗は記録し、解除 API の成功を維持する。波及元条件と overlap 番組 ID 集合の構築は共通ヘルパーへ集約する
- `ReserveDB.findRuleIdsByChannelAndShortName()` は必要な列を SQL で絞り、重複しない `ruleId` を取得する

## 2026-10-10

### CI の単体テストが毎晩失敗していたのを直し、main への push と PR で CI が走るようにした

`build` ワークフロー (`.github/workflows/build-validation.yml`) の `test-ut` が 2026-09-28 以降の定期実行で毎回失敗していた。手元 (macOS) では通るため気づけなかった。原因は 3 つ。

- **UT がクライアントの依存を読むのに CI は入れていなかった**: `test/ut/mpegts-adts-patch.test.js` と `test/ut/mpegts-lifecycle-util.test.js` は `client/node_modules` の実物 (mpegts.js の dist、DPlayer) を検査する。`test-ut` ジョブはサーバ側の `npm ci` しかしておらず `ENOENT` / `Cannot find module` で 3 件失敗していた。ジョブに `client` の `npm ci` を足した
- **テストが macOS 専用の `/private/tmp` を直書きしていた**: `test/ut/original-mpeg2.test.js` と `test/ut/video-metadata-api.test.js` の計 3 件が Linux で `ENOENT` になっていた。`os.tmpdir()` に変えた
- **push では CI が起動していなかった**: `on.push` に `tags-ignore` だけを書いていた。GitHub Actions は `branches` / `tags` の片方だけを定義すると、定義していない側の ref を対象外にするため、ブランチへの push では一度も走らず、定期実行 (nightly) だけが動いていた。起動条件を「`main` への push」と「PR」に改めた (作業ブランチの push ごとには走らせない。Windows ビルドが約 40 分かかるため)

テストで一時ファイルを作るときは `os.tmpdir()` を使うこと (`/tmp` は Windows に無く、`/private/tmp` は macOS にしか無い)。

### 予約 planner の未採番予約・同一番組の重複割当を修正し、ルール重複除外を結合検証 (Issue #41)

ルール再評価では予約 ID を付ける前にチューナー割当を計画する。planner が未採番の `undefined` をキーに使っていたため、複数予約の計画が最後の 1 件に潰れていた。また、legacy にある同一番組の重複除外が planner に無く、複数ルールが同じ番組を二重に予約していた。

- **未採番予約の計画**: `ReservationManageModel.createPlannerReserves()` 内で予約ごとの一時キーを使う。実 ID と衝突させず、戻り値の予約 ID は変更しない。競合情報の参照先には保存済み ID だけを残し、未保存予約の一時キーは永続化・API 公開しない。legacy の並走比較ログも未保存 ID を比較対象から外す
- **同一番組の重複除外**: legacy と同じ `sortReserve` の優先順と `getRuleProgramIdKey()` で 1 件を選んでから計画する。スキップ・重複扱い・時刻指定予約についても既存のキーの規則を維持する
- **修正前後の UT**: GR チューナー 1 本、未採番の番組 101・102 が別チャンネルで同時刻、103 が別時刻の場合、`isConflict` は修正前 `true / true / true`、修正後 `false / true / false` (legacy と一致)。同一番組 201 を rule 1・2 で予約する場合、修正前は 2 件とも tuner 0、修正後は優先する id 1 の 1 件だけ (legacy と一致)
- **Issue #41 の実 sqlite 結合テスト**: `test/ita/reservation-avoid-duplicate.test.js` で既定 planner と legacy、重複検索期間 7 日と無指定を検証。履歴からの新規予約、ルール更新なしの既存予約再評価、`updateAll()`、番組更新時の状態維持、別局・名前違い・期間条件の 5 経路 × 2 scheduler × 2 期間設定 = 20 件を固定した。すべて成功し、この経路では報告された重複除外不具合を再現しなかった。期間無指定では古い履歴も対象になる

- **録画履歴の終了時刻を現在時刻で頭打ちにする**: 重複判定は「履歴の終了時刻 <= 現在時刻」の履歴だけを見る。履歴には番組表上の終了時刻をそのまま保存していたため、番組が予定より早く終わると (EIT の切替が数秒早い・放送時間未定で暫定の終了時刻が入っている) 履歴が未来の時刻になり、終了直後のルール再評価では重複にならなかった。次の定期更新 (`epgUpdateIntervalTime`) までは再放送が通常予約のまま残る。`resolveRecordedHistoryEndAt()` (`src/model/operator/recording/RecordedHistoryEndAt.ts`) が、終了理由が `boundary` / `scheduled-end` のときだけ `min(番組表の終了時刻, 現在時刻)` を保存する。途中で切れた録画 (`transport-lost` など) は番組が続いているので頭打ちにしない

- **別ルールへの重複判定の波及（挙動変更）**: 重複除外を有効にしたルールが重複と判定した番組は、同じ `programId` に当たる別ルールでも重複扱いにする。重複除外なしのルールでも、その番組は録画されなくなる。録りたい場合は、予約一覧の重複タブで対象予約の「重複を解除」を選ぶ。この解除は再評価後も維持する。同一番組の通常ルール予約を1件に整理するときは、解除済み予約を残して解除の意図が失われないようにする。手動予約とイベントリレー予約には波及しない。履歴の期限切れ、波及元ルールの削除・無効化・条件変更、波及元予約の重複解除で根拠がなくなれば、波及先は通常予約へ戻る。ルール更新時は対象番組の別ルールを同じ実行権内で再評価し、定期更新を待たず反映する。再評価からの連鎖は行わず、波及済み予約を根拠に重複状態を相互維持させない。planner と legacy で共通の判定を使う。予約差分の録画タイマー更新も通知順に直列化し、古い通常予約の非同期初期化が後続の重複判定を追い越さないようにする
- **番組指定の手動録画も履歴へ保存（挙動変更）**: `programId` を指定した手動予約で録った番組も、以後はルールの重複除外の対象になる。時刻指定予約、イベントリレー予約、終了後も予約を残す録画は従来どおり履歴保存の対象外とする。手動録画の終了時は、同じ局・同じ `shortName` の番組に予約を持つルールをその場で再評価する
- **追加の実 sqlite 結合検証**: 既存20件に加え、別ルールへの波及（A/Bの作成順序2通り）、波及先の解除維持、波及元の削除・無効化・条件変更・履歴期限切れ・重複解除、単一ルール更新からの即時波及、手動・イベントリレーへの非波及、手動録画完了イベントからの即時再評価をplanner / legacyで検証する。波及の順序テスト4件は修正前にBが通常予約のままで失敗し、修正後は成功する。手動完了の結合検証は履歴保存後の状態を実sqliteに配置してイベント経路を確認するもので、実録画による終了検証は未実施である

**ローカル実機での実測 (sqlite、planner、BS の実番組をリモート Mirakurun から録画)**:

- 通常経路: 重複除外 (7 日) のルールで 20 件予約 → 1 本目の録画終了直後に通常 1 件 (期間外) / 重複 18 件。EIT の切替検知 14:00:01.3 → 履歴保存 14:00:03.365 → 再評価 14:00:03.6。履歴の終了時刻 (14:00:00) から保存までの余裕は 3.4 秒しかなかった
- 録画中に Operator を SIGTERM で止めて再起動、続けて SIGKILL で落として再起動: どちらも録画を再開し、終了時に履歴が保存されて後続 28 件が重複扱いになった
- 履歴の終了時刻を強制的に 150 秒先へ書き換えて再評価: 重複 28 件 → 通常 28 件へ戻り、自動で重複へ戻ったのは 5 分 22 秒後の定期更新だった (頭打ちの修正前の挙動)
- 今回の波及修正前に、同じ番組に当たる 2 本目のルール (重複除外なし) を足すと、1 本目が重複扱いにした 18 番組を 2 本目が通常予約として入れた。重複除外はそのルールの予約にしか効いていなかった (upstream と同じ挙動)。両方が通常予約になる番組は 1 件だけ予約された (同一番組の重複除外の修正が効いている)

- 修正後の 2 経路の確認 (BS朝日の実番組、同局に同名 7 回): 1 本目を**手動予約**で録画し、同じ番組に当たるルール A (重複除外 7 日) とルール B (重複除外なし) を置いた。録画終了で履歴が保存され、5 ms 後にルール A が再評価されて期間内の 5 件が重複扱いになり、0.7 秒後の全体更新でルール B の 5 件も重複扱いで入った (通常 2 件は 7 日の期間外で、同一番組の予約は 1 件だけ)。修正前は同じ構成でルール B が通常予約を 18 件入れていた。なお、この回は検証機 (Mac) が録画中にスリープし、録画終了が予定の 15:30 から 15:43 へずれた。判定結果には影響しないが、終了時刻の実測としては使えない

Issue #41 の報告 (単一ルールで再放送が録画される) そのものは再現していない。上の A・B と履歴の終了時刻は調査中に見つけた別の不具合で、報告の原因と断定しない。

### 画面の一斉点検で見つかった不具合の修正と、録画プリセット管理のサーバー設定への移動

全画面を PC 幅 (1440px) とスマホ幅 (iPhone 14 相当) で撮影し、コードと突き合わせて直した。

- **検索画面を直接開くと検索フォームが出ない**: 履歴位置に他の画面が保存したデータが残っていると、それを検索条件として復元し、`init()` で作った `searchOption` を `undefined` で上書きしていた。検索条件を持たないデータは復元しない。ルール一覧の「+」から開いた場合は起きなかったため気づきにくかった
- **録画結果の「開始」が常に「不明」**: 録画開始を判定した理由 (`decision.reason`) を `RecordingSession.startReason` へ保存していなかった。判定時に保存し、ラベルを追加した。保存前の古い結果では「開始」を表示しない
- **録画結果の番組名・放送局名が全角のまま**: `GET /api/recording-results` に `isHalfWidth` (省略可) を追加し、画面の半角表示設定に従う
- **予約オプション欄**: 手動予約のプリセット選択に幅指定が無くスマホで「録.」まで縮む、終了マージンの説明が固定文言 (全体設定を変えても「開始 5 秒 / 終了 5 秒」のまま)、優先度と競合時の扱いが説明文と重なる、保存先の選択肢が切れる、を直した
- **視聴履歴**: スマホで状態チップが「視」まで縮むのを直した
- **録画プリセットの管理をサーバー設定の「録画プリセット」タブへ移した**: 全利用者に効く設定で、個人設定の画面にあるのは不適切だった
- **サーバー設定**: 通知タブの数値 3 欄を狭い画面で縦に並べる。シリーズ管理タブのしきい値に現在値と説明を付け、スマホで 1 文字幅の縦書きに潰れていた説明文と表を直し、見出しに出ていた仕様書の節番号を外した。保存ボタンの上に間隔を空けた
- **サーバー設定で、タブに出ていないアカウント画面へ横スワイプで入れてしまう**: タブは `v-if` で隠していたが `v-window-item` は常に描画していた。パネルもタブと同じ条件でだけ描画し、スワイプでの切り替えを無効にした。**`v-tab` を条件付きにしたら、対応する `v-window-item` にも同じ条件を付ける**

関連実装: `client/src/views/{Search,RecordingResults,WatchHistory,Settings,SystemSetting}.vue`, `client/src/components/{manualReserve/ManualReserveOption,search/SearchRuleOption,settings/RecordingPresetManager}.vue`, `client/src/util/RecordingReasonUtil.ts`, `src/model/operator/recording/RecorderModel.ts`, `src/model/api/recorded/RecordingSessionApiModel.ts`, `src/model/service/api/recording-results.ts`, `api.yml`, `api.d.ts`。

## 2026-10-09

### 録画結果の行を押しても詳細が開かないのを修正し、ストレージ画面に使用率を表示 (Issue #39, #40)

録画結果画面で行を押しても詳細 (接続試行の履歴) が開かず、ナビゲーションの開閉など別の再描画が起きて初めて開いていた。`RecordingResults.vue` の `openedSession` が初期値なしの `number | undefined` で宣言されており、vue-facing-decorator は初期値が `undefined` のフィールドをリアクティブな data にしないため、`v-expansion-panels` の `v-model` へ書き戻した値が再描画を起こしていなかった。初期値を `null` にした。修正前後の実測: 行を押した直後のパネルは修正前が閉じたまま・詳細 API 呼び出しなし、修正後は開いて `GET /api/recording-results/{id}` が発行される。**クラスフィールドを data にする場合は必ず初期値 (`null` など) を与える。**

ストレージ画面の「使用済み」に使用率 (%) を併記した (ダッシュボードのストレージ表示と同じ情報)。総容量が 0 のストレージで使用率が `NaN` にならないよう 0 にする。

関連実装: `client/src/views/RecordingResults.vue`, `client/src/views/Storages.vue`, `client/src/model/state/storage/StorageState.ts`。

## 2026-09-28

### API 定義不備による全ルート停止と dist 残留を防止

録画プリセット既定値 API の inline apiDoc で `$ref` と `nullable` を同じ schema object に置いていたため、express-openapi の初期化が中断し既存 API まで 404 になった。nullable schema を `allOf` 形式に直し、`api.yml` と `dist` の全ルート初期化・メソッド登録を確かめるテストを追加した。番組開始前リマインダー削除ルートの DELETE export 漏れも初期化テストで検出し修正した。

`build-server` / `build-win` はコンパイル前に `dist` を削除し、別ブランチの古い route が混ざる問題を防ぐ。`npm run compile` は反復用のため削除処理を含めない。リマインダー発火時は番組情報、通知先数、Socket.IO 配信クライアント数を1行で記録する。

関連実装: `src/model/service/api/recording-presets/default.ts`, `src/model/service/api/reminders/{reminderId}.ts`, `test/ita/service-openapi-routes.test.js`, `src/model/operator/reminder/ProgramReminderManageModel.ts`, `src/model/service/socketio/SocketIOManageModel.ts`, `package.json`。

### feature/edcb-parity 全体レビュー指摘の修正

省電力は休止待機中にも条件を再評価し、予約・エンコード・取り込み・EPG 更新などが始まれば待機を解除する。実休止直前も状態と復帰タイマーを確認する。次の通常予約は開始時刻順で1件だけ取得し、録画準備時間は共通の録画タイミング解決関数を使う。

ルール検索はジャンル NULL を安全に除外し、空の除外語条件を生成しない。分単位時刻を JST の SQL 条件へ移し、あいまい語は最長断片で候補を前絞りする。省電力通知に専用タイトルと警告色を設定する。

番組リマインダーの番組 ID・局 ID を bigint にし、refresh をまとめて直列化、番組取得を一括化して発火済み ID を再登録しない。手動予約編集で録画後コマンドを保存し、単局番組表は時間軸を24時間に保ち EPG 終端で追加取得を止める。

関連実装: `src/model/operator/power/PowerManageModel.ts`, `src/model/db/ProgramDB.ts`, `src/db/{entities,migrations}`, `src/model/operator/{reservation,reminder}`, `client/src/model/state/guide/GuideState.ts`, `src/model/notification/NotificationRequest.ts`。

### feature/edcb-parity 本番検証で見つかった検索・スクロール復元の不具合修正

本番 MariaDB で見つかった、あいまい検索の候補絞り込みがひらがなキーワードを落とす問題を修正した。候補 SQL は入力・NFKC 正規化・カタカナ化した断片を検索し、ひらがな・カタカナ・半角カナの候補を残す。キーワードまたは除外キーワードの検索対象列が未選択なら空の SQL 条件を追加しない。録画結果・番組通知・システム設定画面はデータ取得の成功・失敗に関係なく `emitDoneGetData()` を呼び、スクロール位置復元を完了させる。

関連実装: `src/model/db/ProgramDB.ts`, `client/src/views/{RecordingResults,Reminders,SystemSetting}.vue`。

### 自動予約の時刻指定枠と単局番組表の期間を拡張

時刻指定ルールで複数局・複数の曜日/時刻枠を扱えるようにし、既存ルールの複数枠を編集画面へ復元する。枠の時刻・長さは分単位で保持。編集後に通常検索との切り替えも可能にし、切り替え時は選択中でない検索条件を初期化する。時刻指定予約の日付境界と曜日判定は実行サーバのタイムゾーンを使わず JST 固定で計算する。単局番組表に次の8日を追加取得するボタンを追加。

関連実装: `src/util/JstDateUtil.ts`, `src/model/operator/reservation/ReservationManageModel.ts`, `client/src/model/state/search/`, `client/src/components/search/SearchOption.vue`, `client/src/model/state/guide/GuideState.ts`, `client/src/views/Guide.vue`。

### 録画後コマンド Phase H

録画終了時に実行するコマンドを `recordingFinishCommands` へ名前付きで登録し、予約・自動予約ルール・録画プリセットで名前を選択できるようにした。`finishCommandName` が null または未指定なら従来の `recordingFinishCommand` を実行する。設定から名前が削除された場合も既定コマンドへ戻し、warn ログを出す。`/api/config` には選択肢の名前だけを返し、コマンド本文は返さない。

関連実装: `src/model/operator/externalCommand/ExternalCommandManageModel.ts`, `src/db/entities/{Rule,Reserve}.ts`, `src/db/migrations/{sqlite,mysql}/1790572600000-AddFinishCommandName.ts`, `api.yml`, `api.d.ts`。

### チューナー別予約一覧 Phase E

planner が保持する `plannedTunerIndex` を ReserveItem に追加し、`GET /api/tuners` で Mirakurun のチューナー index・名前・種別・使用状態を返す。予約画面にチューナー別タイムラインとスマートフォン向けリストを追加し、割当なし・競合は未割当へまとめる。legacy スケジューラでは利用できない旨を表示する。チューナー別の割当は EPGStation 内部の計画であり、録画時に実際に使うチューナーは Mirakurun が選択する。

予約ごとにチューナーを指定する機能は追加しない。Mirakurun に指定 API がなく、EPGStation 内だけの制約を利用者が実割当と誤認するため。

関連実装: `src/model/api/tuner/`, `src/model/service/api/tuners.ts`, `src/model/api/reserve/ReserveApiModel.ts`, `src/util/TunerTimelineUtil.ts`, `client/src/views/Reserves.vue`, `api.yml`, `api.d.ts`。

### チューナー別予約一覧 Phase E

planner が保持する `plannedTunerIndex` を ReserveItem に追加し、`GET /api/tuners` で Mirakurun のチューナー index・名前・種別・使用状態を返す。予約画面にチューナー別タイムラインとスマートフォン向けリストを追加し、割当なし・競合は未割当へまとめる。legacy スケジューラでは利用できない旨を表示する。チューナー別の割当は EPGStation 内部の計画であり、録画時に実際に使うチューナーは Mirakurun が選択する。

予約ごとにチューナーを指定する機能は追加しない。Mirakurun に指定 API がなく、EPGStation 内だけの制約を利用者が実割当と誤認するため。

関連実装: `src/model/api/tuner/`, `src/model/service/api/tuners.ts`, `src/model/api/reserve/ReserveApiModel.ts`, `src/util/TunerTimelineUtil.ts`, `client/src/views/Reserves.vue`, `api.yml`, `api.d.ts`。

### 録画プリセットとルール複製

録画先、ファイル名形式、エンコード設定、優先度、競合ポリシー、末尾欠け許可、開始・終了マージン、タグを名前付きプリセットとして保存する機能を追加。設定画面から追加・編集・削除・既定指定ができる。ルール・手動予約フォームでは値をコピーして適用し、既存の予約・ルールは後からプリセットを変更しても変化しない。既定プリセットは新規フォームの初期値に使う。`/api/recording-presets` に CRUD API を追加し、SQLite / MySQL の両方に保存する。ルール一覧から複製すると、複製先は無効状態で作成し編集画面を開く。

関連実装: `src/db/entities/RecordingPreset.ts`, `src/db/migrations/{sqlite,mysql}/1790572400000-AddRecordingPreset.ts`, `src/model/{db,api/recordingPreset,service/api/recording-presets}`, `api.yml`, `api.d.ts`, `client/src/components/settings/RecordingPresetManager.vue`, `client/src/components/{search/SearchRuleOption,manualReserve/ManualReserveOption,rules/RuleItemMenu}.vue`。

### 自動予約ルール検索の除外条件・表記ゆれ・時間帯指定を改善

除外キーワードは従来どおり全語一致 (`all`) を既存ルールへ移行し、新規ルールは任意の語で除外する (`any`) 選択肢を既定にした。あいまい検索は既定で無効とし、有効時はかな・カナ、半角・全角、英数字、空白・記号の表記差を正規化する。ジャンル・放送局・時間帯も指定条件を除外できる。時間帯は複数指定と分単位に対応した。

0 時をまたぐ時間帯は翌日の曜日で評価するよう修正した。**既存ルールにも適用され、検索結果が変わる不具合修正**。正規表現・大文字小文字区別が DB で利用できない場合、`GET /api/config` の `ruleSearchCapabilities` を使いルール編集画面に警告を表示する。

あいまい検索は SQL で候補を絞った後に SQLite 結果を JavaScript で正規化して照合する。合成番組 160,000 件のローカル SQLite で 1 ルールを評価し、Entity 読み込み・照合・100 件への上限適用まで 885.72 ms。

関連実装: `src/model/db/ProgramDB.ts`, `src/util/StrUtil.ts`, `src/db/entities/Rule.ts`, `src/db/migrations/{sqlite,mysql}/1790572300000-ImproveRuleSearchOptions.ts`, `src/model/db/RuleDB.ts`, `src/model/api/config/ConfigApiModel.ts`, `api.yml`, `api.d.ts`, `client/src/components/search/SearchOption.vue`。

### 予約・ルールごとの録画マージン

予約とルールに秒単位の開始・終了マージンを追加。0 秒のぴったり録画と 0〜3600 秒を指定でき、未指定/null は全体設定を継承する。ルール予約・手動予約・編集・planner・録画タイマー・解析時刻推定へ反映し、録画時点の実効マージンを `recorded` に保存する。既存行は NULL で追加し、従来の全体設定を維持する。設定画面の既定値表示も張り付き120秒、開始/終了各5秒へ修正。

関連実装: `src/db/entities/{Reserve,Rule,Recorded}.ts`, `src/db/migrations/{sqlite,mysql}/1790572200000-AddReservationMargins.ts`, `src/model/operator/recording/RecordingTimingConfig.ts`, `src/model/operator/reservation/planner/SchedulePlanner.ts`, `api.yml`, `api.d.ts`, `client/src/components/{search/SearchRuleOption,manualReserve/ManualReserveOption}.vue`。

### 録画結果一覧と開始前失敗通知

録画開始前に失敗した予約は録画データが無いため通常の録画一覧に現れず、予約も失敗時に削除されるため、利用者が録り逃しを確認できなかった。`recording_session` に番組名・局名・ルール ID・時刻指定種別を保存し、予約削除後も結果を参照できるようにした。録画結果一覧 `GET /api/recording-results` は結果・期間・ルール ID・番組名で絞り込み、日時降順でページングする。詳細 API は attempt 履歴を返す。新しい「録画結果」画面から一覧、試行履歴、録画詳細へ移動できる。

開始前に再試行上限へ達した場合は `recording.startFailed` 通知を送り、番組名・局名・予定時刻・終了理由・再試行回数を含める。**通知先の `events` を明示している既存設定には新イベントが自動追加されない**ため、受信するには `recording.startFailed` を選択する。外部コマンド環境変数へ `RULEID` / `RESERVEID` を追加し、未取得時は空文字にする。開始前失敗セッションの保持期間は `recording.resultRetentionDays` で変更でき、既定 90 日。

関連実装: `src/db/entities/RecordingSession.ts`, `src/db/migrations/{sqlite,mysql}/1790572100000-AddRecordingResultMetadata.ts`, `src/model/db/RecordingSessionDB.ts`, `src/model/api/recorded/RecordingSessionApiModel.ts`, `src/model/service/api/recording-results.ts`, `src/model/operator/recording/RecordingManageModel.ts`, `src/model/event/EventSetter.ts`, `src/model/operator/externalCommand/ExternalCommandManageModel.ts`, `client/src/views/RecordingResults.vue`。

- **再起動後に時刻指定の手動予約へタイマーが張られない不具合を修正**: 本番で予約42 (ＮＨＫ総合１・大分、10:54:00〜10:59:00) は10:52:00に準備を開始し、上流 lease を再利用して最初の TS を受信した。開始ゲートは10:55の番組区切りに合わせて `previousProgram` 待機となり、10:54:40に `Restart-Service epgstation.exe` を実行。再起動後は予約42のログ・録画要求・Recorded が各0件で、終了後も予約一覧に残った。同時録画中の予約41は再開し `partial` で終了した。原因は `ReservationManageModel.updateAll()` が時刻指定予約を差分から除外し、録画マネージャも差分だけで timer を張っていたこと。これは **main から存在した既存不具合**。起動後に予約 DB 全件を再走査し、`isSkip` / `isOverlap` と終了済み予約を除外、再開済み recorder は `recordingIndex` で重複を避ける。`PREPARING` / `WAITING_BOUNDARY` session と未終了 attempt は `process-restart` / `canceled` で閉じ、同じ予約は新規 session で再準備する。手動予約・番組予約・ルール予約を含める。実装: `RecordingManageModel.setupStartupTimers()`、`src/index.ts` の起動 cleanup 後。UT と ITB を追加。
- **既定設定での録画共有・予約 planner・再開結果を修正**: 本番 Windows の既定設定で同一チャンネルの予約39 (09:46〜09:51) と40 (09:48〜09:53) を重ね、09:48:35にサービスを再起動したところ、録画中・再起動後とも Mirakurun 接続が2本 (session 611/613、再起動後614/615) で lease log は0件だった。`recording.shareUpstreamStream` は `false` の明示時だけ無効とし、`recording: {}` でも共有を有効にする。`reservation: {}` も既定の planner として扱い、切り戻しは `scheduler: legacy` の明示に限定する。手動追加・編集・イベントリレー追加では、連結する予約窓を planner で再計算して `plannedTunerIndex` / `conflictInfo` を保存する。録画開始時に planner の割当が無い・非互換・使用中なら first-fit にフォールバックし、`info` に `planner tuner fallback: reserveId=39, plannedTunerIndex=null, tunerIndex=0` の形式で記録する。録画18596は attempt 1 が0〜328,654,080 byte (`process-restart`)、attempt 2 が328,654,080〜624,526,224 byte (`scheduled-end`) で、受信断1.83秒があったのに `completed` となった。過去 attempt の終了理由と空白を含めて判定し、空白または `process-restart` / `transport-lost` があれば `partial` として元 TS を保持する。
- **再起動後の録画復帰で空白時間・開始通知・チューナー台帳を修正**: 本番 Windows / MySQL / recisdb-proxy-rs で時刻指定予約38 (録画18595、09:12〜09:18) を録画中にサービス再起動した。復帰前 attempt は `endedAt=09:13:32.751`、次 attempt の初データは `09:13:32.806` で、記録上の空白は55msだったが、旧プロセスは09:13:30より前に強制終了しており実際の断は約3秒だった。復帰時に前 attempt の終了時刻をファイル `mtime` (取得できない場合は session の最終 DB 更新時刻) で補い、gap と `TRANSPORT_GAP_CNT` に使う。再開時は prestart / start 外部コマンドと開始通知を送らず、終了時の finish 処理は維持する。起動時に tuner 一覧の取得を最大10秒待ち、失敗後も起動してバックグラウンド再試行を続ける。回帰 ITB は mtime を再開の3秒前に置いた空白時間、重複 prep/start 通知なし、active tuner 台帳への復帰登録を確認する。本番試験の最終ファイルは669,353,696 byte (188 byte境界)、`partial`、attempt 3件で範囲に切れ目なし。F5 として legacy scheduler 特性値 (入力順 `[5,1,2,7,3,4,6]` と競合が残る特性) を復元し、planner の期待値は独立テストへ分けた。
- **共有上流の枝バッファ上限と既定値を変更**: 枝ごとの上限を 1 MiB から 128 MiB (30 秒 × BS4K 相当約 4 MB/s) に拡大。上限超過時はその枝だけ失敗させる動作を維持し、当時の `writableLength` を含む info log を追加。lease 作成/再利用、枝解放、参照数 0 での上流終了も記録する。共有は既定有効、無効化は `recording.shareUpstreamStream: false`。予約 scheduler は `planner` を既定とし、切り戻しは `reservation.scheduler: legacy`。本番並走比較は差分 0 件、既定 priority コーパス比較も legacy と一致し、NW 局の割当を確認。共有既定有効化後の本番再試験は指示役が実施する。

- **録画セッション再設計を本番 Windows / MySQL / recisdb-proxy-rs で実機検証**: 録画18588は attempt 1 が0〜69,523,340 byte (`upstream-eof`)、attempt 2 が69,523,340〜409,816,124 byte (`scheduled-end`)。受信断584 ms、1ファイルで188 byte格子を維持、drop 11件 (つなぎ目の CC 不連続)。つなぎ目前後212,765パケットで同期エラー0、PTS は巻き戻り・リセットなし (映像 +0.467秒 / 音声 +0.725秒)、デコードエラー8件はつなぎ目の一瞬だけ。再接続2回目の録画18589は受信断588 msで、DB に `recordingStatus: partial` / `endReason: scheduled-end` を保存。録画18590の番組途中予約は予定08:06:00に対して08:05:55開始 (`timeSpecifiedMidProgram`、修正前は56秒遅延)。追っかけ再生の m2tsll は録画終了から約1.7秒で停止 (修正前は最大60秒)。NW21予約は `isConflict: false` (修正前は適合 tuner 0本で必ず競合)。手順と開始ゲート制約は [recording-service-stream-design.md](recording-service-stream-design.md) に記録。
- **RecorderModel の session / attempt 永続化と復帰準備を分離**: `RecordingSessionTracker` が session 状態、attempt 作成・終了、close reason 集計、結果判定と telemetry span を担当し、`RecordingResumeCoordinator` が復帰ファイルと attempt 集計を準備する。予約・タイマー・prepRecord / doRecord の段取りは `RecorderModel` に残す。
- **録画セッション再設計のレビュー指摘を修正**: 再接続へ最新予約を渡し、再開通知・transport gap・first-data timeout を一度だけ処理する。共有上流は枝ごとに最大1 MiBを保持し、上限超過した枝だけを失敗させる。録画結果の後片付け、通信失敗理由、planner 比較ログ、末尾追従再生、Operator shutdown、Mirakurun priority、tuner index、migration 名の不整合を修正した。
- **recisdb-proxy の GR チューナーへ NW1〜NW40 予約を割り当て**: Mirakurun 互換 API が県外地上波を `GR` として報告する環境では、NWn の予約種別とチューナー `types` の完全一致がなく、従来の予約割当は 0 本だった。`isTunerCompatibleWithChannelType()` に照合を集約し、完全一致または NWn 予約に対する GR チューナーを適合とする。SchedulePlanner は空の `types` を全種別扱いする従来の補完を保ちながら、GR/NW 予約では GR 明示 tuner を空 `types` より優先する。本番 41 tuner fixture で修正前は NW21 の従来割当 0 本、planner は index 5 (`SPHD`, `types: []`)。修正後は従来割当 28 本 (うち `types: [GR]` は 22 本)、planner は index 0 (`PX-MLT`, `types: [GR, BS, CS]`)。GR / BS / BS4K / SKY の planner 割当先は index 0 / 0 / 5 / 5 で従来どおり。fixture は `test/fixtures/prod-tuners.json`。なお EPGStation は Mirakurun の `channel.type` を NWn へ変換していない。`ChannelDB.createInsertValue()` が `physicalChannel.type` をそのまま保存し、地上波として GR/NW を共通扱いするのは `BroadcastRegion.isRegionalChannelType()` と `BroadcastAffiliation.isAffiliationChannelType()`。
- **OpenTelemetry を opt-in で導入**: `observability.otel.enabled` が true の場合だけ Node SDK を動的 import し、OTLP/HTTP で traces / metrics を送る。Operator と Service は個別に初期化し、`service.name` にプロセス種別を付ける。RecordingSession / attempt、開始ゲート fallback、再接続と gap、SchedulePlanner、チューナー open failure を `Telemetry` wrapper 経由で計測する。ログ出力は log4js のまま。
- **録画セッション再設計 Phase 8 で未定番組の終了時刻を用途別に分離**: `ProgramDuration.resolveProgramEndTimes()` が表示用と録画安全上限に開始 + 3 時間を保ち、Planner 用終了だけ同一チャンネルの次番組開始で切り詰める。Reservation Planner は EPG の次番組を参照し、API の表示と保存済み `endAt` は変更しない。内部列 `reserve.plannedEndAt` は録画中に対象 EIT present が未定のまま計画終了へ近づいた場合だけ30分ずつ延長し、3時間の上限内で重複予約の Planner を再計算する。`reservation.scheduler: planner` のときだけ有効。SQLite / MySQL migration を追加した。
- **録画セッション再設計 Phase 9 で連続録画の上流共有を追加**: `recording.shareUpstreamStream` (既定 false) が有効な場合、同一 channelId の連続予約で Operator 内の `RecordingSourceLeaseManager` が Mirakurun 接続を共有し、各予約へ PassThrough 分岐を渡す。priority / decode 設定が異なる予約と program mode は共有しない。参照数 0 で上流を閉じ、上流障害は全分岐へ同じ理由で伝えて lease 単位で再接続する。
- **予約優先度と競合ポリシー Phase 7 を追加**: Reserve / Rule に priority (1〜5、既定 3) と conflictPolicy を追加し、SQLite / MySQL migration で既存 allowEndLack を STRICT / ALLOW_END_LACK へ移行する。優先度は高い順に並べ、同じ優先度では従来の sortReserve を維持する。Planner は末尾・先頭・部分欠損の許可と下位予約の押し出しを扱い、手動追加 API は押し出した予約 ID と PRIORITY_PREEMPTED を返す。Mirakurun には recPriority / conflictPriority を基準に予約優先度の差分を足し、最小値 -1 で下限を設ける。

- **予約スケジューラ Phase 6 で区間別チューナー割当を追加**: `reservation.scheduler` は `legacy` を既定とし、legacy 運用中も planner との差分を予約 ID・旧新の競合/チューナー値・理由付きで info log へ出す。`planner` は時刻区間ごとに同じチャンネルの予約をまとめ、増加路最大マッチングで多波対応チューナーの割当を行う。`types: []` は全放送種別へ補完し理由を保存する。予約に `conflictInfo` / `plannedTunerIndex` を追加し、API・一覧・詳細に競合内容を表示する。予約差分再計算は時間窓が連鎖する範囲へ拡張。503 開始再試行は開始前/マージン重複中に2秒間隔とする。実 Mirakurun のデバイス選択との一致は未検証。

- **録画セッション再設計 Phase 5 で再起動後の録画復帰を追加**: 起動時に `RECORDING` / `RECONNECTING` セッションを調べ、予約・終了期限・録画ファイルが揃う場合は末尾を 188 byte 境界へ切り詰め、同じ Recorded / VideoFile / DropLogFile へ新しい attempt として追記する。復帰対象は予約差分で Recorder を重複生成しない。復帰できないセッションは `partial / process-restart` として確定し、手動予約を残す。Operator の SIGTERM / SIGINT と更新再起動では sink を flush してから attempt を `process-shutdown` とし、session を再開可能な `RECORDING` で保持する。Windows の node-windows 停止は graceful signal の到達が保証されないためベストエフォート。

- **ワンクリック更新時に録画中の件数を示し、再起動後に続きから録画することを確認する**: `GET /api/update` と `POST /api/update/check` の `UpdateStatus.activeRecordingCount` に、`RECORDING` / `RECONNECTING` セッションの件数を含める。DB 読み取りに失敗した場合は `null` とし、画面では件数を確認できない旨を表示する。`UpdatePanel.vue` は更新確認ダイアログに「録画中の番組は一時中断し、再起動後に続きから録画します」と表示する

- **録画セッション再設計 Phase 2 で終了理由と失敗処理を明確化**: 録画 stream の destroy に `scheduled-end` / `boundary` / `canceled` / `tuner-handoff` などの理由を付け、理由がある正常終了を録画失敗・自動再試行へ流さない。`recFailed` は DB・一時ファイル・drop 情報の後片付けだけを行い、finish を発行しないため、**失敗した録画にはエンコードも finish コマンドも走らなくなった**。thumbnail 作成とタグ付けは failed 側で維持。開始前の service stream 伝送失敗は error 再試行予算へ分類し、**時刻指定予約で TS が来ない場合、諦めるまでの時間は約 3 時間から約 27 分になった** (5 秒 × 3 回 + 60 秒 × 27 回)。予約 ID ごとの retry 回数はメモリで 2 回まで数え、Recorded の件数に依存しない。

- **録画セッション再設計の Phase 0/1 を追加**: Phase 0 として、予約割当 (`createReserves` / `sortReserve` / `Tuner.add` / 手動競合判定 / 差分窓) と録画チューナー選択の現状を特性テスト・JSON fixture で固定し、Mirakurun 録画ストリーム用スタブと RecorderModel ハーネスを追加した。Issue #36 の再接続前 baseline も itb で測る。Phase 1 では、`ReservationManageModel.updateRule()` / `edit()` の例外経路と `EncodeManageModel.push()` / `cancel()` の非同期例外経路で実行ロックが残る問題を `finally` 解放へ変更した。EIT[p/f] の時刻または duration が実際に変わった場合だけ Program の `updateTime` を進め、duration を秒から ms に統一。時刻指定手動予約の `isEventRelay` は false にした。

## 2026-09-27

- **音声 ES 2 本の HLS (in-memory HLS の複数音声レンディション) で副音声へ切り替えられない不具合を直した (Issue #31)**: 報告は「副音声を選んでも変わらない。主音声に切り替えてからもう一度副音声を選ぶと副音声が流れる」というもの。原因は `RecordedHLSStreamingVideo.vue` / `LiveHLSVideo.vue` の音声切替が embedded (レンディション切替) に失敗して「再接続 (ストリームの作り直し)」経路へ落ちたとき、`initVideoSetting()` 側で音声レンディションを選び直していなかったこと。録画側は seek と同じ「既存 dp へ `switchVideo()` するだけ」の分岐 (`reapplyEmbeddedAudioTrack()` を呼んでいたのは初回生成の分岐と `restartStream()` だけ) を通り、ライブ側は `switchLiveAudioTrack()` の再接続フォールバックが `initVideoSetting()` を呼ぶだけで、レンディションの選び直しは画質切替の `onPlaybackReady` からしか呼ばれていなかった。**新しく開いたストリームは主音声のレンディションから必ず始まる** (サーバーは `audioTrack=all` でマスタープレイリストを返し、音声レンディション 0 = 主音声が既定) ため、選び直さない限り選択中の状態 (`currentAudioTrack`) と実際に鳴っている音声が食い違ったままになる。さらに「同じ副音声をもう一度選ぶ」操作は `decideAudioTrackSwitch()` が `current === next` で `noop` 判定するため、食い違ったままだと再選択でも直らず、一度主音声へ切り替えてからでないと副音声に戻れなかった (報告どおりの症状)。**修正 (1回目、不十分だった)**: 最初は `src/util/AudioTrackSwitchDecision.ts` の `needsAudioTrackReapplyAfterReconnect()` をクライアントの `embeddedAudioSwitch` フラグで判定していたが、このフラグは playback-options の非同期取得が間に合わないと未取得 (false) のまま再接続へ落ちることがあり、フラグ判定のままだと「フラグ未取得で再接続 → 実際はサーバーが tsreadex 正規化済みで 2 レンディションを返している → フラグが false だから選び直さない」という同型の食い違いが残ったままだった (指示役のレビューで指摘)。**修正 (2回目、確定)**: 判定をフラグではなく**新しいストリームが実際に持つ音声レンディション数**に変更した。`HlsAudioTrackUtil.waitForAudioRenditionCount()` (新規) が hls.js は `hls.audioTracks.length`、ネイティブ HLS は `video.audioTracks.length` を「一覧が空でなくなるまで」待って読む (`#EXT-X-MEDIA` はマスタープレイリスト解析時にまとめて読まれるため、空でなくなった時点の件数が最終件数と一致し、後から 1→2 に増える競合は無い)。`needsAudioTrackReapplyAfterReconnect(audioRenditionCount, isSecondaryTrackSelected)` は「2 本以上 + 副音声のときだけ true」(1 本 + 副音声は `resolveStreamAudioTrack()` が embeddedAudioSwitch 不明時に明示トラック指定で開くため、その 1 本は副音声そのものであり選び直す先が無い。主音声選択中は何本でも false)。`resolveAppliedAudioTrack()` (選び直しに失敗したら `'main'` へ戻す。要求値のまま保持すると次の同じ副音声選択が `noop` に握りつぶされるため) は変更なし。`RecordedHLSStreamingVideo.vue` の `initVideoSetting()` の `switchVideo()` 分岐 (seek・音声切替の再接続フォールバックが共通で通る) と、`LiveHLSVideo.vue` の `switchLiveAudioTrack()` の再接続フォールバックへ `reapplyEmbeddedAudioTrack()` 呼び出しを追加し、失敗時は `currentAudioTrack` を `'main'` へ戻して音声パネルの選択表示も再構築するようにした。`HlsAudioTrackUtil.switchAudioTrack()` の isApplied 判定 (代入した `hls.audioTrack` / `audioTracks[i].enabled` を読み返してリトライする既存実装) は hls.js 1.6.16 の `AudioTrackController.setAudioTrack()` が `trackId` を同期的に更新する実装であることをソースで確認し、変更不要と判断した。m2tsll (`RecordedStreamingVideo.vue` / `LiveMpegTsVideo.vue`) は主音声・副音声の切替を mpegts.js (tsukumijima フォーク) の worker への `postMessage` (`switchPrimaryAudio()` / `switchSecondaryAudio()`) で行っており、embedded 切替時にストリームを作り直さない (worker のメッセージキューがそのまま処理されるだけで、HLS のような「新しいマニフェスト解析待ち」の競合が無い) ため、同型の不具合は再現しないことを確認した。
- **cmd 省略の配信プロファイルを HW 自動選択へ統一し、起動時のフレーム欠落を抑えた**: ffmpeg `-encoders` の一覧だけでは GPU が無くても HW encoder が available になるため、候補ごと H.264 / HEVC の1フレーム試し変換を追加した。試験は3秒 timeout、QSV は `scale=160:120,format=nv12`、ほかの ffmpeg HW は `yuv420p` を使い、codec ごとに成否を info log に出す。テンプレートから配信 cmd を外し、既存 id / 並び順 (live 16 / recorded TS 10 / encoded 10) を維持して `StreamProfileManageModel` に生成させる。H.264 HW は8bit形式を明示し、VideoToolbox は bitrate / realtime / GOP を渡す。HDR HLG / PQ の H.264 SDR 出力には `%TONEMAP%` を入れ、配信開始時に `SourceAnalyzer` の HDR 情報と `zscale` / `tonemap` 可用性から解決する。録画後エンコード `enc.js.template` と `enc-enhance.js.template` は HW env を使い、HW 失敗時に software で再試行する。`EncoderModel` から `HWENCODER_H264` / `HWENCODER_HEVC` を渡す。実 ffmpeg 9.0.2 では VideoToolbox 両 codec が `-12908 Cannot create compression session` で失敗し software が選ばれた。zscale が無いので runtime tone map は省略される。`jlse.js.template` は pipeline が異なり未変更。
- **4K HEVC Main10 の HW decode を自動検出**: 起動時に libx265 で作った1フレームを各 OS の FFmpeg HW decoder で復号し、成功した方式を高さ2160以上・10bit HEVCの FFmpeg 再エンコードに指定する。生成不可や復号失敗時は software decode。`-hwaccel` のみで既存 filter 対応を保つ。
- **4K 8bit SDR 色変換を primaries / frame transfer 判定へ変更した**: stream の `color_transfer` だけでなく ffprobe の最初の映像 frame を優先し、BT.2020 SDR と HLG は縮小後 `colorspace` で BT.709 へ変換する。HLG は SDR 互換表示を使い tone-map しない。PQ は zscale / tonemap が使える場合だけ tone-map し、未搭載時は互換色域変換と warning にする。色変換後は BT.709 タグを明示し、HEVC Main10 と rigaya 系は画素を変えない。録画後エンコード両テンプレートにも同じ判定を追加した。
- **ライブ HLS / M2TS-LL の `-fflags nobuffer` を外し、HLS の二重 `-re` も除いた**: 前回の手書き libx264 基準 (利用者確認値) は 4K→1080p HLS 1.34x / 419 of 599 frames、M2TS-LL 1.05x / 539 of 599 frames。今回は ffmpeg 9.0.2、実時間 `-re` 入力で比較。4K HLG HEVC 10bit の nobuffer 有りは HLS 349/599 frames・first byte 3.991秒・first moof 4.661秒・1.30x、M2TS-LL 349/599・4.364秒・1.04x。無しは HLS 599/599・2.112秒・2.664秒・1.12x、M2TS-LL 599/599・0.560秒・1.04x。1080i MPEG-2 は有りが HLS 240/300・first byte 1.693秒・first moof 3.045秒、M2TS-LL 288/300・0.937秒、無しが両方300/300、HLS 1.437秒 / 1.613秒、M2TS-LL 0.542秒。4K M2TS-LL は全599 frameを出したが PTS 最大間隔が1回だけ33.333 ms (通常16.684 msの約2倍)、ほかの3条件は通常間隔を超える gap なし。二重律速を避けるため自動生成ライブ HLS の `-re` も外した。4K 実時間 M2TS-LL は veryfast / superfast / ultrafast がいずれも約1.05x、threads=8 も約1.05〜1.06xで差が無かった。別途のバッチ変換は veryfast 2.43x / superfast 2.42x / ultrafast 1.98x、threads=8 の ultrafast は1.47x。速度 preset の動的切替は加えない。

- **初回起動用テンプレートを汎用化し、視聴・エンコードの既定プロファイルを復元した**: Linux/macOS 版の MySQL 接続先にあった環境依存 IP、Windows 版の作者 LAN IP、特定ドライブの FFmpeg パスを除去した。両テンプレートの DB は既定の SQLite。録画後エンコードと配信プロファイルは GPU を前提にしないソフトウェア設定を有効に戻し、HW エンコーダはコメント例のままにした。4K HEVC 10bit 入力に対応する H.264 cmd は 1080p 以下へ縮小し、`yuv420p` を指定、インターレース解除は `%DEINTERLACE%` で素材に応じて解決する。HDR HLG の SDR トーンマッピングは素材判定が要るため自動指定しない。録画 M2TS-LL (`recorded-ts-m2tsll-720p-avc`) の cmd から入力側 ID3 の map (`-map "0:i:0x1ffe?"` と `-c:d copy`) を外した (m2tsll の位置依存固着の原因。字幕は `AribSubtitleTimedMetadataTransform` が出力側で付け直す)。Windows 版だけ同 cmd に `%DEINTERLACE%` が無く 1080i 録画をインターレースのまま配信していたのも揃えた。Mirakurun 接続先は Linux/macOS の Unix socket、Windows の localhost HTTP を有効にし、FFmpeg/FFprobe は PATH 上の実行名を指定した。

## 2026-09-24

- **ログイン認証の既定値を無効 (opt-in) へ戻した**: `auth.enabled` 未指定を有効扱い (opt-out) にしていたため、`auth` を書いていない既存の config.yml でもアップグレードだけで認証が有効になっていた。`allowAnonymous` (既定 許可) でも未認証で通るのは `GET` / `HEAD` / `OPTIONS` だけなので、**Cookie を送れない外部クライアント (Android TV アプリ等) では `PUT /api/streams/{streamId}/keep` が 401 になり HLS 配信が 15 秒で停止し、予約・ルールの追加 / 更新 / 削除も 401 になる**。`AuthModel.isEnabled()` を `auth.enabled === true` のときだけ有効とするよう変更し、config テンプレート・conf-manual・UT の記述を揃えた。認証を使う場合は config.yml に `auth.enabled: true` を明示する。
- **音声 ES が 2 本ある録画で副音声へ切り替えられないのを直した (Issue #31)**: 放送の副音声 ES は番組の途中から現れることがあり (実測: `multi_baseball.ts` は主音声の 20,183,492 byte あと = PID `0x111`)、パイプ入力の ffmpeg は **probe が終わった時点の PMT で map を確定する**。既定の `-analyzeduration 500000 -probesize 5000000` では 2 本目の音声 ES が「入力に存在しない」扱いになり、`-map "0:a:1?"` は optional なので**黙って無視され主音声だけが配信される**。実測 (同じ TS をパイプ入力): probesize 5MB → 出力音声 1 本 (`Fmp4Packager` の `role=single`、単一プレイリスト)、probesize 25MB / 50MB → 2 本 (`role=video` / `audio0` / `audio1`、複数レンディションのマスタープレイリスト)。`AudioTrackUtil.ensureMultiAudioProbe()` が副音声の map (`0:a:1`) を含む cmd の `-probesize` / `-analyzeduration` を下限 (50MB / 30 秒) まで引き上げる。probe は必要なストリームが揃った時点で終わるため、2 本目が早く現れる素材では読み込み量は増えない (実測の所要時間差 0.3s → 0.33s)。適用は録画配信で `audioStreamCount >= 2` かつ tsreadex 未経由のときだけ (tsreadex 経由は先頭から 2 本に正規化済み、ライブは実時間供給なので probe を広げると初期遅延になる)。修正後、Chromium (hls.js) と WebKit のいずれも「主音声 → 副音声 → 主音声 → 副音声」の各操作 1 回で音声レンディションの取得が切り替わることを確認した (audio1 92 / audio0 126 / audio1 153 セグメント)。
- **HLS の音声レンディション切替を「設定しただけ」で成功扱いにしないようにした**: `HlsAudioTrackUtil.switchAudioTrack()` は `hls.audioTrack = index` / `audioTracks[i].enabled` を代入して即 true を返していた。hls.js はマスタープレイリストの解析途中やレベル切替直後に `audioTracks` を組み直すため代入が既定トラックへ戻されることがあり、その場合でも呼び出し側は成功と見なして再接続方式へ落ちない (利用者報告「1 度で切り替わらないことがあり、もう一度切り替え直すと切り替わる」に対応)。選択後に読み返して確認し、反映されていなければ 200ms 間隔で最大 5 回やり直す。それでも駄目なら false を返して従来の再接続方式へ落ちる。ネイティブ HLS (Safari) 側は**選びたいトラックを先に `enabled = true`** にする (先に全部を無効化すると一瞬どれも有効でない状態ができる。AudioTrackList は排他なので有効化すれば他は自動で無効になる)。
- **Docker などのラッパー経由で AmatsukazeAddTask を起動できるようにした**: `amatsukaze.addTaskLauncher` にコマンドと引数の配列を指定すると、その後ろへ必要に応じて `monoPath`、コンテナ内の `addTaskPath`、AddTask の引数を渡す。未指定・空配列では従来どおり `addTaskPath` を直接起動する。Docker 利用時は `pathMappings.remote` にコンテナ内パスを指定し、AmatsukazeServer の TCP ポートも公開する。コマンド生成を `AmatsukazeCommandUtil.ts` へ切り出して UT で固定した。

## 2026-09-18

- **オフライン original-hevc の元 TS 保存を macOS Safari だけにし、Android / PC の Chrome なども fMP4 保存にした**: 利用者報告「Android でオフライン再生がバグる」。Pixel 7 エミュレーションの Chromium 145 で videoFileId 23023 を元 TS 保存して再生すると、`PipelineStatus::PIPELINE_ERROR_DECODE: Failed to send audio packet for decoding` で video が error → pause になり、0:00 / 10:00 / 20:00 から再生して 3.8 / 39.0 / 23.6 秒で必ず停止した。原因は放送音声に混じる壊れた AAC フレーム (ヘッダは正しいので ADTS 偽同期対策では弾けない)。macOS Safari の MSE は同じデータで止まらない。サーバで AAC を再エンコードする fMP4 保存は Chromium で各 3 分再生してエラー 0 だった。`resolveOfflineSaveFormat(profile, canSaveOriginalHevcTs)` の第2引数を macOS Safari 判定 (`UaUtil.isMacOSSafari()`) に変え、それ以外は `format=fmp4` で保存する。fMP4 保存ではデータ放送をオフライン表示できない。original-mpeg2 は従来どおり元 TS。
- **オフライン元 TS 再生でシーク後に再生が再開しないことがあるのを直した**: 範囲外シーク・音声切替で mpegts.js を作り直した直後に `play()` すると、新しいソースの読み込み開始に割り込まれて中断され、DPlayer の `play()` 失敗時処理で停止状態が残った (Chromium の記録で `pause()` 呼び出しの無い停止を確認)。`OfflineHevcVideo.resumeAfterReload()` で `canplay` / `loadeddata` (最大 10 秒) を待ってから `play()` し、400ms 後にまだ停止していれば最大 3 回再試行する。
- iPad の fMP4 保存 (2b45ad2d) でシークバーを合成タッチで 20 回タップ → 20 回とも狙った位置で再生継続を確認した。

## 2026-09-17

- **iOS / iPadOS のオフライン original-hevc を映像無変換 fMP4 + ネイティブ HLS で保存するようにした**: iPadOS 26.6.2 / iPad Pro 11 (M2) Safari では、videoFileId 23023 の tsreplace HEVC Main10 / 1440x1080 の元 TS を mpegts.js (MSE) で再生すると、60fps 区間 0〜4秒で40秒間に再生位置4.55秒・表示44回・1.5秒級の途切れ多数、49〜56秒と93〜95秒でも停止が発生した。60秒からの24fps区間は1秒24回で滑らか、Mac Safari 26.6.2 は全区間正常だった。同じ録画のオンライン HLS > オリジナル (映像 copy + fMP4) は iPad で20秒484回・飛ばし1と滑らかだったため、iOS / iPadOS の保存だけ `format=fmp4` へ切り替える。サーバは既存の `StreamApiModel.getRecordedVideoConfig('hls', option, true)` → `createOriginalHevcHlsCommand()` → `RecordedStreamBaseModel.startOfflineFmp4Packaging()` → `OfflineFmp4RecordStream` を使い、映像 `-c:v copy`・`-tag:v hvc1`、音声 AAC 再エンコード、複数音声レンディション、字幕 `emsg` をオンライン HLS と同じ経路で保存する。Mac / PC の `format` 省略時は従来の元 TS Range 保存を維持し、`format=fmp4` は `original-hevc` だけ、`original-mpeg2` は拒否する。実機での修正後 iPad 保存・再生は未検証。
- **オフライン元 TS の Range 無し応答が保存ファイル全体を先読みする問題を修正した**: Service Worker の `readOfflineOriginal()` を `ReadableStream.start()` の全量 enqueue から `pull()` 方式へ変更し、読み手の要求ごとに保存チャンクを1つずつ読むようにした。16MiB の保存チャンクは2MiB以下へ分割して返し、`cancel()` 後の読み出しと enqueue を止める。Range 付きの206/416、`createOfflineRangePlan()` の契約は変更しない。修正前は12チャンク・192MBの Range 無し要求が2回の readで150ms以内に全量到達した。修正後は読み手の消費に合わせて最大2MiBずつ返す。単体テストは `test/ut/service-worker-util.test.js`。
- **オフライン元 TS のシークバーが先読み範囲の長さを表示する問題を修正した**: `OfflineHevcVideo` / `OfflineMpeg2Video` の `getDuration()` は、MSE の `video.duration` ではなく保存レコードの `durationSeconds` (正数) を優先する。保存長が無い旧レコードだけ従来どおり再生要素の長さへ戻す。VirtualTimeline、チャプター、再生位置保存はこの全体長を使う。
- **オフライン original-hevc の音声トラック切替に対応した**: 保存時に `GET /api/videos/{videoFileId}/audio-tracks` の結果を `OfflineVideoRecord.audioTracks` へスナップショットし、取得失敗時も動画保存を継続する。再生時は独立音声 ES を mpegts.js の `switchPrimaryAudio()` / `switchSecondaryAudio()` で同一 TS 内切替し、デュアルモノラルは既存の Web Audio 経路を使う。旧レコードや一覧取得失敗は主音声・副音声の2択へ戻す。original-mpeg2 の音声切替は今回対象外。
    - **T3 修正**: mpegts.js の音声切替は `preferred_secondary_audio` の変更だけで、既に append 済みの音声を差し替えない。実測 (Mac Safari 26.6.2、videoFileId 23023) は修正前にクリック後の音声 append 0 回、追加済み全サンプルが PID `0x112` (主音声、`0x113` は0件) だった。独立 ES の切替後は DPlayer の `switchVideo()` に現在位置・再生速度を復元させ、旧 mpegts.js の破棄と新個体の生成を DPlayer に任せ、選択音声を新個体へ再適用する。再生中は再開し、一時停止中は停止を維持する。デュアルモノラルの Web Audio 経路は読み直さない。
- **T3b 差し戻し修正**: オフライン original-hevc の `pluginOptions.mpegts.mediaDataSource` に `videoSrc` を明示し、DPlayer の `switchVideo()` 再入初期化でも mpegts.js の URL が空にならないようにした。同じ video 要素の切替は DPlayer の `destroyMediaBackend()` 経由で旧 backend を URL 設定前に1回だけ破棄する。新個体は `load()` 前に `switchPrimaryAudio()` / `switchSecondaryAudio()` を登録し、PMT 解析前の音声選択を保証する。切替後は VirtualTimeline の位置を `video.currentTime` へ復元する。初期化または復元に失敗した場合は理由を snackbar に出し、選択表示を戻して元の URL・位置・速度・音声で再生を再生成する。
- **T4 修正**: tsukumijima mpegts.js の TS VOD はキーフレーム index (`hasKeyframesIndex`) が無いため、先読み範囲外の `seek()` が何もしない。実測 (Mac Safari 26.6.2、videoFileId 23023、1GB / 1840秒) は `currentTime=900` で buffered が `0.4-184.2` から空になり、`readyState=1`、append 0回のまま15秒以上固着した。音声2の切替でも同じ状態になった。Service Worker に `original.ts?offset=<bytes>` を追加し、offset 後を独立ファイルとして扱う `Content-Length` / `Content-Range` / 206 / 416 を返す。保存チャンクの参照は絶対位置、Range の値は offset 後の論理位置に分離し、T1 の `pull()` と最大2MiB分割は維持する。`OfflineHevcVideo` は `floor(position * fileSize / duration / 188) * 188` の offset URL で、先読み範囲外シーク・初回 `playPosition` 復元・独立音声切替時に同じ video 要素の mpegts.js 個体を再生成する。先読み範囲内は通常 seek とし、`basePlayPosition + currentTime` で VirtualTimeline、チャプター、実況、データ放送、視聴位置保存を扱う。再生中は再開、一時停止中は停止を維持する。作り直しは RecordedStreamingVideo と同じく、`switchVideo()` の前に `destroyMpegtsBeforeVideoReuse()` で DPlayer に旧 backend を1回だけ破棄させる (DPlayer 1.33.1 の `switchVideo()` は `video.src` を設定した後の `initMSE()` で旧 backend を破棄し、その `detachMediaElement` が `src` を消すため、先に破棄しないと新しい mpegts.js が `playback URL is empty` で初期化をスキップして再生が止まる)。音声の選択は `switchSecondaryAudio()` では間に合わない: Worker 版 transmuxer は TSDemuxer が未生成だと指定を捨て、TSDemuxer は最初のデータを受け取った処理の中で生成と最初の PMT 解析を同時に行う (実測: 切替後に append された音声は全て PID 0x112)。そこで `client/mpegtsAdtsPatch.js` の `patchMpegtsSecondaryAudioPreference()` で TSDemuxer が生成時に `config.preferSecondaryAudio` を読むよう dist を置換し、作り直し前に mpegts.js の config へ設定する。`deferLoadAfterSourceOpen=false` も併用する。実測 (Mac Safari 26.6.2、実アプリ build、videoFileId 23023): `playPosition` 0 / 60 / 300 / 600 / 900 / 1200 / 1500 秒 (URL 直開き 8 回 + オフライン一覧の再生ボタン経由 1 回) のすべてで保存位置から再生が始まり 20 秒以上停止なし。28.5 秒で「音声 2」→ 切替後の append 13 回は PID 0x113 が 97 / PID 0x112 が 1 (修正前: 0x113 が 0)、続けて「主音声」→ 15 回は PID 0x112 が 119 / 0x113 が 0。切替をまたいで表示位置は 00:28 → 00:30 → 00:44 と連続。単体テストは `service-worker-util.test.js`、`offline-playback-util.test.js`、`mpegts-lifecycle-util.test.js`、`mpegts-adts-patch.test.js` に追加した。VirtualTimeline 経由 (シークバー操作) の範囲外シークは自動操作で UI を操作できず未検証 (`video.currentTime` の直接書き換えは VirtualTimeline を通らないため対象外)。iPad 実機は未検証。
- **録画詳細などのオフライン保存中表示を `保存中 123MB / 1.0GB` 形式にした**: 保存済みサイズと見積りサイズを同じ表示で確認できるようにした。
- **DPlayer の設定メニューに「動画の統計情報」を追加した**: 右クリック・i キーの無い iPad でも設定メニューから統計情報を開けるようにした。

## 2026-09-16

- **壊れた AAC を含む tsreplace HEVC 録画が Safari で8秒付近から decode error になる問題を修正した**: 本番 videoFileId 34391 (HEVC Main10 1440x1080、AAC LC 48kHz stereo、PID `0x110`) を実 Safari 26.6.2 で再生すると、8.1秒で `SourceBuffer Error`、`MediaMSEError code 11`、`video.error=3` になっていた。音声 ES 7718 frames を解析し、444 byte の非同期データと `0xFFF` 偽ヘッダを確認した。mpegts.js の `AACADTSParser.findNextSyncwordOffset()` が12bit同期語だけでフレーム先頭と判定し、偽ヘッダを音声設定変更として扱って音声 init segment を4〜5回出し直していた。`client/mpegtsAdtsPatch.js` の純粋関数を `client/vite.config.ts` の build transform と dev optimizeDeps の esbuild plugin から適用し、layer、sampling frequency index、frame length、次フレームヘッダを検証するようにした。依存更新で置換元が0または複数の場合は build を失敗させる。置換後は実 Safari で60秒、1400 frames、dropped 0、errorなし、音声 init 1回、buffered 219.5秒を確認した。Chromium とオフライン保存経路にも同じ bundle 修正を適用する。回帰テストは `test/ut/mpegts-adts-patch.test.js`。
- **Safari / iPad のオフライン保存で 10bit HEVC の Original を候補から外していた問題を修正した**: オフライン保存の `original-hevc` は Cache Storage と Service Worker の Range VOD を使うため、`OfflineVideoDownloadDialog.vue` は素材のビット深度ではなく mpegts.js の HEVC transmux 能力だけで候補を判定するようにした。オンライン録画再生 (`RecordedStreamingVideo.vue`) の WebKit + 10bit は従来どおり HLS へ退避する。実測 (本番 videoFileId 34400、HEVC Main 10 / 1440x1080): 修正前は実 Safari 26.6.2 の候補が「1080p 高画質 / 720p / データ節約」の3件で、Chromium は「オリジナル (HEVC・無変換)」を含む4件だった。修正後は Safari でも4件。保存済み形式を実 Safari 26.6.2 で20秒再生し、`currentTime=19.75`、571 frames、dropped 0、輝度変化ありを確認した
- **オフライン保存した tsreplace HEVC 録画の黒画面を修正した**: オフラインの `original-hevc` は mpegts.js の初回要求に Range ヘッダーが付かないことがあり、Service Worker の `request.headers.get('Range')` が返す `null` を全体要求として扱えていなかった。その結果、保存チャンクから応答を組み立てる前に `416 Content-Range: bytes */16777216` を返し、mpegts.js が `HttpStatusCodeInvalid 416` で停止して `readyState=0` になっていた。`resolveOfflineByteRange()` で `null` と空白だけの値を Range 無し = 全体 (`200`, `Content-Range` 無し) として扱う。実測 (Playwright WebKit iPad Mini エミュレート / Chromium): Range 無しの fetch・XHR・mpegts.js 要求は修正前すべて `416`、`Range: bytes=0-187` は `206` / 188 byte。修正後は Range 無しを `200` / 全体 16,777,216 byte として計画できる。なお、WebKit で 10bit HEVC がコマ送りになる問題と、オフライン保存の黒画面は別原因。10bit を候補から外す制限はオンライン再生だけに適用する。

- **WebKit では 10bit HEVC の無変換再生を選べないようにした**: iPad で tsreplace の HEVC 録画を「オリジナル (無変換)」で再生するとコマ送りになり、オフライン保存した同じ録画は黒画面のままになっていた。原因は WebKit (iOS / iPadOS / macOS Safari) が **10bit (Main 10) の HEVC を MSE 経由で実時間デコードできない**こと。`MediaSource.isTypeSupported()` も `video.canPlayType()` も「対応」と答えるため、従来の能力判定では弾けていなかった。判定を `src/util/OriginalHevcClientSupport.ts` の純粋関数へ切り出し、素材が 10bit かつ WebKit のときだけ無変換再生の候補から外して HLS (ffmpeg で 8bit へ変換) へ回す。ネイティブ HLS 経由の 10bit (4K HDR 等) は WebKit でも再生できるため、落とすのは MSE へ直接流す無変換 HEVC だけに限定した。オフライン保存ダイアログも同じ判定を使い、再生できない形式を保存できないようにした。保存済みデータの再生に失敗した場合は黒画面のままにせず理由を snackbar へ出す。実測: 対象録画は HEVC Main 10 / 1440x1080 / 29.97fps で、PC の Chrome で fMP4 へ remux して直接再生すると描画間隔 0.033s が 89 回中 78 回・平均 30.5fps と正常だった (素材・配信・mpegts.js は健全)。iPad では同じ録画の HLS 再生が滑らかで、無変換再生だけがコマ送りになる。

- **9053c89c の説明を補正した**: オフライン保存の黒画面は 10bit デコード不可ではなく、Range 無し要求を Service Worker が `416` にしていた別原因。

- **DPlayer の画質メニューを開いた瞬間に高さを取り直すようにした**: 高さの計算は一覧を作った時点 (`setPlaybackProfiles()`) とプレイヤーのリサイズ時にしか走っておらず、メニューを開いたときの実際の位置・項目数に合っていない高さのまま開いていた。`.dplayer-setting-box` の `dplayer-setting-box-quality` クラスの出入りを `MutationObserver` で見て、開いた直後とレイアウト確定後 (`requestAnimationFrame`) に計算し直す。あわせて上限の求め方を「プレイヤー高 - 余白」から「パネル下端の実座標からビューポート上端まで」へ変え、全項目が収まる場合は必要な高さ以上に広げないようにした。実測 (項目 10 件 / 必要高 354px): 1280x420 はパネル高 284px → 335px でクリックできない項目が 2 件 → 0 件、393x660 は 145px → 192px でクリックできない項目が 7 件 → 5 件、1400x900 は 354px のままでクリック不可 0 件を維持した。393x660 で残る 5 件はプレイヤー高 217px に 354px を収められないための制約で、パネル内のスクロールで辿れる。

- **テンプレートの録画 HLS を in-memory (fMP4) 方式へ揃えた**: `config.yml.template` / `config-win.yml.template` の録画用 HLS 6 件 (`recorded-ts-hls-1080p/720p/480p-avc`、`recorded-encoded-hls-1080p/720p/480p-avc`) が `-map 0` + `%streamFileDir%` のディスク方式のままで、音声 ES を選べず副音声へ切り替えられなかった。ライブ HLS と同じ in-memory 方式 (`%AUDIOMAP%` + `-movflags empty_moov+default_base_moof+frag_keyframe -f mp4 pipe:1`) に統一し、ARIB 字幕 (emsg) と音声レンディション切替を両立させた。デインターレースは `%DEINTERLACE%` プレースホルダへ寄せ、素材に応じて配信開始時に解決する。実測: 新 cmd の出力は映像 1 + 音声 2 の fMP4 になり、`Fmp4Packager` が video / audio0 / audio1 の 3 レンディションへ分解できることを確認した。

- **ディスク方式 HLS が音声切替に対応しないことを両テンプレートへ明記した**: `config.yml.template` / `config-win.yml.template` の録画 TS 用 HLS プロファイル 3 件は `-map 0` で全 ES を通すため、音声 ES が 2 本ある二か国語でもプレイヤーは 1 本目 (主音声) を鳴らす。`-map 0` を外して音声 ES を選べば副音声は選べるようになるが、ARIB 字幕の ES が落ちる (実測: `-map "0:s?" -c:s copy` を付けても arib_caption は mpegts 出力へ copy されず、出力 PID から消える)。字幕と音声切替のどちらを取るかの選択になるため cmd は変更せず、音声切替が必要なら in-memory HLS を使うよう注意書きを足した。

- **Issue #31 の音声 map 順序を配信 container 別に修正した**: in-memory HLS と、tsreadex 済みまたは実音声 ES が 2 本以上の m2tsll は主音声を先に map してクライアント側切替の audio0/audio1 と一致させる。MP4 / WebM / M2TS / embedded 切替不可の m2tsll は `sub` の選択 ES を先に map し、ブラウザが 1 本目を再生しても副音声になる。音声 ES 1 本・数不明は従来どおり `-dual_mono_mode sub`。m2tsll の `embeddedAudioSwitch` も tsreadex 必須から実音声 ES 数判定へ広げた。`test/ut/audio-track-util.test.js` と `test/ut/playback-api-model.test.js` で map 順序と判定を固定した。

- **tsreplace HEVC の元 TS をオフライン保存し、通信なしでデータ放送を表示できるようにした**: オフライン保存の direct 元 TS プロファイルを `original-mpeg2` / `original-hevc` に拡張し、どちらも `/api/videos/{videoFileId}/original` の Range チャンクを `original.ts` として保存する。保存済み元 TS の視聴は MPEG-2 では従来の `mpeg2toh264`、HEVC では mpegts.js の VOD とし、HLS は従来どおり対象外とする。`DataBroadcastingManager` はオフライン元 TS の場合だけ `web-bml/worker` の `decodeTS` へローカル Service Worker URL の Range チャンクを投入し、WebSocket / socket.io へ接続しない。`startAt` がある場合の BML 時計は `videoFile.startAt + 再生位置` に固定し、無い場合は推測値を送らない。既存の `original-mpeg2` と kind 省略レコード、Service Worker の Range / app cache / 保存 cache 削除契約は維持する。実機での通信遮断下の BML 操作は未検証。
- **オフライン視聴画面の機能をオンライン録画視聴へ近づけた**: オフライン保存時に `GET /api/videos/{videoFileId}/chapters` を取得して保存レコードへ格納し、旧レコードは空配列として互換扱いする。再生時は DPlayer 生成前にチャプターを設定し、保存動画全体の長さを分母にする `VirtualTimeline` でマーカーとチャプター送りを有効化した。スクリーンショット、キーボードショートカット、音声切替、再生位置の端末内保存・復元、保存済み実況コメントは従来経路を維持する。SNS 投稿パネルは回線接続時だけ表示し、回線断ではタブを除去する。データ放送は HLS fMP4 では対象外、元 TS の MPEG-2 / HEVC は保存済み TS の `decodeTS` 経路を使う。Next Up と画質切替は未保存の録画一覧または複数保存プロファイルを必要とするためオフライン画面には追加していない。`normalizeOfflineChapters()` と `createOfflineDataBroadcastingInfo()` の単体テストを追加した。実ブラウザでのデータ放送・SNS操作は未検証。

- **オフライン保存した tsreplace HEVC 録画で副音声レンディションが作られない問題を修正した**: 本編の途中だけにコメンタリー ES がある録画は、オフライン保存が先頭から ffmpeg を起動するため入力開始時の音声 map が1本に縮退し、後から現れる ES の fMP4 trak が増えなかった。オフライン保存の encoded `original-hevc` で実 probe が `multi` / `dual-mono` の場合だけ、`%TSREADEX% -x 18 -n -1 -a 13 -b 7 -c 5 -u 5 %INPUT% | %FFMPEG% ... -i pipe:0` としてファイル全体を tsreadex へ通し、先頭から主音声・副音声の2 ESを作る。単一音声は `-b 7` による複製音声を防ぐため従来の file 入力を維持する。オンライン HLS、m2tsll、Original 直接配信、MPEG-2、ライブ配信は変更しない。空白・括弧・全角記号を含む `%INPUT%` は `ProcessUtil.replaceShellPlaceholder()` で引用する。保存済みの単一音声 master は再生成できないため、副音声を使うには保存し直す必要がある。

- **オーディオコメンタリー・二か国語の録画で副音声へ切り替えられない問題を修正した**: 2 本目の音声 ES の実在確認 (`probeSecondAudioStreamPresent()`) が「先頭・中央・末尾すべてでデコードできること」を条件にしていたため、本編だけに 2 本目があり冒頭や末尾 (CM・予告) では 1 本へ戻る録画がすべて「音声 1 本」と判定され、`embeddedAudioSwitch` が false のまま副音声の切替 UI が出なかった。実測 (videoFile 23023「最強の王様、二度目の人生は何をする？＜オーディオコメンタリー版＞ #11」、duration 1840.5 秒、probe 位置 0 / 918.77 / 1837.54): 2 本目のデコード結果は 0 byte / 580096 byte / 0 byte で、従来の判定は `multi` → `single` へ落ちていた。判定を「いずれかの位置でデコードできれば 2 本目あり」へ変更し、同じファイルで `multi` を維持することを実測で確認した。2 本目の map は元から optional (`-map 0:a:1?`) なので、ES が無い区間から再生を始めても ffmpeg は出力を開ける。オンライン視聴は `GET /api/videos/{videoFileId}/audio-tracks` を直接見る別経路のため元から切り替えられており、症状はオフライン保存動画にだけ出ていた。テスト用にデコード処理を差し替えられるよう `probeSecondAudioStreamPresent()` の末尾へ optional な decode 引数を追加した。**修正前に保存したオフライン動画は古い master (音声レンディション 1 本) のままなので、副音声を使うには保存し直す必要がある。**

- **tsreplace HEVC の Original をサーバー無変換の MPEG-TS 直接配信へ変更した**: `SourceAnalyzer.transport=mpegts` かつ映像 codec が HEVC の録画を `/api/videos/{videoFileId}/original` の Range 応答へ追加し、対応端末では固定 SHA の tsukumijima mpegts.js fork (`bf4e49d0ff004cf7546237393a62c66e4b926dca`) で MSE/MMS 再生する。fork の `TsDemuxer` に HEVC NAL / `HEVCDecoderConfigurationRecord`、`features.js` に `mseH265Playback`、`transmuxer.js` に音声切替 API があることを根拠に採用した。MSE/MMS 非対応端末は従来の original-hevc HLS remux へ fallback する。独立音声 ES 2本は mpegts.js の primary/secondary 切替、デュアルモノラル1本は Web Audio API の左右振り分けを使う。`test/ut/original-hevc.test.js`、`test/ut/video-metadata-api.test.js`、`test/ut/playback-profile-select-util.test.js` などで判定と選択を固定した。実機の再生・プロセス不在・両音声構成は未検証。

## 2026-09-15

- **録画の配信選択ダイアログで Original が表示されない問題を修正した**: MPEG-2 側は `original-mpeg2` の `modes.original=0` が返る経路でも、録画の方式追加がその応答を正しく使えることを固定した。HEVC 側は `original-hevc` が従来 `modes.hls=0` だけで `modes.original` を持たず、`container=original` の再取得でも候補から除外されていたため、両 Original profile に `modes.original=0` を付けた。MPEG-2 は `/api/videos/{videoFileId}/original`、HEVC は `hls + profile=original-hevc` へ選択結果を正規化し、tsreplace の fMP4 / `hvc1` 経路を維持する。mode 番号からの profile 逆引きは行わず、録画詳細・視聴履歴・DPlayer の方式切替で同じ純粋関数を使う。端末能力・素材判定により候補にならない録画は従来どおり表示しない。

- **tsreplace の encoded HEVC Original で音声 ES が1本になる問題を修正した**: `StreamApiModel` が encoded 入力へ tsreadex を挟まないため、従来の `%AUDIOMAP%` は `audioTrack=all` でも主音声 ES 1本へ縮退していた。`VideoUtil.getAudioTracks()` の既存一覧を使い、同じ ES の dual-mono 2件は `asplit + pan`、独立 ES 2本は `-map 0:v:0 -map 0:a:0 -map 0:a:1` として音声を AAC 再エンコードする。判定不能・単一音声は従来どおり1本。`Fmp4Packager` が `video` / `audio0` / `audio1` へ分解できるため、オンライン HLS と Offline の master に `#EXT-X-MEDIA` / `CODECS` が入り、`embeddedAudioSwitch.hls` は original-hevc で有効になる。filter_complex の枝へ `%AUDIOFILTER%` / `-af` を重ねず、pan 内の `|` はシェルパイプと誤判定しない。`hevc-dual-audio` ハーネスで本番 Offline 先頭を検査できる。

- **EPG のデュアルモノラル誤判定で通常ステレオを分割する問題を差し戻した**: 録画の `audio-tracks` は AAC 1 ES / 2ch や EPG の componentType 0x02 を根拠にせず、`ffmpeg -dual_mono_mode main/sub` の各3秒デコード結果を冒頭・中央・末尾で比較する。各 probe 窓で平均絶対差が閾値を超えた場合だけ `isDualMono=true` とし、通常ステレオ、失敗、timeout、判定窓で構成変化を検出した録画は音声1本を保つ。判定窓の外の構成変化は保証しない。ファイルパス単位で判定をキャッシュし、`original-hevc` の `embeddedAudioSwitch.hls` も実AACで複数音声と判定できた場合だけ有効にする。実測: 本番 videoFile 34331 の主/sub PCM差は0.0、左右差は-34.9dBで、EPG上は副音声でも分割しない。

- **オフライン保存動画でもニコニコ実況を表示できるようにした**: 保存開始時に録画ファイル先頭の実時刻 (`videoFile.startAt`) を基準とする実況チャンネル・取得範囲を解決し、IndexedDB の保存レコードへ保持する。旧形式など実況情報の無いレコードは、オンラインかつ EPGStation サーバへ届く場合だけ再生開始時に解決して書き戻す。オフライン視聴画面は実況情報があると「コメント」タブを追加し、通常録画視聴と同じ `RecordedJikkyoSync` の時刻計算で弾幕と一覧を同期する。過去ログ API の失敗は再生を止めず、コメントタブに状態だけ表示し、`online` 復帰時に未取得範囲を再試行する。Service Worker は外部の過去ログ API を横取り・キャッシュしない。実ブラウザ / iOS Safari は未検証。

## 2026-09-14

- **iPhone の tsreplace HEVC Original とオフライン音声切替を修正した**: HEVC Main10 の端末判定が HDR/HLG の `mediaCapabilities` と MSE (`media-source`) に依存していたため、10bit SDR を再生できる iPhone でも `original-hevc` が候補から消えていた。native HLS の端末は `file` と `canPlayType('video/mp4; codecs="hvc1..."')` を使い、MSE 端末は従来どおり `media-source` を使うよう判定を分離し、能力キャッシュを v3 へ更新した。設定 > 再生に `hevc` / `hevcMain10` / `hdr` / `mpeg2toh264` の判定 JSON と再判定ボタンを追加した。オフライン保存自体は既に `audio0` / `audio1`、`#EXT-X-MEDIA`、`CODECS` を保存していたが、オフライン視聴画面が保存 master を読まず音声 UI へ接続していなかった。ローカル master の音声 rendition を一覧化し、DPlayer の既存音声メニューから hls.js / native HLS のトラックを切り替えるようにした。既存の単一音声保存データは副音声を復元できないため再保存が必要。実ブラウザーは未検証。

- **オフライン保存画面を一覧 → 番組情報 → 視聴画面へ分離した**: `#/offline-videos` は保存済み動画の一覧だけを表示し、行から `#/offline-videos/:key` の保存スナップショット詳細、再生ボタンから `#/offline-videos/:key/watch` の通常視聴レイアウトへ遷移する。一覧へ `VideoContainer` を置かず、保存済み録画の再生ボタンを無効化しない。videoFileId + generationId の一意キーで画質違いの複数保存を保持し、録画詳細・録画一覧からも保存データ視聴へ直接遷移する。視聴画面は番組情報タブだけを表示し、`/api/recorded/**`・`/api/streams/**`・`/streamfiles/**`・視聴履歴 API を呼ばず、再生位置を端末内へ保存・復元する。保存完了 snackbar に一覧導線を追加。実ブラウザ / iOS Safari は未検証。

- **オフライン保存の MPEG-2 Original、番組情報、回線断表示、録画一覧再生を対応した**: MPEG-2 TS は元ファイルを188 byte境界・最大16MiBのチャンクへ分割して Cache Storage へ逐次保存し、Service Worker が `/local/offline/.../original.ts` の Range をチャンクから組み立てて206/416で返す。保存前は元TSのサイズで `navigator.storage.estimate()` を確認し、端末の `mpeg2toh264` 対応時だけ選択肢を出す。番組情報スナップショットと局ロゴを保存し、旧形式レコードは不足項目を非表示にして読める。切断時の暗い全画面scrimを削除し、タイトルバーの「オフライン」chipだけを表示する。録画一覧・詳細の保存済みバッジから通信なしで `/offline-videos` の保存データ再生へ移動する。保存済み判定はIndexedDBを一度だけ読む。Service Worker Range、チャンク分割、旧スナップショット、オフライン表示、保存済み判定を純粋関数テストで固定。実ブラウザ / iOS Safari は未検証。

- **放映中・番組表の配信選択ダイアログにオリジナル (MPEG-2) が出ない問題を修正した**: サーバはライブの playback-options でも `original-mpeg2` (`modes.original`) を返していたが、配信方式の一覧は config の配信設定 (`streamConfig.live.ts`) からしか作っておらず、録画側の `RecordedDetailSelectStreamState.addOriginalStreamType()` に相当する処理がライブ側 (`OnAirSelectStreamState` / `OnAirSelectStream.vue`) に無かった。playback-options が original を返したときだけ「オリジナル」を加え、選択時は画質もオリジナルを選択済みにする。前回オリジナルで視聴していれば選択を戻す (URL Scheme 利用時は出さない)。実測 (Chromium、福島 NHK 総合): 修正前は配信方式に「オリジナル」が無く、修正後は一覧に出て、選ぶと `#/onair/watch?type=original` で 1920x1080 が 20 秒で 16.1 秒進行

- **オフライン保存ダイアログでファイルを切り替えても画質一覧が更新されない問題を修正した**: `OfflineVideoDownloadDialog.vue` は開いたときに先頭ファイル (`videoFiles[0]`) の playback-options しか取得しておらず、TS と tsreplace の HEVC が並ぶ録画で HEVC を選んでも「オリジナル (HEVC・無変換)」が出ず、先頭ファイル用の画質で保存していた。`selectedVideoId` の変更で取り直す。実測 (WebKit): 修正前の選択肢は「おまかせ / 1080p / 720p / データ節約」のみ、修正後は「オリジナル (HEVC・無変換)」が加わり、29.7 分の HEVC 録画を 32 秒 / 601.6MB で保存できた
- **録画をオリジナル (MPEG-2) で再生すると DPlayer の画質メニューが空になり、他の方式へ戻れない問題を修正した**: オリジナルは config の配信設定に mode 一覧を持たないため quality 配列が空になり、DPlayer は生成時に quality が無いと画質メニュー自体を作らない (後から `setPlaybackProfiles()` で入れても出ない)。オリジナル時は 1 件の quality を渡す。あわせて「オリジナル (MPEG-2・端末で変換) > オリジナル (MPEG-2・端末で変換)」のように方式名と画質名が同じときは重ねて表示しない (`getPlaybackOptionLabel()`)。実測 (Chromium): 修正前はメニュー 0 件、修正後は 12 件で M2TS-LL → オリジナル → M2TS-LL の切替がいずれも再生継続 (pageerror 0)
- **headless WebKit (Playwright) ではオフライン再生を検証できない**: Playwright の WebKit ビルドは `http://127.0.0.1` で `cache.put()` が成功しても `cache.match()` が 1KB でも見つからない (Chromium は 64MB まで読み出せる)。オフライン再生の実ブラウザ検証は Chromium で行い、Safari / iOS は実機で確認すること。**Safari の Service Worker / Cache Storage は secure context (HTTPS か localhost) でしか使えない**ため、`http://<LAN IP>:8888` で開いた iPhone ではオフライン保存が使えない (実機未検証)

- **オフライン動画の「再生」直後に `pageerror: undefined` が出る問題を修正した**: Vue Router の `scrollBehavior` が `ScrollPositionState.onDoneGetData()` のタイムアウトを待っており、オフライン一覧が完了通知を出していなかった。値なし `reject()` が router 内部の `triggerError` へ `undefined` を渡していたため、`OfflineVideos.vue` が一覧取得後に完了通知を送り、残るタイムアウトも `Error` として記録するようにした。画面遷移を catch で握り潰さず、原因を可視化する
- **配信停止直後の `uncaughtException: write EPIPE` を配信元で処理するようにした**: `EncodeProcessManageModel` が管理する ffmpeg / tsreadex の stdin と、encoded TS 字幕 probe の ffprobe stdin に error listener を付け、停止競合で閉じた stdin へ書いた `EPIPE` をプロセス全体へ漏らさないようにした。配信停止時の上流 unpipe / destroy は既存の stream 停止処理へ任せ、ServiceExecutor で EPIPE だけを無視する実装にはしていない。`test/ut/encode-process-manage.test.js` で閉じた Writable の EPIPE を固定した

- **ライブ Original (MPEG-2) が再生開始から 15 秒で必ず止まる問題を修正した**: ライブの直接配信は `StreamBaseModel.setStopTimer()` の 15 秒タイマーをサーバ側で keep し続ける必要があるが、`src/model/service/api/streams/live/{channelId}/original.ts` だけが m2tsll 等と違って `streamApiModel.keep()` を呼んでいなかった。実測 (福島 NHK 総合、headless Chromium): 修正前は curl でも 18.4 秒 / 16.5MB で配信が終わり、ブラウザは 16.6 秒で paused のまま再生ボタンでも戻らなかった。m2tsll と同じく 10 秒間隔で keep するよう直し、60 秒間 4 秒ごとに 4 秒進む連続再生を確認した。直接配信ルート (`.pipe(res)` するもの。HLS はクライアントが keep API を呼ぶので対象外) が keep を呼ぶことを `test/ut/stream-route-keep.test.js` で固定した

- **配信選択ダイアログで選んだ画質と違うプロファイルで再生される問題を修正した**: 録画詳細・視聴履歴のダイアログが視聴開始時に「選んだ mode と同じ番号を持つ最初のプロファイル」を逆引きしていたため、`auto` / `original-hevc` / 1080p のように HLS の mode が同じ 0 のプロファイルでは、「オリジナル (HEVC・無変換)」を選んでも `profile=auto` (1080p 再エンコード) で再生されていた。選択中のプロファイルがその mode を持つときはその id を渡し、食い違うときは profile を渡さない (`src/util/PlaybackProfileSelectUtil.ts`)
- **tsreplace HEVC の Original (無変換) で音声を copy しないようにした**: 放送 AAC を copy した fMP4 は Safari / WebKit で最初のフラグメント境界 (4〜6 秒) で停止した (tsreplace 出力 3 本で 4.40 / 4.80 / 6.29 秒)。映像の CRA/RASL・in-band PPS・AUD を除いても直らず、映像のみ・音声 AAC 再エンコードではいずれも 24 秒まで進行したため、音声だけ `-c:a aac -ar 48000 -b:a 192k -ac 2 %AUDIOFILTER%` へ変えた
- **録画の配信 API で `profile=auto` が 500 になる問題を修正した**: 「おまかせ」は playback-options 上の仮想プロファイルで配信プロファイルとしては存在しないため、`StreamApiModel.resolveProfile()` は `auto` + 数値 mode を profile 未指定として mode で解決する
- **Web UI が真っ白になる問題を修正した**: クライアントが読み込む `src/util/OfflineStreamProtocol.ts` がモジュール先頭で `Buffer.from()` を評価しており、ブラウザで `Buffer is not defined` になっていた。Buffer は関数内だけで使う (`getOfflineStreamMagic()`)

- **オフライン保存した録画を、アプリを開き直した回線断状態でも再生できるようにした**: Service Worker を Vite build 時生成へ変更し、`index.html`・ハッシュ付き assets・`public/` 固定資産を build ごとの app cache へ precache する。navigation は network-first + app cache fallback、静的資産は cache-first。更新時は旧 app cache だけを削除し、`epgstation-offline-videos` は残す。`subDirectory` scope を起点に URL を解決し、API・streamfiles・socket.io・データ放送/SNS WebSocket・サムネイル API は横取りしない。config 取得失敗時は最後の config を localStorage から復元し、オフライン起動では socket.io/status polling と snackbar を止めて `/offline-videos` へ遷移する。`client/serviceWorkerUtil.js` の純粋な要求分類と `test/ut/service-worker-util.test.js` を追加。iOS Safari / ホーム画面 PWA の Cache Storage 容量・寿命制約を `doc/streaming-refresh.md` に記載した (実機未検証)。

- **録画 Original MPEG-2 が開始時・シーク後に一時停止のままになる問題を修正した**: Original MPEG-2 だけ `autoplay=false` へ変更されていたため初回の `DPlayer.play()` が呼ばれず、さらに `VirtualTimeline` が DPlayer のシーク処理を置き換えた後、録画 `BaseVideo.setCurrentTime()` がシーク前の再生状態を使っていなかった。録画 Original の autoplay を M2TS-LL と同じ Safari / iOS 以外へ戻し、`resume=true` なら seek 後に `play()`、`resume=false` なら pause を維持する純粋関数とテストを追加した。Original の再生成経路も `mpeg2toh264` type へ統一した。`PlaybackPauseIntentUtil` の停止意図判定は原因ではなく、利用者が停止していた場合の状態保持は維持する。回帰テスト: `test/ut/original-mpeg2.test.js`

- **DPlayer 1.33.1 の録画 M2TS-LL 再生成で旧 mpegts.js を二重破棄する問題を修正した**: DPlayer の `mediaBackendDestroy` は生成時の旧個体をクロージャで保持し、`initMSE()` の `destroyMediaBackend()` で `unload()` → `detachMediaElement()` → `destroy()` を実行する。EPGStation が先に `previousMpegts.destroy()` していたため、同じ video 要素のシークでDPlayerが破棄済み個体へ再度 `unload()` していた。録画シークは DPlayer の `destroyMediaBackend()` を新 URL 前に1回だけ呼び、画質切替・ライブ再接続の defer は callback を退避して canplay 後に旧 plugin 参照を復元して1回だけ実行する。`mpeg2toh264` のオリジナル MPEG-2 は DPlayer 標準 callback の1回破棄を使う。回帰テスト: `test/ut/mpegts-lifecycle-util.test.js`

- **encoded TS の字幕 reader 起動時に HLS の初期 box を失う問題を修正した**: `EncodeProcessManageModel` が配信プロセスの stdout へ付けていた空の `data` listener は、`RecordedStreamBaseModel.startEncodedTsSubtitleReader()` の probe 待ち中に主 ffmpeg の `ftyp` / `moov` を消費していた。その後に `Fmp4Packager` が受け取る先頭が `moof` / `mdat` になり、init とプレイリストを生成できなかった。通常のエンコードは従来どおり drain し、録画・ライブ配信だけ `drainStdout=false` として配信側の pipe を唯一の reader にした。字幕 reader probe を遅延させ、主 stdout を細切れで流す単体テストで `ftyp` / `moov` の先頭到達を固定した。
- **encoded TS 字幕 reader の終了を妨げる pass-through 停滞を修正した**: `AribId3Extractor` は `id3` イベントだけを使う経路でも Transform の出力を持つため、出力を drain しないと `highWaterMark` 到達後に字幕 ffmpeg が backpressure で停止していた。encoded TS の reader 経路では出力を `resume()` し、Offline の fMP4 record stream が EOF まで終了するようにした。

- **encoded 扱いの tsreplace HEVC TS でも Original の ARIB 字幕を保持するようにした**: tsreplace / Amatsukaze 出力は `video_file.type=encoded` で登録されるため、従来の `videoFileType === 'ts'` 字幕枝を通らず `original-hevc` の `emsg` が0件になっていた。`SourceAnalyzer.transport` が `mpegts` の encoded 録画だけ別 ffmpeg subtitle reader (`-ss -i -map 0:s:0?`) へ分岐し、主映像の実シーク開始位置を短い copy probe で求め、相対PTSを最初の映像partへ対応付ける。HLSとOfflineFmp4RecordStreamで共通化し、VBR byte seekは使わない。実ファイル `recorded/hevc_tsreplace.ts` / `recorded/jikkyo_rose10.ts` の ss=0/300/900で字幕emsgを確認した。
- **録画の Original に MPEG-2 と tsreplace HEVC の入口を追加した**: 録画詳細・視聴履歴・DPlayer の画質一覧は `playback-options.profiles[].modes` を正にして、対応ブラウザーの MPEG-2 TS へ `original-mpeg2`、tsreplace 相当の HEVC Main / Main10 へ `original-hevc` (`オリジナル (HEVC・無変換)`) を表示する。HEVC は `%FFMPEG% -fflags +genpts ... -c:v copy -tag:v hvc1 -c:a aac -ar 48000 -b:a 192k -ac 2 %AUDIOFILTER% -avoid_negative_ts make_zero -movflags frag_keyframe+empty_moov+default_base_moof -f mp4 pipe:1` で再エンコードせず in-memory fMP4 HLS へ詰め替え、`%DEINTERLACE%` は使わない。先頭と中央の codec probe が一致しない録画は `unknown` として両 Original を出さない。Main10 は `hevcMain10` 対応端末だけ、MPEG-2 と HEVC は同時に候補へ出さない。「おまかせ」と fallback では選ばない。オフライン保存は HEVC のみ許可し、MPEG-2 Original は除外する。ffmpeg 生成の tsreplace 近似素材で IDR / 非 IDR 始まり、`ss=0` / `ss=30` を確認した。

- **録画番組のオフライン保存・再生をセグメント逐次配信へ変更した**: `GET /api/videos/{videoFileId}/offline` は録画 HLS プロファイルを `Fmp4Packager` へ通し、`EPGODL2` の init/master と約6秒単位の fMP4 レコードを完成順に返す。保存経路では readrate と視聴用先行抑制を無効にし、HTTP backpressure 中はエンコーダ stdout の読み出しを止め、keep はサーバーが維持する。複数音声は映像・音声レンディション、各 init、`CODECS` 付き master として保存し、字幕 `emsg` も保持する。`OfflineVideos.ts` は1レコードずつ Cache Storage へ書き、`VERSION:7` / `MAP` のローカル fMP4 VOD を生成する。録画中409、同時実行3件、切断・例外・正常終了の回収、Original MPEG-2 / m2tsll 除外は維持。実ブラウザ保存・機内モード再生は未検証。

- **MPEG-2 TS の Original 低遅延直接再生を追加した**: `StreamApiModel` / `LiveStreamBaseModel` と `/api/streams/live/{channelId}/original` は共有受信を tsreadex 正規化だけで配信し、録画は `VideoApiModel` と `/api/videos/{videoFileId}/original` が MPEG-2 TS の元ファイルを Range 配信する。クライアントは DPlayer 1.33.1 と固定 SHA の `mpeg2toh264` で端末側変換し、`StreamPresetRegistry` / `PlaybackPolicyResolver` / `PlaybackApiModel` / `VideoContainer` に独立プロファイル `original-mpeg2` を追加した。MPEG-2 TS と対応ブラウザーだけに表示し、「おまかせ」と停滞 fallback では自動採用しない。切断時の録画 ReadStream destroy、Deinterlacer のキャプチャ、`api.yml` / `api.d.ts` / `doc/streaming-refresh.md` / 単体テストも追加した。COOP/COEP は `mpeg2toh264` が要求しないため追加していない。

- **libratechw フォーク由来の直接再生修正を取り込んだ**: DPlayer を `8e49bb76cdd14a69fa5e822d2d1e5800c4aaa512`、mpeg2toh264 を `1e0eb60841daeacb1deae3def0192cf53512638e` (`dist/` 同梱) へ固定。Safari の録画 MPEG-2 再生では MediaSource をメインスレッドへ置き、画質切替前の非同期処理・旧 DPlayer の遅延イベントを世代とプレイヤー identity で隔離した。録画 Range は `req.aborted` / `res.close` で ReadStream を destroy し、超過・不正 Range は `416` と `Content-Range: bytes */<size>` を返す。KonomiTV の自動ライブ再起動・Comlink Worker 公開修正は EPGStation に相当する機構が無いため取り込まず、停止意図・同期位置・Range 判定は純粋関数とテストで固定。副音声の無い区間の主音声 fallback は既存の optional map (`AudioTrackUtil`) と tsreadex `-b 7` で対応済み。DPlayer `2467f23` の同期位置修正は未公開のため依存固定せず、EPGStation の復旧 target と `setCurrentTime()` で有限・非負を検証する。`touch-center-controls` は設計見直し中、`yadif-queue-fallback-removal` は統合版未採用、`diagnostic/*` は計装、VCEEncC 変更/revert は対象外、Android の描画をメインスレッドへ移す案は撤回済みのため取り込まない。

- **取り込みジョブでスキップしたファイルを「失敗」に数えていたのを直した**: `ImportJobManageModel` は `imported` 以外をすべて `failedCount` に数えていたため、取り込み済みパス・重複でスキップしたファイルが取り込みダイアログで「失敗」と表示され、「失敗分を再実行」の対象にもなっていた (本番で取り込み済みファイルを再投入して `failedCount: 1` になることを確認)。`ImportJobStatus.skippedCount` を追加してスキップを別に数え、`retryFailed()` はスキップしたファイルを再実行しない。画面の進捗表示はスキップが 1 件以上あるときだけ「スキップ N」を出す。テスト: `test/ita/import-job-manage-model.test.js`
- **外部録画ファイルの再取り込みを除外し、同一番組へソースを自動追加するようにした**: 手動スキャン・取り込み API・フォルダー監視で、`VideoUtil.getFullFilePathFromVideoFile()` が解決する既存 `video_file` の絶対パスと候補の `realpath` を比較するようにした。比較用パスは Windows では区切り文字と大文字小文字を正規化し、macOS / POSIX では `realpath` 後の大文字小文字を保持する。スキャンでは `IVideoFileDB.findAll()` を1回だけ呼び、パス索引で照合する。取り込み済みファイルは手動画面で選択不可・「取り込み済み」表示、監視と API では `skipped` とする
    - **同一番組判定**: `src/util/ImportDuplicateMatcher.ts` に純粋関数を追加。`(networkId * 100000 + serviceId) * 100000 + eventId` で作る Mirakurun `programId` が既存 `Recorded.programId` と候補1件で一致、または同一局・開始時刻が許容幅内・番組名が全半角 / 囲み文字 / 空白 / 大小文字を正規化後に一致し、候補が1件だけの場合を強一致とする。強一致は番組行を増やさず既存 `recorded` へ `add`。従来の時刻だけの重複、候補複数、判定不能は弱一致として自動追加せず、監視は skip、手動は skip 既定の警告にする
    - **明示した選択を優先する**: 取り込み API は `duplicateAction` が指定されていればそれに従い、未指定のときだけ強一致を自動で既存録画へ追加する。`add` + `duplicateRecordedId` は自動判定より優先し、`newRecorded` を明示すれば強一致でも新規作成する。手動画面は重複候補の無い行 (選択 UI が出ない行) で `duplicateAction` を送らない。登録済みパスの索引は取り込み 1 バッチにつき 1 回だけ作り、realpath はディレクトリ単位で解決する (1 ファイルごとに全 video_file を realpath すると、ネットワークドライブ上で録画数 × 取り込み数のファイルシステム呼び出しになるため)。同じバッチで同じファイルが重ねて指定されても 1 回しか登録しない
    - **programId の保存**: 外部取り込み・TS アップロードで TS の識別子が揃う場合、`CreateNewRecordedOption.programId` として保存する。programId の規則は `src/model/api/schedule/EitOnAirResolver.ts` の `getMirakurunProgramId()` と同じものを使用する
    - **レビュー指摘を反映**: programId が取り込み側・既存候補側の両方にあり不一致なら、番組名が同じでも名前一致の強一致から除外する (重複候補一覧には残す)。番組名の正規化は話数など任意の角括弧を削除せず、`SeriesNormalizer` と共有する放送マーカーだけを除去する。取り込みジョブは登録済みパス索引をジョブ内で共有し、PSI/SI 解析対象拡張子 (`.ts` / `.m2ts` / `.mts` / `.m2t`) は共通定数へ集約する。監視はファイル名 / `program.txt` から局を先に推定し、その service_id を TS 解析へ渡す。`analyze: false` のスキャンと未処理候補が無い監視 tick では登録済みパス索引を構築しない
    - **実装 / 回帰テスト**: `src/model/operator/recorded/RecordedManageModel.ts`、`src/model/operator/recorded/ImportJobManageModel.ts`、`src/model/operator/recorded/ImportWatchManageModel.ts`、`src/model/api/recorded/RecordedApiModel.ts`、`src/util/ImportDuplicateMatcher.ts`、`src/util/ImportTsFileExtension.ts`、`src/model/series/SeriesNormalizer.ts`、`src/util/StrUtil.ts`、`client/src/model/state/recorded/upload/RecordedUploadState.ts`、`client/src/components/recorded/upload/RecordedImportFields.vue`、`test/ut/import-duplicate-matcher.test.js`、`test/ut/import-watch-manage-model.test.js`、`test/ita/recorded-import-scan-api.test.js`、`test/ita/recorded-import-register.test.js`、`test/ita/recorded-import-ts-analyze.test.js`

- **フォルダー監視が一時的な取り込み失敗を見失う問題を修正した**: `importExternalRecordedFiles()` の結果に `error` がある場合は成功ログを出さず warn とし、`seen` に登録せず再試行する。失敗はメモリ上で最大3回まで再試行し、上限到達後は skip として `seen` に登録する。move モードの `parentDirectoryName` は取り込み元ではなく `config.recorded[0].name` を渡し、register モードは従来どおり importDirs の名前を渡す

## 2026-09-13

- **ライブ HLS がセグメント 0 本のまま破棄されるときの診断ログを追加した**: in-memory HLS (ライブ・録画) のパッケージング開始後、15秒たっても最初の init またはセグメントが来ない場合に、既存の破棄タイミング・再生挙動を変えず warn ログを出す。ログには rigaya 系の `--input-analyze` / `--input-probesize` と ffmpeg の `-analyzeduration` / `-probesize` が長すぎる可能性を含めた。判定は `src/util/InitialHlsOutputWarning.ts` の純粋関数へ分離し、`test/ut/initial-hls-output-warning.test.js` で初回出力あり/なしを検証する。両 OS の config template と `doc/streaming-refresh.md` / `doc/PROJECT_OVERVIEW.md` に手書き probe の注意と目安 (`1秒 / 200000 byte`) を追記した

- **DPlayer の画質メニューから配信方式と画質を同時に選べるようにした**: `playback-options` の `modes` に実在する方式×画質だけを平坦な一覧へ出し、M2TS-LL 非対応端末では同方式を除外する。表示名は `PlaybackLabelUtil` で「標準 (HLS) > 1080p 高画質」「低遅延 (M2TS-LL) > 1080p 高画質」のように統一した。方式変更時は DPlayer の同一 index ガードを避けて親へ通知し、Live / Recorded のストリームコンポーネントを再生成する。録画は再生位置を引き継ぐ。回帰テスト: `test/ut/playback-quality-option.test.js`。

- **音声を切り替えても再接続されない問題を修正した**: 音声切替で画質と同じ mode の `switchQuality()` を呼んでいたため、DPlayer の同一 index ガードで処理が無視されていた。`embeddedAudioSwitch` が false / 不明な m2tsll は `audioTrack` 付き URL を `switchVideo()` へ渡し、録画 HLS / ライブ HLS は `stop()` → `start()` → URL 差し替えで再接続する。切替前の再生位置・再生速度・一時停止状態を保持し、同一トラック選択は無処理とした。`switchQuality()` の呼出しを画質切替用途だけに限定し、判定を `src/util/AudioTrackSwitchDecision.ts` へ切り出した。回帰テスト: `test/ut/audio-track-switch-decision.test.js`。

- **HLS の音声トラックが設定メニューから消える問題を修正した**: `DPlayer` は HLS の `initMSE()` で `dplayer-no-audio-switching` を付け、hls.js 経路では `AUDIO_TRACKS_UPDATED` の検出数でも同クラスを書き換える。独立音声 ES 2 本を持つ録画では、EPGStation が生成した2項目を残したままクラスだけ再付与されることがあった。`DPlayerEnhancer` は EPGStation の `option.tracks` を正としてイベント後に項目・表示クラスを再適用し、DPlayer が HLS インスタンスを作り直す `initMSE` 後も再接続する。回帰テスト: `test/ut/audio-track-switcher.test.js`。

- **`GET /api/videos/{videoFileId}/audio-tracks` の応答遅延を修正した**: 前タスクで完了録画へ ffprobe の int64 上限と `-count_frames` を指定していたため、1GB 級 TS の全体走査・全フレーム計数が発生していた。音声 ES 一覧にはフレーム数が不要なので `-count_frames` を外し、完了録画・録画中とも `-analyzeduration 10000000 -probesize 20000000` (10秒 / 20MB) の有限 probe へ統一した。本番の2本目音声 ES (主音声から21.7秒遅延) を2本とも検出できる実測を基準にした。回帰テスト: `test/ut/video-util-chapters.test.js`。

- **再生位置で音声 ES が変わる録画・ライブへ追従するようにした**: 完了録画の音声一覧は ffprobe でファイル全体を走査し、録画中だけ `60 秒 / 200 MB` の bounded probe に制限する。数値 ES の配信 map は optional にし、選択 ES が区間に無い場合は主音声 map へ fallback して配信停止・0 バイトを防ぐ。ライブは `updateOnAirProgram` で一覧を再取得し、消えた選択を主音声へ戻す。通常ステレオで取得成功した空配列は切替 UI を隠し、取得失敗時だけ fallback 2 択を表示する。回帰テスト: `test/ut/audio-track-util.test.js`、`test/ut/program-audio.test.js`、`test/ut/video-util-chapters.test.js`、`test/ut/video-metadata-api.test.js`。

- **遅れて始まる音声 ES を ffprobe が取りこぼし、デュアルモノラルと誤判定する問題を修正した**: `VideoUtil.getAudioTracks()` に `-analyzeduration 60000000 -probesize 200000000` (60 秒 / 200 MB) を追加した。本番の encoded HEVC TS では 2 本目の音声 ES が主音声より 21.696 秒遅れて始まり、既定 probe の 1 本から拡大後の 2 本へ増えた。`SourceAnalyzer.getDetailedInfo()` は映像の `field_order` / fps 判定用、ライブ配信コマンドは低遅延用のため変更していない。`audioTrack=1` は既存の `AudioTrackUtil` により音声 ES の optional map と主音声 fallback map へ展開される。回帰テスト: `test/ut/video-util-chapters.test.js`。

- **未知の配信方式で視聴画面が空白になる問題を修正した**: 録画・ライブの視聴 URL を厳密に検証し、未知の配信方式、不正な録画・動画ファイル ID、利用できない mode は動画を生成せず、画面上へ再読み込みと選び直しを案内するエラーを表示する。Snackbar もルート変更後に 10 秒表示する。回帰テスト: `test/ut/streaming-type-util.test.js`。

- **配信方式ラベルから API パス名を暗黙変換して録画 M2TS-LL が 404 になる問題を修正した**: `M2TS-LL` を `m2ts-ll` へ変換していた録画詳細・視聴履歴の遷移を、`StreamingTypeUtil` の明示的な変換表 (`M2TS-LL` → `m2tsll`) へ変更した。ライブを含む配信ダイアログも同じ変換表を使う。録画・ライブ視聴画面は未知の配信方式 query を検証し、エラー通知を出して動画を生成しない。`test/ut/streaming-type-util.test.js` で表示ラベル、API パス名、録画 API ルート一覧の一致を固定した。

- **再生ハーネスが真っ黒画面を見逃さないようにした**: `video.currentTime` の進行だけでは映像描画を保証できないため、ブラウザで `video` 要素を 160x90 canvas へ描画し、輝度平均・最大値・標準偏差を採取する。`watch` はフレーム取得失敗、真っ黒フレーム、画面変化不足を不合格にし、`quality-switch` と `m2ts-seek` もイベント後の映像描画を確認する。判定は `PlaybackHarnessUtil` の純粋関数へ置き、既定値は黒判定最大輝度16、黒フレーム許容比率0、平均輝度変化2以上、必要変化1回。`--max-black-ratio`、`--min-frame-changes`、`--black-luma-max`、`--frame-change-threshold` で上書きできる。
    - 実装: `tools/playback-harness/lib/browser.js`、`tools/playback-harness/lib/scenarios.js`、`tools/playback-harness/run.js`、`src/util/PlaybackHarnessUtil.ts`
    - 回帰テスト: `test/ut/playback-harness-util.test.js`
    - ドキュメント: `tools/playback-harness/README.md`、`doc/testing.md`

- **録画 M2TS-LL の iPad / MMS 再生停止を修正した**: DPlayer が組み立てる mpegts.js の `mediaDataSource` へ `isLive: true` を渡す経路を追加した。録画ファイルでもサーバは `-readrate` で実時間ペースに絞って流し続けるため、ManagedMediaSource の `onEndStreaming` で transmuxer を suspend させない。DPlayer 自身の `live` は false のままにして録画 UI と `ss` でのシークを維持し、ライブ m2tsll は変更しない。実装: `client/src/util/DPlayerUtil.ts`、`client/src/components/video/RecordedStreamingVideo.vue`
- **録画データ放送の時計同期を補強した**: `videoFile.startAt + VirtualTimeline の絶対再生位置` を `RecordedJikkyoSync` と共有して計算し、ストリーム再生成中の `dummyPlayPosition` は送らない。`seeked` / `canplay` / 画質切替確定 (`quality_end`) で即時送信し、250ms タイマーは通常再生中の追従に限定した。`startAt` が無い場合は推測時刻を送らず BML 側の時計を上書きしない。回帰テスト: `test/ut/data-broadcasting-time.test.js`
- **実機計測用の再生ハーネスを統合した**: 書き捨てだった Playwright / curl 計測を `tools/playback-harness/run.js` へ統合。ブラウザ起動・デバイス設定・`video.play()` による再生開始・再生状態採取・相対シーク・出力・終了コード判定を共通化し、watch、実況シーク、録画 m2tsll シーク、buffered 詳細、DPlayer 二重化、ptime、HLS 字幕 emsg、字幕描画、画質切替、録画ストレス、iPad 音声、ManagedMediaSource の13シナリオを収録した。`emsg` は `curl` + `ffprobe` の `emsg-check.sh` へ分離してブラウザ不要とした。
    - 実装: `tools/playback-harness/`、`src/util/PlaybackHarnessUtil.ts`
    - 判定ロジック: 停止回数・最長停止、実況コメント時刻突き合わせ、emsg 比率を純粋関数化。`test/ut/playback-harness-util.test.js` を追加。
    - `playwright-core` は `package.json` に追加せず、手動計測時の任意導入と未導入時の案内に留めた。実サーバ・実録画を要求するため `npm test` / CI から分離。
    - ドキュメント: `doc/testing.md`、`tools/playback-harness/README.md`

- **ハードウェアエンコーダを起動時に実測して自動選択する機能を追加した**: `hardwareEncoder` (`auto` / `qsv` / `nvenc` / `vce` / `videotoolbox` / `software`) を追加。Service 起動時に QSVEncC / NVEncC / VCEEncC の `--check-hw` と ffmpeg の `-hide_banner -encoders` を実行し、macOS は VideoToolbox、それ以外は QSV → NVENC → VCE/AMF → VideoToolbox の順で利用可能なものを選ぶ。手動指定が利用不可、検出失敗、タイムアウトの場合は software へ倒し、結果を info ログへ出す。検出結果は `GET /api/config` と設定画面の選択肢へ渡す。
    - `StreamProfileManageModel` の cmd 省略時生成と `LiveCommandBuilder` / `RecordedCommandBuilder` が選択済みの ffmpeg HW エンコーダまたは rigaya パイプラインを使う。手書き cmd は変更しない。録画ファイル入力の rigaya 経路には `--avsync forcecfr --fps 30000/1001`、HEVC の MP4/fMP4 には `-tag:v hvc1` を付ける。
    - 実装: `src/model/encoder/`、`src/model/stream/StreamProfileManageModel.ts`、`src/util/StreamArgsUtil.ts`、配信 command builder、`ConfigApiModel`、設定画面用 `AppSettingApiModel`
    - 回帰テスト: `test/ut/hardware-encoder-detector.test.js`、`test/ut/stream-profile-manage.test.js`、`test/ut/stream-command-builder.test.js`

- **HEVC TS の ARIB 字幕 ID3 化で文字スーパーを誤選択する問題を修正した**: `AribSubtitleTimedMetadataTransform` が `component_tag=0x30〜0x3f` を字幕として扱い、字幕 PID `0x114` の後ろにある文字スーパー PID `0x115` (`0x38`) を選んでいた。component tag は ARIB 字幕の `0x30〜0x37` / `0x87` に限定し、`stream_type=0x06` + `subtitling_descriptor (0x59)` は従来どおり受理する。`data_group_id` は字幕管理・本文の `0x00〜0x08` / `0x20〜0x28` を受理する。PTS の無い PES は PCR/映像PTSで代用せず破棄する (字幕固有の時刻を保てないため)
    - 実ファイルを 250 MiB 位置から終端まで計測: HEVC `jikkyo_rose10.ts` は TS 387 / PES 387 / `0xbd` 387 / PTS有り 387 / data_group `0x20:312, 0x21:41, 0x22:34` / ID3 PES 387。MPEG-2 `bi_news.ts` は字幕 PID `0x130` を時系列PMTから追跡し、TS 643 / PES 643 / `0xbd` 643 / PTS有り 643 / data_group `0x20:476, 0x21:164, 0x22:3` / ID3 PES 641
    - 回帰テスト: `test/ut/arib-subtitle-timed-metadata.test.js` に文字スーパー併存、管理・本文 group、PTS無しの最小TSを追加

- **HEVC TS で ARIB 字幕の ID3 timed metadata が生成されない問題を修正した**: `arib-subtitle-timedmetadater@4.0.10` の `src/index.ts` は PMT の `stream_identifier_descriptor (0x52)` にある `component_tag` を `0x30〜0x37` または `0x87` と比較するだけで、映像 codec (`stream_type=0x24` の HEVC) や ARIB の `subtitling_descriptor (0x59)` を見ない。実測では tsreplace 出力 `jikkyo_rose10.ts` (HEVC、字幕 ES PID `0x114`) の Transform 出力 ID3 (PID `0x1FFE`) は **0 個**、通常録画 `bi_news.ts` (MPEG-2) は **45 個**だった。
    - フォークはライブラリを変更せず、`AribSubtitleTimedMetadataTransform` を追加。`stream_type=0x06` の `0x59`、および従来の component tag (`0x30〜0x37` / `0x87`) から字幕 ES を判定し、PMT の metadata ES と ID3 PES を直接生成する。従来の MPEG-2 / H.264 経路は同じ component tag 判定で維持する。
    - `LiveStreamBaseModel` / `RecordedStreamBaseModel` の入力側 HLS と出力側 m2tsll の両方をこの変換器へ切り替えた。QSVEncC 等が出力する HEVC TS も stdout 側で処理するため、`-c:s copy` で通過した ARIB 字幕 ES から ID3 を生成できる。
    - 回帰テスト: `test/ut/arib-subtitle-timed-metadata.test.js`。HEVC + `0x59` は ID3 1 件、同じ入力で既存ライブラリは 0 件、MPEG-2 + 従来 component tag は既存ライブラリとフォーク変換器が各 1 件を確認する。

- **録画済み in-memory HLS の ARIB 字幕が `emsg` へ渡らない問題を修正した**: `RecordedStreamBaseModel` は `Fmp4Packager` を先に開始し、後から `AribId3Extractor` を生成していたため、パッケージャ開始時の listener 登録で録画側 extractor を取りこぼしていた。PMT の ID3 PID は検出できても、抽出した metadata が `Fmp4Packager.pushId3()` へ届かず、セグメントに `emsg` が 1 件も入らなかった。録画側 extractor の生成直後に listener を接続し、録画済み HLS でも ID3 をパート先頭へ version 1 の `emsg` として付加する。録画済みプレイリストで `#EXT-X-PART` を公開しない設計は維持し、`Fmp4Packager` が part のバイト列をセグメントへ連結する経路で字幕を配信する。ライブ HLS の listener 経路と LL-HLS のパート公開は変更しない。
    - 実装: `src/model/service/stream/base/RecordedStreamBaseModel.ts`、`src/model/service/stream/llhls/AribId3Extractor.ts`、`src/model/service/stream/llhls/Fmp4Packager.ts`
    - 診断ログ: `[AribId3Extractor] ID3 timed metadata を抽出しました: count=...`、`[RecordedHLS] AribId3Extractor と Fmp4Packager の id3 経路を接続しました`、`[Fmp4Packager] ID3 metadata を保留しました: ...`、`[Fmp4Packager] emsg を付与しました: ... bytes=...`、`[Fmp4Packager] recorded part を生成しました: ...`、`[Fmp4Packager] recorded packaging summary: ...`
    - 回帰テスト: `test/ut/fmp4-packager.test.js`、`test/ut/recorded-hls-memory-stream.test.js`

- **デインターレース判定の解析枝とキャッシュを可視化した**: `getFullFilePathFromVideoFile()` が `null` の場合や ffprobe が失敗した場合、警告なしで DB fallback へ進み、fps / field_order が欠けた結果を30分キャッシュしていた。`SourceAnalyzer` は `ffprobe` / `db-fallback` / `channel-default` と codec・field_order・fps・yadif 結果を `deinterlace: yadif=... (source: ..., codec: ..., field_order: ..., fps: ...)` へ出す。DB fallback は `video_file` / `video_file_ts_info` に fps / field_order が無いため yadif 有りを維持し、判定材料が欠けた結果はキャッシュしない。後から実ファイルを解決できる場合は ffprobe を再試行して progressive 素材から yadif を外す。
    - 実装: `src/model/stream/capability/SourceAnalyzer.ts`、`src/util/DeinterlaceUtil.ts`
    - 回帰テスト: `test/ut/source-analyzer.test.js`

- **前項訂正: デインターレース判定を実際の配信プリセット経路へ接続した**: 前項で `DeinterlaceUtil` により自動生成 cmd の判定が解決済みと記録したが、実際に使われる `StreamProfileManageModel.buildCmd()` の `yadif` 直書きには接続しておらず、プログレッシブ録画 m2tsll でも `yadif` が残っていた。プリセット生成時は `%DEINTERLACE%` を保持し、配信開始時に `RecordedStreamBaseModel` / `LiveStreamBaseModel` が `SourceAnalyzer` の ffprobe 情報で `yadif` または空へ置換する。解析不能時は放送波を守るため `yadif` 有り、プレースホルダを持たない手書き cmd は変更しない。
    - 実装: `src/model/stream/StreamProfileManageModel.ts`、`src/model/service/stream/base/RecordedStreamBaseModel.ts`、`src/model/service/stream/base/LiveStreamBaseModel.ts`、`src/util/DeinterlaceUtil.ts`
    - 回帰テスト: `test/ut/stream-profile-manage.test.js`、`test/ut/source-capability-util.test.js`、`test/ut/recorded-hls-memory-stream.test.js`

- **前項訂正: 録画 M2TS-LL の開始60〜120秒の前方バッファ枯渇は供給不足が原因ではなかった**: `createReadStream` → `ID3MetadataTransform` → `ffmpeg.stdin` の供給経路は `speed=4.65x` で、readrate は律速でなかった。readrate は `1.5 / 45 / 2` へ戻した。素材は ffprobe で HEVC / 1440x1080 / yuv420p10le / 59.94fps / `field_order=unknown` の progressive だった。
    - 同じエンコード設定の実測: 現状 `-vf yadif,scale=-2:720` は `fps=80 / speed=3.59x`、`yadif` 無しは `fps=117 / speed=5.28x`、`yadif` 無し + `-r 30000/1001` は `fps=157 / speed=5.24x`、`h264_videotoolbox` は `fps=154 / speed=6.95x`。HW エンコードは今回は採用しない。
    - `yadif` を外すだけで 47% 改善するため、自動生成 cmd は `field_order` / fps から progressive と判定できる素材へ `yadif` を入れない。`tt/tb/bb/bt` は有り、`progressive` は無し、unknown は MPEG-2 1080i を守るため有りに倒す。ライブも progressive と実測できる場合だけ無しにする。
    - `autoCleanupSourceBuffer: true`、後方30秒/15秒 cleanup、`lazyLoad: false` は維持。録画 HLS の先行抑制とは分離し、ライブ M2TS-LL の `-re` は変更していない。
    - 実装: `src/util/DeinterlaceUtil.ts`、`src/util/SourceCapabilityUtil.ts`、`src/model/stream/capability/SourceAnalyzer.ts`、`src/util/StreamArgsUtil.ts`、`src/util/RecordedStreamPacing.ts`、両 OS の config template
    - 回帰テスト: `test/ut/source-capability-util.test.js`、`test/ut/source-analyzer.test.js`、`test/ut/stream-command-builder.test.js`、`test/ut/recorded-stream-pacing.test.js`

- **録画・ライブ M2TS-LL が特定の再生位置で固着する問題の真因を修正した**: m2tsll の自動生成コマンドが入力側の ID3 timed metadata (`-map "0:i:0x1ffe?"`) を map していたため、ARIB 字幕が疎な区間で mpegts muxer のインターリーブ待ちが発生していた。ブラウザを使わない同一経路の実測で、ID3 map 有りは `speed=0.068x`、ID3 map 無しは `speed=13.9x` だった。自動生成コマンドは映像・音声・字幕 ES だけを map し、TS 入力の m2tsll は `streamProcess.stdout` へ `ID3MetadataTransform` を挿入して字幕を運ぶ。tsreadex の有無によらず録画・ライブを同じ経路に揃えた。ディスク HLS の `-map "0:d?"` は対象外で現状維持。
    - `ss=366` / `642` / `91` で固着し `ss=1471` で正常だったのは、MSE 再生成や 188 byte 境界とは別の問題だった。これらは別の再生・入力安定化策として残す。
    - 実装: `StreamProfileManageModel`、`EncodePresets`、`LiveStreamBaseModel`、`RecordedStreamBaseModel`
    - 回帰テスト: `test/ut/stream-profile-manage.test.js`、`test/ut/stream-preset-registry.test.js`、`test/ut/encode-presets.test.js`、`test/ut/recorded-hls-memory-stream.test.js`

- **録画 M2TS-LL の後方・同値シークで MSE の時間軸を持ち越す問題を修正した**: 録画 M2TS-LL の `switchVideo()` は同じ video 要素を再利用するため、URL が同じ場合も含めて旧 mpegts.js の `MediaSource` / `SourceBuffer` / `currentTime` を即時破棄してから新しいインスタンスを作るようにした。別 video 要素を使う画質切替では、旧 mpegts.js だけを新側の `canplay` まで保持し、旧 video 専用の ARIB renderer は破棄する。mpegts.js 本体は変更していない。
    - 実装: `src/util/MpegTsLifecycleUtil.ts`、`RecordedStreamingVideo.vue`
    - 回帰テスト: `test/ut/mpegts-lifecycle-util.test.js`

- **録画 M2TS-LL の後方シークで入力 TS が固着する問題を修正した**: 録画 TS をパイプへ供給する開始位置がビットレートから求めた任意 byte のままで、TS パケット境界からずれていた。開始 offset を負値・ファイル長でクランプしてから 188 byte 境界へ切り下げ、新しい reader をその位置から作る。info ログへ推定 offset、実際の reader 開始位置、ファイル長を出す。encoded の mp4 / webm は従来どおり ffmpeg の `-ss %SS% -i %INPUT%` で入力し、TS byte seek と共有しない。実装: `src/util/RecordedStreamByteOffset.ts`、`RecordedStreamBaseModel`。回帰テスト: `test/ut/recorded-stream-byte-offset.test.js`

- **録画 M2TS-LL のシークでストリームを二重開始する競合を修正した**: `VideoContainer.applyResumePosition()` の非同期レジューム取得と `VirtualTimeline.onDragEnd()` の手動シークが同じ `RecordedStreamingVideo.setCurrentTime()` に到達し、`ss=642` と `ss=642.237...` の別 URL を作っていた。手動シーク開始時にレジューム取得の世代を無効化し、同じシーク操作に対して有効なストリーム要求を1本だけ残す。`RecordedStreamingVideo.createVideoSrc()` と録画 HLS の開始 API は `normalizeStreamPlayPosition()` で `ss` を0以上の整数秒へ切り捨てる。サーバーの録画ストリーム各 API ルート、`StreamApiModel`、`RecordedStreamBaseModel` でも再正規化し、ffmpeg / rigaya の `%SS%` と TS の byte seek に整数だけを渡す。OpenAPI の `ss` は小数を受け付けるが、サーバー内では切り捨て後の値を使う。
    - 実装: `client/src/components/video/VideoContainer.vue`、`VirtualTimeline.ts`、`RecordedStreamingVideo.vue`、`RecordedHLSStreamingVideo.vue`、`src/util/StreamPlayPosition.ts`、録画ストリーム API / `RecordedStreamBaseModel`
    - 回帰テスト: `test/ut/stream-play-position.test.js`

- **録画 M2TS-LL の再生成後に、既に buffered がある場合だけ補助的に再生位置を復帰する処理を追加した**: `ss` 付きでストリームを作り直すと、新しい MPEG-TS の先頭 PTS が数秒後から始まり、`currentTime=0` が `buffered.start(0)` より手前に取り残されることがある。mpegts.js の `StartupStallJumper` は初回起動向けで、シーク後は progress listener を外して再発状態を救わないため、フォーク側の `BaseVideo` が `initVideo()` に復帰監視を接続する。再生成後、`readyState >= 2` かつ 1 秒以上 currentTime が進まず、最初の buffered 範囲より手前にある場合だけ `buffered.start(0)` へ寄せる。`buffered` が空の初期化停止や、シーク時の重複ストリーム要求はこの処理の対象外で、前項の競合対策で扱う。正常再生中の巻き戻しは行わない。
    - 復帰時は `[EPGStation][playback-recovery]` の `console.debug` を出す。初回生成は既存 `StartupStallJumper` に任せ、mpegts.js 本体と SHA 固定は変更しない。
    - 初回再生バッファゲート (`INITIAL_PLAYBACK_BUFFER_SEC = 8`) は初回の `play()` 成功判定までだけ有効で、ストリーム再生成時に再び有効化されない。バッファ先頭復帰は `buffered` が存在する再生成後のタイムラインずれだけを対象にする。
    - 実装: `src/util/PlaybackBufferRecovery.ts`、`client/src/components/video/BaseVideo.ts`、`RecordedStreamingVideo.vue`、`LiveMpegTsVideo.vue`
    - 回帰テスト: `test/ut/playback-buffer-recovery.test.js`

- **録画 HLS の画質切替後に時刻表示・シークバーがストリーム先頭基準へ戻る競合を修正した**: DPlayer は同じインスタンスで画質を切り替える際、`initVideo()` ごとに匿名の標準 `timeupdate` 描画 listener を追加する。初回生成後に接続した `VirtualTimeline` より後へ標準 listener が積まれるため、DPlayer の `video.currentTime / video.duration` が絶対位置を上書きしていた。DPlayer 標準 listener は API 上個別解除できないため削除せず、`VirtualTimeline` が `initVideo()` 完了後に自身の listener を再接続し、常に最後に絶対位置を描画する構造へ変更した。接続状態と1個制約は `src/util/VirtualTimelineListenerController.ts` で管理し、録画 HLS / 録画 M2TS-LL・MP4・WebM / ライブの画質切替・シーク・レジュームで共用する。
    - 実装: `client/src/components/video/VirtualTimeline.ts`、`src/util/VirtualTimelineListenerController.ts`
    - 回帰テスト: `test/ut/virtual-timeline-listener.test.js`

- **録画再生のニコニコ実況を再シーク・画質切替後も再生位置へ同期する設計にした**: 表示時刻とコメント index の計算を `src/util/RecordedJikkyoSync.ts` へ集約し、`videoFile.startAt + VirtualTimeline の絶対再生位置` を単一の基準にした。シーク開始時は DPlayer の `danmaku.clear()` で残存弾幕を消し、ストリーム再生成・画質切替の確定時は明示通知で index を貼り替える。`dummyPlayPosition` は実況同期へ渡さず、HLS の DPlayer 再生成でも過去ログ取得クライアントを保持するため再取得しない。ライブの遅延補正は録画へ適用しない。回帰テスト: `test/ut/recorded-jikkyo-sync.test.js`

- **録画配信の `audioTrack=sub` が encoded MP4 / WebM / m2tsll / HLS の明示 cmd で主音声へ戻る問題を修正した**: 既存の明示プロファイルに `%AUDIOFILTER%` が無く、`AudioTrackUtil` が encoded の副音声用 `pan=stereo|c0=c1|c1=c1` を挿入できなかった。両 OS のテンプレートと実運用 `config/config.yml` の録画プロファイルへ `%AUDIOFILTER%` を追加し、録画全コンテナのプレースホルダを回帰テストで固定した。あわせて、録画ファイルの `%INPUT%` / `%OUTPUT%` 置換前 cmd をストリーム側がログへ出していたため削除し、`EncodeProcessManageModel` が spawn 直前の実コマンドをログへ出すようにした。`%INPUT%` の未置換は実行 cmd ではなく旧ログ経路の表示だった。実装: `RecordedStreamBaseModel`、`EncodeProcessManageModel`、両 config template。回帰テスト: `test/ut/stream-profile-manage.test.js`、`test/ut/stream-pixel-format.test.js`。

- **encoded の `audioTrack=sub` が 0 バイトになる退行を修正した**: encoded の `pan=stereo|c0=c1|c1=c1` に含まれる `|` を `EncodeProcessManageModel` がシェルパイプと誤判定し、ffmpeg を分割実行していた。`%AUDIOFILTER%` のフィルタ全体を引用し、引用符外の `|` だけをシェル経路へ振り分ける `ProcessUtil.hasShellPipeline()` を追加した。空の `%AUDIOMAP%` / `%AUDIOFILTER%` はプレースホルダごと除去し、余分な空白も残さない。spawn 直前のログは実際の実行モードと引数を出す。回帰テスト: `test/ut/process-shell-placeholder.test.js`、`test/ut/audio-track-util.test.js`。

- **encoded M2TS-LL の入力形式を修正した**: encoded は MP4 等のファイルを直接読むため、入力側の `-f mpegts` を TS プロファイルだけに限定した。出力側の mpegts は維持する。生成器と macOS / Windows テンプレートを同期し、MP4 を M2TS-LL へ変換する回帰テストを追加した。

- **録画 M2TS-LL の実時間付近エンコードによる小停止を設計で吸収した**: mpegts.js / DPlayer に初回バッファ量の設定がないため、録画 M2TS-LL の `play()` をクライアント側でゲートし、前方バッファ8秒 (短い録画は終端まで) を確保してから再生を開始する。再生中の停滞は、Resource Timing と mpegts.js の `statisticsInfo.speed` を共通の実効帯域サンプルへ変換して観測する。帯域が現在画質に十分なのに停滞した場合は配信側エンコード遅延と推定し、既存 `fallbackChain` の低負荷側へ降格する。サンプル不足時は1段ずつ、fallback 後25秒のクールダウン、chain末尾の下限、手動画質を変更しない条件を維持する。
    - 原因の記述は訂正する。供給経路ではなく、プログレッシブ HEVC 素材へ不要な `yadif` を掛けたエンコードが遅く、前方バッファの余裕を失わせていた。`yadif` 有り `speed=3.59x`、無し `speed=5.28x` の実測で確認した。
    - 実装: `src/util/PlaybackStartBuffer.ts`、`src/util/PlaybackStallDetector.ts`、`client/src/components/video/RecordedStreamingVideo.vue`、`client/src/components/video/VideoContainer.vue`、`doc/streaming-refresh.md`。
    - 期待値: WebKit / Chromium の各5分計測で停止0回。開始は数秒遅れるが、10bit HEVC素材では低負荷画質へ自動降格し、下限到達後は無限に降格しない。指示役が実測する。
    - 回帰テスト: `test/ut/playback-start-buffer.test.js`、`test/ut/playback-stall-detector.test.js`。

- **録画 M2TS-LL の WebKit 停止を修正し、ペーシングを緩和した**: 録画 M2TS-LL / MP4 / WebM の自動生成・テンプレート cmd を `-readrate 1.5 -readrate_initial_burst 45 -readrate_catchup 2` へ変更した。初期 45 秒バーストは維持し、実時間 1 倍固定で一度減ったバッファが回復できなかった問題へ、最大 1.5 倍の供給余力を追加した。録画 M2TS-LL では `lazyLoad: false` とし、mpegts.js の前方バッファ上限による HTTP 接続切断を起こさない。`autoCleanupSourceBuffer: true` と、30 秒遡った時に15秒遡りまで削除する設定で、再生済み領域だけを解放する。録画 m2tsll は Range/再接続で継続する配信ではなく、サーバーはレスポンス `close` を切断としてストリーム停止するため、lazyLoad の再接続では停止位置からシームレスに続かない。
    - 原因確認: WebKit 26 で30分録画を5分計測した際、停止4回、最長40秒。停止時にサーバーのストリーム数が0となり、約15秒後に同じストリームが作り直された。lazyLoad が前方30秒で読み込みを止め、接続切断として扱われた事実と一致する。
    - 実装: `src/util/RecordedStreamPacing.ts`、`client/src/components/video/RecordedStreamingVideo.vue`、`client/src/components/video/LiveMpegTsVideo.vue`、`config/config.yml.template`、`config/config-win.yml.template`。ライブ M2TS-LL は従来から lazyLoad 無し。
    - 期待値: WebKit / Chromium の各5分計測で停止0回、サーバーのストリームが途中停止しない、前方バッファ15秒以上。指示役が実測する。
    - M2TS-LL の `pipe:1` 出力に `-flush_packets 1` は追加していない。パケット単位 flush は書き出しを細切れにし、WebKit の `readyState` 揺れを悪化させうるため、既存の Node stdout/HTTP backpressure を維持した。
    - 回帰テスト: `test/ut/recorded-stream-pacing.test.js`、`test/ut/stream-profile-manage.test.js`。

- **シーク中の再生位置保存が 500 になる境界値を修正した**: サーバーは `position` / `duration` の NaN・Infinity・負値・0 以下を `400` の入力エラーとして返し、動画長を超える位置は動画長へ丸める。クライアントは duration が有限かつ正のときだけ通常保存・Beacon 保存を送る。`test/ut/playback-position.test.js` で境界値を固定した。

- **アップロードの日本語ファイル名を UTF-8 で保持するようにした**: Multer へ `defParamCharset: 'utf8'` を指定し、保存処理へ渡す元ファイル名はパス区切り・制御文字・Windows 禁止文字・予約名・長さを正規化する。実ファイルの一時名とは分離し、Windows のファイル名制約にも合わせた。実装は `src/util/UploadFileNameUtil.ts`、回帰テストは `test/ut/upload-file-name.test.js`。

- **encoded 動画アップロードの `video_file.startAt` 推定順を修正した**: TS 内の TDT/TOT と先頭 PTS、同じ録画へ紐付く元動画、番組開始時刻から録画開始マージンを引いた値、最後にファイル更新日時−動画長の順で採用する。既存 TS の `startAt` 意味は変更しない。推定根拠は `src/util/VideoStartAtResolver.ts` に切り出し、`test/ut/video-start-at-resolver.test.js` で固定した。

- **録画済み MP4 / WebM の音声切替を接続した**: m2tsll だけでなく encoded 配信でも ffprobe の音声一覧を取得し、`audioTrack` 付き URLで再配信する。m2tsll の tsreadex 内蔵切替と、生 TS / tsreplace の未設定 tsreadex 時の `dual_mono_mode` 経路は維持する。音声 ES 1 本の encoded 副音声はサーバー側 `pan` で分離する。現物の TS / tsreplace HEVC / MP4 の再生確認は実機作業として残る。

- **録画 M2TS-LL のレジュームで空 URL を mpegts.js へ渡す不具合を修正した**: `setPlaybackProfiles()` が DPlayer の内部 `video.src` (空文字または `blob:`) を優先して quality 配列へコピーしていた。DPlayer の設定 URLと現在 quality の URLを先に使い、画質切替で解決した URL は `options.video.url` と quality の両方へ同期するようにした。mpegts.js の生成入口でも空 URL を検出して初期化を中止し、エラーをログへ出す。共通 BaseVideo 経路のため、録画・ライブ M2TS-LLと録画 HLS のレジューム・シーク・画質切替を保護する。
    - **URL 解決は `src/util/PlaybackUrlUtil.ts` へ切り出した**。空文字・`undefined`・DPlayer 内部の `blob:` を候補から除外し、候補が無い場合は例外にする。
    - **回帰テスト**: `test/ut/mpegts-lifecycle-util.test.js`。

- **録画 M2TS-LL の途中再開で再生不能になる不具合を修正した**: レジューム・シークの `switchVideo()` は同じ video 要素を再利用するため、旧 mpegts.js を新側の `canplay` まで保持すると、遅延 cleanup の `detachMediaElement()` が新側の MediaSource まで外していた。録画側は `switchVideo()` を先にラップし、DPlayer が新 URL を `video.src` へ設定する前に、旧 mpegts.js の video 要素が同じ場合だけ破棄する。別要素を使う画質切替だけ旧側を `canplay` まで保持する。`SourceBuffer` の破棄後参照を防ぐ純粋関数と、破棄が URL 設定より先になる回帰テストを追加した。
    - 実装: `src/util/MpegTsLifecycleUtil.ts`、`client/src/components/video/RecordedStreamingVideo.vue`。
    - 回帰テスト: `test/ut/mpegts-lifecycle-util.test.js`。

- **録画 M2TS-LL / MP4 / WebM の配信ペーシングと EOF 回収を修正した**: 録画ファイル入力へ `-readrate 1 -readrate_initial_burst 45 -readrate_catchup 1.25` を追加した。初期 45 秒 (4 Mbps 換算で約 22.5 MB) は再生開始を早め、その後は実時間に制限するため、数倍速エンコードでブラウザが数百 MB を抱え込む問題を防ぐ。ライブの `-re` と録画 HLS のセグメント抑制は変更しない。mpegts.js の録画側は `autoCleanupSourceBuffer` と再生済み 30 秒保持を確認・維持した。
    - 正常な録画エンコーダ終了は `RecordedStreamBaseModel` が即時 `emitExitStream()` せず EOF として扱う。HTTP レスポンスの `finish` 後に keep タイマーとサーバーストリームを回収するため、実時間より速く読み切った時点での「再生中停止」ログと未送信データの切り捨てを防ぐ。異常終了・クライアント切断は即時停止する。
    - 実装: `src/util/RecordedStreamPacing.ts`、`EncodePresets`、`StreamProfileManageModel`、`RecordedCommandBuilder`、`RecordedStreamBaseModel`、録画 mp4/webm/m2tsll route、`RecordedStreamingVideo.vue`、両 config template。
    - ffmpeg 9 未満の自動フォールバックは行わない。手書き cmd は自動改変せず、古い ffmpeg では readrate 系を外すか `-re` へ置換する。

- **配信生成コマンドの optional map 引用を起動方式に合わせた**: `-map "0:s?"` / `-map "0:i:0x1ffe?"` の外側引用符はテンプレートと生成 cmd に残し、`ProcessUtil.parseCmdStr()` が直接 `spawn` の引数だけ外すようにした。tsreadex / rigaya のパイプを含むシェル起動時は引用符を保持するため、tsreadex 未設定の既定構成でも m2tsll が起動できる。m2tsll / HLS / MP4 / WebM の全配信生成経路を回帰テストで固定した。

- **10bit HEVC 録画を H.264 配信へ変換できない不具合を修正した**: `-profile:v high` / `main` の H.264 出力へ `-pix_fmt yuv420p` を付け、10bit (`yuv420p10le`) 入力を8bitへ明示変換する。`StreamProfileManageModel` の cmd 省略経路、`EncodePresets` の software/NVENC、両OSの stream template、録画 mp4/HLS/M2TS-LL とライブ配信を対象にした。QSV/VAAPI は既存の `format=nv12`、rigaya は `--output-depth 8` を維持する。HEVC Main10/HDR preserve の `StreamArgsUtil` は変更しない。
    - `EncodePresets` の録画 M2TS-LL software cmd に `-vf` が欠落していたため、`-flags +cgop -vf ...` へ修正した。これにより生成 M2TS-LL の0 byte終了も防ぐ。
    - `test/ut/stream-pixel-format.test.js` に生成cmdと両テンプレートの文字列検査を追加し、実ファイルを使った ffmpeg 起動確認も行った。

- **録画ストリーミングへ M2TS-LL を追加した**: `GET /api/streams/recorded/{videoFileId}/m2tsll` を追加し、録画 TS / encoded の stdout を `video/mp2t` としてディスクへ書かず配信する。`ss` (小数可)、`mode`、`profile`、`audioTrack` に対応し、録画中 TS は `TailStream` で末尾を追従する。
    - `stream.profiles.recorded.ts` / `.encoded` と `encodePresets` に `container: m2tsll` を追加した。encoded の rigaya 系は既存どおり `--seek %SS% -i %INPUT%` と `--avsync forcecfr --fps 30000/1001` を使う。
    - 録画詳細の配信選択、playback-options の m2tsll、mpegts.js 再生、VirtualTimeline、チャプター、音声切替、ARIB 字幕、実況コメントを接続した。非対応ブラウザーでは M2TS-LL を表示せず HLS へ誘導する。
    - tsreadex 経由の録画 TS は入力側で失われる ID3 を stdout 側へ再挿入する。`audioTrack=all` は主音声・副音声を同時配信し、mpegts.js 側で再接続せず切り替える。
    - 実装: `src/model/service/api/streams/recorded/{videoFileId}/m2tsll.ts`、`StreamApiModel`、`RecordedStreamBaseModel`、`EncodePresets`、`RecordedStreamingVideo.vue` ほか。回帰テストは録画プロファイル、コマンド、音声 map、認証 allowlist。
    - 録画 mp4 / webm / M2TS-LL の stdout 配信は `req.close` ではなくレスポンス切断を監視する。GET 本文受信完了を視聴者切断と誤認してストリームを停止する経路を塞いだ。

- **画質切替時のDPlayer例外とARIB字幕のcanvas競合を修正した**: DPlayerの切替完了処理は速度項目と音声項目の選択要素が必ず存在する前提で `dataset` を読む。`DPlayerEnhancer` の独自音声パネルで選択中項目が無くなると `quality_end` まで到達せず、ローディング解除や旧ストリーム後始末が止まっていた。
    - 独自音声項目へ EPGStation の `dataset.audioTrack` と、DPlayerが読む `dataset.audio` (`primary` / `secondary`) を併記し、現在値が一覧に無い場合も先頭項目を選択中にする。音声項目が1件以下で標準項目を残す場合も、選択中クラスを1つだけ維持する。速度項目も切替前に選択中を1つ保証する。
    - `quality_end` を1回だけ購読し、画質切替後に音声パネルが再構築されても選択状態を再適用する。EPGStation独自の音声切替は `audioTrack` / `onSelect`、DPlayer標準の画質復元は `audio` を使う別経路であり、同じ選択状態を両方へ渡すだけで二重切替は行わない。
    - 画質切替で新しいvideo要素が作られる間、幅または高さが0のaribb24 rendererへのID3/Cue入力とrefreshを抑制する。M2TS-LLは旧mpegts.jsだけをcanplayまで保持し、旧字幕rendererは新renderer生成後に破棄する。
    - 実装: `src/util/DPlayerAudioTrackUtil.ts`、`client/src/util/DPlayerEnhancer.ts`、`client/src/components/video/BaseVideo.ts`、`client/src/components/video/LiveMpegTsVideo.vue`。
    - 回帰テスト: `test/ut/dplayer-audio-track-util.test.js`。

- **細い回線で自動画質 fallback が停滞時にも働くようにした**: `VideoContainer` が `waiting` 回数、`currentTime` の無進行、`buffered` 残量を共通監視し、「直近 30 秒で低バッファの waiting が 3 回」または「再生中に 5 秒以上ほぼ無進行かつ残量 1 秒以下」で回線不足と判定する。自動 (おまかせ) 選択時だけ fallbackChain を低負荷方向へ進め、Resource Timing API のセグメント/パート取得実績が2件以上あれば実効帯域の中央値と `PlaybackProfile.videoBitrate` を比較して適切な段へ直接降格する。サンプル不足時は1段ずつ進め、fallback 後のクールダウンは 25 秒とする。明示画質は変更せず、通知は既存 snackbar を 1 回だけ使う。
    - 判定をブラウザー依存のない純粋関数 `src/util/PlaybackStallDetector.ts` へ切り出した。サーバ側 `src/util/` に置いたのは、クライアントの TypeScript を `dist` 経由で UT へ直接 import できないためで、クライアントから相対 import してライブ・録画 HLS / M2TS-LL / MP4 で共用する。
    - 実装: `client/src/components/video/VideoContainer.vue`、`client/src/components/video/BaseVideo.ts`。
    - 回帰テスト: `test/ut/playback-stall-detector.test.js`。

- **録画 HLS のシーク後の再開待ちを短縮した**: `waitForEnabled()` を初回即時 + 200ms 間隔へ変更 (タイムアウト 60 秒は維持)。既存の `switchVideo({ type: 'hls' })` 経路を使い、プレイヤー再生成を避ける。再生開始後の固定待ちは 500ms から 100ms へ短縮し、State 内の固定1秒待機も削除した。録画済み in-memory HLS は init + 1 セグメントで ready とし、ライブの ready 条件 (2 セグメント) は変えない。固定1秒分の短縮を見込む。
    - 実装: `client/src/components/video/RecordedHLSStreamingVideo.vue`、`src/model/service/stream/util/HLSMemoryStoreModel.ts`。
    - 回帰テスト: `test/ut/hls-memory-store-llhls.test.js`。

- **録画シークの絶対位置を秒未満まで保持する**: `ss` を整数から number (小数可) に変更し、クライアントの `VirtualTimeline` 位置をそのまま録画 HLS / MP4 / WebM のストリーム生成へ渡す。TS の byte seek と encoded の ffmpeg / rigaya seek の丸めを減らし、画質切替・範囲外シークでの巻き戻りを抑える。整数値の既存 URL は互換。
    - 実装: `api.yml`、`client/src/model/api/streams/StreamApiModel.ts`、`src/model/service/api/streams/recorded/{videoFileId}/{hls,mp4,webm}.ts`。

- **M2TS-LL の起動・切替を短縮し不安定化要因を除去した**: 保存ログでは `start stream` から Mirakurun 取得までは即時だが、tsreadex / ffmpeg の生成まで 0.4〜3.6 秒でばらついていた。TS の PAT/PMT は短周期のため、tsreadex 経由の自動生成コマンドだけ `-analyzeduration 200000 -probesize 200000`、tsreadex 無しは `-probesize 500000` とし、`-probesize` と `-fflags nobuffer` を `-i` より前へ移動した。出力側の `-flags low_delay` は前回の実測で不利益が確認できなかったため戻した。同一放送波・tsreadex 経由では最初の 300KB 出力が 3.9 秒から 3.3 秒へ短縮した (0/100000 は 2.8 秒だが PMT 検出前に走り出す危険があるため不採用)。mpegts.js は stash を有効のまま既定値と同じ `stashInitialSize: 64KiB` に固定し、音声・字幕の安定性を保つ。M2TS-LL の画質切替は DPlayer の旧 mpegts.js と字幕 renderer を新側の `canplay` まで保持し、保持は1本以下、新側準備後に旧側を停止する。新側の準備失敗時は10秒で旧側を残して新側を回収する。ライブ HLS も同じ旧ストリーム保持・失敗時回収を行う。実効改善は新待機判定の最大約1秒、旧側保持は新映像準備中の切断を防ぐ分を見込む。
    - 実装: `src/util/EncodePresets.ts`、`src/model/stream/builder/LiveCommandBuilder.ts`、`src/model/stream/StreamProfileManageModel.ts`、`client/src/components/video/BaseVideo.ts`、`client/src/components/video/LiveMpegTsVideo.vue`、`client/src/components/video/LiveHLSVideo.vue`、`client/src/model/state/onair/LiveHLSVideoState.ts`。
    - 回帰テスト: `test/ut/stream-command-builder.test.js`、`test/ut/stream-profile-manage.test.js`、`test/ut/encode-presets.test.js`。

- **ライブ受信を channelId 単位で共有した**: `LiveStreamSourceManageModel` が Mirakurun の service stream を1本だけ開き、画質・音声切替で増えるライブ配信へ `PassThrough` で分岐する。分岐後の `BroadcastTimeExtractor`、`BitCollectTransform`、`EitPresentCollectTransform`、ARIB 字幕変換、エンコード処理は配信ごとに独立し、無変換配信も同じ枝を使う。lease の `release()` は冪等で、参照0で枝と上流を閉じる。上流の `close` / `end` / `error` でも共有表から除去する。PAT/PMT は参加後の到着を待ち、リングバッファは持たない。録画・EPG更新の Mirakurun 利用は対象外。
    - 実装: `src/model/service/stream/manager/{ILiveStreamSourceManageModel,LiveStreamSourceManageModel}.ts`、`src/model/service/stream/base/LiveStreamBaseModel.ts`、`src/model/ModelContainerSetter.ts`。
    - サーバーログは新規接続 `get mirakurun service stream`、枝追加 `reuse mirakurun service stream`、参照解放 `release ... references: 0`、上流終了 `close shared mirakurun service stream` を出す。クライアントは `[EPGStation][quality-switch]` の `start` / `url-resolved` / `player-switch-requested` / `playback-ready` / `failed` を `console.debug` に出し、旧 video が表示中かをサイズ・接続状態・readyState・再生位置付きで追える。
    - 回帰テスト: `test/ut/live-stream-source-manage.test.js`。

- **ライブ in-memory HLS の Safari / iOS 再生停止を修正した**: ffmpeg の先頭 GOP が長いと `PART-TARGET` と実パート長が不整合になり、さらに途中で `PART-TARGET` が変化していた。先頭セグメントは通常 HLS のみで公開し、2 本目の実測から `PART-TARGET` を決定してストリーム中は固定する。公開パートは 85〜100% の範囲に制限し、範囲外セグメントは通常セグメントだけで配信する。パートが無い間は `PART-INF` / `PRELOAD-HINT` を出さない。対象はライブ単一音声のみ。録画済み・複数音声レンディションは従来どおり通常 HLS。
    - 実装: `src/model/service/stream/util/HLSMemoryStoreModel.ts`。
    - 回帰テスト: `test/ut/hls-memory-store-llhls.test.js`。

- **HTTP 圧縮と静的アセットキャッシュを追加した**: `compression` で HTML / CSS / JavaScript / JSON / SVG 等を圧縮し、HLS、ストリーム API、動画 API、socket.io、データ放送 / SNS WebSocket は除外する。`/assets/*` は `public, max-age=31536000, immutable`、`index.html` は `no-cache` とする。依存 (`compression` / `@types/compression`) は `package.json` と `package-lock.json` の両方へ反映済み。
    - 実装: `src/model/service/ServiceServer.ts`、`package.json`。
    - 回帰テスト: `test/ut/service-server-compression.test.js`。

- **cmd 省略時の live HLS を in-memory fMP4 出力へ変更した**: `%streamFileDir%` を使うディスク方式は明示 cmd の利用者向けに残し、既定生成 cmd は `-movflags empty_moov+default_base_moof+frag_keyframe -f mp4 pipe:1` と固定 GOP を使う。

- **live m2ts の mode=0 を無変換へ戻した**: 両テンプレートで `live-m2ts-unconverted` を m2ts 配列の先頭へ移動した。旧 URL / 外部プレイヤーの `?mode=0` が無変換になる一方、既存ユーザーの localStorage 保存番号は画質が変わる可能性がある。コード側で番号補正はしない。

- **録画済み in-memory LL-HLS が再生 6 分程度で止まる/位置が飛ぶ不具合を 2 つ修正した** (Safari/WebKit のネイティブ HLS で実測・再現): 約 9.8 分の録画 TS を `recorded-ts-hls-720p-avc` (libx264, in-memory LL-HLS) で再生したところ、363 秒地点で再生が完全に止まり (buffered 末尾・currentTime とも停止)、以後 60 秒待っても復帰しなかった。ログを追うと、エンコーダが録画末尾まで達して正常終了した直後に `delete in-memory HLS store` → `stop stream` が出ており、**エンコーダの正常終了がそのままストリーム全体の停止に結び付いていた**ことが原因と判明した。

    - **不具合 A (エンコーダ終了で、まだ再生していない末尾セグメントごとストアが消えていた)**: 録画済みのエンコードは実時間より速く進むため、再生が終わるより先に必ずエンコーダが終了する。従来は `RecordedStreamBaseModel.start()` が登録する `streamProcess.on('exit', ...)` が exit code を問わず一律 `emitExitStream()` を呼んでおり、`StreamManageModel` がこれを受けて `stream.stop()` → `HLSMemoryStoreModel.delete()` を実行していた。これにより、プレイヤーがまだ取得していない末尾のセグメントが (再生が終わっていなくても) 丸ごと失われていた。正常終了 (exit code 0) の場合はストリームを止めず、`HLSMemoryStoreModel.markEnded()` を呼んでストアへ「終端」を記録するだけに変更した (`RecordedStreamBaseModel.onStreamProcessExit()`)。`markEnded()` はプレイリストへ `#EXT-X-ENDLIST` を追加し、待機中のブロッキングプレイリスト要求・パート先行要求 (これ以上パートが来ないため自然には解決しない) をその場で解決する。ストア・ストリーム自体の破棄はクライアント切断や keep タイマー切れ (`StreamBaseModel.setStopTimer()`、15 秒) による通常の `stop()` に任せる。異常終了 (0 以外の exit code) は録り直しようがないため従来どおり即座に `emitExitStream()` する。
    - **不具合 B (保持窓の破棄基準が「最新から一定件数」のままで、Safari の先読み量と食い違っていた)**: `HLSMemoryStoreModel` は録画済みで直近 180 セグメントだけを保持し、`RecordedStreamBaseModel` は先行量 (`MAX_AHEAD_SEGMENT_NUM`) が 150 セグメントを超えたらエンコードを抑制していた。つまりプレイリストの先頭は定常状態で「取得位置 (`lastServedSeq`) − 30」付近になる。ところが Safari のネイティブ HLS は再生位置の約 50 秒先まで取得・バッファする (実測)。再生位置がプレイリストの先頭より手前になり、hls.js / Safari が保持範囲外と判定してライブエッジ (エンコード最新位置) へ強制シークしてしまう。先行量が 150 セグメントに溜まるまで数分かかるため「5 分ほど再生すると位置が飛ぶ」という本番側の報告と一致する。破棄基準を「最新からの件数」から「**再生位置 (`lastServedSeq`) から遡って一定量**」に変更した (`HLSMemoryStoreModel.trimOldSegments()`)。新設した `RECORDED_KEEP_BEHIND_SEGMENT_NUM` (120 セグメント ≒ 120 秒) は Safari の先読み量 (約 50〜60 秒) に巻き戻し操作の余裕を足した値。`lastServedSeq` が未判明な起動直後だけ、従来どおり件数ベース (`RECORDED_RETAIN_SEGMENT_NUM` = 180) を暫定基準にする。どちらの基準でも、**まだクライアントが取得していないセグメントは保持上限だけを理由に削除しない** (既存の挙動を維持)。ただし `lastServedSeq` が長時間進まない異常系でメモリを無制限に使わないよう、安全弁 `RECORDED_MAX_SEGMENT_NUM` (400 セグメント) を新設し、これを超えたら未取得でも破棄する。併せて `getPlaylistWindowNum()` (録画済みプレイリストに載せるセグメント数) を固定値ではなく `entry.segments.length` (保持している分すべて) に変更した (固定値 180 のままだと、保持基準の変更で実際の保持数が 180 を超えた場合にプレイリストの表示範囲だけが狭くなってしまうため)。`lastServedSeq` の更新元はセグメント・パートの実際の取得 (`getSegment()` / `getPart()`) のみで、プレイリスト取得 (`getPlaylist()` / `waitForPlaylist()`、ブロッキング要求・PRELOAD-HINT の先行要求を含む) では更新されないことを確認済み (取得位置が実際の再生位置より先走ることはない)。
    - **付随して見つけた不具合 (抑制の再開が想定より長引いていた)**: `RecordedStreamBaseModel.throttleEncodeIfTooFarAhead()` は超過量に比例した `pauseTime` (例: 200ms) を計算してログに出すが、実際の再開判定ループ (`resumeThrottle()`) は先行量が `RESUME_AHEAD_SEGMENT_NUM` (30) まで下がるか、固定値 `MAX_PACE_INTERVAL` (5000ms) が経過するまで 100ms 刻みで待ち続けていた。先行量は視聴の実時間経過でしか減らないため、`pauseTime` が短く計算された (超過がわずかな) 場合でも先行量は 30 まで下がりきらず、結果として**常に `MAX_PACE_INTERVAL` (5 秒) まで引き延ばされてから再開する**という、ログ (`pause encode 200ms`) と実際の挙動 (`resume encode ... elapsed 5001ms`) が食い違う状態になっていた。ループの上限をその都度計算した `pauseTime` (旧: 固定の `MAX_PACE_INTERVAL`) に変更し、比例制御が実際に機能するようにした。
    - 実装: `src/model/service/stream/util/HLSMemoryStoreModel.ts` (`markEnded()`、`trimOldSegments()`、`RECORDED_KEEP_BEHIND_SEGMENT_NUM` / `RECORDED_MAX_SEGMENT_NUM`)、`src/model/service/stream/util/IHLSMemoryStoreModel.ts`、`src/model/service/stream/base/RecordedStreamBaseModel.ts` (`onStreamProcessExit()`、`throttleEncodeIfTooFarAhead()`)。
    - 回帰テスト: `test/ut/hls-memory-store-llhls.test.js` (`markEnded` / `#EXT-X-ENDLIST` / 待機解決、`lastServedSeq` 基準の破棄、安全弁)、`test/ut/recorded-hls-memory-stream.test.js` (正常終了時にストアを削除しないこと、異常終了時は従来どおり、抑制の再開が `pauseTime` で行われること)。

- **M2TS-LL が再生開始直後に (数フレームで) 止まる不具合を修正した**: `StreamProfileManageModel.buildCmd()` の m2tsll は tsreadex 有無どちらでも文字スーパー (相乗りサービスの PID `0x138`、ffmpeg 上は PTS の無い `bin_data` / `private_stream_2`) を `-map "0:d?"` (tsreadex あり) または `-map 0` (tsreadex なし) で拾ってしまっていた。PTS の無いストリームが混ざると mpegts muxer がインターリーブ待ちで停止する (実測: ffmpeg 9.0.1、libx264 は 161 フレーム出力済みなのに mux 済みは frame=5 のまま、5 秒間隔の字幕ダミーの周期でしか進まない)。

    - tsreadex 経由: `%AUDIOMAP% -map "0:s?" -map "0:d?" -c:s copy -c:d copy` → `%AUDIOMAP% -map "0:s?" -c:s copy` (`-map "0:d?"` / `-c:d copy` を除去)。
    - tsreadex 無し: `-map 0` → `-map 0:v:0 -map 0:a -map "0:s?" -map "0:i:0x1ffe?" -c:s copy -c:d copy`。ID3 timed metadata (PID `0x1FFE`、入力側で `arib-subtitle-timedmetadater` が挿入済み) だけを `-map "0:i:0x1ffe?"` でピンポイントに拾い、文字スーパーを含む `0:d?` の一括 map はしない。
    - `-map "0:d?"` を外すと実時間で正常に流れることを確認済み (実測: 15 秒で 6.9MB / 402 フレーム)。
    - **hls (ディスク方式) は今回変更していない**。同じ `-map 0` / `%AUDIOMAP% ... -map "0:d?"` を使っており理論上は同じ問題を抱えうるが、ディスクへセグメント書き出しする hls はリアルタイムの pipe mux (m2tsll) と挙動が異なる可能性があり、実測で確認できていないため現状維持とした。問題が起きた場合は同様の対処を検討する。
    - 実装: `src/model/stream/StreamProfileManageModel.ts` の `buildCmd()`。回帰テスト: `test/ut/stream-preset-registry.test.js`。

- **tsreadex 経由の m2tsll で ARIB 字幕が消える不具合を修正した**: DPlayer (tsukumijima フォーク) は mpegts.js の `TIMED_ID3_METADATA_ARRIVED` からしか ARIB 字幕を受け取らない。`LiveStreamBaseModel.start()` は従来エンコード**前**の TS に `ID3MetadataTransform` (arib-subtitle-timedmetadater) で ID3 (PID `0x1FFE`) を挿入していたが、**tsreadex がこの PID を落とす**ため字幕が一切表示されなくなっていた。

    - tsreadex 正規化済み (`isNormalizedByTsreadex === true`) かつ出力コンテナが mpegts (m2ts / m2tsll) のときだけ、入力側への ID3 挿入をやめ、**エンコード後の TS (`streamProcess.stdout`、ARIB 字幕 ES を `-c:s copy` 済み) へ `ID3MetadataTransform` を挿入し直す**。`getStream()` はこの Transform を返す。
    - mp4 / webm / HLS (ディスク・in-memory とも) は対象外。in-memory HLS は別経路 (`AribId3Extractor`) が担っており、tsreadex を通しても影響しない (fMP4 パッケージング前のエンコード前 TS から ID3 を抜き取る方式のため)。
    - コンテナの判定は cmd 文字列の正規表現ではなく、`ILiveStreamBaseModel.LiveStreamOption` に `container: StreamContainer` を追加し、`StreamApiModel` の各 `startLive*Stream()` が呼び出し時点で確定しているコンテナ種別をそのまま渡す方式にした。
    - 実装: `src/model/service/stream/base/LiveStreamBaseModel.ts` (`useOutputSideId3()`、`id3OutputTransform`)、`src/model/service/stream/base/ILiveStreamBaseModel.ts`、`src/model/api/stream/StreamApiModel.ts`。

- **`audioTrack=all` を追加し、tsreadex 経由の m2tsll では主音声・副音声を再接続無しで切り替えられるようにした**: tsreadex (`-a 13 -b 7`) を通すと TS は常に「映像 + 音声 2 本 (0x110 = 主 / 0x111 = 副)」になる。mpegts.js (tsukumijima フォーク) は音声 ES が 2 本あれば `switchPrimaryAudio()` / `switchSecondaryAudio()` で再接続無しに切り替えられるが、従来の EPGStation は「audioTrack を変えた url へ差し替えて読み直す」方式 (画質切替と同じ経路) しか持っていなかった。

    - `AudioTrackUtil.replacePlaceholders()` に `audioTrack: 'all'` を追加。tsreadex 正規化済みのときだけ `%AUDIOMAP%` を `-map 0:v:0 -map 0:a:0 -map 0:a:1` に展開し、主音声・副音声の両方の ES を同時に配信する。tsreadex 無しで `all` が来た場合はデュアルモノラルの 1 ES しか無く分離できないため `main` と同じ扱いにする。
    - **tsreadex 正規化済みで `audioTrack` が未指定の場合、index 0 (主音声 ES) を明示的に選ぶ**ように修正した (不具合 3)。従来は tsreadex 正規化済みでも未指定時に `%AUDIOMAP%` が空文字列になり、m2tsll の cmd (`-map 0` を持たない) では映像・音声が 1 本も map されず外部プレイヤー・旧 URL からの再生で映像も音声も出なかった。
    - サーバーは `PlaybackApiModel` が `PlaybackProfile.embeddedAudioSwitch: Partial<Record<'m2ts'|'m2tsll'|'mp4'|'webm'|'hls', boolean>>` を新たに返す。判定は該当コンテナの実プロファイルの cmd (cmd 省略時は `StreamProfileManageModel` が生成した後の cmd、`IStreamPresetRegistry.resolveProfileCmd()` で取得) が `%TSREADEX%` と `%AUDIOMAP%` を両方含み、コンテナが m2tsll のときだけ true。**hls は当面 false 固定** (fMP4 パッケージャが複数音声トラックに未対応。TODO: 別タスクで対応する)。
    - クライアント (`LiveMpegTsVideo.vue`) は再生中モードの `embeddedAudioSwitch.m2tsll === true` のとき、配信 url を `audioTrack=all` で開き、音声パネルの選択は再接続せず `dp.plugins.mpegts.switchPrimaryAudio()` / `switchSecondaryAudio()` を直接呼ぶ。画質切替で mpegts.js インスタンスが作り直された直後 (新インスタンスは常に主音声から始まる) は、選択中が副音声なら再適用する。`embeddedAudioSwitch` が false / 不明なモードでは従来どおりの再接続方式にフォールバックする。
    - API: `api.yml` の `StreamAudioTrack` (`audioTrack` クエリ) の説明と `PlaybackProfile` スキーマ、`api.d.ts` の `AudioTrackSpecifier` / `PlaybackProfile` を更新。
    - 回帰テスト: `test/ut/audio-track-util.test.js` (`all`、tsreadex 正規化済みで未指定時の既定値)、`test/ut/playback-api-model.test.js` (`embeddedAudioSwitch` の判定)。

- **HLS-LL でも主音声・副音声を同時配信し、再接続無しで切り替えられるようにした**: in-memory HLS (fMP4) の `Fmp4Packager` は moof 直下の最初の traf しか見ない単一トラック前提だった。`audioTrack=all` (tsreadex 経由) で ffmpeg が「映像 + 音声 2 本」の fMP4 を出す場合に、trak ごとへ分解して配信できるようにした。

    - `Fmp4Packager` が init (moov) の trak 構成を見て音声 2 本以上を検出すると、trak ごとの init (他 trak と mvex/trex の他エントリを除いて再構成) と、trackId 別の moof + mdat を切り出して `multiTrack` / `trackInit` / `trackPart` / `trackSegment` イベントで通知する。**音声 trak が 1 本のとき (従来構成) は分解せず、出力を 1 バイトも変えない**。ARIB 字幕の `emsg` は映像ロールのパート先頭にだけ付ける。
    - `HLSMemoryStoreModel` はロール (`v` / `a0` / `a1`) ごとにエントリを持てるようにし (キーは `${streamId}:${role}`、role 省略時は従来どおり `${streamId}`)、`getMasterPlaylist()` で `#EXT-X-MEDIA:TYPE=AUDIO` 2 本 + 映像レンディションのマスタープレイリストを返す。URL は `stream{id}.m3u8` (マスター) / `stream{id}v.m3u8` / `stream{id}a0.m3u8` / `stream{id}a1.m3u8` / `stream{id}{role}-init.mp4` / `stream{id}{role}-{seq}.m4s`。ルーティングは `ServiceServer.serveInMemoryHLSFile()`。
    - **マスタープレイリストの `CODECS` は必須**。書かないと Safari のネイティブ HLS が「映像レンディション + 別音声レンディション」を再生できない (実測: WebKit 26 で `video.audioTracks` に主音声・副音声の 2 本が見えているのに `currentTime` が 0.4 秒から進まない)。値は配信中の init セグメント (moov の stsd → avc1 / hvc1 / mp4a) から実際に読む (`src/model/service/stream/llhls/Mp4CodecUtil.ts`)。`BANDWIDTH` は配信済みセグメントの実測から見積もる。
    - **複数音声トラックのレンディションは LL-HLS にしない** (`#EXT-X-PART` / `#EXT-X-PRELOAD-HINT` を出さない)。パート付きで配ると Safari のネイティブ HLS が音声レンディションを先頭セグメントまでしか取得せず、映像だけ先へ進んで再生位置が止まる (実測: WebKit 26 で `currentTime` が 0.45 秒のまま `readyState=2`)。通常の HLS (1 セグメント ≒ 1 秒) にすると両エンジンで正常に再生できる。**単一音声のライブ配信は従来どおり LL-HLS のまま**。
    - `EncodePresets` が生成するパイプ入力の cmd (ライブ・録画 TS) にも `config.tsreadex` 設定時は tsreadex の前段を付けるようにした (これらは元々 `%AUDIOMAP%` を持つため、これで `all` が効く)。
    - `PlaybackProfile.embeddedAudioSwitch.hls` は「実 cmd が `%TSREADEX%` と `%AUDIOMAP%` を両方含み、かつ in-memory HLS (`%streamFileDir%` を含まない)」のとき true。クライアント (`LiveHLSVideo.vue` / `RecordedHLSStreamingVideo.vue`) はこのとき `audioTrack=all` で開き、切替は**再接続せず** hls.js なら `hls.audioTrack`、Safari のネイティブ HLS なら `video.audioTracks[i].enabled` で行う (`client/src/util/HlsAudioTrackUtil.ts`)。画質切替・シークでストリームを作り直した後は選択中の音声を選び直す。
    - **主音声を選んでいる間は `embeddedAudioSwitch` が未取得でも `audioTrack=all` で開く**。`playbackProfiles` はプレイヤー生成後に非同期で届くため、最初の URL を組む時点では空のことが多い (そのまま `main` で開くと二音声にならない)。サーバーは tsreadex を通さない cmd では `all` を `main` として扱うので、どの構成でも安全。
    - 実測 (ローカル、tsreadex + libx264 の in-memory HLS): Chromium (hls.js) は 60 秒間で 61.7 秒ぶん再生し、副音声へ切り替えた後は副音声レンディション (`a1`) だけを取得。WebKit 26 (Safari と同じネイティブ HLS) は 60 秒間で 60.8 秒ぶん再生し、`video.audioTracks` の enabled が主音声 → 副音声へ切り替わる。どちらも切替でストリームの張り直しは発生しない。
    - 回帰テスト: `test/ut/fmp4-packager.test.js` (複数 trak の分解、2 trak 入力での出力不変)、`test/ut/hls-memory-store-llhls.test.js`、`test/ut/hls-memory-store-multi-audio.test.js` (CODECS、レンディションが LL-HLS にならないこと、単一トラックは LL-HLS のまま)、`test/ut/encode-presets.test.js`、`test/ut/playback-api-model.test.js`。

- **macOS Safari 26 以降で M2TS-LL (mpegts.js) を無効化していたのをやめた**: `StreamSupportUtil.checkM2TSLLSupport()` は「macOS Safari 26 以降は mpegts.js ライブ再生で映像が停止する」として HLS へ誘導していたが、これは 2026-09-10 に `mpegts.js` を tsukumijima フォーク (音声タイムスタンプのギャップ補完が Safari でも有効) へ固定する前の症状だった。WebKit 26 (Safari と同じエンジン) でライブ M2TS-LL を 6 分間連続再生し、停止なし (360 秒で 360.5 秒ぶん再生、最大停止 2 秒) を実測したうえで判定を削除した。iOS / iPadOS 26 以降のホーム画面 Web App (standalone) の無効化は従来どおり残す。

- **録画の再生位置が一度も保存されていなかった** (`PUT /api/videos/{videoFileId}/playback-position` が毎回 500): `WatchHistoryDB.upsert()` は `insert().orUpdate()` (ON CONFLICT) で原子的に upsert するが、TypeORM は既定 (`updateEntity(true)`) で挿入後に生成列を読み戻そうとする。ON CONFLICT で既存行の更新になった場合は挿入 id が無いため `Cannot update entity because entity id is not set in the entity.` で失敗していた。`.updateEntity(false)` を付けて読み戻しを止めた (戻り値は直後の `findByVideoFileId()` で読み直しているため不要)。

    - 既存の単体テストは擬似コネクションを使っており、また `:memory:` の DataSource では**同じ接続で直前に INSERT していると SQLite の `last_insert_rowid()` がその id を返し続ける**ため検出できなかった。回帰テストは一時ファイルの DB へ既存行を入れてから**別の接続で** upsert する形にした (`test/ita/watch-history-upsert-sqlite.test.js`)。

## 2026-09-09

- **配信経路に tsreadex を組み込み、放送側の音声構成の変化で再生が壊れないようにした**: 二か国語放送は「1 つのステレオ ES の左右に主音声・副音声」を入れるデュアルモノラルで送られ、番組が切り替わると PMT の音声構成そのものが変わる。ffmpeg / mpegts.js はこの動的な変化を扱えない。tsreadex を前段に置けば対象サービスの抽出・映像/音声 PID の固定・デュアルモノラルの分離・欠落音声の補完が行われ、以降は「映像 + 音声 2 本」の固定構造になる。**同梱 `config.yml` は tsreadex の例をコメントアウトしたまま置いており、実際には一度も使われていなかった**。

    - **`config.tsreadex` を設定したときだけ**、`cmd` を省略した配信プリセット (ライブ・録画 TS) の前段へ `%TSREADEX% -x 18 -n -1 -a 13 -b 7 -c 5 -u 5 - | ` を自動で入れるようにした (`StreamProfileManageModel`)。tsreadex は同梱していないため、無条件に挟むと実行ファイルが無い環境で配信が起動しなくなる。録画ファイル入力 (encoded) は放送 TS ではないので対象外。
    - **`-b` は `5` ではなく `7` を使う**。`-b 5` は「第 2 音声が無ければ**無音の AAC** を挿入」、`-b 7` は「第 2 音声が無ければ**第 1 音声をコピー**」(どちらも `+4` のモノラル→ステレオ化込み)。**実測**: EPG が二か国語 (`componentType` = 0x02、`langs` = `["jpn","eng"]`) と言っている番組でも、実際の AAC がデュアルモノラルでない放送局があり、`-b 5` では副音声が **-91.0dB (完全な無音)** になった。`-b 7` では主音声と同じ **-28.4dB**。第 2 音声が実在する放送では `-b 5` / `-b 7` に差が無いことも別局で確認済み。副音声を選んだまま二か国語番組が終わるケースもこれで無音にならない。
    - **tsreadex を通すと副音声の選び方が変わる**。デュアルモノラルは既に 2 本の音声 ES へ分離されているため `-dual_mono_mode sub` では選べず、`-map 0:a:1` で 2 本目の ES を選ぶ必要がある。`AudioTrackUtil.replacePlaceholders()` へ `isNormalizedByTsreadex` を足し、`LiveStreamBaseModel` / `RecordedStreamBaseModel` が**置換前の cmd に `%TSREADEX%` が含まれるか**で判定して渡すようにした (`%TSREADEX%` の置換より先に判定する)。`RecordedStreamBaseModel` には `%TSREADEX%` の置換自体が無かったので合わせて追加した。
    - **`-map 0` と `%AUDIOMAP%` は併記できない** (ES が二重に出力される)。tsreadex を通す場合の m2tsll / ディスク HLS は `-map 0` をやめ、`%AUDIOMAP% -map "0:s?" -map "0:d?"` で映像・選択した音声・ARIB 字幕・データ放送を明示的に通す。**optional map の `?` はシェルの glob 文字**なので引用符で括る (`cmd` に `|` があるとシェル経由で実行されるため)。
    - 実測に使ったのは本番環境の Mirakurun (CS)。二か国語番組から通常番組への切り替わりを跨いで 14 分録り、tsreadex 出力の音声 ES が PID `0x0110` / `0x0111` の 2 本で固定されたまま (追加・消滅なし) であること、主音声・副音声が境界の前は別内容 (差 -31.4dB)、後は同一内容 (差 -66.1dB) になることを確認した。

- **自動生成された配信コマンドでは音声トラックの切り替えが一切効いていなかった**: `config.yml` の配信プリセットで `cmd` を省略すると `StreamProfileManageModel.buildCmd()` が ffmpeg コマンドを組み立てるが、そこに `-dual_mono_mode main` を**直書き**していたため、`AudioTrackUtil.replacePlaceholders()` が展開する `%DUALMONOMODE%` / `%AUDIOMAP%` / `%AUDIOFILTER%` が 1 つも存在しなかった。ストリーム API 側は `audioTrack` を受け取って渡していたので、UI で副音声を選んでも黙って主音声のまま再生されていた。

    - 対象は `cmd` を省略した全プリセット (同梱 `config.yml` の m2tsll / m2ts / mp4 / webm がこれに当たる)。`cmd` を明示している HLS プリセットだけがプレースホルダを持っていたため、**HLS では副音声を選べるが m2tsll では選べない**という状態だった。
    - `buildCmd()` の生成物をプレースホルダ入りへ差し替えた。**`-map 0` で全 ES を通す container (m2tsll / hls) には `%AUDIOMAP%` を入れない** — `-map 0` と `-map 0:v:0 -map 0:a:<n>` を併記すると ES が二重に出力されるため。これらは `%DUALMONOMODE%` + `%AUDIOFILTER%` だけで、デュアルモノラルの主音声・副音声を切り替える。
    - 回帰テスト: `test/ut/stream-preset-registry.test.js` (生成 cmd がプレースホルダを持ち `-dual_mono_mode main` を含まないこと、m2tsll に `%AUDIOMAP%` が入らないこと)。

- **Mirakurun の `audios[]` (音声 ES 一覧) を捨てずに保存し、ライブでも実データで音声を選べるようにした**: `ProgramDB.createProgramValue()` は `audios[]` から `isMain` の 1 件だけを取り出して `audioSamplingRate` / `audioComponentType` に入れ、残りを捨てていた (コードにも `TODO 複数音声データに対応する` が残っていた)。このため二か国語放送かどうか、副音声の言語が何かをサーバーもクライアントも知る手段が無く、ライブの音声切替 UI は**主音声・副音声の 2 択を常に決め打ちで出していた**。

    - `program` テーブルへ `audios` (text) を追加し、Mirakurun の `audios[]` を JSON 文字列で保持するようにした (`componentType` / `componentTag` / `isMain` / `samplingRate` / `langs`)。マイグレーションは sqlite / mysql 両方。既存の `audioSamplingRate` / `audioComponentType` は互換のためそのまま残す。
    - 読み出しは `src/util/ProgramAudioUtil.ts` (壊れた JSON・想定外の形を弾く純粋関数)、音声トラック一覧の組み立ては `src/util/ProgramAudioTrackUtil.ts`。番組表 API (`ScheduleProgramItem.audios`) にも載せた。
    - ライブ用に `GET /api/channels/{channelId}/audio-tracks` を追加した。放送中番組 (EIT[p/f] 反映済み) の音声 ES から一覧を作る。**デュアルモノラル (`componentType` = 0x02) の ES 1 本は主音声・副音声の 2 件へ展開し**、複数音声 ES はそれぞれ独立した音声として `-map 0:a:<n>` 用の index を振る。通常のステレオ放送は空配列を返して切替 UI 自体を出さない。
    - クライアントは `LiveHLSVideo.vue` / `LiveMpegTsVideo.vue` の両方がこの API を使う。**番組情報が取れない放送局のために、一覧が空だったときだけ従来の主音声・副音声 2 択へ落とす** (EPG を持たない局でも副音声を試せるようにするため)。m2tsll は画質切替と同じ経路 (`switchQuality`) で `audioTrack` を変えた url へ読み直す。
    - 言語表記は `langs` から出す (`主音声 (日本語)` / `副音声 (英語)`)。知らない言語コードはコードのまま表示する。

- **`LiveCommandBuilder` / `RecordedCommandBuilder` が音声・字幕・データ放送を落としていた**: どちらも DI へは登録されているが現時点でどこからも呼ばれていない (`ModelContainerSetter.ts` の bind のみ)。生成していたコマンドは `%FFMPEG% -i pipe:0 <映像引数> -f mpegts pipe:1` で、**`-c:a` も `%AUDIOMAP%` も無く**、rigaya 系の経路 (`NVEncC ... -o - | ffmpeg -c copy`) には音声の指定自体が無かった。このまま配線すると音声が消えるか、副音声を選べない配信になる。

    - `StreamArgsUtil.buildFfmpegAudioArgs()` を追加し、両 builder が `%DUALMONOMODE%` / `%AUDIOMAP%` / `%AUDIOFILTER%` 入りの音声引数を出すようにした。ライブは `-map 0 -c:s copy -c:d copy` で ARIB 字幕・データ放送も通す。
    - rigaya 系は既存の `EncodePresets` と同じ流儀に揃えた (`--audio-copy --output-format mpegts -o - |` で音声をコピーのまま流し、後段の ffmpeg で aac 化する)。`--audio-filter` は `--audio-copy` と併用できないため、音声の加工は後段へ寄せる。

- **`mpegts.js` を tsukumijima フォークへ固定した**: 本家 (npm `mpegts.js@1.8.0`) には Safari 向けの実運用修正が入っていない。フォーク (`github:tsukumijima/mpegts.js#bf4e49d0`) は本家 master をマージ済みの 1.8.0 相当で、次の 2 点が追加されている。

    - `remux/mp4-remuxer.js`: 音声タイムスタンプのギャップを無音フレームで埋める処理が `!Browser.safari` で無効化されていたのを撤去した。無効化されているとタイムラインが少しずつ縮んで累積し、**Safari 26.5 以降で再生が止まる**。
    - `core/mse-controller.js`: ライブでは `MediaSource.duration` を `Infinity` に設定する。
    - **ブランチ参照ではなくコミット SHA で固定する** (フォーク側に push があると lockfile の integrity が壊れて CI が落ちるため)。フォークは `dist/` をコミットしているので git 参照のままインストールできる。`client/.npmrc` へ `allow-git=all` を追記した (npm 11 系の依存元制限で `github:` 参照が拒否されるため。ルートの `.npmrc` は client のインストールでは読まれない)。

## 2026-09-05

- **録画再生の HLS エンコードを再生位置へ近づけてから再開するようにした**: 先行量が 150 セグメントを超えたとき、ブラウザの取得位置が 30 セグメント先まで近づくのを待ってから標準出力の読み出しを再開する。取得が止まった場合も 5 秒で再開するため、LL-HLS の更新停止によるデッドロックは防ぐ。

- **録画再生の HLS エンコード抑制をブラウザの先読みと連動させた**: サーバーはブラウザが取得した最も新しいセグメントを先読み基準として保持し、バッファ補充などで古いセグメントを再取得しても基準を後退させないようにした。これにより、先読み上限到達時の一時停止が解除されてエンコードがバーストする挙動を防ぐ。

- **録画再生の HLS 先読み不足とライブ端へのスキップを抑えた**: 録画済み HLS の先行上限を保持窓約 180 秒の直前となる約 150 秒へ広げ、hls.js の先頭開始と最大 180 秒のバッファを指定した。更新中プレイリストには再生開始位置を先頭へ固定する `EXT-X-START` を追加し、Safari / hls.js が生成済みの末尾へ移動しにくくした。ライブ HLS の設定は変更していない。

- **録画再生画面とシリーズ詳細の録画一覧で、シリーズ内の並び順を切り替えられるようにした**: Next Up パネルのシリーズタブにある 1 話順・最新話順の設定をシリーズ詳細画面でも共有し、シリーズ内の録画一覧を同じ順序で表示できるようにした。設定はブラウザの保存領域へ保持する。

- **シリーズ画面の並べ替え条件を画面遷移後も維持するようにした**: 並べ替え項目と昇順・降順をブラウザの `localStorage` に保存し、シリーズ画面へ戻ったときに復元するようにした。URL query に並べ替え条件が指定されている場合は、保存値より URL を優先する。

- **SNS 投稿パネルの Misskey メディアが Referer で 403 になり、絵文字・アバター・添付画像が一切表示されていなかった**: Misskey のメディアサーバー (`media.misskeyusercontent.jp` / `proxy.misskeyusercontent.jp` 等) は Referer 付きのリクエストをホットリンクとみなして 403 を返す (実測: Referer 無し 200 / Referer 付き 403)。タイムラインの本文中のカスタム絵文字、リアクション絵文字、投稿者アバター、添付画像のすべてが対象で、画面には代替表示だけが並んでいた。

    - **個々の `<img>` / `v-img` へ `referrerpolicy="no-referrer"` を付けるだけでは直らない**。ブラウザは `src` が設定された時点でリクエストを開始するため、後から属性が付いても間に合わず Referer 付きで飛ぶ (実測: `referrerPolicy` を先に設定すれば成功、`src` を先に設定すると失敗)。`v-img` は内部で `img` を生成するのでテンプレートの記述順でも制御できない。**DOM を後から覗くと属性は付いて見えるため、属性の有無では判定できない** (`naturalWidth > 0` で見ること)。
    - `client/index.html` の `<head>` へ `<meta name="referrer" content="no-referrer" />` を入れ、ページ全体の既定ポリシーとして固定した。EPGStation サーバー自身は Referer を一切参照していない (`src/` に `referer` / `referrer` の参照が無いことを確認済み) ため、自前のリソース取得への影響は無い。各コンポーネントに付けた `referrerpolicy` 属性は意図の記録として残してある。
    - 実測 (playwright WebKit / `devices['iPhone SE']`、本番サーバーを `/api` へプロキシした dev サーバー経由): SNS 由来の画像 79 枚中、読み込めていたのは 7 枚だけだったのが 79 枚すべてになり、4xx はゼロになった。

- **SNS 投稿パネルを 320px 幅で操作できるようにした**: 視聴画面の右パネルは狭い縦持ちだと実効高さが 286px しか無く (iPhone SE 320x568)、タイムラインは操作行だけで 110px 以上を使っていたためノートが 1 件も読めなかった。また `v-menu` の中身が狭端末で横へはみ出していた。

    - **`v-menu` の中の `v-card` に `max-width` を直書きしない**。`v-card` の `max-width` prop は Vuetify がインラインスタイルとして書き込むため、共通クラス `.menu-card` の `max-width: calc(100vw - 32px)` より必ず強くなり、狭端末で縮まなくなる。希望幅は `width` (別プロパティなので `max-width` と競合しない) を CSS クラス側で持たせる。`v-menu` の中身は `document.body` 直下へテレポートされるため、**この幅指定クラスはコンポーネントのルートセレクタにネストさせず top-level に定義する**。対象は絵文字ピッカー・MFM 装飾ピッカー (`SnsPostPanel.vue`)、ハッシュタグプリセット (`SnsHashtagField.vue`)、Misskey オプション (`SnsMisskeyOptions.vue`)、リアクション絵文字ピッカー (`SnsTimelineNoteCard.vue`)。
    - **タイムラインの操作行を狭端末 (`$vuetify.display.smAndDown`) で畳んだ** (`SnsTimelinePanel.vue`)。アカウントが 1 つしか無いときはアカウント選択の `v-chip-group` を出さず (投稿タブ側の選択で分かる)、Misskey のタイムライン種別とチャンネルの 2 つの `v-select` はアイコンボタン + メニューへ収めた。操作 (アカウント切替・種別切替・チャンネル選択) はすべて残してある。実測で操作行が 110px 以上 → 16px になり、320x568 でもノートが 1 件フル表示されるようになった。
    - `.tab-row` (`SnsPostPanel.vue`) を `flex-wrap: wrap` にし、タブトグルとアカウント選択に `flex-basis` を与えた。**ビューポート幅の `@media` ではなく `flex-wrap` にしてある** — このパネルの実効幅は視聴画面のレイアウト (分割表示・サイドパネル幅) 次第でビューポート幅と一致しないため。
    - キャプチャの操作ボタン 5 つ (`SnsCaptureAttachment.vue` の `.capture-actions`) に `density="compact"` を付け `flex-wrap: nowrap` にした (折り返すとカードの高さが行数分伸びる)。320px 幅で 1 行 290px に収まることを実測で確認済み。
    - `.reactions` (`SnsTimelineNoteCard.vue`) の `flex-basis` を `auto` → `0%` にした。`auto` だと「折り返さなかった場合の幅」が wrap 判定の基準になり、リアクションが多いときに `.actions` が行から押し出されていた。
    - `.add-row` (`SnsHashtagPresets.vue`) のボタンへ `flex: 0 0 auto` を明示し、入力欄が先に縮むようにした。

- **SNS タイムラインが長時間の視聴で固まる件と、ノートの重複・O(n^2) を直した** (`SnsTimelinePanel.vue`): `notes` 配列に上限が無く、Misskey の WebSocket が新着を `unshift()` し続け、無限スクロールの `loadMore()` も `push()` し続けるため、数千件まで膨らんで描画が詰まっていた。

    - 保持上限を 500 件にした。ただし**ユーザーが下へスクロールして古いノートを読んでいる最中に消えないよう、リストが先頭付近 (`scrollTop <= 40px`) にあるときだけ末尾を切り捨てる**。下へスクロールしている間は見送り、先頭へ戻った次の新着で追いつく。切り捨てた後は `cursor` で続きを辿ると穴が空くため `hasMore = false` にする。
    - `pollBluesky()` が新着ごとに `notes.find()` を回していて O(n^2) だったのを、`id -> note` の Map を 1 回組み立てて引く形にした。
    - WebSocket の `onNote` に重複 id のチェックが無く、同じ note が二重に届くと `:key` が重複していたため、取り込み前に既存 id を弾くようにした。

## 2026-09-04

- **番組表の現在時刻導線とキーボード操作を改善した**: KonomiTVの番組表UIを参考に、番組表の右下へ常時表示する現在時刻ボタンを追加した。現在表示中なら再取得せず現在時刻の30分前へ滑らかにスクロールし、過去・未来の表示中なら表示条件を保ったまま現在の番組表へ戻る。現在時刻線はテーマ色、先頭の丸印、影を備え、操作を遮らない装飾要素として表示範囲外では非表示にした。番組セルと放送局ヘッダーへキーボード操作、読み上げ用ラベル、フォーカス表示を追加し、タッチ端末では放送局ヘッダーのホバー効果を出さない。モバイルの放送局ヘッダーはロゴと操作領域を確保するため最低28pxにした。

- **番組表の番組セルを可視領域周辺だけDOMへ接続するようにした**: 従来は取得した時間帯・全放送局の番組セルを最初にすべて生成して `.programs` へ接続し、`guideMode` に応じて `display: none` を切り替えていた。長時間表示や無限スクロール後は画面外のセルもDOMツリーに残り続け、レイアウト・スタイル計算とスクロールイベントの負荷が増えていた。セルのデータと生成済み要素は `GuideState` に保持したまま、縦方向は可視領域の前後3時間、横方向は前後1画面分だけ `.programs` へ接続し、範囲外へ出た要素は切断する仮想化へ変更した。絶対配置の座標とコンテナ全体の寸法は変えないため、タイムライン、スクロール位置復元、末尾の追加読み込み、単局週間表示、番組クリックは従来どおり動く。`all` / `sequential` を含む既存の表示モードはセルの `hidden` 状態として維持し、DOM接続範囲とは独立させた。スクロール時の表示範囲計算とDOM更新は `requestAnimationFrame` で1フレーム1回に集約し、iOSの範囲外スクロール抑止と縦横ヘッダー同期は既存挙動を維持する。

- **自動画質のフォールバックを全画質段階・低負荷方向限定へ拡張した**: 従来は候補が最大 3 件で、現在の選択より高い解像度・品質へ戻る可能性があり、録画再生では解決済み preset id を表示する都合で「おまかせ」から開始しても自動フォールバックが無効になっていた。自動選択時は、その配信方式で利用可能な全プロファイルから現在値より低い候補だけを解像度、品質区分、映像ビットレートの順に並べ、再生エラーが起きた場合だけ 1 段ずつ試す。回線変化や一時的な `waiting` だけでは切り替えず、自動昇格もしない。切替 URL の生成自体が失敗した場合も次の低い候補へ進む。手動選択後は従来どおり自動切替を停止する。

- **セルラー回線の品質判定を実効品質ベースへ変更した**: `navigator.connection` の `effectiveType`、`downlink`、`rtt`、`saveData` を使い、Save-Data または 3G 以下は低速扱い、4G かつ 10Mbps 以上・RTT 200ms 以下のセルラーは高速扱いにした。高品質セルラーを回線種別だけで最低画質へ固定しない。映像コーデック能力の 24 時間キャッシュから回線状態を分離し、再生選択肢を取得するたびに現在値を読む。Network Information API 非対応ブラウザーは `unknown` とし、回線理由では制限しない。Playback API の OpenAPI 定義にも `network` query を追加し、実測値がサーバーの自動選択へ届くようにした。

- **視聴操作を DPlayer の操作バーへ集約した**: SNS パネル内に重複していたキャプチャボタンを削除し、DPlayer 標準のカメラボタンから SNS 添付候補へ取り込むようにした。SNS パネルが受け取る場合は標準の即時ダウンロードを止め、パネルが無い場合は従来のダウンロードを維持する。データ放送の表示切替も上部 3 点メニューから DPlayer 右側のテレビボタンへ移し、現在状態をアイコン色・`aria-pressed`・ラベルへ反映する。SNS 投稿パネル上部は投稿/タイムライン切替と投稿先アバターを 1 行へまとめた。

## 2026-09-03

- **SNS 投稿パネルを狭い画面で常用できる構成へ整理した**: 視聴画面側の「SNS投稿」タブと重複していたパネル内見出しを 600px 以下で省略し、本文領域を拡大した。投稿/タイムライン切替を上端、投稿ボタンを下端へ sticky 表示して、長い本文・ハッシュタグ・キャプチャ一覧をスクロール中でも主要操作へ戻れるようにした。320px 幅では本文入力と各セクションの余白を詰め、切替ボタンと装飾操作を横幅いっぱいに配分する。

- **視聴画面をスマートフォン向けに作り直した**: 320x568 では左のアイコンナビ (48px) とパネル見出し (48px) だけで縦が埋まり、右パネルの本文が 216px しか残らないため、SNS 投稿は本文入力欄が画面外、チャンネル一覧は 2 件しか見えなかった。**横持ちではさらに映像だけで画面が埋まり、パネルの高さが 0 になって操作できなかった** (タブ行ごと画面外)。

    - **縦積みは縦持ちのときだけにした**。レイアウトの切り替えを `(max-width: 1024px) and (orientation: portrait)` に限定し、**横持ち (`orientation: landscape`) では左右分割に戻す** (パネル幅 44%、上限 360px、下限 240px、左のアイコンナビは隠す)。実測で iPhone SE 横 (568x320) のパネル高さが 0 → 320px、SNS タブが画面外 → 画面内になった。
    - **狭い縦持ち (720px 以下) では視聴に不要なクロムを畳む**。左のアイコンナビ (`WatchSideBar`) とパネル見出し (`panel-header`、放送局名は上部バーと重複) を隠し、その分をパネルへ回す。ナビを隠す代わりに上部バー左へ戻るボタン (`WatchLayout.goBack()`、履歴が無ければ `/onair`) を置いた。
    - **上部 (バー + 映像) は実寸で固定し、余りをすべてパネルへ渡す** (`.main` / `.video-area` を `flex: 0 0 auto`)。`flex: 1 1 auto` のままだとパネルの中身の高さに応じて映像が伸縮し、タブを切り替えるたびに配分が変わっていた。あわせて画面全体スクロール (`overflow-y: auto`) をやめ、パネル本文の中だけをスクロールさせる (全体スクロールだとタブ行が画面外へ流れ、操作先が見えなくなる)。
    - **映像を小さくしてパネルを広げるトグルを追加した** (上部バー右、`isWatchVideoCompact` として localStorage へ永続化)。**幅を詰めて 16:9 を保つ実装にすると 320px 端末で映像が 242px になり DPlayer のコントロールが重なって押せなくなった**ため、幅は保ったまま枠の高さ (`24svh`) だけを下げ、映像は枠の中で letterbox させている。
    - **データ放送のリモコンを開くと映像の下へ 450px ほど積み上がり、映像自体が画面外へスクロールアウトしていた** (Chromium + 受信できる放送局で実測)。`.video-area` に `max-height: 60svh` + `overflow-y: auto` を与えてパネルのタブ行を守り、リモコンの中身 (`.v-expansion-panel-text__wrapper`) を `max-height: 30svh` + スクロールに、さらに `:has(.v-expansion-panel--active)` でリモコンを開いている間だけ映像を `20svh` へ縮める。映像 y = -101px (画面外) → +38px (画面内)、リモコン高さ 452px → 234px になった。
    - **リモコンを開くとチャンネル切替ボタン (`.channel-switch`) が色ボタンの上に重なって「黄」を塞いでいた**。このボタンは映像枠の縦中央 (`top: 50%`) に置かれているが、枠はリモコン込みで伸びるため中央が映像の外へ出る。リモコンを開いている間は隠す (チャンネル切り替えはパネルの「チャンネル」タブでできる)。
    - **番組名が長いと上部バーが横へ伸び、戻るボタンと映像サイズのボタンが画面外へ出ていた** (実測: 320px 幅で `.watch-top-bar` が 579px、縮小トグルが x=619px)。`WatchTopBar` のルートが `flex-shrink: 0` だったため縮まず、`WatchLayout` 側の `min-width: 0` が効いていなかった。伸縮する側なので `flex: 1 1 auto` + `min-width: 0` に変え、`.top` にも `min-width: 0` / `overflow: hidden` を付けた。**`.top > :first-child` で伸ばす指定も、戻るボタンを先頭に足した時点で当たる相手が変わっていた**ため `.top > .watch-top-bar` に直した。
    - **チャンネル一覧 (`WatchPanelChannels`) は狭い端末で 2 列にした**。1 件 70px の 1 列では 3 件しか入らず放送局を探せないため、`.list` を 2 列グリッドにし、番組名を 1 行 (`-webkit-line-clamp: 1`)、次番組と放送時刻 (進捗バーで代替できる) を省いた。**ピン留めが 0 件のときは最初の放送波・地域タブを初期選択にする** (「ピン留めした放送局がありません」だけの画面で開かない)。
    - 実測 (playwright WebKit、SNS 投稿タブの本文領域): iPhone SE 216px → 285px (映像を小さくすると 324px)、iPhone 14 Pro 240px → 336px (同 394px)。チャンネル一覧の完全に見える件数は 3 件 → 6 件 (iPhone 14 Pro を小さくすると 8 件)。いずれもページスクロールは発生せず、4 つのタブは常に画面内にある。

- **画質選択 UI を一般ユーザー・技術ユーザーの両方に分かるように改善した**: 従来はプリセット ID ごとに手書きの短い日本語ラベルだけを出しており、「オリジナル」「1080p 標準」等の名前だけでは何が得なのか分からず、`badges`(HDR / 4K 等) は `source` を渡していなかったため実際には一度も表示されていなかった。

    - **表示ラベルの単一入口 `client/src/util/PlaybackLabelUtil.ts` を作り、名前・一言説明・技術詳細・バッジを 1 か所で決めるようにした**。`getPlaybackLabel(profile, source?, recommended?)` は auto のとき `summary` に「今回の選択: <recommended.label>」、`detail` に `recommended.reason` (サーバの選定理由の日本語文) を出す。既知 ID 以外は `profile.label` から解像度らしき数値を拾って summary のフォールバックにし (`guessResolutionSummary()`)、それも無理なら「カスタムプリセット」にした (旧「再生用プリセット」は情報量ゼロだったため置き換え)。バッジは `おすすめ` / `4K` / `HDR` / `変換なし` / `通信量小` / `カスタム` の意味のある集合へ絞り、幅の都合で最大 2 個の上限は維持。ダイアログのトグルボタン用に短縮ラベル `getPlaybackShortLabel()` (auto は「おまかせ (今回: <label>)」) を追加し、使われていなかった `getAutoReasonLabel` は削除した。
    - **HDR バッジが出ないバグを直した**: `PlaybackQualityItem.vue` が `getPlaybackLabel()` に `source` を渡していなかった。`source` / `recommended` / `container` (`streamContainer` prop) を追加で受け取り、詳細表示 (`showDetail`) のときは `profile.detail` に加えて `profile.modes[<container>]` の mode 番号 (config.yml の `stream.*` と対応する数値) も出すようにした。auto 行は選択中かどうかに関わらず常に理由文 (`detail`) を出す。
    - **`PlaybackQualityList.vue` に「詳しく表示」トグルを追加した**。状態は `IPlaybackOptionsState.preference.showQualityDetail` (新規 boolean, 既定 false) として `savePreference()` 経由で localStorage へ永続化し、全画面 (放送中選択ダイアログ・録画詳細選択ダイアログ) で共有する。「その他の画質」セクションは **「このサーバー独自の設定 (件数)」** に改名し、config.yml 由来のプリセットであることが分かるようにした。auto は表示側でも先頭に来るよう `primaryProfiles` でソートして保証。「利用可能な画質がありません」は「この配信方式で使える画質がありません。配信方式を変えてください」に変更し、原因が分かるようにした。
    - **配信方式セレクタの下にヒント文を追加した** (`OnAirSelectStream.vue` / `RecordedDetailSelectStreamDialog.vue`。`hint` + `persistent-hint`、ラベル自体には書かない)。「配信方式を変えると選べる画質も変わります」。
    - **配信方式セレクタを手で変えても画質の選択表示が追随しない不整合を直した**。`dialogState.selectedStreamConfig` / `selectedStreamMode` を `@Watch` し、変更後の mode に一致する `PlaybackProfile` があれば `playbackState.selectPreset()` で選択表示を合わせる。ただし **`modes[container] === mode` の単純な先頭一致で探すと、選んだ画質が毎回「おまかせ」へ巻き戻る** (実機で確認)。`auto` は解決先プリセットと同じ mode を持ち、一覧の先頭にいるため必ず先にヒットするため。現在は「選択中の画質が既にその mode ならそのまま」「`auto` 以外を先に探し、無ければ `auto`」の 2 段で判定している。
    - **`PlaybackProfile` に `role` を追加した** (`api.yml` / `api.d.ts` / `IPlaybackApiModel` / `PlaybackApiModel.createProfiles()`)。`profile.id` は `live-m2tsll-1080p-avc` のような実プリセット id なので、`PlaybackLabelUtil` の辞書を id で引くと `auto` 以外は必ず外れ、**一言説明とバッジが実際には一度も出ていなかった** (実機で確認)。サーバは以前から `builtinRole()` で役割 (`auto` / `original` / `2160p-high` / `1080p-high` / `1080p` / `720p` / `data-saver`) を計算して並び順に使っていたので、それを API に載せてクライアントの引き当てキーにした。
    - **録画の配信では「おまかせ」が選べないのに、ボタンだけ「おまかせ」と出ていた**のを直した。`profiles` に `auto` が入るのはライブだけで、録画側は実プリセットしか返らない。`PlaybackOptionsState.getInitialPresetId()` は `auto` が無ければ `recommended.resolvedId` を初期選択にする (一覧の 1 行が選択済みになり、トグルボタンの表記とも一致する)。
    - **DPlayer 設定メニュー (`BaseVideo.setPlaybackProfiles()`) の画質名も `PlaybackLabelUtil.getPlaybackLabel().name` へ統一**し、ダイアログ側の表記と揃えた。`VideoContainer.vue` からは `playbackOptions.source` を渡して HDR 等の判定に使えるようにしたが、`LiveHLSVideo.vue` 等の内部呼び出し (`this.setPlaybackProfiles(profiles, 'hls')`) は source を持っていないため第 1〜3 引数のみで呼んでおり、これらでは HDR バッジ相当の判定は効かない (名前生成には影響しない)。DPlayer の設定メニューが画質切替の唯一の入口という規約は変えていない。
    - **狭い端末の見え方は playwright (WebKit) の実測で詰めた** (`devices['iPhone SE']` 320x568 / `devices['iPhone 14 Pro']`)。320px では 1 行 238px のうち prepend の radio と append のバッジで両端を取られ、本文が 102px しか残らず「おまかせ (自 / 動)」のように名前が折り返っていた。**バッジは行の右端 (`#append`) ではなく本文側 (名前の右) へ置く**こと、行の左右余白を 8px に詰めること、radio を `density="compact"` にすることで本文幅を確保している。「詳しく表示」も当初は `v-switch` にしていたが、狭い端末でつまみがカード右端をはみ出すためトグルボタン (`v-btn` + `mdi-eye`) にした。
    - 既存の client util 系テスト (`test/ut`) はサーバ側 `dist/` を `require()` する構成で、client (Vite/ESNext ビルド) の純粋関数を実行できる自動テスト基盤が無いため、`PlaybackLabelUtil` への自動テスト追加は見送った (代わりに上記の実機確認で担保している)。

- **配信選択ダイアログのポップアップ二重表示をやめ、視聴画面の設定アイコン重複を解消した**: 放映中一覧から放送局を選ぶと、配信選択ダイアログ (`OnAirSelectStream`) の上にさらに画質選択シート (`PlaybackQualitySheet`) が自動で開き、モーダルが 2 枚重なっていた (録画詳細の `RecordedDetailSelectStreamDialog` も同じ実装)。原因は `maybeOpenQualitySheet()` がダイアログを開いた契機で無条件にシートも開いていたこと。

    - **画質選択はダイアログの中でインライン展開する**。「画質: <名前>」ボタンで `PlaybackQualityList` を開閉し、オーバーレイは常に 1 枚に保つ。設定「再生前に画質を選ぶ」が ON のときだけ最初から展開した状態で開く。画質一覧を開くとダイアログが縦に伸びるため、本文側 (`.select-stream-body`) と一覧 (`.quality-list`) にそれぞれ `max-height` + `overflow-y: auto` を与えて狭い端末でも操作ボタンが画面外へ出ないようにした。
    - **`epgstation.playback.selection-made` の localStorage フラグは廃止**した (「一度でも選んだか」でシートの自動表示を切り替える必要が無くなったため)。
    - **画質 → サーバ mode の対応付けを修正した**。従来は「表示中のプロファイル配列の添字」をそのまま `mode` として使っており、絞り込みや並び替えが入ると別の設定で再生していた。`PlaybackProfile.modes[<container>]` から引き直す。配信方式 (M2TS-LL / HLS / MP4 / WebM) を切り替えたときは、そのコンテナで `playback-options` を取り直す。
    - **視聴画面 (ライブ・録画) の右上にあった設定アイコン (`PlaybackOptionsMenu`) を削除した**。DPlayer の設定メニューに画質切替が統合済み (`BaseVideo.setPlaybackProfiles()` / `switchQuality()`) で、歯車が 2 つ並んでいた。メニュー内の「映像補正」「HDR」は `update:correction` / `update:hdrMode` を誰も受けておらず動作していなかった。設定は端末の設定画面 (設定 > 再生) に一本化する。
    - 使われなくなった `PlaybackOptionsMenu.vue` / `PlaybackQualitySheet.vue` は削除した (`PlaybackQualityList.vue` / `PlaybackQualityItem.vue` は残り、ダイアログ内のインライン一覧が使う)。
    - **DPlayer の設定メニューから画質を切り替えたら `qualitySwitched` を親へ通知する**ようにした。これまで `VideoContainer` は「自動画質のまま」と認識し続けるため、再生エラー時の自動 fallback がユーザーの明示的な選択を上書きしていた。**ただし親が起こした切替 (自動 fallback 自身) では通知しない** — 通知すると親が「ユーザーが選んだ」と誤認し、2 回目以降の fallback が止まる。`switchQuality()` が立てるフラグを、非同期の url 解決へ入る前に捕まえて判定する。
    - **DPlayer の画質メニューを後から作り直せるようにした** (`BaseVideo.refreshQualityMenu()` / `markCurrentQuality()`)。DPlayer は**生成時に一度だけ**設定メニューの DOM を組み立て、`switchQuality()` も**生成時に集めた `template.qualityItem`** しか見ない。playback-options は録画ファイルの解析を伴い応答まで数十秒かかることがあってプレイヤー生成に間に合わず、実測では旧 config 名 (`1080p(低遅延)`) のまま残り、切替後の選択状態も更新されなかった。届いた時点で項目を作り直し、`template.qualityItem` を繋ぎ直し、選択中の表示は自前で書き換える (チェックアイコンは既存項目の SVG を流用してスタイルを保つ)。
    - **画質一覧はその配信方式で `modes[<container>]` を持つプロファイルだけに絞る** (プレイヤー内の画質メニューと同じ規則)。mode を持たないプロファイル (config に対応する設定が無い Built-in カタログ由来のもの) は選んでも配信設定が変わらず、選択が黙って無視されていた。
    - **「既定の画質」が `auto` のときは配信設定を書き換えない**。開くたびにサーバの推奨で上書きすると、このダイアログで前回選んだ設定が毎回失われる。
    - **画質選択肢の取得はレースを潰す**。配信方式を続けて切り替えると古い応答が後から解決して新しい選択を上書きするため、ダイアログ側と `PlaybackOptionsState` (singleton) の両方に取得世代を持たせ、古い応答を捨てる。

- **端末の設定画面の再生設定 (映像補正 / HDR / モバイル回線) を実際に効かせるようにした**: 設定 > 再生の「既定の画質」だけが `playback-options` API へ渡っており、「映像補正」「HDR」「モバイル回線では画質を下げる」は保存されるだけで再生に影響していなかった。

    - `GET /streams/live/{channelId}/playback-options` と `GET /videos/{videoFileId}/playback-options` に `preferHdr` / `preferCorrection` / `saveData` を追加し (`api.yml`)、`parsePlaybackPreference()` で読み取って `PlaybackPolicyResolver.resolve()` の第 6 引数 `PlaybackPreference` として渡す。
    - **絞り込みではなく加減点**にした (`PlaybackPolicyResolver.preferenceScore()`)。設定に合う候補が 1 つも無い環境でも再生できる状態を保つため。HDR は素材が HDR のときだけ働き、`saveData` は端末の回線種別が `cellular` / `slow` のときだけ働く (回線種別が取れない端末では効かせない)。
    - **明示的なプリセット指定 (画質一覧での選択) は従来どおり最優先**で、端末設定はこれを上書きしない。
    - **fallback 候補の並びにも同じ設定を効かせる**。ここを常に高画質優先のままにすると、通信量を抑える設定で選んだ低画質から再生に失敗したときに高画質へ戻ってしまう。
    - クライアント側は `PlaybackOptionsState.getPreferenceQuery()` でクエリを組み立て、`getInitialPresetId()` が「既定の画質」がその入力で使えるならそれを選択済みとして扱う。
    - テストは `test/ut/playback-policy-resolver.test.js` に 5 件追加。

## 2026-09-01

- **ストリーミング刷新 Phase 16 で DPlayer と新画質 UI の対応を統一した**: `playbackProfiles` の添字を画質切替へ渡さず、`StreamPresetRegistry` の container 別 mode map を Playback API から返して preset id で解決するようにした。DPlayer の quality も同じ playback profile から作り、品質バケット名・順序・container ごとの絞り込みを新 UI と一致させた。旧 config 環境では従来の `StreamQualityUtil` quality を維持する。実装は `PlaybackApiModel` / `BaseVideo` / 各 video component、テストは `playback-api-model.test.js`。

- **ストリーミング刷新 Phase 15 のカスタムプリセット UI を追加した**: 設定画面の折り畳みセクションから Built-in を複製し、用途・解像度・Codec・Bit Depth・FPS・HDR・映像補正・エンコーダ・品質と上級者向け詳細、Raw Command を編集できる。保存先は config.yml ではなく `app_setting.config.stream.profiles` のオーバーレイ。Raw Command (`cmd`) は既存の自動コマンド生成より優先し、既存プリセット・録画後エンコード・既存 config は変更しない。実装は `CustomStreamPresetEditor` / `CustomStreamPresetUtil`。

- **ストリーミング刷新 Phase 12 で config プリセットを品質バケットへ対応付けた**: `encodePresets` や既存 `stream:` 由来のプリセットを削除せず、通常表示では各品質バケットの代表 1 件を Built-in の分かりやすい名前で表示する。再生に使う ID と cmd は従来のユーザー定義を維持し、同じバケットの残りと対応付けできないプリセットは「その他の画質」へ残す。代表は低遅延コンテナを優先し、通常表示は最大 7 件。実装は `PlaybackApiModel`、テストは `playback-api-model.test.js`。

- **ストリーミング刷新 Phase 11 の実機 E2E 欠陥を修正した**: 入力映像を超える解像度の config / legacy プリセットを候補と自動選択から除外し、config の video / cmd から判定できる HEVC・H.264 の端末非対応候補も除外する。Playback API に `builtin` / `legacy` を追加し、通常画面では Built-in を表示、その他を折り畳む。自動選択理由を実際の選択解像度に合わせ、配信選択ダイアログの操作領域を 44px 以上へ統一した。実装は `StreamPresetRegistry` / `PlaybackApiModel` / `PlaybackPolicyResolver` / 画質 UI。

- **ストリーミング刷新 Phase 10 の回帰テストと設計文書を是正した**: 既存 `stream:` 設定のみの環境で従来のプリセット順・cmd を維持する回帰、Original の video copy、BS4K 1080p HDR、iOS HDR 対応 / 非対応端末の選択をテストへ追加した。`PROJECT_OVERVIEW.md` に SourceAnalyzer / StreamPresetRegistry / PlaybackPolicyResolver / Command Builder / Playback API / 画質 UI の構成と、Transport・scan・fps・bit depth・HDR の分離規則を追記した。

- **ストリーミング刷新 Phase 6 の HDR / SDR 経路を分離した**: HDR の `tone-map` / `sdr` 指定時、HLG / PQ 入力だけ `zscale` → `tonemap=hable` → BT.709 `zscale` → 8bit `format` を通し、出力メタデータも BT.709 に修正する。rigaya 系は `--vpp-colorspace hdr2sdr=hable` を使う。`preserve` は BT.2020 / HLG・PQ / Main10 を維持し、SDR 入力へトーンマップを二重適用しない。映像補正は純粋関数へ分離し、`auto` は保守的に追加補正せず、ネイティブ HDR を明るくしない。実装は `src/util/StreamArgsUtil.ts` / `src/util/VideoCorrectionUtil.ts`。

- **ストリーミング刷新 Phase 5 の Command Builder を追加した**: `SourceCapabilities` の scan / frameRate / bitDepth / HDR と `StreamPreset.output`、利用可能エンコーダ能力からライブ・録画配信用 cmd を組み立てる。progressive source へデインターレースを付けず、Main10 非対応エンコーダへの黙った 8bit fallback も行わない。rigaya の録画ファイル入力だけ解析 fps 付き `--avsync forcecfr` を使い、HEVC 配信の `hvc1` タグを維持する。既存 `stream:` の手書き cmd と既存生成経路は変更しない。実装は `src/util/StreamArgsUtil.ts` / `src/model/stream/builder/`。

## 2026-08-31

- **ストリーミング刷新 Phase 4 の Preset Registry を追加した**: Built-in / Legacy / 既存 config / `encodePresets` の候補を統合し、映像特性とクライアント能力で利用可能な候補だけを返す。既存 config のプリセットと mode 添字の対応は維持し、既存 cmd 生成経路とクライアントは変更しない。実装は `BuiltinStreamPresets` / `StreamPresetRegistry`。

- **ストリーミング刷新 Phase 3b の Source Analyzer 基盤を追加した**: `VideoUtil.getDetailedInfo()` が ffprobe から `pix_fmt` / `profile` / `field_order` / フレームレート / 色特性 / ビット深度を取得し、既存の戻り値と呼び出しは維持する。`SourceAnalyzer` は解析済み録画の DB 情報を優先し、未解析時だけ ffprobe で `SourceCapabilities` を作る。ライブは BS4K と legacy-broadcast の仕様既定値を返し、録画・ライブそれぞれ TTL 付きメモリキャッシュを使う。実装は `src/model/stream/capability/SourceAnalyzer.ts` / `ISourceAnalyzer.ts` と DI 登録。録画後エンコード、既存のストリーム cmd 生成、クライアントは変更しない。

- **録画 TS 再解析を ARIB STD-B10 に照らして点検し、5 点の仕様逸脱を修正した**: 対象は `TsInfoAnalyzer` / `TsPlaybackTimeResolver` と、解析を呼ぶ `VideoFileAnalyzeModel` / `RecordedManageModel`。

    - **extended_event_descriptor (0x4E) を完全に解析するようにした**: 従来は `items` の `item_description` / `item` しか読んでおらず、**末尾の `text_char` (自由記述) を捨てていた**うえ、descriptor が複数に分割されているとき **`descriptor_number` で並べ替えず受信順のまま連結**していた (STD-B10 6.2.7)。1 番組の詳細情報が `descriptor_number` 0..`last_descriptor_number` に分割され、TS 上の到着順が保証されない以上、項目の順序と分割された項目値の連結先が入れ替わる。各 descriptor を `ExtendedEventPart` (descriptor_number / last_descriptor_number / ISO_639_language_code / items / text) として集めてから、`descriptor_number` 昇順で連結する `buildExtendedEvent()` を追加した。**言語が違う descriptor は同じ文章へ混ぜない** (jpn を優先し、無ければ最初の言語)。`item_description` が空の item が直前項目の続きである扱いは従来どおり。
    - **壊れた記述子が 1 つあると番組情報が丸ごと消える問題を直した**: `aribts` の `TsDescriptors.decode()` は予約タグ (0x00 / 0x01 / 0xDF) に対し `undefined` を返すため、`descriptor.decode()` が TypeError になる。従来は `setEventDescriptors()` 全体が例外で抜け、**EIT[p/f] の候補自体が登録されず番組名・開始時刻・ジャンルがすべて null になっていた**。記述子 1 つずつ try/catch で切り分けるようにした。
    - **録画対象サービスの決定を heuristic 主体にしないようにした**: 全サービス TS には本編・サブチャンネル・ワンセグ・データ放送が同居し、**TS だけからは「どれを録画したのか」を仕様上一意に決められない**。`TsInfoAnalyzeOption.expectedServiceId` を追加し、呼び出し側が知っている service_id があればそれを必ず採用する。`VideoFileAnalyzeModel.analyzeTsInfo()` は録画 → channel から、`RecordedManageModel` の取り込みは `option.channelId` から解決して渡す。TS 内に見つからない場合だけ `expected service id <n> was not found in TS; fallback service selection used` を warn へ出して従来の推定 (service_type → パケット数 → EIT の有無 → service_id 昇順) へ落ちる。**推定は fallback であって仕様上の根拠ではない**。アップロード TS の新規登録・取り込みスキャンは対象の放送局が未確定なので従来どおり推定を使う。
    - **音声は `main_component_flag` で主音声を選ぶようにした**: 従来は最初に見つかった `audio_component_descriptor` を代表にしていたため、**二か国語・解説音声が先に並ぶ番組で副音声の component_type / sampling_rate を記録していた**。STD-B10 の `main_component_flag = 1` を優先し、立っているものが無い場合だけ先頭を使う。
    - **EIT の component_tag で PMT の ES を引き当てるようにした**: 従来 `setStreamInfo()` は stream_type が一致する**先頭の** ES を代表映像・代表音声にしていた。STD-B10 では EIT の `component_descriptor` / `audio_component_descriptor` の `component_tag` と、PMT の `stream_identifier_descriptor` (0x52) の `component_tag` が対応する。まず component_tag で引き当て、引けない場合のみ従来の先頭採用へ落ちる。映像・音声が複数ある番組で代表 PID がずれなくなる (`videoPid` / `audioPid` は `TsPlaybackTimeResolver` の PTS 基準にも使われるため、ずれると実況同期もずれる)。EIT を PMT より先に反映する順序へ変えたのはこのため。
    - **PCR の不連続 (discontinuity_indicator) を扱うようにした**: 従来は wraparound しか見ておらず、**TS 連結・録画ドロップ・エンコーダ再起動で時間軸が切り替わった PCR を同じ軸として引き算していた**。`PcrSample` に epoch を持たせ、`adaptation_field.discontinuity_indicator = 1` で PID ごとに epoch を進める。`correctStartAtByPcr()` は起点と同じ epoch のサンプルだけを使い、`calcBytesPerMs()` は epoch ごとに区切って最長区間で測る。`TsPlaybackTimeResolver` も基準 PCR を取った後に不連続を見つけたら推測せず null を返す (呼び出し側が `firstTdtAt` へフォールバックする)。ファイル先頭 (基準 PCR より前) の不連続は開始点なので無視する。

    点検して**問題無しと判断した**もの: TDT/TOT の MJD + BCD 変換とタイムゾーン非依存 (`decodeJstDate`)、`ChannelUtil.isMediaService()` の service_type (0x01 / 0x02 / 0xA1 / 0xA2 / 0xA5 / 0xA6 / 0xAD。ワンセグは 0xA5、データ放送は 0xC0 で本編より下位に落ちる)、NIT/SDT の actual 限定 (0x40 / 0x42) と ONID + TSID + SID での放送局引き当て (`findNetworkIdAndServiceId`)、ARIB 文字列を `aribts.TsChar` に委譲していること。EIT[p/f] は `current_next_indicator = 1` の検証を追加したうえで**「解析区間で最初に受信した present を採る」設計は維持**した — 解析はファイル中央 (番組の途中) から読むため、区間内で後から届いた present へ乗り換えると番組境界をまたいだときに次番組を拾う。
    - **テスト**: `test/ut/ts-info-analyzer.test.js` に extended_event の分割・順序逆転・項目継続・text のみ・言語混在・壊れた記述子混在、main/sub 音声、component_tag による映像音声の引き当てとその fallback、PCR 不連続、`expectedServiceId` の優先・不在時 fallback を追加。`test/ut/ts-playback-time-resolver.test.js` に PCR 不連続の 2 件を追加。

## 2026-08-30

- **録画再生のデータ放送時刻を視聴位置へ同期**: 録画 TS の先読みで BML の TDT/TOT 時刻がエンコード位置へ進んでいたため、録画ファイル先頭の `startAt` と DPlayer の再生位置から時刻を求め、再生中・一時停止中・シーク時に BMLBrowser へ再注入する。ライブは TS の TDT/TOT を継続利用する。`BroadcastTimeExtractor` は B10 の JST_time に合わせ、BCD と MJD 日付の異常値を拒否する。

- **放送局ロゴの ARIB 経路を点検**: EPGStation は `logo_transmission_descriptor` や CDT を再解釈せず、Mirakurun が蓄積・PNG 化したロゴを API から転送する。B10 の 0x01/0x02 (CDT)・0x03 (簡易ロゴ) の意味を混同する処理は無く、404 は未受信局の正常な「ロゴ無し」として扱う。B21 の 6 種類の logotype に依存する固定サイズ変換も無く、表示は縦横比を維持する。

- **EIT[p/f] の規格解釈を修正**: `table_id=0x4E`、`section_syntax_indicator=1`、CRC、`current_next_indicator=1`、サービス/TS/ネットワーク識別子を検証し、section 番号を present/following の識別に使わないようにした。B10 の定義どおり section 内の時系列 event 先頭を present、次を following として複数 event を取り込む。start_time の未定値、duration の 0xFFFFFF、BCD 異常値を安全に扱い、`running_status=1/2` の present は放送中番組・録画開始判定へ採用しない。

- **録画中 EIT[p/f] と following を番組表・DB・予約へ反映**: `RecorderModel` の録画TS監視結果を IPC で Service と Operator の EITストアへ集約し、放映中APIは鮮度内の present/following の event_id・時刻を正とする。EIT確定時刻は `program` へ鮮度付きで保存し、`ProgramDB` が Mirakurun の `saveProgram()` 差分更新・`updateAll()` 全件置換の直前に再適用する。鮮度切れ後は通常のMirakurun値へ戻す。変更時は `ON_AIR_PROGRAM_UPDATED` / `PROGRAM_RANGE_UPDATED` と予約追従を即時発行する。実装は `EitPresentStore`、`RecorderModel`、`IPC*`、`ProgramDB`、`ScheduleApiModel`、`src/db/migrations/{sqlite,mysql}/1787542000000-AddProgramEitTime.ts`。

- **HEVC 配信の一番上の画質だけビットレートの削減をやめた**: HEVC は同画質を低いビットレートで出せるため `HEVC_BITRATE_RATE` (0.65) を掛けて帯域を削っていたが、画質一覧の先頭は「帯域を使ってでも綺麗に見たい」ときに選ぶものなので、**その配信設定の最高解像度だけ係数を掛けず H.264 と同じビットレートを使う** (1080p までなら 1080p が 5200 → 8000kbps、`2160p` を含むなら 2160p が 15600 → 24000kbps)。対象は `encodePresets.qualities` の内容から動的に決まり、下位の解像度と H.264 は従来どおり。`src/util/EncodePresets.ts` の `highestQualityOf()` / `videoBitrateOf()`。

- **Issue #30: エンコード済み MP4 の副音声切替を修正**: `NormalVideo` が `audioTracks` 1 本のステレオ AAC を
  音声切替対象外にしていたため、サーバーの音声トラック API と Web Audio API を使い、右チャンネルを左右へ
  複製する副音声 UI を追加。Web Audio 非対応時は通常再生を維持する。配信側は `%AUDIOFILTER%` へ pan と
  volume を統合し、encoded 入力の副音声だけ pan、TS 入力は従来の `-dual_mono_mode sub` を使う。

- **配信の音声が小さい問題に対し、音声ブースト `audioBoost` を追加**: ライブ・録画再生の配信で音声を `volume` フィルタで増幅する (既定 2.0 倍、`1.0`〜`4.0` に丸め、`1.0` でフィルタ無し)。KonomiTV が固定 2 倍を掛けているのに倣ったもの。**フィルタは音声を aac へ再エンコードする ffmpeg のコマンドへ入れる** — rigaya 系 (QSVEncC 等) を使うプリセットでも rigaya 側は `--audio-copy` のまま触らない。rigaya の `--audio-filter` は `--audio-codec` で再エンコードする場合にしか効かず `--audio-copy` と併用できないためで、EPGStation の rigaya プリセットは「rigaya が映像 → 後段 ffmpeg が音声を aac 化」というパイプラインなのでブーストは後段が担当する。音声コピーのみの経路と保存用 `encode` は対象外。手書きの配信用 cmd では `%AUDIOFILTER%` が使える (`%DUALMONOMODE%` / `%AUDIOMAP%` と同じ扱い。保存用 `encode` の cmd では展開されない)。倍率の丸めは `src/util/AudioBoostUtil.ts`、cmd の組み立ては `src/util/EncodePresets.ts`、置換は `src/model/service/stream/util/AudioTrackUtil.ts`。

- **Cloudflare 等で Mirakurun event stream が空になる環境へサービス単位 polling と Service 側 EIT[p/f] 正規化を追加**: 無イベント切断・接続失敗の連続を純粋関数で判定し、ライブ配信中・録画中・録画開始間近の局を上限付きで `networkId/serviceId` フィルタ取得する。event stream 復活時は polling を止める。ライブ TS の EIT[p/f] は `EitPresentStore` へ保持し、放映中 API の現在番組解決では鮮度2分以内の present を優先する。設定は `epgPolling`。

- **配信の音声が小さい問題に対し、音声ブースト `audioBoost` を追加**: ライブ・録画再生の配信で音声を `volume` フィルタで増幅する (既定 2.0 倍、`1.0`〜`4.0` に丸め、`1.0` でフィルタ無し)。KonomiTV が固定 2 倍を掛けているのに倣ったもの。**フィルタは音声を aac へ再エンコードする ffmpeg のコマンドへ入れる** — rigaya 系 (QSVEncC 等) を使うプリセットでも rigaya 側は `--audio-copy` のまま触らない。rigaya の `--audio-filter` は `--audio-codec` で再エンコードする場合にしか効かず `--audio-copy` と併用できないためで、EPGStation の rigaya プリセットは「rigaya が映像 → 後段 ffmpeg が音声を aac 化」というパイプラインなのでブーストは後段が担当する。音声コピーのみの経路と保存用 `encode` は対象外。手書きの配信用 cmd では `%AUDIOBOOST%` が使える (`%DUALMONOMODE%` / `%AUDIOMAP%` と同じ扱い。保存用 `encode` の cmd では展開されない)。倍率の丸めは `src/util/AudioBoostUtil.ts`、cmd の組み立ては `src/util/EncodePresets.ts`、置換は `src/model/service/stream/util/AudioTrackUtil.ts`。

- **匿名許可時に非adminの書き込み API まで実行できる問題を修正 (Issue #29)**: `auth.allowAnonymous` の設定値は維持しつつ、認証 payload が無い場合に通す HTTP メソッドを `GET` / `HEAD` / `OPTIONS` に限定した。録画削除などの `POST` / `PUT` / `PATCH` / `DELETE` は、admin API でなくても認証を要求する。media token は従来どおり再生用 `GET` / `HEAD` allowlist のみで認証し、セッション認証と admin API の保護も維持する。

- **再生専用 media token が録画・動画管理 API を認証してしまう問題を修正 (Issue #28)**: `AuthGuard` の media token 判定を method + 再生用 API の明示 allowlist に変更し、`GET`/`HEAD` の動画・IPTV・ライブ/録画ストリームだけを許可する。`/recorded` 配下や動画・ストリームの管理操作は対象外とする。allowlist への追記漏れで外部プレイヤーが 401 にならないよう、`test/ut/auth.test.js` が `/videos`・`/streams`・`/iptv` 配下の実ルートと突き合わせる。

- **タグリリースへ可変な Mirakurun branch HEAD が混入する問題を修正 (Issue #27)**: `release.yml` と `build-validation.yml` が共有する Mirakurun revision を `.github/mirakurun-revision` の commit SHA へ固定し、CI 上の EPGStation 側の依存導入を `npm ci` へ変更した (`npm run all-install` はワンクリック更新でも使うため `npm i` のまま残し、CI だけが `npm ci` を直接呼ぶ。Mirakurun は lockfile を持たないため `npm install` のまま)。配布する EPGStation には EPGStation/Mirakurun の commit と両 lockfile の SHA-256 を `build-manifest.txt` として同梱する。

- **録画削除時の DB 失敗による実ファイル欠損を防止**: 録画・サムネイル・動画・視聴履歴・シリーズ関連・ドロップログの DB 削除を 1 トランザクションへ統合し、実ファイルは同一 filesystem 内へ一時退避してから DB を削除する。DB 失敗時は退避ファイルを元へ戻し、成功イベントを発行しない。退避後の unlink 失敗は削除イベントを発行してから `RecordedDeleteCleanupRequired` として要清掃扱いにする (DB 上は消えているため画面へ反映させる)。動画ファイルのパスが解決できない壊れたレコードは、実ファイルを残したまま DB 側の削除を続行して消せなくならないようにする。中断で残った退避ファイル (`.<ファイル名>.deleting-<recordedId>-<n>`) は録画ファイルのクリーンアップが掃除する。Issue #26。

- **イベントリレー予約の並行処理で同一番組が二重予約される問題を修正**: `ReservationManageModel.addEventRelay()` の `programId` 重複確認を予約追加の実行権取得後へ移動し、確認・予約生成・競合確認・INSERTを同じロック内で直列化した。例外時も `try/finally` で実行権を解放する。Issue #25。

## 2026-08-24

- **サムネイル後処理の失敗で生成キューが停止する問題を修正**: thumbnail command 終了後の resize・wide DB 登録・meta 保存で発生した例外を `create()` の reject へ伝播し、`queuedRecordedIds` の解除と後続ジョブの実行を保証する。失敗時は新世代の DB 行・画像を除去し、旧世代の DB 行を復元する。

- **ffprobe の無期限ハングを防止**: `VideoUtil` のメタデータ・チャプター・音声トラック・旧動画情報取得を共通実行経路へ集約し、既定 30 秒 (設定 `ffprobeTimeout` で秒単位に変更可、下限 1 秒) の timeout と `SIGKILL` を設定。壊れた動画や応答しないストレージで 1 件が停止しても、API は reject し、一括解析は既存の失敗処理で後続ファイルへ進む。

- **VideoFile差替え後のサムネイル世代管理を追加**: Thumbnailへ生成元の`videoFileId`・ファイルサイズ・解析時刻を保存し、録画ごとに`encoded`を優先して代表VideoFileを再選択する。録画完了、VideoFile追加・サイズ更新、メタデータ解析後に録画単位でキューへ入れ、生成前に同一世代ならスキップ、世代が変わればposter/wideを置換する。サムネイルAPIは`Last-Modified`を返す。実装は`ThumbnailManageModel.ts`、`ThumbnailDB.ts`、`EventSetter.ts`、`src/db/migrations/{sqlite,mysql}/1787541900000-AddThumbnailVideoFileGeneration.ts`。

- **SNSリアクションのAPI仕様差異を修正**: Misskeyのリアクション作成・削除は204 No Contentを返すため、JSON本文なしのPOST処理を追加。別リアクションへの変更は削除後に追加する順序へ統一。Blueskyはタイムラインの`viewer.like`/`viewer.repost`のAT URIを共通型へ保持し、既存likeの解除に利用する。Blueskyの定期取得では既存ノートのリアクション数・自分のlike/repost状態も更新する。

- **長時間録画のサムネイル候補抽出を高速化**: balanced / quality が録画の5〜95%区間を先頭から連続デコードしていたため、長時間TS・HEVCでは候補生成が番組尺に比例して遅くなっていた。候補時刻ごとの FFmpeg input-side `-ss` + 1フレーム抽出へ変更し、ディスクI/O過負荷を避ける最大3並列で実行する。個別候補の失敗は成功候補を残し、全候補失敗だけ既存fallbackへ戻す。候補単位timeoutは120秒。APIでprofile未指定時は `thumbnailProfile` (未設定ならbalanced) を全分岐へ適用する。

- **サムネイル探索範囲を設定可能にした**: `thumbnailSearchDuration` (秒、既定1200=20分、0で全編) を追加。録画先頭から指定範囲の5〜95%を候補にし、短い録画は全体を使う。設定画面から再起動なしで変更可能。

- **同じ動画のサムネイル二重生成を防止**: 録画完了と定期掃除など複数経路から同じ `videoFileId` が近接して投入されると、同じ画像を二重生成していた。待機中・実行中のIDを `ThumbnailManageModel` で保持して重複投入を無視し、成功・失敗を問わず完了後に解除して再生成は妨げない。

- **エンコード済み動画のサムネイルからCMを除外**: 埋込またはsidecarチャプターのタイトルが `CM` で始まる区間と境界前後0.5秒を候補から除外する。全候補がCMなら非CMチャプター中央で補完し、補完不能時だけ通常候補へ戻す。生TSはチャプターを読まず、読取失敗も生成を継続する。全件・録画単位の再生成は最新IDのencoded動画を優先し、無ければ従来の先頭動画を使う。候補生成とFFmpeg抽出は同じ確定済み候補配列を共有する。

## 2026-08-23

- **長時間TSのサムネイル候補解析タイムアウトを延長**: インデックスのないHEVC TSで27分区間を解析すると120秒では不足するため、候補抽出・画像生成・リサイズのFFmpegタイムアウトを1時間へ統一。無限待機は避けつつ、通常の長時間録画をfallbackへ落とさない。

- **エンコード完了時のサムネイル更新を標準処理へ統一**: エンコード出力の登録後、録画にある既存サムネイルのDB行と画像を削除し、新しい `videoFileId` を明示してV1.7.1のThumbnailManageModelへ再生成を依頼する内部IPC経路を追加。単純なキュー追加では既存サムネイルが残り「更新」されなかった問題を修正した。指定動画が同じ録画に属することも削除前に検証する。設定した外部 `update_thumbnail` スクリプトに依存しないようにし、旧スクリプトのテンプレートと実装を削除した。

## 2026-08-22

- **短時間・duration誤推定録画のサムネイル候補を修正**: 実ファイルより長い duration で候補が空になる場合、先頭区間へ FFmpeg 抽出を再試行し、短時間動画は中央1候補へ縮退する。候補0件は `thumbnailPosition` → 中央 → 0秒付近の fallback を通る。

- **サムネイル V1.6 の実画像評価と実TS抽出を追加**: FFmpeg を候補区間で一度だけ起動し RGB24 フレームを抽出、brightness / contrast / sharpness / edge / blackRatio を解析して最高スコアを採用する。poster 保存幅設定 (`thumbnailPosterWidth`, 既定 1280)、wide 640px リサイズ、低品質・解析失敗時の legacy 位置 fallback、debug スコアログ、`meta/<recordedId>.json` を追加。FFmpeg timeout と解析失敗は録画処理へ伝播させない。

- **録画サムネイル V1 を拡張**: 候補時刻生成、差し替え可能な `ThumbnailScorer`、poster / wide variant、JPEG / WebP、幅・高さ・相対時刻・スコア・生成形式の保存、録画単位の非同期再生成 API (`POST /api/videos/{recordedId}/thumbnail/regenerate`) を追加。旧 `filePath` と JPEG 設定は維持。候補画像の高度な画像解析、永続ジョブ、AI は V2 以降。

- **tsreplace 出力の `video_file.startAt` が数分ずれることがあったのを直した (ファイル先頭時刻の採用条件)**: `TsInfoAnalyzer.resolveFileStartAt()` は 「先頭を読み直した TDT/TOT」と「中央から実測バイトレートで遡った見積もり」が 5 分以上食い違うと**見積もりの方を採って**いた。しかし見積もりは「ファイル全体が一定ビットレート」を前提にしているため、tsreplace の HEVC 出力のような VBR ファイルでは中央区間のビットレートを全体に外挿することになり大きく外れる。実測では head `08:29:41` / estimated `08:21:52` の **7 分 48 秒差**で、ファイル名の録画時刻 (17:30 JST) と突き合わせると head が正しかった。先頭で実際に読んだ値を常に優先し、見積もりは先頭が読めなかったときの代替に降格した。先頭の時刻が中央の時刻より後になる場合 (時系列としてあり得ない) だけ、壊れた TDT/TOT とみなして見積もりへ退避する。これは `TsPlaybackTimeResolver` の前提 (`firstTdtAt` = 対象サービスの先頭 PCR の実時刻) が成り立つのが先頭読み経路だけであることとも整合する — 見積もり経路ではアンカーが別物になり、PTS−PCR 差の補正が土台から狂っていた。

- **Web API の約 20 本のルートが登録されず 404 になっていたのを直した (ログ表示・録画詳細・シリーズ・予約・ルール・番組表詳細など)**: `api.yml` に `nullable: true` と `allOf: [$ref]` を持ち `type` を書いていないスキーマが 22 箇所あり、express-openapi が使う ajv が `"nullable" cannot be used without "type"` で例外を投げていた。`openapi.initialize()` は非同期にルートを登録するため、この例外で**登録が途中で打ち切られる**。さらに `ServiceExecutor` の `uncaughtException` ハンドラがプロセスを落とさずログだけ出すため、**サーバーは生きたまま一部のルートだけが未登録**という状態になり、`/api/logs/{logFileId}`・`/api/recorded/{recordedId}`・`/api/series/{seriesId}` などが Express 既定の `Cannot GET` (404) を返していた。express-openapi 自身が張る `/api/docs` も未登録だった。該当 22 箇所へ参照先スキーマの型 (`integer` / `object` / `string`) を明記して解消した。OpenAPI 3.0 の `nullable` は型に対する修飾なので、`allOf` の隣に単独で置くのは元々不正。静的パスのルートと `/api/streams`・`/api/videos` 系が動いていたため、**全体障害に見えず気付きにくい**壊れ方だった。

- **tsreplace 出力を含む録画の `video_file.startAt` を「再生位置 0 秒 = 最初の映像 PTS」の実時刻へ合わせ、ニコニコ実況の過去ログ同期を正確にした**: 従来の TDT/TOT + PCR 補正は TS 先頭付近の PCR の実時刻を求めるところまでは正しかったが、tsreplace 等で映像 PTS/PCR が再構成されると最初に表示される映像 PTS と先頭 PCR にオフセットが残り、コメントが数秒ずれる。対象サービスの PMT から PCR_PID を特定し、先頭 PCR と最初の映像 PTS (無ければ音声 PTS) の差を 27MHz 時間軸で求め、`startAt = firstTdtAt + (firstMediaPTS - firstPCR)` として保存する `TsPlaybackTimeResolver` を追加。33bit wrap に対応し、5 分超の不自然な差・必要情報不足時は従来の `firstTdtAt` へフォールバックする。さらに `EncodeFinishModel` で `addVideoFile()` 直後に `analyzeAll()` を実行し、tsreplace 出力も登録直後に TS/ffprobe を解析して `startAt` を埋める。外部で作った tsreplace の `.ts` を取り込む経路も、`fileType` ではなく拡張子で PSI/SI 解析の可否を判定するように直した。既存 tsreplace ファイルは TS 再解析で更新できる。

- **実機 (localhost:8888、実際の Misskey アカウント) で利用者から報告された 2 件の不具合・不満を直した (画像添付投稿の失敗 / 分割表示が既定 OFF で導線も遠い)**。
  **(1) 画像を添付すると投稿が必ず失敗するバグ**: 事前の仮説は `MisskeyClient.uploadFile()` が `new Blob([...])` に MIME type を渡していないこと (`application/octet-stream` として送られる) だったが、**実機で 1x1 の小さい PNG を実際に添付してみたところ普通に成功した** ため、この仮説は主原因ではないと判断し切り分けを続けた。次に**実際のキャプチャに近いサイズ (78KB 〜 160KB の JPEG) で試したところ、`POST /api/sns/post` が Misskey まで届く前に `413 Payload Too Large` (プレーンな HTML) を返すことを実機で確認した**。原因は `ServiceServer.ts` の `openapi.initialize()` に渡している `consumesMiddleware['application/json']` が `express.json()` を**オプション無しで**使っていたこと — **既定の上限は 100kb** で、SNS 投稿は画像を data URL (base64) のまま JSON ボディに乗せて送るため、`SnsCaptureAttachment.vue` の 1 枚の上限 (`TARGET_MAX_BYTES` = 1.9MB、base64 で約 2.5MB) は言うに及ばず、数十 KB の JPEG 1 枚でも確実に超過して 413 になる。**画像添付は原理的に一度も成功したことがなかった不具合**。修正は `ServiceServer.JSON_BODY_LIMIT` (`'20mb'`、4 枚 × 約 2.5MB + 本文の余裕を見た値) を定義し `express.json({ limit: ServiceServer.JSON_BODY_LIMIT })` として渡すだけ (この limit は全 JSON エンドポイント共通。他の JSON API のボディは全て数 KB 未満なので実害なし)。**実機で最終確認**: 修正前は 160KB の JPEG 添付で確実に 413、修正後は同じ画像で `POST /api/sns/post` が実際に Misskey へ投稿され `isSuccess:true` + 実在の note URL を返すことを確認した。**MIME type 未指定の Blob も (実害は確認できなかったが) 技術的には誤りなので合わせて直した**: `IMisskeyClient.uploadFile()` に `mimeType` 引数を追加し、`SnsApiModel.postToMisskey()` が data URL から取り出した実際の MIME type (`DecodedImage.mimeType`) をそのまま渡すようにした。**エラー文言の改善**: `SnsApiModel.describeError()` が Misskey のエラーで `message` (detail) だけを返し `code` を捨てていたため、`INVALID_PARAM` なのか容量超過なのか画面から判断できなかった。権限不足以外の `MisskeyApiError` も `` `${code}: ${detail}` `` の形で返すようにした (`test/ut/sns-api-model.test.js` の既存アサーションを新フォーマットに追随)。**回帰テスト**: `test/ut/misskey-client.test.js` (Blob の `type` が渡した mimeType になっていることを確認)、`test/ut/sns-api-model.test.js` (mime type がそのまま `uploadFile()` へ渡ること、エラー `detail` に `code` が含まれること)、`test/itb/service-server-json-body-limit.test.js` (新規。100kb を超える実際の JSON ボディが `ServiceServer.JSON_BODY_LIMIT` 込みの `express.json()` では通り、既定設定 (limit 未指定) では 413 になることを両方確認する回帰テスト。**`ServiceServer.js` は ut のカバレッジ計測対象に含めると 27% 前後の低いカバレッジで全体を 80% ゲート未満に落とすため、あえて itb に置いた** — ut に置いて実際に確認済み)。
  **(2) 投稿とタイムラインの同時表示が実質使われていない不満**: 設定 `snsUseSplitPanelView` の既定値が `false` (タブ切替) で、切り替え導線も設定画面の奥にしかなく「同時表示できることに気づけない」状態だった。**既定値を `true` (分割) に変更** (`SettingStorageModel.getDefaultValue()`)。**`SnsPostPanel.vue` のタブ行 (`v-btn-toggle` があった場所) にアイコンボタンを追加**し、パネルから直接「分割」⇔「タブ切替」を切り替えられるようにした (`mdi-view-split-horizontal` / `mdi-tab`、押すと `settingStorageModel.tmp.snsUseSplitPanelView` を反転して即 `save()` — `WatchSidePanel.selectTab()` と同じ「`tmp` を書き換えてその場で `save()`」パターンで、`Settings.vue` の未保存トラッキングとは別経路)。**狭い端末 (`isMobile === true`) ではボタン自体を出さない**: `isSplitView` が狭い端末では常に `false` 固定 (分割すると両方使えなくなるため) のため、そこで設定を切り替えても見た目が変わらず利用者を混乱させるだけと判断した (タブレットを横向きにして `smAndDown` を跨いだ場合は設定が効くが、その状態は元々ボタンを出していない画面幅からの操作ではないため実害なしと判断)。分割時の最小高さ・ドラッグ可動域 (20%〜80%) は既存実装のまま (壊れていなかったので変更なし)。**検証**: `cd client && npm run build` (vue-tsc + vite build) 通過。WebKit 実測は下記参照。

- **実機 (localhost:8888、実際の Misskey アカウント) で「投稿・リアクション・画像アップロードが全部失敗する」報告を受けて原因を切り分け、2 つの実バグを直した**。
  **(1) 投稿が必ず失敗するバグ**: `MisskeyClient.createNote()` / `renote()` が `/api/notes/create` の応答を `body.id` (直下) で読んでいたが、**実際の Misskey は応答を `{ createdNote: { id: ... } }` でラップして返す** (実機の misskey.io で確認。`POST /api/endpoint {"endpoint":"notes/create"}` で取れるパラメータ一覧に `noCreatedNote` フラグがあり、これを明示的に渡さない限り `createdNote` が付くことも裏付けとして確認した)。既存の単体テストは `{ id: 'note1' }` という**実機と食い違う形をモックしており**、この乖離に誰も気づけない状態だった。`extractNoteId()` を切り出し `body.createdNote?.id ?? body.id` (後方互換のためフラットな id も拾う) に変更。`test/ut/misskey-client.test.js` / `misskey-client-timeline.test.js` のモック応答を実機準拠 (`createdNote` ラップ) に修正し、ラップ無し (フラット) ・両方無しのケースを新規テストで追加。**実機で修正前後を確認**: 修正前は `POST /api/sns/post` が常に `{"isSuccess":false,"detail":"note id is missing"}` を返し (画像添付時も同じ)、修正後は同じアカウント・同じ入力で実際に Misskey へノートが作成され `isSuccess:true` + 実在の note URL が返ることを確認 (検証用に作った投稿は `notes/delete` で削除済み)。
  **(2) リアクションが必ず失敗するバグ / 権限不足の一般問題**: `MisskeyAuthModel.PERMISSIONS` に `write:reactions` が無く、`notes/reactions/create` が実機で **`403 { "error": { "code": "PERMISSION_DENIED", "message": "Your app does not have the necessary permissions to use this endpoint." } }`** を返すことを確認。`write:notes` / `write:drive` / `read:account` / `read:channels` は実機で単体動作確認済み (`notes/create` 200、`drive/files/create` 200、`i` 200、`notes/timeline` 系は permission 不要と確認) だったため、要求権限に `write:reactions` を追加するだけで直る。**ただし MiAuth は permission がトークン発行時に固定される仕様**のため、権限リストを直しただけでは**既に連携済みのアカウントのトークンは古い権限のまま**で直らない (再連携が必要)。「画像のアップロード権限がない」という 3 つ目の報告は、テスト用アカウント (write:drive を含む形で連携済み) では再現しなかったが、性質としては (2) と同じ「連携時点で要求していなかった権限が後から必要になった」クラスの不具合であり、将来 `write:drive` 等を新規追加したときにも同じ現象が起き得る。そのため**個別の場当たり対応ではなく、汎用の「連携時点の権限を記録し、現在の要求権限を満たさなければ再連携を促す」仕組み**を実装した:
    - `sns_account` に `grantedPermissions` (text, nullable。連携時点で実際に要求した permission の JSON 配列) を追加 (`src/db/migrations/{sqlite,mysql}/1785112*-AddSnsAccountGrantedPermissions.ts`)。`IMisskeyAuthModel.completeSession()` の戻り値に `grantedPermissions` を追加し、`SnsApiModel.completeMisskeyAuth()` が連携/再連携のたびにこのカラムへ書き込む。
    - `IMisskeyAuthModel.getRequiredPermissions()` で「現在アプリが要求している permission 一覧」を取得できるようにし、`SnsApiModel.getReauthReason(row)` が misskey アカウントについて `grantedPermissions ⊇ getRequiredPermissions()` を満たすか判定する。満たさない (このカラムが無かった頃に連携された `null` の行も含む) 場合は再連携対象にする。
    - 再連携の理由を `SnsAccountItem.needsReauthReason` (`'encryption' | 'permission' | null`、`api.yml` / `api.d.ts`) として追加。既存の `needsReauth` (credential が復号できない = 鍵ローテーション由来) と統合し、`needsReauth = (reason !== null)`。クライアント (`SnsAccounts.vue` の「要再連携」チップ、`SnsAccountSelector.vue` の警告アイコン) は既存の「要再連携」表示・再連携ボタン (MiAuth フローを開き直すだけで、連携済みなら上書き更新される) をそのまま使えたため、UI 側は理由に応じた tooltip 文言の追加のみで済んだ。
    - Misskey の権限不足エラー (`PERMISSION_DENIED` / `CREDENTIAL_REQUIRED` / `ACCESS_DENIED`) を検出したら、`SnsApiModel` の `describeError()` が「Misskey 側の権限が不足しています。アカウントの再連携が必要です (code: message)」という文言に変換して返すようにした (投稿・リアクション・リノートいずれの失敗パスも同じ関数を通る)。
      **最終的な要求権限**: `write:notes` (notes/create) / `write:drive` (drive/files/create) / `read:account` (i) / `read:channels` (channels/followed, channels/owned) / `write:reactions` (notes/reactions/create, notes/reactions/delete)。timeline 系 (`notes/timeline` / `notes/hybrid-timeline` / `notes/local-timeline` / `channels/timeline`) と `emojis` は実機で追加権限を要求しないことを確認済みなので含めない。
      **実機での最終確認**: 修正後のビルドで `POST /api/sns/post` (テキストのみ / 画像添付) が両方とも実際に Misskey へ投稿され成功することを確認。連携済みアカウントは `grantedPermissions` が未記録 (このカラム追加前の連携) のため `GET /api/sns/accounts` で `needsReauth: true, needsReauthReason: "permission"` と正しく表示されることを確認し、実際にリアクション (`POST /api/sns/reaction`) を試すと従来どおり `PERMISSION_DENIED` で失敗するが、返る `detail` が再連携を促す文言に変わったことを確認した。**再連携そのもの (MiAuth の承認画面でのクリック) は人間の操作が要るためこのセッションでは完了させられていない** — セッション作成 (`POST /api/sns/misskey/auth`) して認可 URL を作るところまでは実機で動作確認したが、承認後に `write:reactions` 込みの新トークンで実際にリアクションが成功することまでは未確認のまま (ユーザーが一度承認すれば、上記の仕組みにより自動的に `grantedPermissions` が更新され `needsReauth` が解消する設計)。
      **検証**: `npm run compile` / `npm test` (ut + ita 85 件 pass、行カバレッジ 80.59% で 80% ゲート通過)、`cd client && npm run build` 通過。

- **SNS 投稿パネルを実機 (localhost:8888、実際の Misskey アカウント) で使って出た 4 つの不満を直した**: 上の 3 エントリ (基礎投稿 + フェーズ 2 サーバー/クライアント) で作った機能を、実際に misskey.io の連携アカウントで使ってみて出た不具合・使いにくさの修正。
  **(1) タイムラインのリアクションが `:name:` のテキストのままで絵文字にならない不具合を修正**: 原因は `MisskeyTimelineConverter.convertMisskeyNoteToTimelineNote()` が `note.reactionEmojis` を**短縮名だけ**で引いていたこと。Misskey の実際のレスポンスでは `reactionEmojis` のキーが**リモート絵文字だと `name@host`**、**ローカルだと `name`** で揃っており (`reactions` 側のキーは `:name@host:` / `:name@.:` の形)、`@` 以降を落として引くとリモート絵文字が必ず外れて `url: null` になり、クライアントが `:name:` をそのまま表示していた。**解決順序を 3 段にした** (`MisskeyTimelineConverter.ts` の JSDoc に理由ごと明記): ① `reactionEmojis['name@host']` (host が `.` = ローカル慣習表記のときは対象外) → ② `reactionEmojis['name']` → ③ 呼び出し側が渡す `resolveEmojiUrl(name)` (インスタンス単位の絵文字キャッシュ、`MisskeyClient.getEmojis()`)。③ が要る理由は**WebSocket ストリーミング経由の note には `reactionEmojis` 自体が入っていないことがある**ため (`SnsTimelineRelayManageModel.onUpstreamMessage()` を async 化し、`misskeyClient.getEmojis(current.host)` (TTL 1h キャッシュ済みなので実質ローカル参照) で解決してから変換するようにした。DI 依存 `IMisskeyClient` をコンストラクタ**末尾** (非 DI の `reconnectDelayFn` の直前) に追加し、`test/ut/sns-timeline-relay-manage-model.test.js` の `makeModel()` にも `misskeyClient` スタブを追加した)。REST 版 (`SnsApiModel.getTimeline()`) も同様に `getTimeline()` と `getEmojis()` を `Promise.all` で並行取得し、絵文字名 → URL の `Map` を作って③のフォールバックに渡す。**Unicode 絵文字リアクション (`👍` 等) はそもそも `:name:` 形式にマッチしないため対象外** (これは正常動作で、文字そのままを表示する従来の挙動を維持)。クライアント側 (`SnsTimelineNoteCard.vue`) も、サーバーが `url: null` を返してきた場合に備えて**手元の `emojiMap` (本文の `:name:` 解決と同じもの) から名前で再解決を試み、それでも駄目なら `:` を外した短い名前 (host 部分も除く) を出す**ように `resolveReactionUrl()` / `reactionDisplayText()` を追加 (生の `:name@host:` をそのまま出さない)。絵文字ピッカーからのリアクション追加 (`SnsTimelinePanel.applyReactionOptimistic()`) は元々ローカルの `this.emojis` から `url` を引いて楽観更新していたため変更不要 (確認のみ)。**回帰テスト** (`test/ut/misskey-timeline-converter.test.js` に追加): リモート絵文字 (`name@host` キー)・ローカル絵文字 (`name` キー)・Unicode 絵文字 (url 常に null)・`reactionEmojis` が空でも `resolveEmojiUrl` で解決できる/できない場合の計 6 パターン。
  **(2) 絵文字ピッカー (`SnsEmojiPicker.vue`) のカテゴリ chip 行が数十〜数百件で画面を埋めて使い物にならないのを直した**: **検索を主役にする**方向で再設計。① 検索欄は `autofocus` HTML 属性 (v-menu のように動的にマウントされる要素では初回しか効かない実装がブラウザにあり、2 回目以降の open で効かなくなる) をやめ、`mounted()` で既存の `VuetifyUtil.focusTextFiled()` (`RecordedSearchMenu.vue` 等と同じ流儀) を呼ぶようにした。② カテゴリの chip 羅列を `v-autocomplete` (検索で絞り込めるドロップダウン) に変更。③ **「よく使う」を追加**: 選んだ絵文字の名前を `ISettingStorageModel` の新設定 `snsRecentEmojiNames` (新しい順、上限 30 件、直接使用箇所と同じ `.tmp` 書き換え + `save()` の即時反映パターン) に積み、検索していないときに先頭で表示する。④ 検索前の一覧は「よく使う」+ 先頭 40 件 (`PREVIEW_LIMIT`、旧 `DISPLAY_LIMIT=200` は検索中のみ適用) に絞り、「N 件。検索してください」の案内を出す。⑤ グリッドは `repeat(auto-fill, minmax(36px,1fr))` のままで狭い端末でも潰れない。**実機確認**: misskey.io の実アカウントで 13362 件の絵文字が返る状態でも、検索欄のオートフォーカス・「よく使う」への即時反映 (選択 → リロード後も保持)・カテゴリドロップダウンへの畳み込みを確認 (WebKit 実測は下記)。
  **(3) 投稿とタイムラインを同時に見たい (縦分割表示) を追加**: `SnsPostPanel.vue` の `activeTab` によるタブ排他切替に加え、設定 `snsUseSplitPanelView` (既定 false) が有効かつ **`$vuetify.display.smAndDown === false` (狭い端末では強制的にタブ切替のまま)** のときは投稿フォームとタイムラインを上下に同時マウントする。分割位置はドラッグで変えられる (`snsSplitPanelRatio`、可動域 20%〜80%)。**新規 npm 依存を足さず pointer イベントで実装**: divider の `pointerdown` で `setPointerCapture()` を取り (カーソルが divider の外へ出てもドラッグを継続できる)、`pointermove` で `(clientY 移動量) / (コンテナ高さ)` を比率へ変換して `settingStorageModel.tmp.snsSplitPanelRatio` に都度反映 (即座に再描画されるが `localStorage` への `save()` は `pointerup` まで待って 1 回だけ行う)。ハンドラは**すべてメソッドをテンプレートの `v-on` へ直接束縛** (フィールドの bind コールバックにしていない)。**投稿フォームはタブ切替中でも常にマウントしたまま `v-show` で出し分けるよう変更した** (以前は `v-if` で、タブを切り替えるだけで `SnsCaptureAttachment` が unmount され、内部で保持している「まだ添付/投稿していないキャプチャ」の一覧が消えてしまうバグを合わせて踏んでいた。分割表示の実装で「タブ状態に関わらず投稿フォームを裏で保持する」必要が生じたため、ついでに直した)。**タイムライン (`SnsTimelinePanel`) は表示されているときだけ `v-if` でマウントする** (同時表示では常時、タブ切替ではタブが `timeline` のときだけ) — WebSocket 購読 / ポーリングを止める既存の `unmounted()` の挙動をタブ切替時も維持するため。設定は `Settings.vue` の SNS 投稿セクションにスイッチを追加。
  **(4) 本文に `:name:` と書いたらライブプレビューする機能を追加**: `textarea` は contenteditable 化すると IME・カーソル管理が壊れるため、**`textarea` の直下に別領域**を設け、既存の `MfmText.vue` + `MfmRenderUtil.parseMfm()` (**`v-html` は使わない**、自前ノード描画) でリアルタイム描画する。本文が空、または設定 `snsEnableComposePreview` (既定 true、`Settings.vue` から切替可) が false なら非表示。**絵文字一覧は二重取得しない**: 元々「絵文字ピッカーを開いたタイミングで初めて `composerEmojis` を取得する」実装だったのを `fetchComposerEmojisIfNeeded()` に切り出し、**Misskey アカウントの選択が変わった時点で先に取得**し (プレビューはピッカーを開く前から必要なため)、ピッカーを開いたときは同じ関数を呼ぶだけ (取得済みならフェッチしない、`ISnsTimelineState` 側のアカウント単位キャッシュとは別に in-flight ガード `composerEmojisFetchingAccountId` で同時多重呼び出しも防ぐ)。
  **実機検証 (最重要)**: `node dist/index.js` を実 DB (sqlite、misskey.io と連携済みの実アカウント 1 件) で起動し、`GET /api/sns/timeline` を直接叩いて全リアクション (ローカル `:name@.:` 形式・リモート `:name@host:` 形式) の `url` が実在の画像 URL に解決されることを確認 (Unicode の `❤` だけ `null` のままで正常)。WebKit (Chromium ではなく実機と同じレンダリングエンジン) でライブ視聴画面 (`#/onair/watch?...`) から実際に SNS タブを開き、**タイムラインのリアクションが実際に画像として表示されるスクリーンショットを取得** (「おはよー!」等のカスタム絵文字が `:name:` テキストではなく画像で描画されている)。縦分割表示 (投稿フォーム + タイムラインが同一画面に同時に見える)・本文プレビュー (`:ohayoo: **強調**` → 絵文字画像 + 強調表示) も同様にスクリーンショットで確認。**WebKit 実測** (iPhone SE 320x568 / iPhone 14 Pro 393x660、実データ・実アカウントに対して実施): 絵文字ピッカーの検索欄・カテゴリドロップダウン・グリッド・絵文字セルがすべて `boundingBox()` でビューポート内に収まり `click()` できること、検索欄が実際にオートフォーカスされていること (`document.activeElement` で確認)、狭い端末では分割表示が有効にならずタブ切替のままであること、タイムラインのリアクション画像が狭い端末でも表示されることを確認。**検証**: `npm run compile` / `npm test` (ut + ita 84 件 pass、行カバレッジ 80.55% で 80% ゲート通過)、`cd client && npm run build` (vue-tsc + vite build) 通過。

- **SNS 投稿パネルにタイムライン表示・リアクション・カスタム絵文字のサーバー側を追加した**: 基礎の投稿機能 (前日分) に対する拡張フェーズ 2。クライアント側 (キャプチャ管理・TL 描画・MFM パーサ・装飾ピッカー) は別作業。**サーバー側の担当範囲は次の 4 つ**。
  (1) **`MisskeyClient` の拡張**: `getEmojis(host)` (`GET /api/emojis`、認証不要) は**インスタンス単位でメモリキャッシュ** (TTL 1 時間、host ごとに独立、TTL 判定用の `now` 引数はテスト用のオプション)。`getTimeline(host, token, option)` は `type` で `/api/notes/timeline` (home) / `/api/notes/hybrid-timeline` (social) / `/api/notes/local-timeline` (local) / `/api/channels/timeline` (channel、`channelId` 必須) を切り替え、`limit` は 1〜50 にクランプ。ノート応答は 1 件の欠損で全体を落とさないよう緩く変換する (`toNote()`)。`createReaction` / `deleteReaction` / `renote` (本文なしの `/api/notes/create` + `renoteId`) を追加。
  (2) **`BlueskyClient` の拡張**: `getTimeline` (`app.bsky.feed.getTimeline`)、`like` / `deleteLike`、`repost` / `deleteRepost` (`app.bsky.feed.like` / `app.bsky.feed.repost` への `createRecord` / `deleteRecord`)。**401 の再ログイン経路を `withBlueskyRetry()` として切り出し**、`createPost` を含むすべての Bluesky 呼び出しが同じ経路 (refresh → 失敗なら保存済み App Password で再ログイン) を通るようにリファクタした。
  (3) **provider の差を吸収した共通形 `SnsTimelineNote` / `SnsTimeline` を `api.d.ts` / `api.yml` に定義**し (仕様は指示元のフェーズ 2 仕様書)、変換は純粋関数 `src/model/sns/MisskeyTimelineConverter.ts` / `BlueskyTimelineConverter.ts` に切り出した (`SnsApiModel` と WebSocket 中継の両方から使う)。**割り切り**: Misskey の「本文もファイルも持たない純粋なリノート」は参照先の本文・添付・CW を借りて表示する (孫リノートは遡らない)。`isRenotedByMe` は Misskey 側に対応フィールドが無いため常に `false`。Bluesky は CW 相当の概念が無いため `cw` は常に `null`、センシティブ判定は `labels` の有無だけで見る (種別は区別しない)、reactions は like を 1 件 (`name: '❤'`) として詰める。API は `GET /api/sns/timeline` (`accountId` / `type` / `channelId` / `limit` / `cursor`)、`GET /api/sns/misskey/emojis` (`accountId`)、`POST`/`DELETE /api/sns/reaction`、`POST /api/sns/renote` の 5 本。**`SnsReactionOption` / `SnsRenoteOption` に `cid` (Bluesky の POST に必須。対象投稿の cid) と `reactionKey` (Bluesky の DELETE に必須) を追加した** — Bluesky の like/repost の取り消しは AT Protocol 上「作成したレコード自身の rkey」が要るため、`like()`/`repost()` の戻り値 (作成したレコードの at-uri) から抽出した rkey を POST のレスポンス (`SnsReactionResult.reactionKey`) でクライアントへ返し、DELETE のときにそのまま送り返してもらう設計にした (仕様書の簡略表には無い追加フィールドだが、AT Protocol の削除 API の要件上必須)。renote の URL はリノート/repost レコード自身の rkey ではなく**元投稿の at-uri から** `buildBlueskyPostUrl()` で組み立てる (repost レコードの rkey で URL を作ると存在しない投稿を指してしまう)。addReaction/removeReaction/renote は provider 側の失敗を例外にせず `{ isSuccess: false, detail }` で返す (クライアントの楽観更新の巻き戻し用)。**API は 5 本の追加のみで、Bluesky の repost 取り消し (unrenote) に対応する DELETE エンドポイントは今回スコープ外** (`IBlueskyClient.deleteRepost` 自体は仕様どおり実装・単体テスト済みだが呼び出し口が無い。必要になったらフェーズを切って追加する)。
  (4) **Misskey リアルタイムタイムラインの WebSocket 中継**: `src/model/service/sns/SnsTimelineWebSocketServer.ts` が既存の `DataBroadcastingWebSocketServer` と全く同じ流儀で、Web API の http/https サーバーの `upgrade` イベントへ `noServer: true` で相乗りする (パスが `<subDirectory>/api/sns/ws` と一致しないリクエストの socket には一切触れない)。認証は `auth.enabled` のときだけ Cookie を検証し、`isAnonymousAllowed()` が false かつ未ログインなら 401 で reject。ログイン中なら `userId` を解決してハンドシェイク後の中継 (`SnsTimelineRelayManageModel`) へ渡す。中継本体は WebSocket 接続 1 本 = 1 セッションとして管理し、クライアントの `{ type: 'subscribe', accountId, timelineType, channelId? }` を受けて対象アカウントの**所有者 (`userId`) と provider (misskey のみ) を検証**してから上流 (`wss://<host>/streaming?i=<token>`) へ接続する。上流には `{ type: 'connect', body: { channel, id: <uuid>, params } }` を送り (`channel` は `home→homeTimeline` / `social→hybridTimeline` / `local→localTimeline` / `channel→channel`)、届いた `{ type: 'channel', body: { id, type: 'note', body } }` のうち **id が一致するものだけ** `SnsTimelineNote` へ変換して `{ type: 'note', note }` で下流へ流す (生の Misskey note は渡さない)。**購読変更のたびに既存の上流を必ず閉じてから張り直す** (多重接続防止)。上流が意図せず切れた場合は指数バックオフ (1s → 上限 30s、最大 10 回) で再接続し、同じ `connectId` を使い回す。上限を超えたら `{ type: 'error', message: 'SnsTimelineWsReconnectGaveUp' }` を通知して諦める。クライアント切断・`unsubscribe` メッセージ・再購読のいずれでも上流を確実に閉じる (`closeUpstream()`)。上流接続の生成は `IMisskeyStreamConnector` (`new WebSocket('wss://...')` を返すだけの薄いファクトリ) に切り出し、テストではフェイクの WebSocket 実装 (EventEmitter) に差し替えて購読検証・再接続・後始末を実ネットワークなしで検証している。
  **DI 登録**: `IMisskeyStreamConnector` / `ISnsTimelineRelayManageModel` / `ISnsTimelineWebSocketServer` を `ModelContainerSetter.ts` に追加 (いずれも `inSingletonScope`)。`ServiceServer` のコンストラクタ引数**末尾**に `ISnsTimelineWebSocketServer` を追加し、`start()` の末尾で `initialize(appServers)` を呼ぶ (`socketIoManageModel` / `dataBroadcastingWebSocketServer` と同じ `appServers` を共有)。
  **テスト**: `test/ut/misskey-timeline-converter.test.js` / `bluesky-timeline-converter.test.js` (変換の純粋関数)、`misskey-client-timeline.test.js` (絵文字キャッシュの TTL・host 分離・型変換の欠損耐性、TL の type 別パス切り替え、リアクション/リノート)、`bluesky-client-timeline.test.js` (TL 取得・like/repost の作成/削除・401 エラー)、`sns-api-model-timeline.test.js` (provider 分岐・cid/reactionKey 必須チェック・401 リトライ)、`sns-timeline-relay-manage-model.test.js` (所有者/provider/再認証の検証、多重接続しないこと、再接続の指数バックオフと上限、クライアント切断時の後始末、note 変換の転送)。**検証**: `npm run compile` / `npm test` (ut 1272 件 pass、行カバレッジ 80.53% で 80% ゲート通過。ita 84 件 pass)

- **SNS 投稿パネルのタイムライン表示・リアクション・絵文字/MFM 装飾ピッカーのクライアント側を仕上げた**: 上のサーバー側エントリの続き (フェーズ 2 クライアント担当分)。TL 描画 (`MfmText.vue` / `SnsTimelineNoteCard.vue` / `SnsTimelinePanel.vue`)・MFM 自前パーサ (`MfmRenderUtil.ts`)・WebSocket クライアント (`SnsTimelineSocket.ts`)・絵文字/装飾ピッカーの UI 部品 (`SnsEmojiPicker.vue` / `SnsMfmPicker.vue`) 自体は前担当が作成済みで、**`SnsPostPanel.vue` へ統合するところまでが今回**。サブタブ「投稿」/「タイムライン」(`activeTab`) を追加し、`SnsEmojiPicker` / `SnsMfmPicker` / `SnsTimelinePanel` を `@Component` の `components` へ登録 (前担当はテンプレートで参照するだけで登録漏れがあり `vue-tsc` が通らない状態だった)。**絵文字挿入 (`onInsertEmoji`) は本文 textarea の `selectionStart`/`selectionEnd` の位置に `:name:` を差し込みカーソルを直後へ**、**MFM 装飾挿入 (`onInsertDecoration`) は選択範囲があればその文字列を `prefix`/`suffix` で包み (`$[jelly 選択文字]` 等)、選択が無ければ記法を挿入して placeholder 部分を選択状態のまま残す** (続けてそのまま書き換えられるように)。textarea の実体は Vuetify の `v-textarea` ラッパーの中にあるため `(this.$refs.bodyTextarea as ComponentPublicInstance).$el.querySelector('textarea')` で取得し (`VuetifyUtil.focusTextFiled` と同じ流儀)、`bodyText` 書き換え後の DOM 反映を待ってから `$nextTick()` 後に `focus()` + `setSelectionRange()` している。絵文字一覧は `ISnsTimelineState.getMisskeyEmojis()` (既存のアカウント単位メモリキャッシュ) をそのまま再利用し、絵文字ピッカーを開いたタイミングで先頭の選択中 Misskey アカウント分だけ取得する (選択アカウントの組み合わせが変わったら次に開いたときに取得し直す)。ピッカーは Misskey アカウントを 1 つも選んでいなければ出さない (元々テンプレート側で `v-if` 済み)。**Bluesky の repost 取り消しはサーバー API が無い**ため、`SnsTimelinePanel.onRenote()` は `note.isRenotedByMe === true` のボタンを `disabled` にして `title` で理由を出すだけに留める設計を維持し (サーバー側は触っていない)、取り消し操作自体は追加していない。ついでに `SnsTimelinePanel.vue` の型エラー (`selectedAccount` が `| null` のまま `.provider` へアクセス) も、ノート一覧の `v-else` 条件を `selectedAccountId === null` から `selectedAccount === null` へ変え TS の control-flow narrowing が効くようにして直した。**検証**: `cd client && npm run build` (vue-tsc + vite build) が通ることを確認。WebKit (iPhone SE 320x568 / iPhone 14 Pro 393x660) で実機の `node dist/index.js` + 実 DB (sqlite、連携済み Misskey アカウント 1 件) に対し `GET /api/sns/accounts` 等をモックして検証: 絵文字ピッカー (`.sns-emoji-picker`) ・MFM 装飾ピッカー (`.sns-mfm-picker`) とも `.menu-card`/`.menu-card-body` の効果でボタン・グリッドが画面内に収まり `click()` できること、絵文字選択で `:name:` が挿入されること、装飾ピッカーは選択あり (`"hello world"` の `"hello"` を選択して太字 → `"**hello** world"`) と選択なし (空文本で斜体 → `"*斜体*"` になりプレースホルダ部分が選択状態) の両方が期待どおりになること、タイムラインタブのリアクション chip・追加ボタン・そこから開く絵文字ピッカー (v-menu は overlay ルートへ teleport されるため DOM 上は note カードの外に出る) がいずれも画面内でクリックできることを確認した。

## 2026-08-21

- **視聴画面から Bluesky / Misskey へ投稿できるようにした**: KonomiTV の Twitter 実況パネルを移植し、Misskey の連携は手動トークン貼り付けをやめて MiAuth によるワンクリック認証にした (KonomiTV に前例が無いため新規実装)。**Twitter は移植しない** (KonomiTV の実装は Cookie インポート方式で移植価値が無い)、**リプライツリー実況モードも移植しない**、**Bluesky は AT Protocol OAuth ではなく App Password 方式** (LAN 運用では公開 HTTPS の client metadata が用意できない) の 3 点が上流との主な違い。サーバー: `sns_account` テーブル (`provider` / `userId` (ログインユーザーごとに分離、匿名時は null の共有枠) / `credential` (`ISecretCrypto` で暗号化した JSON))、`src/model/sns/` に `BlueskyClient` (`com.atproto.*` を素の `IProviderHttpClient` 経由で叩く。401 は refreshJwt → 保存済み App Password の順で再試行) / `MisskeyClient` / `MisskeyAuthModel` (MiAuth のセッションはメモリ Map に TTL 10 分で持つだけで DB へは入れない) を追加し、`BlueskyFacetUtil.ts` (KonomiTV `BlueskyAPI.py` の `_buildTextBuilder` 移植、URL・ハッシュタグを byte 単位のインデックスで facet 化) で post 本文からリンク/タグの位置情報を作る。API は `GET/PUT/DELETE /api/sns/accounts`、`POST /api/sns/bluesky/login`、`POST /api/sns/misskey/auth` → 返った `authUrl` へ `location.href` で遷移 → 承認後 `GET /api/sns/misskey/callback` が 302 で `#/settings/sns?misskey=success|error` へ戻す、`GET /api/sns/misskey/channels`、`POST /api/sns/post` (アカウントごとの結果配列を返し、片方が失敗しても他方は残す)。クライアント: `client/src/util/ChannelHashtagData.ts` (KonomiTV `ChannelUtils.ts` の局タグ表を前方一致・長いキー優先で移植。NW1〜NW40 はチャンネル名が通常の地方局名になるため `channelType` では分岐しない) と `client/src/util/ProgramHashtagUtil.ts` (局タグ解決 / 番組概要・詳細からの `#タグ` 抽出 (話数表記 `#1` や `#16星の渡り鳥` は除外)。**自動で追記するタグは全角英数字を半角へ揃える** (`＃ステップＴＵＦ` → `#ステップTUF`) — 実況で使われているのは半角表記で、全角のまま投稿すると SNS 側で別のハッシュタグになり輪に入れないため。局タグの引き当ても放送波由来の全角局名 (`ＢＳ日テレ`) を半角へ揃えてから行う。**ユーザーが手で入力したタグの表記は変換しない**が、重複判定だけは半角へ揃えるので `#ＡＢＣ` と `#ABC` が二重に並ぶことはない。カタカナ・ひらがな・漢字は意味が変わるため半角カナへは倒さない / 合成 / 本文への差し込み位置 / 入力正規化の純粋関数群)。設定画面 `Settings.vue` に表示・自動追加系のトグル、専用ページ `SnsAccounts.vue` (`/settings/sns`) にアカウント連携・既定値設定を置き、視聴画面 (`WatchOnAir` / `WatchRecorded` / `WatchRecordedStreaming`) の右パネルへ `sns` タブと `SnsPostPanel.vue` (`client/src/components/watch/sns/`) を追加した。**ハッシュタグの自動合成は「番組が切り替わった契機」だけ行う** (同じ番組内での再合成はユーザーが手で消したタグを足し戻してしまうため、チャンネル名+番組名から作った識別キーで重複合成を防いでいる)。**ライブでチャンネルが切り替わったときは旧チャンネルの局タグだけをハッシュタグ欄から取り除く**。**Misskey の投稿オプション (公開範囲・チャンネル・ローカルのみ・CW) は投稿のたびに切り替えられる** (`SnsMisskeyOptions.vue`。パネルが縦に伸びないよう既定は折りたたみ、Misskey アカウントを 1 つも選んでいなければ出さない)。初期値はアカウントごとの既定値 (`SnsAccounts.vue` で設定) から入れ、サーバー側の `postToMisskey()` がリクエストで未指定のフィールドをその既定値へフォールバックする。**チャンネルを選ぶと公開範囲は `public` に強制される** (Misskey の仕様) ため、UI でも公開範囲トグルを `disabled` にして理由を添える。**複数の Misskey アカウントを同時に選んだときはオプションを一括適用し、チャンネルだけは選択不可にする** (インスタンスが違うとチャンネル ID が通用しないため。この場合は `channelId` を送らずアカウントごとの既定値に任せる)。**キャプチャ添付は canvas → JPEG** で、Bluesky の 2MB 上限に収まるよう品質 (0.92 → 0.35) → それでも収まらなければ解像度 (75% ずつ) の順に下げて再試行する (`SnsCaptureAttachment.vue`)。ハッシュタグのプリセット並べ替えは新規依存を足さず上下ボタンで実装した (`SnsHashtagPresets.vue`)。**実機検証**: ローカルで `node dist/index.js` を起動し実 DB (sqlite) に対して確認。Misskey の MiAuth 開始 (`POST /api/sns/misskey/auth` → `location.href` で `https://misskey.io/miauth/<session>?...` へ実際に遷移すること) とコールバックの成功・失敗 (`?misskey=success` / `?misskey=error&reason=...`) 双方でスナックバー表示とクエリのクリアを確認、ダミーの連携アカウント行を DB に直接挿入して投稿パネル (アカウント選択・本文・ハッシュタグ・キャプチャ・投稿ボタン) の描画も確認した (Bluesky / Misskey の実アカウントが無いため実投稿そのものは未検証)。**WebKit 実測**: iPhone SE (320x568) / iPhone 14 Pro (393x660) で `/settings/sns` の連携ボタン・ダイアログ、視聴画面の SNS タブ・投稿パネル一式が画面内に収まり `click()` できることを確認 (パネルはモバイルでは動画の下に積まれる縦スクロールレイアウトのため、タブ自体は初期スクロール位置より下にあるが、他のタブと同じ既存の挙動でありクリックで自動スクロールされる)

- **スマホ表示の一斉点検で見つかった見切れを直した**: 全 23 画面と開けるダイアログを WebKit の iPhone SE (320x568) / iPhone 14 Pro (393x660) で実測し、横溢れ・入力欄の潰れ・省略テキスト・画面外のボタンを機械的に洗い出した。主な原因は 3 つ。(1) **Vuetify の `.v-input` は既定が `flex: 1 1 auto`** なので、`d-flex` で横に並べると狭い端末では入力側だけが縮み、ラベルや選択値が読めなくなる (サーバー設定のログレベルが「シ.」「ア.」、シリーズ絞り込みが「ク...」「放...」、エンコード追加の source が 25px、視聴ストリーム選択が「M2TS-...」)。折り返してほしいものは `flex: 1 1 <基準幅>`、縮ませたくないものは `flex: 0 0 auto` を与えた。設定画面は説明側の div が縮まずスイッチが画面外へ押し出されていたため、説明側を `flex: 1 1 auto; min-width: 0` にした。(2) **`v-date-picker` は固定幅 328px** で、番組表の日付選択 (v-menu) は `.menu-card` も付いていなかったため、iPhone SE では**土曜日の列が画面外に出て選べなかった**。`.menu-card` を付けたうえで `width: 100%` にし、日付セル (grid の 1fr) ごと縮むようにした。(3) **`v-list-item-title` / `v-card-title` は nowrap + ellipsis**。設定項目名とシリーズカードの作品名が読めなくなるため、設定行は折り返し、シリーズのグリッド表示は 2 行までのクランプにした。あわせて、説明をラベルに書いていた項目 (「タグ (子孫タグも含めて絞り込み)」「読み仮名 (あいうえお順の並べ替えに使用)」) は**ラベルを短くして説明を hint へ移した**。シリーズ詳細はタイトルバーにアイコンが 3 つ並び、375px でも作品名が省略されていたため、**狭い端末では一括編集・分割をケバブメニューへ畳む** (`$vuetify.display.smAndDown`)。本番環境 (実データあり) でも同じ点検を行い、**シリーズ未確定キューのページャが左右にはみ出して前後ページのボタンを押せない**のを見つけた (`v-pagination` は折り返さないので、`total-visible: 7` + 先頭/最終ボタンでは 320px に収まらない)。狭い端末では表示数を 3 に減らし、先頭/最終ボタンを省く。点検スクリプトの最終結果は、ページ側の指摘 0 件 (URL 入力欄の値が横スクロールで読める分だけ残る)、ダイアログ側 0 件

- **番組表の全件更新が主キー重複で落ちるのを直した (Issue #17)**: `epgRetentionTime` で過去の番組を残す設定にしていると、`updateAll()` が `QueryFailedError: Duplicate entry '...' for key 'PRIMARY'` で失敗し、`update programs error` → `InsertError` を延々と出していた (MariaDB 環境で頻発。録画自体には影響しないが全件更新は毎回ロールバックされる)。全件更新の削除条件は「`endAt >= now` (これから放送する分) か `endAt < 保存期間のしきい値` (期限切れ)」なので、**保存期間内に終了した番組だけが DB に残る**。ところが Mirakurun は終了直後の番組もしばらく `GET /programs` に含めて返すため、残した番組がそのまま再挿入され主キーが衝突していた。`ProgramDB.insert()` が削除の直後に、**これから挿入する番組のうち終了済みのもの (`endAt < now`) の id を消す**ようにした (挿入対象の全 id ではなく終了済みだけを見るので `IN` は小さく収まる。分割単位は既存の `FIND_IDS_CHUNK_SIZE`)。同じトランザクションの中で行うため、失敗時は従来どおりまとめてロールバックされる。回帰テストは `test/ut/program-db-keep-duplicate.test.js`

- **バージョン表記と番組表の日付が見切れるのを直した (Issue #18)**: 原因は 2 つある。(1) **Vuetify の `.v-toolbar-title` は `flex: 1 1` (basis 0)** なので、後ろに置いた `v-spacer` と余った幅を**等分**してしまう。右側のメニューアイコンが 1〜2 個しか無くてもタイトルは画面の半分ほどで ellipsis され、iPhone では「番組表 08/...」と日付が読めなくなっていた。グローバルクラス `.app-bar-title` (`flex: 0 1 auto`、`client/src/App.vue`) を追加して `TitleBar.vue` / `EditTitleBar.vue` の `v-toolbar-title` に付け、必要な幅を先に確保するようにした。(2) 表示していたバージョンが `git describe` そのもの (`2.15.0-stuayu-260809-68-g06f1494`) で、ナビゲーションドロワーの幅 (256px) に収まらなかった。`VersionState.getVersionString()` は semver のベース (`EPGStation v2.15.0`) だけを返すようにし、省略しない文字列は `getFullVersionString()` として残してドロワーの `title` 属性 (ホバー時のツールチップ) に出す。**完全なバージョンは従来どおり設定 > 更新 (`UpdatePanel`) で確認できる**。**WebKit で実測**: iPhone 14 Pro (393x660) の番組表タイトルは修正前 client=117px / scroll=152px (見切れ) → 修正後 152/152、ドロワーのバージョンは修正前 223/367 (見切れ) → 修正後 223/223。iPhone SE (320x568) / iPad Mini / デスクトップ 1440 でも見切れ無しを確認

## 2026-08-30

- **視聴画面のチャンネル一覧の放送時刻が更新されない問題を修正**: `WatchPanelChannels.vue` が socket.io の更新通知を購読しておらず、「現在番組の終了時刻に達したら取り直す」タイマーだけで動いていたため、放送時間の変更 (EIT[p/f] / EPG 追従) が次の番組境界まで画面へ出なかった。`updateOnAirProgram` / `updateProgram` / `updateStatus` を購読して取り直す。あわせて `OnAirState.getUpdateTime()` に下限 (1 秒) を設けた — 終了時刻が過ぎた番組が混ざると 0 を返し、API を叩き続けるループになるため。放映中ページ (`OnAir.vue`) は元から購読済み、番組情報タブと上部バーは `WatchOnAir.vue` 経由で更新されるため変更不要。

- **配信中の EIT[p/f] が取れていなかったのを直した**: 実機のライブ視聴で EIT[p/f] が反映されず調査したところ 3 つ問題があった。① **`EitPresentStore` が present と following を同じ入れ物へ入れていた** — EIT[p/f] は present と following が交互に流れてくるため、後から届いた following が present を上書きし、放送中判定 (present しか見ない) がほぼ常に成立しなくなっていた。別々に保持する。② **相乗りサービスの EIT で本編が上書きされていた** — 同じ TS にはワンセグ・サブチャンネル分の EIT も流れる (実測: NHK総合1・福島 の TS に serviceId 21504 と 21505 の EIT)。視聴中の serviceId と一致するものだけ採用する。③ **無変換配信 (エンコードプロセス無し) の経路で解析していなかった**。解析用の枝を 1 本生やして読む。**放送時刻そのものも放送波を正とする** — Mirakurun の EPG が終了時刻を確定値で持っていても、EIT が放送時間未定と言っているなら未定として返す (実機で、放送波が未定と言っている 12:00 のニュースを Mirakurun が 12:25 終了として持っていた)。duration が確定していれば EIT の値で終了時刻を出す。あわせて present が変わったときに info ログを出すようにした (受信できているかログから追えるようにするため)。

- **放送時間未定の番組と event stream 切断時の画面更新を修正**: `ScheduleApiModel` が未定番組を次番組の開始後も暫定3時間の `endAt` で放送中扱いしていたため、クランプ後の終了時刻で除外するようにした。`EPGUpdateManageModel.updateAll()` は前後の現在番組・次番組を放送局ごとに比較し、変化局だけ `ON_AIR_PROGRAM_UPDATED` を通知し、範囲不明の `PROGRAM_RANGE_UPDATED` も送る。これにより event stream のイベントが届かず全件更新だけが成功する環境でも番組表・視聴画面が再取得される。短時間の再接続では重い全件更新を60秒間隔で抑制し、接続後にイベントを1件も受けず切断した場合はリバースプロキシのバッファリング可能性を warn ログへ出す。回帰テストは `test/ut/on-air-program-snapshot.test.js` と `test/ut/full-update-decision.test.js`

## 2026-08-20

- **HLS 再生の実機テストで見つけた 2 件**: (1) `PUT /api/streams/{streamId}/keep` が**存在しないストリームに 500 を返していた**。シークや画質切替でストリームを作り直した直後は古い `streamId` への keep が飛ぶため必ず起きる。404 を返すようにし、クライアント側も keep はベストエフォートとして握り潰す (未処理の Promise 拒否が出ていた)。(2) 録画 HLS の `ss` に小数が渡っていた (実測 `ss=368.5977211683168`)。mp4 / webm は `RecordedStreamingVideo.createVideoSrc()`、HLS は `StreamApiModel.startRecordedHLS()` と経路が別で、後者を直し漏れていた

- **録画のストリーミング再生が「シークすると止まる」のを直した**: 実機のプレイヤーを WebKit / Chromium で操作して原因を 4 つ特定した。(1) **DPlayer インスタンスが Vue のリアクティブプロキシになっていた** — `DPlayer.play()` の mutex は `this !== instances[i]` で他インスタンスを止めるが、プロキシ経由だと `this` と配列内の生インスタンスが別オブジェクトになり判定が成立して**自分自身を pause** していた。`markRaw()` で包んで解消 (再生ボタン・ホットキー・シーク後の再開が軒並み効いていなかった根本原因)。(2) `VirtualTimeline` が `dp.video.pause()` / `dp.video.play()` を直接叩いており DPlayer 内部の `paused` フラグが同期しないため、`BaseVideo.paused()` が誤った値を返していた → `dp.pause()` / `dp.play()` 経由へ変更。(3) `onDragEnd` が `setCurrentTime()` を呼んだ**後**に再生状態を戻していたため、ストリーム作り直し実装が「ドラッグ中の一時停止」を意図した停止と誤認していた → 順序を入れ替え。(4) mousedown を止めてもその後の `click` は発火するため、DPlayer の再生トグルがシーク直後に走っていた → ドラッグ直後の `click` を 1 回だけ握り潰す。あわせて `ss` に小数が渡っていたのを整数へ丸め (サーバは `parseInt` で切るため同じ位置でも URL が一致しなかった)、`dummyPlayPosition` が `switchVideo` 例外時に解除されずシークバーが固まる経路を `finally` で塞いだ

- **実機の録画テストのログから 2 件修正**: (1) **視聴位置が保存されない**: ストリーミング再生でシークバーの端をつかむと `getCurrentTime()` が僅かに負を返し、`PUT /api/videos/{id}/playback-position` が `must be >= 0` で 400 になっていた (10 秒ごとの自動保存が失敗し続ける)。`VideoContainer` が `position` を `[0, duration]` へ丸める。あわせて `RecordedStreamingVideo.setCurrentTime()` も負のシーク目標を丸めるようにした — 負のまま進むと `basePlayPosition` が負になり、サーバへ負の `ss` を要求してしまう。**サーバ側でも防ぐ**: `api.yml` の `ss` は `minimum` を持たないため負値が届き、`RecordedStreamBaseModel` が `%SS%` へ素通し + `createReadStream` の `start` を負にしていたので 0 へ丸めて warn を出す。(2) **録画準備リトライのログが不足**: `preprec failed` と例外の 2 行しか出ず「何回目か・上限・次はいつか」が分からなかった (設計書 §8 の未実装項目)。試行回数 / 上限 / 次回までの秒数 / エラー内容を 1 行にまとめ、諦めたときは `gave up preparing recording` に programId・channelId・試行回数・最後のエラーを出す

- **番組表が増えなくなる問題への保険を入れた (Issue #6)**: Mirakurun の event stream は差分しか運ばないため、既存番組の `update` は届き続けるのに新規番組の `create` が届かないと DB が古いまま残り、再起動して `updateAll()` が走るまで番組表が増えない。既存のウォッチドッグ (`lastEventStreamUpdatedTime + updateInterval * 1.5`) は「イベントが来ないこと」しか見ておらず、**イベントが届き続けるとウォッチドッグが永久に発火しない**ためこのケースを検知できなかった。`epgFullRefreshIntervalTime` (既定 360 分、0 で無効) を追加し、event stream の状態に関わらず定期的に `getPrograms()` で全件突き合わせる。判定は `FullUpdateDecision.ts` の純粋関数へ切り出してテストで固定した (ウォッチドッグと定期突き合わせが同時に成立したらウォッチドッグ優先、全件取得が一度も成功していない間は定期突き合わせを走らせない)。あわせて 2 件修正: (1) `saveProgram()` のログの `insertValues` が常に 0 だった (`create` も `update` も `updateValues` へ入れていた) ため「新規番組のイベントが届いているか」を切り分けられなかったので、`create` / `update` を分けて数えるようにした。DB 側は upsert なので反映内容は変わらない。(2) `updateAll()` のタイムアウトが `setTimeout` のコールバック内で `throw` しており、呼び出し元の try/catch では捕まらず未捕捉例外になっていた (しかも `getPrograms()` を中断できず実質無効だった)。reject する Promise と `Promise.race` する形へ直した

- **スマホで検索メニューが見切れるのを直した (Issue #16)**: 録画済み・ルールタブの検索メニューは `v-menu` の中に固定幅の `v-card` (420 / 400px) を置いていた。`v-dialog` と違い `v-menu` のコンテンツはビューポートに丸められないため、幅の狭い端末で横にはみ出す。さらに中身が overlay の `max-height` を超えても `overflow-y: visible` のためスクロールできず、下部の「検索」「閉じる」が画面外のまま到達できなかった。グローバルクラス `.menu-card` (横は `max-width: calc(100vw - 32px)`、縦は flex column + 本文 `.menu-card-body` だけスクロール) を追加。**WebKit で実測**: iPhone 15 Pro 相当 (393x660) で修正前は横 39px はみ出し・検索ボタン y=685 (画面高 660 超) → 修正後は横収まり・検索ボタン y=604 でクリック可。iPhone SE (320x568) / iPad Mini でも確認、広い画面では希望幅 420px を維持

- **延長 (録画準備中の endAt 変更) の取りこぼしとブロックを直した**: `RecordingStreamCreator.changeEndAt()` は stream 未取得のとき `StreamChangeAtError` を投げていたため、`RecorderModel` は録画開始まで待ってから反映していた。張り付きを 2 分にすると予約更新が最大 2 分止まる。creator 側に保留 (`pendingEndAt`) を持たせ、`registerStream()` で新しい `endAt` を反映するようにして待ちを無くした。legacy program stream では何もせず投げない
- **チューナー再利用時に許容する末尾欠けを張り付き時間から切り離した**: `getTunerId()` の「末尾を削れる tuner を探す」判定が `IRecordingStreamCreator.PREP_TIME` を使っていたため、`prepRecSec` に連動させると張り付きを延ばした分だけ実行中の `allowEndLack` 録画の末尾を切り落としてしまう。閾値は固定 15 秒に戻した

- **録画のタイミングを設定できるようにした**: 「張り付き (`recording.prepRecSec`)」「開始マージン (`startMarginSec`)」「終了マージン (`endMarginSec`)」の 3 つ。**既定値は EDCB に合わせた** — 張り付き 2 分前 / 開始マージン 5 秒 / 終了マージン 5 秒 (マージン無しにしたい場合は 0 を明示する)。**開始ゲートの上限は「予約開始時刻 (開始マージン込み)」から数える**ため、張り付きを延ばしても soft / hard timeout が予定開始より前に発火して前番組を録り始めることはない。いずれも**負値は 0 に丸める**。張り付きは開始マージン + 5 秒を下限として自動で押し上げる (ストリームを開いた瞬間に開始判定が走って EIT を 1 度も読めないのを防ぐ)。既存の `timeSpecifiedStartMargin` / `timeSpecifiedEndMargin` とは大きい方を採るため、新設定を入れない限り従来の挙動は変わらない。programId 予約でも following の開始時刻判定に開始マージンが効く。判定は `RecordingTimingConfig.ts` の純粋関数。固定値だった `IRecordingStreamCreator.PREP_TIME` の参照箇所 (予約タイマー・チューナー再利用判定・endAt 変更待ち) をすべて設定値へ置き換えた
- **ディスク空き容量の取得をネイティブモジュールから Node.js 標準へ移した**: `diskusage-ng` (node-gyp ビルドが要るネイティブモジュール) をやめ、`fs.statfs` (Node 18.15 以降) を使う `src/util/DiskSpaceUtil.ts` に集約した。**Windows 実機で動作確認済み** (`Win32_LogicalDisk` の値と一致)。macOS でも確認。置き換え先は録画先の空き判定・ストレージ監視 (`StorageManageModel`)・ストレージ API (`StorageApiModel`) の 3 箇所で、`package.json` から `diskusage-ng` 依存を削除した

- **録画先の空き容量が足りない場合に次の保存先へ自動で振り替えるようにした**: 録画開始前に「番組長 × 放送種別ごとの想定ビットレート ÷ 8 + 余裕」で予想サイズを出し、`config.recorded` の順に空きを見て最初に収まる保存先を選ぶ。満杯になり次第、順次さらに次の候補へ送る。どこも足りない場合は最も空きが大きい保存先を使って error ログを出す (全損を避ける)。既定ビットレートは GR 19 / BS 26 / CS・SKY 20 / 4K 40 Mbps、余裕は 3072MB。設定は `recording.storageFallbackEnabled` / `storageFallbackMarginMB` / `storageFallbackBitrateMbps`。**背景**: 実機の第一保存先 (D:) が満杯だったとき、録画開始後に `ENOSPC` で落ちて 0 バイトのファイルと失敗した録画情報だけが残り、リトライしても同じディレクトリへ書きに行くため復旧しなかった。判定は `RecordedDirCapacity.ts` の純粋関数、空き容量の取得は `RecordingUtilModel` (既存依存の `diskusage-ng` を再利用)

## 2026-08-19

- **予約タイマーが setTimeout の 32bit 上限で即発火するのを直した**: Node.js の `setTimeout` は遅延が 2^31-1 ms (約 24.8 日) を超えると警告付きで 1ms へ丸めて即発火する。数週間先の時刻指定予約で録画準備 (`RecorderModel.setTimer`)、イベントリレー確認 (`setEventRelayTimer`)、service stream の予約終了ハードタイマー (`RecordingStreamCreator.setEndTimer`) がその場で走っていた。`src/util/LongTimer.ts` が上限以下のチャンクへ分割して再武装する
- **`RecordingStreamCreator` の timer 二重管理を解消**: `timerIndex` を廃止し、stream の寿命は `StreamSession` へ一本化した
- **programId 録画をサービスストリーム境界制御へ移行**: 既定の `recording.programStreamMode: service` で TS 到着と EIT[p/f] を分離し、present/following の対象 eventId、soft 60 秒 / hard 5 分の安全弁、最大 8 MiB (188-byte packet 単位) の開始待ちリングバッファ、present event 変更・終了タイマー・EPG endAt 更新を EPGStation 側で管理する。Mirakurun の共有 `priority` は変更せず各 stream request option へ明示する。stream 実体ごとに timer と正常終了理由を持たせ、古い再試行の終了通知が新しい stream を閉じないようにした。録画準備中 (stream 未登録) に EPG 追従で `endAt` が動いた場合は録画開始まで待ってからハードタイマーへ反映する — 待たずに諦めると `create()` へ渡した古い `endAt` のままタイマーが張られ、延長を追従したはずの録画が旧終了時刻で尻切れになる。`program` は Mirakurun の開始・終了境界をそのまま使う切り戻し用として残した

## 索引

### シリーズ管理・作品辞書

- シリーズの引き当てキー (`normalizedTitle`) に録画タイトルの余計な文字列が残っていたのを、メタデータ再取得で一括修正するようにした
- 録画が 1 件も無いシリーズが EPG 更新のたびに量産されるバグを修正した
- シリーズ詳細の上部に概要ヘッダを置き、アイキャッチ画像と作品情報を一目で分かるようにした
- しょぼいカレンダーのコメントを Wiki 記法として描画し、シリーズ画面の導線を整理した
- しょぼいカレンダーのコメントを同期し、画面から編集・削除できるようにした
- シリーズ名を外部辞書の正式タイトルへ同期するようにした (手動編集・解除つき)
- 話数マッピングの精度を上げた (しょぼいカレンダーの放送予定照会・話数表記の拡充・特番の除外)
- シリーズ周りの UI を改善した (外部サイトへのリンク・戻る操作での検索結果復元・ページ番号指定)
- LLM が誤学習したエイリアス辞書を設定画面から修正できるようにした
- 録画が 0 件のシリーズ (自動生成の抜け殻) を画面から削除できるようにした
- エイリアス辞書の画面から、同期済みマスタを横断検索してシリーズを作れるようにした
- 誤って作られたシリーズの掃除 (複数選択マージ・前方一致候補) と、話数・放送種別の一括編集を画面から行えるようにした
- Annict 公式 API を作品辞書として取り込み、シリーズ照合の精度をさらに引き上げた
- シリーズ一覧に並べ替え・クール絞り込み・3 種の表示形式・各種バッジを追加した
- Wikidata を 3 つ目の作品辞書として統合し、アニメ以外のジャンルを照合できるようにした
- シリーズ照合の LLM フォールバックをシリーズ単位へ拡張し、結果をマッチングルールとして蓄積するようにした
- シリーズ一覧にアイキャッチ画像を表示するようにした
- 放送枠の冠 (先頭ブロック) の除去規則を一般化し、確定率を 92.9% → 94.9% に改善
- しょぼいカレンダーのアニメ作品タイトルを一括取得し、シリーズ自動マッピングの「正解辞書」として使うようにした
- シリーズの欠番検出と放送種別 (初回 / 再放送 / 遅れ放送) の判定に外部システムのデータを使うようにした
- シリーズ単位で「録画をまとめて再問い合わせ」できるようにした
- 既存録画のシリーズ化バックフィルバッチを追加（S20、サーバ側のみ）
- シリーズ管理 (S8〜S11) の未確定キュー・マージ/分割・エイリアス・Undo API を追加
- シリーズ手動オーバーライドを追加（S11） / シリーズライブラリUIを追加（S10）
- シリーズ自動マッピングエンジンを追加（S9） / シリーズ管理のデータ基盤を追加（S8）
- 外部メタデータプロバイダー基盤を追加（S12）〜 Annict GraphQL連携を追加（S16）
- 番組表とシリーズの双方向連携を追加（S14） / 再放送・欠番・複数局録画の分析を追加（S15）
- Next Up パネルを追加（S17）

### EPG 追従・予約・録画実行

- 2026-09-28 本番 Windows / MySQL / recisdb-proxy-rs で確認した予約29・録画18587 (ＮＨＫ総合１・大分、07:26:42〜07:29:42) の結果列未保存を修正。267,901,504 byte (188 byte 格子一致) で正常終了し session は `FINISHED / completed / scheduled-end` だったが、`GET /api/recorded/18587` は `recordingStatus: null` / `endReason: null`。関連付き Recorded 全体を更新して TypeORM の relation property エラーになっていたため、終了時・起動時 partial 確定を結果列専用更新へ変更し、ハーネスにもリレーション誤更新の例外を追加。SQLite ITA で従来更新の失敗と専用更新後の永続化を検証。
- 同実機で時刻指定予約が予定開始07:26:42に対し07:27:38に開始し56秒欠落した問題を修正。録画準備時に予約時刻と `ProgramDB.findSchedule()` の番組 `startAt` が前後2分以内なら境界予約として延長待ちを維持し、番組途中の予約は開始マージン到達時に `timeSpecifiedMidProgram` で開始する。ProgramDB の `startAt` は EIT や Mirakurun の更新で上書きされる場合があり、判定は開始ゲート設定時に一度だけ行う。準備時点で延長が番組表に反映済みなら境界予約にならず予約時刻で開始するが、開始ゲートの soft timeout は最大60秒のため、前番組を録る量の増加も最大60秒。

- 番組表の全件更新が主キー重複で落ちるのを直した (Issue #17)
- ARIB TR-B14 の EIT[p/f] 運用に合わせ、時刻指定予約の録画開始判定で following の start_time も利用し、present 更新前の録画開始遅延を防ぐようにした
- 録画開始判定用の EIT[p/f] で current_next_indicator と CRC-32 を検証し、未適用または破損したSIを開始判定に使わないようにした

- 前番組の放送時間が未定で EIT の更新を取りこぼした場合でも、開始ゲートの上限後に次番組の録画を開始して録り逃しを防ぐようにした

- 時刻指定予約の録画開始ゲートで、EIT を読めない場合の timeout が録画準備直後に発火しても、予約時刻の開始マージンより前に録画を開始しないようにした

- 録画開始ゲートを EDCB の事前チューナー準備・event_id 判定に合わせた
- `programId` 予約の録画開始判定を Mirakurun の `TSFilter(eventId)` と整合させた
- 前番組の延長中に録画が始まって前番組が録れてしまうのを防いだ (EIT[p/f] による録画開始ゲート)
- EIT[p/f] を視聴画面・番組表へ即時反映するようにした (+ 放送時間未定の番組の扱いを修正)
- EIT[p/f] の通知がクライアント画面に反映されていなかったのを直した
- EPG のリアルタイム同期を追加した (災害時の特番割り込み・番組延長を即時に DB へ反映する)
- EPG 追従 (EIT[p/f]) の経過を info ログに出し、予約画面にも状態を表示するようにした
- 放送時刻未定・番組延長で開始が遅れた場合の録画開始待ちを延ばし、設定可能にした

### 視聴・ストリーミング・データ放送

- Safari / iPad のオフライン保存で 10bit HEVC の Original を候補から外していた問題を修正した (オフラインは WebKit + 10bit でも保存・再生し、オンライン再生の HLS 退避は維持)
- オフライン保存した tsreplace HEVC 録画の黒画面を修正した (Range 無しの初回要求を Service Worker が `416` ではなく全体 `200` で返す)
- 画質選択 UI を一般ユーザー・技術ユーザーの両方に分かるように改善した (`PlaybackLabelUtil` への表示ラベル一元化、HDR バッジ表示バグ修正、詳しく表示トグル、配信方式とのセレクタ相互追随)
- 録画の HLS 再生が 1〜2 分で止まったまま戻らなくなるのを直した (エンコード抑制のデッドロック)
- 録画の HLS 再生中に、エンコードの最新位置へ勝手に飛ばされていたのを直した
- 録画ファイルの配信で音ズレしていたのを直した (rigaya 系エンコーダのフレームレート誤検出)
- エンコードが進むとチャプターマーカーがシークバー上で動いていたのを直した
- tsreplace 出力 (.ts) のチャプターがシークバーに出なかったのを直した
- 録画ファイルのストリーミングが、ファイル名に空白や括弧を含むと必ず失敗していたのを直した
- 配信を画質優先へ調整し、音声トラック切り替え・チャプター表示・プレイヤー機能を追加した
- HLS 配信を LL-HLS (EXT-X-PART) にし、録画済み HLS も fMP4 化して HEVC / iOS で再生できるようにした
- 放送中画面でチャンネルを選んでも DPlayer の映像が切り替わらないバグを修正した
- 視聴画面 (放送中・録画再生) をダークモード・ライトモードの両方に対応させた
- 録画の再生速度がライブ視聴にも波及していたのを直した
- ライブ HLS の遅延を詰め、m2ts-ll (mpegts 配信) の ARIB 字幕が出ない問題を修正した
- 上記の低遅延化 (`-flags low_delay`) が QSV 実運用で「ずっとかくつく」不具合の原因だったため除去した
- ライブ視聴のニコニコ実況コメントを放送波の時刻 (TDT / TOT) で遅延補正するようにした
- 視聴画面 (ライブ / 録画) をテレビ風の全画面レイアウトにした
- 視聴画面で別の録画へ切り替えても再生が変わらない問題を修正した
- 視聴履歴の一覧画面を追加した / 視聴履歴の一覧から再生方法を選べるようにした
- データ放送 (BML) に対応した
- 視聴画面から Bluesky / Misskey へ投稿できるようにした (SNS 投稿パネル。Misskey は MiAuth によるワンクリック連携)
- SNS 投稿パネルにタイムライン表示・リアクション・カスタム絵文字のサーバー側を追加した (Misskey はリアルタイム WebSocket 中継)
- SNS 投稿パネルのタイムライン表示・リアクション・絵文字/MFM 装飾ピッカーのクライアント側を仕上げた
- SNS 投稿パネルを実機での利用フィードバックにもとづき改善した (リアクション絵文字が画像にならない不具合修正、絵文字ピッカーの検索主体化、投稿とタイムラインの縦分割同時表示、本文のライブプレビュー)
- 録画プレイヤーの視聴履歴 UI を追加（S2） / 視聴履歴のサーバー基盤を追加（S1）

### 録画ファイルの解析・取り込み

- 外部録画ファイルの取り込み済みパスを除外し、同一番組の強一致を既存録画へのソース追加へ自動変換するようにした
- tsreplace 出力で `video_file.startAt` が数分ずれる原因だった、ファイル先頭時刻の採用条件を直した
- tsreplace 出力を含む録画の `video_file.startAt` を最初の映像 PTS の実時刻へ補正し、ニコニコ実況と再生位置 0 秒を同期させた
- エンコード結果が壊れていても「成功」として登録され、元の TS が消えていたのを直した
- EDCB からの録画情報登録と TS ファイルのアップロードが失敗していたのを直した
- 録画 1 件だけ TS を再解析できるようにした (過去に取り込んだ録画の番組情報の補完)
- 取り込み・アップロードした TS でも、EPGStation で録画した番組と同じ項目を表示できるようにした
- 録画ファイルのアップロードで、TS ならファイルだけ上げれば番組情報をサーバー側で自動作成するようにした
- 「不明な放送局」と表示される録画を、TS 解析結果 (SDT) の局名で埋めるようにした
- 録画ファイルの一括解析をサーバー常駐ジョブにし、ffprobe メタデータも全件を強制再解析できるようにした
- 録画ファイルの TS (PSI/SI) を解析し、放送局・番組情報を DB に持つようにした
- `video_file.startAt` (TDT/TOT 由来) を PCR で補正し、録画詳細画面の開始・終了時刻のズレを解消した
- TS 解析の読み出し位置をファイル先頭からファイル中央へ変え、相乗りサービスの中から本編サービスを選ぶようにした
- tsreplace 系のエンコード出力を TS 解析の対象に含め、解析済みファイルも含めた強制再解析機能を追加した
- 録画の放送局名を TS 解析結果 (SDT) 優先で表示し、一覧のタイトル表示を切り替えられるようにした
- 外部録画ファイル (EDCB 等) の取り込み機能を追加・全面改修（S18）

### 設定・認証・更新・運用

- リバースプロキシ配下でログ画面の内容が表示できなかったのを直した (ログファイル id から "/" を排除)
- サーバー設定の「更新」タブから EPGStation を再起動できるようにした
- 新しいバージョンの公開を Web UI で知らせ、ワンクリックで更新できるようにした
- Web UI / API にログイン認証を追加した (既定は無効)
- SSO (Google / GitHub) ログインと権限管理を追加した
- 設定ファイルが無い場合に自動生成するようにした (ログ設定・enc.js)
- config.yml を画面から編集できるようにした (DB オーバーレイ方式)
- 設定項目の定義を一本化し、実効値の決まり方 (既定値 → config.yml → 画面) を出所ごとに表示できるようにした
- ログレベルを GUI から変更できるようにした / ログ画面をログの構造に沿って表示するようにした
- 秘密情報の暗号化鍵を `data/key/secret.key` へ自動生成するようにした
- 外部サービスのエンドポイント URL を設定画面から差し替え可能にした
- 機能フラグを opt-in (既定 OFF) から opt-out (既定 ON) へ切り替えた
- Amatsukaze のエンコードが成功しても録画として登録されないことがあったのを直した
- Amatsukaze から受け取った日本語が文字化けしていたのを直した
- Amatsukaze へのエンコードが投入直後にキャンセル扱いで失敗していたのを直した
- Amatsukaze へのエンコードが何も起きずに失敗していたのを直した (RPC メソッド ID のずれ)
- エンコード失敗時に原因が何もログに残らなかったのを直した
- 録画後エンコードを Amatsukaze に投げ、進捗・処理状況・失敗理由をエンコード画面へリアルタイム表示できるようにした
- DBベースのランタイム設定ストアを追加（S5） / サーバー設定GUIと秘密情報保護を追加（S6）
- Webhook / Discord 通知基盤を追加（S3） / 通知設定GUIを実配送へ統合（S7）
- ホームダッシュボード集約APIを追加（S4）
- 段階導入向けの開発・テスト基盤を追加（S0）

### UI・表示全般

- スマホ表示の一斉点検で見つかった見切れを直した
- バージョン表記と番組表の日付が見切れるのを直した (Issue #18)
- Amatsukaze のエンコードで進捗バーの値がおかしかったのを直した
- エンコード画面で進捗バーの上の状況表示が見切れていたのを直した
- 通知は届いているのに画面が更新されない原因 (socket.io のコールバックを Vue が追跡できていなかった) を直した
- 設定画面の不具合を直した (スナックバーの背景が透明・サーバー設定への導線が黙って消える・未保存かどうか分からない)
- システム全体のテーマカラーを設定画面から選べるようにした
- トグルスイッチとプログレスバーが白黒で表示され、オン / オフが分からなかったのを直した
- 放映中 (`/onair`) にピン留めタブを追加し、初期表示にした
- 系列局の一覧画面を追加した (選ぶと系列別の番組表へ遷移する)
- 録画済み一覧から複数選択してまとめてエンコードできるようにした
- サーバー設定画面を中心に、スマホ・タブレットでの表示崩れを直した（レスポンシブ対応 フェーズ1）
- 番組表以外の画面でもダーク/ライト両モードで色が破綻していた箇所を直した（レスポンシブ対応 フェーズ2）
- タグ管理・シリーズ統合ダイアログのセレクトボックスが選択肢を表示できない不具合を修正
- 高度タグ・全文検索・保存検索を追加（S19、サーバ側のみ）
- サーバー設定画面 (S6・S7) の欠陥修正・未実装機能の追加と、録画検索 UI の高度化

### 基盤・互換性

- `api.yml` の不正な `nullable` 指定で Web API の一部ルートが登録されず 404 になっていたのを直した
- 削除やエンコード進捗が画面に即時反映されない (socket.io がリバースプロキシ経由で繋がらない) のを直した
- EPG が取れていない放送局も放映中の一覧に出すようにした / リモコンキー順に並ばない原因を潰した
- 全サービスを列挙して返すチューナーサーバ (recisdb-proxy) で放映中・番組表が壊れるのを直した
- 新4K8K衛星放送 (BS4K / CS4K) に対応した
- 本家 Mirakurun / mirakc など他の Mirakurun 互換実装にも接続できるようにした
- DB 層 (`src/model/db/`) で例外を握り潰していた箇所にログを追加し、不具合調査を追いやすくした
- reasoning 系モデルで LLM の応答が空になる問題に、上限の自動引き上げで対処した
- Annict 接続テストのエラーメッセージが誤解を招く問題を修正
- Mirakurun / EPGStation 本体への変更 (末尾の 3 項目)

---

## 変更履歴 (新しい順)

- **tsreplace 出力を含む録画の `video_file.startAt` を最初の映像 PTS の実時刻へ補正し、ニコニコ実況の再生位置 0 秒と同期させた**
    - **背景**: 既存の TDT/TOT + PCR 補正は「ファイル先頭付近の PCR が実時間で何時か」を求めていたが、tsreplace 等で PTS/PCR が再構成されると最初に表示される映像 PTS と先頭 PCR の間に数秒の差が残り、`JikkyoKakologClient` の `startAt + currentTime` と実放送時刻がずれる
    - `TsPlaybackTimeResolver` が PMT から PCR_PID と映像/音声 PID を特定し、先頭 PCR と最初の映像 PTS (無ければ音声 PTS) を同じ 27MHz 時間軸へ載せ、`firstTdtAt + (firstMediaPts - firstPcr)` を playback 0 の実時刻として返す
    - 対象サービスの PMT が示す PCR_PID だけを使う。`TsInfoAnalyzer.scanHeadTime()` が TDT を「その PCR_PID の先頭 PCR」へ引き戻して `firstTdtAt` を作っているため、両者の基準点が一致する。別サービスの PCR からは推測しない
    - 33bit の PTS/PCR wrap に対応し、5 分を超える不自然な差や必要情報不足時は従来の `firstTdtAt` へフォールバックする
    - `EncodeFinishModel` は `addVideoFile()` の直後に `analyzeAll()` を呼び、tsreplace 出力も登録直後に TS/ffprobe 解析して `startAt` を保存する。既存ファイルも TS 再解析で更新できる
    - **外部取り込み経路も直した**: `RecordedManageModel.analyzeTsInfoForImport()` が `option.fileType !== 'ts'` で早期 return していたため、外部で作った tsreplace の `.ts` を `fileType: 'encoded'` で取り込むと PSI/SI 解析ごと飛ばされ `firstTdtAt` が取れず、startAt 補正も効かなかった。アップロード経路 (`createRecordedFromUploadedTsFile()`) と同じく実ファイルの拡張子で判定するようにした
    - テストは +2.5 秒オフセット、wrap、音声 PTS fallback、異常値拒否、エンコード完了後の自動解析、取り込み時の拡張子判定を固定した

- **録画開始ゲートを EDCB の事前チューナー準備・event_id 判定に合わせた**
    - EDCB は録画マージン前にチューナーを READY 化して対象チャンネルを開き、EIT[p/f] を取得する。ぴったり録画は present の event_id 一致で開始し、不一致の別番組を timeout で録画しない
    - EPGStation も programId 予約では event_id 不一致のまま開始せず、時刻指定予約だけを開始時刻・放送時間未定・timeout で判定する
    - 時刻指定予約は録画準備時にチャンネルストリームを開いたまま開始ゲートへ渡し、待機中から EIT[p/f] を解析する。予約時刻直前まで読み捨てる経路を廃止した
    - EIT を先に検出した場合も、実際の録画開始は `timeSpecifiedStartMargin` まで待つ。EDCB の「事前準備」と「実録画開始」の状態を分離した
    - EIT[p/f] が届かない場合に判定を進める独立タイマーと、予約側・on air 側 eventId のログは維持する
    - `programId` 予約では Mirakurun の `getProgramStream` / `TSFilter(eventId)` が対象 event_id の EIT[p/f] 一致まで出力を保留するため、EPGStation は最初のデータ到着を開始条件とする。EPGStation 側で EIT を二重に待って開始が遅れることを防ぎ、データ未到着時は従来どおりリトライする

- **録画の HLS 再生が 1〜2 分で止まったまま戻らなくなるのを直した (エンコード抑制のデッドロック)**
    - **症状**: 録画ファイルを HLS で再生していると 1〜2 分ほどで映像が止まり、そのまま復帰しない。
      サーバー側のストリームは生きたまま (`keep` は届き続ける) で、`stream.log` にもエラーが出ない
    - **原因**: 「エンコードが再生位置より先行しすぎたら止める」抑制 (`MAX_AHEAD_SEGMENT_NUM` = 60) が
      **エンコードを完全に止めていた**ため、プレイリストが一切更新されなくなっていた。
      LL-HLS のプレイヤー (特に iOS Safari のネイティブ HLS) はブロッキングプレイリスト要求
      (`?_HLS_msn=<次の seq>`) の応答が変化してから次のセグメントを取得するので、
      更新が止まると**新しいセグメントを取りに来なくなる**。すると先行量の基準である
      「クライアントが取得した最新 seq」(`lastServedSeq`) も進まないため、
      先行量が減らずエンコードも再開しない、という相互待ちになる。
      実際のアクセスログでは、クライアントが seq 118 まで取得した時点でエンコードが seq 179 まで先行し
      (先行 61 > 60)、以後は `?_HLS_msn=180` が 6 秒のブロッキングタイムアウトで繰り返されるだけで、
      セグメント取得が 1 本も発生していなかった
    - **対処**: 抑制を「完全停止」から**超過量に比例した短い停止**へ変えた
      (`RecordedStreamBaseModel.throttleEncodeIfTooFarAhead()`)。
      停止時間 = (先行量 - `MAX_AHEAD_SEGMENT_NUM`) × `PACE_INTERVAL_PER_SEGMENT` (100ms)、
      上限 `MAX_PACE_INTERVAL` (5 秒) で、**先行量が減っていなくても必ず再開する**。
      超過が小さいうちは 100ms 程度の細かい停止で済むので供給が滑らかに保たれ、
      超過が広がるほど停止が長くなって先行が抑えられる。プレイリストは常に更新され続ける
    - **経緯**: 最初は「1 秒止めて再開」の一定間隔 ON/OFF で実装したが、これだと
      **再生がとびとびになった**。停止中もエンコーダはパイプバッファへ書き込み続けるため、
      再開時に一気に流れ込み、配信が「バーストと空白の繰り返し」になるのが原因。
      比例制御へ変えて停止を細かくすることで解消した。
      同時に、保険として残していた完全停止 (`HARD_MAX_AHEAD_SEGMENT_NUM`) も廃止した
      (プレイヤーが一時停止していても、止めた瞬間にプレイリストが凍結する経路を残さないため)
    - **注意点**: 録画済み in-memory HLS では**エンコードを完全に止めてはいけない**し、
      **粗い ON/OFF で間引いてもいけない**。止めるとプレイリストが更新されず、
      プレイヤー側から見て「サーバーが停止した」状態になる。
      先行を抑えたいときは「止める」のではなく「滑らかに遅くする」こと
    - **検証**: `test/ut/recorded-hls-memory-stream.test.js` (超過が小さいときの短い停止・
      超過に比例した停止・上限での頭打ち・抑制不要時の 4 ケース)

- **Amatsukaze のエンコードが成功しても録画として登録されないことがあったのを直した**
    - **症状**: Amatsukaze 側ではエンコードが正常に終わっているのに、EPGStation では失敗になり
      録画ファイルが登録されない。ログには
      `EBUSY: resource busy or locked, rename ...` が出る
    - **原因**: Amatsukaze は**出力先ディレクトリしか受け付けず**、ファイル名は入力 TS から
      自分で決めて**同名があれば上書きする**。一方 EPGStation は `%OUTPUT%` を決めるときに
      重複を避けて `(1)` を付けるため、両者の名前が食い違うことがある。
      食い違った分を `%OUTPUT%` へ移動しようとするが、**タスク完了直後は Amatsukaze が
      まだ出力ファイルを掴んでいる**ため Windows では `EBUSY` になる
    - **対処**: 移動をやめ、**Amatsukaze が書いた場所をそのまま結果として使う**ようにした。
      エンコードコマンドが標準出力へ `{"type":"output","path":"..."}` を出すと、
      `EncoderModel` がそのパスを登録する (`reportedOutputFilePath`)。
      予約したパスの解放は従来どおり EPGStation が決めたパスに対して行う
    - **注意点**: 字幕 (`.ass`) やチャプター (`.chapter.txt`) は動画と同じベース名で
      並んでいるため、移動しなくなったことで**むしろ確実に対応が取れる**ようになった。
      `{"type":"output"}` は Amatsukaze 連携に限らず、出力先を自分で決めるコマンドなら使える
    - **検証**: `test/ut/encoder-reported-output.test.js`

- **Amatsukaze から受け取った日本語が文字化けしていたのを直した**
    - **症状**: エンコード画面の状況表示と `AmatsukazeAddTask` のログで日本語が
      `�G���R�[�_` のように化ける
    - **原因**: Amatsukaze と `AmatsukazeAddTask` は日本語 Windows の ANSI コードページ (cp932) で
      コンソール出力を吐くが、EPGStation 側は UTF-8 として読んでいた
      (`String(data)` / `Buffer.toString('utf8')`)
    - **対処**: `src/model/amatsukaze/AmatsukazeTextUtil.ts` を追加し、
      **UTF-8 として成立していればそのまま、崩れていれば Shift_JIS として読み直す**
      (環境によっては UTF-8 で出ることもあるため決め打ちにしない)。
      Node 24 は full ICU 同梱なので `TextDecoder('shift_jis')` がそのまま使える (追加依存なし)
    - **注意点**: 子プロセスの出力はチャンクが**文字の途中で切れる**ため、
      受け取るたびに変換すると分割位置の文字が化ける。`LineDecoder` がバイト列のまま溜めて
      改行で区切ってから変換する。RPC のコンソール出力 (base64) は 1 件で完結しているのでそのまま変換してよい
    - **検証**: `test/ut/amatsukaze-text-util.test.js`

- **Amatsukaze のエンコードで進捗バーの値がおかしかったのを直した**
    - **症状**: 進捗バーが飛んだり、途中で止まったまま動かなくなったりする
    - **原因 1 (関係ない百分率を拾う)**: 進捗は
      `[60.7%] 29701/48918 frames: 132.14 fps, ... GPU 21%, VD 58%` の**行頭の `[...%]` だけ**だが、
      行内の最初の百分率を拾う実装だったため、進捗行が出ない段階では
      `encode time 0:04:42, CPU: 10.8%` や `未出力フレーム: 43（0.050%）` を進捗として読んでいた
    - **原因 2 (CR で行を分けていなかった)**: エンコーダの進捗行は改行ではなく **CR で同じ行を上書き**する。
      分けていなかったため複数回分の進捗が 1 行に繋がり、最新ではなく**最初の値**を読んでいた
      (画面のログ表示も古い進捗が出続けていた)
    - **原因 3 (`State.Progress` を進捗として使っていた)**: これは**キュー全体**の進み具合
      (完了したアイテムの割合) で、個々のタスクの進捗ではない。実測でも実行中 20 秒間
      `0.8713826366559485` から動かなかった
    - **対処**: 進捗は自分のタスクのコンソール出力から、**行頭 `[n%]` の形のときだけ**拾う。
      コンソール出力は CR でも行に分ける。`State.Progress` は使わない。
      百分率が出ない段階 (`1066フレーム完了 125.36fps` のように総数が分からない出力) では
      **直前の値を保つ** (0% へ戻すとバーが行き来して読めなくなる)
    - **注意点**: Amatsukaze の処理は 解析 → ロゴ/CM 検出 → エンコード → mux と段階が分かれており、
      百分率が出るのはエンコード段階だけ。**全体を通した進捗を出す手段は無い**
    - **検証**: `test/ut/amatsukaze-task-watcher.test.js` (実データの進捗行で固定)。
      実行中のタスクに対して確認し、1.6% → 4.8% と単調に増えることを見ている

- **エンコード画面で進捗バーの上の状況表示が見切れていたのを直した**
    - **症状**: エンコードの状況 (Amatsukaze のコンソール出力など) が 1 行に収まらず、
      末尾が `…` で切られて失敗理由や進捗が読めない
    - **対処**: `EncodeSmallCard.vue` の状況表示 (`encodeInfo`) だけ折り返すようにした
      (`.encode-info`)。カード内の他の行 (番組名・放送局・日時) は 1 行のままにしてある
    - **注意点**: 行数は制限していない。途中で切ると失敗理由の肝心な部分が読めなくなるため。
      表示元の 1 行は `AmatsukazeTaskWatcher.MAX_LOG_LENGTH` (200 文字) で頭打ちになっている

- **Amatsukaze へのエンコードが投入直後にキャンセル扱いで失敗していたのを直した**
    - **症状**: 画面からエンコードを実行すると、Amatsukaze には正しくタスクが積まれて
      エンコードも走るのに、EPGStation 側は数秒で失敗になる。
      ログには `Amatsukaze から出力ファイルのパスを取得できませんでした` が出る
    - **原因 1 (投入前のタスクを掴む)**: `AmatsukazeTaskWatcher` は入力 TS のパスでタスクを識別するが、
      `start()` が `AmatsukazeAddTask` の実行より**前**に `requestAll()` を呼ぶため、
      その応答に含まれる**同じ録画の過去のタスク** (前回失敗した分など。Amatsukaze のキューは
      完了しても消えない) を自分のタスクと取り違えていた。過去のタスクは
      `Complete` / `Failed` / `Canceled` なので、投入した瞬間に終了通知が飛ぶ
    - **対処 1**: 探索はタスク投入が済んでから (`markTaskAdded()`) しか行わないようにし、
      投入前に見えていたアイテムの id は控えて候補から外す。
      投入したタスクが 60 秒経ってもキューに現れない場合はエラーにする
    - **原因 2 (出力パスが取れない)**: 現行の Amatsukaze は完了しても `ActualDstPath` を返さず
      `null` のままで、`DstPath` (**拡張子の付かないベース名**) しか得られない。
      実ファイルは `<DstPath>.hevc.ts` のように出る
    - **対処 2**: `ActualDstPath` が無ければ `DstPath` から実ファイルを探すようにした
      (`src/model/amatsukaze/AmatsukazeOutputUtil.ts` の `findOutputByBase()`)。
      出力先には同じベース名で字幕 (`.ass`) やチャプター (`.chapter.txt`) も並ぶため、
      それらを除いた上で最も大きいものを本編とみなす
    - **注意点**: 副産物は動画の**最後の拡張子を差し替えた**名前で出る
      (`foo.hevc.ts` に対して `foo.hevc.chapter.txt`)。`ChapterFileUtil` も同じ規則で探すので、
      出力を別名へ移動するときは `listSideCarFiles()` で副産物も一緒に運ぶこと
      (運ばないとチャプターがシークバーに出なくなる)
    - **検証**: `test/ut/amatsukaze-task-watcher.test.js` / `test/ut/amatsukaze-output-util.test.js`

- **録画の HLS 再生中に、エンコードの最新位置へ勝手に飛ばされていたのを直した**
    - **症状**: 録画ファイルを HLS で再生していると、しばらく (1〜2 分) おきに再生位置が
      エンコード済みの最新位置へ強制的に飛ばされる
    - **原因**: 録画ファイルのエンコードは実時間の数倍速で進むため、再生位置との差が
      再生時間の倍以上の速さで開いていく。in-memory ストアは録画済みでもセグメントを
      180 本 (約 3 分) しか保持せず古いものから捨てるので、**約 90 秒でプレイリストの先頭が
      再生位置を追い越す**。
      hls.js は録画済みのプレイリストも live 扱いで読む (成長し続ける = `#EXT-X-ENDLIST` が無い)
      ため、再生位置がプレイリストの範囲外になると `StreamController.synchronizeToLiveEdge()` が
      ライブエッジ = エンコード最新位置へ `media.currentTime` を書き換える。
      なお `liveMaxLatencyDurationCount` の既定は `Infinity` なので、
      発火しているのは遅延しきい値ではなく**「再生位置がスライディングウィンドウの外」**の条件
    - **対処**: エンコードが再生位置より一定以上先行したら止めるようにした。
      `HLSMemoryStoreModel` がクライアントの取得済みセグメント seq を覚え
      (`getAheadSegmentNum()`)、`RecordedStreamBaseModel` が先行 60 セグメント (約 60 秒) を超えたら
      エンコーダの標準出力の読み出しを止める。パイプが詰まってエンコーダ自身が書き込みで
      ブロックするため、追いつけば読み出しを再開するだけで戻る (0.5 秒間隔で確認)
    - **注意点**: 先行分はそのまま「シークに即応できる範囲」でもあるので、
      `MAX_AHEAD_SEGMENT_NUM` を短くしすぎないこと。保持数
      (`RECORDED_RETAIN_SEGMENT_NUM` = 180) より十分小さい値である必要がある
    - **その後の変更**: この「完全に止める」実装は、プレイリストの更新まで止めてしまうために
      再生が止まったまま戻らないデッドロックを起こしていた。現在は実時間ペースまで落とす方式に
      変えてある (索引の「録画の HLS 再生が 1〜2 分で止まったまま戻らなくなるのを直した」を参照)

- **Amatsukaze へのエンコードが何も起きずに失敗していたのを直した (RPC メソッド ID のずれ)**
    - **症状**: Amatsukaze 連携のエンコードプリセットを選ぶと、エンコードが 0.3 秒ほどで失敗する。
      Amatsukaze 側のキューには何も積まれず、`encode.log` には `exit code: 1` と
      `encode failed: <id>` しか残らないため、原因がまったく分からない状態だった
    - **原因**: `RPCMethodId.Request` の値が実際の Amatsukaze と 1 ずれていた (EPGStation 111 / 実際 112)。
      現行の Amatsukaze では `ChangeItem` (103) より後ろにメソッドが 1 つ増えており、
      `Request` 以降の ID が後ろへずれている。**知らない ID のフレームを受け取った AmatsukazeServer は
      エラーを返さずソケットを閉じる**ため、クライアント側には `read ECONNRESET` しか届かない。
      `AmatsukazeTaskWatcher.start()` はタスク投入より前に `requestAll()` を呼ぶので、
      `AmatsukazeAddTask` を実行する前に落ちていた (= キューに何も残らない)
    - **確認方法**: 32768 への通信を中継してダンプするプロキシを挟み、本物の Amatsukaze クライアント
      (`AmatsukazeGUI.exe -l client`) が送るフレームと突き合わせた。ヘッダ先頭 2 byte が
      `70 00` (= 112) で、EPGStation が送っていた `6f 00` (= 111) と食い違っていた。
      **ID を疑うときはこの方法で実機の通信を見る**こと。ソースからの推測では気づけない
    - **実装場所**: `src/model/amatsukaze/IAmatsukazeRpcClient.ts` の `RPCMethodId`
    - **注意点**: 実測で裏を取れたのは `AddQueue` = 102 / `ChangeItem` = 103 / `Request` = 112 と、
      受信側 (200 番台) が据え置きであること。`EndServer` を含む 110 以降の残りは未検証なので、
      新しく使うときは必ず実機で確かめる (`EndServer` は誤って呼ぶとサーバが止まる)。
      **Amatsukaze のバージョンを上げたときに再びずれる可能性がある**

- **エンコード失敗時に原因が何もログに残らなかったのを直した**
    - **症状**: エンコードが失敗しても `encode.log` には終了コードしか出ない。
      エンコーダが標準エラーへ出した失敗理由が消えてしまい、調査の取っ掛かりが無かった
    - **原因**: エンコードプロセスの標準エラーは `log.encode.debug` で書いていた。
      標準エラーには進捗表示が延々と流れてくるため debug に落とすのは妥当だが、
      既定のログレベル (info) では失敗理由まで一緒に捨てられていた
    - **対処**: 標準エラーの直近 20 行 (`EncoderModel.STDERR_LOG_LINES`) を控えておき、
      失敗したとき (終了コードが 0 以外 / 出力ファイルが壊れている) だけ error として出し直すようにした
      (`src/model/service/encode/EncoderModel.ts` の `addStderrLog()` / `logStderr()`)
    - **注意点**: 正常終了時とキャンセル時は従来どおり出さない (進捗表示でログが埋まるため)

- **録画ファイルの配信で音ズレしていたのを直した (rigaya 系エンコーダのフレームレート誤検出)**
    - **症状**: エンコード済み録画ファイルを HLS / mp4 で再生すると音と映像がずれる。
      しかも再生時間に比例してずれが開いていく。ライブ視聴と録画中ファイルの再生では起きない
    - **原因**: rigaya 系エンコーダ (QSVEncC / NVEncC / VCEEncC) は入力ファイル先頭付近の
      タイムスタンプからフレームレートを推定する。録画 TS (特に Amatsukaze の tsreplace 出力) は
      先頭のタイムスタンプが不揃いなため**推定を外す**。実測では 59.94fps のファイルを
      31.75fps (`4540/143`) や 44.96fps (`45000/1001`) と誤検出し、その速度で出力するため
      映像だけが実時間より遅れていく。音声は `--audio-copy` で元のタイムスタンプのまま流れるので、
      ずれは再生時間に比例して開く。**60 秒のソースで映像 51.59 秒 / 音声 58.75 秒 (7.2 秒差)** だった
    - **対処**: 入力がファイルの場合 (`--seek %SS% -i %INPUT%`) だけ
      `--avsync forcecfr --fps 30000/1001` を付けるようにした
      (`src/util/EncodePresets.ts` の `FILE_INPUT_SYNC_OPTIONS`)。
      `forcecfr` が入力 PTS を見てフレームを挿入・削除し実時間どおりの CFR に揃える (同期の本体)。
      `--fps` は出力レートを 29.97 に固定するためのもので、付けないと誤検出値がそのまま出力レートになり
      `--gop-len` で決まる LL-HLS のパート長がファイルごとに変わってしまう。
      `forcecfr` と併用する限り再生速度には影響しない (実測で映像 59.47 秒 / 音声 59.33 秒 = 1 フレーム差)
    - **注意点**: パイプ入力 (ライブ・録画中の TS) は放送 TS がそのまま流れてくるため対象外。
      判定は `buildRigayaPipelinePrefix()` が `inputSpec` に `%INPUT%` を含むかで行う。
      検証は `test/ut/encode-presets.test.js`

- **エンコードが進むとチャプターマーカーがシークバー上で動いていたのを直した**
    - **症状**: 録画のストリーミング再生中、シークバー上の白いチャプターマーカーが、
      エンコードの進行に合わせて少しずつ左へ動く。再生位置は正しいのにマーカーだけがずれる
    - **原因**: マーカーの位置は DPlayer が決めており、`durationchange` のたびに全マーカーを作り直して
      `left = time / video.duration * 100%` を設定する。ストリーミング再生の `video.duration` は
      動画全体の長さではなく**エンコードが済んだところまでの長さ**なので、エンコードが進むほど
      分母が大きくなり、同じ時刻のマーカーが左へ寄っていく。
      シークバー本体 (再生位置・バッファ位置・時刻表示) は `VirtualTimeline` が
      動画全体の長さで描き直していたが、**マーカーだけが DPlayer 任せのまま残っていた**
    - **対処**: `VirtualTimeline` がマーカーの描画も引き取るようにした
      (`client/src/components/video/VirtualTimeline.ts`)。生成時に `dp.options.highlight` を
      自分の側へ移して `undefined` にする (DPlayer の `durationchange` ハンドラは
      `options.highlight` が無ければマーカーに一切触らない) 。以後は
      シークバー更新と同じ 250ms 周期で、**動画全体の長さを分母**にして位置を書き換える
    - **副次的な修正**: DPlayer は `!time` で弾くため**開始位置 0 秒のチャプターがマーカーとして
      出ていなかった**。自前描画では出るようになる
    - **注意点**: ストリーミング再生 (`RecordedStreamingVideo` / `RecordedHLSStreamingVideo`) だけが
      `options.highlight` を使う。ファイルを直接再生する `NormalVideo` は `video.duration` が
      動画全体の長さと一致するため従来どおり自前でマーカーを描いている (こちらは触っていない)

- **tsreplace 出力 (.ts) のチャプターがシークバーに出なかったのを直した**
    - **症状**: Amatsukaze の tsreplace 出力 (`*.hevc.ts`) の横に `*.hevc.chapter.txt` があるのに、
      再生画面のシークバーにチャプターマーカーが 1 つも出ない。`GET /api/videos/{id}/chapters` は
      エラーにならず `{"chapters":[]}` を返す
    - **原因**: チャプターは要求のたびに ffprobe で読む設計だが、**MPEG-TS コンテナはチャプターを
      埋め込めない**。mkv / mp4 出力なら埋め込まれるので気付きにくい。tsreplace は `.ts` のまま
      PSI/SI を保持する出力なので、チャプターは別ファイルへ書き出される
    - **対処**: ffprobe が 0 件を返したときに、動画の横の `<動画ファイル名>.chapter.txt`
      (Ogg / Matroska の simple chapter format: `CHAPTER01=00:00:00.000` / `CHAPTER01NAME=A`)
      を読むフォールバックを足した (`src/util/ChapterFileUtil.ts`,
      `src/model/api/video/VideoUtil.ts`)。ファイル名は動画の**最後の拡張子だけ**を差し替える
      (`foo.hevc.ts` → `foo.hevc.chapter.txt`)
    - **注意点**: チャプターファイルには終了位置が無いため、`endAt` は次のチャプターの開始位置で
      埋める。最後の 1 件だけは動画全体の長さが要るので、ffprobe を `-show_chapters -show_format`
      の 1 回呼び出しにまとめて尺も一緒に取っている。検証は `test/ut/chapter-file-util.test.js`

- **エンコード結果が壊れていても「成功」として登録され、元の TS が消えていたのを直した**
    - **症状**: 保存先ドライブの空き容量が尽きると、エンコード結果が 0 バイト〜数百バイトの
      壊れたファイルになる。それが正常なエンコード済みファイルとして DB に登録され、
      `removeOriginal` (元ファイルを削除する設定) が有効な場合は**元の録画 TS まで削除される**。
      画面上は普通の録画に見えるが再生できず、`ffprobe` によるメタデータ解析だけが
      `video file metadata analysis failed` で失敗し続ける
    - **原因**: `EncoderModel.childEndProcessing()` が成否を**終了コードだけで判定**していた。
      Amatsukaze (tsreplace) のような外部エンコーダは、書き込みに失敗しても終了コード 0 で
      終わることがある。この環境では 2025-01 以降 56 件が壊れた状態で登録され、
      いずれも元 TS が残っていなかった
    - **対処**: 終了コード 0 でも出力ファイルを `stat` し、存在しない場合と
      `EncoderModel.MIN_OUTPUT_FILE_SIZE` (1MiB) 未満の場合はエンコード失敗として扱うようにした
      (`src/model/service/encode/EncoderModel.ts`)。失敗扱いになると既存の経路がそのまま働き、
      壊れた出力は削除され、DB 登録も元ファイル削除も行われない。ログには
      「保存先の空き容量を確認してください」を添えたエラーを出す
    - **注意点**: `EncodeFinishModel.finishEncode()` の元ファイル削除は
      「`isError === false` のときしか呼ばれない」という前提に依存している。
      `EncodeManageModel.onFinish()` の分岐を変えるときはこの前提を壊さないこと

- **録画ファイルのストリーミングが、ファイル名に空白や括弧を含むと必ず失敗していたのを直した**
    - **症状**: 録画済みファイルの HLS / mp4 配信を始めても映像が出ない。ログ (`logs/Service/stream.log`) には
      `start check stream file` までは出るが `enable stream` に到達せず、タイムアウトして
      `stop stream` になる。ライブ視聴は正常、同じ録画でもプロファイルによっては再生できる、という
      分かりにくい出方をする
    - **原因**: `EncodeProcessManageModel.buildProcess()` は cmd に `|` を含む場合だけシェル
      (Windows は cmd.exe) 経由で実行するが、そのとき `%INPUT%` / `%OUTPUT%` を**引用符無しのまま
      文字列置換**していた。録画ファイル名には空白・括弧が普通に入る
      (例: `202608151635_アニメ 魔入りました!入間くん4(18)…_NHKEテレ1福島.hevc.ts`) ため、
      シェルがそこでコマンドを分割し、エンコーダが壊れたパスを受け取って即座に終了していた。
      パイプを含まない cmd は `ProcessUtil.parseCmdStr()` が args 配列を組み立ててから置換するので
      引用の問題が起きず、**「rigaya 系エンコーダ (QSVEncC 等) → ffmpeg のパイプラインを使う
      プロファイルだけが壊れる」**という切り分けの難しい症状になっていた。
      HEVC 配信は fMP4 化や `-tag:v hvc1` 付与のために後段 ffmpeg へ繋ぐパイプライン構成が前提なので、
      HEVC 系プロファイルはほぼ全滅していた
    - **対処**: `ProcessUtil.quoteShellArg()` / `ProcessUtil.replaceShellPlaceholder()` を追加し、
      シェル経由のときは値を引用符で囲んでから埋め込むようにした
      (`src/util/ProcessUtil.ts`, `src/model/service/encode/EncodeProcessManageModel.ts`)。
      Windows は `"` で囲むだけでよい (ファイル名に `"` を使えないため)。sh は `"` 内でも `$` /
      バッククォートが展開されるためシングルクォート + `'\''` エスケープを使う。
      config.yml 側で既に `"%INPUT%"` と書かれている場合は二重に囲わない
    - **注意点**: シェル経由の cmd へ**パスを埋め込む処理を足すときは必ずこの置換関数を通す**こと。
      検証は `test/ut/process-shell-placeholder.test.js`

- **リバースプロキシ配下でログ画面の内容が表示できなかったのを直した**
    - **症状**: ログ一覧 (`GET /api/logs`) は取れるのに、内容取得 (`GET /api/logs/{logFileId}`) と
      ダウンロードが 404 になる。しかも express-openapi の JSON エラーではなく Express 標準の HTML
      (`Cannot GET /api/logs/Operator/system.log`) が返るため、**ルーティングにすら到達していなかった**。
      ローカルへ直接アクセスした場合は再現せず、リバースプロキシ経由の本番だけで起きる
    - **原因**: ログファイル id を `Operator/system.log` のように**プロセス名とファイル名を "/" で連結**して
      いた。クライアントは `encodeURIComponent()` で `%2F` に変換して送るが、nginx などのリバースプロキシは
      パスを正規化する過程で `%2F` を "/" へ戻して転送する。その結果 URL のセグメントが 1 つ増え、
      `logs/{logFileId}` にも `logs/{logFileId}/download` にも一致しなくなっていた
    - **対処**: 区切り文字を `LogApiModel.ID_SEPARATOR` (`__`) に変え、**id が URL パスの 1 セグメントで
      収まるようにした** (`src/model/api/log/LogApiModel.ts`)。`findLogFile()` は旧形式 ("/" 区切り) の id も
      受け付けるので、古い画面が開いたままでも 404 にはならない
    - **注意**: 列挙結果と id を突き合わせて解決する方式 (パストラバーサル対策) は変えていない。
      URL のパスに載せる識別子は、プロキシが "/" を復元することを前提に**セグメントをまたがない形**にすること
- **録画後エンコードを Amatsukaze に投げ、進捗・処理状況・失敗理由をエンコード画面へリアルタイム表示できるようにした**
    - **背景**: CM カット・ロゴ消しを [Amatsukaze](https://github.com/nekopanda/Amatsukaze) に任せたい場合、
      従来は同梱の `config/amatsukaze_addtask.bat.template` で `AmatsukazeAddTask` にキュー投入するだけだった。
      この方式は**出力ファイルの存在を 120 秒ごとに見に行くだけ**で、キュー待ちなのか処理中なのか、
      失敗した場合になぜ失敗したのかが EPGStation 側からはまったく分からなかった
    - **`AmatsukazeAddTask` は投入専用**: 状態取得の口を持たないため、バッチ方式のままでは進捗を拾えない。
      一方 `AmatsukazeServer` は TCP (既定 32768) でバイナリ RPC を公開しており、接続して `Request` を送るだけで
      キュー・状態・進捗が push されてくる (認証・ハンドシェイク無し)。**これを使えば追加のエージェント無しで
      進捗を取れる**と判断し、RPC クライアントを自前実装することにした
        - フレーム構造はヘッダ 6 byte (`int16 LE = RPCMethodId` + `int32 LE = ペイロード長`) +
          `[int32 len][本体]` のチャンク列。本体は DataContractSerializer 形式の XML。
          出典は nekopanda/Amatsukaze の
          `AmatsukazeServer/Server/{ServerInterface,ServerConnection,EncodeServerData}.cs`
        - `ServerRequest` は `[Flags]` enum だが、複数フラグをまとめた表記に依存しないよう
          Queue / State / Console を 1 つずつ送るようにした
        - XML のパース/ビルドは外部ライブラリを使わず `AmatsukazeXml.ts` に最小実装した
          (DataContractSerializer 形式は一般的な XML パーサの想定と噛み合わない癖があるため)
    - **タスクの特定は入力 TS のパスで行う**: `AmatsukazeAddTask` は `RequestId` を外へ返さないため、
      自分が投入したタスクをキューの中から見分ける手段が無い。`QueueItem.SrcPath` (入力 TS のフルパス) で
      照合し、同じ入力の古いタスクが残っている場合は**追加時刻が新しい方**を自分のタスクとみなす
      (`AmatsukazeTaskWatcher.ts`)
    - **進捗の算出**: エンコーダのコンソール出力から百分率を拾い、取れない場合はサーバ全体の進捗
      (`State.Progress`) で代用する。`{"type":"progress","percent":0〜1,"log":"..."}` を stdout へ出し、
      `EncoderModel` がそのまま読むので既存の進捗バー・状態表示に手を入れずに乗せられる。
      「ロゴ・プロファイル待ち」「Amatsukaze のキュー待ち (2 番目) profile:HEVC」
      「Amatsukaze でエンコード中: ...」のようなログも合わせて出す
    - **完了・失敗・キャンセル**: 完了したら Amatsukaze の出力ファイル (`ActualDstPath`) を EPGStation が
      期待する `%OUTPUT%` へ移動し、通常のエンコード結果として `video_file` に登録する。失敗時は Amatsukaze の
      失敗理由 (`FailReason`) を stderr に出して終了コード 1 で終える (エンコード画面にエラーとして出る)。
      EPGStation 側でキャンセル (SIGINT/SIGTERM) すると `ChangeItem` の `Cancel` で Amatsukaze のキューからも
      取り消す
    - **設定は `editable: 'ymlOnly'` (`notYetWired`) にした**: エンコードコマンド
      (`dist/AmatsukazeEncodeTool.js`) は録画エンコードとは独立したプロセスとして起動され、画面から変更した
      設定 (DB オーバーレイ) を読まずに config.yml だけを読む。GUI 編集を許すと
      「画面では変わっているのに実際のエンコードには反映されない」状態になるため、当面は config.yml の
      直接編集のみに限定した
    - **使い方**: config.yml の encode プリセットに
      `cmd: '%NODE% %ROOT%/dist/AmatsukazeEncodeTool.js <プロファイル名>'` と書き、接続先・投入方法・
      パス変換は新設の `amatsukaze` セクションで設定する。`pathMappings` は EPGStation と Amatsukaze が
      別マシンにある場合の入出力パス変換 (`local` → `remote` で送り、戻りは `remote` → `local`)
    - **旧方式は削除した**: `config/amatsukaze_addtask.bat.template` (Windows バッチ) は、
      進捗も失敗理由も分からず保守もしづらいため同梱をやめた。既に使っている場合は
      encode プリセットの cmd を `dist/AmatsukazeEncodeTool.js` に差し替える
    - **実装場所**: `src/AmatsukazeEncodeTool.ts` (エンコードコマンド本体),
      `src/model/amatsukaze/{AmatsukazeXml,AmatsukazeRpcClient,AmatsukazeTaskWatcher,AmatsukazeConfigResolver}.ts`,
      `src/model/IConfigFile.ts` (`AmatsukazeConfig` / `AmatsukazePathMapping`),
      `src/model/config/ConfigSchema.ts`, `config/config.yml.template`, `config/config-win.yml.template`
    - **テスト**: `test/ut/amatsukaze-{xml,config-resolver,task-watcher}.test.js` (単体),
      `test/itb/amatsukaze-rpc-client.test.js` (ローカル HTTP/TCP スタブによる RPC クライアントの結合テスト)

- **通知は届いているのに画面が更新されない原因 (socket.io のコールバックを Vue が追跡できていなかった) を直した**
    - **背景**: socket.io の接続を直した後も「削除しても消えない」「エンコード進捗が動かない」が続くという報告
      ([#11](https://github.com/stuayu/EPGStation/issues/11))。本番で実測したところ、
      **通知は届き、一覧 API も取り直され、応答にも新しい値が入っているのに画面だけが古いまま**で、
      再読み込みすると反映された
    - **原因**: 各画面が socket.io の通知を**クラスフィールドのコールバック**で受けていた
      (`private onUpdateStatusCallback = (async () => { ... }).bind(this)`)。
      `vue-facing-decorator` はフィールドの初期値を data 用の一時インスタンスから集めるため、
      **この `this` は Vue インスタンスではない**。結果 `this.recordedState` などが
      **Vue のリアクティブなプロキシではない素のインスタンス**になり、
      そこへ書き込んでも**再描画がトリガされない** (値は新しくなるので、再読み込みすると出てくる)
    - **直し方**: フィールドを挟まず**メソッドをそのまま渡す** (`onUpdateState(this.onUpdateStatus)`)。
      Vue のメソッドはコンポーネントへ束縛されているので `this` が正しくなる。
      **コールバックからメソッドを呼ぶだけでは直らない** (呼ばれた側の `this` も一時インスタンスのまま) —
      `WatchOnAir.vue` は実際にその書き方で、判定に使う `watchParam` が初期値のままになっていた
    - **対象**: 一覧・視聴・番組表など socket.io を購読している 17 ファイル
      (`Dashboard` / `Recorded` / `Rule` / `Encode` / `Reserves` / `Recording` / `OnAir` / `Guide` /
      `Search` / `Storages` / `ManualReserve` / `RecordedDetail` / `WatchOnAir` / `WatchRecorded` /
      `Navigation` / 録画配信の 2 コンポーネント)
    - **確認方法**: 本番 API に向けたクライアントで、録画 1 件を保護 → 再読み込みせずにメニューが
      `protect` から `unprotect` へ変わることを確認した (修正前は変わらず、再読み込みで変わる)
- **削除やエンコード進捗が画面に即時反映されない (socket.io がリバースプロキシ経由で繋がらない) のを直した**
    - **背景**: 「録画やルールを削除しても画面が変わらない」「エンコード進捗が更新されない」という報告
      ([#11](https://github.com/stuayu/EPGStation/issues/11))。画面の自動更新は socket.io の
      `updateStatus` / `updateEncode` 通知が全ての起点になっており、**接続できていないと一切反映されない**。
      ブラウザを再読み込みすれば見えるのは、そのとき HTTP で取り直しているから
    - **接続先の組み立てが間違っていた**: クライアントは接続先を
      `${location.protocol}//${location.hostname}:${config.socketIOPort}` と組み立てており、
      **`location.port` を無視していた**。`socketIOPort` はサーバが自分の待ち受けポート (既定 8888) を
      返すため、**リバースプロキシ経由 (443 → 8888 など) では存在しないポートへ繋ぎに行って必ず失敗する**
        - サーバが `GET /api/config` で `useDedicatedSocketIOPort` を返すようにした。
          `socketioPort` / `https.socketioPort` / `clientSocketioPort` のいずれも指定が無ければ
          socket.io は Web API と同じ待ち受けを共有しているので `false` になり、
          **クライアントは接続先を組み立てず `location.origin` へそのまま接続する** (ポート・経路をそのまま使う)。
          専用ポートを指定している場合だけ従来どおり組み立てる
    - **複数の経路から接続される前提にした**: 同じサーバーが「LAN から直アクセス」と
      「リバースプロキシ経由」の両方で使われることがあるため、**どの経路で来たかを接続ごとに判断する**
        - **サーバは常に Web API と同じ待ち受けでも socket.io を受ける**ようにした。専用ポートを
          指定している場合は「専用ポート + Web API のポート」の両方で受ける。プロキシ経由の
          クライアントは専用ポートに到達できないため、**どの経路から来ても必ず繋がる先が要る**
        - **`useDedicatedSocketIOPort` は接続ごとに決める**。`api.getAccessPort()` が
          `X-Forwarded-Host` / `Host` からクライアントが使ったポートを取り、自分の待ち受けポートと
          一致すれば直アクセス (専用ポートを教える)、違えばプロキシ経由 (アクセス中のオリジンへ繋がせる)
        - **クライアントは接続先の候補を順に試す**。`[専用ポート, location.origin]` (サーバの判断で順序が
          入れ替わる) を持ち、`connect_error` が 2 回続いたら次の候補へ切り替える。
          **接続先を切り替えると socket インスタンスが作り直される**ため、購読中のコールバックは
          `SocketIOModel` 側で保持して張り直す。`getIO()` に直接 `on` すると切替後に外れる
        - 接続失敗の通知は候補の切り替えで復旧しうるので、**8 秒待ってもまだ繋がっていないときだけ**出す
    - **プロキシが TLS を終端する構成で `/api/config` が 500 になっていた**: `X-Forwarded-Proto: https`
      で来ると https 扱いになるが、EPGStation 自身は http でしか待ち受けていないため
      `httpsConfigError` を投げていた (config が取れないので画面全体が動かない)。
      実際の待ち受け側の設定へフォールバックするようにした
    - **失敗が画面に出ていなかった**: 接続断は `disconnect` で通知されるが、**最初から繋がらない場合は
      `connect_error` で通知される**。これを誰も拾っていなかったため、自動更新が死んでいても無言だった。
      `ISocketIOModel.onConnectError()` を追加し、一度だけスナックバーで知らせるようにした
      (socket.io は再接続を試み続けるため、繰り返しは出さない)
    - **認証有効時に Cookie が飛ばない**: 専用ポートを使う構成は socket.io だけ別オリジンになるため、
      handshake にセッション Cookie が乗らず `Unauthorized` で弾かれていた。クライアントに
      `withCredentials: true` を付け、サーバの CORS を `origin: '*'` から
      **要求元の反射 + `credentials: true`** に変えた (`Access-Control-Allow-Origin: *` は
      credentials 付きの要求では**ブラウザに拒否される**ため、両者はセットで直す必要がある)
    - **自分の操作は socket.io を待たずに反映する**: 通知が届かない環境でも操作結果だけは見えるよう、
      `RepositoryModel` (axios 共通層) が **POST / PUT / DELETE の成功を `ApiMutationNotifier` へ流し**、
      `SocketIOModel` がそれを `updateStatus` / `updateEncode` と同じ扱いで購読中のコールバックへ配る。
      各画面は既存の購読のままで再取得されるので、**View 側の改修は不要**
        - 連続操作 (複数選択削除など) でまとめて再取得されるよう 300ms 待ってから配る
        - 視聴中に周期的に呼ばれる API (`/streams/{id}/keep`) と `/auth` は対象外。
          全画面の再取得を誘発させないため
    - **実装場所**: `src/model/api/config/ConfigApiModel.ts`, `src/model/service/api.ts` (`getAccessPort`),
      `src/model/service/api/config.ts`, `src/model/service/ServiceServer.ts`,
      `src/model/service/socketio/SocketIOManageModel.ts`, `client/src/model/socketio/SocketIOModel.ts`,
      `client/src/util/ApiMutationNotifier.ts`, `client/src/model/api/RepositoryModel.ts`,
      `client/src/views/AppContent.vue`, `api.yml`, `api.d.ts`
    - **ついでに直した**: `AppContent` の後始末が `io.on('connect')` で登録して `io.off('reconnect')` を
      呼んでおり、ハンドラが外れていなかった。https の socket.io 専用ポートの起動ログが
      http 側のポート (`config.socketioPort`) を出していたのも直した
    - **テスト**: `test/ut/config-api-socketio-port.test.js` (経路ごとの判定 10 パターン) と
      `test/ut/api-access-port.test.js` (`X-Forwarded-Host` の優先・多段プロキシ・IPv6 リテラル) を新規追加
- **配信を画質優先へ調整し、音声トラック切り替え・チャプター表示・プレイヤー機能を追加した**
    - **画質優先チューニング**: 配信のビットレートを引き上げ (1080p は H.264 で 5000 → 8000kbps)、
      **コーデック別に係数を掛ける**ようにした (HEVC は同画質を約 65% のビットレートで出せるため 5200kbps)。
      速度プリセットは用途で分ける: ライブ視聴は遅延が体感を損なうので従来どおり速度優先
      (`-preset veryfast` / `--quality faster`)、**録画済みファイルの配信は 1 段重いプリセット**
      (`-preset faster` / `--quality balanced` / NVENC は `p5`) にして、圧縮効率を落とす
      `-tune fastdecode,zerolatency` も外した。
        - 遅延の許容度と GOP 長は別物なので `StreamTuning` (`lowLatency` / `shortGop`) に分けた。
          録画済み HLS は「遅延は許容できるが LL-HLS のパート境界のため GOP は短くしたい」ケースにあたる
    - **音声トラックの切り替え**: 二か国語放送の副音声や複数音声 ES を再生中に切り替えられるようにした
        - **デュアルモノラルは `-map` では切り替えられない**。二か国語放送は「1 つのステレオ ES の左右に
          主音声・副音声」で送られるため、副音声の選択は `-dual_mono_mode sub` で行う。音声 ES が複数ある
          場合のみ `-map 0:a:<n>` で ES を選ぶ。この使い分けを `AudioTrackUtil` に閉じ込め、
          cmd のプレースホルダ `%DUALMONOMODE%` / `%AUDIOMAP%` として展開する
        - ストリーム API に `audioTrack` クエリ (`main` / `sub` / 音声 ES のインデックス) を追加した
        - 録画の一覧は `GET /api/videos/{videoFileId}/audio-tracks` (ffprobe)。**音声 ES が 1 本のステレオは
          主音声・副音声の 2 件へ展開する** (ただのステレオ放送か二か国語かを ffprobe からは判別できないため)。
          ライブは事前に構成が分からないのでクライアントが 2 択を常に出す
        - **Issue #31: tsreadex 未経由の複数音声 ES を正しく選択**: 録画は `VideoUtil.getAudioTracks()`、ライブは番組情報の `audios[]` から実 ES 数を求め、2 本以上なら `sub` を `-map "0:a:1?"` で選ぶ。1 本または取得失敗時は従来の `-dual_mono_mode sub` へ戻す。map の順序は container で分け、in-memory HLS / embedded 切替可能な m2tsll は主音声を先に置いて audio0 / audio1 と一致させ、MP4 / WebM / M2TS / 切替不可 m2tsll は選択 ES を先に置いてブラウザの 1 本目を副音声にする。複数レンディションを作る条件と `embeddedAudioSwitch.hls=true` の条件は、tsreadex 済みまたは実 ES 2 本以上、かつ in-memory HLS に統一した。rigaya の HLS/MP4 cmd は `%AUDIOMAP%` が映像 map を含むため、別の `-map 0:v:0` を出さない
        - **UI は DPlayer の設定 > 音声パネルの DOM を流用**した。DPlayer 標準の実装は mpegts.js / hls.js の
          トラックを直接叩くもので、サーバー側でストリームを作り直す EPGStation の方式には使えないため、
          項目の生成とクリック時の動作だけを `DPlayerEnhancer` で差し替えている
        - **手書き cmd では効かない**: `-dual_mono_mode main` を直書きした既存の cmd はプレースホルダが
          無いため切り替わらない (再生自体は従来どおり)。両テンプレートには埋め込み済み
    - **チャプター表示**: エンコード済みファイルに埋め込まれたチャプターをシークバー上に表示し、
      `[` / `]` で前後のチャプターへ移動できるようにした
        - `GET /api/videos/{videoFileId}/chapters` が `ffprobe -show_chapters` の結果を返す (DB には持たない)
        - **DPlayer の `highlight` は生成時にしか読まれない**ため、チャプターはプレイヤーを作る前に取得する。
          ファイル直接再生 (`NormalVideo`) は動画長が `loadedmetadata` まで分からないので、読み込み後に
          マーカーを自前で描き足す
    - **プレイヤー機能の追加**: DPlayer が持っていて使っていなかった機能を有効化した
      (スクリーンショット / Picture-in-Picture / AirPlay)。再生速度は 0.25〜4.0 の 12 段階へ拡張。
      キーボードは `,` / `.` でコマ送り、`[` / `]` でチャプター移動、`c` で字幕、`i` で統計情報パネルを追加した
      (**プレイヤーにフォーカスがあるときだけ拾う**。画面全体で拾うと検索フォームの入力を奪う)
    - **実機確認**: ライブ視聴で LL-HLS のブロッキング要求 (`?_HLS_msn=14&_HLS_part=0`) とパート取得
      (`stream0-14.0.part.m4s`) が 200 で流れること、ARIB 字幕が出ること、設定 > 音声で副音声を選ぶと
      サーバー側の ffmpeg が `-dual_mono_mode sub` で起動し直すことを確認した
    - **実装場所**: `src/util/EncodePresets.ts`, `src/model/service/stream/util/AudioTrackUtil.ts`,
      `src/model/api/video/{VideoUtil,VideoApiModel}.ts`, `src/model/service/api/videos/{videoFileId}/{chapters,audio-tracks}.ts`,
      `client/src/util/DPlayerEnhancer.ts`, `client/src/components/video/*`
    - **テスト**: `test/ut/audio-track-util.test.js` / `test/ut/video-util-chapters.test.js` を新規追加。
      `test/ut/encode-presets.test.js` にコーデック別ビットレート・用途別プリセット・プレースホルダの検証を追加

- **HLS 配信を LL-HLS (EXT-X-PART) にし、録画済み HLS も fMP4 化して HEVC / iOS で再生できるようにした**
    - **背景**: HEVC を使いたいが iPhone / iPad で再生できない組み合わせが複数あった
        - **録画済み HLS が MPEG-TS セグメントだった**。Apple の HLS は **HEVC を fMP4 でしかサポートしない**ため、TS セグメントに HEVC を入れても iOS / Safari では再生できない
        - **rigaya 系エンコーダ (QSVEncC / NVEncC / VCEEncC) の HEVC に `hvc1` タグが付いていなかった**。rigaya 側の cmd は「rigaya でエンコード → ffmpeg で `-c:v copy` remux」の形だが、その remux に `-tag:v hvc1` が無く、既定の `hev1` タグのままだと iOS / Safari で映像が出ない。**ffmpeg 直接エンコード側 (`buildVideoCodecOptions`) には元から `-tag:v hvc1` が入っていたため、rigaya 経路だけが抜けていた**
        - ライブ HLS は in-memory fMP4 化済みだったが `#EXT-X-PART` が無く、hls.js 側も `lowLatencyMode: false` で運用していた
    - **LL-HLS を実装した**: `HLSMemoryStoreModel` にパート保持を足し、`#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES` / `#EXT-X-PART-INF` / `#EXT-X-PART` / `#EXT-X-PRELOAD-HINT` を出すようにした。`?_HLS_msn` / `?_HLS_part` 付きのブロッキングプレイリスト要求と、`PRELOAD-HINT` で先行要求された未生成パートへの要求は、該当パートが生成されるまでレスポンスを保留する (上限 6 秒)。パートの URL は `stream{id}-{seq}.{index}.part.m4s` でセグメントの `stream{id}-{seq}.m4s` と衝突しない
        - `Fmp4Packager` は元からパートを emit していたので、`partsPerSegment` を 1 → 2 にして「GOP 0.5 秒 = 1 パート、2 パート = 1 秒セグメント」にした (`#EXT-X-TARGETDURATION` は整数秒で 1 が下限のため、パート長のままセグメントにはできない)
        - **`emsg` (ARIB 字幕) をセグメント先頭からパート先頭へ移した**。LL-HLS ではパートが単独で配信されるため、セグメント確定を待って `emsg` を付けるとパート経由で再生しているプレイヤーに字幕が一切届かない。セグメントはパートの単純連結なので、パート側に載せれば両方に入る
        - `delete()` は待機中の要求を必ず解決する (解決せずにエントリを消すとレスポンスが返らなくなる)
    - **録画済み HLS を in-memory fMP4 (LL-HLS) 化した**: `EncodePresets.buildRecordedHlsCmd()` が生成する cmd を、ディスクへ TS セグメントを書き出す形 (`-f hls -hls_segment_filename %streamFileDir%/…`) から fragmented MP4 を `pipe:1` へ書き出す形へ変えた。`%streamFileDir%` を含まないことが in-memory モードの判定条件なので、これだけで `RecordedStreamBaseModel.isMemoryHLS()` が true になる (in-memory 配信の仕組み自体は実装済みだった)
        - ストアは `create(streamId, 'recorded')` で作る。プレイヤー内の巻き戻しに応えるため、ライブ (掲載 6 / 保持 12 セグメント) より多い 180 セグメント (1 秒セグメント換算で約 3 分) を保持しすべてプレイリストへ載せる
        - 保持範囲を超える巻き戻しは、従来どおりクライアントがストリームを作り直して対応する (シーク = ストリーム再生成の設計は変えていない)
        - ディスク方式も従来どおり動く。`stream.profiles.recorded.*` を手書きすれば TS セグメント方式のまま使える
    - **HEVC / H.264 のパラメータを iOS 互換に揃えた**:
        - rigaya 経路の後段 ffmpeg に `-tag:v hvc1` を追加 (ライブ HLS / 録画 mp4 / 録画 HLS の 3 経路すべて)
        - `buildRigayaArgs()` に `--profile` / `--level` / `--output-depth 8` を追加。HEVC は Main (8bit 4:2:0)、H.264 は 720p 以上で High
        - ffmpeg 直接エンコード側も HEVC に `-profile:v main -pix_fmt yuv420p` とレベル (`x265-params level-idc` / `-level`) を明示。vaapi にも profile を追加した
        - `config/enc.js.template` (録画エンコード) も同様に修正。**rigaya の HEVC は mp4 を直接書かず、mpegts を標準出力へ渡して ffmpeg で `-tag:v hvc1` 付き mp4 へ remux する** (rigaya 側にコーデックタグを指定するオプションが無いため)
    - **クライアント**: `LiveHLSVideo.vue` を `lowLatencyMode: true` に戻した (`maxLiveSyncPlaybackRate: 1` は維持。`LatencyController` の追いつき再生だけを止め、パート取得の利点は残す)。`RecordedHLSStreamingVideo.vue` は hls.js の設定を明示していなかった (既定は `lowLatencyMode: true`) ため、同じ方針で明示した
    - **実装場所**: `src/model/service/stream/util/{HLSMemoryStoreModel,IHLSMemoryStoreModel}.ts`, `src/model/service/stream/llhls/Fmp4Packager.ts`, `src/model/service/stream/base/{Live,Recorded}StreamBaseModel.ts`, `src/model/service/ServiceServer.ts`, `src/util/EncodePresets.ts`, `config/enc.js.template`, `client/src/components/video/{LiveHLSVideo,RecordedHLSStreamingVideo}.vue`
    - **テスト**: `test/ut/hls-memory-store-llhls.test.js` を新規追加 (プレイリストのタグ、未確定セグメントのパート掲載、パート待機、ブロッキング要求、破棄済みパート、`delete()` での待機解除、live/recorded モードの保持数)。`test/ut/encode-presets.test.js` に iOS 互換 (hvc1 / profile / level / 8bit) と録画済み HLS の fMP4 化を検証するケースを追加

- **EPG が取れていない放送局も放映中の一覧に出すようにした / リモコンキー順に並ばない原因を潰した**
    - **背景**: 放映中タブに出ていない放送局があり、番組表・放映中ともチャンネルがリモコンキー順に並んでいなかった。実データを調べたところ原因は別々の 2 つだった
        - **並び順**: サーバは既にリモコンキー昇順で返している (`ChannelDB.findChannleTypes()` / `findAll()` の ORDER BY)。ただし `remoteControlKeyId` が `null` の局は末尾へ回る仕様で、実機では地上波 183 局のうち **48 局が `null`** だった (テレ玉・とちぎテレビ・チバテレ・tvk・TOKYO MX・NHK 総合 (東京)・福島の民放 4 局など)。**EPGStation 側の不具合ではない**
        - **一覧から消えていた局**: `ScheduleApiModel.createSchedule()` が番組情報を 1 件も持たない放送局を落としていた。EPG が届いていない局は、視聴はできるのに放映中から消えていた
    - **`remoteControlKeyId` の欠損はチューナーサーバ側で直した**: 欠損していた行はいずれも `recisdb-proxy` に CSV インポート / `POST /api/channels` で手動登録した行で、その 2 経路は `remote_control_key` / `physical_ch` / `network_name` を NULL 固定で登録する (スキャン経由の行は NIT の TS情報記述子から埋まる)。共有チューナー (BonDriverProxyEx 経由) のようにスキャンを回さない構成だけが欠損する。**視聴・EPG 収集中の TS から NIT (PID 0x0010) を読み、NULL の列だけ埋める**コレクタを proxy 側に追加した (`tuner/nit_collector.rs` → `nit_writer.rs`)。既存値は上書きせず、照合は networkId 単位、衛星は対象外。**一度も選局していない局は埋まらない**ので、その分は末尾に残る
    - **EPG が無い放送局も放映中には出す**: `createSchedule()` に `includeEmptyChannels` を足し、**放映中 (`getBroadcastingSchedule`) のときだけ**番組が無い放送局を空の `programs` で返すようにした。**番組表 (`getSchedules`) は従来どおり出さない** (番組が 1 件も無い列が並ぶだけのため)
        - **出すのは親サービスだけ**: 全サービスを列挙して返すチューナーサーバでは未運用のサブチャンネル・データ放送・ワンセグまで並んでしまう。`getParentChannelIds()` が **映像・音声サービス (`ChannelUtil.isMediaService()`) かつ同一 networkId で serviceId 最小**のものに限る
        - クライアント側は `programs[0]` を前提にしていた箇所を直した。`OnAirState.createDisplayData()` は番組が無ければ番組名を「番組情報がありません」、時刻・説明を空にする。`getUpdateTime()` は番組の終了時刻から次の更新時刻を決めるため、番組が無い局を数えない。`OnAirCard.vue` は番組情報ダイアログの代わりにストリーム選択を開く
    - **確認**: 実機で放映中 253 局のうち **107 局が番組情報なしで新たに表示**されること、いずれも映像サービスの親サービスであること、番組表 API には出ないことを確認した
    - **テスト**: `test/ut/duplicate-sub-channel.test.js` に 3 ケース追加 (EPG ゼロなら親のみ / 映像サービス以外は出さない / 番組表には出さない)

- **全サービスを列挙して返すチューナーサーバ (recisdb-proxy) で放映中・番組表が壊れるのを直した**
    - **背景**: `recisdb-proxy` (BonDriver をそのまま並べる Mirakurun 互換実装) へ接続すると、放映中タブに何も表示されず、番組表には同じ番組の列が並んでいた。本家 Mirakurun (`stuayu/Mirakurun`) との API 応答の違いが原因で、実データを突き合わせたところ次の差があった
        - チューナ情報 (`/api/tuners`) の `types` が**空配列**で返る (Mirakurun は `["GR"]` のように埋まる)
        - サービス (`/api/services`) が **770 件** (Mirakurun は 573 件)。未運用のサブチャンネルや空きスロットまで列挙する
        - `remoteControlKeyId` が **1 件も無い** (Mirakurun は 573 件中 375 件にある)
        - `service_type` が `0` (未定義) のサービス、`serviceId` が `0` のサービスが混ざる
        - 番組情報の項目 (`description` / `extended` など) が値なしのとき **`undefined` ではなく `null`** で返る
        - `channel.type` が `GR` / `BS` / `CS` のみで、県外地上波の `NW1`〜`NW40` が付かない
    - **放映中タブが空だった**: 放送波の状態 (`GET /api/config` の `broadcast`) はチューナ情報の `types` から作っており、空配列だと全放送波が `false` になる。クライアントはこのフラグからタブを組み立てるため、**タブが 1 つも作られず画面が空**になっていた (番組表 API 自体は正常に返っていた)。`ReservationManageModel.getBroadcastStatus()` を、全放送波が `false` のときは**登録済みチャンネルの `channelType` から放送波を補う**ようにした (5 分キャッシュ)
        - 取得は `ChannelDB.findChannelTypeList()` (`channelType` の distinct) で、**待ち時間に 3 秒の上限**を設けている。`GET /api/config` は Service → Operator の IPC を挟むため、起動直後の一括同期などで DB が詰まっていると **API 全体が `IPCTimeout` で 500 になる**。上限を超えたときは古い値 (無ければチューナ由来の値) を返し、取得はそのまま裏で続ける
    - **EPG 更新が毎回落ちていた**: `ProgramDB.createProgramValue()` が `description` などを `typeof === 'undefined'` でしか判定しておらず、`null` が来ると `Cannot read properties of null (reading 'length')` で更新全体が失敗していた。`name` / `genres` / `description` / `extended` / `video` / `audio` / `audios` を `null` 許容にした
    - **番組表に同じ番組の列が並んでいた**: proxy は親チャンネルと同じ EIT をサブチャンネルにも載せる (実データでは「とちぎテレビ１/２/３」に同一の番組が入っていた)。Mirakurun はサブサービス自体を返さないため起きなかった。`ScheduleApiModel.createSchedule()` に、**同一 networkId 内で serviceId が最小のものを親とし、自身の番組がすべて親の同時刻・同名の番組に含まれるサブチャンネルだけを列から除外する**処理を入れた。サブチャンネルが別番組を放送している間は除外しない (設定 `isHideDuplicateSubChannel`、既定 有効)
    - **無効なサービスを取り込まないようにした**: `service_type` が `0`、または `serviceId` が `0` のサービスは放送されていない枠なので `EPGUpdateManageModel.updateChannels()` で除外する (実データで 21 件)。`ChannelDB.insert()` は受信できなくなった局を残す仕様で既存レコードを消さないため、**過去に取り込んでしまった分は `ChannelDB.deleteInvalidChannels()` が放送局更新のたびに掃除する** (実データで 11 件削除、719 局になった)
    - **県外地上波が全部 `GR` になる件は既存の地域別グルーピングで吸収する**: proxy は `channel.type` に `NW1`〜`NW40` を返さないため県外の局が `GR` に集まるが、番組表・放映中のグループは `BroadcastRegion` が networkId + serviceId から求める**地域**が軸 (既定 `channelGroupingType: 'region'`) なので、`GR` に集中しても地域ごとに分かれて表示される。EPGStation 側での NW 番号の自動採番は、既存の予約・ルールと不整合になるため行わない
    - **残る差 (proxy 側の対応が要るもの)**: `remoteControlKeyId` が無いためチャンネルの並びが id 順 (= networkId + serviceId 順) になる。`hasLogoData` が常に `false` のため局ロゴが出ない。どちらも放送波の NIT / ロゴ収集が要る情報で EPGStation 側では補えない
    - **テスト**: `test/ut/duplicate-sub-channel.test.js` (サブチャンネル除外の 4 ケースと無効サービス除外)

- **設定画面の不具合を直した (スナックバーの背景が透明・サーバー設定への導線が黙って消える・未保存かどうか分からない)**
    - **スナックバーの背景が出ていなかった**: 色の指定が Vuetify 2 のクラス名 (`success` / `grey darken-3`) のままで、Vuetify 3 以降の背景色ユーティリティ (`bg-success` / `bg-grey-darken-3`) と噛み合っていなかった。背景が透明のまま文字色だけ白が効くため、「保存されました」等が**まったく読めない**状態だった。`Snackbar.vue` が `bg-` を付けて class を組み立てるようにし、`SnackbarState.NROMAL_COLOR` も Vuetify 3 以降のパレット名 (`grey-darken-3`) へ直した
    - **サーバー設定への導線が黙って消えていた**: `GET /api/config` の取得は `main.ts` の起動時 1 回きりで、失敗すると `getConfig()` が `null` のままになる。`isFeatureEnabled()` は config 未取得でも `false` を返すため、**機能フラグで無効にしたときと区別が付かず**、設定画面上部の「サーバー設定を開く」が理由の説明なく消えていた (config を返す API は Operator への IPC を挟むため、Operator 側が応答できない状態だと 500 になる)。設定画面を開いた時点で config が未取得なら 1 度取り直し、それでも取れないときは「サーバーの設定情報を取得できていない」旨と再取得ボタンを出すようにした
        - `serverConfigModel` は DI のプレーンクラスでリアクティブではないため、再取得を画面へ伝える用の `serverConfigRevision` を getter から参照している
    - **未保存かどうか分からなかった**: 設定画面は編集内容を `tmp` に溜めて保存で確定する方式で、**保存せずにページを離れると破棄される**のに画面上に手掛かりが無かった。未保存のときだけページ**最上部**に警告バー (保存ボタン付き) を出し、**スクロールに追従させた** (`position: sticky`)。保存ボタンは設定項目の下端にあり、項目が多いと画面外に出てしまうため
        - sticky の `top` は `var(--v-layout-top, 64px)`。`0` にすると固定表示のヘッダー (`v-app-bar`) の裏へ潜って見えなくなる。Vuetify がレイアウトから算出している値なので、ヘッダーが低いモバイル幅でも追従する
        - 判定は保存済み内容の JSON 文字列 (`savedSnapshot`) と `tmp` の比較。localStorage を都度読み直さないのは、保存しても getter が再評価されず「未保存」が残るため
        - スナップショットは `created()` の**末尾**で取る。冒頭の `isForceDarkTheme` 代入で `tmp` が動くため、先に取ると OS テーマ連動時に常に未保存扱いになる
        - 画面下端の保存ボタン脇は「保存済みです」の表示だけを残した (未保存の告知は最上部のバーが担う)
    - **確認**: 実機で、保存時のスナックバーが緑背景 + 白文字で読めること、設定変更 → 未保存表示 → 保存 → 「保存済みです」に戻ること、`/api/config` を 500 に差し替えると警告と再取得ボタンが出て、再取得すると導線が復帰することを確認した

- **システム全体のテーマカラーを設定画面から選べるようにした**
    - **背景**: ヘッダーの色が `indigo` のハードコードで、他の画面要素も含めて色を変える手段が無かった。トグルスイッチ / プログレスバーの色抜け (下の項目) を直すにあたり、既定色を 1 箇所で決める仕組みが要ったため、そのまま利用者が選べる形にした
    - **仕組み**: Vuetify の theme に `appTheme` という独自の色を登録し (`client/src/plugins/vuetify.ts`)、その値を差し替えることで対象要素の色をまとめて変える。`bg-appTheme` / `text-appTheme` / `--v-theme-appTheme` として使える
    - **`primary` は差し替えない**: `primary` 自体を書き換えるとボタン・チップ・ダイアログなど `color="primary"` を明示している全箇所が連動して変わってしまう。テーマカラーの適用先はヘッダー (`TitleBar.vue`)・ナビゲーションドロワー (先頭のバージョン欄と選択中の項目)・トグルスイッチ・プログレスバーに限定している
    - **色の定義は `client/src/util/ThemeColorUtil.ts` の 1 箇所**。ブルー (既定、従来の indigo と同じ) / ライトブルー / ティール / グリーン / オレンジ / レッド / パープル / ブルーグレーの 8 色で、**ライト用とダーク用の 2 値を持つ** (暗い背景では濃い色が沈むため)。`apply()` はライト / ダーク両方の定義を同時に書き換える。表示中のテーマだけ更新すると、テーマを切り替えたときに古い色が残る
    - **設定は端末ごと** (`ISettingValue.themeColor`、localStorage)。ダーク / ライトの設定と同じ扱いで、設定 > 表示 に置いた。設定画面では選ぶと即座にプレビューされ、**保存せずページを離れると保存済みの色へ戻る** (`unmounted()` で `apply()` をやり直す)
    - **既存の localStorage には `themeColor` が無い**ため、読み出しは必ず `ThemeColorUtil.normalize()` を通して未知の値を既定色へ倒す
    - **ダークテーマのヘッダーは従来どおり色を敷かない** (既定の暗い背景のまま)。暗所での眩しさを増やさないため。ダークテーマでもスイッチ・プログレスバー・ドロワーの選択項目にはテーマカラーが乗る
    - **ナビゲーションの選択項目は Vuetify 標準の `active` + `color` で塗る**。独自クラス (`.selected`) への CSS では Vuetify 側の文字色指定に負けて色が乗らなかった
    - **確認**: 実機 (ローカル起動 + headless Chrome) で、既定 indigo → オレンジ選択 → 保存 → 再読込まで、ヘッダー / ドロワー / 選択項目 / プログレスバー / スイッチのすべてが追従することと、ダークテーマでダーク用の色が使われること、未保存で離脱すると元に戻ることを確認した

- **トグルスイッチとプログレスバーが白黒で表示され、オン / オフが分からなかったのを直した**
    - **背景**: 上流の Vuetify 2 では `v-switch` / `v-progress-linear` の既定色がテーマの `primary` (青) だったが、Vuetify 3 以降は既定色が無く `currentColor` で描画される。そのため `color` を明示していない箇所がすべて黒 (ダークテーマでは白) になり、ルール・設定画面のスイッチはオン / オフの区別が付かず、放映中・視聴履歴・エンコード・ストレージのプログレスバーも白黒になっていた ([#9](https://github.com/stuayu/EPGStation/issues/9))
    - **修正**: `client/src/plugins/vuetify.ts` の `createVuetify()` に `defaults` を追加し、`VSwitch` / `VProgressLinear` の既定色を `primary` にした。Vuetify の `defaults` はコンポーネント側で `color` を指定していない場合のみ適用されるため、`color="info"` などを明示している箇所 (シリーズ詳細の視聴率バー、ストレージ使用量の残量に応じた色分けなど) は従来どおりの色を保つ
    - **なぜ個別対応にしなかったか**: `v-switch` は 45 箇所、`v-progress-linear` は 20 箇所あり、今後の追加分でも同じ指定漏れが起きる。既定値を 1 箇所で決めるほうが漏れない

- **Mirakurun の `Service.channel` を配列 / 単一オブジェクトの両形式で正規化し、放送局索引の欠落を防いだ**
    - **背景**: `ChannelDB` では `physicalChannel` の存在だけを見て安全に DB へ格納していたが、`EPGUpdateManageModel.updateChannelIndex()` だけ `channel.channel` が未定義なら無効扱いしていた。Mirakurun 互換実装では「物理チャンネル情報はあるが channel 番号が `undefined` のサービス」が理論上あり、放送局索引だけ落ちていた
    - **修正**: `service.channel` を `mapid.Channel[] | mapid.Channel | undefined` で正規化し、`physicalChannel` が存在するかのみを見て索引へ登録するようにした。`service.channel === undefined` はそのまま skip し、`type` の未定義だけを invalid とみなして 1 件まとめて warn を出す
    - **ログ方針**: 破損した channel は例外的な値であるため、サマリ付きの `warn` を 1 件だけ出す。`undefined` の場合はノイズを出さずに skip し、EPG 更新のたびに大量ログが出ることを避ける
    - **テスト**: `test/ut/epg-channel-index.test.js` に「配列形式」「単一オブジェクト形式」「`service.channel` 未定義は skip」「不正な channel は warn 1 件のみ」ケースを追加した
    - 実装は `src/util/ChannelUtil.ts` の `resolvePhysicalChannel()` に共通化し、`ChannelDB` と `EPGUpdateManageModel` の正規化を揃えた

- **放映中 (`/onair`) にピン留めタブを追加し、初期表示にした**
    - **背景**: 視聴画面の右パネル (チャンネルタブ) にしかピン留めが無く、放映中の一覧では県外地上波 (NW1〜NW40) を含む多数の地域タブから毎回目的の局を探す必要があった
    - **タブ**: `OnAirState.getTabs()` の先頭にピン留めタブ (`pinned`) を返すようにした。**ピン留めが 1 件以上あるときだけ並べる**ため、Vuetify の `v-tabs` が先頭を自動選択する動きにそのまま乗って初期表示がピン留めタブになる (ピン留めが無い環境の見た目・初期タブは従来どおり)
    - ピン留めタブの中身は `OnAirState.getSchedules('pinned')` が返す。放送波・地域をまたいで**ピン留めした順**に並ぶ
    - **設定は視聴画面と共通** (`ISettingValue.pinnedChannelIds`)。放映中のカード右上にもピンアイコンを置き、その場でピン留め・解除ができる。まとめて編集するダイアログはタイトルバーの 📌 ボタンから開く (ピン留めが 0 件でタブが無い状態からでも登録できるようにするため、タブの中ではなくタイトルバーに置いた)
    - ダイアログは視聴画面と共用にするため `components/watch/WatchPinnedChannelsDialog.vue` → `components/channel/PinnedChannelsDialog.vue` へ移した。視聴画面側はタブの中に「ピン留めを編集」を持つため、`getTabs({ alwaysIncludePinned: true })` で空でもタブを出す
    - ピン留めタブの組み立て (タブ定義・ピン順の並べ替え) は `WatchPanelChannels.vue` から `OnAirState` へ移し、2 画面で同じ実装を通るようにした

- **シリーズの引き当てキー (`normalizedTitle`) に録画タイトルの余計な文字列が残っていたのを、メタデータ再取得で一括修正するようにした**
    - **背景**: シリーズは録画タイトルから作られるため、局が送出した編成枠名・サブタイトル・出演者・記号がそのまま引き当てキーに残ることがある。実データでは表示名「王様のブランチ」に対しキーが `王様のブランチ 日曜劇場「vivant」から堺雅人&阿部寛&ドラムがスタジオ生出演` になっていた。表示名は `SeriesMetadataFiller` が辞書の正式タイトルへ同期するが**キーは録画タイトル由来のまま据え置く仕様**だったため、同じ作品の次の録画がこのシリーズに当たらず、シリーズが際限なく増え続けていた
    - **修正**: `SeriesMetadataFiller.fill()` に引き当てキーの同期を追加した。シリーズ一覧右上の「作品辞書から再取得」ボタン (全件) とシリーズ詳細の「辞書から再取得」(1 件) の両方に効く
    - **別作品を巻き込まないための条件** (3 つすべてを満たす場合のみ寄せる):
        1. **作品辞書で作品が確定している** (`syobocalTid` / `annictId` / `wikidataQid` のいずれかを持つ)。外部 ID が無いシリーズはキーを触らない
        2. **表示名が手動設定でない** (`titleSource !== 'manual'`)。手動で付けた名前からキーを作らない
        3. **寄せた先のキーが他のシリーズと使われていない**。衝突する場合は見送り、件数だけ報告する (統合はシリーズ一覧のマージ操作の担当。特番と本編のように「同じ作品名だが別シリーズ」を自動で 1 つに潰さないための歯止め)
    - **実データでの効果**: 1082 シリーズのうちキーがずれていた 81 件中 **70 件が自動で寄り、11 件が衝突で見送り**。見送りは `「鬼滅の刃」シリーズ全編再放送` → `鬼滅の刃`、`「死滅回游」放送直前!『呪術廻戦』総復習スペシャル特番!` → `呪術廻戦` のように本編シリーズが別に存在するもので、いずれもマージの判断が要るケースだった
    - **結果の報告**: `RefreshSeriesMetadataResult` に `keySynced` (寄せた件数) と `keyConflicted` (衝突で見送った件数) を追加し、シリーズ一覧のスナックバーに「判定キー N 件を整理、M 件は既存シリーズと重複のため要マージ」と出す。Operator のログにも変更前後のキーを info で残す
    - 実装は `SeriesMetadataFiller.syncNormalizedTitle()`、衝突チェックは `ISeriesDB.findByNormalizedTitleExact()` (新規)。テストは `test/ut/series-metadata-filler.test.js` の 4 件 (寄せる / 衝突で見送る / 外部 ID 無しは触らない / 手動命名は触らない)

- **録画が 1 件も無いシリーズが EPG 更新のたびに量産されるバグを修正した**
    - **原因**: 番組表 ⇄ シリーズの事前マッピング (`ProgramSeriesApiModel.precompute()`) が、既存シリーズの候補が 1 件も無かった番組について**シリーズを新規作成**していた。録画側の `SeriesResolver` からコピーした「類似候補が無い = 明確な新規シリーズ」という判断だが、録画は実体があるのに対し EPG は録画と無関係な番組 (ニュース・天気予報・通販・単発特番・「サブチャンネル切り替え方法のご案内」など) を大量に含むため、`PROGRAM_UPDATED` が飛ぶたびに空シリーズが増え続けていた
    - シリーズ名も `program.name` の生値 (`Ａ－Ｓｔｕｄｉｏ＋【瀬戸康史】[解][字]` のような記号・出演者付き) をそのまま使っていた。録画側は `displaySeriesTitle()` で話数・記号を落とすため、両者が非対称だった。さらに作品辞書を引かないため辞書起点のシリーズとも二重化していた
    - 番組が過去になって `program` 行が消えると `program_series_link` も無くなるため、**シリーズだけが孤児として残る**。実データでは 1082 シリーズ中 80 件が録画 0 件で、作成時刻が同一秒に 15 件・13 件と固まっていた (= EPG 更新バッチ産)
    - **修正**: `precompute()` の候補 0 件分岐から `createSeries()` を削除し `skipped` として数えるだけにした。この API の目的は「番組表と**既存の**シリーズライブラリの対応付け」なのでシリーズの新設は不要で、シリーズを作るのは実体 (録画) がある `SeriesResolver` 側の責務に一本化した。回帰テストは `test/ut/program-series-api.test.js` の `precompute never creates a series when no candidate exists` (スタブの `createSeries` が呼ばれたら失敗する)
    - 既に作られてしまった空シリーズは**サーバー設定 > シリーズ管理タブの「空シリーズ」欄**から削除できる (`DELETE /api/series/empty`)

- **放送中画面でチャンネルを選んでも DPlayer の映像が切り替わらないバグを修正した**
    - **原因**: 右パネルのチャンネル一覧からの切り替えは `/onair/watch` の query だけが変わる遷移なので、Vue Router は同じコンポーネントを使い回す。`videoParam` は書き換わるが `VideoContainer` に `key` が無く `videoParam.type` も同じのため、`LiveMpegTsVideo` / `LiveHLSVideo` が再マウントされない。各 video コンポーネントは `mounted()` でしか DPlayer を生成せず props の変化を見ていないため、古いチャンネルの映像が流れ続けていた
    - **修正**: 録画視聴側 (`WatchRecorded.vue` / `WatchRecordedStreaming.vue`) と同じやり方に揃え、`WatchOnAir.vue` の `VideoContainer` にも `videoKey` (配信種別 + 放送局 + エンコード設定) を付けて作り直すようにした。あわせて route 変更時に `videoParam` と実況コメントをリセットするようにした
- **視聴画面 (放送中・録画再生) をダークモード・ライトモードの両方に対応させた**
    - 視聴画面の配色は `#15100f` や `rgba(255, 255, 255, ...)` のハードコードだったため、ライトモードでも常に黑背景のままだった
    - `WatchLayout.vue` で `--watch-bg` / `--watch-fg*` / `--watch-surface-*` / `--watch-border*` といった CSS 変数を一括定義し、`$vuetify.theme.global.current.dark` を見てルート要素に `is-light` クラスを付ける方式にした
        - CSS 変数は scoped style の影響を受けず DOM を辿って継承されるので、子コンポーネントの scoped style からもそのまま参照できる
        - 対応ファイル: `WatchLayout.vue`, `WatchTopBar.vue`, `WatchSideBar.vue`, `WatchSidePanel.vue`, `WatchPanelProgram.vue`, `WatchPanelComments.vue`, `WatchPanelChannels.vue`, `NextUpPanel.vue`
    - 実況コメントの既定色は白なので、ライトモードでは右パネルのコメントが白背景に埋もれて読めなくなるため、白系のときだけテーマ色を使うようにした (`getCommentColor()`)
    - 映像の上に重なるチャンネル切替ボタンと映像の黑帯は、両モードで成立するため黑背景・白文字のままにしている

- **EDCB からの録画情報登録と TS ファイルのアップロードが失敗していたのを直した**
    - **背景**: 「サーバー上のファイル指定 (`localFilePath`)」を `POST /api/videos/upload` に追加した際、multipart/form-data で届く**空文字**を考慮していなかった
    - **アップロードが壊れていた原因 (1)**: `ServiceServer.uploadFile()` が `req.body.recordedId` を無条件に `parseInt()` していたため、空文字や数値以外が届くと **`NaN`** になり、OpenAPI の `integer` 検証で 400 になっていた。これにより「`recordedId` を省略して TS から番組情報を自動作成する」経路が使えなくなっていた。空文字・数値以外は「未指定」としてキーごと落とすようにした
    - **アップロードが壊れていた原因 (2)**: `localFilePath` が空文字で届くと `typeof === 'string'` の判定を抜けてしまい、**ブラウザからの通常の TS アップロードなのに** `ImportPathValidator` の importDirs 検証に入り、`importDirs` 未設定の環境で `ImportDirsNotConfigured` で失敗していた。API 層 (`videos/upload.ts`) とモデル層 (`RecordedApiModel.addUploadedVideoFile`) の両方で**非空のときだけ**サーバー上のファイル指定とみなすようにした (`subDirectory` も同様に正規化)
    - **EDCB 取り込みが壊れていた原因**: `config.yml` に `importDirs` を書いていないと `importDirs` は空配列になるが、スキャンは `ImportDirNotFound` (= 名前違い) と区別がつかないエラーを返していた。**`importDirs` ごと未設定の場合は `ImportDirsNotConfigured`** を返し、設定漏れと名前違いを切り分けられるようにした
        - EDCB の録画を取り込むには `config.yml` の `importDirs` に録画フォルダを登録する必要がある (テンプレートではコメントアウトされている)
    - **テスト**: `test/ut/recorded-upload-local-file.test.js` に「空文字の `localFilePath` は未指定扱い」「`importDirs` 未設定時は `ImportDirsNotConfigured`」を追加

- **前番組の延長中に録画が始まって前番組が録れてしまうのを防いだ (EIT[p/f] による録画開始ゲート)**
    - **背景**: programId 予約は Mirakurun が EIT[p/f] で対象イベントが present になるまでデータを流さないため問題にならないが、**時刻指定予約はチャンネルストリームを使う**ので予定時刻から即データが流れる。前番組が「放送時間未定」(ARIB の duration = 0xFFFFFF) で延長していると、その前番組が録画ファイルとして残り、録画詳細も作られてしまっていた
    - **EIT[p/f] を録画側でも読む**: `EitPresentParser` (`src/model/operator/recording/`) が録画ストリームから EIT[p/f] present/following (PID 0x12 / table_id 0x4E / section 0/1) を取り出し、放送中の番組の `eventId` / 開始時刻 / 番組長を返す。`current_next_indicator` と CRC-32 も検証し、現在有効でない断片や破損した断片を開始判定に使わない
    - **開始判定**: `RecordingStartGate` (`decideRecordingStart()`) が「いま流れているのが予約した番組か」を判断する。programId 予約は `eventId` の一致、時刻指定予約はまず following の `start_time` を使い、following が未到着の場合だけ present の開始時刻をフォールバックとして使う (既定 2 分のマージン込み)。**放送時間未定の番組が流れている間は延長中とみなして待つ**
    - **待っている間のデータは捨てる**: `RecorderModel.doRecord()` はゲートを通るまで録画ファイルを作らず pipe もしない (ゲート通過までストリームは `pause()` しておく)。そのため前番組は録画ファイルにも録画一覧にも残らない
    - **録り逃さないための安全弁**: EIT[p/f] を読めないまま `startGateTimeoutMs` (既定 60 秒) を過ぎたら録画を開始する。予約終了時刻を過ぎても始まらない場合は `WaitingForEventStart` として従来の再試行 (最大 3 時間待ち) へ回す。待機中は予約の「追従中」表示が点く
    - **設定**: `config.yml` の `recording` に `startGateEnabled` (既定 true) / `startGateTimeoutMs` / `startGateStartMarginMs` を追加した
    - **テスト**: `test/ut/recording-start-gate.test.js` (判定の分岐、設定の丸め、EIT[p/f] セクションの解析)

- **録画の再生速度がライブ視聴にも波及していたのを直した**
    - **原因**: DPlayer は再生速度を localStorage (`dplayer-speed`) に保存し、次に生成したプレイヤーへ自動で適用する。録画とライブで同じ localStorage を共有しているため、録画を倍速で見た後にライブ視聴を開くとライブまで倍速で始まっていた
    - **対処**: `BaseVideo.createDPlayer()` を追加し、**ライブ (`options.live === true`) のときだけ**生成中に保存値を等速に見せ、生成後に元の値へ戻す。さらにライブ中に速度を変えても `user.set('speed')` を保存へ通さない (画面内では効くが録画側の設定を書き換えない)。録画側の速度設定は従来通り保持される

- **ログ画面をログの構造に沿って表示するようにした**
    - **背景**: ログを 1 行そのまま出し、行全体をレベルで色付けするだけだったため、時刻・レベル・カテゴリ・本文が読み分けられなかった
    - **実装**: `client/src/util/LogLineParser.ts` が log4js の既定パターン (`[時刻] [レベル] カテゴリ - 本文`) を分解する。パターンに合わない行 (スタックトレースの続きなど) は本文だけの行として扱う。画面では時刻・レベルバッジ・カテゴリ・本文を分けて描画し、ERROR / FATAL と WARN は背景色と左のラインで目立たせる。絞り込みキーワードは本文中で強調する (`v-html` は使わず分割して描画する)

- **系列局の一覧画面を追加した (選ぶと系列別の番組表へ遷移する)**
    - **系列別が機能していなかった原因**: サーバは `GET /api/channels` に系列 (`affiliation`) を付けていたが、クライアントの `ChannelModel.toChannel()` が `region` だけを写して **`affiliation` を落としていた**。そのため系列別のサイドメニュー・放映中のタブ・系列局一覧がすべて空になっていた (実データ 200 局で系列判定自体は正しく効いている: NHK総合 27 / Eテレ 32 / 日テレ系 27 / テレ朝系 31 / TBS系 30 / フジ系 20 / テレ東系 4 / 独立系 21 / 未分類 8)
    - **切り替え UI の集約**: 番組表・放映中の 3 点リーダーにあった「放送局のまとめ方 (地域別 / 系列別)」を削除し、**系列局の一覧画面 (`/affiliations`) へ遷移する導線**に置き換えた (`ChannelGroupingMenu.vue` は削除)。サイドメニュー・放映中タブを系列別にする切り替えは系列局ページのスイッチへ移した
    - **背景**: 系列別のまとめ方は番組表・放映中の 3 点リーダーとサイドメニューにしか無く、「どの系列にどの局があるか」を見る画面が無かった
    - **UI**: `/affiliations` (`client/src/views/Affiliations.vue`) を追加し、ナビゲーションに「系列局」を出す。系列ごとにカードで並べ、カードを選ぶと `/guide?affiliation={id}` (系列別の番組表) へ、局のチップを選ぶとその局の番組表へ移動する。系列の判定はサーバが `GET /api/channels` に付ける `channel.affiliation` をそのまま使うため、新しい API は増やしていない
    - **関東の独立局**: 東京MX・群馬テレビ・とちぎテレビ・テレビ埼玉・千葉テレビ・tvk は同梱データ (`BroadcastAffiliationData`) で系列識別 0x07 (独立系) にまとまる。県外地上波 (`NWxx`) でも同じ扱いになることを `test/ut/broadcast-affiliation.test.js` で固定した
    - **切り替えスイッチが保存されていなかったのを直した**: 「サイドメニューの番組表・放映中のタブを系列別にする」スイッチは `ISettingStorageModel.getSavedValue()` の戻り値 (localStorage から作り直した別オブジェクト) を書き換えてから `save()` を呼んでいた。`AbstractStorageBaseModel.save()` が保存するのは `tmp` なので変更が捨てられ、**スイッチを入れてもサイドメニュー・放映中のタブが地域別のままだった**。`resetTmpValue()` で保存値を `tmp` へ読み直してから 1 項目だけ書き換えて保存するようにした
    - **系列別番組表の並び順**: 系列で絞った番組表は**キー局を先頭に置き、それ以降は都道府県コード順**で並べる (`client/src/util/AffiliationChannelSort.ts` の `sortByKeyStationAndPrefecture()` を `GuideState.filterSchedules()` から使う)。キー局は関東広域の 7 局の `networkId` (32736〜32742 = NHK 総合 / NHK E テレ / 日テレ / TBS / フジ / テレ朝 / テレ東) で判定し、都道府県コードは `channel.region.order` (JIS X 0401。広域圏は最小の県コード、判定不能は 99) をそのまま使う

- **視聴履歴の一覧画面を追加した**
    - **背景**: 視聴履歴 (`watch_history`) は再生位置と視聴状態を持っていたが、録画一覧のバッジと再生時の続き再生に使うだけで、「最近見た番組」を一覧する画面が無かった
    - **API**: `GET /api/watch-history` (最後に見た順・`offset` / `limit` / `status` / `isHalfWidth`) と `DELETE /api/watch-history/{videoFileId}` を追加した。1 件ずつは `WatchHistoryRecord` (履歴 + 対象の `RecordedItem`) で返し、**録画が削除済みの履歴は `recorded: null` にして行だけ残す** (画面から履歴を消せるようにするため)。機能フラグ `watchHistory` が無効なら 404
    - **UI**: `/watch-history` (`client/src/views/WatchHistory.vue`) を追加し、ナビゲーションに「視聴履歴」を出す (機能フラグ有効時のみ)。サムネイル・放送局・最終視聴日時・再生位置の進捗バー・視聴状態を並べ、行をクリックすると続きから再生する。「すべて / 視聴中 / 視聴済み」で絞り込める
    - **テスト**: `test/ut/watch-history-api.test.js`

- **録画 1 件だけ TS を再解析できるようにした (過去に取り込んだ録画の番組情報の補完)**
    - **背景**: 取り込み時に番組情報が入らなかった録画や、解析ロジックを更新した後の録画を直す手段が「全件を強制再解析」しか無かった。件数が多い環境では 1 件直すために全件を舐めることになる
    - **API**: `POST /api/videos/analyze` の `StartVideoAnalyzeJobOption` に `recordedId` を追加した (省略時は従来通り全件)。指定した場合はその録画のビデオファイルだけを対象にし、**解析済みでも必ずやり直す** (`mode` は `all` 扱い)。対象ファイルが無ければ `VideoFileIsNotFound` (404)。`VideoAnalyzeJob` にも `recordedId` を載せ、進捗表示から対象が分かるようにした
    - **UI**: 録画詳細の 3 点リーダーに「TS を再解析」を追加した。サーバー設定の TS 解析パネルには、既存録画の空の項目が「全件を強制再解析」で埋まること (既存値は上書きしないこと) を明記した

- **シリーズ詳細の上部に概要ヘッダを置き、アイキャッチ画像と作品情報を一目で分かるようにした**
    - **背景**: シリーズ詳細 (`/series/{id}`) は上部が操作ボタンの列とアラートだけで、シリーズ一覧では見えていた**アイキャッチ画像・クール・録画件数・容量・視聴進捗・状態バッジが一切表示されていなかった**。どの作品を見ているのかがタイトル文字列だけになり、一覧から遷移した瞬間に情報量が落ちていた
    - **概要ヘッダ (`client/src/views/SeriesDetail.vue` の `series-hero`)**: 左にアイキャッチ画像 (幅 280px、無い作品は代替アイコン)、右に次を積む。600px 未満では画像を上に回して縦積みにする
        - タイトルと読み仮名
        - 状態チップ (放送中 / 出所 (辞書・ローカル) / メディア種別 / 未視聴 / 欠番 / 重複 / シリーズ名は手動設定)
        - 基本情報の 1 行 (クール・録画件数 / 全話数・容量・放送局数・初回 / 最新録画日)
        - 視聴進捗バーと「n/m 視聴 (x%)」
        - 外部辞書のタグ (`SeriesExternalLinks`) と操作ボタン (辞書から再取得 / 録画を再問い合わせ / Annict 同期)
        - 画像の出所 (録画サムネイル代用) と著作権表記
    - **表示ロジックを一覧と共通化した**: クール表記・視聴率・容量表記・シリーズの出所ラベルを `client/src/util/SeriesDisplay.ts` に切り出し、シリーズ一覧 (`Series.vue`) と詳細の両方から使う (同じ値が別実装で食い違わないようにするため)
    - **サーバ側**: `GET /api/series/{seriesId}` は `totalFileSize` / `unwatchedCount` を **0 固定で返していた** (一覧用のフィールドを詳細では埋めていなかった)。一覧と同じ集計を 1 件分だけ引く `ISeriesDB.querySummary(seriesId)` を追加し、実値を返すようにした。API のスキーマは変わらない
    - **アラートの整理**: 欠番・複数録画のアラートは `variant="tonal"` + `density="compact"` にして、概要ヘッダのバッジと二重にならない程度の主張に落とした (話数の一覧は引き続きアラート側に出す)

- **しょぼいカレンダーのコメントを Wiki 記法として描画し、シリーズ画面の導線を整理した**
    - **背景**: しょぼいカレンダー由来のコメントは独自の Wiki 記法 (`*見出し` / `-箇条書き` / `:項目:内容` / `[[ラベル URL]]` / `!注記`) で書かれているが、画面ではそのまま文字列として出していたため「\*リンク」「:監督:○○」のような生の記法が並んでいた
    - **レンダラ**: `client/src/util/SyobocalWiki.ts` が記法を解析してブロック (見出し・箇条書き・定義リスト・注記・段落) とインライン要素 (テキスト・リンク) の構造にする。描画は `client/src/components/series/SyobocalComment.vue` + `WikiInlineText.vue` が行い、**`v-html` は使わない** (解析済みの構造をテンプレートで描画するため、コメント本文から HTML が混入しない)。リンクは `http(s)` のみ許可し、別タブで開く (`rel="noopener noreferrer"`)
    - **適用箇所**: シリーズ詳細の作品コメント・放送回コメント、録画詳細のシリーズ情報欄の両方。長い作品コメントは既定で折りたたみ、「もっと見る」で展開する (従来の `-webkit-line-clamp` から、末尾をフェードさせる表示に変更)
    - **Wikidata のタグを表示・リンクした**: `SeriesDetail.externalIds` に `wikidataQid` を追加し (`api.d.ts` / `SeriesApiModel`)、外部辞書のタグを共通コンポーネント `client/src/components/series/SeriesExternalLinks.vue` に集約した。しょぼいカレンダー (`https://cal.syoboi.jp/tid/{tid}`)・Annict (`https://annict.com/works/{id}`)・**Wikidata (`https://www.wikidata.org/wiki/{QID}`)** の 3 つを、シリーズ詳細と録画詳細の両方で同じ見た目のリンク付きタグとして出す
    - **シリーズ詳細に「辞書から再取得」ボタンを追加した**: `POST /api/series/refresh-metadata` に `seriesId` を渡せるようにし (`ISeriesMetadataFiller.fill({ seriesIds, force })`)、そのシリーズだけメタデータを取り直せるようにした。1 件指定のときは `force` 扱いで**すでに埋まっている項目も辞書の値で引き直す** (表示名・クール・コメントの**手動設定は対象外**のまま)。従来はシリーズ一覧の全件再取得しか無く、1 作品だけ直す手段が無かった
    - **録画詳細からシリーズ詳細への導線**: シリーズ名リンクをリンク色 + 下線 + `chevron-right` にしたうえで、チップ列に埋もれない位置に「シリーズ詳細を開く」ボタンを独立して置いた
    - **スマホでのポップアップ崩れ**: シリーズ判定結果ダイアログ (`SeriesAnalyzeDialog.vue`) が「照会 / 入力 / 戻り値」の 3 列テーブル (セル幅 380px 固定) で横スクロールしていたため、**カードを縦に積むレイアウト**へ変更し、幅 600px 以下では項目名と値も縦積みにした。あわせて `smAndDown` では全画面ダイアログにする
    - **テスト**: `test/ut/series-metadata-filler.test.js` に `fill({ seriesIds })` の絞り込みと `force` の上書き / 手動設定の保護を追加

- **取り込み・アップロードした TS でも、EPGStation で録画した番組と同じ項目を表示できるようにした**
    - **背景**: EPGStation の録画は Mirakurun の番組情報から概要・詳細・ジャンル 3 組・映像音声情報まで入るのに対し、アップロードや API 経由で登録した録画は概要・ジャンル 1 組までしか入らず、映像音声情報は空のままだった。同じ TS を持っていても画面の情報量が大きく違っていた
    - **TS 解析の拡張**: `TsInfoAnalyzer` が EIT[p/f] の **component_descriptor (0x50)** と **audio_component_descriptor (0xC4)** を読むようにし、`TsInfo` に `videoType` / `videoResolution` / `videoStreamContent` / `videoComponentType` / `audioSamplingRate` / `audioComponentType` を追加した。`stream_content` → `mpeg2` / `h.264` / `h.265`、`component_type` → `1080i` 等の対応表は Mirakurun (`EPG.ts`) と同じ値を使う
    - **登録時に反映**: `CreateNewRecordedOption` に映像音声の項目を追加し、アップロード (`createRecordedFromUploadedTsFile`) と外部取り込み (`importExternalRecordedFiles`) の両方が同じ `applyTsInfoToCreateOption()` を通るようにした。**ジャンルも 1 組だけでなく EIT に載る 3 組すべて**を入れる (従来は `genre1` のみ)。画面から指定されたジャンルは TS 由来の値より優先する
    - **後から追加した動画ファイルでも補完**: API で録画情報だけ先に作り、後から動画ファイルを足す経路 (外部連携) では上の処理を通らないため、`VideoFileAnalyzeModel.saveTsInfo()` から `applyProgramInfo()` を呼び、**空の項目だけ** EIT の値で埋めるようにした (`IRecordedDB.updateProgramInfo()`)。すでに値が入っている項目は上書きしない。番組名は利用者が付けた名前を尊重して触らない
    - **既存の録画も直せる**: サーバー設定の解析ジョブ (`tsInfo`) を実行すると、既存の録画ファイルにも同じ補完が走る
    - **テスト**: `test/ut/video-file-analyze-model.test.js` に「空の番組情報を EIT で補完する」「入っている項目は上書きしない」を追加

- **録画ファイルのアップロードで、TS ならファイルだけ上げれば番組情報をサーバー側で自動作成するようにした**
    - **背景**: アップロード画面は放送局・日付・長さ・番組名の入力が必須だった。放送 TS の PSI/SI にはこれらがすべて入っているため、TS を上げるときにまで手入力させる必要が無い
    - **API**: `POST /api/videos/upload` の `recordedId` を任意にした。**省略しかつ拡張子が `.ts` の場合**、アップロードされたファイルを解析して番組情報を新規作成し、そこへ紐付ける。応答は `{ recordedId }` (自動作成した場合は新しい id)
        - **対象判定は `fileType` ではなく拡張子で行う**。tsreplace 系 (映像だけ差し替え済みで出力拡張子は `.ts` のまま) は `fileType` が `encoded` でも PSI/SI を保持しているため、番組情報を取り出せる。TS 解析 (`VideoFileAnalyzeModel.analyzeTsInfo`) と同じ方針
        - 放送局は **network id + service id で `channel` を引けた場合のみ**採用する (取り違えると実況や番組表がずれるため、引けなければ `ChannelIsNotFound` で拒否する)
        - 開始時刻は EIT[p/f] present、無ければ TDT/TOT。終了時刻は EIT の番組長、無ければ ffprobe の実測尺。番組名は EIT、無ければファイル名。概要・詳細・ジャンルは EIT の値をそのまま使う
        - 拡張子が `.ts` 以外 (完全な再マルチプレクスで PSI/SI を持たない `.mp4` など) で `recordedId` を省略した場合は `RecordedIdIsRequired` で拒否する。一時ファイルは削除する
        - 動画の登録に失敗した場合、自動作成した番組情報も削除する (中身の無い録画を残さない)
    - **UI (アップロード画面)**: 先頭に「TS ファイル (番組情報をサーバーで自動取得)」/「エンコード済みファイル (番組情報を入力する)」の切り替えを置いた。自動取得を選ぶと番組情報の入力欄は出さず、表示名はファイル選択時にファイル名で埋める。**ファイルタイプは自動取得でも選べる** (既定 `ts`。tsreplace 出力は `encoded` のまま登録できる)
    - **UI (録画詳細)**: 右上のメニューに **「ビデオファイルを追加」** を追加した。すでに番組情報が登録済みの録画に対して動画だけを追加する導線で、番組情報の入力欄は持たない (`recordedId` を指定してアップロードするだけ)。エンコード済みファイルを後から足す場合もこちらを使う
    - **アップロード / 取り込みの直後にシリーズ自動マッピングを走らせる**: TS 解析 (放送局・番組名・開始時刻の確定) が終わってから発行される `addUploadedVideoFile` イベントを受けて、`EventSetter` が `ISeriesResolver.resolve()` を呼ぶ。**録画完了時と同じ経路**なので、しょぼいカレンダーの放送予定照会 (`SyobocalProgramLookup`) → エイリアス → 作品辞書 → LLM → 類似度、の判定順もそのまま効く (予約が存在しないため `reserveId` だけ渡さない)。イベントは Operator 内部のもので、シリーズ判定に必要な `recordedId` を引数に持たせている。従来はアップロードした録画のシリーズ判定はバックフィルか録画詳細の 1 件実行を待つ必要があった
    - **サーバー上のファイルを指定してアップロードできる**: ビデオファイル欄で「この端末のファイルをアップロード」/「サーバー上のファイルを指定」を選べる。後者は `POST /api/videos/upload` の `localFilePath` を使い、**指定したファイルは録画ディレクトリへ移動される** (元の場所からは消える)
        - **許可範囲は `config.importDirs` 配下のみ**。`RecordedApiModel.addUploadedVideoFile()` が `ImportPathValidator.resolveImportTargetPath()` で realpath ベースに検証し、配下でなければ `ImportPathNotAllowed`、`importDirs` 未設定なら `ImportDirsNotConfigured` で拒否する (任意パスを許すと無関係なファイルを動かせてしまうため)
        - ファイル選択は `ServerFileSelectDialog.vue` から行う。一覧はディレクトリスキャン API を流用するが、選ぶだけの用途では番組情報の推定が要らないため `ImportScanOption.analyze: false` (既定 true) を付けて **TS 解析・重複判定を省いたファイル列挙**にしている

- **「不明な放送局」と表示される録画を、TS 解析結果 (SDT) の局名で埋めるようにした**
    - **背景**: 放送局の表示は「channel テーブル → 録画時点の局名 (`recorded.channelName`) → `不明な放送局 (NID: … / SID: …)`」の順で解決する (`client/src/util/ChannelNameUtil.ts`)。取り込み時に放送局を特定できなかった録画は channel も局名も持たないため、TS の SDT には局名が入っているのに画面では「不明な放送局」のままだった
    - **反映のしかた (`VideoFileAnalyzeModel.applyChannelInfo()`)**: TS 解析の保存時 (`saveTsInfo`) に、次の順で録画情報へ書き戻す
        1. TS の original_network_id + service_id で channel を引けたら、**その放送局へ紐付け直す** (`recorded.channelId` も直すので、実況チャンネルの解決や番組表との突き合わせも直る)
        2. channel テーブルに無い放送局 (受信できなくなった局・他地域の局) は、**表示名が空のときに限り** SDT の局名を `channelName` / `halfWidthChannelName` に入れる
    - **すでに channel を引ける録画には触らない**。正しく表示できているものを TS 由来の値で書き換えると、局名の表記ゆれ (「ＮＨＫ総合１・福島」など SDT 側の表記) が混ざるため
    - **既存録画への反映は 2 通り**: TS 解析ごとやり直す「全件を強制再解析」と、**保存済みの解析結果だけを使う「解析結果から放送局を反映」** (一括解析ジョブの `type: 'channel'`)。後者はファイルを読み直さないため、16000 件規模でも短時間で終わる。サーバー設定 > 基本タブの「録画ファイルの TS 解析」から実行する
    - 書き戻しに失敗しても TS 解析自体は成功扱いにする (解析結果は保存済みのため)

- **録画ファイルの一括解析をサーバー常駐ジョブにし、ffprobe メタデータも全件を強制再解析できるようにした**
    - **背景**: 一括解析はクライアントが 100 件ずつ API を呼び続ける方式だったため、**画面を閉じる・再読み込みするだけで処理が止まり、進捗も失われていた**。TS 解析の「全件を強制再解析」は 16000 件規模で数時間かかるので、実質最後まで流せなかった
    - **ジョブモデル (`src/model/video/VideoAnalyzeJobModel.ts`)**: Service プロセスに常駐する解析ジョブ。種別 (`metadata` = ffprobe / `tsInfo` = TS の PSI/SI) × 対象 (`unanalyzed` = 未解析のみ / `all` = 解析済みを含む全件) の 4 通りを扱い、進捗 (`total` / `processed` / `analyzed` / `failed`) を保持する。同時に走るジョブは 1 つだけ (実行中の開始要求は 409)。ジョブはプロセスが生きている間だけ保持し、EPGStation の再起動では失われる
    - **ffprobe メタデータの全件強制再解析を追加**: これまで「未解析ファイルのみ」しか対象にできず、解析ロジックを更新しても既存の録画ファイルへ反映できなかった。TS 解析と同じ「全件を強制再解析」をメタデータ側にも用意した (`IVideoFileDB.findAllPaged()` を追加)
    - **失敗し続けるファイルで無限ループしない**: 未解析のみのモードは「解析すると対象から外れる」前提で同じクエリを繰り返す。ファイル欠損などで失敗するとその行は残り続けるため、**失敗した件数だけ offset を進める** (`findWithoutMetadata` / `findWithoutTsInfo` に offset を追加)
    - **API**: `POST /api/videos/analyze` (開始) / `GET /api/videos/analyze` (進捗) / `DELETE /api/videos/analyze` (中断)。従来の `POST /api/videos/metadata`・`/api/videos/tsinfo`・`/api/videos/tsinfo/reanalyze` は単発バッチとしてそのまま残している
    - **UI**: サーバー設定 > 基本タブの 2 セクション (録画ファイルのメタデータ / TS 解析) を書き換え、進捗バーと「処理済み / 総数 (成功・失敗)」を表示して 2 秒間隔でポーリングする。画面を開き直したときは `GET /api/videos/analyze` でジョブ状態を復元するため、**別のブラウザ・別セッションからでも進捗の続きが見える**。中断ボタンは解析中の 1 件を終えてから止める

- **サーバー設定の「更新」タブから EPGStation を再起動できるようにした (更新を伴わない再起動 + 子プロセスの取り残し修正)**
    - **API**: `POST /api/update/restart`。応答 (`UpdateRestartResult`) は再起動を担う仕組み (`supervisor`)・その説明 (`note`)・プロセスを終了する予定時刻 (`restartAt`) を返す。処理自体は更新後の再起動と同じ `UpdateManageModel.restart()` を使うため、Docker / systemd / pm2 / Windows サービスの配下ならそれが起こし直し、検出できない環境では後継プロセスを detached で spawn してから終了する。実行は Operator (親) 側 (IPC `ModelName.update` の `restart`)
    - **更新との関係**: 更新が実行中 (`running` / `restarting`) のときは 409 を返して拒否する (checkout 済み・ビルド前のような中途半端な状態で上がってしまうため)。**git 管理下かどうかは問わない**ので、配布アーカイブ環境 (`canUpdate: false`) でも再起動だけは使える。再起動方法の説明は `UpdateStatus.restartNote` として常に返す (`updateNote` は更新可否に依存するため別項目にした)
    - **UI**: `UpdatePanel.vue` に「再起動」カードを追加。確認ダイアログで「実行中の録画・配信・エンコードは中断される」ことを明示し、実行後はプロセスの終了予定時刻 + 5 秒待ってから 3 秒間隔で `GET /api/update` を叩き、応答が戻ったら画面を読み込み直す (最大 3 分)。落ちている間の通信エラーは想定内なので無視する
    - **あわせて修正: 再起動で子プロセスが取り残される問題**: Operator (親) が `process.exit()` しても Service / EPGUpdater は道連れにならない。サービス管理下ではプロセスツリーごと止められるので表面化しないが、**手動起動 (`supervisor: 'none'`) では旧 Service が 8888 を握ったまま残り、後継プロセスの Service が待ち受けられなくなる** (実機で再現。更新後の再起動でも同じ事象が起きていた)。`src/util/ChildProcessRegistry.ts` に子プロセスの登録簿を作り、終了前に `killAllChildProcesses()` でまとめて止める。登録簿は「自分から止めた」フラグ (`isShuttingDown()`) も持ち、`index.ts` の Service 再起動と `EPGUpdateExecutorManageModel.restart()` がこれを見て**自分で止めた子を再起動し直さない**ようにしている

- **ライブ HLS の遅延を詰め、m2ts-ll (mpegts 配信) の ARIB 字幕が出ない問題を修正した**
    - **m2ts-ll で字幕が出なかった原因**: DPlayer は mpegts.js の `TIMED_ID3_METADATA_ARRIVED` イベント経由でしか aribb24 へ字幕を渡さない。TS に ARIB 字幕 ES が入っていてもそれだけでは表示されない。HLS 配信でのみ `arib-subtitle-timedmetadater` を通していたため、mpegts 配信には ID3 timed metadata が無く字幕が 1 つも出なかった
    - **修正**: `LiveStreamBaseModel` で配信種別によらず `arib-subtitle-timedmetadater` を通すようにした。m2ts-ll の自動生成コマンドは `-map 0 -c:s copy -c:d copy -ignore_unknown` を持つため、エンコード後も ID3 ES (`Data: timed_id3`) が残ることを実データで確認済み。in-memory HLS だけは従来どおり `AribId3Extractor` で ID3 を抜いて `emsg` box に載せ替える
    - **ライブ HLS の遅延短縮**: 遅延の主因は 2 つあった
        - **`-re`**: 入力をリアルタイム速度に制限するオプション。Mirakurun からの TS は元々リアルタイムなので二重の律速になり遅延だけが増える (m2ts-ll 側には元から付いていない)。ライブ HLS の cmd (テンプレート・自動生成プリセットの両方) から外し、代わりに `-fflags nobuffer -flags low_delay` を付けた
        - **セグメント長**: fMP4 のフラグメント境界はキーフレームなので、**セグメント長 = GOP 長**になる。`-g 30` (1 秒) から `-g 15` (0.5 秒) へ短縮した。実測でセグメントが 1.00 秒 → 0.50 秒になることを確認済み
    - **クライアント側**: hls.js に `lowLatencyMode: true` / `liveSyncDurationCount: 3` (0.5 秒 × 3 = 約 1.5 秒) / `maxLiveSyncPlaybackRate: 1.5` (遅れたら再生速度を上げて追いつく) を設定。プレイリストウィンドウは 8 セグメント (約 4 秒)、メモリ保持は 16 セグメントに調整した
    - **既存環境への反映**: `config/config.yml` は git 管理外のため、テンプレートを更新しても既存の設定ファイルには反映されない。既に運用している環境で遅延を詰めるには、`stream.profiles.live` の HLS プロファイルの cmd から `-re` を外し、`-g 30 -keyint_min 30` を `-g 15 -keyint_min 15` に変更する
    - **さらに詰めるなら**: 本来の LL-HLS (EXT-X-PART + ブロッキングなプレイリスト更新) が必要。`Fmp4Packager` は既にパート単位でデータを保持しているため実装の土台はある (未実装)

- **上記の低遅延化 (`-flags low_delay`) が QSV 実運用で「ずっとかくつく」不具合の原因だったため、`-flags low_delay` を除去した**
    - 実機 (Intel QSV, `hevc_qsv`) でこの設定を運用したところ、視聴中ずっと映像がかくつく不具合が発生した。サーバー側のエンコード速度・セグメントの `tfdt`/`trun` 連続性はいずれも問題なく、クライアント側の自動計測 (フレームドロップ数・画面録画のフリーズ検出) も食い違う結果になり長時間切り分けに苦戦した (詳細な調査経緯は `doc/streaming-refresh.md` の「実運用で発生した『ずっとかくつく』問題の調査経緯と真因」を参照)
    - 最終的にユーザーによる実機確認で特定できた真因は `-flags low_delay`。ffmpeg 入力側でデコーダの内部バッファ/フレーム並べ替え遅延を無効化するオプションで、放送波の MPEG-2 (インターレース) との相性が悪く再生タイミングが不安定になっていた。`-fflags nobuffer` のみを残し `-flags low_delay` を外すことで解消した
    - 併せて、これが原因で「QSV は 0.5 秒 GOP だと負荷が厳しい」と誤診断して `-g 24` まで戻していたが、`-flags low_delay` 除去後は `-g 8` (≒0.27 秒) まで詰めても安定して実時間に追いつくことを実機で確認した。QSV 自体の負荷が問題だったことは一度もなかった
    - クライアント側の `lowLatencyMode: true` (`LiveHLSVideo.vue`) も当初の有力な仮説だったが、実際には無関係だった。ただしこのサーバーは真の LL-HLS (`#EXT-X-PART`) を実装しておらず有効にする意味が無いため `lowLatencyMode: false` のまま残している
    - **既存環境への反映**: `stream.profiles.live` の HLS プロファイルの cmd から `-flags low_delay` を外し (`-fflags nobuffer` のみ残す)、`-g`/`-keyint_min` は環境の実測次第でさらに詰めてよい

- **ライブ視聴のニコニコ実況コメントを放送波の時刻 (TDT / TOT) で遅延補正するようにした**
    - **背景**: 実況コメントは実時間で届くのに対し、ライブ視聴の映像はチューナー → Mirakurun → エンコード → 配信 → 再生の分だけ遅れている。補正が無いとコメントが映像より先に流れ、実況として成立しなかった
    - **放送時刻の取得 (`src/model/service/stream/util/BroadcastTimeExtractor.ts`)**: エンコード前の TS から TDT / TOT (PID 0x14) を読み取る pass-through Transform。入力の TS は加工せず下流へ流すので配信自体には影響しない。`LiveStreamBaseModel` のパイプライン先頭 (ARIB 字幕変換の前) に挿入している
    - **配布**: `GET /api/streams` の `LiveStreamInfoItem` に `broadcastTime { time, receivedAt }` を追加した。`time` が放送時刻、`receivedAt` がサーバがそれを受け取った時刻で、差がチューナー → EPGStation の遅れにあたる
    - **クライアント側の補正 (`client/src/components/video/BaseVideo.ts`)**: ライブ実況が有効な間 15 秒間隔で放送時刻を取り直し、**サーバ遅延 (receivedAt − time) + 再生側の遅延 (受信済みバッファ末尾 − 再生位置) + 手動オフセット**の合計だけコメント描画を遅らせる。補正しすぎを防ぐため上限は 60 秒、プレイヤー破棄時には待機中のコメントを破棄する
    - **手動微調整**: 設定 > 「実況コメントの表示タイミング微調整」で ±秒を指定できる (`jikkyoLiveOffsetSec`)。環境ごとの配信遅延の差を詰めるためのもの
    - **過去ログ再生は対象外**: 録画の過去ログ実況は元から再生位置に同期しているため補正しない。ただし基準となる `video_file.startAt` は TS 解析で TDT / TOT が取れた場合そちらを使うようになったので、こちらも精度が上がっている

- **録画ファイルの TS (PSI/SI) を解析し、放送局・番組情報を DB に持つようにした**
    - **背景**: 外部ファイルの取り込みは、放送局や番組名をファイル名のパターンと `program.txt` から**推定**していた。ファイル名に放送局名が入っていない・表記が違うと放送局を特定できず、番組名も装飾付きのファイル名がそのまま入っていた。また取り込み時に ffprobe 解析すら行っておらず、尺・コーデック・解像度は再生時まで DB に入らなかった
    - **TS 解析器 (`src/model/recorded/ts/TsInfoAnalyzer.ts`)**: 既存の `DropCheckerModel` と同じ `aribts` のパイプライン (`TsReadableConnector` → `TsPacketParser` → `TsSectionParser`) で **PAT / SDT / NIT / PMT / EIT[p/f] / TDT / TOT** を解析する。[recisdb-proxy-rs](https://github.com/stuayu/recisdb-proxy-rs) の `ts_analyzer` に相当する。取得するのは以下
        - `original_network_id` / `transport_stream_id` / `service_id` / `service_type` / **放送局名 (service_descriptor)** / 事業者名 / ネットワーク名
        - `event_id` / 番組名 / 概要 (short_event) / 詳細 (extended_event) / 開始時刻 / 長さ / ジャンル (content_descriptor)
        - 映像・音声の `stream_type` と PID (PMT)
        - **ファイル先頭の TDT / TOT の放送時刻** = 録画開始時刻
    - **対象サービスの判定**: EIT[p/f] は同一 TS の全サービス分が流れてくるため、**PAT に載っているサービス以外の EIT は採用しない**。これが無いと、NHK 総合 1 を録画したファイルから NHK 総合 2 の番組情報を拾ってしまう (実データで再現した)。PAT に複数サービスが載っている (全サービス録画) 場合の選び方は後述の「TS 解析の読み出し位置をファイル中央へ変え〜」を参照
    - **時刻の扱い**: TS 上の時刻 (MJD + BCD) は日本標準時なので、サーバのタイムゾーンに関係なく JST として解釈して UNIX 時刻に直す。放送時間未定 (全ビット 1) は null にする
    - **読み込みは途中で打ち切る**: 対象サービスの局名・番組・時刻・ストリーム構成がそろった時点で読み込みを止める。そろわない場合の上限は既定 64MB / 60 秒
    - **保存先 (`video_file_ts_info` テーブル)**: `video_file` と 1:1 の別テーブルにした (`video_file` の列が 30 近くになるのを避けるため)。sqlite / mysql 両方のマイグレーションあり。`video_file` 削除時は ON DELETE CASCADE で消える
    - **取り込みへの反映**: 登録前に TS を解析し、**放送局を network id + service id で `channel` テーブルから厳密に引く**。番組名・開始時刻・長さは EIT[p/f] present から、概要・詳細・ジャンルは画面から入力できないため TS の値をそのまま使う。**画面で明示指定された値がある場合はそちらを優先する** (ユーザーがスキャン結果を確認・修正できる導線を潰さないため)
    - **ffprobe 解析も取り込み時に実行する**: 解析処理は `VideoFileAnalyzeModel` (`src/model/video/`) にまとめ、Operator (取り込み時) と Service (API 経由) の双方から使う。`VideoApiModel` の解析ロジックはこのモデルへ移して委譲にした
    - **録画開始時刻の精度**: `video_file.startAt` (ファイル先頭 = 再生位置 0 秒に対応する実時刻) は、これまで「ファイルの更新時刻 - 実測尺」で推定していた。**TDT / TOT が取れた場合はそちらを優先する**ため、ニコニコ実況の過去ログ再生の時刻合わせのズレが小さくなる

- **`video_file.startAt` (TDT/TOT 由来) を PCR で補正し、録画詳細画面の開始・終了時刻のズレを解消した**
    - **報告された症状**: 録画詳細画面の開始・終了時刻が実際の録画内容とズレて見える。調査の結果、画面には2行の時刻表示があり (1行目 = 予約時点の EPG 値 `recorded.startAt`/`endAt`、2行目 = 実測値 `videoFiles[].startAt` + `duration`)、実測値の方の基準である `video_file.startAt` (TDT/TOT ベース) 自体の計算に誤差があった
    - **原因**: `TsInfoAnalyzer.ts` は「ファイル先頭から順に読んで最初に見つかった1個の TDT/TOT の時刻を、そのままファイル先頭の時刻とみなす」実装だった。TDT/TOT (PID 0x14) は必ずしもファイル先頭にあるとは限らず、数百 ms 〜 数秒後に初めて出現することがあり、その分がそのまま `video_file.startAt` の誤差になっていた
    - **修正**: PCR (Program Clock Reference、PMT が示す `PCR_PID` の adaptation field に乗る 27MHz クロック) で「ファイル先頭付近の PCR」と「TDT/TOT が見つかった位置以前で最も近い PCR」の差分から実経過時間を測り、TDT/TOT の時刻からその分を差し引いてファイル先頭の時刻を逆算するようにした (`TsInfoAnalyzer.correctStartAtByPcr()`)。PCR は TDT/TOT よりずっと高頻度に送出されるため、これでファイル先頭からの誤差を数百 ms 未満まで縮められる
    - **PCR サンプリングの実装**: `tsPacketParser` の生パケットを (`tsSectionParser` へのパイプとは別に) 追加の `data` リスナーで覗き見て、`getPcrFlag() === 1` のパケットだけ `decode()` して PCR (33bit base × 300 + 9bit extension) を拾う。全パケットを毎回フルデコードすると遅いため、軽量な `getPcrFlag()` でまず絞り込んでから必要な分だけ `decode()` する
    - **ラップアラウンド対策**: PCR は約 26.5 時間周期でラップアラウンドするため、差分が負になった場合は周期分 (`2^33 * 300`) を足す
    - **安全弁**: 対象 PID の PCR サンプルが 2 点そろわない・`PCR_PID` が未割り当て (`0x1fff`)・補正量が 2 分を超える (壊れたストリーム等の誤検出とみなす) 場合は補正せず、従来どおり無補正の TDT/TOT 時刻を使う
    - **`aribts` の型定義追加**: `src/@types/types.d.ts` (手書きの最小限の型定義) に `TsPacket` / `AdaptationField` / `DecodedPacket` を追加した。33bit の PCR base は `aribts` の `TsReader.readBits()` が内部で `Math.pow` を使った桁上げで安全に読んでいる (32bit ビット演算に丸められる心配は無い) ことをソースで確認済み
    - **テスト**: `test/ut/ts-info-analyzer.test.js` に PCR 補正が効くケース (5 秒ズレを正しく補正)・PCR サンプル不足で補正しないケース・`PCR_PID` 不一致で補正しないケースを追加した
    - **既存録画への反映**: 既存の「TS 一括解析」機能 (サーバー設定 > 基本タブ) で再解析すれば、この補正が適用された `video_file.startAt` に更新できる

- **TS 解析の読み出し位置をファイル先頭からファイル中央へ変え、相乗りサービスの中から本編サービスを選ぶようにした**
    - **報告された症状**: 取り込み・アップロードした録画のジャンルがおかしい。番組名・概要も実際の番組と違うことがある
    - **原因 1 (前番組を読んでいた)**: `TsInfoAnalyzer` はファイル先頭から読み、最初に見つかった EIT[p/f] present をその録画の番組として採用していた。しかし録画開始直後のファイル先頭には **前番組の EIT[p/f] がまだ present として流れている** (EIT[p/f] の切り替わりは番組境界より遅れる)。加えて録画開始直後は TS 自体が壊れていることがあり、そこを読むと解析全体が不安定になる
    - **原因 2 (相乗りサービスを拾っていた)**: 全サービス録画の TS には主番組・サブチャンネル・**ワンセグ**・データ放送が同居している。旧実装は「最初に見つかった EIT[p/f] のサービス」、それも無ければ「PAT の先頭サービス」を対象にしていたため、ワンセグやサブチャンネルの**放送局名・番組名**を拾うことがあった (SDT からは複数のサービス名が取れる)
    - **修正 1: 既定でファイル中央から読む** (`TsInfoAnalyzer.decideStartPosition()`)。ファイルサイズが 64MB 以上なら中央 (`size / 2`) を読み出し開始位置にする。任意位置から読むと TS パケット境界がずれるため、`findPacketBoundary()` が sync_byte (`0x47`) が 188 byte 間隔で 3 つ並ぶ位置を探して境界に丸める。64MB 未満のファイルは中央から読むと残りが短くテーブルが一巡しないおそれがあるため従来どおり先頭から読む。`TsInfoAnalyzeOption.analyzeFromMiddle: false` で明示的に先頭からの解析に戻せる
    - **修正 2: `firstTdtAt` (ファイル先頭の放送時刻) だけは先頭を読み直して求める**。中央で得た TDT/TOT はファイル中央の時刻なので、そのまま `video_file.startAt` にすると実況コメントの時刻合わせが大きくずれる。`resolveFileStartAt()` が次の 2 通りで求め、突き合わせて採用する
        - ①ファイル先頭を読み直して TDT/TOT を 1 つ取り、従来どおり PCR で補正する (`scanHeadTime()`)。TDT は 5 秒以下の周期で流れるため、最初の 1 つが見つかった時点で読み込みを打ち切る (上限 32MB)
        - ②中央区間の PCR から**実測バイトレート** (`calcBytesPerMs()`) を求め、中央の時刻から「読み出し開始位置のバイト数 ÷ バイトレート」だけ遡って見積もる
        - ①と②が 5 分以上食い違う場合は、ファイル先頭が壊れている (または別番組の TS が連結されている) とみなして②を採る。①が読めなければ②、どちらも求まらなければ `null`
    - **修正 3: 対象サービスの選択を後回しにして、実データ量と service_type で選ぶ** (`TsInfoAnalyzer.selectServiceId()`)。EIT[p/f] は「最初に見つかったもの」で確定させず**サービスごとの候補として全部保持**し、読み終えた時点で対象サービスを選んでから SDT の局名・PMT のストリーム構成・EIT の番組情報をまとめて反映する。選択の優先順は次のとおり
        1. **service_type の格** — デジタルTVサービス (`0x01`) / 超高精細度4K専用TVサービス (`0xAD`) が最優先。臨時・プロモーション・音声サービス (`ChannelUtil.isMediaService()`) が次点。**ワンセグ・データ放送 (`0xC0` 等) は最下位**
        2. **実際に流れているパケット数** — PID ごとのパケット数を数え、PMT が指す ES と PCR の合計が多いサービスを採る。ワンセグは主番組の 1/10 程度しか流れないため確実に負ける
        3. EIT[p/f] を持つか → 4. service_id の小さい方 (地上波の主番組は最小の service_id)
        - PAT に載っているサービスを候補の正とし、PAT が読めない場合だけ PMT / EIT / SDT から候補を拾う。候補が 1 つ (= サービス指定で録画されたファイル) ならそのまま採る
    - **打ち切り条件の変更**: サービス選択がパケット数の偏りを見るため、**最低 20000 パケット (約 3.7MB) 読むまでは打ち切らない**。それ以降は「対象サービスの SDT・PMT・EIT[p/f] と TDT/TOT がそろった時点」で打ち切る (上限は従来どおり既定 64MB / 60 秒)
    - **テスト**: `test/ut/ts-info-analyzer.test.js` に、①ワンセグ・データ放送が相乗りした TS から本編サービスの局名と番組を採ること (PAT の先頭はワンセグ) ②中央の EIT[p/f] を採り先頭の前番組を採らないこと ③中央から解析しても `firstTdtAt` がファイル先頭の時刻になること ④`analyzeFromMiddle: false` で従来動作に戻ること、を追加した
    - **既存録画への反映 (番組情報の上書き)**: 旧実装で前番組の情報が入ってしまった録画は、空の項目を補うだけでは直らない。**明示的な再解析のときだけ既存値を上書きする**ようにした
        - `IVideoFileAnalyzeModel.analyzeTsInfo(videoFileId, { overwriteProgramInfo: true })` を追加し、`applyProgramInfo()` が概要・詳細・ジャンル 3 組・映像音声情報を TS の内容で置き換える。**TS 側の組数が減った場合は余ったジャンルの組を `null` で消す** (古い値が残らないよう `RecordedProgramUpdateValues` のジャンル列を `number | null` に広げた)
        - 上書きするのは**全件強制再解析 (`mode: 'all'` / `POST /api/videos/tsinfo/reanalyze`) と録画 1 件の再解析 (`recordedId` 指定)** のみ。取り込み・アップロード直後の解析と「未解析のみ」の一括解析は従来どおり**空の項目を補うだけ**で、画面から入力した内容や EPG 由来の値を壊さない
        - **番組名 (`recorded.name`) は上書きしない**。ファイル名由来のものや利用者が付けた名前が入っており、勝手に変えると取り返しがつかないため (従来と同じ方針)
        - TS 側が `null` の項目 (EIT[p/f] から取れなかった項目) は上書き時も触らない

- **tsreplace 系のエンコード出力を TS 解析の対象に含め、解析済みファイルも含めた強制再解析機能を追加した**
    - **背景**: `hevc_tsreplace` (Amatsukaze の tsreplace モード) のような、映像ストリームだけを差し替えて PSI/SI (TDT/TOT/PCR 等) やコンテナ構造をそのまま維持するエンコードプリセットがある。しかし `VideoFileAnalyzeModel`/`VideoFileTsInfoDB` は `video_file.type === 'ts'` のみを TS 解析の対象にしており、エンコード出力は (拡張子が `.ts` のままでも) 常に `type: 'encoded'` で登録されるため、tsreplace 出力は実際には PSI/SI を保持しているにもかかわらず解析対象から除外されていた
    - **`video_file.type` を書き換える案は却下**: 当初 `EncodeFinishModel.finishEncode()` で出力拡張子が `.ts` なら `type: 'ts'` として登録する案を実装したが、**`video_file.type` はストリーミングパイプラインの選択 (`StreamProfileManageModel.getRecordedProfiles('ts'|'encoded')`, `StreamApiModel.ts`) にも使われている**ことを見落としていた。`'ts'` は「生の放送 TS を前提にしたパイプ入力 + yadif 有りの変換経路」を意味するため、実体は既にエンコード済み・シーク可能なファイルである tsreplace 出力を `'ts'` にしてしまうと、誤ったストリーミングパイプラインが選ばれる (二重エンコードや不要な yadif 適用の恐れ) うえ、「TS ファイル ○件」の集計にも tsreplace 出力が二重に乗ってきて件数がおかしく見える不具合になった。**`type` は本来の意味 (ストリーミングパイプライン選択) のまま変更せず**、TS 解析の対象判定だけを別軸で行うよう修正した
    - **修正後の判定**: `video_file.type` ではなく**拡張子** (`.ts` かどうか) で TS 解析の対象を判定するようにした
        - `VideoFileAnalyzeModel.analyzeTsInfo()`: ゲート条件を `video.type !== 'ts'` から `path.extname(video.filePath).toLowerCase() !== '.ts'` に変更
        - `VideoFileTsInfoDB.ts` (`findWithoutTsInfo` / `countWithoutTsInfo` / `countAnalyzableVideoFiles` / `findAllAnalyzable`): SQL の絞り込みを `video_file.type = 'ts'` から `LOWER(video_file.filePath) LIKE '%.ts'` に変更
        - `EncodeFinishModel.finishEncode()` は元通り無条件で `type: 'encoded'` を登録する (変更なし)
    - **既存の解析済みファイルの再解析**: 前述の PCR 補正のように TS 解析ロジックを更新しても、既存の「TS 一括解析」(`POST /api/videos/tsinfo`) は `video_file_ts_info` が **まだ無い** ファイルしか対象にしないため、既に解析済みのファイルには新しいロジックが反映されない。解析済みかどうかに関わらず全件を id 昇順で強制的に再解析する `POST /api/videos/tsinfo/reanalyze` (`offset`/`limit` を受け取り `nextOffset` を返す、`null` になるまで呼び続けるページング方式) を追加した
        - サーバー: `IVideoFileTsInfoDB.findAllAnalyzable(limit, offset)` (拡張子が `.ts` のファイルを id 昇順・無条件で取得) → `VideoApiModel.reanalyzeAllTsInfo()` → ルート `src/model/service/api/videos/tsinfo/reanalyze.ts`
        - クライアント: サーバー設定 > 基本タブの「録画ファイルの TS 解析」に「全件を強制再解析」ボタンを追加 (`SystemSetting.vue`)。`nextOffset` が `null` になるまでクライアント側でループしてポーリング的に呼び続け、進捗 (`n / total 件`) を表示する。画面を離れた場合はループを止める
        - `analyzeTsInfo()`/`saveTsInfo()` (`VideoFileAnalyzeModel.ts`) はもともと UPSERT + 無条件の `startAt` 上書きなので、再解析ロジック自体に変更は不要だった
    - **教訓**: `video_file.type` のように複数の目的で参照されているフィールドを変更するときは、`grep` で全参照箇所を洗い出してから着手すること。今回は「PSI/SI 解析対象かどうか」だけを見て変更し、「ストリーミングパイプライン選択」という別の用途を見落としたため手戻りになった
    - **テスト**: `test/ut/encode-finish-model.test.js` (拡張子に関わらず `type: 'encoded'` のまま)、`test/ut/video-file-analyze-model.test.js` (拡張子ベースの対象判定)、`test/ut/video-metadata-api.test.js` (`reanalyzeAllTsInfo`)

- **視聴画面 (ライブ / 録画) をテレビ風の全画面レイアウトにした**
    - **背景**: 視聴画面は `TitleBar` + プレイヤー + 情報カードの縦積みで、番組情報を見るにもチャンネルを変えるにも画面を離れる必要があった。KonomiTV のような「映像 + 右の情報パネル」の形に寄せて、視聴したまま番組情報・チャンネル・コメントを追えるようにした
    - **レイアウト** (`client/src/components/watch/WatchLayout.vue`): `position: fixed` の全画面ダークレイアウト。左に**アイコンだけのナビゲーション** (`WatchSideBar.vue`、項目はグローバルナビゲーションの `INavigationState` と共有)、上に**放送局ロゴ + 番組名 + 放送時間 + 時計**のバー (`WatchTopBar.vue`)、右に**情報パネル**を置く。映像は 16:9 を保ったまま縦にも横にも収まる最大サイズにする (`max-width: calc((100vh - 64px) * 16 / 9)`)
        - **視聴中はグローバルナビゲーション (drawer) を畳む**。左のアイコン列が役割を兼ねるため二重に出さない。画面を離れるときに元の開閉状態へ戻す
        - 画面幅 1024px 以下では縦積み (左ナビは上部の横並びツールバー、パネルは映像の下) に切り替わる
    - **右パネル** (`WatchSidePanel.vue`): 下部のタブで中身を切り替える。中身は名前付きスロット (`program` / `channel` / `nextup` / `comment`) で受け取るため、画面ごとに使うタブを選べる (ライブは 番組情報・チャンネル・コメント、録画は 番組情報・次の話・コメント)
        - **番組情報** (`WatchPanelProgram.vue`): 放送局名・放送時間・番組名・概要・詳細。録画視聴では `actions` スロットに「視聴済みにする」ボタンを差す
        - **チャンネル** (`WatchPanelChannels.vue`): 放送中の番組を **ピン留め / 地デジ (地域別) / BS / CS** のタブで並べる。各行は現在番組・**NEXT (次の番組)**・番組の進捗バーを持ち、クリックでその放送局の視聴へ切り替える (配信種別・エンコード設定は今の視聴から引き継ぐ)。ピン留めは localStorage (`pinnedChannelIds`) に保存する
            - **ピン留めはまとめて設定できる** (`PinnedChannelsDialog.vue`、放映中画面との共用): ピン留めタブの「ピン留めを編集」から開く。上段でピン留め済みの並べ替え (↑↓) と解除、下段で全放送局 (地上波系は地域名、BS / CS は放送波種別でグルーピング) をキーワード検索しながらチェックで追加する。一覧の各行にあるピンアイコンと同じ設定を編集する
            - **設定の参照は `ISettingStorageModel.tmp` を使う**。`getSavedValue()` は localStorage の直読みで Vue のリアクティブ依存が張られないため、これで組み立てた表示は設定を変えても再描画されない
        - **次の話** (`NextUpPanel.vue`): パネル内に収まる高さ (縦 flex) にして、タブ・カウントダウンは固定、**リスト部だけをスクロール**させる。以前は一覧が長いとパネルからはみ出して下の項目を見られなかった
            - **サムネイルを出すため `GET /api/recorded/{recordedId}/next-up` はサムネイル情報を返す** (`RecordedApiModel.getNextUp()` の `isNeedThumbnails` を `true` にした)。以前は取得していなかったため、パネルの一覧は全件が代替画像 (`./img/noimg.png`) になっていた
            - **見た目は番組情報タブに揃えている**。`v-card` / `v-list` (Vuetify のテーマ色) をやめ、暗色パネル上で読める配色 (`rgba(255,255,255,*)`) の自前リストにした。各行はサムネイル + 番組名 + 放送局・日時 + 視聴状態で、**行全体のクリックでも再生**できる。「最新 / シリーズ」の切り替えは `v-tabs` ではなくチップ状のスイッチ。パネルのタブで開閉できるため、パネル自体の折り畳みボタン (設定 `isNextUpPanelOpen`) は廃止した
        - **コメント** (`WatchPanelComments.vue`): 映像に流れている実況コメントを時系列で並べる。末尾付近にいるときだけ自動追従し、上へスクロールしている間は追従しない (「最新のコメントへ」ボタンで戻る)
    - **実況コメントの受け渡し**: `BaseVideo.drawJikkyoComment()` が弾幕を描くタイミングで `jikkyoComment` イベントを上げ、`VideoContainer` が視聴画面へ中継する。**遅延補正後のタイミングで流すため、パネルの表示と弾幕の表示が揃う**。保持数は 500 件で、超えた分は古いものから捨てる
    - **チャンネル切り替え**: 映像の右端に前後のチャンネルへ移動するボタンを重ねた (放送中一覧の並び順で循環する)
    - **API**: NEXT を出すため `GET /api/schedules/broadcasting` に **`includeNextProgram`** を追加した。指定したときだけ放送局ごとに「放送中 + 次」の 2 件を返す (既定は従来どおり 1 件)。`ProgramDB.findBroadcasting()` は次の番組を拾うため、このとき `startAt` の上限を 4 時間先まで広げる
    - **削除したもの**: 役目を終えた `WatchOnAirInfoCard.vue` / `WatchRecordedInfoCard.vue`。番組情報の取得と視聴済み切り替えは各視聴画面 (`WatchOnAir.vue` / `WatchRecorded.vue` / `WatchRecordedStreaming.vue`) へ移した
    - **保存する設定** (`ISettingValue`): `isOpenWatchSidePanel` (パネルの開閉)、`watchSidePanelTab` (選択タブ)、`pinnedChannelIds` (ピン留めした放送局)
    - **未対応**: 下部の再生コントロールと設定ポップアップ (画質・音声・コメント表示・透明度・キーボードショートカット) は DPlayer 標準のものをそのまま使っている

- **視聴画面で別の録画へ切り替えても再生が変わらない問題を修正した**
    - **原因**: 各 video コンポーネント (`NormalVideo.vue` / `RecordedStreamingVideo.vue` など) は `mounted()` のときにしか DPlayer を作らない。「次の話」パネルの再生ボタンで同じ画面 (`/recorded/watch` の query 違い、`/recorded/streaming/:id`) へ遷移すると、Vue が同じコンポーネントを使い回して props だけ差し替えるため、**プレイヤーは前の動画のまま**だった (シークバーの長さ・再生位置も前のもの)
    - **修正**: `WatchRecorded.vue` / `WatchRecordedStreaming.vue` が `VideoContainer` に**再生対象から作ったキー** (`videoKey`: 直接再生は `normal-<videoFileId>`、ストリーミングは `<streamingType>-<videoFileId>-<mode>`) を付け、再生対象が変わったら `VideoContainer` ごと作り直す。URL 変更時は `videoParam` を一度 `null` に戻し、再生対象の無い URL で前の動画が鳴り続けないようにする
    - **併せて修正**: `VideoContainer` は再生位置の保存・復元に使うビデオファイル ID を**生成時に固定する** (`playingVideoFileId`)。以前は `videoParam` を都度参照していたため、切り替え時に親が `videoParam` を差し替えてから破棄される順序の関係で、**古い再生位置を新しいビデオファイルの視聴履歴へ書き込んでいた**。作り直しでレジューム状態 (`resumeApplied` / `resumeReady`) もリセットされるので、切り替え後は「前回再生位置、無ければ先頭」から始まる
    - 「次の話」からの遷移は**今の配信設定 (`streamingType` / `mode`) を踏襲する**。ストリーミング視聴中はストリーミング再生画面へ同じパラメータで、直接再生中はエンコード済みファイルの直接再生へ遷移する (従来どおり)

- **視聴履歴の一覧から再生方法を選べるようにした**
    - **原因**: 一覧の行クリックは常に `/recorded/watch?videoId=&recordedId=` へ送っていたが、この画面はファイルを直接再生するもので、**TS ファイルはブラウザで再生できない** (配信設定 `streamingType` / `mode` が要る)
    - **修正**: 行をクリックすると**再生方法を選ぶポップアップ** (`client/src/components/watchHistory/WatchHistoryPlayDialog.vue`) を出す。「そのまま再生」(ブラウザで直接再生、`/recorded/watch`) と「ストリーミング」(配信種別・画質を選んで `/recorded/streaming/:videoFileId`) を選べる。配信設定の選択肢の組み立てには録画詳細と同じ `IRecordedDetailSelectStreamState` を使う (選んだ設定は録画詳細と同じ localStorage に保存される)
        - 「そのまま再生」はエンコード済みファイルで出す。TS は直接再生できないため通常は出さないが、**配信設定が用意されていない場合 (`isEnableTSRecordedStream` が false など) だけは最後の手段として出す**
        - 録画ファイルが既に無い履歴 (履歴だけ残っている) は録画詳細画面へ逃がす
    - **ついでに直した**: `RecordedDetailSelectStreamState.open()` が `streamTypeItems` を作り直しておらず、同じ画面で 2 回開くと選択肢が重複していた。加えて ts ⇔ encoded で前回選んだ配信種別が今回の選択肢に無い場合は選び直すようにした (存在しない種別のまま開くと視聴設定が空になる)

- **録画済み一覧から複数選択してまとめてエンコードできるようにした**
    - **背景**: 複数選択 (編集モード) は削除にしか使えず、まとめてエンコードするには録画を 1 件ずつ開いて「エンコード」を実行する必要があった
    - **UI**: 編集モードのツールバー (`EditTitleBar.vue`) に歯車アイコンのエンコードボタンを追加した。`EditTitleBar` は予約・ルール・録画中・エンコード画面でも共用しているため、表示は **`showEncode` prop の opt-in** (既定 `false`) にして録画済み一覧だけで出す
    - **ダイアログ** (`RecordedMultipleEncodeDialog.vue`): エンコード元の種別 (TS / エンコード済み)・プリセット・保存先 (親ディレクトリ + サブディレクトリ、元ファイルと同じ場所に保存するか)・元ファイルを削除するかを指定する。プリセットと保存先の初期値は単体エンコードのダイアログと同じ `IAddEncodeSettingStorageModel` (localStorage) を共有するので、普段使う設定がそのまま出る
    - **実行** (`RecordedState.multipleEncode()`): 選択中の録画から指定種別のビデオファイルを 1 件ずつ選び、`POST /api/encode` (`IEncodeApiModel.addEncode()`) を順に呼ぶ。**指定した種別のファイルを持たない録画は飛ばす** (TS を選んだのに TS 削除済み等)。結果は「追加した件数 / 対象ファイルが無く飛ばした件数 / 失敗した件数」で返し、スナックバーに出す。一部が失敗しても残りは続行する
    - サーバー側の変更は無い (既存の単体エンコード追加 API を件数分呼ぶだけ)

- **録画の放送局名を TS 解析結果 (SDT) 優先で表示し、一覧のタイトル表示を切り替えられるようにした + 録画詳細にコメントを表示した**
    - **放送局名は TS 解析の局名を最優先にした**: `ChannelNameUtil.getRecordedChannelName()` の解決順を「TS 解析 (SDT) の局名 → 現在の channel 情報 → 録画時点の局名 → networkId/serviceId 表記」に変更した。実際に録画されたストリーム自身が名乗っている名前なので、チャンネル情報の変更・引っ越し・NW 局の取り違えがあっても録画の実体と一致する
        - 一覧に載せるため `RecordedItem.tsChannelName` を追加した。`IVideoFileTsInfoDB.findServiceNamesByRecordedIds()` で **1 クエリ**にまとめて引く (件数が増えても N+1 にならない)。同じ録画に複数ファイルがある場合は最初に解析されたものを採る
    - **一覧のタイトル表示を 3 点リーダーで切り替えられるようにした**: 録画済み一覧の 3 点リーダー (`RecordedMainMenu.vue`) に「作品名 + 話数で表示」/「録画タイトルで表示」を追加した。設定はシリーズ詳細の切り替えと**同じ `useDictionaryEpisodeTitle`** なので、どこで変えても全画面に反映される (ダッシュボードの録画カードも同じ表示名を使うため連動する)
        - 表示名の組み立ては `RecordedUtil.convertRecordedItemToDisplayData()` の 1 箇所に集約した。ここが `display.name` を作るため、録画済み一覧・ダッシュボード・検索結果など経由するすべての画面に効く
        - そのため `RecordedItem.series` (作品名・話数・サブタイトル・放送回コメント) を API に追加した。こちらも `ISeriesDB.findSeriesInfoByRecordedIds()` で 1 クエリにまとめている。`featureFlags.seriesLibrary` が無効なら問い合わせ自体を行わない
    - **録画詳細にコメントを表示した**: 録画詳細のシリーズ情報欄 (`RecordedDetailSeries.vue`) に「この回のコメント」(放送回コメント) と「作品コメント」(既定 5 行で折りたたみ) を追加した。放送回コメントを載せるため `SeriesMappingValue` に `episodeTitle` / `episodeComment` / `episodeCommentSource` を追加している (編集はシリーズ詳細から行う)
    - **テスト**: `test/ita/recorded-watch-history.test.js` (シリーズ情報・TS 局名の一括付与、機能フラグ無効時に問い合わせない)

- **しょぼいカレンダーのコメントを同期し、画面から編集・削除できるようにした**
    - **2 種類のコメントを扱う**
        - **作品コメント** (`TitleItem.Comment`) — シリーズ単位。公式リンク・スタッフ・主題歌などが Wiki 記法で書かれた数 KB の長文。`series.comment` / `series.commentSource` に保存する
        - **放送回コメント** (`ProgItem.ProgComment`) — エピソード単位。「定刻放送」「30 分繰り下げ」等の短いメモ。`series_episode.comment` / `commentSource` に保存する
    - **作品コメントは辞書の全件同期に含めない**: 1 作品あたり数 KB あり、`TitleLookup` の `Fields` に `Comment` を足すと同期する XML が 9.5MB → 24MB に膨らむ。代わりに `ISyobocalTitleDictionary.fetchComment(tid)` で**シリーズになっている作品だけを TID 指定で個別に取得**し、`SeriesMetadataFiller.fill()` (Operator 起動 10 分後 + 設定画面の「メタデータ再取得」) で埋める。1 回の実行あたり 100 件までに制限し、溢れた分は次回へ回す
    - **コメントだけが未取得のシリーズでは作品辞書を引き直さない**: コメントは辞書本体に無いため、`SeriesMetadataFiller` の「辞書から埋めるものが残っているか」の判定 (`needsDictionary`) にコメントを含めていない
    - **放送回コメントは追加の通信を伴わない**: 話数・サブタイトルと同じ `ProgLookup` のレスポンスに含まれるため、`SyobocalProgramLookup` が一緒に返し `SeriesResolver` がエピソードへ保存する
    - **手動編集は自動同期で上書きしない**: 画面から編集・削除すると出所が `manual` になり、以降の自動取得の対象から外れる (削除した場合も `manual` が残るので辞書の値が戻ってこない)。辞書由来の値は `dictionary`
    - **API**: 作品コメントは既存の `PUT /api/series/{seriesId}/metadata` に `comment` を追加した (null / 空文字で削除)。放送回コメントは `PUT /api/series/episodes/{episodeId}/comment` を新設した。取得は `GET /api/series/{seriesId}` のレスポンスに `comment` / `commentSource` と、各録画行の `episodeComment` / `episodeCommentSource` として載る
    - **UI (シリーズ詳細)**: 作品コメントはカードで表示し、長文なので既定は 5 行で折りたたむ (「もっと見る」で展開)。鉛筆アイコンから編集ダイアログ、ゴミ箱アイコンから削除 (確認あり)。放送回コメントは各録画行の下に小さく表示し、行のコメントアイコンから編集する (話数が未確定で `episodeId` が無い行にはボタンを出さない)。出所が `manual` の場合はバッジで示す
    - **DB**: `series` と `series_episode` に `comment` / `commentSource` を追加 (マイグレーションは mysql / sqlite 両方)。**`typeorm migration:generate` の出力は使えなかった** — 既存 DB との差分を全て拾って無関係なテーブルまで作り直し、`IDX_series_season` を復元しないなど破壊的だったため、`ALTER TABLE ... ADD COLUMN` だけの手書きに差し替えている
    - **テスト**: `test/ut/series-metadata-filler.test.js` (コメント取得・手動編集の保護・コメントだけ未取得のときに辞書を引かない)、`test/ut/series-resolver.test.js` (放送回コメントの保存・既存エピソードへの補完・手動編集の保護)

- **シリーズ名を外部辞書の正式タイトルへ同期するようにした (手動編集・解除つき)**
    - **背景**: シリーズは録画タイトルから作られることがあり (辞書に当たらなかった場合)、その後に外部 ID が埋まっても表示名は録画由来のゆらいだ名前のまま残っていた。しょぼいカレンダー / Annict / Wikidata 側の表示名と食い違うため、一覧で同じ作品と分かりづらい
    - **再取得で直す**: `SeriesMetadataFiller.fill()` (Operator 起動 10 分後 + 設定画面の「メタデータ再取得」) が作品辞書を引き、`WorkMatch.title` と表示名が違えば上書きする。結果は `titleSynced` として返し、画面のスナックバーと Operator ログ (`series title synced: seriesId=... "旧" -> "新"`) に出す
    - **引き当てキーは変えない**: 更新するのは表示名 (`series.title`) だけで、自動判定に使う `normalizedTitle` は録画タイトル由来のまま残す。既存の紐付け・エイリアス・マージ候補の前方一致を壊さないため
    - **出所で保護する**: `series.titleSource` を追加 (`dictionary` / `manual` / null)。手動で付けた名前 (`manual`) は再取得で上書きしない。辞書名と一致しているものは `dictionary` を記録する。辞書経由で新規作成したシリーズ (`SeriesResolver`) は最初から `dictionary`
    - **手動編集 UI**: シリーズ一覧の編集ダイアログに「シリーズ名 (表示名)」欄を追加した。手動設定済みの場合は「辞書名に戻す」ボタンが出て、押して保存すると `titleSource` が消えて次回の再取得で辞書名へ戻る
    - **API**: `PUT /api/series/{seriesId}/metadata` に `title` を追加 (文字列で手動設定 = `manual`、`null` で手動設定の解除)。`SeriesListItem` に `titleSource` を追加
    - **DB**: `series.titleSource` を追加 (mysql / sqlite 両マイグレーション。`ALTER TABLE ... ADD COLUMN` の手書き)
    - **テスト**: `test/ut/series-metadata-filler.test.js` (辞書名への上書き・手動設定の保護)、`test/ut/series-maintenance-api.test.js` (手動設定・解除・空文字の拒否)

- **話数マッピングの精度を上げた (しょぼいカレンダーの放送予定照会・話数表記の拡充・特番の除外) + エピソード名の表示切り替えを追加した**
    - **背景**: 話数の判定は「録画タイトルの表記 (第 1 話 / #1 / break1 …)」と「しょぼいカレンダーのサブタイトル一覧との照合」の 2 本だけで、**どちらも持たないタイトル** (局が話数もサブタイトルも送出せず作品名だけを流す番組) では話数が付かなかった。[rigaya/SCRenamePy](https://github.com/rigaya/SCRenamePy) が「放送局 + 放送日時」でしょぼいカレンダーの放送予定を引いて話数・サブタイトルを確定させているのを参考に、同じ経路を追加した
    - **放送予定照会 (`SyobocalProgramLookup`, `src/model/metadata/syobocal/`)**: 録画の `channelId` / `startAt` から `Command=ProgLookup&ChID=&Range=` を引き、`TID` / `Count` (通し話数) / `SubTitle` を得る。**タイトルの表記に一切依存しない**ため、話数表記もサブタイトルも無い録画で話数が確定し、辞書キーに当たらないタイトルでも作品自体を特定できる
        - 局の対応付けは既存の `SyobocalChannelMap` (networkId + serviceId → ChID) を使う
        - **未登録局は系列のキー局で代用する**: しょぼいカレンダーに放送データが無い地方局は、その局が属する系列 (`BroadcastAffiliation`、BIT の系列識別) のキー局の ChID へフォールバックして引く (日テレ系 → 日本テレビ ChID 3 など)。同時ネットの番組であれば同じ時刻に同じ作品が並ぶため、地方局の録画でも作品・話数が引ける。系列が分からない局 (BIT 未受信) と独立系はキー局が無いので問い合わせない
        - **キー局で代用した結果には `viaKeyStation: true` を付ける**: 遅れ放送では同時刻に別番組が並ぶため、この結果は**作品の確定には使わず**、作品が既に確定していて `TID` が一致する場合の話数・サブタイトルにのみ使う。一致判定も「開始時刻がほぼ一致 (= 同時ネットとみなせる)」に限り、時間帯の包含では拾わない
        - 取得は**放送日 1 日分をまとめて** (境界は JST 5 時、深夜番組を前日扱いにするため) 行い、`ChID + 放送日` 単位でメモリキャッシュする (TTL 6 時間・最大 256 件)。同じ局・同じ日の録画が続いても外部への問い合わせは 1 回で済む
        - 一致判定は開始時刻の差 5 分以内を最優先し、外れた場合のみ「放送時間帯に含まれる番組」を採る (録画開始が番組途中になっている場合の救済。キー局で代用した場合は行わない)
        - 失敗・連携無効・該当なしはすべて `null` を返し、従来の経路へ委ねる (放送予定が引けなくてもシリーズ化自体は成立する)
    - **`SeriesResolver` は放送予定を最優先で引く**。「その時間にその局で何が放送されていたか」は事実なので、タイトル文字列の照合 (含有・前方一致を許すため誤爆しうる) より確度が高い。**話数表記の有無にかかわらず必ず引く**。問い合わせは放送日 1 日分がキャッシュされるので局・日ごとに 1 回で済む
        - 判定の順序: ①**放送予定 (`resolveByProgram`)** → ②エイリアス辞書 → ③作品辞書 (タイトル照合) → ④LLM → ⑤既存シリーズとの類似度スコアリング。**エイリアス辞書 (手動修正から学習した対応) よりも放送予定が優先される**
        - **手動確定 (`manualLock`) だけは放送予定より強い**。`resolve()` の冒頭で返すため、利用者が直した割当を自動判定で覆さない
        - 確度は録画が番組の頭から始まっている場合 (`exactStart`) が 0.98、放送時間帯の包含で拾った場合 (録画開始が番組途中) が 0.92。後者は隣の番組を指す可能性が残るぶん下げている
        - **しょぼいカレンダー未登録の地方局は系列キー局の放送予定で代用したものも使う** (同時ネットなら同じ時刻に同じ作品が並ぶ)。遅れ放送では別番組を指しうるため確度は 0.9 と最も低くし、代用時は開始時刻がほぼ一致した放送しか拾わない (時間帯の包含では拾わない)
        - **返ってきた作品名が録画タイトルと共通部分を持たない場合はスキップする** (`isPlausibleProgramTitle()`)。時刻ずれ・キー局の代用で隣の番組や別番組を拾った場合の安全弁で、弾いた録画は後続の判定 (エイリアス → 作品辞書 → …) へ委ねる。局の独自表記も救うのが放送予定照会の目的なので完全一致は求めず、「作品名が録画タイトルに含まれる / 録画タイトルが略称になっている / 2-gram 類似度が 0.25 以上」のいずれかを満たせば通す
        - 話数の優先順位: ①放送予定の `Count` (タイトルの話数表記より優先) → ②タイトルの話数表記 → ③サブタイトル一覧との照合による逆引き (総集編・一挙放送では行わない)。放送予定の内容は**確定した作品と同じ `TID` を指している場合のみ**採用するので、別作品の話数を持ち込むことがない
        - **バックフィルのドライラン (`SeriesBackfillManageModel.decide()`) も同じ順序で判定する**。ここは `resolve()` とは別実装なので、判定順を変えたら両方直すこと (揃っていないとプレビューの「未確定」が実行では確定してしまい結果が食い違う)
    - **エピソード名 (`series_episode.title`) を埋めるようにした**: これまで常に `null` で作られていた。放送予定から取れたサブタイトルを優先し、無ければローカルの `syobocal_title_episode` から話数で引く (`IWorkDictionary.lookupEpisodeTitle()`、外部通信なし)。既存のエピソード行にも後から補完するが、**手動で付け直した値は上書きしない** (`SeriesDB.fillEpisodeTitle()` は `title IS NULL` の行のみ更新する)
    - **話数表記の拡充 (`SeriesNormalizer`)**: `Part2` / `vol.3` / `No.5` / `その 7` / `その十二` を話数として認識するようにした
    - **話数は括弧の外を優先して探す**: 従来はタイトル全体を走査していたため、サブタイトル中の数字を話数と誤読しうる。`「」『』` の中を潰した文字列を先に走査し、見つからない場合だけ全文へフォールバックする (SCRename が話数走査を括弧の手前で打ち切るのと同じ考え方)
    - **特番の除外 (`SeriesParseResult.isSpecial`)**: 総集編・傑作選・一挙放送・放送直前特番などは通し話数を持たないため、**タイトルに明示的な話数表記が無い場合の逆引き (放送予定・サブタイトル照合) を行わない**。明示表記があるときはそちらを尊重する
    - **エピソード名の表示切り替え (クライアント)**: シリーズ詳細 (`/series/{id}`) の 3 点リーダー (`client/src/components/series/SeriesTitleDisplayMenu.vue`) から「辞書のエピソード名を使う」/「録画タイトルを使う」を切り替えられるようにした。設定は localStorage の共通設定 (`ISettingValue.useDictionaryEpisodeTitle`、既定 有効) なので、一度切り替えればどの画面でも同じ値になる
        - 設定の保存は `ISettingStorageModel.tmp` を書き換えてから `save()` を呼ぶこと。`save()` が書き出すのは `tmp` で、`getSavedValue()` は localStorage を読み直した**別オブジェクト**を返すため、そちらを書き換えても保存されない (既存の `ChannelGroupingMenu.vue` / `GuideMainMenu.vue` はこの書き方になっており、設定がリロードで元に戻る)
    - **テスト**: `test/ut/syobocal-program-lookup.test.js` (放送予定照会。一致判定・日付境界・キャッシュ・キー局フォールバック・無効時の挙動)、`test/ut/series-resolver.test.js` (放送予定経由の確定・話数表記があっても放送予定を優先する・別作品を指す放送予定を無視する・キー局代用では作品を確定しない・特番の除外)、`test/ut/series-normalizer.test.js` (新しい話数表記・括弧外優先・特番判定)

- **シリーズ周りの UI を改善した (外部サイトへのリンク・戻る操作での検索結果復元・ページ番号指定)**
    - **録画詳細のシリーズタグから外部サイトへ飛べるようにした**: 録画詳細のシリーズ情報欄にある「Annict」「しょぼいカレンダー」のタグを、それぞれ `https://annict.com/works/{annictId}` / `https://cal.syoboi.jp/tid/{syobocalTid}` へのリンクにした (別タブで開く、`rel="noopener noreferrer"`)。外部 ID を持たないシリーズではこれまで通りタグ自体を出さない (`client/src/components/recorded/detail/RecordedDetailSeries.vue`)
    - **シリーズ一覧の検索条件・ページ位置を URL query に載せた**: シリーズ一覧 (`client/src/views/Series.vue`) はキーワード・並べ替え・クール・放送状態・出所・欠番絞り込み・ページをコンポーネントのローカル状態で持っていたため、シリーズ詳細へ遷移してブラウザバックすると検索結果もページ位置も失われていた。録画済み一覧と同じ方式に揃え、これらを `?keyword=&sort=&order=&season=&status=&origin=&hasMissing=&page=` として URL に持たせ、`$route` の変化 (条件変更・ページ移動・ブラウザバック) を watch して取得し直すようにした。既定値の項目は query に載せない
    - **スクロール位置の復元**: 取得完了後に `IScrollPositionState.emitDoneGetData()` を呼ぶようにした。router の `scrollBehavior` はこの通知を待ってから位置を戻すため、これが無いと一覧が描画される前にスクロール復元が走って先頭に戻ってしまう
    - **ページャをページ番号指定にした**: 「前へ / 次へ」だけだった画面下部のページャを、ページ番号を直接選べる `v-pagination` に置き換えた。シリーズ一覧は URL query 駆動の共通コンポーネント `Pagination.vue` を使い、シリーズ未確定キュー (`SeriesPending.vue`) と録画済み一覧のシリーズ表示 (`Recorded.vue`) はローカル状態のまま `v-pagination` にした。件数表記 (`1–30 / 983`) はページャの上に残している。あわせて録画済み一覧のシリーズ表示でキーワード検索したときに 1 ページ目へ戻るようにした (従来はページ位置が残ったままだった)
    - **先頭・最終ページへ飛ぶボタンを付けた**: ページ数が多い画面で端まで移動しづらかったため、共通コンポーネント `Pagination.vue` / `MobilePagination.vue` に `showFirstLastPage` prop (既定 `false` のオプトイン) を追加し、シリーズ一覧で有効にした。ローカル状態で `v-pagination` を直接使っているシリーズ未確定キュー (`SeriesPending.vue`) と視聴履歴 (`WatchHistory.vue`) にも `show-first-last-page` を付けている
    - **検索結果にページネーションを付けた**: 番組検索 (`client/src/components/search/SearchResult.vue`) は最大 `searchLength` 件 (既定 300) をすべて一度に並べていた。検索 API (`POST /api/schedules/search`) は `limit` のみで offset を持たないため、取得済みの結果をクライアント側で 50 件ずつに区切って表示する方式にした。検索し直したら 1 ページ目へ戻し、ページ移動時は結果の先頭へスクロールする

- **新しいバージョンの公開を Web UI で知らせ、ワンクリックで更新できるようにした**
    - **更新チェック**: Operator が GitHub Releases API (`https://api.github.com/repos/<owner>/<repo>/releases`) を起動 3 分後 + 既定 6 時間間隔で見に行き、最新の正式リリースとプレリリースをそれぞれ保持する (`UpdateManageModel`, `src/model/update/`)。取得に失敗しても前回のキャッシュを使い続け、理由だけを `checkError` で返す
    - **バージョン比較 (フォーク特有の落とし穴)**: 本フォークのリリースタグは `2.14.0-stuayu-260727` だが `package.json` の version は `2.14.0-stuayu` で、素の semver 比較では**自分自身のリリースが常に「新しい」と判定されて更新案内が消えなくなる**。`src/util/VersionUtil.ts` で末尾 6 桁の日付サフィックスを識別子から切り離して扱い、片方に日付が無い場合は「同じリリースの別表記」として同値にする。加えて git 管理下では `git describe --tags` の結果を現在バージョンとして優先し、チェックアウト中のタグと正確に突き合わせる。この解決は `src/util/CurrentVersion.ts` に切り出し、**ナビゲーション左上の表記 (`GET /api/version`) も同じ値を返す**ようにした (更新タブの「現在のバージョン」と食い違わないようにするため)
    - **プレリリースは色を変えて通知**: 正式リリースは青 (`primary`)、プレリリース (GitHub の prerelease フラグ) は紫 (`deep-purple`) のトーストで出し、ダイアログにも「プレリリース」チップと不安定な可能性がある旨の警告を出す。`updateChecker.includePrerelease: false` でプレリリースを通知対象から外せる (既定は通知する)
    - **ワンクリック更新 (リリース版 / 開発版の 2 系統)**: `POST /api/update/run` で `git status --porcelain` (ローカル変更が無いことの確認) → `git fetch --tags` → チェックアウト → `npm run all-install` → `npm run compile` → クライアントビルド、の順で実行する。進捗とコマンド出力は `GET /api/update/job` で取れ、画面は 2 秒間隔でポーリングして表示する
        - **リリース版**: `refType: 'tag'` (既定)。`git checkout --force <tag>` で detached HEAD にする
        - **開発版 (main ブランチの最新)**: `refType: 'branch'`。`git checkout -B <branch> origin/<branch>` でローカルブランチをリモートの最新に合わせる。追従先は `updateChecker.branch` (既定 `main`) で変えられる。GitHub の `/repos/{repo}/commits/{branch}` から先頭コミットを取り、ローカル HEAD (`git rev-parse HEAD`) と比べて `upToDate` を返すので、追従済みかどうかが画面で分かる
    - **UI の置き場所**: 実際の更新操作は共通コンポーネント `UpdatePanel.vue` にまとめ、**サーバー設定画面の「更新」タブ**と更新通知トーストのダイアログの両方から使う。設定画面ではリリース版カードと開発版カードが並び、それぞれのボタンから更新できる
    - **`npm run build` を使わない理由**: `build` は `lint --fix` と `prettier --write` を含み作業ツリーを書き換えるため、次回の更新時に「ローカル変更あり」で止まってしまう。更新では `compile` + クライアントビルドのみを実行する
    - **どのプラットフォーム・サービス管理下でも動く再起動**: Operator (親) を終了させれば Service (子) も落ちるので、サービス管理下ならそれだけで新しいコードで起動し直される。Docker (`/.dockerenv`) / systemd (`INVOCATION_ID`・`JOURNAL_STREAM`) / pm2 (`pm_id`・`PM2_HOME`) / Windows サービス (win32 かつ対話コンソールなし) を環境変数から判定し (`src/model/update/UpdateEnvironment.ts`)、**どれにも当てはまらない手動起動の場合のみ後継プロセスを detached で spawn してから終了する**。判定結果は `updateNote` として画面に出し、「更新したら上がってこない」事故を防ぐ
    - **更新は Operator 側で実行する**: git 操作・ビルド・プロセス再起動は親プロセスの責務なので、Service (Web API) からは IPC (`ModelName.update`) 経由で呼ぶ
    - **安全策**: タグは `^[A-Za-z0-9._-]{1,100}$`、ブランチ名は `/` のみ追加で許す書式に制限し、先頭が `-` のものは弾く (`git checkout --upload-pack=...` のようなオプション注入外部コマンドは `shell: false` で起動する。監視リポジトリの設定は `owner/repo` 形式、ブランチ設定も同じ書式検証を通したものだけ受け付ける。作業ツリーに未コミットの変更がある場合は更新を中断する
    - **対応する導入形態**: git clone した環境のみワンクリック更新できる (`installationType: 'git'`)。配布アーカイブ (7z) を展開しただけの環境は `canUpdate: false` を返し、リリースページへの導線だけを出す
    - **API**: `GET /api/update` (状況) / `POST /api/update/check` (再チェック) / `POST /api/update/run` (実行) / `GET /api/update/job` (進捗) / `POST /api/update/restart` (更新を伴わない再起動)。機能フラグ `updateNotification` (既定有効) と `config.yml` の `updateChecker` で制御する
    - **Windows サービスとして動かしている場合の対応 (実機で全く動いていなかった)**: winser (nssm) が作るサービスは既定で **LocalSystem・セッション 0** で動くため、git も npm も実行できていなかった。原因は 3 つあり、いずれも `src/util/GitCommand.ts` と `scripts/win-service.js` で手当てした
        - **git が PATH に無い**: Git for Windows を「現在のユーザーのみ」でインストールするとユーザースコープの PATH にしか入らず、サービスからは見えない (`spawn git ENOENT`)。`findGitExecutable()` が `%ProgramFiles%\Git\cmd\git.exe` 等の既定インストール先を探し、サービス登録スクリプトはサービス専用の環境変数 `Path` に node / git / (config.yml に絶対パスで書かれた) ffmpeg・tsreadex のディレクトリを追加する
        - **git の所有者チェックで全コマンドが失敗する**: リポジトリの所有者 (インストールしたユーザー) と実行アカウント (SYSTEM) が違うため Git 2.35.2 以降が `fatal: detected dubious ownership in repository` を返す。`buildGitArgs()` が **コマンド単位で `-c safe.directory=<repo>`** を渡す (設定ファイルを書き換えないので実行アカウントを変えても副作用が残らない)。登録スクリプトは `git config --system --add safe.directory` も入れる
        - **`npm.cmd` が起動できない**: Node 20 以降は `shell: false` で `.cmd` を spawn できない (EINVAL、CVE-2024-27980 の対策)。コメントには「shell 経由で起動する必要がある」と書かれていたのに `shell: false` のままだったため、`npm run all-install` が必ず失敗していた。`resolveNpmCommand()` が Windows のみ `shell: true` を返す (渡す引数は固定文字列だけなのでシェル解釈の余地は無い)
        - **更新後にサービスが起き上がらない**: node-windows の wrapper は子プロセスが終了すると自動で起動し直すため (`abortOnError: false`)、更新の `process.exit(0)` でそのまま新しいコードに入れ替わる。`UpdateManageModel` 側でも保険としてプロセスから切り離した `cmd.exe` に遅延させた `sc start` を投げる (既に起動していれば何もしない)
        - **サービス管理の判定を明示できるようにした**: Windows サービスの自動判定は「win32 かつ対話コンソールなし」というヒューリスティックで、`npm start > log.txt` のようなリダイレクト起動でも真になる。登録スクリプトが node-windows の `env` としてサービスの環境変数へ `EPGSTATION_SERVICE_MANAGER=windows-service` / `EPGSTATION_WIN_SERVICE_NAME=<サービス名>` を書き込み、`detectSupervisor()` はこれを自動判定より優先する
        - **サービスラッパを winser (nssm) から node-windows へ移行した**: `winser` は 2016 年で更新が止まり同梱の nssm も 2014 年版で、グローバルインストール (`npm install winser -g`) が前提だった。`node-windows` (winsw + wrapper 構成) は **グローバルインストール + `npm link node-windows`** で使う (実環境ではローカル依存として入れたものでは動かないため、依存には含めない。link し忘れても動くよう `npm root -g` からの読み込みにフォールバックする)。**環境変数・作業ディレクトリ・実行アカウント・再起動ポリシーを登録時に宣言的に指定できる**。サービス名は表示名 `EPGStation` を node-windows が正規化した `epgstation` で winser 時代と同じなので `net start epgstation` はそのまま使える
        - **サービスの実体 (winsw の exe / 設定) はリポジトリ直下の `daemon/` に置く**。node-windows は既定で「サービスとして起動するスクリプトのディレクトリ + `/daemon`」へ置くため、script が `dist/index.js` だと `dist/daemon/` になる。すると **ワンクリック更新の `npm run compile` (= `clean` + `tsc`) が実行中のサービス本体を消そうとして `EPERM` で失敗する**。`svc.directory(root)` で `dist` の外へ出した。あわせて `npm run clean` を `scripts/clean-dist.js` に置き換え、`dist` ディレクトリ自体は残して中身だけ消す・消せないものは警告にとどめる形にした (ウイルス対策ソフトがファイルを掴んでいる場合にも効く)
        - **`npm run install-win-service` の中身を差し替えた**: `winser -i -a` 直呼びから `node scripts/win-service.js install` に変更した。登録状況・実行アカウント・サービスから見える node / git / PATH を表示する `npm run status-win-service` も追加した。**winser で登録済みの環境は先に `winser -r -x` で解除する必要がある** (サービス名が同じため衝突する。`sc.exe qc` の出力から nssm 由来かを判定して案内する)。手順は `doc/windows-setup.md` を参照 **サービスの表示名は `--name` で変えられる** (1 台で複数動かす場合向け。`uninstall` / `status` にも同じ `--name` を渡す)
        - **既定でログオン中のユーザーアカウントとしてサービスを動かす** (KonomiTV の Windows サービス化と同じ方式)。登録時にユーザー名 (既定はログオン中のユーザー) とパスワードを対話で聞き、`node-windows` の `logOnAs` に渡す。パスワードは伏せ字で入力し、`mungeCredentialsAfterInstall` により登録後は winsw の設定ファイルから削除される。「サービスとしてログオン」権限は `allowServiceLogon` で自動付与する。**LocalSystem を避ける理由**は、録画先のネットワーク共有 (UNC パス) やユーザー環境に置いた設定・実行ファイルへ手が届かず、git もリポジトリの所有者と一致しないため。Microsoft アカウントでパスワードを持たない場合はローカルアカウントへの切り替えを案内し、`--system` を付けたときだけ従来どおり LocalSystem で登録する

- **Web UI / API にログイン認証を追加した (既定は無効)**
    - **背景**: EPGStation 自体は無認証で、リバースプロキシ側で認証する前提だった。設定を画面から書き換えられるようにするにあたり、まず認証の土台を用意した
    - **有効化**: **既定で有効** (`auth.enabled` 未指定 = 有効の opt-out)。初回アクセス時に管理ユーザーの作成画面が出る (ユーザーが 0 人のときだけ `POST /api/auth/setup` が通る)。リバースプロキシ側で認証している等で不要なら `auth.enabled: false` を書く
    - **匿名利用 (`auth.allowAnonymous`, 既定 有効)**: **未ログインでも一般ユーザーと同じ操作**ができ、システム管理者向けの API (`/settings` `/auth/users` `/update` `/logs`) だけがログインを要求する。家庭内 LAN 想定の既定値で、**認証導入前と同じ感覚で使えるまま設定だけが保護される** (アップグレードで日常操作がログイン待ちになるのを避ける狙いもある)。インターネットに公開する場合は `false` にすること。socket.io も同様に通す。クライアントは未ログインでも通常画面を出し、管理者向け操作で 401 になったときだけ `?login=1` を付けてログイン画面へ切り替える (単純な再読み込みだと匿名のまま同じ画面に戻り堂々巡りになるため)。設定画面にログイン状態とログイン / ログアウトの導線を追加した
    - **外部プレイヤー・IPTV 対応 (認証を既定 ON にするための必須対応)**: 動画配信 URL は `/api` 配下にあるため、認証を必須にすると **VLC / Infuse などの外部プレイヤーと IPTV クライアントが Cookie を送れず 401 になる**。そこで `/videos` `/streams` `/iptv` `/recorded` 配下に限り、クエリの `?token=` でも認証できるようにした (`isMediaApiPath`)。トークンは `GET /api/auth/media-token` が発行し、**セッションとは別の署名鍵**を使うので取り違えられない。既定の有効期間は 365 日で、パスワード変更・ユーザー削除で失効する。Web UI は起動時に取得して URL 組み立て時に自動付与する (`client/src/util/MediaToken.ts`)
    - **パスワード**: 依存を増やさず Node 標準の `scrypt` でソルト付きハッシュにする (`src/model/auth/PasswordHash.ts`)。保存形式は `scrypt$N$r$p$salt$hash` と自己記述的にし、将来パラメータを変えても既存ハッシュを読める。照合は `timingSafeEqual`
    - **セッション**: サーバー側にセッションストアを持たない HMAC 署名付きトークン (`src/model/auth/SessionToken.ts`) を **HttpOnly / SameSite=Lax の Cookie** に入れる。再起動でログアウトさせず、`<video>` や `<img>` からのリクエストにも自動で付くのでサムネイル・配信も保護できる。署名鍵は `data/key/secret.key` から用途別に導出する (`ISecretCrypto.getSigningKey()`)
    - **失効**: `user.tokenVersion` をトークンに埋め、パスワード変更で加算することで発行済みセッションを一括無効化する。ユーザー削除も同様に即時失効する
    - **保護範囲**: API・`/thumbnail`・`/streamfiles` は未認証で 401。クライアントの静的ファイルだけは素通しする (ログイン画面自体を出せなくなるため)。素通しする API は `/api/auth/*` と `/api/version` のみ (`src/model/auth/AuthGuard.ts`)。socket.io も handshake の Cookie を検証する
    - **クライアント**: 未ログイン時は `main.ts` がログイン画面だけを mount し、config / channels の取得 (認証必須) を走らせない。セッション切れ (401) は `RepositoryModel` の共通インターセプタが検知して画面を読み込み直す。ユーザーの追加・削除・パスワード変更はサーバー設定の「アカウント」タブから行える
    - DB は `user` テーブルを追加 (sqlite / mysql 両マイグレーションあり)

- **放送時刻未定・番組延長で開始が遅れた場合の録画開始待ちを延ばし、設定可能にした**
    - **前提 (調査結果)**: programId 予約は `mirakurun.getProgramStream()` を使い、Mirakurun は `eventId` + `parseEIT` で TSFilter を作る。TSFilter は **EIT[p/f] actual (`table_id` 0x4E, `section_number` 0 = present)** を監視し、対象の `event_id` が現在番組になるまでデータを流さず、別の `event_id` が present になったら閉じる。つまり**開始・終了ともイベント単位で追従する ARIB 準拠の仕組みが Mirakurun 側にある**。EPGStation は `stream.finished` で録画を終えるため、programId 予約では `reserve.endAt` を録画停止に使っていない
    - **問題**: EPGStation はストリーム開始後 5 秒データが来ないと失敗扱いにし、リトライは「5 秒 × 3 回 → 60 秒 × 27 回」の**共通枠**だった。前番組が放送時刻未定で延長している間は Mirakurun が正常にデータを流さないだけなのに、**約 27 分で諦めてしまう**。野球中継の延長では足りない
    - **失敗理由を 2 つに分けた** (`src/model/operator/recording/RecordingRetryPolicy.ts`):
        - `waitingForEvent` (最初のデータが来ない = まだ番組が始まっていない) → **既定 3 時間**まで 60 秒間隔で待ち続ける
        - `error` (チューナーが開けない・ソケット断など) → 従来どおり回数で見切る (5 秒 × 3 回 → 60 秒 × 27 回)
          分けたことで、**延長待ちがチューナー異常用の再試行回数を食い潰さない**
    - **設定で外出し**: `config.yml` の `recording` (`startWaitLimitMs` / `startWaitIntervalMs` / `firstDataTimeoutMs` / `errorFastRetryCount` / `errorFastRetryIntervalMs` / `errorRetryCount` / `errorRetryIntervalMs`)。サーバー設定 > 設定ファイルタブの「録画開始のリトライ」からも編集できる。`RecorderModel` は予約ごとに生成され都度 config を読むため**再起動不要**。`startWaitLimitMs: 0` で従来相当の挙動に戻せる
    - **あわせて判明した既存不具合 (修正済み)**: 放送時刻未定の番組**自体を予約**した場合、`endAt = startAt + 1ms` のため `setTimer()` の `now >= reserve.endAt` が成立し、**タイマーを張らずに録画されなかった**。`resolveEndAt` の導入 (暫定 3 時間) で解消済み

- **Issue #13 の再修正: 前番組追従中の録画取りこぼしと programId の開始遅延を解消した**
    - **症状**: 録画準備の再試行待ち中に予約が EIT[p/f] 追従で更新されると、キャンセルが `CANCEL_EVENT` を待ったまま固まり、60 秒後に `isStopPrepRec` が残って録画を開始しないことがあった。また programId 予約は最初のデータを 5 秒で捨て、次の試行まで 60 秒待つため、正常な番組でも先頭を取り逃していた
    - **対処**: `RecorderModel` が再試行 timer を保持してキャンセル時に破棄し、再試行待ちと非同期準備中を分離した。再スケジュール時は stop 状態・エラー回数・待機起点を初期化する。準備チェーンを世代管理し、キャンセルや再スケジュール後に古いチェーンが再試行・失敗通知・エラー回数更新を行わないよう無効化する。programId 予約は Mirakurun の `TSFilter(eventId)` が対象 event_id まで出力を止める仕様に合わせ、ストリームを予約終了時刻または開始待ち上限まで保持する。時刻指定予約を含むすべての予約で `close` / `end` / `error` を検知し、待機中のストリーム断を既存の再試行へ回す
    - **併修**: Mirakurun の 10 進桁連結による program id から event_id を `% 100000` で取り出すよう修正し、DB 上で番組情報が一時的に消えた場合も「後で再試行」する経路へ戻した

- **設定ファイルが無い場合に自動生成するようにした (ログ設定・enc.js)**
    - **これまでの状態**: `config.yml` は `Configuration.ensureConfigFile()` がテンプレートから自動生成していたが、**ログ設定 (`operatorLogConfig.yml` / `serviceLogConfig.yml` / `epgUpdaterLogConfig.yml`) は自動生成されず、無いと `process.exit(1)` で起動できなかった** (`log file is not found`)。手順書の `cp` を 1 つ忘れただけで起動しない、非対称な状態だった
    - **ログ設定の自動生成**: `LoggerModel` が `<name>.yml` を探し、無ければ同梱の `<name>.sample.yml` からコピーする。Operator / Service / EPGUpdater が同時に起動しても壊れないよう、`config.yml` と同じく排他作成 (`COPYFILE_EXCL`) を使い `EEXIST` は正常として扱う
    - **sample も無い場合は落とさない**: 従来は `process.exit(1)` だったが、**コンソール出力にフォールバックして起動を続ける**ようにした (ログ設定が無いだけで EPGStation 全体が起動できないのは割に合わない)。YAML の構文エラーは従来どおり終了させる (書き間違いは気づけたほうがよい)
    - **enc.js も自動生成**: 自動生成した `config.yml` の既定のエンコード設定が `config/enc.js` を参照しているため、これも `enc.js.template` から用意する。無くても起動はできる (エンコード実行時に失敗する) ので、生成に失敗しても警告に留める
    - **ログ出力先ディレクトリ**: log4js の file appender が自動で作るため追加対応は不要 (実機で確認済み)
    - セットアップ手順書の設定ファイル作成は「省略可能」と明記した

- **config.yml を画面から編集できるようにした (DB オーバーレイ方式)**
    - **yml へは書き戻さない**: 書き戻すとコメントや書式が失われ、さらに `Configuration` が `fs.watchFile` で監視しているため書き込みがリロードを誘発する。代わりに **GUI で変更した値だけを DB (`app_setting` の `config` キー) に持ち、読み込み時に「config.yml → DB の差分」の順で重ねて実効値を作る**。手編集派の config.yml はそのまま残り、GUI 派は画面だけで完結できる
    - **マージ規則** (`src/model/config/ConfigOverlay.ts`): オブジェクトはキー単位で再帰マージ、**配列は丸ごと置き換え** (録画ディレクトリやエンコード設定は「一覧そのもの」を編集するため)。値を `null` にすると差分が消えて config.yml の値に戻る
    - **DB 接続設定は編集させない**: `dbtype` / `mysql` / `sqlite` / `postgres` はオーバーレイ対象外。**オーバーレイ自体を DB から読むため、誤った接続設定を保存すると次回起動時に値を読み出せず復旧できなくなる** (自己参照の詰み)。認証設定 (`auth`) も画面へ入る手段そのものなので config.yml 専用にしている
    - **適用タイミング**: 多くのモデルはコンストラクタで config を読むため、Operator / Service / EPGUpdater の**各プロセスで DB 接続直後・モデル構築前**に `ConfigOverlayLoader` が差分を適用する。設定変更時は既存の設定変更 IPC (`appSetting.notifyChanged`) を受けて再読み込みする
    - **再起動要否をキーごとに判定**: 起動時にしか読まれない項目 (`port` / `recorded` / `thumbnail` など) は `requiresRestart: true` として定義し、**「実際に config.yml と値が変わったキー」だけ**を対象に再起動案内を出す (同じ値を送り直しても案内は出ない)
    - **API / UI**: `GET /api/settings/config` が「実効値 / config.yml の値 / 差分 / 編集可能キーと再起動要否」を返す。保存は既存の `PUT /api/settings/system` の `config` キーで行い、変更履歴・ロールバックの仕組みにそのまま乗る。サーバー設定画面に「設定ファイル」タブを追加し、項目名での検索、画面で変更した項目のバッジ表示、「config.yml の値に戻す」ボタン、録画ディレクトリとエンコード設定の一覧編集に対応した
    - **配信プロファイル**: `stream` も画面から編集できる。スコープ (ライブ / 録画済み TS / 録画済みエンコード済み) とコンテナを選んで一覧を編集し、**新形式 (`stream.profiles`) と旧形式 (`stream.live.ts.<container>` 等) の両方**に対応する。新形式では id・コンテナ・無変換フラグ・映像/音声パラメータも指定でき、cmd を省略すると自動生成される。`StreamProfileManageModel` は呼び出しのたびに config を読むため**再起動不要**
    - **外部コマンド実行**: `recordingStartCommand` などの 9 個も編集できる。`ExternalCommandManageModel` はコンストラクタで config を読むため**要再起動**として扱う
    - **一覧項目は差分になるときだけ保存する**: 録画ディレクトリ・エンコード設定・配信プロファイルは実効値を読み込んで編集するため、そのまま保存すると触っていなくても差分として固定され、以後 config.yml 側の変更が反映されなくなる。**config.yml と値が違うときだけ**差分へ入れる
    - **未対応**: DB 接続設定と認証設定のみ (上記の理由により意図的に対象外)

- **EIT[p/f] を視聴画面・番組表へ即時反映するようにした (+ 放送時間未定の番組の扱いを修正)**
    - **背景**: 現在放送中/次の番組 (EIT[p/f]) は 10 秒周期の短サイクルで DB へ保存されているが、クライアントへの通知は `epgUpdateIntervalTime` (既定 10 分) の長サイクルでしか飛んでいなかった。そのため延長・繰り上げが起きても視聴中の番組情報や番組表が最大 10 分古いままだった
    - **専用の通知イベント**: 全体更新 (`updateStatus`) とは別に socket.io の `updateOnAirProgram` を追加し、**更新があった放送局 id を添えて**配る。10 秒周期で飛びうるため、視聴画面は「自分が見ている局のときだけ」番組情報を取り直す。経路は EPGUpdater (子) → Operator → IPC → Service → socket.io
    - **対象の絞り込み**: `detectOnAirChannelIds` (`src/model/epgUpdater/OnAirProgramDetector.ts`) が、更新された番組のうち現在放送中か 10 分以内に始まるものだけを抽出する。番組表は現在時刻を表示しているときだけ、スクロール位置を保ったまま 30 秒に 1 回を上限に取り直す
    - **放送時間未定 (ARIB の duration = 0xFFFFFF) の修正**: Mirakurun はこれを `duration: 1` (1ms) で返す。従来は `endAt = startAt + duration` としていたため、**放送開始 1ms 後に「終了済み」となり放送中一覧・視聴画面・番組表から即座に消えていた** (実データでも NHK 総合/Eテレ/BS のニュース枠 6 件で発生を確認)。`src/util/ProgramDuration.ts` を追加し、未定の場合は暫定 3 時間の終了時刻を入れる
    - **番組表のレイアウト崩れ対策**: 暫定 3 時間のままだと次の番組に食い込むため、番組表 API (`ScheduleApiModel`) で**同じ放送局の次の番組の開始時刻まで切り詰める** (`clampUndefinedDuration`)。実データ (NHK Eテレ1福島) で 16:37:31 開始の未定番組が次の 17:00 番組の直前まで正しく詰まり、重なり 0 件を確認済み
    - **表示**: `LiveStreamInfoItem` / `ScheduleProgramItem` に `isDurationUndefined` を追加し、視聴画面の番組情報カードと番組表のダイアログでは終了時刻の代わりに「(終了時刻未定)」と出す (暫定値を本当の終了時刻のように見せない)
    - **予約も EIT[p/f] で即時に追従させる**: 上記の通知はクライアントへの反映だけで、**予約の再スケジュールは `epgUpdateIntervalTime` (既定 10 分) 周期の `updateAll()` 任せ**だった。緊急地震速報や前番組の延長・繰り上げで開始時刻が変わっても予約側の反映が最大 10 分遅れ、録画開始に間に合わないことがある。`EventSetter` が `onAirProgramUpdated` を受けたときに `ReservationManageModel.updateOnAirReserves(channelIds)` を呼び、**その放送局の「現在時刻〜15 分先に重なる programId 予約」だけ**を `update()` で追従させるようにした (時刻指定予約は番組情報を持たないため対象外、スキップ済みの予約も対象外)。対象が数件に限られるので 10 秒周期で呼ばれても負荷は小さく、変更が無ければ `update()` 内の `programUpdateTime` 比較で即 return する。追従の結果は従来どおり `reserveEvent` 経由で `RecorderModel.update()` へ流れ、録画中の終了時刻変更にも反映される。テストは `test/ut/reservation-on-air-follow.test.js`
    - **残っていた遅延は後述の「EPG のリアルタイム同期」で解消した**: `EPGUpdateManageModel.saveProgram()` は「更新イベントの中に 5 分以内に始まる番組がある」ときだけ DB へ書き込む (`needToSave`) 仕様で、`remove` / `redefine` だけが溜まった回は書き込まれず、番組が消えた場合の反映が次の全体更新まで遅れていた。なお 10 秒周期の tick が `updateAll` と直列 (`runExclusiveUpdateTask`) である点は変わらないため、全件更新に時間がかかる環境では**その間だけ** EIT[p/f] の反映が待たされる

- **EIT[p/f] の通知がクライアント画面に反映されていなかったのを直した**
    - **症状**: 本番環境で EIT[p/f] の更新ログが出て socket.io の `updateOnAirProgram` / `updateProgram` もブラウザまで届いているのに、視聴画面の番組情報も番組表も書き換わらなかった (実ブラウザで socket.io フレームと API リクエストを突き合わせて確認。番組情報が切り替わっていたのは番組終了時刻に合わせた再取得タイマーによるもので、EIT[p/f] の通知では 1 度も再取得が走っていなかった)
    - **原因 1 (視聴画面)**: `vue-facing-decorator` はクラスフィールドの初期値を **data 用の一時インスタンス** (`new cons()` した結果) から集めて data にコピーする。このとき Vue インスタンスへ束縛されるのは**メソッドだけ**で、クラスフィールドとして書いたコールバック (`private xxxCallback = ((): void => { ... }).bind(this)`) の `this` は一時インスタンスのままになる。そのためコールバックの中から `this.watchParam` のような**データを直接読むと初期値 (null) しか見えず**、`WatchOnAir` の「視聴中の放送局か」の判定が常に成立せず即 return していた。判定はメソッド (`onUpdateOnAirProgram()` / `onUpdateProgram()`) 側へ移した。**socket.io などのコールバックをクラスフィールドで持つときは、中でメソッドを呼ぶだけにしてデータを直接参照しないこと** (メソッド内であれば `this` は Vue インスタンス)
    - **原因 2 (番組表)**: `Guide.refreshGuide()` が `fetchGuide()` と `createProgramDoms()` は呼ぶのに `renderProgramDoms()` を呼んでいなかった。番組表のセルは Vue のテンプレートではなく**手組みの DOM を `content` へ流し込む**方式のため、これを呼ばないとデータだけ新しくなり画面は古いままになる (`updateVisible()` も `renderProgramDoms()` の末尾で呼ばれるため、可視判定も更新されない)
    - **削除通知が範囲不明で全画面を叩いていたのも直した**: `buildProgramUpdateNotice()` は削除された番組を「放送局・時間帯が分からない」として id だけ載せていたため、削除だけの更新が `{ channelIds: [], startAt: null, endAt: null }` として飛び、受け取った番組表・視聴画面が毎回取り直していた (実測で 10〜20 秒おきに発生していた)。`EPGUpdateManageModel` が **DB から消える前に** `IProgramDB.findIds()` で放送局・時間帯を控え (`getDeletedProgramRanges()`、`PROGRAM_ID_NOTICE_LIMIT` 件まで)、通知の範囲に混ぜるようにした
    - **通知の到達をログで追えるようにした**: Operator 側は `EventSetter` が `send onAirProgramUpdated to client: channels: [...]` / `send programUpdated to client: channels: [...] range: ... programs: N` を、Service 側は `SocketIOManageModel` が `notify updateOnAirProgram: channels: [...] clients: N` / `notify updateProgram: channels: [...] range: ... clients: N` を info で出す。**接続中のクライアント数**も併記するので、「サーバは配ったが画面が動かない」のか「そもそも配っていない」のかを Operator / Service のログだけで切り分けられる (時間帯の整形は `src/util/ProgramTimeLog.ts` の `formatLogTimeRange()`)
    - **併せて直したもの**: 番組表の取り直しの最小間隔を 30 秒 → 10 秒に縮め、**間隔内に来た通知を破棄せず繰り越す** (従来は破棄していたため、次の通知が来るまで古い表示のままになりえた)。視聴画面は `updateOnAirProgram` に加えて **`updateProgram` も購読**し、EIT[p/f] の窓 (現在〜10 分先) の外で確定した延長・繰り上げにも追従する

- **EPG のリアルタイム同期を追加した (災害時の特番割り込み・番組延長を即時に DB へ反映する)**
    - **背景**: Mirakurun / recisdb-proxy の event stream (`/events`) 自体はリアルタイムに届いているのに、DB への反映は「10 秒周期の tick」+「`saveProgram(now + 5 分)` の足切り」を通るため、**5 分より先に始まる番組の変更は `epgUpdateIntervalTime` (既定 10 分) まで反映されなかった**。災害発生時の特別番組への差し替えや、当日夕方以降の編成変更がこれに該当する。周期そのものを縮める案は `updateAll()` が program の全削除 + 全挿入で重いため採らず、**緊急度の高いイベントだけを先行して書き込む経路を別に生やす**方針にした
    - **緊急度の判定 (`src/model/epgUpdater/ProgramUpdatePriority.ts`)**: event stream から受け取ったイベントを `immediate` / `normal` に分類する。判定はキューへ積む時点で行うため **DB 参照を伴わない同期処理だけ**で完結させている (「DB の現在値と時刻が変わったか」は判定できないので、代わりに「近い時間帯の番組の更新か」で拾う)
        - `remove` / `redefine` — 番組の消滅・付け替え (特番割り込みで飛んだ場合を含む)
        - 放送時間未定 (ARIB の `duration = 0xFFFFFF`、Mirakurun では `1`) — 放送時刻に関わらず即時。延長・特番編成の典型
        - `urgentWindowMinutes` (既定 180 分) 以内に始まる、または放送中の番組の更新
        - 予約済みの番組 (`isReservedProgramId`。判定関数を差し込める形にしてあるが、EPGUpdater は別プロセスで予約情報を持たないため現時点では未使用)
    - **先行フラッシュ**: `immediate` を受信すると `EPGUpdateEvent.URGENT_ENQUEUED` が飛び、`EPGUpdater` が `debounceMs` (既定 500ms) 待ってから `saveProgram(0, { urgentOnly: true })` を呼ぶ。event stream は 1 つの編成変更につき複数イベントを連続で送ってくるため、デバウンスで 1 回の DB 更新にまとめる。`minIntervalMs` (既定 500ms) で先行フラッシュ同士の間隔も絞る。実行は既存の `runExclusiveUpdateTask()` に乗せるので `updateAll` とは競合しない
    - **部分フラッシュ**: 従来の `saveProgram()` は「キュー全体を書く or 全部キューへ戻す」の二値だった。`urgentOnly` 指定時は `splitUrgentProgramEvents()` が緊急分だけを取り出し、残りは従来どおり周期反映に回す。**同じ番組に対するイベントの追い越しを防ぐため、`immediate` と判定された番組 id に属するイベントはまとめて取り出す** (後続の update だけ先に書いて、キューに残った古い create が後から書かれ時刻が巻き戻る事故を防ぐ)。この不変条件は `test/ut/program-update-priority.test.js` が固定している
    - **通常の EPG 更新の負荷は変わらない**: 先の日付の番組情報 (`normal`) は従来どおり 10 秒 tick + 5 分ウィンドウ + `epgUpdateIntervalTime` のままで、DB への書き込み回数が増えるのは緊急イベントを受信したときだけ
    - **予約・画面への波及は既存経路をそのまま使う**: 先行フラッシュでも `PROGRAM_UPDATED` / `ON_AIR_PROGRAM_UPDATED` は同じように emit されるため、socket.io の `updateOnAirProgram` と `ReservationManageModel.updateOnAirReserves()` がそのまま動く。ただし `notify()` (予約の全体 `updateAll`) は呼ばない (重いので従来の周期のまま)
    - **予約は番組 id 単位でも追従する**: `updateOnAirReserves()` は「現在時刻〜15 分先」の窓に入る予約しか見ないため、数時間先の番組が延長・繰り上げ・消滅しても反映は `epgUpdateIntervalTime` 周期の `updateAll()` 待ちだった。`saveProgram()` が **変更・削除のあった番組 id** を通知に載せ、`ReservationManageModel.updateReservesByProgramIds()` が `IReserveDB.findProgramIds()` (500 件ずつ分割して `IN` で引く) で一致する予約だけを更新する。放送時刻に関わらず追従できる。除外済み (`isSkip`) の予約は対象外。番組 id が 1000 件 (`PROGRAM_ID_NOTICE_LIMIT`) を超える更新では id を載せず、周期的な全体更新に任せる (件数が多いときは 1 件ずつ追従するより全体更新のほうが安い)
    - **番組表は変更のあった時間帯だけで反応する**: 従来の `updateOnAirProgram` は EIT[p/f] の窓 (現在〜10 分先) しか対象にしておらず、番組表も「現在時刻を表示中のときだけ」取り直していた。新しい socket.io イベント **`updateProgram`** で `{ channelIds, startAt, endAt }` (変更のあった番組の時間帯の全体) を配り、番組表は**表示中の時間帯・放送局と重なるときだけ**取り直す (`Guide.vue` の `isOverlappedWithDisplay()`)。時刻指定で先の時間帯を見ている場合もこちらは反応する。取り直しは 10 秒に 1 回を上限にスクロール位置を保ったまま行う (間隔内の通知は繰り越す)。通知の組み立ては `src/model/epgUpdater/ProgramUpdateNotice.ts` (放送時間未定の番組は暫定の終了時刻で範囲に含める。**削除される番組は DB から消える前に `IProgramDB.findIds()` で放送局・時間帯を控えて通知へ載せる**)
    - **通知の経路**: `EPGUpdateManageModel` (`PROGRAM_RANGE_UPDATED`) → `EPGUpdater` (`process.send`) → `EPGUpdateExecutorManageModel` → `IEPGUpdateEvent.emitProgramUpdated()` → `EventSetter` で 2 つに分岐し、①`IIPCServer.notifyProgramUpdatedClient()` → Service → socket.io `updateProgram` (画面)、②`updateReservesByProgramIds()` (予約) へ流れる。番組 id はクライアントへは送らない (予約追従にしか使わないため)
    - **設定**: 有効・無効は機能フラグ `featureFlags.epgRealtimeSync` (opt-out、未指定なら有効)。チューニングは `config.yml` の `epgRealtime` (`debounceMs` / `minIntervalMs` / `urgentWindowMinutes`)。解決と値の丸めは `src/model/epgUpdater/EPGRealtimeConfig.ts` に集約し、config はホットリロードされるため実行時に毎回読み直す
    - **mirakc は対象外**: mirakc 経路 (`/events` の SSE) は `programQueue` を使わず serviceId 単位で更新するため、この先行フラッシュは発火しない (`saveOnAirServices()` が元々 10 秒ごとに放映中を更新している)
    - **recisdb-proxy を使う場合の注意**: `checkTunerServerType()` は `getServerConfig()` (`/api/config/server`) の成否で mirakurun / mirakc を判定する。互換実装がこのエンドポイントを返さないと mirakc と誤判定して `/events` の SSE を叩き続けるため、`config.yml` の `tunerServerType: mirakurun` で固定すること

    - **DB 反映フローの全体像**:

        ```mermaid
        flowchart TD
            MIRA["Mirakurun / recisdb-proxy<br/>GET /events (chunked JSON)"] -->|program event| ENQ["EPGUpdateManageModel<br/>enqueueProgramEvent()"]
            ENQ --> QUEUE[("programQueue<br/>(メモリ)")]
            ENQ --> CLS{"classifyProgramEvent()<br/>緊急度判定"}

            CLS -->|"immediate<br/>(remove / redefine /<br/>放送時間未定 /<br/>urgentWindow 以内)"| URGENT["URGENT_ENQUEUED"]
            CLS -->|normal| WAIT["周期反映に任せる"]

            URGENT --> DEB["EPGUpdater<br/>debounceMs (既定 500ms) 待機<br/>+ minIntervalMs で間隔制限"]
            DEB --> LOCK

            TICK["setInterval 10 秒"] --> LOCK["runExclusiveUpdateTask()<br/>EPG 更新系タスクの直列化"]

            LOCK -->|"先行フラッシュ<br/>saveProgram(0, urgentOnly)"| SPLIT["splitUrgentProgramEvents()<br/>緊急分だけ取り出す<br/>(同一 programId はまとめて)"]
            LOCK -->|"通常 tick<br/>saveProgram(now + 5 分)"| THRESH{"5 分以内に始まる<br/>番組の更新がある?"}
            LOCK -->|"epgUpdateIntervalTime 経過 /<br/>event stream 断"| ALL["updateAll()<br/>全件取得 → 全削除 + 全挿入"]

            SPLIT --> UPD
            THRESH -->|Yes| UPD["ProgramDB.update()<br/>insert / update / delete"]
            THRESH -->|No| REQ["キューへ戻す"]
            REQ --> QUEUE
            SPLIT -.->|"残り (normal)"| QUEUE
            QUEUE -.->|取り出し| SPLIT
            QUEUE -.->|取り出し| THRESH

            ALL --> DB[("program テーブル")]
            UPD --> DB
            UPD --> DETECT["detectOnAirPrograms()<br/>EIT[p/f] 相当の抽出"]
            UPD --> NOTICE["buildProgramUpdateNotice()<br/>変更のあった番組 id /<br/>放送局 / 時間帯"]
            DETECT --> EV1["PROGRAM_UPDATED<br/>(programIds)"]
            DETECT --> EV2["ON_AIR_PROGRAM_UPDATED<br/>(channelIds)"]
            NOTICE --> EV3["PROGRAM_RANGE_UPDATED<br/>(programIds / channelIds /<br/>startAt / endAt)"]

            EV2 --> IPC["EPGUpdater (子) → Operator<br/>process.send"]
            EV3 --> IPC
            IPC --> RES["ReservationManageModel<br/>updateOnAirReserves()<br/>= 放送中〜15 分先の予約"]
            IPC --> RES2["ReservationManageModel<br/>updateReservesByProgramIds()<br/>= 番組 id 一致の予約<br/>(放送時刻に関わらず)"]
            IPC --> SIO["Service → socket.io<br/>updateOnAirProgram<br/>= 視聴画面 / 放映中一覧"]
            IPC --> SIO2["Service → socket.io<br/>updateProgram<br/>= 番組表 (表示中の<br/>時間帯と重なる場合のみ)"]
        ```

- **EPG 追従 (EIT[p/f]) の経過を info ログに出し、予約画面にも状態を表示するようにした**
    - **背景**: 番組の延長・繰り上げが起きたとき、何がどう動いたのかがログから追えなかった (`update program db done` のような件数だけ)。時刻がずれた録画を後から検証できるよう、**変更前 → 変更後の時刻を併記**して残す
    - **EIT[p/f] の受信ログ**: `EPGUpdateManageModel.saveProgram()` が、更新された番組のうち現在放送中 (present) / 直後に始まる (following) ものを `detectOnAirPrograms()` で抽出し、**DB 更新前に旧値を引いてから** 1 行ずつ info で出す。内容は `EIT[p/f] present: channel: <局名> (<channelId>) programId: ... eventId: ... name: ... start: <旧> -> <新> (+Ns) end: <旧> -> <新> duration: ...`。放送時間未定になった / 確定したときは `end time became pending` / `end time has been fixed` を末尾に添える。全件更新直後などで対象が 30 件 (`ON_AIR_LOG_LIMIT`) を超える場合は件数だけに落とす
    - **予約の再スケジュールログ**: `ReservationManageModel.update()` が予約時刻の変化を `reschedule reservation: <id> ... start: <旧> -> <新> end: <旧> -> <新>` で出す。`RecorderModel.update()` も `reschedule recording:` を出し、そのとき録画中 / 準備中 / 待機中のどれだったかを添える
    - **開始待ちのログ**: 前番組の延長で EIT[p/f] がまだ present にならない間に出る `waiting for the program to start` に、予定開始・終了時刻を追加した
    - **整形の共通化**: 時刻と番組長の表記は `src/util/ProgramTimeLog.ts` (`formatTimeChange` / `formatLogDuration` / `formatDurationUndefinedChange`) に集約している
    - **画面表示**: `reserve` テーブルに `isTimeUndefined` (放送終了時刻が未定) と `isFollowingSchedule` (前番組の延長などで開始待ち) を追加し、`ReserveItem` で配る。予約一覧 (カード / テーブル) とダッシュボードで、終了時刻を赤字にし「終了時刻未定」「前番組延長のため追従中」のチップを出す (`client/src/components/reserves/ReserveScheduleStatus.vue`)
    - **状態の更新経路**: `RecorderModel` が開始待ちに入った時点で `IReserveDB.updateFollowingSchedule()` を呼び、`IReserveEvent` 経由で `notifyClient()` が飛ぶため画面はすぐ追随する。録画開始・キャンセル・待機打ち切りで解除する

- **SSO (Google / GitHub) ログインと権限管理を追加した**
    - **サインアップの流れ**: **最初にサインアップした人が自動でシステム管理者 (`admin`)** になり、以降にサインアップした人は一般権限 (`user`) になる。管理者は「アカウント」タブから他の人へ随時管理者権限を付与・剥奪できる。管理者が 0 人になる降格・削除は拒否する
    - **OAuth 2.0 認可コードフロー**: `GET /api/auth/oauth/{provider}` で認可画面へ 302、`GET /api/auth/oauth/{provider}/callback` でコードをトークンに交換してログインする。依存ライブラリは足さず、URL 組み立てと state の署名だけ自前で持つ (`src/model/auth/OAuthProviders.ts`)、通信は `fetch`
    - **CSRF 対策**: state は HMAC 署名 + 有効期限 10 分 + **発行時のプロバイダを埋め込んで**検証する (別プロバイダのコールバックへ持ち込めない)。署名鍵は `data/key/secret.key` からセッションとは別用途として導出する
    - **プロバイダ差の吸収**: Google は OpenID Connect の `sub`/`email`/`name`、GitHub は `id`/`login`/`email`。GitHub はメール非公開設定だとプロフィールに載らないため `/user/emails` の primary を追加取得する。メールが取れなくてもログインは可能 (識別子はあくまでプロバイダ側のユーザー ID)
    - **設定場所**: クライアント ID / シークレットは**ログイン前に必要**なので `config.yml` の `auth.providers.google` / `auth.providers.github` に置く (DB は認証後でないと読めないため)。コールバック URL は `X-Forwarded-Proto`/`X-Forwarded-Host` を見てアクセス元から自動生成し、合わない構成では `redirectUri` で明示できる
    - **サインアップの開放/制限**: `auth.allowSignUp` (既定 true) で 2 人目以降のサインアップを止められる。インターネットに公開している場合は false にして管理者が招待する運用を推奨。**1 人目だけは許可する** (誰も居ないと管理者を作れないため)
    - **権限の反映**: 権限はトークンに載せるが、検証時に DB の現在値で上書きする。付与・剥奪が**再ログインなしで最大 30 秒 (権限キャッシュの保持時間) で反映**される
    - **管理者限定 API**: `/api/settings`・`/api/auth/users`・`/api/update`・`/api/logs` は一般ユーザーには 403 を返す (`isAdminApiPath`)。画面側もサーバー設定への導線を隠し、URL 直打ちでも弾く
    - **パスワードと SSO の併存**: SSO だけで作られたユーザーは `passwordHash` が空でパスワードログインできない。既存のパスワードユーザーはそのまま使える。DB は `user.role` 列と `user_identity` テーブルを追加 (sqlite / mysql 両マイグレーションあり。**移行時、既存ユーザーは管理者に引き上げる**)

- **ログレベルを GUI から変更できるようにした**
    - **yml と DB のどちらを正にするか**: 既存の `app_setting` テーブル (JSON Schema 検証・変更履歴・ロールバック・秘密情報の暗号化・ホットリロード通知が実装済み) に相乗りする方式にした。**ログ設定ファイル (`config/*LogConfig.yml`) がベースで、DB の値はその上に被せる差分**として扱う。yml へ書き戻さないのでコメントや書式が壊れず、二重管理にもならない
    - **設定キー**: `logging.levels.{system,access,stream,encode}`。未指定のカテゴリはファイルの設定をそのまま使う。値は log4js のレベル (`trace`〜`fatal` と `off`)
    - **反映は再起動不要**: log4js のロガーは `level` を代入するだけで切り替わるため、`LogLevelApplier` が該当カテゴリだけを書き換える。Operator / Service / EPGUpdater の 3 プロセスすべてが起動時に適用し、Service は自身の API 経由の変更を即時反映、Operator は既存の設定変更 IPC (`appSetting.notifyChanged`) を受けて再適用する
    - **壊れた設定でログを止めない**: 未知のカテゴリ・不正なレベルは黙って捨て、DB が読めない場合は何もしない (ファイル設定のまま動作を継続する)
    - UI はサーバー設定の「基本」タブに追加した

- **reasoning 系モデルで LLM の応答が空になる問題に、上限の自動引き上げで対処した**
    - **症状**: `llm title extraction failed: llm response has no content (finish_reason: length, completion_tokens: 2000)`。思考 (reasoning) にトークンを使い切り、本文 (`content`) を 1 文字も出さないまま `max_tokens` で打ち切られる。以前 `maxTokens` の既定を 200 → 2000 に上げたが、モデル・入力によっては 2000 でも足りない
    - **固定値を上げ続けない**: 思考量はモデルと入力で大きく振れるため、既定値を上げるだけでは追いつかない。`finish_reason: 'length'` かつ本文が空のときだけ **上限を 4 倍にして 1 度だけやり直し、成功した値をプロセス内で覚える** ようにした (`LlmTitleExtractor`)。2 本目以降のタイトルは最初から引き上げ後の上限で問い合わせるので、往復が無駄になるのは最初の 1 回だけ。引き上げの天井は `seriesLlm.maxTokensLimit` (既定 16000)
    - **思考を切れるモデルでは切る**: リクエストに `reasoning: { enabled: false }` を付ける。OpenRouter 等はこれを解釈して思考を止め、解釈しないサーバーは未知のキーとして無視するため、ローカル LLM (Ollama / llama.cpp) でも害はない
    - **思考欄に答えを書くモデルへの対応**: `message.content` が空でも `message.reasoning` に JSON があればそこから拾う (本文を出さず思考欄にだけ答えを書くモデルが実在する)。抽出結果は従来どおり作品辞書で引き直して検証するため、ここを緩めてもハルシネーションは通らない
    - テストは `test/itb/llm-title-extractor.test.js` (ローカル HTTP スタブサーバで LLM API を模擬) に追加した

- **LLM が誤学習したエイリアス辞書を設定画面から修正できるようにした**
    - **背景**: `SeriesResolver` は LLM が抽出した番組名が作品辞書と完全一致したとき「正規化タイトル → シリーズ」を `series_alias` へ自動学習する。この規則は以後 LLM も作品辞書も引かずに確度 1.0 で確定させるため、**誤学習が 1 件あると以降の録画が延々と間違ったシリーズへ吸われる**。従来の設定画面では削除しかできず、正しいシリーズへ付け替える導線が無かった
    - **API**: `PUT /api/series/aliases/{aliasId}` (1 件の付け替え) と `POST /api/series/aliases/bulk` (一括の付け替え / 削除) を追加した。付け替え先は `seriesId` 優先で、`seriesTitle` を渡した場合は正規化タイトルが一致する既存シリーズを再利用し、無ければ新規作成する
    - **付け替えは手動修正扱いになる**: 更新した辞書は `source` を `'manual'` にするため、以後の LLM 自動学習で上書きされない (`SeriesResolver` の学習は既存エイリアスを上書きしない実装のため、これで固定される)
    - **正規化タイトルは変更しない**: `normalizedTitle` は辞書の引き当てキーそのものなので、付け替え API では変更させない (別の表記を足したい場合は手動マッピングから新規学習させる)
    - **UI (サーバー設定 > シリーズ管理タブ)**: エイリアス表を編集可能にした。行ごとのシリーズ選択はサーバ検索付きオートコンプリート (300ms デバウンス)、チェックボックスで複数選択して「まとめて付け替える先」を適用・「選択を削除対象にする」ができる。編集はバッファに溜めて「辞書の変更を保存」で一括送信し、変更した行は学習元バッジがその場で「手動」に変わる。学習元フィルタに加えてキーワード絞り込みも追加した
    - **一括保存の挙動**: 1 件失敗しても残りは反映し、失敗分は `failed[]` に理由付きで返す (上限 500 件)
    - **既存の録画は付け替わらない**: 辞書の修正は以後の判定に効くもので、すでに誤ったシリーズへ紐づいた録画はそのまま残る。溜まった分はシリーズ一覧の複数選択マージで正しいシリーズへ寄せる

- **録画が 0 件のシリーズ (自動生成の抜け殻) を画面から削除できるようにした**
    - **背景**: マージで統合元が消える一方で、分割のやり直し・録画の削除・バックフィルのドライラン後の付け替えなどで、**録画が 1 件も紐づいていないシリーズ**が残る。これらは一覧・マージ候補・オートコンプリートのノイズになるが、従来は削除手段がなかった (マージは寄せ先が必要だった)
    - **API**: `GET /api/series/empty` (録画 0 件のシリーズ一覧。エイリアス件数・エピソード数・出所付き) と `DELETE /api/series/empty` (body: `DeleteEmptySeriesOption { seriesIds? }`、省略時は全件削除) を追加した。他の series 系と同じく `featureFlags.seriesLibrary` が無効なら 404
    - **誤削除防止**: 削除は `SeriesDB.deleteSeriesByIds()` のトランザクション内で行い、**実行直前に `recorded_series_link` を再確認して録画が紐づいたシリーズを対象外にする** (一覧取得から削除までの間に録画が完了しても消さない)。API 層でも `seriesIds` に録画ありのシリーズが混ざっていたら `SeriesIsNotEmpty` (400) で**一件も削除せず**に弾く
    - **連鎖削除**: シリーズ本体に加えて `series_episode` / `series_alias` / `series_reservation_hint` を削除する。**録画ファイルは一切削除しない** (そもそも録画が紐づいていないシリーズが対象)。消えるエイリアス・エピソードの件数は一覧と削除結果に返すので、学習済みの辞書ごと消してしまう場合は削除前に気付ける
    - **UI**: サーバー設定 > シリーズ管理タブの末尾に「録画 0 件のシリーズの掃除」を追加。チェックボックスで選んで削除するか、一括削除する (いずれも確認ダイアログあり)。削除後はエイリアス辞書表も再読み込みする

- **エイリアス辞書の画面から、同期済みマスタ (しょぼいカレンダー / Annict / Wikidata) を横断検索してシリーズを作れるようにした**
    - **背景**: エイリアスの付け替え先の検索は、これまで **ローカルの `series` テーブルだけ**を見ていた。そのため「まだ 1 件も録画が無い作品」や「録画タイトルが崩れていて辞書で引けなかった作品」は候補に現れず、付け替え先を手で作るしかなかった (しかも手作りのシリーズは外部 ID が空のままになる)
    - **API**: `GET /api/series/dictionary?keyword=&limit=` (作品辞書の横断検索) と `POST /api/series/dictionary` (body: `CreateSeriesFromDictionaryOption { syobocalTid? / annictId? / wikidataQid? }`) を追加した。検索結果にはすでにローカルにあるシリーズの `seriesId` を付けて返すので、画面で「登録済み / 未登録」を区別できる
    - **検索の仕組み**: マッチングで使っている `WorkDictionary` の統合索引をそのまま引く (`search()`)。しょぼいカレンダー + Annict の統合索引を含有一致で引き、Wikidata 単独の番組は厳密キー索引から引く。同一作品は外部 ID の組で重複を落とし、照合キーが短い (= キーワードに近い) 順に返す
    - **作成時の重複防止**: クライアントから受け取った ID を信用せず `WorkDictionary.findByIds()` で引き直してから作る。同じ外部 ID のシリーズがあればそれを返し (`created: false`)、外部 ID が空のまま自動生成された同名シリーズがある場合も正規化タイトルで拾って再利用する。辞書に無い ID は `DictionaryWorkIsNotFound` (404)
    - **UI**: サーバー設定 > シリーズ管理タブのエイリアス辞書の下に「作品辞書から探して登録」を追加。作品名で検索し、辞書・クール・話数・外部 ID を見て「シリーズを作成」できる。作成したシリーズは辞書の読み仮名・クール・総話数・外部 ID を持った状態でできるので、欠番検出やメタデータ補完の対象にもなる

- **誤って作られたシリーズの掃除 (複数選択マージ・前方一致候補) と、話数・放送種別の一括編集を画面から行えるようにした**
    - **背景**: 作品辞書で引けなかった録画は録画タイトルからシリーズが作られるため、同じ作品が副題や話数付きで複数のシリーズに分裂することがある。従来のマージ UI は「統合元を 1 件選び、統合先をキーワードで探す」形で、分裂した数件をまとめる用途には手数が多すぎた
    - **シリーズの出所 (`origin`)**: `syobocalTid` / `annictId` / `wikidataQid` を 1 つでも持つシリーズを `dictionary` (辞書起点)、どれも無いものを `local` (録画タイトルから作られた) として `SeriesListItem` / `SeriesDetail` に載せた (`src/model/series/SeriesOrigin.ts`)。誤生成は `local` 側に偏るため、シリーズ一覧に「出所」の絞り込み (`GET /api/series?origin=dictionary|local`) とカード/リスト/表のバッジを追加した
    - **チェックボックスでの複数選択マージ**: シリーズ一覧に選択モード (ツールバーの ☑ ボタン) を追加し、グリッド/リスト/コンパクトのいずれの表示形式でもチェックして複数選択できるようにした。`POST /api/series/merge` は `fromSeriesIds` (配列) を受けるようにし、統合元をまとめて 1 つのシリーズへ寄せる (旧来の `fromSeriesId` 単体指定も引き続き受け付ける)。結果は `movedLinkCount` に加えて `mergedSeriesCount` を返す。統合先が統合元リストに混ざっていても、サーバ側で取り除いてから処理する
    - **統合先の自動セット**: マージダイアログを開くと、選択したシリーズと**その前方一致候補**の中から**辞書起点 (しょぼいカレンダー / Annict / Wikidata) のシリーズを既定の統合先に選ぶ** (同条件なら録画件数が多い方)。辞書起点へ寄せておくと以降の自動判定もそのシリーズへ集まるため。既定が `local` のときは警告を出す。統合先はセレクトボックスで変更でき、候補に無いシリーズはダイアログ内のキーワード検索で追加できる
    - **前方一致でのマージ候補**: `GET /api/series/{seriesId}/merge-candidates` を追加。正規化タイトルの先頭 2 文字で DB を引き、`rankMergeCandidates()` (`src/model/series/SeriesMergeCandidates.ts`) が一致種別 (`exact` 完全一致 → `prefix` 候補が対象で始まる → `contained` 対象が候補で始まる → `partial` 先頭の一部のみ) と共通接頭辞長で並べ替える。先頭 1 文字しか共通しない組は候補から落とす。DB 側は `SeriesDB.findByNormalizedTitlePrefix()` (LIKE のワイルドカードはエスケープ済み)
    - **話数・放送種別の一括編集**: シリーズ詳細に一括編集モード (ツールバーの ✎ ボタン) を追加した。録画を表形式で並べ、行ごとに話数を直接入力できるほか、選択した録画へ「放送日時順に開始話数からの連番を振る」「放送種別 (初回 / 再放送 / **遅れ放送** / 不明) をまとめて設定する」操作ができる。変更した行だけを `POST /api/series/mappings/bulk` へ送る
    - **一括更新 API の挙動**: 既存の割当シリーズを引き継ぎ、**省略した項目は現在値を維持する** (放送種別だけ変えても話数が消えない)。1 件失敗しても残りは反映し、失敗分は `failed[]` に理由付きで返す。手動更新扱いなので `matchMethod: 'manual'` / `manualLock: true` になるが、話数の付け直しでタイトル辞書を汚さないよう**エイリアス学習は既定で行わない** (`learnAlias: true` を明示したときのみ)。1 リクエストの上限は 500 件
    - シリーズ詳細の通常表示にも「遅れ放送」バッジを追加した

- **Annict 公式 API を作品辞書として取り込み、シリーズ照合の精度をさらに引き上げた (+ 既存 Annict 連携の実行時バグ 2 件を修正)**
    - **既存実装のバグ修正 (実 API で確認済み)**: `AnnictProvider` が使っていた `Query.works` は**現行の Annict GraphQL API に存在しない** (`Field 'works' doesn't exist on type 'Query'`)。`get()` と `pushWatchRecord()` が常に失敗しており、Annict のメタデータ取得と視聴記録同期は実質まったく動いていなかった。`searchWorks(annictIds:)` へ修正した。あわせて `Episode.airedAt` も存在しない (要求するとクエリ全体がエラーになる) ため削除し、話数は `number` → `sortNumber` の順に解決して昇順へ並べ替えるようにした。ユニットテストのモックが壊れた API 形状 (`{ works: ... }`) を模していたためテストは通り続けていたので、モックも実 API と同じ `searchWorks` に修正した
    - **作品辞書の一括取り込み**: `AnnictWorkDictionary` (`src/model/metadata/annict/`) が `searchWorks` のページング (1 ページ 500 件 × 約 35 ページ、実測 19 秒) で全 **17,437 作品**を取得し、`annict_work` / `annict_work_alias` へ保存する (sqlite/mysql 両方のマイグレーションあり)。Annict は差分取得の手段を提供していないため常に全件取得となる。既定の自動同期間隔は 7 日 (`metadataDefaults.annict.workSyncIntervalMs` / 設定画面で変更可、0 で停止)
    - **しょぼいカレンダー辞書との補完関係**: Annict は収録作品数が多く (1.7 万件 vs しょぼいカレンダー 8 千件)、英題 (`titleEn`)・ローマ字 (`titleRo`)・かな (`titleKana`) を持ち、さらに **`syobocalTid` を保持している** (実測 6,378 作品、TV 作品では 5,139/7,945)。この `syobocalTid` が 2 つの辞書を結ぶ厳密な結合キーになる
    - **統合辞書 `WorkDictionary` (`src/model/series/`)**: 2 つの辞書を**1 つのメモリ索引にまとめて**引く。片方ずつ引くのではなく統合するのは、含有マッチの「最長の辞書キーを採る」判定を辞書をまたいで正しく効かせるため。`syobocalTid` が一致する Annict 作品は同一エントリへ統合するので、「しょぼいカレンダーの正式タイトル + Annict の英題/ローマ字/かな」がすべて同じ作品の照合キーになる。`SeriesResolver` と `SeriesBackfillManageModel` の参照先を `ISyobocalTitleDictionary` からこの `IWorkDictionary` へ移した (しょぼいカレンダー側クラスは取り込み専用になった)
    - **前方一致マッチを追加**: EPG の文字数制限で末尾が切れた録画タイトル (`SAKAMOTO` → `SAKAMOTO DAYS`、`ギルドの受付嬢ですが、残業は嫌なのでボスをソロ討伐` → `〜しようと思います`) を、録画キーが辞書キーの前方一致になるケースとして拾う (確度 0.9、長さ比 0.6 以上を要求)
    - **末尾の放送枠名を除去**: 括弧で囲まれずタイトル末尾に連結される枠名 (`FRIDAY ANIME NIGHT` `ANiMAZiNG!!!` `スーパーアニメイズムTURBO` `アニメシャワー` `ノイタミナ` 等) を `SeriesNormalizer` で除去するようにした。実データでは `FRIDAY ANIME NIGHT` だけで約 210 件が枠ごとに別シリーズへ分裂していた。あわせてアポストロフィ・プライム記号のバリアント (`’` `‘` `′`) も照合キーから除去する
    - **`Series` への外部 ID 自動補完**: 辞書で確定した作品の `syobocalTid` / `annictId` をシリーズへ書き込む。既存シリーズに片方しか無い場合は解決時に補完する。これにより Annict 視聴記録の同期がタイトル類似度検索 (`AnnictSyncQueueModel.resolveAnnictId`) に頼らず確実に作品を引き当てられる。しょぼいカレンダー未収録の作品は `annictId` をキーにシリーズを寄せる
    - **実データでの検証 (169 シリーズ、`inclusionai/ling-3.0-flash:free`)**: 外部 ID が空の 169 シリーズ (紐づく録画 384 件) を解析したところ、番組名を抽出できたのが 125 件、うち作品辞書に当たったのが 22 件 (妥当性検証を通るのは 18 件、録画 35 件)、既存シリーズへ束ねられたのが 1 件。残り 102 件は「番組名は抽出できたが辞書にも既存シリーズにも束ね先が無い」もの (福島ローカルの情報番組など)、44 件は単発特番として null 判定。なお通過分には作品本編ではなく**番宣・特番**が含まれる (「ガンダム×ZIP!…SP」→「ガンダム」、「佐久間大介のキルアオを100倍楽しむ夜」→「キルアオ」等)。プロンプトでは null を指示しているが完全には従わないため、作品シリーズ配下に番宣が混じりうる点は許容している
    - **実データでの効果**: 録画 16,049 件に対する作品確定率は **89.6% → 92.9% (14,916 件)**。内訳は完全一致 13,128 / 含有一致 1,723 / 前方一致 65、確定元はしょぼいカレンダー 14,775・Annict 単独 141。778 作品へ集約され、うち 677 作品が表記ゆれを吸収して 1 シリーズに統合された。照合は 16,049 件で約 1.3 秒
    - **API / UI**: `GET`/`POST /api/settings/system/annict/works` (`AnnictWorkDictionaryStatus` / `AnnictWorkSyncResult`) を追加し、サーバー設定画面の連携タブに登録作品数・しょぼいカレンダーとの結合済件数の表示、「作品辞書を同期」ボタン、自動同期間隔の入力欄を追加した
    - **未検証事項**: `pushWatchRecord()` (視聴記録の書き込み) は実行すると Annict アカウントに実際の視聴記録が作成されるため、実 API での動作確認は行っていない。修正したのは参照クエリと同じ `works` → `searchWorks` の置換であり、読み取り側は実 API で確認済み

- **シリーズ一覧に並べ替え・クール絞り込み・3 種の表示形式・各種バッジを追加した**
    - **並べ替え**: 更新順 (既定) / あいうえお順 / 放送開始日 / 最終放送日 / 録画件数 / 保存容量。昇順・降順を切り替えられる。あいうえお順は しょぼいカレンダーの `TitleYomi` (無ければ Annict の `titleKana`) を `series.titleKana` へ保持して並べる
    - **クール絞り込み**: Annict の `seasonYear`/`seasonName` を、無ければ しょぼいカレンダーの初回放送年月 (1-3 冬 / 4-6 春 / 7-9 夏 / 10-12 秋) から導出して `series.seasonYear`/`seasonName` に保持し、「2025年春 (12)」形式で選択できるようにした (シリーズにはアニメ以外も含まれるためジャンル名は付けない) (`GET /api/series/seasons`)
    - **放送状態の絞り込み**: 最終録画から 45 日以内なら「放送中」、それ以外を「完結」として扱う
    - **欠番での絞り込み**: 話数の連続性判定 (`SeriesContinuity`) は SQL で表現できないため、この絞り込み指定時のみ全件を取得してから JS 側で絞り込みページングし直す
    - **表示形式 3 種**: グリッド (16:9 カード) / リスト (左サムネイル + 右情報) / コンパクト (画像無しの高密度テーブル)。選択は localStorage に保存する
    - **バッジ**: 放送中 / 未視聴件数 / 欠番数 / 重複数 と、視聴進捗バー・録画件数・保存容量。未視聴数は `watch_history` の `status='watched'` を録画 ID 単位で DISTINCT 集計して差し引く
    - **集計は 1 クエリ**: 録画件数・合計サイズ・初回/最終放送日時・視聴済み件数を LEFT JOIN + GROUP BY でまとめて取得し、一覧で N+1 にしない。総件数は放送状態の絞り込みが無い場合に限り集計を伴わない COUNT で求める (実データ 983 シリーズで約 620ms → 数 ms)
    - **クールの決定は 3 段構え**: (1) 作品辞書 (`seasonSource: 'dictionary'`) → (2) **最古の録画日時からの推測** (`'estimated'`、1-3 冬 / 4-6 春 / 7-9 夏 / 10-12 秋) → (3) **手動設定** (`'manual'`)。実データ 983 シリーズで辞書が 814 件 (82.8%)、残り 169 件を録画から推測して **100% にクールが入る**ことを確認済み。手動設定したクールは自動補完で上書きしない
    - **手動編集**: `PUT /api/series/{seriesId}/metadata` でクール・読み仮名・総話数を設定できる。一覧の各カード/行の鉛筆アイコンからダイアログを開く。推測値の場合は「保存すると手動設定として固定される」旨をダイアログに表示する。年と季節は片方だけでは絞り込みに使えないためセットでのみ受け付ける
    - **自動実行**: クール等は辞書の導入前に作られたシリーズには入っていないため、`SeriesMetadataFiller` が Operator 起動 10 分後 (作品辞書の同期完了後) に一度だけ自動で埋める。`POST /api/series/refresh-metadata` と一覧ツールバーの更新ボタンからも手動実行できる。全項目そろっているシリーズは辞書を引かないため繰り返し実行しても安い
    - クール情報が空のときは一覧に理由と対処を示す案内を表示する (空のドロップダウンだけが出る状態にしない)
    - `SeriesListItem` に `titleKana` / `seasonYear` / `seasonName` / `recordedCount` / `totalFileSize` / `firstAiredAt` / `lastAiredAt` / `unwatchedCount` / `totalEpisodes` / `missingEpisodeCount` / `duplicateEpisodeCount` / `isOnAir` を追加。`GET /api/series` に `sort` / `order` / `seasonYear` / `seasonName` / `status` / `hasMissing` クエリを追加した

- **機能フラグを opt-in (既定 OFF) から opt-out (既定 ON) へ切り替えた**
    - フラグ付きで追加してきた機能が出そろい、既定動作として扱える段階になったため、`resolveFeatureFlags()` / `isFeatureEnabled()` (`src/model/FeatureFlags.ts`) の判定を **`=== true`** から **`!== false`** へ変更した。`featureFlags` 自体を省略した場合も全機能が有効になる
    - **無効化は明示的な `false` でのみ行う**。`featureFlags: {}` は「全部無効」ではなく「全部有効」を意味するようになったので、フラグを絞っていた環境は該当キーに `false` を書く必要がある
    - `config/config.yml.template` / `config-win.yml.template` の `featureFlags` ブロックは既定でコメントアウトした (書かなければ全機能が有効)
    - クライアント側の `isFeatureEnabled()` (`client/src/util/FeatureFlags.ts`) も同じ判定に揃えた。サーバは `resolveFeatureFlags()` で全キーを解決済みの boolean にして配信するため、通常はそのまま読むだけになる (config 未取得時のみ false)
    - Wikidata 辞書 (`metadataDefaults.wikidata.enabled`) も既定 ON にした。API キー不要・無料で、アニメ以外のジャンルを照合できる唯一の辞書のため

- **Wikidata を 3 つ目の作品辞書として統合し、アニメ以外のジャンルを照合できるようにした**
    - **背景**: しょぼいカレンダー・Annict はどちらも**アニメ専門**のため、ドラマ・バラエティ・情報番組・ニュースには束ね先が存在しなかった。実データでは外部 ID の空いた 169 シリーズのうち 102 件が「番組名は抽出できたが束ね先が無い」状態で、その主成分は福島・岩手などのローカル情報番組だった
    - **Wikidata の採用理由 (実測)**: 日本語ラベルを持つテレビ番組が **53,577 件** (原産国=日本 31,698 件)、日本語別名 16,844 件。API キー不要・無料。`ふくしまSHOW` `じゃじゃじゃTV` `イチモニ!` のような**ローカル局の番組まで収録されている**のが決め手。TMDB はバラエティ/ローカルが弱く、TVDB は API が有料化、Gガイド/Yahoo!テレビ/TVer は公開 API 無し。自前の EPG (`program` テーブル) は直近 1 週間のローリングウィンドウなので週次番組が 1 回しか出てこず辞書にならない
    - **既存辞書との重複排除**: Wikidata の **P11648「しょぼいカレンダーのシリーズID」**を取り込み、これを厳密な結合キーにする。索引構築時 (`WorkDictionary.ensureIndex()`) に P11648 が既存エントリの `syobocalTid` と一致した項目は**新しい作品として増やさず、既存エントリへ `wikidataQid` を併記するだけ**にする。投入順は しょぼいカレンダー → Annict → Wikidata なので、アニメの照合品質は現状から劣化しない。実データでの照合キーの重複はわずか 2.3% (1,095 / 48,096) で、残りは純増
    - **照合は厳密キーの完全一致のみ**: 一般番組は「パラダイス」「わっち!!」のような短く一般的なタイトルが多く、アニメ辞書と同じ含有一致を許すと誤爆する (実測で「ゲームパラダイス」→「パラダイス」)。さらに既存の `syobocalLookupKey()` は長音符を落とすため「あそビバ」と「あそビーバー」が同じキーになる。そこで長音符・波ダッシュ・中黒を保持する `strictProgramKey()` を追加し、Wikidata 由来のエントリは**この厳密キーの完全一致でのみ**引く (`strictIndex`)。実データの未マッチ 169 シリーズに対し、緩い照合では 29 件ヒットするが 3 件が誤り、厳密キー + 完全一致では **17 件ヒットで誤り 0**。装飾の除去は `SeriesNormalizer` / LLM 抽出の役目とし、辞書は「正解の集合」に徹する
    - **構成**: `WikidataProgramDictionary` (`src/model/metadata/wikidata/`) が SPARQL エンドポイントから一括取得し、`wikidata_program` / `wikidata_program_alias` の 2 テーブルへ保存する (sqlite / mysql 両マイグレーションあり)。`WorkDictionary` が 3 辞書を 1 つの索引へ統合する構造は既存のまま。同期は Operator 起動 8 分後 + 7 日間隔 (`metadataDefaults.wikidata` で設定、**既定 ON**。API キー不要で費用も発生しないため)
    - **SPARQL の実装上の注意**: `?item wdt:P31/wdt:P279* wd:Q15416` のようなサブクラス再帰は公開エンドポイントでタイムアウトする (実測で 504)。主要クラス (`Q15416` テレビ番組 / `Q5398426` テレビシリーズ / `Q506240` テレビ映画 / `Q1261214` テレビスペシャル) を直接指定して `LIMIT`/`OFFSET` でページングする (1 ページ 5,000 件で約 2.4 秒)。エピソード単位の `Q21191270` は辞書に入れない
    - **`Series` への反映**: `wikidataQid` 列を追加し、Wikidata 単独の番組はこれをキーにシリーズを寄せる。あわせて**これまで一度も書かれていなかった `tmdbId` 列**を Wikidata の P4983 経由で初めて埋められるようになった。`matchMethod` に `'wikidata'` を追加

- **シリーズ照合の LLM フォールバックをシリーズ単位へ拡張し、結果をマッチングルールとして蓄積するようにした**
    - **背景**: LLM フォールバック (`LlmTitleExtractor`, `config.yml` の `seriesLlm`) は録画単位の `SeriesResolver` にしか入っておらず、`SeriesMetadataFiller` は `WorkDictionary.lookup(series.title)` を 1 回引いて外したら諦めていた。実データでは 983 シリーズ中 **169 件 (17%) が `syobocalTid` / `annictId` 両方とも空**で、そのうち 124 件は録画 1 件のみ。シリーズ単位なら呼び出し回数が録画単位より 2 桁少なく、1 件当たれば配下の全録画へ話数逆引き・クール・画像が波及する
    - **シリーズ単位の LLM 照合**: `SeriesMetadataFiller.fill()` に、辞書で引けず外部 ID も空のシリーズだけを LLM へ回すステップを追加した (1 回の実行につき最大 200 件)。抽出結果は必ず作品辞書で引き直すため、LLM の誤生成だけで外部 ID が入ることはない。結果は `SeriesMetadataFillResult.llmAnalyzed` / `llmResolved` として API・シリーズ一覧のスナックバーに出る
    - **マッチングルールの蓄積 (エイリアス辞書への自動学習)**: LLM 経由で確定した「正規化タイトル → シリーズ」の対応を `series_alias` へ書き込む。`SeriesResolver.resolve()` はエイリアス辞書を最優先で引くため、2 回目以降は LLM も作品辞書も引かずに確度 1.0 で確定する。誤った規則を固定しないよう、**LLM の抽出結果が辞書キーと完全一致 (`matchType: 'exact'`) した場合のみ**学習し、手動修正で作られた既存のエイリアスは上書きしない
    - **アニメ以外のジャンルの束ね**: 作品辞書はアニメのみのため、ドラマ・バラエティ・情報番組は検証先が無い。そこで `SeriesResolver` に**既存シリーズを検証先に使う**ステップ (`resolveByLlmGrouping`、作品辞書フォールバックの後・類似度スコアリングの前) を追加した。LLM が抽出した番組名を正規化したキーが既存シリーズの `normalizedTitle` と完全一致したときだけ、確度 0.9・`matchMethod: 'llm'` でリンクし、同時にエイリアスを学習する。LLM のシステムプロンプトも「アニメの作品名」から「全ジャンルのシリーズ名 (毎回変わるゲスト・特集・SP 表記を除去)」へ広げた
    - **DB / 画面**: `series_alias` に `source` 列 (`'manual'` / `'llm'`、既定 `'manual'`) を追加 (sqlite / mysql 両マイグレーションあり)。サーバー設定 > シリーズ管理タブのエイリアス辞書表に学習元バッジ・登録日時・学習元での絞り込み (すべて / LLM 学習 / 手動) を追加し、自動学習された規則を画面から確認・削除できるようにした
    - **OpenRouter 等のホスティング API 対応**: `seriesLlm.minIntervalMs` (リクエスト間隔の下限) と `seriesLlm.maxTokens` (応答の上限トークン数、既定 2000) を追加し、429 応答時は失敗回数ではなく `Retry-After` に従って休止するようにした。フリーモデルは分あたり上限があるため `minIntervalMs: 3500` 程度が必要
    - **プロンプトの修正 (実 API で判明)**: 出力書式を `{"title":"シリーズ名"}` のように例示していたため、**プレースホルダの文字列をそのまま値として返すモデルがあった** (`nvidia/nemotron-3-ultra-550b-a55b:free` が `{"title":"シリーズ名"}` を返す)。書式は文章で説明し、具体形は末尾の入出力例 4 件だけで示す形に変更した。また **OpenRouter のフリーモデルはほぼ reasoning 系**で、本文の前に思考へ 200〜250 トークン使うため、当初の `max_tokens: 200` では `content` が空のまま `finish_reason: 'length'` で切れて必ず失敗する。`maxTokens` を設定可能にしたうえで既定を 2000 に引き上げた (非 reasoning モデルは JSON を出した時点で停止するので実コストは増えない)。失敗時のログには `finish_reason` と応答冒頭を載せ、「プロンプト無視」と「途中切れ」をログだけで切り分けられるようにした
    - **抽出結果の妥当性検証 (実測で判明した誤リンク対策)**: 「抽出結果を作品辞書で引き直す」だけでは、**実在する別作品の名前を返した場合に素通りしてしまう**。169 シリーズの実解析で「あそビバ (福島の情報番組)」→「あそびにいくヨ!」(録画 6 件)、「TUF新春ロードショー」→「THE UNLIMITED -兵部京介-」、「プロフェッショナルランキング★日曜劇場名場面ランキングBEST10」→「プロフェッショナル 仕事の流儀」の 3 件が誤って辞書に当たっていた。`isDerivedFromTitle()` (`SeriesNormalizer`) を追加し、**元タイトルの照合キーが抽出結果の照合キーを含むこと**を要求する。実データでは誤り 3 件を全て阻止し、正しい 18 件を維持、取りこぼしは 1 件 (「アニメ魔入りました!入間くん4 …」→「魔入りました!入間くん 第4シリーズ」、LLM が「第4シリーズ」を補ったため含有にならない) のみ。なお類似度は判別に使えない (誤り 0.36 > 正しい 0.16〜0.17)
    - **バッチ処理と休止の相互作用 (実測で判明)**: レート制限や連続失敗で休止 (`suspendedUntil`) に入ると `extractWorkTitle()` は問い合わせをせず即 null を返す。169 シリーズの一括解析で 24 件目に 429 を踏んだ結果、**残り 145 件が休止時間内に一瞬で「抽出できず」として消化された**。`ILlmTitleExtractor.isSuspended()` を追加し、`SeriesMetadataFiller` は休止を検知したら以降の LLM 呼び出しを止めて次回実行へ回すようにした (永続キャッシュがあるため次回は続きから進む)
    - **モデル選定 (2026-07 時点の実測)**: `inclusionai/ling-3.0-flash:free` が抽出精度と応答速度 (2〜6 秒) ともに良好で推奨。`openai/gpt-oss-20b:free` も正しく動く。`nvidia/nemotron-3-ultra-550b-a55b:free` は書式指示に従わないことがあり非推奨。**推奨モデルを含め OpenRouter のフリーモデルはほぼ reasoning 系**なので、`maxTokens` は既定 (2000) のままにすること
    - **精度メトリクスとの関係**: サーバー設定 > シリーズ管理タブの「精度メトリクス」は**番組表 (EPG) ⇄ シリーズの事前マッピング (`ProgramSeriesApiModel.precompute`) の直近バッチ**の集計であり、録画のシリーズ照合率とは別物。詳細な注意点は下記の「精度メトリクスの読み方」を参照

- **外部サービスのエンドポイント URL を設定画面から差し替え可能にした**
    - Cloudflare Workers などのキャッシュ/プロキシを手前に置いて運用できるようにするため、ハードコードしていた 4 つの外部 URL (しょぼいカレンダー DB API / Annict GraphQL API / fxtwitter JSON API / 共有静的データ URL) を設定値にした
    - 解決は `MetadataEndpointResolver` に一元化し、優先順位は他の設定と同じく **DB (設定画面) > config.yml (`metadataDefaults.endpoints`) > 同梱既定値**。従来の `metadataSharedDataUrl` は引き続き有効で、`endpoints.sharedData` があればそちらが優先される
    - 値は http/https の URL としてのみ受け付け、不正な値 (`file://` や URL として解釈できない文字列) は無視して既定値へフォールバックする
    - 利用側 (`SyobocalProvider` / `SyobocalTitleDictionary` / `AnnictProvider` / `AnnictWorkDictionary` / `SeriesImageModel` / `SharedDataFetcher`) はすべてこのリゾルバ経由に統一した。**プロキシ側は元サービスと同じパス・クエリ・レスポンス形式をそのまま返す必要がある** (呼び出し側の組み立て方は変えていないため)
    - `SharedDataFetcher.startAutoUpdate()` は URL 未設定時に自動更新を開始しない実装だったが、設定画面から後で URL を入れられるようになったため、起動時に打ち切らず実行のたびに解決するよう変更した

- **シリーズ一覧にアイキャッチ画像を表示するようにした**
    - **画像の出所**: 提供しているのは **Annict のみ**。しょぼいカレンダーは画像を持っていない (`TitleLookup` に画像フィールドが無く `/img/{TID}.jpg` も 404) ことを実 API で確認済み。Annict の `Work.image` から `recommendedImageUrl` → `facebookOgImageUrl` の順に採用し、`copyright` をクレジット表示用に保存する (`annict_work.imageUrl` / `imageCopyright`、sqlite/mysql 両方のマイグレーションあり)
    - **Twitter アバターは fxtwitter 経由で解決する**: `twitterBiggerAvatarUrl` は充足率 84% と高いが、実体は `twitter.com/{account}/profile_image?size=bigger` で、x.com への移行により**そのままでは画像を返さない** (認証必須になり `text/html` が返る)。`SeriesImageModel` が取得時に `https://api.fxtwitter.com/{account}` の JSON API から `avatar_url` を得て実画像へ解決する。既定の `_normal` は 48px 相当と小さいため `_400x400` を優先し、その版が無いアカウントには元サイズをフォールバックとして試す。削除済みアカウントは fxtwitter が **HTTP 200 + `{ code: 404 }`** を返すため body 側も判定し、解決できなかった場合は画像を返さないと分かっている元 URL を叩かない。これにより画像 URL を持つ作品が 34.2% → **40.6%**、実取得成功率が 78.8% → **93.8%** に向上した
    - **直リンクせずサーバ側でキャッシュして配信する**: Annict が返す URL は Annict の CDN ではなく**作品公式サイトの OGP 画像**を指す (`https://www.madoka-magica.com/tv/ogp.png` など)。そのままクライアントから直リンクすると (1) `http://` の URL が 1,375 件あり https 運用時に mixed content でブロックされる、(2) 公式サイトへの hotlink になる、(3) サイト改修で 404 になると表示が壊れる、という問題があるため、`SeriesImageModel` がサーバ側で一度だけ取得して `data/seriesImage/{annictId}.{ext}` にキャッシュし、`GET /api/series/{seriesId}/image` から配信する。Content-Type と最大サイズ (8MB) を検証し、取得失敗は 24 時間再取得しない
    - **録画サムネイルへのフォールバック**: 画像 URL を持たない作品や公式サイトが 404 になっている作品が残るため、Annict 画像が無い/取れないシリーズは**既存の録画サムネイル**をアイキャッチとして代用する。一覧では N+1 を避けるため `SeriesDB.findThumbnailPaths()` が 1 クエリでまとめて解決する
    - **どこからも画像が取れない場合は録画ファイルから生成する**: 外部画像もサムネイルも無いシリーズは、紐づく録画の動画ファイル (`ts` を優先) を対象に `ipc.thumbnail.add()` で Operator へサムネイル生成を依頼する。生成は Operator のキューで非同期に走るためその回は画像なしを返し、次に開いたときから表示される。ffmpeg を連打しないよう、同一シリーズへの再依頼は 10 分間隔、一覧 1 回の取得あたりの依頼は 5 件までに制限しているので、一覧を開くたびに少しずつ埋まっていく
    - **API / UI**: `GET /api/series/{seriesId}/image` を追加し、`SeriesListItem` / `SeriesDetail` に `hasImage` / `imageSource` (`annict` | `thumbnail`) / `imageCopyright` を追加した。シリーズ一覧のカード上部に 16:9 で画像を表示し、画像が無いシリーズはアイコンのプレースホルダを出す。Annict 由来の画像にはカード下部に著作権表記を、サムネイル代替には録画アイコンを表示する
    - **既存環境への反映**: `annict_work` に列を追加するだけのマイグレーションなので、既存の取り込み済み作品は `imageUrl` が NULL のまま。画像を出すには設定画面の「作品辞書を同期」を 1 度実行する (自動同期は 7 日間隔)

- **Annict 接続テストのエラーメッセージが誤解を招く問題を修正**
    - `AnnictProvider.testConnection()` は Annict 連携が無効なときに `AnnictSyncFeatureIsDisabled` を返していたが、これは**視聴記録の自動同期** (`featureFlags.annictSync` / `metadata.annict.syncEnabled`) を指すコードで、実際の条件 (`metadata.annict.enabled` が false) とは別の設定を指していた。連携無効を表す `AnnictIsDisabled` を返すよう変更した
    - 設定画面がエラーコードをそのまま表示していたため、コードごとに「次に何をすればよいか」が分かる日本語へ変換するようにした (連携が無効 / トークン未設定 / トークンが無効 / 機能フラグが無効)。接続テストが**保存済みの設定**に対して行われる旨の注意書きも、保存が必要であることが分かる文面へ改めた

- **放送枠の冠 (先頭ブロック) の除去規則を一般化し、確定率を 92.9% → 94.9% に改善**
    - 局ごとの枠名を列挙するのではなく、未ヒット録画から**一般化できる規則**に落とした
    - **「アニメ」を含む冠の条件を緩和**: 従来は「空白を含まない 10 文字以内 + アニメ + 区切り」しか除去できず、`SEIBU TRAIN アニメスペシャル・` (冠の中に空白がある) や `水曜アニメ<水もん>` (区切りが括弧) を落とせなかった。冠の前半は空白を含んでよく、区切りは「・」「空白」に加えて**直後が括弧の場合**も許すようにした
    - **括弧内の作品名を候補キーに追加**: `日5「ウィッチウォッチ」` `映画「五等分の花嫁」` `テレビアニメ「鬼滅の刃」シリーズ全編再放送` のように枠名と作品名が併記される形では、括弧の中だけが作品名になる。サブタイトルを作品名と誤認しうるため**他の候補がすべて外れた場合の最終手段**として引く (`精霊幻想記「祭りの夜」` は先に `精霊幻想記` で当たるのでこの候補まで到達しない)
    - **実写ドラマのガード**: 括弧の直前が `ドラマ` / `主演` / `実写` の場合はこの候補を使わない。実データで実写ドラマ「gift」がアニメ『Gift ～ギフト～ eternal rainbow』へ誤って寄る例が 1 件確認できたため
    - **末尾の読み仮名括弧を除いた候補を追加**: `羅小黒戦記(ロシャオヘイセンキ)`。丸括弧は `(HDマスター版)` のような版の区別に使うため本体からは除去せず、別候補として持つ
    - **ラテン文字の発音記号を畳む**: `Übel Blatt` と `Ubel Blatt` を同一視する。NFD で分解して U+0300〜U+036F のみ除去し **NFC へ戻す** (戻さないと日本語の濁点が分解形のまま残り、`ざつ旅` のようなキーが一致しなくなる。濁点・半濁点は U+3099/U+309A で除去範囲の外)
    - **末尾の装飾記号**を除去 (`凍牌▼` `〜 ★` など)。`[解]` も括弧マーカーに追加
    - **効果と誤爆確認**: 確定率 92.9% → **94.9% (15,234 件)**、814 作品。追加候補キーでのみ当たった録画を全件目視したところ、ガード追加後は 7 種すべて正しい対応 (`鬼滅の刃` `暗殺教室` `鬼太郎誕生 ゲゲゲの謎` など)。一致度が最も低いマッチ 25 件も確認し誤爆なし (`ベヒ猫` は正式な略称、`名探偵コナン` 劇場版シリーズなど)
    - 残る未ヒット 815 件は `ふくしまSHOW` `日曜劇場` `仙台市青葉区かのおが便利軒` などアニメ以外が大半

- **秘密情報の暗号化鍵を `data/key/secret.key` へ自動生成するようにした (config.yml の `secretKey` は廃止)**
    - 従来は config.yml の `secretKey` を手で設定しないと通知先 URL や Annict トークンの暗号化が一切機能しなかった (未設定のまま運用され、設定画面からの保存が `AppSettingSecretKeyIsNotConfigured` で失敗する事故につながっていた)。`SecretCrypto` が起動時に鍵ファイルを読み、無ければランダム鍵 (48 バイト base64url) を `mode 0o600` で生成して保存する
    - 旧バージョンで `secretKey` を設定していた環境では、鍵ファイルが無いときに限りその値を種として鍵ファイルを作成し、既存の暗号文をそのまま復号できるように移行する
    - Operator / Service / EPGUpdater が同時に初回起動しうるため、`fs.writeFileSync` の `wx` フラグによる排他作成 + `EEXIST` 時の再読み込みで競合を回避する
    - 鍵ファイルのパスは環境変数 `EPGSTATION_SECRET_KEY_FILE` で上書きできる (Docker 等でボリュームを分けたい場合向け)

- **タグ管理・シリーズ統合ダイアログのセレクトボックスが選択肢を表示できない不具合を修正**
    - Vuetify 4 の `v-select` は `:items` にオブジェクト配列を渡す場合 `item-title` の明示が必要 (既定値が Vuetify 2 と異なる)。`TagManageDialog.vue` の親タグ選択と `Series.vue` の統合元/統合先シリーズ選択に `item-title="title"` を追加した (当時は `plugins/vuetify.ts` が `itemTitle: 'text'` を全体既定にしていたための明示。後にその既定を削除したので、以後は `item-title` を書かなくても `title` が使われる)

- **しょぼいカレンダーのアニメ作品タイトルを一括取得し、シリーズ自動マッピングの「正解辞書」として使うようにした**
    - **背景 (何が壊れていたか)**: 従来の `SeriesResolver` は「録画タイトル同士の類似度 (bigram) が しきい値 0.8 以上か」だけでシリーズを判定していたため、放送局ごとの表記ゆれで同一作品が大量に別シリーズへ分裂していた。実データ (録画 16,049 件) で確認できた分裂要因は、漢数字の話数 (`第壱話` `漆話`)、英字の話数 (`break1` `days.1` `Turn19` `request 1.` `EPISODE08`)、括弧付き作品名 (`TVアニメ『MFゴースト』2nd Season`)、編成ブロック冠 (`アニメ　` `水曜アニメ・水もん　` `メディアβ・` `＋Ultra・`)、ダッシュ/引用符の字種違い (`-` `―` `～` `'` `’`)、末尾の枠名ブロック (`【スーパーアニメイズムTURBO】`) など。`SeriesNormalizer` はこれらをほとんど除去できていなかった
    - **一括取得**: `SyobocalTitleDictionary` (`src/model/metadata/syobocal/`) が しょぼいカレンダーの `TitleLookup&TID=*` を叩き、全アニメ作品 (約 8,000 件) のタイトル・略称・英題・別名 (Keywords)・サブタイトル一覧をローカル DB へ取り込む。`Fields` で必要な列だけ指定して転送量を 24MB → 9.5MB に削減し、2 回目以降は `LastUpdate` カーソルによる差分取得のみ行う。テーブルは `syobocal_title` / `syobocal_title_alias` / `syobocal_title_episode` の 3 つ (sqlite/mysql 両方のマイグレーションあり)
    - **照合方式**: 記号・空白・長音/ダッシュ/引用符をすべて落とした「骨格キー」(`syobocalLookupKey()`) で突き合わせる。完全一致で引けない場合は「辞書キーが録画キーに含まれる最長のもの」を採用し、短い辞書キーが長いタイトルに偶然含まれる誤爆を防ぐため長さ比 0.5 以上を要求する。先頭ブロック除去は強度違いの 2 パターン (STRICT / LOOSE) でキーを作って順に引くため、`メディアβ・ぼさにまる` のような冠付きと `ライアー・ライアー` のような作品名を両立できる
    - **シリーズ解決への接続**: `SeriesResolver.resolve()` にエイリアス辞書の次・類似度スコアリングの手前として辞書照合ステップを追加した。確定した TID は `Series.syobocalTid` をキーに既存シリーズへ寄せ、無ければ**しょぼいカレンダーの正式タイトル**でシリーズを新規作成する (録画タイトル由来のゆらいだ名前にならない)。`matchMethod` は既存の `'syobocal'` を使う。辞書が未取得・機能無効・該当なしの場合は従来どおり類似度判定へフォールバックするため、既存挙動は壊れない
    - **話数の復元**: 話数表記が無い録画については、しょぼいカレンダーのサブタイトルが録画タイトルに含まれるかで話数を逆引きする (`lookupEpisodeNumber()`)。欠番検出の総話数も `syobocal_title.totalEpisodes` をローカル参照するようにし (`MissingEpisodeApiModel.externalTotals()`)、シリーズごとの外部 API 問い合わせを不要にした
    - **実データでの効果**: 手元の録画 16,049 件に対し **89.1% (14,301 件) が作品として確定** (完全一致 12,642 / 含有一致 1,659)、728 作品に集約され、そのうち **647 作品が表記ゆれを吸収して 1 シリーズに統合**された。話数表記の無い録画 635 件でサブタイトルから話数を復元。未ヒットの大半はバラエティ・ドラマなどアニメ以外で、想定通り作品化されない。照合は 16,049 件で約 0.5 秒 (索引はメモリ常駐)
    - **同期のタイミング**: Operator 起動 60 秒後 + 既定 24 時間間隔で自動同期する (`runOperator()` から `startAutoSync()`)。間隔は `metadataDefaults.syobocal.titleSyncIntervalMs` (config.yml) と設定画面 (`metadata.syobocal.titleSyncIntervalMs`) で変更でき、0 で自動同期を止められる。`featureFlags.metadataProviders` + しょぼいカレンダー連携が有効な場合のみ通信が発生する
    - **API / UI**: `GET`/`POST /api/settings/system/syobocal/titles` (`SyobocalTitleDictionaryStatus` / `SyobocalTitleSyncResult`) を追加し、サーバー設定画面の連携タブに登録作品数・最終更新日時の表示と「差分同期」「全件取り直し」ボタン、自動同期間隔の入力欄を追加した
    - **プロセス間の反映**: 辞書は Operator の自動同期と Service の「今すぐ同期」の双方から更新されうるため、メモリ上の照合索引は 5 分間隔で DB の署名 (件数:最終更新日時) を確認し、変化していれば作り直す (IPC は追加していない)
    - **`SeriesNormalizer` の強化 (辞書と併せて単体でも効く)**: 漢数字話数のパース (`第壱話` → 1)、`話` 以外の助数詞 (`幕` `旅` `夜` `章` `回` 等)、英字話数語 (`ep` `turn` `break` `days` `mission` `request` `stage` 等)、`（8）` 形式、末尾の枠名ブロック・サブタイトル、括弧付き作品名の展開、`2nd Season` / `3期` からのシーズン番号抽出に対応した。バックフィルのドライラン (`SeriesBackfillManageModel.decide()`) も辞書照合を通すようにし、プレビューと実行結果が食い違わないようにした

- サーバー設定画面 (S6・S7・§6.2) の欠陥修正・未実装機能の追加と、録画検索 UI (S19・§2.2) の高度化（クライアント側のみ、サーバ変更なし）
    - **サーバー設定画面 (`client/src/views/SystemSetting.vue`) の重大バグ修正**: 通知タブが `targets[0]` へ直接 `v-model` していたため、DB に `targets: []` が保存されていると描画時に例外になり画面が開けなくなっていた。配信先を配列として一覧・追加・削除・編集できる UI に全面書き換え。配信先名を変更した場合、サーバー側はシークレットを名前で突き合わせる実装 (`AppSettingApiModel.matchArrayItems()`) のため URL・署名シークレットが引き継がれない旨を warning で表示する
    - `testNotification()` が送信前に必ず `save()` していたため、テストしただけで未保存の設定が永続化される不具合を修正 (テストは配信先ごとに独立して実行、保存とは分離)。`save()` / `testNotification()` / 各 API 呼び出しは try/catch で `ISnackbarState` にエラーを通知するよう統一
    - タブ構成を **基本 (変更履歴・ロールバック) / 連携 (Annict・しょぼいカレンダー・共有静的データ・メタデータキャッシュ) / 通知 (Webhook・Discord) / シリーズ管理** に再編。シリーズ管理タブの既存機能 (バックフィル・エイリアス辞書) はそのまま維持。「録画・エンコード」タブは WebUI から変更可能な設定項目が無いまま空タブとして残っていたため撤去した (エンコード関連の実行時設定は現状 config.yml 以外に持たせる予定がないため)
    - 画面上部に `requiresRestartKeys` (更新・ロールバック API レスポンス) に基づく「再起動が必要」バナーを常駐表示 (セッション内)。現状 `AppSettingSchema.ts` で `requiresRestart: true` を宣言している項目は無いため、通常は表示されない
    - `GET /api/settings/system/history` / `POST /api/settings/system/rollback` を使った変更履歴一覧・ロールバック UI (基本タブ) と、`GET /api/settings/system/notifications/failures` を使った通知失敗履歴一覧 (通知タブ) を追加
    - **Annict 接続テスト専用 API を追加 (§6.2)**: `POST /api/settings/system/test/annict` (`src/model/service/api/settings/system/test/annict.ts`)。`IMetadataProvider` にオプショナルな `testConnection()` を追加し、`AnnictProvider.testConnection()` が `viewer { username }` クエリで疎通とトークンの有効性を確認する (`AnnictConnectionTestResult`)。従来の「専用 API が無いため検索 API を流用する簡易確認」を廃止し、画面の注意書きも削除した
    - **Annict 視聴記録の自動同期を設定画面 (DB) から ON/OFF できるようにした (§5.5・§6.2、二重ゲート)**: `AppSettingSchema.ts` に `metadata.annict.syncEnabled` を追加し、`AnnictSyncQueueModel.enabled()` が `featureFlags.annictSync` (config.yml, 必須の opt-in) と `metadata.annict.syncEnabled` (DB, 設定画面から変更可能・未設定時は既定 `true`) の両方を満たす場合のみ同期する。`featureFlags.annictSync` が OFF の場合は画面のスイッチを ON にしても動作しないことを画面上に明記する
    - **しょぼいカレンダー チャンネルマッピング表の編集 UI を追加 (§5.3・§6.2)**: `GET`/`PUT /api/settings/system/syobocal/channels` (`src/model/service/api/settings/system/syobocal/channels.ts`、実体は `IAppSettingApiModel` の `syobocalChannelMap` キーの薄いラッパー) を追加し、`AppSettingSchema.ts` に `syobocalChannelMap` (chId/networkId/serviceId/`syobocal` 未登録局フラグの配列) を追加した。`SyobocalChannelMap` の解決順を「同梱データ → 共有静的データ → ローカルファイル (`metadataChannelMappingPath`) → **DB 設定 (最優先)**」に変更し、起動時 + 60 秒間隔で DB 設定を読み直す (`refreshFromDb()`、保存直後の反映は IPC 等での即時通知はせず最大 60 秒の遅延を許容する eventual consistency)。画面では `GET /api/channels` から放送局を選択すると networkId/serviceId を自動補完できる
    - **共有静的データの自動更新 ON/OFF と「今すぐ同期」ボタンを追加 (§5.7・§5.8・§6.2)**: `AppSettingSchema.ts` に `metadata.sharedData.autoUpdate` を追加し、`SharedDataFetcher.startAutoUpdate()` が定期実行の都度 DB 設定 (未設定時は既定 `true`) を確認してスキップ可否を判定するようにした。`ISharedDataFetcher.syncNow()` を追加し、自動更新の ON/OFF に関わらず即座に取得して `startAutoUpdate()` 登録済みコールバックへ反映する。専用 API `POST /api/settings/system/shared-data/sync` (`SharedDataSyncResult`) を追加
    - `GET /api/schedules/series-metrics` を使った精度メトリクス (未マッチ番組率・confidence 分布) 表示をシリーズ管理タブに追加 (`client/src/model/api/series/ISeriesApiModel.ts` に `getMetrics()` を追加)
    - `client/src/views/Settings.vue` の「サーバー設定を開く」ボタンを `featureFlags.systemSettings` でゲート (無効時は非表示)。`SystemSetting.vue` 側でも直接 URL アクセス時に同フラグを見て `/settings` へリダイレクトする防御を追加
    - **録画検索の高度化 (`advancedSearch` フラグ有効時のみ表示。無効時は改修前と同じ見た目)**
        - `client/src/components/recorded/RecordedSearchMenu.vue` にキーワード欄の高度検索構文ヒント (ツールチップ: AND/OR/除外/フレーズ/フィールド指定) を追加
        - 階層タグ (`RecordedTag.parentId`) 対応: タグ選択 (子孫タグも含めて絞り込み、`GetRecordedOption.tagId` 経由でサーバーの子孫展開ロジックをそのまま利用) と、新規タグ管理ダイアログ `client/src/components/recorded/TagManageDialog.vue` (追加・編集・削除・親タグ選択・階層インデント表示) を追加。クライアント側にタグ関連 API を呼ぶコードが一切無かったため `client/src/model/api/recordedTag/{IRecordedTagApiModel,RecordedTagApiModel}.ts` を新規追加 (DI 登録は `ModelContainerSetter.ts`)
        - 保存検索: 現在の検索条件を名前を付けて保存・一覧表示・実行・リネーム・ピン留め・削除できる UI を検索メニュー内に追加。`client/src/model/api/savedSearch/{ISavedSearchApiModel,SavedSearchApiModel}.ts` を新規追加 (`/api/searches` 系 CRUD)
        - `client/src/model/state/recorded/search/{IRecordedSearchState,RecordedSearchState}.ts` に `tagId` / `tagItems` (親→子の順を保った階層表示用リスト) / `fetchTagItems()` を追加。`client/src/views/Recorded.vue` の `createFetchDataOption()` で route query の `tagId` を読み取るよう対応
    - 視聴体験まわり (S2・S4・S17) の欠陥修正と未実装機能を追加（クライアント側のみ、サーバ変更なし）
    - **機能フラグ未ゲートの導線を全面ゲート**: ダッシュボードの新規カード (ストレージ使用状況・録り逃しアラート)、Next Up パネル、Settings の Next Up 関連設定を `isFeatureEnabled()` (`client/src/util/FeatureFlags.ts`) で判定して表示するよう統一。全フラグ既定 OFF の環境では追加した導線は一切表示されない (※後に機能フラグは opt-out へ変更。上記「機能フラグを opt-in から opt-out へ切り替えた」を参照)
    - **S2 視聴履歴・未視聴バッジ**
        - `RecordedUtil.convertRecordedItemToDisplayData()` が `watchHistory` フラグ有効時に「未視聴 (履歴なし)/視聴中 (進捗バー付き)/視聴済み」の 3 状態を正しく出し分けるよう修正 (`display.watchStatus`)。`RecordedSmallCard.vue` / `RecordedLargeCard.vue` のバッジ表示・色分けは共通ユーティリティ `client/src/util/WatchStatusUtil.ts` に集約
        - `VideoContainer.vue`: レジューム位置適用 (`applyResumePosition()`, GET 待ち) が完了するまで `resumeReady` フラグで再生位置保存 (`onTimeupdate`/`savePlaybackPosition`) を抑止し、最初の timeupdate が position≈0 を PUT して履歴を上書きするレースを解消
        - `VideoContainer.vue`: `pagehide` / `visibilitychange` (hidden 時) にも `savePlaybackPositionWithBeacon()` を紐付け、タブを閉じる・リロード・バックグラウンド化時にも再生位置が保存されるように変更 (登録した listener は `beforeUnmount` で解除)
        - `WatchRecordedInfoCard.vue` の `toggleWatched()` に try/catch と `duration<=0` の事前ガードを追加し、`ISnackbarState` でエラーを通知するよう修正 (従来は未処理の Promise rejection になっていた)
    - **S4 ホームダッシュボード**
        - `DashboardState.fetchData()` が `isHalfWidth` を送るよう修正 (`/dashboard` が常に 400 になっていた不具合)
        - `featureFlags.dashboard` が無効、もしくは集約 API 呼び出しが失敗した場合は `IReservesApiModel.getCnts()` による個別取得へ自動フォールバックし、`Dashboard.vue` 側の後続処理 (録画中/録画済み/予約の個別 API 取得) が確実に実行されるよう修正 (従来は catch 漏れで後続処理が止まっていた)
        - `featureFlags.dashboard` 有効時は `/dashboard` の結果 (`recording`/`recentlyRecorded`/`upcomingReserves`) を `IRecordingState`/`IRecordedState`/`IReservesState` に追加した `setData()` へそのまま反映し、個別 API への重複リクエストを排除 (真に 1 リクエスト集約になった)
        - ダッシュボードに新規カードを追加: ストレージ使用状況 (`DashboardStorageCard.vue`, 既存 `IStorageApiModel` を利用) / 録り逃しアラート (`DashboardMissingEpisodeCard.vue`, 直近更新シリーズ上位 15 件を対象に `GET /api/series/{id}/missing-episodes/proposals` をスキャンする軽量実装。シリーズ横断の欠番一覧 API がサーバに無いため全件走査ではない点に留意)。いずれも `featureFlags.dashboard` (欠番アラートは追加で `seriesLibrary` も) 連動で表示
    - **S17 Next Up パネル**
        - 連続再生を実装: `VideoContainer.vue` が残り再生時間 (`remainingTime`) と再生終了 (`ended`) を親へ emit し、`WatchRecorded.vue` が `NextUpPanel` へ中継。シリーズタブ選択時は常時、新着タブ選択時は設定 (`isEnableNextUpAutoPlayForLatestTab`, 既定 OFF、`Settings.vue` の Next Up パネル欄で ON 可) で有効な場合、再生終了 8 秒前に「次: 第 n 話」カウントダウンカードを表示し (キャンセルボタンあり)、カウント 0 で自動的に次話を再生する。次に再生する録画はシリーズタブでは話数昇順で現在より後の最小話数、無ければ未視聴優先、新着タブでは未視聴優先で解決
        - パネルにも視聴進捗バー・未視聴/視聴中/視聴済みバッジを表示 (`WatchStatusUtil` を再利用)
        - パネルの開閉状態・選択タブを `ISettingStorageModel` (`isNextUpPanelOpen` / `nextUpPanelTab`) に保存し次回視聴時に復元。既定タブが録画 ID 変更のたびにシリーズタブへ強制切替されていた不具合を修正 (ユーザー選択を尊重し、上書きしない)
        - キーボードショートカット `N` キーで次の録画を再生 (`document` レベルの keydown リスナー、input/textarea/contenteditable にフォーカス中は無視。将来のリモコン操作を見据えた設計)
        - `data === null` (ロード中/404) のとき「シリーズへ」ボタンが誤って表示される不具合を修正 (`data !== null && data.currentSeriesId !== null`)
        - `WatchRecorded.vue` が `featureFlags.nextUpPanel` を見ずにパネルを常時表示していた回帰を修正 (無効時はパネル自体を描画しない)
        - 録画詳細レスポンス自体には `seriesId`/`episodeNo` が無いため、シリーズタブ選択時に `ISeriesApiModel.get(seriesId)` (既存 API) から話数マップを解決して表示・連続再生の順序判定に使用 (サーバ側変更なし)
        - **一覧は無限スクロールで、上限は 8 件固定から撤廃した**: `GET /api/recorded/{recordedId}/next-up` に `limit` (既定 20 / 上限 100)・`offset`・`target` (`all` / `latest` / `series`) を追加し、レスポンスに `hasMoreLatest` / `hasMoreSeries` を返す。従来は新着・シリーズとも `.slice(0, 8)` で切り捨てていたため、9 話目以降がそもそも取得できていなかった
            - **追加読み込みは表示中のタブだけを引く** (`target`)。全件を一度に返さないのは、スマートフォンで DOM とレスポンスが一度に膨らむのを避けるため
            - クライアント (`NextUpPanel.vue`) は**スクロールイベントではなく `IntersectionObserver`** で末尾の番兵要素を監視する (スクロールのたびにハンドラを走らせない)。監視するのは表示中タブの番兵 1 つだけで、パネルを畳んでいる間・続きが無い場合・読み込み失敗時は監視自体を止める
            - 追加分は id で重複を除いてから追記する (ページ境界で同じ録画が二重に並ばないようにする)

- システム設定 (S5/S6) の残作業を実装し、通知イベント種別を拡充（S1〜S7、サーバ側のみ）
    - **DI 登録漏れの修正**: `IAppSettingHistoryDB` / `INotificationQueueDB` が `ModelContainerSetter.ts` に未登録だったため起動時に DI 解決で落ちる不具合を修正
    - **`AppSettingApiModel` を全面改修**:
        - `AppSettingSchema.ts` の `validateAppSettingValue` による JSON Schema 検証を実際に適用
        - **マスク値の復元を配列インデックスから安定した識別子 (`name`) 突き合わせへ変更**。`notifications.targets` のようにインデックスがずれる (並べ替え・中間削除・先頭挿入) 操作をしてもシークレットが別ターゲットへ付け替わらないようにした。両配列の要素が一意な文字列 `name` を持つ場合のみ `name` で突き合わせ、持たない場合は従来通りインデックスにフォールバックする
        - **Discord Webhook URL 等の `url` も秘密情報として暗号化・マスク対象に追加** (`notifications.targets` 配下限定)。`NotificationDispatcher.getConfig()` も `url` を復号するよう追随
        - **復号失敗時のフォールバック**: secretKey 未設定・鍵ローテーション後で既存の暗号文が復号できない場合、`GET /api/settings/system` は 500 にせず、当該項目だけ `********(復号不可)` プレースホルダに差し替えて返す (画面は開ける)。secretKey 未設定時の更新失敗は `AppSettingSecretKeyIsNotConfigured` として 400 で返す
        - **マスク値の誤認防止**: マスク文字列 (`********...`) が来たのに対応する既存の暗号文が無い場合はエラーにし、マスク文字列自体を本物のシークレットとして保存してしまうバグを防ぐ
        - **v1→v2 鍵移行**: マスク値のまま更新された既存の v1 形式暗号文は、その更新のタイミングで v2 (scrypt + ソルト) へ再暗号化する
        - **変更履歴とロールバック**: `AppSettingHistory` に変更前値を記録し、`GET /api/settings/system/history?key=` (履歴一覧) / `POST /api/settings/system/rollback` (直前の状態への 1 回限りの undo) を追加
        - **requiresRestart**: 更新・ロールバック応答に `requiresRestart` / `requiresRestartKeys` を含め、変更されたキーが Operator の再初期化を要するかを返す (`AppSettingSchema.ts` の `requiresRestart` 宣言に追随。メタデータ/通知プロバイダはいずれも DB を都度読み直す実装のため、現行スキーマでは全キー `false`)
        - `AppSettingDB.getAll()` は行の JSON が壊れていても例外を投げず、その行だけ無視してログに残すよう修正 (壊れた 1 行で設定画面・ダッシュボード・通知が全滅するのを防ぐ)
    - **設定のホットリロード IPC (§6.3)**: 設定更新・ロールバック成功時に Service プロセスから Operator プロセスへ IPC で通知する仕組みを追加 (`ModelName.appSetting` / `AppSettingFunctions.notifyChanged`、`IAppSettingChangeEvent` / `AppSettingChangeEvent`)。対象モジュール (メタデータプロバイダー・通知) はいずれも DB 設定を都度読み直す実装のため、現時点では明示的な再初期化処理は不要だが、将来キャッシュを持つモジュールが増えた場合のフック地点として用意した。録画中の処理には一切影響しない fire-and-forget 通知
    - **通知イベント種別を追加し、実際に発火**: `recording.dropped` (ドロップ検出、`RecorderModel.updateDropFileLog()` でドロップ数 > 0 のとき)・`recording.missed` (録り逃し検出、`EventSetter` の録画リトライオーバー時)・`series.newEpisode` (シリーズ新話追加、`SeriesResolver.linkTo()` で新規エピソード行かつ初回放送と判定できた場合)・`storage.lowSpace` (ディスク残量低下、`StorageManageModel` で閾値を下回った時、同一ディレクトリへの連投を 30 分間隔で抑制)
    - **視聴履歴の孤児レコード対策**: `WatchHistoryDB.deleteByVideoFileId` / `deleteByRecordedId` を、録画削除・ビデオファイル個別削除の両方 (`RecordedManageModel.delete` / `deleteVideoFile`) から呼び出すようにした
    - **WatchHistory の status カラム整合**: mysql 用マイグレーション (`FixWatchHistoryStatusColumn`, varchar(20) 化) に対応する sqlite 側マイグレーションが無かったため追加 (テーブル再作成による移行、既存データは保持)
    - `api.yml` に `AppSettingValue` / `AppSettingUpdateResult` / `AppSettingHistoryItem` / `NotificationTestResult` / `NotificationFailureHistoryItem` のスキーマを追加し、同じ型を `api.d.ts` にも追加。`GET /api/settings/system/notifications/failures` (通知の失敗履歴取得、`INotificationDispatcher.getFailureHistory()` を公開) を新規追加
    - クライアント UI (変更履歴・ロールバック・requiresRestart の表示、失敗履歴一覧) は別ステップで対応予定

- 既存録画のシリーズ化バックフィルバッチを追加（S20、サーバ側のみ）
    - 提案書 §11.1 に対応。`seriesLibrary` 機能導入前から存在する既存録画に対し、`SeriesResolver.resolve()` を録画 id 昇順でチャンク分割しながら順次適用し、シリーズへのリンク付け・未確定キューへの積み込みを行うバックグラウンドジョブ (`ISeriesBackfillManageModel` / `SeriesBackfillManageModel`, `src/model/operator/series/`)。ジョブは Operator プロセスで実行し、他の recorded 系ジョブ (S18 の `ImportJobManageModel`) と同様に Service プロセスからは IPC (`ModelName.series` / `SeriesFunctions.startBackfill` / `getBackfillStatus` / `cancelBackfill`) 経由で操作する
    - **チャンク分割・低優先度**: 1 チャンクあたり既定 50 件 (`chunkSize` で変更可、1〜500 にクランプ) を `IRecordedDB.findForSeriesBackfill(afterId, limit)` (id 昇順・録画中を除く) で取得して処理し、チャンク間に既定 500ms (`intervalMs` で調整可、テスト用) の待機を挟むことで SQLite への録画書き込みと継続的に競合しないようにする。各チャンクは独立した小さな DB 呼び出しの集合であり、バックフィル全体を単一の長時間トランザクションにはしない
    - **中断・再開が自由**: 進捗 (状態・カウンタ・再開カーソル `lastRecordedId`) を `IAppSettingDB` (キー `seriesBackfill`) へチャンク完了毎に永続化する。`DELETE /api/series/backfill` でのキャンセルはもちろん、Operator プロセスが異常終了して `state: 'running'` のまま保存されていた場合も次回起動時に読み込むタイミングで `canceled` 扱いへ補正し、次の `start()` 呼び出しで `lastRecordedId` の続きから再開する (処理は `SeriesResolver.resolve()` 側が manualLock を除き冪等なため、万一同じ録画を再処理しても結果は変わらない)
    - **manualLock はスキップ**: 録画に既存の手動確定リンク (`manualLock: true`) がある場合は `SeriesResolver.resolve()` を呼ばずスキップ件数としてカウントする
    - **進捗取得**: 総件数 (処理済み + 残件数として都度再計算)・処理済み・リンク作成数・未確定キュー行き数・スキップ数・失敗数・状態 (`idle`/`running`/`completed`/`canceled`/`failed`) を返す
    - **ドライラン**: `dryRun: true` を指定すると、`SeriesResolver` のエイリアス優先→類似度スコアリングの判定ロジックのみを (DB 書き込みなしで) 再現し、録画ごとに確定シリーズ (または新規作成予定) か未確定候補 (上位 3 件) かをプレビューとして返す (`previewItems`、上限 2000 件を超えた分は `previewTruncated: true`)。ドライランは実バックフィルの再開カーソルに影響を与えないよう常にカーソル 0 から独立実行し、`IAppSettingDB` への永続化も行わない
    - API: `POST /api/series/backfill` (開始、body: `SeriesBackfillOption { dryRun?, chunkSize? }`)・`GET /api/series/backfill/status` (進捗取得)・`DELETE /api/series/backfill` (キャンセル)。機能フラグ `seriesLibrary` が無効な場合は他の series 系エンドポイントと同様に 404 を返す
    - `api.yml` に `SeriesBackfillOption` / `SeriesBackfillState` / `SeriesBackfillPreviewCandidate` / `SeriesBackfillPreviewItem` / `SeriesBackfillResult` のスキーマを追加し、同じ型を `api.d.ts` にも追加
    - `IRecordedDB` に `findForSeriesBackfill` / `countForSeriesBackfill` (id 昇順チャンク取得・残件数取得、録画中は対象外) を追加。`ISeriesDB` に `findPendingMatchByRecordedId` (未確定キューの存在確認用) を追加。いずれも既存メソッドの挙動には影響しない追加のみ
    - クライアント UI (バックフィル開始・進捗表示・ドライランプレビュー画面) は別ステップで対応予定

- 高度タグ・全文検索・保存検索を追加（S19、サーバ側のみ）
    - 録画全文検索エンジン `RecordedKeywordSearch` を追加。AND / OR (`OR` / `|`) / 除外 (`-` / `!`) / `title:` `desc:` `ext:` `tag:` `ch:` のフィールド指定 / `"フレーズ"` 検索に対応し、`featureFlags.advancedSearch` が無効なときは従来と完全に同一の where 句 (name/description の AND OR) を返す
    - `RecordedTag` に `parentId` (階層タグ) を追加。`advancedSearch` 有効時は録画一覧のタグ絞り込み (`GET /api/recorded?tagId=`) で子孫タグの録画も含めるようにし、タグの親子付け替え時は自分自身・子孫を親にできないよう循環参照を防止 (`RecordedTagDB.getDescendantIds` / `updateOnce`)
    - 保存検索 (`SavedSearch`) を追加。名前・検索条件 (JSON 文字列)・ピン留めを保持し、`GET/POST /api/searches`・`GET/PUT/DELETE /api/searches/{searchId}` で CRUD 可能。`featureFlags.advancedSearch` が無効なときは 404 を返して機能を無効化 (Dashboard/AppSetting と同じ流儀)
    - DB マイグレーション (sqlite/mysql 両対応): `AddRecordedTagParent` (`recorded_tag.parentId` 列 + インデックス追加)、`AddSavedSearch` (`saved_search` テーブル新規追加)
    - クライアント UI (検索バーの高度構文入力、階層タグ選択 UI、保存検索の一覧・保存操作) は別ステップで対応予定

- 外部録画ファイル (EDCB 等) の取り込み機能を追加・全面改修（S18）
    - **セキュリティ修正**: 初期実装 (`3f3e9c1d`) はクライアントから渡された任意の絶対パスをそのまま扱っており、サーバ上の任意ファイルの読み取り・移動・削除が可能だった。以下の対策を実施
        - `config.importDirs` (`IConfigFile.ImportDirInfo[]`) で明示的に許可したディレクトリ以外は一切取り込めない。未設定 (既定 `[]`) の場合は機能自体が無効
        - パス検証は `fs.realpath` でシンボリックリンクを解決したうえで `importDirs` の実ディレクトリ配下かどうかを `path.relative` ベースで判定 (`src/model/recorded/import/ImportPathValidator.ts`)。Windows のドライブレター・UNC パス・大文字小文字/区切り文字の差異にも対応し、シンボリックリンク経由の脱出を防ぐ
        - `subDirectory` / スキャン時の `subPath` にも `..` トラバーサル検査を追加
        - 書き込み処理 (登録・移動) は他の recorded 系操作と同様に **IPC 経由で Operator プロセスが実行** するよう修正 (以前は Service プロセスの `RecordedApiModel` が Operator 用の `RecordedManageModel` インスタンスを直接呼び出しており、サムネイル生成・自動エンコード・socket.io 通知が発火しない不具合があった)
    - **取り込みモードを 2 種類に対応**: `register` (既定。元ファイルを一切移動・削除せず、`importDirs` のディレクトリ名をそのまま `parentDirectoryName` としてそのまま登録する) / `move` (録画ディレクトリへ移動する、従来の挙動)
        - `register` モードで追加した `VideoFile` には `isExternalFile` フラグを立て (マイグレーション `AddVideoFileIsExternal`)、EPGStation から削除しても DB の登録解除のみで元ファイルには一切触れないようにした
    - **EDCB メタデータ推定**: ファイル名パターン (プリセット + `config.importFileNamePatterns` によるカスタム正規表現) と `<ファイル名>.program.txt` / `<ファイル名>.err` の解析を純粋関数として実装 (`src/model/recorded/import/EDCBFileNameParser.ts` / `EDCBProgramTxtParser.ts` / `EDCBErrParser.ts`)。チャンネル名は `ChannelDB` の放送局一覧と突き合わせて `channelId` に変換
    - **重複検出**: `channelId` + 開始時刻 (±5分) が一致する既存 `Recorded` を検出し (`IRecordedDB.findDuplicateCandidates`)、スキャン結果に警告として返す。登録時は `skip` (取り込まない) / `add` (既存 recorded に video file を追加) / `newRecorded` (別録画として新規登録) を選択可能
    - **API を全面刷新**: `POST /api/recorded/import/scan` (ディレクトリスキャン・推定結果と重複警告を返す、副作用なし) → `POST /api/recorded/import` (登録をバックグラウンドジョブとして開始し jobId を返す) → `GET /api/recorded/import/status/{jobId}` (進捗取得) / `POST /api/recorded/import/status/{jobId}/retry` (失敗ファイルのみ再実行)。旧 `POST /api/recorded/import-external` (一括同期処理・脆弱) は廃止
    - **バックグラウンドジョブ**: `ImportJobManageModel` (Operator 側) が 1 件ずつ順次取り込み、進捗 (総数・完了数・成功/失敗数・結果一覧) をメモリ上に保持しポーリング可能にした。ffprobe 等の重い処理で API リクエストがブロックされないようにするため
    - **監視フォルダ (既定 OFF)**: `config.importWatch: true` にすると `ImportWatchManageModel` が `importWatchIntervalSec` 間隔で `importDirs` を走査し、チャンネル・時刻が推定でき重複が無いファイルを自動で取り込む (`register` モード既定)。処理済みファイルは `data/importWatchSeen.json` に永続化し再起動後も再取り込みしない
    - **機能フラグをクライアントに公開**: `GET /api/config` のレスポンスに `featureFlags` (段階導入フラグ一式) と `importDirs` (許可ディレクトリ名一覧) を追加し、クライアントはこれを見て `externalFileImport` が無効なら取り込み UI 自体を表示しない (`client/src/util/FeatureFlags.ts` の `isFeatureEnabled()` を他の機能フラグでも再利用可能な共通ヘルパーとして追加)
    - **クライアント UI**: アップロード画面のテキストエリア方式を廃止し、取り込み元ディレクトリ選択 → スキャン → 候補一覧 (推定番組名・放送局の編集、重複警告、モード/重複時挙動の選択) → 登録 → 進捗表示・失敗分再実行のウィザードに変更 (`RecordedUploadForm.vue` / `RecordedUploadState.ts`)
    - DB マイグレーション (sqlite/mysql 両対応): `AddVideoFileIsExternal` (`video_file.isExternalFile` 列追加)

- Next Up パネルを追加（S17）
    - 録画視聴画面の右側に最新録画 / 同シリーズのタブ切替パネルを追加
    - 同シリーズが判定済みの場合はシリーズ一覧への導線も表示
    - 既存の視聴履歴を流用し、視聴済み / 視聴中ラベルを表示
    - ストリーミング視聴中は現在の配信方式・画質モードを引き継いで次の録画を再生

- Annict GraphQL連携を追加（S16）
    - GUI保存済みトークンを実行時だけ復号し、Bearer認証で作品・エピソード情報を取得
    - Annict IDとsyobocalTidをシリーズへ同期するAPI・UIを追加
    - GraphQLエラー、認証エラー、無効設定、キャッシュ基盤に対応

- 再放送・欠番・複数局録画の分析を追加（S15）
    - シーズン別の欠番、同一話数の複数録画、話数不明録画をシリーズAPIで返却
    - 同一エピソードの既存録画がある場合は、再放送表記がなくても自動的にrerunへ分類
    - シリーズ詳細画面に欠番警告と複数録画表示を追加

- 番組表とシリーズの双方向連携を追加（S14）
    - EPG番組を正規化タイトル・シーズン・話数から遅延マッピングし、結果を永続化
    - 番組ダイアログの「シリーズ」ボタンから録画済みシリーズへ移動
    - EPG情報を地方局・未登録番組の補完ソースとして利用

- しょぼいカレンダープロバイダーを追加（S13）
    - TitleLookup / ProgLookup XMLを共通メタデータ形式へ変換
    - 設定GUIの有効化状態に連動し、作品・話数・サブタイトル・放送日時を取得
    - 地方局データがない場合もtitle-onlyとして作品情報を保持し、EPG側補完を妨げない

- 外部メタデータプロバイダー基盤を追加（S12）
    - 共通検索・詳細契約、レジストリ、横断検索、失敗分離、HTTP再試行・レート制御を追加
    - 24時間キャッシュとSQLite/MySQL/PostgreSQLマイグレーションを追加
    - プロバイダー一覧・横断検索APIを追加

- S12〜S16 の残作業 (Annict 双方向同期・共有静的データ・欠番判定強化・XML パーサ堅牢化) を追加
    - **Annict 視聴記録の双方向同期 (§5.5・S16)**: `IMetadataProvider` にオプショナルな `pushWatchRecord()` を追加し、`AnnictProvider` に `createRecord` / `updateStatus` mutation を実装した。トリガーは `WatchHistory` が `watched` へ遷移した瞬間 (`WatchHistoryApiModel.update()`、直前が `watched` でない場合のみ) で、`opt-in` の `featureFlags.annictSync` (既定 OFF、既存フラグを利用) が無効なら DB 書き込み・通信とも一切発生しない。引き当ては `RecordedSeriesLink.episodeId` (話数キー) を使い、`Series.annictId` が未確定なら `syobocalTid` 一意確定検索で自動解決を試みる (`AnnictSyncQueueModel.resolveAnnictId`)。送信はキュー化 (`AnnictWatchSync` テーブル、sqlite/mysql マイグレーションあり) して指数バックオフでリトライ (1分→最大6時間、最大8回、`AnnictSyncQueueModel`) し、Annict 障害時も視聴履歴の更新自体は失敗させない (障害分離)。二重送信は `(seriesId, seriesEpisodeId)` の一意制約 + 送信済み行の保持で防止する。手動同期 API `POST /api/series/{seriesId}/metadata/annict-watch` を追加 (`IAnnictSyncApiModel.syncWatchRecords`)
    - **共有静的データの自動取得 (§5.1)**: `ISharedDataFetcher` / `SharedDataFetcher` を追加。`config.metadataSharedDataUrl` から起動時 + `metadataSharedDataUpdateIntervalMs` (既定24時間、0で無効) 間隔でチャンネルマッピング表 JSON を取得し `data/metadataSharedData.json` にキャッシュする。オフライン/取得失敗時は前回キャッシュ→同梱データの順にフォールバックする。`SyobocalChannelMap` は「同梱データ→共有静的データ (自動取得)→`metadataChannelMappingPath` のローカル上書き」の優先順で合成するよう変更 (優先度が最も低いものから上書き)
    - **欠番検出の強化・補完予約提案 (§4.7・S15)**: `SeriesContinuity.analyzeSeriesContinuity()` が `totalEpisodesBySeason` (外部メタデータの放送予定総話数) と放送ペース補正 (録画実績のある局の隣接話数間隔から「現時点までに放送されているはずの話数」を推定) の両方を考慮するよう拡張し、観測済み最大話数だけでなく末尾側の未録画も検出できるようにした (未登録局でのみ視聴している作品の疎らな実績も、実績のある局のペースで補正することで過検出を防ぐ)。新設の `IMissingEpisodeApiModel` (`GET /api/series/{seriesId}/missing-episodes/proposals` / `POST /api/series/{seriesId}/missing-episodes/reserve`) が欠番話数について EPG (Program テーブル) の未来分から再放送候補を検索して提案し、提案から予約を作成すると `SeriesReservationHint` テーブル (sqlite/mysql マイグレーションあり) に `airType: rerun` を事前登録する。録画完了時に `SeriesResolver.resolve()` がこのヒントを最優先で参照し (`reserveId` 経由)、通常のスコアリングより優先して episode/airType を確定させ使用後に削除する (欠番の初回埋め合わせ録画が誤って `first` 扱いになるのを防ぐ)
    - **しょぼいカレンダー XML パーサの堅牢化 (§5.6)**: 正規表現ベースの `SyobocalXml.xmlItems()` を `fast-xml-parser` (DOM ベース) に置き換えた。ネストタグ・同名タグ・属性混在・CDATA を正しく扱え、不正な XML でも例外を投げず空/部分的な結果を返す (新規依存 `fast-xml-parser` を追加、Windows ビルドへの影響なし)
    - **既知の未実装・簡易実装 (継続課題)**: §5.4 の「EPG のイベント名/詳細から話数マスタと突合」は、既存の `parseSeriesInfo` (第n話/#n パース) を EPG 側 (`ProgramSeriesApiModel`) でも話数キーとして使う既存実装に留まり、サブタイトルのみで話数表記が無い番組向けの専用パーサは追加していない。欠番の外部メタデータ総話数はシーズン区分が無い Annict/しょぼいカレンダーの制約上 season 1 にのみ適用する簡易実装。補完予約提案の候補検索は EPG (Program テーブル) ベースのみで、しょぼいカレンダー ProgLookup 側の未来検索には対応していない。`AnnictWatchSync` / `SeriesReservationHint` はいずれも一時的なキュー/ヒントデータのため `DBTools` のバックアップ/リストア対象には含めていない

- S12〜S16 (外部メタデータ連携基盤) のレビュー指摘対応
    - **プロバイダーチェーン (S12)**: `MetadataService.search()` を syobocal → annict の順で直列実行するチェーンに変更。前段 (syobocal) が確定させた `syobocalTid` を後段 (annict) の `MetadataSearchContext.syobocalTid` へ引き継ぐ。チェーン対象外の追加プロバイダーは従来通り並列実行
    - **キャッシュ経由の全外部照会 (S12)**: `search()` も `MetadataProviderCacheDB` を経由するようにし (`provider` カラムに `search:<provider名>` のキーで保存)、UI からの検索連打が API 連打にならないようにした。TTL は `AppSetting` の `metadata.cacheTtlMs` で変更可能 (既定 24h)。期限切れキャッシュは `MetadataService` が 1 時間間隔で `deleteExpired()` を自動実行するようにした (今まで呼び出し元が無く無限に増え続けていた)
    - **ETag 差分取得の下地 (S12)**: `IMetadataProvider.get()` が `{ etag }` オプションを受け取り `METADATA_NOT_MODIFIED` センチネルを返せるように拡張 (304 相当の場合はキャッシュの有効期限のみ延長)。実際の外部 API 側が ETag を返すかはプロバイダー依存
    - **HTTP クライアントの直列化・429 対応 (S12)**: `ProviderHttpClient` をホスト単位のキューで直列化し、同時リクエストが重ならないようにした。`429` は `Retry-After` (秒 / HTTP-date) を尊重してリトライする
    - **しょぼいカレンダー チャンネルマッピング表 (S13)**: `ISyobocalChannelMap` / `SyobocalChannelMap` を追加。同梱データ (`SyobocalChannelMapData.ts`、主要地上波キー局のみのスケルトン) をベースに、config.yml の `metadataChannelMappingPath` で外部 JSON を指定すると上書き/追加できる (オフライン/読み込み失敗時は同梱データにフォールバック)
    - **確定系マッチ・未登録局スキップ (S13)**: `SyobocalProvider.search()` が `context.channelId`/`context.startAt` を使い、ChID + 放送開始時刻 (±5分) から `ProgLookup` で PID→TID を確定するようにした。マッピング表に `syobocal: false` (未登録局) と登録されている局は `ProgLookup` を最初から呼ばずスキップする。`GET /api/metadata/search` に `channelId`/`startAt` クエリを追加しこの経路を呼び出せるようにした
    - **精度メトリクスの読み方 (注意点)**: シリーズ管理タブの「精度メトリクス」は `ProgramSeriesApiModel.precompute()` が **EPG 更新の差分 programIds を処理した直近 1 バッチ**の集計を `app_setting.programSeriesMetrics` へ上書き保存したもの。以下の性質があるため、シリーズ照合の精度そのものとしては読めない
        - 対象は**番組表 (EPG) の番組**であり、録画のシリーズ照合率 (`RecordedSeriesLink`) とは別物
        - `matched` には「既にリンク済みの番組」と「類似候補が 0 件で新規シリーズを自動作成した番組 (confidence 1.0)」が含まれる。後者は照合できたわけではないので、**未マッチ率は構造的に低め・ヒストグラムは 0.8-1.0 に寄る**
        - 累積ではなく毎バッチ上書きのため、数件しか更新されなかった回では `totalPrograms` が極端に小さくなる。時系列も残らない
        - しきい値 (`settings.series.matchThreshold`、既定 0.8) が効くのは**類似度スコアリングの経路のみ**。作品辞書・エイリアス辞書で確定した分はしきい値を通らない
    - **番組表⇄シリーズの事前マッピングバッチ化 (S14)**: `ProgramSeriesApiModel.get()` を DB 書き込みの無い参照専用メソッドに変更 (番組ダイアログを開くだけではレコードが増えなくなった)。マッピングの確定は新設の `precompute(programIds)` が担い、EPG 更新 (`EPGUpdateManageModel.saveProgram` → `PROGRAM_UPDATED` イベント) をトリガーに実行される。判定は録画側の `SeriesResolver`/`scoreCandidate` と同じしきい値 (`settings.series.matchThreshold`、既定 0.8) を再利用し、しきい値未満は確定させない。`GET /api/schedules/series-metrics` を追加し、直近バッチの未マッチ番組率・confidence 分布 (5 バケット) を取得できるようにした。機能フラグ OFF 時は 500 ではなく 404 を返すよう統一
    - **Annict の syobocalTid 一意確定 (S16)**: `AnnictProvider.search()` が `context.syobocalTid` を受け取ると検索件数を増やし、`syobocalTid` が完全一致する作品を文字列一致より優先して一意確定する。`AnnictSyncApiModel.sync()` はシリーズに `syobocalTid` が既にあればそれを検索コンテキストへ渡し、一致した作品のみを採用する (タイトル類似度のしきい値をバイパス)。同期処理も `MetadataService.search()` 経由になったためキャッシュが効くようになった。`AnnictTokenIsNotConfigured` を 500 ではなく 400 で返すよう修正
    - api.yml / api.d.ts に `MetadataProviders` / `MetadataSearchResult(s)` / `ProgramSeriesMetrics` のレスポンススキーマを追加
    - **既知の未実装 (継続課題)**: `IMetadataProvider` のメソッド名は `search`/`get` のまま (`resolveSeries`/`getSeriesInfo`/`listEpisodes`/`pushWatchRecord` への全面改名は見送り、動作的に同等なチェーン/キャッシュ機構のみ追加)。Annict の視聴記録双方向同期 (`pushWatchRecord`、`WatchHistory` 連動) は未着手。GitHub 上の共有静的データ (チャンネルマッピング/エイリアス辞書) のオンライン取得は未実装 (同梱データ + config 上書きのみ)。しょぼいカレンダー XML パーサーの堅牢化 (非正規表現ベース化) は未着手。未登録局向けの話数マスタ突合・遅延放送対応 (§5.4 補完策) は未着手。欠番の「放送予定総話数」ベース検出・補完予約提案 (S15 §4.7) は未着手。すべて feature flag でゲートされており、無効化すれば既存動作に影響しない (フラグの既定値は後に ON へ変更した)

- シリーズ管理 (S8〜S11) の未確定キュー・マージ/分割・エイリアス・Undo API を追加
    - 未確定キュー: `GET /api/series/pending` (一覧)・`PUT /api/series/pending/{pendingId}` (候補から確定、既存の手動割当ロジックを再利用)・`DELETE /api/series/pending/{pendingId}` (この録画はシリーズ化しない、キューから除外のみで再発防止フラグは持たない)
    - マージ: `POST /api/series/merge` (`fromSeriesId`→`toSeriesId` へリンク・エピソード・エイリアスを統合し `fromSeriesId` を削除)
    - 分割: `POST /api/series/{seriesId}/split` (指定した録画群を新シリーズへ分離。episodeId は分割後クリアされ再解決に委ねる)
    - Undo: `POST /api/series/mappings/{recordedId}/undo` (`SeriesChangeHistory` の直前の未 undo 履歴から復元。履歴が無ければ 404)
    - エイリアス辞書: `GET /api/series/aliases` (`seriesId` で絞り込み可)・`DELETE /api/series/aliases/{aliasId}`
    - 上記追加に伴い `ISeriesPendingApiModel` / `ISeriesMaintenanceApiModel` / `ISeriesAliasApiModel` (+実装) を新規追加し `ModelContainerSetter.ts` に登録
    - `GET /api/series`・`GET /api/series/{seriesId}`・`POST /api/series/{seriesId}/metadata/annict` が機能フラグ無効時に例外を投げっぱなしで 500 になっていたのを他の series 系エンドポイントと同様に 404 へ統一
    - api.yml に `SeriesListItem` / `SeriesDetail` / `SeriesMappingValue` / `SeriesPendingMatchItem` / `MergeSeriesOption` / `SplitSeriesOption` / `SeriesAliasItem` 等のスキーマと `QuerySeriesId` / `PathPendingId` / `PathAliasId` パラメータを追加 (このリポジトリは `paths` を api.yml に静的定義せず express-openapi の fs-routes が各ルートファイルの `apiDoc` から動的に組み立てる方式のため、api.yml 側は components (schemas/parameters) のみを追加する)。同じ型を `api.d.ts` にも追加し、サーバ (`src/model/api/series/*`) とクライアント (`client/src/model/api/series/*`) の重複していたローカル型定義を `apid.*` の re-export に統一
    - クライアント `SeriesApiModel` に `listPending` / `confirmPending` / `rejectPending` / `merge` / `split` / `undoMapping` / `listAliases` / `removeAlias` / `startBackfill` / `getBackfillStatus` / `cancelBackfill` / `reserveMissingEpisode` を追加
    - `RecordedDB.deleteOnce()` / `restore()` で `recorded_series_link` / `series_pending_match` の孤立行が残っていた問題を修正 (録画削除・バックアップ復元時にあわせて削除)
    - `DBTools.ts` のバックアップ/リストア対象に `Series` / `SeriesEpisode` / `RecordedSeriesLink` / `SeriesAlias` / `SeriesPendingMatch` / `SeriesChangeHistory` を追加 (`ISeriesDB` に `findAll*`/`restore*` を追加)。旧バックアップファイル (これらのキー未定義) からのリストアも空配列扱いで後方互換

- シリーズ管理 (S10・S11・S14・S15) のクライアント UI を追加 (上記 API に対応する画面群、サーバ側は変更なし)
    - **未確定キュー画面** (`client/src/views/SeriesPending.vue`, route `/series/pending`): confidence が低い/複数候補の録画をページング一覧表示し、候補上位 3 件からワンクリック割当 (`confirmPending`)・「このシリーズにしない」(`rejectPending`)・手動割当画面への導線を提供。「再マッチ」は専用の再判定 API がサーバに無いため一覧再読込として実装 (簡易対応)。`Series.vue` のタイトルバーからアイコンで遷移
    - **マージ UI** (`Series.vue`): タイトルバーのアイコンからダイアログを開き、統合元/統合先シリーズを選択 → 確認ダイアログ (取り消せない旨を明記) → `merge` 実行
    - **分割 UI** (`SeriesDetail.vue`): タイトルバーのアイコンで分割モードに入り、録画一覧をチェックボックス選択 → 新シリーズ名を入力 → 確認ダイアログ → `split` 実行
    - **Undo 導線**: `ISnackbarState`/`SnackbarState`/`Snackbar.vue` にアクションボタン (`SnackbarActionOption`) を追加し、手動割当の保存・解除・未確定キューからの割当直後に「元に戻す」ボタン付きスナックバーを表示 (`undoMapping` を呼ぶ)。マージ・分割はサーバに undo API が無いため対象外 (確認ダイアログで代替)
    - **録画一覧のシリーズ表示トグル** (`Recorded.vue`): タイトルバーのアイコンでシリーズ単位表示 (`ISeriesApiModel.list` によるシリーズカード一覧) ⇔ 従来のフラット表示を切り替え。既定は従来表示 (`ISettingValue.isShowRecordedAsSeries`, 既定 `false`) で、切替状態は次回表示にも反映される。`Settings.vue` にも同設定の直接切替を追加
    - **バックフィル UI** (`SystemSetting.vue` シリーズ管理タブ): ドライラン/本実行の開始・2 秒間隔ポーリングでの進捗表示 (処理数/確定/未確定/スキップ/失敗)・キャンセル・ドライラン結果 (`previewItems`) のプレビュー表を追加。同タブにエイリアス辞書の一覧・削除も配置
    - **番組表⇄シリーズ連携 UI**: `ProgramDialog.vue` の「シリーズ」ボタンを `featureFlags.programSeriesMapping` でゲート (OFF 環境で 404 エラートーストが出ていた回帰を修正)。番組表セルに簡易的な「追いかけ中」インジケータ (`GuideState.ts`) を追加: `featureFlags.seriesLibrary` + `programSeriesMapping` + 設定 (`isShowFollowingIndicatorInGuide`, 既定 ON) が揃った場合のみ、番組表読み込み時にシリーズ一覧 (最大 500 件) の `normalizedTitle` を取得し、番組名を簡易正規化 (`client/src/util/SeriesTitleNormalizer.ts`, サーバ `SeriesNormalizer.normalizeSeriesTitle` の軽量移植・非同期版) して一致すれば `.following` クラスを付与し「追」マークを表示するベストエフォート実装 (番組表 API に seriesId が同梱されておらず番組ごとの厳密判定は不可のため、正確な判定は各シリーズ詳細画面の API 呼び出し結果を参照すること)。`SeriesDetail.vue` に「今後の放送予定・欠番補完」欄を追加し、`missing-episodes/proposals` → `missing-episodes/reserve` で予約可能に
    - **機能フラグゲート**: `NavigationState.ts` の「シリーズ」項目、`RecordedDetailMoreButton.vue` の「シリーズ割当を修正」、上記で追加した未確定キュー画面・録画一覧のシリーズ表示トグル・バックフィル UI・番組表インジケータをすべて `featureFlags.seriesLibrary` (番組表連携は追加で `programSeriesMapping`) でゲートし、OFF 時は改修前と同じ見た目・導線になることを確認済み

- シリーズ手動オーバーライドを追加（S11）
    - 録画詳細メニューから既存シリーズへの再割当、新規シリーズ作成、シーズン・話数・放送種別修正が可能
    - 手動割当はconfidence=1とmanualLockで自動判定から保護
    - 誤割当の解除にも対応

- シリーズライブラリUIを追加（S10）
    - シリーズ一覧・検索・ページング、シリーズ詳細、録画エピソード一覧を追加
    - 詳細画面は放送局フィルターと再放送表示に対応
    - ナビゲーションからシリーズ画面へ移動可能

- シリーズ自動マッピングエンジンを追加（S9）
    - 正規化タイトル類似度、放送局、しきい値を使って既存シリーズを選択
    - 複数局放送を同一シリーズへ集約し、再放送は既存エピソードへ再利用
    - 録画完了時に自動実行し、手動ロック済み対応は変更しない

- シリーズ管理のデータ基盤を追加（S8）
    - Series / SeriesEpisode / RecordedSeriesLinkと3 DBマイグレーションを追加
    - NFKC、放送枠プレフィックス、再放送記号、話数・サブタイトルを考慮する正規化・話数解析を追加

- 通知設定GUIを実配送へ統合（S7）
    - AppSettingの通知先を録画イベント配送に反映し、暗号化済み署名シークレットを復号して使用
    - Discord/汎用Webhookの配信先編集とテスト通知API・ボタンを追加

- サーバー設定GUIと秘密情報保護を追加（S6）
    - Annict・しょぼいカレンダー・通知・シリーズ設定をWeb UIから編集
    - token/apiKey/secret/passwordをAES-256-GCMで暗号化し、APIでは末尾4文字のみ表示
    - `secretKey`を暗号鍵として使用し、マスク値の再保存では既存暗号文を維持

- DBベースのランタイム設定ストアを追加（S5）
    - `AppSetting`、3 DBマイグレーション、`GET/PUT /api/settings/system`を追加
    - 設定セクションを検証し、`featureFlags.systemSettings`で既定無効化

- ホームダッシュボード集約APIを追加（S4）
    - 録画中・新着録画・今後の予約・競合件数を `GET /api/dashboard` で並列集約
    - 取得件数を1〜50件に制限し、`featureFlags.dashboard` で既定無効化
    - 既存ダッシュボードの予約件数取得を集約APIへ切り替え

- Webhook / Discord 通知基盤を追加（S3）
    - 録画開始・完了・失敗イベントを通知し、イベント単位で配信先を選択
    - Webhook は HMAC-SHA256 署名、Discord は embed 形式
    - 最大5回の指数バックオフ再試行、タイムアウト、機能フラグによる既定無効化

- 録画プレイヤーの視聴履歴 UI を追加（S2）
    - 10 秒間隔・一時停止・終了・画面離脱時に再生位置を保存し、再訪時にレジューム
    - 録画カードへ視聴中/視聴済みバッジと進捗バーを表示
    - 再生画面から視聴済み/未視聴を手動切り替え

- 視聴履歴のサーバー基盤を追加（S1）
    - `WatchHistory` と SQLite / MySQL / PostgreSQL 用マイグレーションを追加
    - `GET/PUT /api/videos/{videoFileId}/playback-position` を追加
    - 90% 視聴済み判定、冪等 upsert、`featureFlags.watchHistory` による既定無効化

- 段階導入向けの開発・テスト基盤を追加（S0）
    - 全新機能を既定無効にする `featureFlags` と型安全な判定ヘルパーを追加
    - UT / ITA / ITB の実行スクリプト、外部 API スタブ、CI ジョブを追加
    - UT は新規ロジックの line coverage 80% をマージゲートに設定
    - ITB は毎日 03:00 JST と手動実行時に動作し、実サービスへ接続しない
    - 詳細は [doc/testing.md](testing.md) を参照

- **Mirakurun/EPGStation**
    - 県境でよくある複数の県外地上波を扱うことができるようにGR/BS/CS/SKYを拡張し、新たにNW1~NW40まで追加
    - Node.js 24 系 (LTS) でのインストール対応 (v18/v20 系のサポートは終了)
    - 各フォーク版MirakurunとEPGStationのビルドが成功するかどうか確認するためのワークフローをActionsに追加
    - タグを push すると GitHub Release を自動作成するワークフローを追加 (`.github/workflows/release.yml`)
        - 3 OS (ubuntu / windows / macOS) × Node 24 でビルドし、`EPGStation-<os>.7z` と `Mirakurun-<os>.7z` をリリースアセットとして添付する (`.git` は除外)
        - リリースノートは `generate_release_notes` で前タグからのコミット/PR から自動生成。タグ名に `rc` / `beta` / `alpha` を含む場合はプレリリース扱い
        - タグ push では `build-validation.yml` は走らないようにした (同一内容のビルドが二重に走るのを防ぐため `tags-ignore` を指定)
    - 各種パッケージの更新
- **Mirakurun**
    - Windowsでlocalhost:40772または、[::1]:40772でアクセスできない問題の修正
    - `0.0.0.0`と`::`をリッスンするオプションの追加
    - EPG取得間隔を放送波ごとに指定できるように変更
    - サービスストリームAPI指定時に物理チャンネルやチューナーグループが異なる場合でも、NIDとSIDが同じ場合はチューナーを利用できるように改変(効率よく選局が可能)
- **EPGStation**
    - 本家EPGStationへのプルリクエストとissueで報告されていたバグ修正のマージ
        - Hotfix: IPTV Simple Client is very slow. l3tnun/EPGStation#614
        - ドロップログ上のパケット数が m2ts ファイル上での実際の数よりも少ない l3tnun/EPGStation#603
        - 定期的に本家の変更に追従
    - dev版Mirakurunとの接続に対応
    - 動画プレイヤーを [DPlayer (tsukumijima フォーク)](https://github.com/tsukumijima/DPlayer) に置き換え
        - ライブ視聴 (HLS / MPEG-TS 低遅延)・録画再生・録画ストリーミングのすべてが DPlayer 標準 UI で再生される
        - ARIB 字幕・文字スーパーは DPlayer 内蔵の aribb24.js で描画 (従来の手動 PES パース実装は削除)
    - Mirakurun に接続できなくても EPGStation が起動できるように変更
        - 起動時の Mirakurun 疎通確認は有限回リトライで打ち切り、未接続でも Web UI が利用可能
        - チューナー情報はバックグラウンドで 30 秒間隔で再取得し、Mirakurun 復旧時に自動反映
        - 接続状態を返す `GET /api/status` を追加。Web UI は未接続時に画面右上へ警告トースト (`ServerStatusToast.vue`) と解決策 (サービス起動確認・mirakurunPath 確認) を表示 (レイアウトを押し下げないポップアップ形式。旧実装はページ上部に領域を確保するバナー方式だった)
    - 配信用エンコードと録画エンコードが互いのプロセスを kill し合うプリエンプション機構を廃止 (`src/model/service/encode/EncodeProcessManageModel.ts`)
        - 従来は `encodeProcessNum` の上限に達したとき、priority の高い要求が低い要求のプロセスを kill して枠を奪っていた。優先度の設定次第で「エンコード投入により視聴中の配信が落ちる」「配信開始により実行中のエンコード成果が破棄される (出力ファイル削除・再実行なし)」のどちらかが必ず起こる問題があったため、kill による横取りをやめ、枠が無ければ双方とも穏当に失敗する方式に変更
        - 枠不足時は `EncodeProcessManageModelCreateError` を reject するのみとなり、`EncodeManageModel` 側は従来通りこのエラーを枠不足として識別して待ちキューに戻す (録画エンコードは自動リトライされる)
        - 配信開始 API (`/api/streams/live/**`, `/api/streams/recorded/**`) は枠不足時に `500 Internal Server Error` ではなく `503 Service Unavailable` (「同時配信数の上限に達しています」) を返すように変更
        - `ENCODE_PROCESS_PRIORITY` (配信) / `ENCODE_PRIPORITY` (録画エンコード) の値自体は将来のポリシー再導入に備えて変更していないが、現在は比較に使用されない
    - 通常エンコードと視聴用ストリーミングのプロセス枠を分離
        - `encodeProcessNum` は録画ファイルのバックグラウンドエンコード専用、`streamProcessNum` はライブ視聴・録画再生ストリーミング専用の上限として独立
        - バックグラウンドエンコードが上限に達しても視聴開始を妨げず、視聴中ストリームが通常エンコードの枠を消費することもない
    - Mirakurun クライアントの HTTPS 接続対応 (`stuayu/Mirakurun` の `client.ts` に追加された `Client.https` プロパティとセット)
        - `mirakurunPath` に `https://` の URL を指定可能に (WHATWG `URL` でホスト・ポート・パスを解釈し直し、ポート省略時も http/https に応じた既定ポートを正しく補完)
        - API エンドポイントのベースパスを変更できる任意設定 `mirakurunAPIPath` を追加 (省略時 `/api`)
    - ニコニコ実況コメントの弾幕表示機能を追加 (KonomiTV 互換)
        - ライブ視聴では [NX-Jikkyo](https://nx-jikkyo.tsukumijima.net) に旧ニコ生互換 API (視聴セッション → コメントセッションの 2 段階 WebSocket) で接続し、受信コメントを DPlayer の弾幕として描画 (`client/src/util/JikkyoCommentClient.ts`)
        - 録画再生 (`./api/videos/{id}` 再生時) では[ニコニコ実況 過去ログ API](https://jikkyo.tsukumijima.net) から録画時間帯のコメントを取得し、再生位置に同期して描画 (`client/src/util/JikkyoKakologClient.ts`)
        - 実況チャンネルの解決は KonomiTV と同じ NicoJK 由来の対照表 (jikkyo_channels.json) を用いた networkId + serviceId ベース (`client/src/util/JikkyoUtil.ts`)。チャンネル名でのあいまい一致ではないため、県外地上波 (NW1〜NW40) を含む全国の地上波局・BS/CS を正しく解決できる
        - 設定ページに「ニコニコ実況コメントを表示する」スイッチと NX-Jikkyo サーバー URL 設定を追加 (localStorage 保存。サーバー側の config 変更は不要)
    - macOS 26 (Safari 26) 以降でライブ視聴の映像が停止する問題を修正
        - 従来は iOS 判定時のみストリーミング設定を調整していたため、macOS の Safari では mpegts.js (M2TS-LL) が既定のままだった。Safari (iOS / macOS) 判定に変更し、Safari ではライブ視聴の選択肢を HLS のみに絞る (`client/src/model/serverConfig/ServerConfigModel.ts`)
        - Safari のライブ HLS 再生は hls.js を経由せずネイティブ HLS (`<video>` 直接) で行い、自動再生ポリシーに合わせて autoplay を無効化 (`client/src/components/video/LiveHLSVideo.vue`)
        - ライブストリーム API (`m2ts` / `m2tsll` / `mp4` / `webm`) のストリーム停止判定を `req` の close から `res` の close へ変更 (Safari のプリフライト的な接続切断で即座にストリームが停止するのを防止)
    - Vuetify 2 → 4 移行漏れによるアイコンボタンの表示崩れを修正
        - Vuetify 3 以降で `v-btn` の既定 `variant` が `elevated` になったため、`variant` 未指定の `<v-btn icon>` が「白い円 + 影」で描画され、録画済みカード等の上で浮いて見えていた。メニュー/ツールバー用のアイコンボタンに `variant="text"` を明示 (FAB は `elevated` のままが正しいため除外)
        - Vuetify 3 以降でタイポグラフィ用 class が `subtitle-1` / `subtitle-2` → `text-subtitle-1` / `text-subtitle-2` に改名されたため、旧名の class とそれを指す scoped sass セレクタが全く効かなくなっていた。クライアント全体 (17 ファイル) で新名に統一 (`RecordedSmallCard.vue` は小カードのタイトルがメニューボタンの下に潜り込む不具合も解消)
    - 「放映中」ページで放送波タブを押すと画面が真っ白になる不具合を修正 (`client/src/views/OnAir.vue`)
        - Vuetify 2 の `v-tab` は `href="#GR"` 形式でタブ値を指定できたが、Vuetify 3 以降ではこの指定が単なるアンカーリンクとして扱われる。ハッシュ履歴 (`createWebHashHistory`) を使っているため URL が `#/GR` に書き換わり、未定義ルートに遷移して描画が空になっていた。`:value` によるタブ値指定に変更
        - あわせて `v-progress-linear` の進捗指定が Vuetify 3 以降で `value` → `model-value` に変更されていた件を修正 (`OnAirCard.vue` の番組進行度、`EncodeSmallCard.vue` のエンコード進捗が常に 0 表示だった)
    - ライブ HLS の in-memory 配信 (低遅延・ディスク書き込みなし) を追加
        - `stream.live.ts.hls` の cmd が `%streamFileDir%` を含まない場合、fragmented MP4 を標準出力へ書き出すコマンドとみなし、セグメントを `HLSMemoryStoreModel` でメモリ上にのみ保持して配信する (`/streamfiles/` はメモリ→ディスクの順で応答)。tmpfs など OS 依存の仕組みを使わないため Windows でも動作
        - 1 秒固定 GOP + プレイリストウィンドウ 6 で実測遅延 2〜4 秒程度 (従来の hls_time 3 × 17 は 10 秒以上)。in-memory モードは字幕 (ARIB → ID3) 非対応。従来のディスク方式 cmd もそのまま利用可能 (詳細は `doc/streaming-refresh.md`)
    - エンコード設定のチューニングと HEVC 対応例の追加
        - テンプレートのライブ HLS コマンドを VBV 制約 (`-maxrate` / `-bufsize`) + profile/level 指定付きの低遅延 fMP4 版に刷新 (1080p/720p/480p)
        - HEVC (libx265, `-tag:v hvc1`) のコマンド例をコメントで同梱 (`-tag:v hvc1` は Safari / iOS 再生に必須)
    - エンコードコマンドのシェルパイプライン対応 (tsreadex 前処理)
        - cmd に `|` を含む場合はシェル経由 (Windows: cmd.exe / その他: /bin/sh) で実行される (`src/model/service/encode/EncodeProcessManageModel.ts`)
        - `%TSREADEX%` 変数を追加。config の `tsreadex` で実行パスを指定 (省略時は PATH 上の tsreadex)
    - 転居などで放送局情報が失われた過去の録画番組の表示名が壊れる問題を修正
        - 従来は表示用の放送局名を現在の `channel` テーブルから引くだけだったため、受信環境が変わって放送局が無くなると `3231128728` のような channelId がそのまま表示されていた
        - `recorded` に **録画時点の放送局名** (`channelName` / `halfWidthChannelName`) を保持するカラムを追加 (mysql / sqlite 両方のマイグレーションあり)。既存データはマイグレーション時に現在の `channel` テーブルから復元する
        - 録画開始時 (`RecorderModel.createRecorded()`) とアップロード時 (`RecordedManageModel.createNewRecorded()`) に放送局名を保存し、`GET /api/recorded` 等の `RecordedItem.channelName` で返す
        - クライアントは `ChannelNameUtil.getRecordedChannelName()` で「現在の放送局情報 → 録画時点の保存名 → `不明な放送局 (NID: x / SID: y)`」の順に解決する (録画済み一覧・ダッシュボード・視聴画面・エンコード一覧で共通)
        - すでに放送局情報が失われている録画番組向けに復元ツール `npm run recover-channel-name` を追加。`channel` テーブルと録画ファイル名 (`%CHNAME%` / `%HALF_WIDTH_CHNAME%` を含む命名規則) から放送局名を復元する。既定は変更内容の表示のみで、`--apply` 指定時に DB を更新する。録画当時の命名規則が現在の `recordedFormat` と異なる場合は `--format` で指定する
    - Mirakurun のサービス一覧に物理チャンネル情報を持たないサービスが含まれると、それ以降の放送局が DB に登録されない不具合を修正 (`ChannelDB.insert()` の `return` → `continue`)
    - エンコードキューを永続化し、Service プロセスの再起動でキューが消えないように変更
        - 未完了のエンコード情報 (実行中 + 待機中) を `data/encodeQueue.json` に保存する `EncodeQueueStoreModel` を追加。一時ファイルへ書いてから rename するため書き込み途中のファイルが残らない
        - Service プロセス起動時に `EncodeManageModel.restore()` で復元する (`ServiceExecutor.ts`)。実行中だったエンコードはプロセスごと失われているため待機中として積み直し、`encodeId` を引き継いだうえで払い出しカウンタを衝突しない値まで進める
        - 復元完了後に Web API の待ち受けを開始する (復元前に push されると encodeId が衝突するため)
        - 保存タイミングは push / 完了 / キャンセル時。保存に失敗してもエンコード自体は継続する (ログのみ)
    - エンコードが空き枠を残したまま開始されない不具合を修正
        - `ExecutionManagementModel.getExecution()` がタイムアウトした際、実行権待ちキューに自分の要素を残していたため、その要素へ実行権が渡ると誰も `unLockExecution()` を呼べず**ロックが永久に解放されなくなっていた**。以降のエンコード追加・キューチェック・終了処理がすべてタイムアウトし続けるため、「並列実行されるはずのエンコードが動かない」状態になる。タイムアウト時にキューから確実に取り除くよう修正
        - `EncodeManageModel.checkQueue()` は 1 回の呼び出しで 1 件しか起動しないため、同時実行枠が複数空いていても次の終了通知まで次のエンコードが始まらなかった。起動に成功したら続けてキューをチェックするよう変更 (復元時に複数件を一度に起動できるようになる)
        - `checkQueue()` の実行権取得失敗を捕捉し、一定時間後に再チェックするよう変更 (従来は unhandledRejection となりキューが放置されていた)
    - ダッシュボードの録画済みカードの表示崩れを修正
        - Vuetify 3 以降で `v-img` の既定が `cover` から `contain` に変わったため、サムネイルが上下に余白の付いた縮小表示になっていた。`cover` を明示 (`RecordedSmallCard.vue` / `RecordedLargeCard.vue` / `EncodeSmallCard.vue` / `RecordedDetail.vue`)
        - `RecordedSmallCard` の高さが `100px` 固定だったが、Vuetify 3 以降のタイポグラフィでは 4 行分が収まらず説明文が上下で切れてカードからはみ出していた (実測 116px)。`min-height` に変更
    - サムネイルファイルが存在しない場合に `GET /api/thumbnails/{id}` が 500 を返していたのを 404 に修正 (DB には登録があるがファイルが無いケース)
    - **サムネイル生成の失敗が永久にリトライされ、原因も分からなかったのを直した** (`ThumbnailManageModel`)
        - 定期クリーンアップが「サムネイルの無い録画」を毎回拾って再生成を依頼するため、壊れた動画ファイルが 1 件あると 10 分おきに `create thumbnail cmd error` が出続けていた (本番ログで 3 件が延々と失敗していた)。**同じ videoFileId が 3 回失敗したら諦める** ようにし、諦めたことを warn で 1 度だけ残す (カウンタはメモリ保持なので Operator 再起動でやり直せる)
        - 失敗理由が ffmpeg の stderr (debug ログ) にしか出ず追えなかったため、**異常終了時は入力ファイルのパスと stderr の末尾 10 行を error ログに出す**ようにした
    - DPlayer の画質切替をライブ HLS / 録画再生にも対応 (従来は M2TS-LL のみ)
        - 対象は ライブ HLS (`LiveHLSVideo.vue`)・録画 HLS (`RecordedHLSStreamingVideo.vue`)・録画 mp4/webm ストリーミング (`RecordedStreamingVideo.vue`)。DPlayer 標準の設定メニュー (歯車 → 画質) から `config.yml` の視聴設定 (mode) を切り替えられる
        - HLS は切替時に m3u8 の URL が変わるため、`BaseVideo.setupQualitySwitch()` で `dp.switchQuality` をラップし「ストリームセッション停止 → 新 mode で再作成 → 有効化待ち → URL 差し替え」を非同期で行う。失敗時は notice を出すだけで再生は継続
        - 録画系は現在の再生位置でストリームを作り直すため、DPlayer が行う切替前位置への seek を抑止して先頭から再生する (`resetCurrentTime`)
        - 視聴設定一覧の取得は `client/src/util/StreamQualityUtil.ts` に集約。録画は `videoFile.type` (ts / encoded) に応じた設定を参照する (`IRecordedStreamingVideoState.getVideoFileType()` を追加)
        - ライブの m2ts / mp4 / webm 直接再生 (`NormalVideo.vue`) は切替非対応 (詳細と制限は `doc/streaming-refresh.md`)
    - ストリーミング API に文字列の mode を渡すと 400 になる問題を修正
        - express-openapi が OpenAPI スキーマに従い `req.query` を数値へ型変換するため、文字列前提のパース (`src/model/service/api.ts`) が失敗していた
    - ログファイルを Web UI 上から確認できる機能を追加 (`/logs` ページ)
        - `config/{operator,service,epgUpdater}LogConfig.yml` を解析して実際に出力されているログファイル (Operator/Service/EPGUpdater × system/access/stream/encode、ローテーション済みファイル含む) を列挙する `GET /api/logs`、末尾から指定行数を取得しキーワード絞り込みできる `GET /api/logs/{logFileId}`、ファイルそのものを取得する `GET /api/logs/{logFileId}/download` を追加 (`src/model/api/log/LogApiModel.ts`)
        - クライアントはプロセス→カテゴリ→ファイルのタブ切り替え UI で該当ログを表示し、表示行数・キーワードで絞り込み可能 (`client/src/views/Logs.vue`, `client/src/model/state/log/LogState.ts`)。詳細な出力レベルの設定方法は従来通り [doc/log-manual.md](log-manual.md) を参照
    - 録画再生時のニコニコ実況過去ログ取得処理を改善 (`client/src/util/JikkyoKakologClient.ts`)
        - 従来は取得上限 (3 日分) を超える録画では先頭 3 日分しか取得できなかったが、期間をチャンク分割 (最大 16 回) して順次取得するように変更。最初のチャンクが届いた時点で描画を開始し、残りはバックグラウンドで追加していく
        - DPlayer の弾幕インスタンス生成が完了する前にコメントが届くケースに対応するため、`BaseVideo.ts` に一時キュー (最大 100 件) を追加し、インスタンス生成後にまとめて描画する
    - 録画ファイルのメタデータ (実尺・開始位置・コーデック・解像度) を DB に保存するように変更
        - `video_file` テーブルに `duration` / `startTime` / `startAt` / `videoCodec` / `audioCodec` / `width` / `height` / `bitRate` / `analyzedAt` を追加 (`src/db/entities/VideoFile.ts`、sqlite / postgres / mysql の `AddVideoFileMetadata` マイグレーションを同時に追加し、起動時に自動適用される)
        - ffprobe を `-show_format -show_streams` で実行する `IVideoUtil.getDetailedInfo()` を追加し、`VideoApiModel` に `getMetadata()` / `analyzeMetadata()` / `analyzeAllMetadata()` / `getMetadataStatus()` を実装 (`GET|POST /api/videos/{videoFileId}/metadata`、`GET|POST /api/videos/metadata`)
        - 録画完了ファイルは「ファイル最終更新時刻 − 実測尺」をファイル先頭の実時刻 (`startAt`) として推定して保存する。新規録画は `RecorderModel.addRecorded()` で録画開始時刻をそのまま記録する。録画中は推定しない
        - 過去分はサーバー起動時にバックグラウンドで順次解析され (`ServiceServer.analyzeVideoFileMetadata()`、20 件ずつ)、サーバー設定 > 基本タブの「録画ファイルのメタデータ」から手動一括取得もできる。未解析のファイルは再生時にオンデマンドでも解析される
        - ニコニコ実況の過去ログは番組開始時刻ではなく `videoFile.startAt` を基準に取得するように変更し、録画マージン分のコメントズレを解消
            - 解決処理は `client/src/util/JikkyoKakologParam.ts` に集約し、**直接再生 (`WatchRecorded.vue`) とストリーミング再生 (`WatchRecordedStreaming.vue`) の両方**が同じ基準時刻を使う (以前はストリーミング側が番組開始時刻のままだった)
            - 録画ファイルが未解析で `startAt` を持たない場合は `GET /api/videos/{videoFileId}/metadata` を叩いてその場で解析させ、それでも取れないときだけ番組開始時刻へフォールバックする
            - 取得範囲の終端は実尺 (`videoFile.duration`) から求め、実尺が無い場合は番組の長さで代用する
            - コメントの表示時刻は `jikkyoStartAt + 再生位置` で決まる (`JikkyoKakologClient`)。基準時刻を変えるときはこの前提を壊さないこと
        - 録画一覧・録画詳細に**実測の長さ**を表示するようにした (`RecordedUtil` の `display.durationText` / `display.fileDuration`)
            - 表示は `30 m` (番組の長さ)、実測値があり番組の長さと異なる場合のみ `30 m → 実 32 m` と併記する。録画ファイルが複数ある場合は最も長いものを採用 (TS とエンコード済みで尺が異なるため)
            - 反映されるのはメタデータ解析済みの録画のみ。未解析なら従来どおり番組の長さだけを出す
        - 一括解析の失敗理由をログに出すようにした (`VideoApiModel.analyzeAllMetadata()` は例外を握り潰して件数だけ数えていたため、`ffprobe` のパス誤りや **config.yml の `recorded` に無いディレクトリ名を DB が指している**ケースで全件失敗しても原因が分からなかった)。ログ量を抑えるため先頭 3 件のみ warn で出す
    - 録画再生画面のシークは DPlayer 標準のコントローラ (プレーヤー内のシークバー) に一本化した
        - 一時的に独自の外付けシークバー (`VideoSeekBar.vue`) をプレーヤー下へ表示していたが、DPlayer 内蔵のシークバーと二重になるため撤去した。`VideoContainer.vue` 側の再生位置ポーリング (1 秒間隔) も不要になったため削除
        - **ストリーミング再生 (mp4 / webm / HLS) は video 要素が「再生位置から作り直したストリームの断片」しか持たない**ため、そのままでは DPlayer のシークバーに断片の長さしか出ず、断片の外へシークできない。`client/src/components/video/VirtualTimeline.ts` を追加し、DPlayer の表示更新とシーク操作を動画全体の時間軸へ差し替えた
            - 総尺 (`dplayer-dtime`)・再生位置 (`dplayer-ptime`)・再生位置バーは `BaseVideo.getDuration()` / `getCurrentTime()` の値で毎回上書きする (DPlayer 自身の `timeupdate` / `durationchange` / `progress` の後に走らせ、加えて 250ms 間隔でも更新してストリーム作り直し中も追従させる)
            - 白い読み込み済みバーは新設の `BaseVideo.getEncodedTime()` (エンコード済み・バッファ済みの末尾) を動画全体に対する割合で描く
            - シークバーのドラッグ / クリック / ホバー時刻は、DPlayer がリスナを張っている `.dplayer-bar-wrap` の**親要素のキャプチャフェーズで横取り**して独自処理へ振り替える (同一要素のキャプチャでは DPlayer 側のリスナを止められないため)
            - `DPlayer.seek()` は差し替えるが、**現在のストリームの範囲内なら DPlayer 標準の処理をそのまま呼ぶ**。範囲外 (←→ キーの大きなスキップなど) のときだけストリームを作り直す仮想シークへ流す。画質切替時の再生位置復元など DPlayer 内部の `seek()` 呼び出しを壊さないための分岐
            - 有効になるのは `isEnabledVirtualTimeline()` を true にした `RecordedStreamingVideo` / `RecordedHLSStreamingVideo` のみ。直接再生 (`NormalVideo`) とライブ視聴は DPlayer 標準の挙動のまま
        - 独自のシーク UI を足す場合はプレーヤー外に並べるのではなく DPlayer のコントローラを拡張すること
    - 番組表を放送波種別ではなく地域別に切り替えられるようにした
        - `src/model/channel/BroadcastRegion.ts` (`IBroadcastRegion`) を追加。serviceId の地域符号 (`serviceId / 1024`) を主判定として地上波の地域を決める (1 関東広域 〜 62 沖縄)
        - 地域符号が効かない CATV パススルー等 (TOKYO MX / tvk / テレ玉 / J:COM / Baycom など) は networkId のテーブルで補正し、どちらでも判定できない場合は「その他 (CATV 等)」へ集約する
        - 広域圏と域内の独立局は同じグループへマージする (関東 = 関東広域 + 東京 + 神奈川 + 埼玉 + 千葉 + 群馬 + 栃木 + 茨城、近畿 = 近畿広域 + 大阪〜滋賀、中京 = 中京広域 + 愛知 / 三重 / 岐阜、北海道 = 道域 + 札幌〜室蘭)。鳥取・島根 / 岡山・香川は 2 県合同
        - 対象は `GR` と `NW1`〜`NW40`。BS / CS / SKY は地域を持たない (従来どおり放送波種別で表示)
        - `ChannelItem` / `ScheduleChannleItem` に `region` (`id` / 表示名) を追加し、`ChannelApiModel` / `ScheduleApiModel` が付与する (`api.yml` の `BroadcastRegionItem`)
        - クライアントのサイドバーは GR / NWxx の項目を廃し、地域名のフラットな一覧 (「番組表関東」「番組表北海道」…) + 末尾の「番組表その他 (CATV 等)」にする。放送局情報が未取得のときは従来の放送波種別表示にフォールバックする (`NavigationState.ts`)
        - `/guide?region=<地域 id>` で番組表を地域で絞り込み、ヘッダタイトルにも地域名を出す (`GuideState.ts` / `Guide.vue`)。絞り込みは取得済みの番組表をクライアント側でフィルタする実装のため、サーバへの問い合わせ量は「全ての放送波」と同じになる
        - 地域符号の対応表は実チャンネルの serviceId で検証し、`test/ut/broadcast-region.test.js` に固定した (特に九州は 56 熊本 / 57 長崎 / 58 鹿児島 / 59 宮崎 / 60 大分 / 61 佐賀 と並びが直感に反するので取り違えに注意)
        - サイドバーの地域は**都道府県コード (JIS X 0401) 順**に並べる。`BroadcastRegionItem.order` として API で返し、複数県をまとめたグループは域内で最小の県コードを使う (関東 = 茨城 8 / 中京 = 岐阜 21 / 近畿 = 滋賀 25)。「その他」は order 99 で必ず末尾
        - **放映中一覧 (`/onair`) のタブも同じ地域名にした**: 従来は放送波種別をそのまま出していたため NW1〜NW40 が「NW1」「NW2」… と並んで判別できなかった。地上波系 (GR / NWxx) を地域名タブ (都道府県コード順) にまとめ、BS / CS / SKY は従来どおり種別で分ける (`OnAirState.getTabs()`)。タブの識別子は `region:<地域 id>` / `type:<ChannelType>` で、地域は `ScheduleChannleItem.region` から求める (放送局一覧の取得を待たずに済む)。番組情報が空で地域を判定できない間は従来どおり放送波種別で表示する
    - 放送局を**系列別**にもまとめられるようにした (日テレ系・TBS 系… / 独立系)
        - 判定は放送波の **BIT (Broadcaster Information Table, PID `0x0024` / table_id `0xC4`)** に載る **系列識別 (`affiliation_id`)** を使う。局名の推測やリモコンキー ID からの推定はしない
        - `aribts` の `TsSectionParser` は BIT に対応していないため、TS パケットの分解とセクション組み立てだけ自前で行う (`src/model/channel/BitParser.ts`)。記述子の解析は `aribts` の `TsDescriptors` に任せ、`extended_broadcaster_descriptor` (tag `0xCE`, `broadcaster_type = 1`) から `affiliation_id` と、その事業者が送出する `original_network_id` の一覧を取り出す。CRC_32 が合わないセクション・`current_next_indicator` が 0 のセクションは捨てる
        - **収集は受動収集のみ**。Mirakurun の API には系列情報が無く、BIT は TS を実際に受信しないと得られないため、以下の 2 経路で「録画・視聴のついで」に集める。チューナーを占有する能動スキャンは行わない
            - 録画・アップロードファイルの TS 解析 (`TsInfoAnalyzer` → `TsInfo.bitSections` → `VideoFileAnalyzeModel.saveTsInfo()`)
            - ライブ視聴の配信経路に挟んだ pass-through Transform (`BitCollectTransform`。`LiveStreamBaseModel` が `BroadcastTimeExtractor` の下流に接続する)
        - 収集結果は `channel_affiliation` テーブル (`networkId` + `affiliationId` の複合主キー) に保存する。クロスネット局のように複数系列に属する放送局があるため 1 対多で持ち、表示は**表示順が先の系列**にまとめる
        - `extended_broadcaster_descriptor` の `broadcasters[]` (= その事業者が送出する `original_network_id` の一覧) を対象に割り当てるため、**1 局分の受信で同一ネットワークの他局の系列も埋まる**ことがある。`broadcasters[]` が空の場合は、そのセクションに事業者が 1 つしか無いときのみセクションの `original_network_id` へ割り当てる (誤った割り当てを避けるため)
        - **BIT をまだ受信していない放送局は「未分類」** (`unknown`, order 99) になる。「独立系」(BIT が系列なしと明示した局) とは別扱いにして、収集済みかどうかが画面から分かるようにしている
        - `ChannelItem` / `ScheduleChannleItem` に `affiliation` を追加し、`ChannelApiModel` / `ScheduleApiModel` が付与する (`api.yml` の `BroadcastAffiliationItem`)。判定は `BroadcastAffiliation` (`IBroadcastAffiliation`) が DB から読んだ索引を引く。Operator (録画解析) が書いた結果を Service (API) へ反映するため、索引は **60 秒の TTL 付きキャッシュ**にして API の入口で `updateCache()` を呼ぶ
        - 系列識別 → 系列名の対応表は ARIB TR-B14 第五編に基づく (`0x00` NHK総合 / `0x01` NHK Eテレ / `0x02` 日テレ系 / `0x03` TBS 系 / `0x04` フジテレビ系 / `0x05` テレビ朝日系 / `0x06` テレビ東京系 / `0x07` 独立系)。表に無い値は「その他 (系列 ID: n)」として値ごと表示するので、実データで想定外の値が出たらここに追記する
        - UI は**番組表・放映中それぞれの 3 点リーダーから「地域別 / 系列別」を切り替える** (既定は地域別)。設定は共通 (`ISettingValue.channelGroupingType`) なので、どちらの画面で変えても両方に反映される
            - 番組表: `GuideMainMenu.vue` に切り替え項目を追加。切り替えると表示中の放送局が属する新しいグループ (`/guide?affiliation=<系列 id>`) へ移動する。絞り込みは地域別と同じくクライアント側フィルタ (`GuideState.filterSchedules()`)
            - 放映中: `ChannelGroupingMenu.vue` (共通コンポーネント) を `TitleBar` の menu スロットに置く。タブ識別子は `affiliation:<系列 id>` (地域別は従来どおり `region:<地域 id>`)
            - サイドバーの番組表リンクも軸に追従する (`NavigationState.getChannelGroups()`)。`GuideRouteUtil` は `affiliation` も引き継ぐので、時刻移動や単局表示への遷移で絞り込みが外れない
        - テストは `test/ut/bit-parser.test.js` (合成した BIT セクションの解析) と `test/ut/broadcast-affiliation.test.js` (系列判定・収集の割り当て規則) に固定した

    - 番組表 (`/guide`) の操作性を修正・強化した
        - **スクロールできなくなっていた回帰を修正**: Vuetify 4 のユーティリティ (`.overflow-auto` 等) は `@layer vuetify-utilities.helpers` の中で定義されており、**レイヤ外の scoped CSS に必ず負ける**。`Guide.vue` の `.program-wrap` が `overflow: hidden` を指定していたため番組表がまったくスクロールしなくなっていた (Vuetify 2 時代はユーティリティ側が `!important` だったので勝てていた)。同じ書き方をしている箇所を足すときは注意する
        - **無限スクロール**: 番組表の末尾付近まで縦スクロールすると次の時間帯を追加読み込みする (`GuideState.appendGuide()` / `Guide.vue` の `loadMore()`)。表示中の放送局にだけ番組を追加し、境界をまたぐ番組は programId で重複排除する。上限は 8 日分 (`MAX_TIME_LENGTH`)、単局表示 (週間番組表) は 8 日固定なので対象外
        - **時刻移動をカレンダー UI に変更**: `GuideTimeSelector.vue` (ヘッダのカレンダーアイコン) と `GuideDaySelectDialog.vue` (タイトルクリック) を `v-date-picker` + 時刻選択に置き換えた。旧実装は `v-select` の項目を `{ text, value }` で渡していたため **Vuetify 3 以降では項目名が空欄になって選べなかった** (Vuetify 3 の既定の item-title は `title`)
        - **表示条件を落とさないようにした**: 時刻移動・単局表示への遷移で `type` / `region` / `channelId` が消えていた (地域別番組表で日付を変えると全放送波に戻る等)。`client/src/util/GuideRouteUtil.ts` にクエリ組み立てを集約し、各遷移で引き継ぐ
        - **特定局の週間番組表**: 番組表の放送局名をクリック → ダイアログの「週間番組表」ボタンで `/guide?channelId=<id>` (8 日分) を開く。従来からある機能だが「番組表」という名前で分かりにくかったため改名し、時刻・地域の条件も引き継ぐようにした
    - 過去の番組表データの保存期間を設定できるようにした (`epgRetentionTime` / `epgDeleteIntervalTime`)
        - `epgRetentionTime` は終了した番組を残す時間 (時間単位)。`0` で従来どおり順次削除、**`-1` で無期限保存**。`epgDeleteIntervalTime` は削除の実行間隔 (分、省略時は `epgUpdateIntervalTime` と同じ)
        - **EPG の全件更新は番組テーブルを全削除してから入れ直す**ため、保存期間を設定した場合は全件更新時の削除条件も変える必要がある (`ProgramDB.insert()` の `ProgramKeepOption`)。「現在時刻以降に終了する番組 (入れ直す分)」と「保存期間を過ぎた番組」だけを消し、保存期間内に終了した過去番組は残す
        - Mirakurun は終了した番組を返さないため、無期限保存にしても過去に遡って埋まるわけではない (設定した時点以降に溜まっていく)
    - Vuetify 4 移行で壊れていた選択リスト (`v-select`) をまとめて修正した
        - Vuetify 4 の `v-select` は `:items` の各要素の **`title`** を表示ラベルに使う (既定 `item-title="title"`)。Vuetify 2 時代の `{ text, value }` のままだと `title` が無いためアイテムオブジェクト自体が文字列化され、**全選択肢が同じ表示 (`[object Object]`) になって「同じ行が二重に並ぶ」ように見える**
        - あわせて Vuetify 3 以降で発火しない `v-on:change` を `v-on:update:model-value` へ置き換えた。「放映中」「番組表」の視聴ダイアログでは、これが原因で配信方式を変えても画質リストが更新されていなかった
        - 影響範囲は視聴ストリーム選択 (放映中 / 番組表 / 録画詳細)・録画検索フィルタ・ルール検索・手動予約・アップロード・エンコード追加。**新しく選択肢を作るときは必ず `{ title, value }` で書くこと**
        - **`plugins/vuetify.ts` の `defaults` で `itemTitle: 'text'` を全 `v-select` / `v-autocomplete` / `v-combobox` に効かせていたのを削除した**。移行初期に Vuetify 2 の `{ text, value }` を延命するために入れた設定で、選択肢を `{ title, value }` に直したあとも残っていたため、`item-title="title"` を明示していない箇所 (視聴ストリーム選択ダイアログの画質リスト等) が `[object Object]` 表示のままだった。既定値 (`'title'`) に戻したので **`item-title` は原則書かなくてよい**
    - 録画詳細画面にシリーズ情報と関連録画を表示するようにした (`client/src/components/recorded/detail/RecordedDetailSeries.vue`)
        - `GET /api/series/mappings/{recordedId}` でシリーズ紐付けを引き、`GET /api/series/{seriesId}` の詳細 (クール・話数・放送種別・外部辞書 ID) をチップで表示する。アイキャッチは `GET /api/series/{seriesId}/image` (Annict 由来)
        - 同じシリーズの録画済み一覧を「関連リスト」として並べ、件数が多い場合はシリーズ詳細画面へ誘導する
        - ジャンルと録画タグもチップ表示にした (`RecordedDisplayData.display.genreItems` / `tags`)。表示は `featureFlags.seriesLibrary` でゲート (opt-out) し、シリーズ未紐付けの録画では何も出さない
        - サーバ側 API の追加は無し (既存エンドポイントの再利用のみ)
    - 放送局ロゴを表示するようにした
        - 録画一覧 (小 / 大カード・テーブル)・録画詳細・番組表の放送局ヘッダで、局名の横にロゴを出す (`GET /api/channels/{channelId}/logo`)
        - 番組表のヘッダは**ロゴと局名を横 1 行**に並べる (`client/src/components/guide/Channel.vue`)。ロゴは `max-width: 40%` + ヘッダ高までに収め、局名は残り幅で `text-overflow: ellipsis`
        - `hasLogoData` が false の局と、画像取得に失敗した局は**従来どおり局名のみ**にフォールバックする。番組表は局数が多いため `loading="lazy"` で遅延読み込みし、失敗した局 id をコンポーネント側で覚えて再要求しない
    - エンコード設定を「プリセット表 + 一括有効化フラグ」方式にした (`src/util/EncodePresets.ts`)
        - 軸は **ハードウェア (software / qsv / vaapi / nvenc / qsvencc / nvencc / vceencc) × コーデック (h264 / hevc) × 画質 (1080p / 720p / 480p / 240p) × 用途 (録画エンコード / ライブ HLS / 録画ストリーミング)**。`config.yml` に `encodePresets` を書くと該当する組み合わせの `encode` / `stream.profiles.*` が自動生成される
        - `qsvencc` / `nvencc` / `vceencc` は **rigaya 氏製の QSVEncC / NVEncC / VCEEncC** を使う。実行ファイルパスは `config.yml` の `qsvencc` / `nvencc` / `vceencc` (省略時は PATH 上のコマンド名、`EncoderModel` が環境変数 `QSVENCC` / `NVENCC` / `VCEENCC` として `config/enc.js` へ渡す)。配信は「rigaya 系エンコーダ → パイプ → ffmpeg で remux」の 2 段構成 (`cmd` に `|` を含むためシェル経由で実行される)
        - **rigaya 系 CLI は 3 ツールで完全に共通ではない**ので分岐が必要。`--vpp-deinterlace` は QSVEncC/NVEncC のみ (かつ `--interlace tff`/`bff` の指定が前提) で VCEEncC には無い → VCEEncC は共通オプションの `--vpp-yadif` を使う。`--strict-gop` も VCEEncC には無い。`--closed-gop` というオプションは 3 ツールいずれにも存在しない。コンテナ指定は `--output-format` (`--format` は無い)。アスペクト比追従リサイズは `--output-res -2x<height>` (`preserve_aspect_ratio` に `input` という値は無い)
        - 不正な `hwaccel` / `codecs` / `qualities` / `targets` はテーブル引きが `undefined` になって起動時に落ちるため、`expand()` で未知の値を捨てて既定値へフォールバックする
        - **完全に opt-in**。`encodePresets` を書かなければ挙動は一切変わらない。優先順位は「手書き優先」で、`encode` / `stream.profiles.live` / `recorded.ts` / `recorded.encoded` の**セクション単位**に判定する (旧形式 `stream.live` / `stream.recorded` の手書きも尊重する)
        - ライブ HLS のプリセットは `%streamFileDir%` を含まない (in-memory 配信のまま)、録画ストリーミングの HLS はディスク方式 (字幕対応) を維持する。`doc/streaming-refresh.md` の 2 モードの区別を壊さないこと
        - `config/enc.js.template` に VAAPI (AMD / Intel) プリセットを追加。テンプレートの HW 別コメントアウトの塊はプリセットで置き換えられる分を削除した (有効な設定値は変更していない)
        - **`config.yml` の `encodePresets` (入力フラグ) と API 応答の `Config.encodePresets` (クライアント向けの解決済み一覧) は同名だが別物**なので混同しないこと
        - 詳細は `doc/conf-manual.md` の `encodePresets` の項、テストは `test/ut/encode-presets.test.js`
    - 依存パッケージを更新 (サーバ / クライアント両方)
        - TypeScript 5.9 → 6.0 系。あわせてクライアントの `tsconfig.json` から TypeScript 7.0 で廃止予定の `baseUrl` を削除し、`paths` を tsconfig 相対 (`./src/*`) に変更
        - ESLint 8 → 10 系へ移行。旧 `.eslintrc.json` を廃止し Flat Config (`eslint.config.mjs`) に移行、`@typescript-eslint/*` は統合パッケージ `typescript-eslint` 8 系に置き換え。lint スクリプトも v9 以降で廃止された `--ext` を削除 (`eslint --fix src/`)
            - ESLint 10 の recommended で追加された `no-useless-assignment` / `preserve-caught-error` は既存コードの記述を維持するため無効化。`@typescript-eslint/no-require-imports` も `swagger-ui-dist` の `require()` を許可するため無効化
        - `eventsource` 2 → 4 系 (default export が廃止されたため `import { EventSource } from 'eventsource'` に変更、`@types/eventsource` は本体同梱の型定義に置き換え)、`js-yaml` 4 → 5 系、`typeorm` 1.0 → 1.1、その他 axios / socket.io / vuetify / vue-router / hls.js / sass / vite 系などをマイナー更新
        - `better-sqlite3` は package.json のみ 13.0.1 表記で lockfile と typeorm の peer (`^12`) に矛盾していたため 12.11.1 に揃えた (npm install が ERESOLVE で失敗する状態だった)
        - 本体が型定義を同梱するようになった `@types/{js-yaml,mkdirp,file-type,socket.io,hls.js,socket.io-client}` を削除
        - `file-type` 16 → 22 系 (ASF パーサの無限ループ脆弱性 GHSA-5v7r-6r5c-r473 の修正が 22 系のみのため)。22 系は ESM 専用だが Node.js 22.12 以降の `require(ESM)` により CommonJS ビルドのままロードできる。API 名変更に伴い `fileType.fromFile()` → `fileTypeFromFile()` に修正 (`src/model/api/video/VideoApiModel.ts`)
        - `uuid` (mirakurun → jsonrpc2-ws 経由の間接依存) を overrides で `^11.1.1` に固定し GHSA-w5hq-g745-h8pq を解消
        - 見送った更新: `url-join` 5 / `inversify` 8 (ESM 専用かつ `require(ESM)` 時に API 互換性の確認が必要)、`vue-facing-decorator` 4 (全クラスコンポーネントに影響)、`typescript` 7 (typescript-eslint 8 の peer が `<6.1.0`)、`aribts` (npm の latest タグが現行より古い)
        - `npm audit` に残る 10 件 (high) は `mirakurun` パッケージ経由の間接依存 (`brace-expansion` / `js-yaml` 4 系) で、いずれも API 非互換な修正版しか存在せず対処不可。EPGStation 側から実行されないコード (redoc / mirakurun 本体) か、静的な glob パターンにしか使われないため実害はない
        - `overrides` の `express-openapi.glob: ^7.0.0` は維持する必要がある。glob 10 以降の `globSync()` は Windows でパス区切りが `\` になり、`fs-routes` が組み立てる API のルートパス (`src/model/service/api/` のディレクトリ構造 = URL パス) が壊れるため
    - シリーズ判定を「対象を絞って実行」「1 件だけ実行」できるようにし、判定過程を画面とログから追えるようにした
        - **未シリーズ化のみ / 直近 N 件のみのバックフィル** (`POST /api/series/backfill` の `onlyUnlinked` / `latest`): サーバー設定 > シリーズ管理タブのチェックボックスと件数入力から指定する。`onlyUnlinked` は `IRecordedDB.findForSeriesBackfill()` の SQL で `recorded_series_link` に無い録画だけに絞る (走査自体を減らす。従来はループ内でスキップしていたためドライランでは効いていなかった)。`latest` は `findSeriesBackfillFloorId(count)` で直近 N 件の下限 id を求め、そこから昇順に処理する
        - **直近 N 件の実行は「部分実行」扱い**で、ドライランと同じくメモリ上の状態で完結させ `IAppSettingDB` の再開カーソル (`seriesBackfill`) を書き換えない。全件バックフィルの続きが失われないようにするため
        - **録画 1 件だけのシリーズ判定** (`POST /api/series/analyze/{recordedId}`): 録画詳細画面の「シリーズ判定を実行」ボタンから叩く。`SeriesBackfillManageModel.analyze()` が Operator 側で `SeriesResolver.resolve()` を 1 件分だけ実行し、結果 (シリーズ・話数・サブタイトル・判定方法・確度) と判定過程を返す。シリーズ未紐付けの録画でもボタンは出る
        - **判定過程のトレース**: `ISeriesResolver.resolve(recording, trace?)` に収集器を渡すと、放送予定照会 → エイリアス辞書 → 作品辞書 → LLM → 類似度スコアリングの各ステップについて「入力・戻り値の要約・確定したか・生の戻り値 (JSON)」を記録する。**トレースは省略可能**で、渡さないときの挙動は従来どおり (バックフィル本体はコスト増を避けるため渡さない)
        - 結果は `SeriesAnalyzeDialog.vue` のポップアップに表を出し、行ごとに「生データ」を展開できる。同じ内容は Operator のログにも 1 ステップ 1 行で出る
    - 外部メタデータへの問い合わせをログから追えるようにした (コメントが取れない等の切り分け用)
        - `ProviderHttpClient` にロガーを注入し、リクエスト (メソッド・URL・試行回数)、レスポンス (ステータス・所要時間・バイト数)、429 のリトライ待ち、4xx の本文冒頭、試行を使い切った失敗を出すようにした。URL は 300 文字で切り詰める (Wikidata の SPARQL 対策)。`ILoggerModel` は `@optional()` なので未注入でも動く
        - `SyobocalTitleDictionary.fetchComment()`: 連携が無効でスキップした場合・TitleItem は返ったがコメントが空の場合を区別してログに出す (件数・レスポンスサイズ・URL 付き)。取得できた場合は文字数を出す
        - `SeriesMetadataFiller.fill()`: 作品コメントの結果を常に集計して出す (`filled/fetched` に加え、**しょぼいカレンダー TID が無くて引けなかった件数**と**1 回の上限 100 件を超えて次回へ繰り越した件数**)。コメントが埋まらない原因が「連携無効」「TID 未確定」「上限」のどれなのかを切り分けられる
        - `SyobocalProgramLookup`: 放送予定の取得件数 (ChID・Range・バイト数) を info、連携無効・ChID 未解決・該当放送なし・確定した TID / 話数 / サブタイトル / コメント長を debug で出す
    - しょぼいカレンダーの放送予定照会 (ProgLookup) が実質使えていなかったのを直した
        - **同梱チャンネルマップ (`SyobocalChannelMapData`) を実データから作り直した**。従来は東京キー局 7 局だけを収録していたうえ、**ChID も networkId も誤っていた** (ChID は `3=日テレ / 5=テレ朝 / 6=TBS / 8=フジ` としていたが、しょぼいカレンダーの実際の割り当ては `3=フジ / 4=日テレ / 5=TBS / 6=テレ朝 / 8=tvk`。networkId も 7 局すべて `32736` = NHK総合・東京の値になっていた)。このため放送予定照会がほぼ全件で `no ChID` となり、**放送回コメントもサブタイトルも一切入らない**状態だった
        - ChID は `ChLookup` (`https://cal.syoboi.jp/db.php?Command=ChLookup`)、networkId / serviceId は実機の `channel` テーブルから起こし、**地上波・BS・CS 110 度の 124 局**を収録した。地上波の networkId は放送事業者ごとに全国一意なので、収録した値はそのまま他環境でも使える
        - しょぼいカレンダー未登録の県域局 (福島中央テレビなど) は**意図的に載せない**。これらは従来どおり系列 (BIT) のキー局の放送予定で代用する
        - `SyobocalProgramLookup.KEY_STATION_CH_ID` も同じ誤りを持っていた (`ntv:3, ex:5, tbs:6, cx:8`) ので `ntv:4, ex:6, tbs:5, cx:3` に修正した。BIT が取れている環境では**キー局代用が別局の番組表を引いていた**
        - 検証: 実データで TOKYO MX (ChID 19) / MBS (ChID 48) の録画が確度 0.98 (開始時刻一致) でシリーズ・話数まで確定するのを確認済み。テスト `test/ut/syobocal-channel-map.test.js` にキー局の ChID 対応と ChID / networkId+serviceId の一意性を固定した
    - しょぼいカレンダーへのアクセス間隔を上げ、429 を受けたら自動で広げるようにした
        - しょぼいカレンダーは Cloudflare のレート制限が厳しく、既定の 250ms 間隔では **429 (error 1015)** を返す。`ProviderHttpClient.HOST_MINIMUM_INTERVAL_MS` でホスト別の最小間隔を持たせ、`cal.syoboi.jp` は 1500ms にした
        - さらに 429 を受けたホストは以後の最小間隔を 2 倍 (上限 10 秒) に引き上げる。同じ同期の続きで叩き続けて弾かれ続けるのを防ぐ。呼び出し側が `option.minimumIntervalMs` を明示した場合はそちらが優先される
    - 作品コメントの取得が 1 回では終わらない問題に対処した
        - 1 回の `SeriesMetadataFiller.fill()` で取りに行く上限を 100 → 300 件に引き上げ、**繰り越しが残っていれば 10 分後に続きを自動実行する** (最大 20 回)。作品コメントは TID ごとに 1 リクエスト必要で、レート制限もあるため 1 回では全件取り切れず、従来は利用者が手動実行を繰り返すしかなかった
        - `SeriesMetadataFillResult` (= `POST /api/series/refresh-metadata` の応答) に `commentFetched` / `commentFilled` / `commentPending` / `commentSkippedNoTid` を追加し、シリーズ一覧の再取得ボタンのスナックバーに「コメント N 件取得、残り M 件」を出すようにした
    - 続編 (第 2 期など) を放送時期で選び分けるようにした
        - **局によっては期の表記を送出しない** (例: 福島中央テレビの「株式会社マジルミエ[字]」)。しょぼいカレンダーは期ごとに別 TID を持ち、正式タイトルは「株式会社マジルミエ」「株式会社マジルミエ(第2期)」なので、タイトル照合だけでは**常に期表記の無い第 1 期に当たってしまう**。放送予定照会が引けない局ではこれを覆せず、2026 年 7 月放送の第 2 期が 2024 年秋の第 1 期に紐づいていた
        - `WorkDictionary` が「期表記を落とした基本キー」(`SeriesNormalizer.seasonBaseKey()`) で同じ作品の全期をグループ化し、`lookup(title, airedAt)` に録画の放送日時を渡すと**その日時が放送期間に入る期へ差し替える**。放送期間は しょぼいカレンダーの初回放送年月 + 総話数分の週 + 余裕 6 週で見積もる。期間に入る期が 1 つに定まらない場合・放送日時を渡さない場合は従来どおり
        - **再放送 (`parsed.airType === 'rerun'`) では放送日時を渡さない**。第 1 期の再放送が第 2 期の放送期間に入って誤判定するため
        - 判定順は変えていない。放送予定照会 (`SyobocalProgramLookup`) が引ける局ではそちらが先に確定するので、これはしょぼいカレンダー未登録の局を救う後段の判定になる
        - `ISyobocalTitleDB.listSeasons()` を追加 (TID・照合キー・初回放送年月・総話数)。バックフィルのドライラン (`SeriesBackfillManageModel.decide()`) も同じ条件で放送日時を渡す
    - 系列を同梱データで補い、遅れ放送の話数を系列キー局の放送予定から確定できるようにした
        - **系列の同梱データ** (`src/model/channel/BroadcastAffiliationData.ts`): 系列は BIT (PID 0x0024) の受動収集のみだったため、**まだ受信していない局は「未分類」のまま**で、番組表の系列別グルーピングも、しょぼいカレンダー未登録局のキー局代用も機能しなかった (実環境では `channel_affiliation` が 0 件だった)。公知の系列を同梱データとして持ち、BIT が無い局だけこれで補う。**BIT を受信済みの局は常に BIT が優先**される (実際の送出が唯一の正)
        - 同梱データは 2 段構え。**`BROADCAST_AFFILIATION_BY_NETWORK_ID`** が networkId → 系列識別 (ARIB TR-B14 の affiliation_id) の実測値 127 局分 (実機の `channel` テーブルから起こしたもの)、**`BROADCAST_AFFILIATION_BY_NAME`** が放送局名 → 系列の全国データ 129 局分。後者は Wikipedia の各ニュースネットワーク (NNN / JNN / FNN / ANN / TXN) と全国独立放送協議会の加盟局一覧から起こしており、**地上波の民放全社を網羅する**ため、実測値に無い地域の局でも局名から系列が付く
        - 局名の照合は「正式名称の含有一致 (長い名前から) → 略称の完全一致」の順。EPG の局名にはサブチャンネル番号が付く (「福島中央テレビ1」) ため含有一致にしているが、**「大分放送」と「大分朝日放送」のように一方が他方を含む組み合わせがある**ので必ず長い名前から照合する。略称 (3 文字程度) は偶然一致しやすいので完全一致のみ (末尾のサブチャンネル番号は落として比較)
        - `BroadcastAffiliationTarget` に `name` を追加し、`ChannelApiModel` / `ScheduleApiModel` / `SyobocalProgramLookup` が局名を渡す
        - ケーブル・コミュニティ局は系列を持たないため収録しない。実データでは地上波の実局はすべて分類され、未分類として残るのはケーブル局と (このフォークで `NW*` 扱いになっている) 衛星チャンネルだけになった
        - **遅れ放送の話数解決** (`ISyobocalProgramLookup.lookupDelayed()`): しょぼいカレンダー未登録の県域局はキー局の数日後に同じ作品を流すため、同時刻の照合 (`lookup()`) では拾えない。**作品 (TID) が確定していれば**キー局の放送予定を `ChID` + `TID` で絞って引き、録画時刻より前で最も近い放送をその回とみなす。遅れ日数が一定でなくても (2 週遅れ・特番による飛び) 追える。遡る範囲は 28 日、応答は 1 作品分なので軽い
        - 呼び出しは `SeriesResolver.linkToWork()` の話数解決の**最後**。「放送予定の話数 → タイトルの話数表記 → サブタイトル逆引き → 遅れ放送」の順で、前段で決まっていれば外部照会は行わない。遅れ放送で確定した場合は `airType` を `delayed` にする
        - 検証: 福島中央テレビ (しょぼいカレンダー未登録・日テレ系) の「株式会社マジルミエ[字]」4 件が、キー局 (日本テレビ) の放送予定から第 1〜4 話 + サブタイトルまで確定するのを実データで確認した (6 日遅れのネット)
    - NHK 系の「番組名（17）」形式の話数を読めるようにした
        - NHK 総合 / Eテレは話数を括弧だけで表す (「アニメ　アオアシ（１７）東京都リーグ第７節…」)。従来の括弧付き話数のパターンは**前に空白を要求していた**ため、この表記では話数が取れず、正規化キーにも括弧数字とサブタイトルが残っていた (「アオアシ(17)東京都リーグ第7節 多摩体育大学附属高校戦」) 。空白なしでも拾うようにし、`SeriesNormalizer` の話数抽出・末尾除去の双方に効かせた
        - **「(2024)」のような年号は話数と取り違えない** (19xx / 20xx の 4 桁を除外)。また括弧数字は年号・版数と紛らわしいため、話数抽出の優先度は最下位にしてある (「第3話」等の明示的な表記があればそちらが勝つ)。`(HDマスター版)` のような版の違いは従来どおりシリーズ名に残る
        - 効果: 放送予定が引けない再放送枠でも話数が付くようになった (例: Eテレの「アオアシ（１７）」の再放送が第 17 話 + サブタイトルまで確定)
    - **NHK の総合 / Eテレを放送局名で決め直すようにした**
        - ARIB 上は `0x00` = NHK総合 / `0x01` = NHK Eテレ だが、**実際の送出では Eテレの BIT にも `0x00` (NHK総合) が入っている環境がある** (NHK を 1 事業者として扱っているため)。BIT を受信済みの環境ではそれが優先されるので、Eテレの録画が NHK総合と判定され、しょぼいカレンダーの問い合わせ先が ChID 1 (NHK総合) になって放送予定を引けなかった
        - 実例: NHK Eテレ福島の「アニメ　魔入りました！入間くん４（１８）…」が `系列キー局 ChID 1 で代用、その日の放送予定 2 件に開始時刻の一致なし` で落ちていた (正しくは ChID 2)
        - `BroadcastAffiliation.getAffiliation()` で、NHK と判定された局に限り局名 (`Eテレ` / `教育` / `総合`) から決め直す。**民放には手を触れない** (BIT の系列識別が正しく入っているため)
    - 放送予定照会が「該当なし」になった理由を画面とログから追えるようにし、失敗を掴んだままにしないようにした
        - **XML 以外の応答を「該当なし」と誤認しないようにした** (`SyobocalXml.assertSyobocalResponse()`)。しょぼいカレンダーは Cloudflare のレート制限 (error 1015) やメンテナンス時に XML ではなく HTML を返すが、`xmlItems()` はそれを黙って空配列にするため**正常な「その日は放送なし」と区別が付かなかった**。ルート要素 (`ProgLookupResponse` 等) と `Result/Code` (200 / 404 のみ正常) を検証し、それ以外は取得失敗として上位へ伝える。放送予定照会・作品辞書の同期・作品コメント取得のすべてに適用
        - **0 件の結果はキャッシュしない**。従来は一時的な失敗で空になった結果も 6 時間キャッシュしていたため、一度失敗すると復旧まで同じ局が延々と「該当なし」になっていた
        - **`ISyobocalProgramLookup.lookup()` の戻り値に理由を付けた** (`{ match, detail }`)。「系列キー局 ChID 2 で代用、その日の放送予定 11 件から特定」「…11 件に開始時刻の一致なし (キー局代用時は開始時刻がほぼ一致する放送のみ採用)」のように、**どの ChID を引いて何件返ったか**がシリーズ判定のトレース (ポップアップ) に出る。引けなかったときに原因を切り分けられないのが一番困るため

- **データ放送 (BML) に対応した**
    - **背景**: 従来は映像・音声・字幕・実況コメントまでは表示できても、天気・番組連動クイズ・ニュース速報などのデータ放送 (BML) は一切表示できなかった
    - **BML ブラウザは [tsukumijima/web-bml](https://github.com/tsukumijima/web-bml) (otya128/web-bml のフォーク、MIT License) を npm 依存として使う**: `"web-bml": "github:tsukumijima/web-bml#fea69f4526ee4acc66687019a1985643618be572"`。このフォークは**ビルド済みの `dist/` と型定義をリポジトリにコミットしている**ため、submodule も追加のビルド手順も無く `npm install` だけで使える (ルートと `client/` の両方の package.json に依存を追加している)。サーバは `web-bml/worker` (DOM 非依存のエントリ) から `decodeTS` を、クライアントは `web-bml` から `BMLBrowser` / `AribKeyCode` を import する。実装方針は [KonomiTV (tsukumijima/KonomiTV)](https://github.com/tsukumijima/KonomiTV) の `LiveDataBroadcastingManager` を参考にした
    - **映像は EPGStation の DPlayer、web-bml は BML の描画専用**: web-bml が持つ ffmpeg エンコード機能・koa サーバは使わない。映像は引き続き DPlayer が再生するため、二重エンコードが起きず実況コメント・ARIB 字幕・シーク UI といった既存機能をそのまま使える
    - **データ放送用に TS をもう 1 本引く**: ライブは Mirakurun の同一サービスストリームをもう 1 本開き、録画は録画ファイルをプロセス内で `fs.createReadStream` して直接読む (どちらも HTTP は経由しない)
    - **サーバ側 (`src/model/service/dataBroadcasting/`)**
        - `webBml.ts` — `web-bml/worker` の `decodeTS` と `ResponseMessage` 等の型を薄く re-export するだけのモジュール。テストは `__setDecodeTSForTest()` でスタブに差し替える
        - `DataBroadcastingManageModel.ts` — WebSocket 1 本 = 1 ストリーム。同時接続数は既定 4 (`config.yml` の `dataBroadcasting.maxStreams`) を超えると最も古い接続を閉じる。decodeTS の Transform は下流を持たないため `resume()` で流し切る。backpressure 対策として `ws.bufferedAmount` が 8MB を超えている間は `moduleDownloaded` 以外のメッセージを間引き、32MB を超えたら切断する
        - `DataBroadcastingWebSocketServer.ts` — npm の `ws` を `noServer: true` で使い、`ServiceServer` が作った http/https サーバの `upgrade` イベントに相乗りする。**パスが `<subDirectory>/api/dataBroadcasting/ws` でないリクエストの socket には一切触れない** (同じ upgrade イベントを socket.io と共有しているため、無関係な socket に触ると socket.io のハンドシェイクが壊れる)。`auth.enabled` が有効なときは `SocketIOManageModel` と同じ方式でセッション Cookie を検証する
        - `DataBroadcastingParamParser.ts` — WebSocket の `?param=<JSON>` を手動で検証する。ライブは `{"type":"epgStationLive","channelId":<Channel.id>}`、録画は `{"type":"epgStationRecorded","videoFileId":<id>,"seek":<byte offset>}`
        - close code は `1008` (パラメータ不正) / `1011` (内部エラー) / `4000` (正常終了・同時接続数超過による追い出し)。ハンドシェイク前に弾く場合は `401` (未認証)
    - **クライアント側 (iframe は使わない)**
        - `BMLBrowser` は内部で closed な Shadow DOM を使うため EPGStation 本体の CSS と衝突しない。そのため iframe 隔離をやめ、BML ブラウザを直接 DOM に生成して DPlayer に組み込む方式にした
        - `client/src/util/DataBroadcastingManager.ts` — **Vue 非依存のプレーンクラス**。DPlayer インスタンスと接続パラメータを受け取り、BMLBrowser の生成・映像要素の移動・拡大縮小率の計算・WebSocket 接続・破棄を担う。**BMLBrowser 内部の JS-Interpreter が Vue のリアクティブ Proxy に包まれると壊れるため、Vue 側は必ず `markRaw()` で包んで保持する** (これが Vue コンポーネントではなくプレーンクラスに切り出している理由)
        - BMLBrowser は DPlayer の `player.template.videoWrap` の中に動的に挿入した `div.dplayer-bml-browser` (映像より下のレイヤー) に生成する
        - **映像要素を BML ブラウザの中へ物理的に移動するのが肝**。`bmlBrowser.getVideoElement()` が返す要素へ DPlayer の `player.template.videoWrapAspect` を `appendChild` する。`load` と `invisible: false` で BML 内へ移動し、`invisible: true` と破棄時に DPlayer へ戻す
        - データ放送は 960×540 か 720×480 の固定サイズなので、`transform: scale()` と CSS カスタムプロパティ (`--bml-browser-scale-factor-width` / `-height`) で親のサイズに合わせる。720×480 のときは 16:9 へ矯正する倍率も掛ける。`ResizeObserver` で `videoWrap` を監視する。CSS は `client/src/App.vue` のグローバルスタイルに `.dplayer-bml-browser` として定義している (動的に挿入される要素のため scoped では効かない)。**背景色は指定しない** (BML 文書側が背景を持つため、塗ると映像に重ねて一部だけ表示するコンテンツで透過すべき領域が潰れる)
        - サーバから WebSocket で受け取ったメッセージは、そのまま `bmlBrowser.emitMessage(msg)` へ渡すだけ
        - **ARIB のデータ放送は起動直後 `invisible` (非表示) で、d ボタンを押して初めて表示される**。EPGStation では「データ放送を有効にする」操作自体が表示の意思表示なので、`load` 後に**最初の 1 回だけ自動で d (`AribKeyCode.DataButton`) を送る**
        - **双方向データ放送 (IP 通信) はサーバ側にプロキシ API が無いため無効化している** (`isIPConnected(): 0` / `getConnectionType(): 403`)。将来サーバ側を実装したら差し替えられるよう TODO コメントを残してある
        - `epg.tune` (データ放送からのチャンネル切り替え) は networkId + serviceId で EPGStation の channel を引いて視聴画面へ遷移する
        - `greg` (受信機の電源を切るまで持続するメモリ) は sessionStorage に 64 要素で保持する
        - `client/src/components/dataBroadcasting/DataBroadcastingRemote.vue` — リモコン UI (d / カラー 4 色 / 十字 / 決定 / 戻る / 数字)。web-bml の `AribKeyCode` を使い `bmlBrowser.content.processKeyDown/processKeyUp` へ送る。数字キーは BML が数字キーを使っているとき (`usedkeylistchanged` で判定) のみ有効
        - `client/src/components/dataBroadcasting/DataBroadcastingMenu.vue` — 3 点リーダーの ON/OFF。localStorage (`isEnableDataBroadcasting`、**既定 false**)
        - 組み込みは `client/src/components/video/BaseVideo.ts` が軸。`getDataBroadcastingParam()` (既定 `null`) を各 video コンポーネントが実装する。ライブ系は `channelId` から、録画系は `videoFileId` + シーク位置から作る
        - 録画の `seek` は `videoFile.size × (再生位置秒 / 総再生時間秒)` の概算バイト位置。**再生位置が大きく飛んだ (シークした) ときは Manager ごと作り直して WebSocket を張り直す**
        - BML 用フォントは `client/public/fonts/bml/` にコミットしてある (tsukumijima/web-bml 同梱の Kosugi / KosugiMaru)。Vite が `client/dist/fonts/bml/` へコピーする
    - **ビルド・設定**: 追加のビルド手順は無い。`npm run all-install` → `npm run build` (従来通り `build-server && build-client`) だけ。機能フラグ `featureFlags.dataBroadcasting` (opt-out、未指定は有効)。`config.yml` の `dataBroadcasting.maxStreams` (既定 4) で同時接続数の上限を変更できる
    - **検証済みのこと / 未検証のこと**
        - 実 Mirakurun のライブ TS (NHK 総合福島) を 40 秒流し、サーバ側の `decodeTS` が `moduleDownloaded` / `pmt` / `moduleListUpdated` / `pcr` / `esEventUpdated` / `bit` / `programInfo` を出すことを確認済み
        - そこで得た実データを `BMLBrowser` (EPGStation と同じオプション) へ流し込み、ヘッドレスブラウザで **NHK 福島のデータ放送が正しく描画されることをスクリーンショットで確認済み** (解像度 960×540 / profile A)。d ボタン送出前は `invisible: true`、送出後に描画される挙動も確認した
        - **EPGStation の実画面 (DPlayer と組み合わせた状態) での表示・映像プレーンの移動・拡大縮小の見た目は未検証**
        - 双方向データ放送 (IP 通信) は未対応
        - ワンセグ (profile C) など 16:9 以外の解像度での見た目は未検証
    - **テスト**: `test/ut/data-broadcasting-manage-model.test.js`、`test/ut/data-broadcasting-param-parser.test.js`

- **サーバー設定画面を中心に、スマホ・タブレットでの表示崩れを直した（レスポンシブ対応 フェーズ1）**
    - **背景**: 雲形などの一括編集テーブルやタブがデスクトップ幅固定で作られており、スマホ・タブレットで開くと列が折り重なる・横スクロールが発生する箇所が多しあった（視聴画面は別作業で対応済みのため今回の対象外）
    - **共通方針**: 各 Vue コンポーネントに `get isMobile(): boolean { return this.$vuetify.display.smAndDown; }` を追加し、優先度の低い列を `v-if="isMobile === false"` で非表示にし、その内容を主列（タイトル等）の下に `text-caption` でキャプション表示する方式に統一した（既存の `SeriesAnalyzeDialog.vue` のパターンを踏袖）
    - **録画一覧 / 予約一覧 / ルール一覧**: `RecordedTableItems.vue` / `ReservesTableItems.vue` / `RuleTableItems.vue` で、放送局・内容・除外キーワード・ジャンルなどの列をスマホで隠し、主列の下にキャプションとして表示するようにした（`RecordedTableItems.vue` は `time`/`menu` 列幅も 600px 以下で縮めている）
    - **シリーズ一覧 / シリーズ詳細**: `Series.vue` のコンパクト表示で出所・クール・未視聴・容量列を、`SeriesDetail.vue` の一括編集テーブルで放送局・放送日時列をそれぞれスマホで隠し、タイトル下のキャプションにまとめた（話数・放送種別列は幅を縮めて残している）
    - **サーバー設定 (`SystemSetting.vue`)**: `v-tabs` に `show-arrows` を付けてタブが横スクロールできるようにした上で、以下を対応させた
        - ログインユーザー一覧・通知失敗履歴は、スマホでは表の代わりにカード一覧（`v-card` 縦並び）で表示する
        - 作品辞書検索結果はクール・話数・外部 ID 列をスマホで隠して作品名下にまとめ、エイリアス辞書は学習元・登録日時列（`colgroup` も含む）をスマホで隠す
    - **対象外**: 視聴画面（`WatchOnAir.vue` / `WatchRecorded.vue` / `WatchRecordedStreaming.vue` / `components/watch/*`）は既にダーク・ライト両モード対応済みのため今回の変更に含めていない

- **番組表以外の画面でもダーク/ライト両モードで色が破綻していた箇所を直した（レスポンシブ対応 フェーズ2）**
    - **背景**: 視聴画面 (`WatchLayout.vue` 等) は既に CSS 変数でテーマ対応済みだった一方、他の画面にはライトモードやダークモードのどちら一方だけを前提にした固定色 (`rgba(0, 0, 0, 0.06)` や固定のグレー・黄色) が残っており、もう一方のテーマではコントラスト不足や色の浮きが発生していた
    - **ページネーション (`MobilePagination.vue`)**: 無効ボタンの固定グレー `rgb(167 167 167)` を、Vuetify の非活性不透明度変数 `rgba(var(--v-theme-on-surface), var(--v-disabled-opacity))` に置き換えた（ライトモードでのコントラスト不足を解消）
    - **更新パネル (`UpdatePanel.vue`)**: コミット ID ・更新ログの背景だった固定の `rgba(0, 0, 0, 0.06)` を `rgba(var(--v-theme-on-surface), 0.06)` にし、ダークモードで背景がほとんど見えなくなっていたのを直した
    - **予約カード・検索結果カード (`ReservesCard.vue` / `SearchResultCard.vue`)**: 衝突・スキップ・重複の背景色が番組表 (`Guide.vue`) と違いライトモード配色固定だったため、番組表と同じ `isDark` 判定を追加して、ダークモード時は同じダークパレット (`#f6c90e` / `#717171`) を使うようにした
    - **対象外としたもの**: ジャンル別の固定色や番組表のチップ文字色など、すでにライト/ダーク両方の定義を持つもの (`Guide.vue`の`.ctg-*`等) や、背景画像に重ねるオーバーレイのようにテーマと無関係であるべき色 (チェックボックス背景の白丸、モーダルの暗幕など) は意図してそのままにしている

- **設定項目の定義を一本化し、実効値の決まり方 (既定値 → config.yml → 画面) を出所ごとに表示できるようにした**
    - **背景**: 従来は `IConfigFile` の型定義、`ConfigOverlay` の GUI 編集可能キー一覧、画面側のフォームフィールド定義 (旧 `client/src/util/ConfigFormFields.ts`) の 3 箇所に項目定義が分散しており、追加漏れや表記ゆれの原因になっていた
    - **単一定義元 (`ConfigSchema`)**: `src/model/config/ConfigSchema.ts` の `CONFIG_SCHEMA` (84 エントリ) を唯一の定義元とし、キー・ラベル・型・GUI 編集可否・再起動要否・秘密情報フラグをここから導出するようにした。`ConfigOverlay.ts` の `CONFIG_OVERLAY_FIELDS` も手書き配列を廃止し、`CONFIG_SCHEMA` の `editable === 'gui'` エントリから生成するだけになった
    - **項目の分類は 3 種**: `editable: 'gui'` + `fields` あり (画面の汎用フォームで編集) / `editable: 'gui'` + `customEditor: true` (`recorded` / `encode` / `stream` の 3 件のみ、専用 Vue コンポーネントで編集) / `editable: 'ymlOnly'` (config.yml でのみ設定)。この 3 つのどれにも当てはまらない項目 (`gui` なのに `fields` も `customEditor` も無い、定義漏れ) は `ConfigFormPanel.vue` が画面上部に「分類未定義の項目 (要確認)」として警告表示する
    - **`ymlOnly` の理由は 2 系統**: `YML_ONLY_REASON_CATEGORY` が `'safety'` (`selfReference` = DB 接続設定の自己参照、`authLockout` = 認証のロックアウト。恒久的に GUI 化しない、`dbtype` / `sqlite` / `mysql` / `postgres` / `auth` の 5 件) と `'notImplemented'` (`notYetWired` / `shadowedByAppSetting`。単に GUI 未実装で将来変わりうる、`https` / `uid` / `gid` / `notifications` / `metadataChannelMappingPath` / `metadataSharedDataUrl` / `metadataSharedDataUpdateIntervalMs` / `seriesStartup` / `dataBroadcasting` / `metadataDefaults` / `seriesDefaults` / `importDirs` / `encodePresets` / `urlscheme` / `kodiHosts` の 15 件) に分ける。画面もこの 2 グループを別パネルに分けて表示する
    - **実効値の 3 層**: 設定値は **既定値 (`Configuration.DEFAULT_VALUE`) → config.yml → DB オーバーレイ (画面からの変更)** の順に重ねて決まる。`Configuration` の読み込みは `applyMainConfigString()` に一本化し、`formatConfig()` が成功したときにだけ実効値のキャッシュと config.yml の生値スナップショット (`rawFileConfig`) を同時に差し替える (途中で失敗しても両者が食い違わない)
    - **出所判定はサーバー側で確定**: `GET` の `EditableConfig` に `provenance` (path → `'default' | 'file' | 'overlay'`) というマップを追加した。以前検討していた `raw` / `defaults` を丸ごと返してクライアント側で出所を再判定する方式は採らず、判定ロジックはサーバー (`AppSettingApiModel`) 側に閉じている
    - **画面はスキーマ駆動で描画**: `ConfigFormPanel.vue` が `ConfigSchema` を元に項目を描画し、各項目にサーバーが返す `provenance` に基づく出所バッジ (既定値 / config.yml / 画面で変更) を表示するようにした。旧 `ConfigFormFields.ts` は削除した
    - **秘密情報のマスク**: `AppSettingApiModel.maskConfig()` が API 応答を再帰的にマスクする。対象は ①`ConfigSchema` の `fields[].secret === true` が付いた path (`seriesLlm.apiKey` 等) ②キー名ベースの汎用マスク (`token` / `apiKey` / `secret` / `password` / `clientSecret`、ネストの深さを問わない。`ymlOnly` で `fields` を持たない `auth` / `mysql` / `postgres` 等はこちらで拾う) ③`notifications.targets[].url` (Webhook URL は場所限定で秘密情報扱い)。伏せ字は `********`
    - **伏せ字の送り返し救済**: マスクされたまま (`********`) 保存要求が来た項目は「変更なし」とみなし、既存の秘密情報を上書きしない (`stripMaskedPlaceholders()`)
    - **同値の差分は保存しない**: 画面で編集して config.yml と同じ値に戻した項目は、保存時に leaf 単位で差分から取り除かれる (`pruneLeavesEqualToFileConfig()`)。配列項目は丸ごと単位で比較する。これにより「一度触っただけで永久に『画面で変更』と表示され続ける」ことがない
    - **ドキュメント**: `doc/conf-manual.md` に「設定の決まり方」章を追加し、3 層の重なり方と、GUI で変えられる/変えられない項目とその理由を説明した
    - **テンプレートの記載漏れを補完**: `ConfigSchema` にはあるが `config.yml.template` / `config-win.yml.template` に一切記載がなかった項目 (`socketioPort` / `apiServers` / `postgres` / 各種外部コマンド等) を、既存のコメントスタイルに合わせて両テンプレートにコメントアウト例として追記した
    - **スキーマ ⇄ テンプレートの同期テスト**: `test/ut/config-schema-template-sync.test.js` を追加し、`ConfigSchema` の全キー・全フィールドが両テンプレートに完全パス (`a.b.c` 形式まで復元して) 記載されていることを機械的に検証する。leaf 名だけの照合だと `seriesLlm.url` が `notifications.targets.url` に当たって誤合格する等の穴があったため、完全パスでの突合に加えてテンプレートにあってスキーマに無いキーの逆方向も検証し、定義追加漏れを CI で検知できるようにした
    - **`IConfigFile` との突合テスト**: `test/ut/config-schema-source-sync.test.js` を追加し、`IConfigFile` のトップレベルキーと `CONFIG_SCHEMA` の双方向一致、`CONFIG_OVERLAY_KEYS` と `gui` 集合の一致、`ymlOnly` エントリの `reason` 必須などを検証する
    - **テスト**: `test/ut/config-overlay.test.js` (既存拡張)、`test/ut/config-schema-template-sync.test.js`、`test/ut/config-schema-source-sync.test.js`、`test/ut/app-setting-api-model.test.js` (マスク対象・伏せ字の送り返し救済・同値差分の除去・出所判定を固定する)

- **本家 Mirakurun / mirakc など他の Mirakurun 互換実装にも接続できるようにした (従来は stuayu 版 Mirakurun 専用だった)**
    - **背景**: stuayu 版 Mirakurun は `Service.channel` を配列で返す (`lib/Mirakurun/ServiceItem.js` の `toItem()` が `this._channel[0].type` のように配列前提で実装している) が、同梱の `api.yml` (= `GET /api/docs` がそのまま返す OpenAPI 定義) は単数の `Channel` のままで実装と食い違っている。EPGStation 側もこれに合わせて `channel.channel[0]` を直読みしていたため、単一オブジェクトを返す本家 Mirakurun や mirakc には接続できなかった
    - **`ChannelDB` を配列・単一オブジェクトの両対応にした**: `src/model/db/ChannelDB.ts` に `createInsertValue()` を切り出し、`channel.channel` が配列でも単一オブジェクトでも受け付けるようにした (`Array.isArray()` で分岐し、単一オブジェクトの場合は型アサーション経由でそのまま使う)。あわせて挿入データ作成ループの try/catch を**ループ全体からサービス 1 件単位へ**移した。以前は 1 件の変換失敗で以降のサービスすべてが未登録のまま処理が続いていたが、失敗したサービスだけを skip し、失敗件数と対象をまとめて error ログへ出すようにした
    - **npm `mirakurun` クライアントは呼び出しのたびに `GET {basePath}/docs` を取得して operationId を解決する**という仕組みがあり (`node_modules/mirakurun/lib/client.js`)、`/docs` を提供しない、または Mirakurun と互換性の無い内容を返すサーバーに接続すると、`getStatus()` を含む全 API 呼び出しが `operationId "..." is not found.` という原因の分かりにくいエラーで失敗していた。`src/model/ConnectionCheckModel.ts` の疎通確認 (`checkMirakurun()`) がこのエラーパターン、または docs エンドポイント自体が無いと判断できる 404 / 501 を検出した場合、`getDocs()` を明示的に呼び直して「docs 自体が取得できないのか」「docs は取得できたが内容が Mirakurun と一致しないのか」を切り分け、warn ログに出すようにした
    - **`EPGUpdateManageModel.checkTunerServerType()` の判定を刷新**: `getServerConfig()` の失敗を一律 mirakc 扱いにしていたのをやめ、`operationId ... is not found` / 404 / 501 (エンドポイントが無いと判断できる応答) は「非互換」として mirakc 判定しキャッシュする一方、接続不能・5xx・不明なエラーは「一時的な失敗」としてキャッシュせず次回呼び出しで再判定するようにした。判定結果と根拠は info / warn ログに出す
    - **`tunerServerType` 設定を新設**: `config.yml` に `tunerServerType` (`mirakurun` / `mirakc` / `auto`、既定は未指定 = `auto`) を追加した。明示指定時は `getServerConfig()` を呼ばずに種別を確定する。互換実装の検証時などに自動判定を迂回して固定したい場合に使う。`IConfigFile.ts` / `ConfigSchema.ts` (GUI 編集可) / `config.yml.template` / `config-win.yml.template` / `doc/conf-manual.md` に反映済み
    - **実起動での疎通確認はまだ行われていない** (静的解析とユニットテストのみ)。本家 Mirakurun / mirakc への接続可否は今後の実機検証で確認する
    - **テスト**: `test/ut/channel-db.test.js` (配列・単一オブジェクト両方の変換、1 件失敗時に以降が処理されること)、`test/ut/tuner-server-type.test.js` (`tunerServerType` 明示指定・404/501 判定・一時的失敗の非キャッシュ)、`test/ut/connection-check-docs-hint.test.js` (docs 取得可否の切り分けログ)

- **DB 層 (`src/model/db/`) で例外を握り潰していた箇所にログを追加し、不具合調査を追いやすくした**
    - **背景**: DB 層の catch 節の多くが「メッセージだけ出してエラー本体を出さない」「エラーを完全に握り潰して既定値を返す」ままで、DB 障害発生時に原因追跡が困難だった。挙動は変えず、ログの追加のみを行った
    - **完全な握り潰し (A) を修正**: `SeriesDB.parsePendingCandidates()` は壊れた `candidatesJson` を空配列へフォールバックする際に何もログを出していなかった。静的メソッドでインスタンスのロガーを持たないため `console.error` に出すようにし、呼び出し元が分かる場合に識別情報を付けられるよう任意の `context` 引数を追加した (省略可、既存呼び出しは無変更で動く)。**その後、この `console.error` 自体が log4js を経由しない問題そのものだったため、インスタンスメソッドに変更して `this.log.system.error()` を使うようにした** (`ISeriesDB` にも追加)。唯一の呼び出し元 `SeriesPendingApiModel.list()` は `SeriesDB.parsePendingCandidates(...)` (static import) から `this.seriesDB.parsePendingCandidates(x.candidatesJson, \`recordedId=${x.recordedId}\`)`へ変更し、識別情報として`recordedId` を渡すようにした。パース失敗時に空配列で継続する挙動は変えていない
    - **情報欠落 (B) を修正**: `DBOperator.setSQLiteExtensions()` の 2 箇所 (拡張読み込みチェック失敗時 / 拡張読み込み失敗時) はメッセージのみでエラー本体を出していなかったため `this.log.system.error(error)` を追加した。`ChannelAffiliationDB.replace()` はロガーを一切持たずエラーを完全に上位へ委ねていたため、`ILoggerModel` を注入して `networkId` とエラー本体をログしてから rethrow するようにした
    - **`restore()` 系メソッドの `console.error` を構造化ログへ置き換え**: `DropLogFileDB` / `RecordedHistoryDB` / `ReserveDB` / `RecordedDB` / `ThumbnailDB` / `RecordedTagDB` / `RuleDB` / `VideoFileDB` の `restore()` (バックアップ復元、delete → insert をトランザクションで行い失敗時は rollback + throw) は、失敗時に `console.error(err)` だけ出して `log4js` の設定 (ログファイル出力) を経由していなかった。全クラスに `ILoggerModel` を注入し、`this.log.system.error()` でクラス名・対象件数・エラー本体を出すようにした。`SeriesDB` の `restoreSeries` / `restoreEpisodes` / `restoreLinks` / `restoreAliases` / `restorePendingMatches` / `restoreHistories` (エラーをそのまま rethrow するだけでログ無し) にも同様にログを追加した。`ReserveDB.updateMany()` は対象の delete/insert/update id をログに含めるようにした
    - **DI コンストラクタ変更**: 上記クラスはいずれもコンストラクタ末尾に `@inject('ILoggerModel') logger: ILoggerModel` を追加しただけで、`ModelContainerSetter.ts` の登録 (`.to(Class)`) は変更不要 (inversify がデコレータから解決するため)。`test/ita/recorded-tag-hierarchy.test.js` が `RecordedTagDB` を位置引数で組み立てていたため、ロガースタブを追加した
    - **見つけたが直していない箇所 (報告のみ)**: 同様に `restore()` 系の rethrow は既存の呼び出し元 (`DBTools.ts`) で `dropLogFileDB.restore()` 以外は `.catch()` されておらず、失敗時は未処理の rejection になる。これも挙動変更 (エラーハンドリング追加) にあたるため今回は対象外とした
    - **`ChannelDB.insert()` の死んだコードを修正**: `hasError` はトランザクションエラー時も `true` に更新されない**定数**になっており、121-123 行の `if (hasError) throw` は永遠に到達しない死んだコードだった。**個々のレコード (1 サービス単位) の挿入/更新/削除失敗は従来どおりログを出して次のレコードへ進む** (EPG 更新は一部の放送局が登録できなくても続行したいため) が、**トランザクション自体が失敗した場合 (`catch (transactionErr)` に到達した場合) は rollback してエラーログを出したうえで `insert()` が reject するようにした** (`hasError` 変数は削除し、`catch` 節から `throw transactionErr` するだけに整理)。呼び出し元は `EPGUpdateManageModel.updateChannels()` の `this.channelDB.insert(services).catch(...)` (rethrow 済み) と `saveService()` 内の `this.channelDB.update()` (内部で `insert()` を呼ぶだけ、こちらは `.catch()` していない) の 2 箇所のみで、後者を呼ぶ `saveService()` 自体は唯一の呼び出し元 `EPGUpdater.ts` の `updateMirakurunEventStream()` が `.catch()` して rethrow しているため、未処理の rejection にはならない
    - **テスト**: `test/ut/db-error-logging.test.js` を追加。`DropLogFileDB` / `RecordedHistoryDB` / `ThumbnailDB` / `ChannelAffiliationDB` / `SeriesDB` の `restore()` 系メソッドが失敗時にロガーへエラー本体を渡すこと、rollback すること、例外を rethrow することを固定した (`RecordedDB` / `ReserveDB` / `RuleDB` / `RecordedTagDB` / `VideoFileDB` も同じ修正を行ったが、行数の大きいクラスを新たに `require()` すると行カバレッジ計測の対象に加わり大量の未テストメソッド分だけ全体の行カバレッジ率を押し下げてしまうため、テストは代表的な小さいクラスに絞った)
    - **上記フォローアップ分のテスト**: `test/ut/series-db.test.js` の `parsePendingCandidates` テストをインスタンスメソッド呼び出しへ更新し、ロガーの `error` が呼ばれることを追加で検証。`test/ut/db-error-logging.test.js` にも同様の固定テストがある (こちらは `SeriesDB.parsePendingCandidates` 名のまま、識別情報 `context` がログに含まれることを検証)。`test/ut/channel-db.test.js` に「個々のレコード (insert/update/delete いずれも) が失敗しても他のレコードは登録され `insert()` は成功で返る」「トランザクション自体が失敗 (`commitTransaction` が reject) した場合は rollback してログを出し `insert()` が reject する」の 2 件を追加した

- **シリーズの欠番検出と放送種別 (初回 / 再放送 / 遅れ放送) の判定に外部システムのデータを使うようにした**
    - **背景 1 (欠番)**: シリーズ詳細の「欠番: …」表示とシリーズ一覧の欠番バッジは `series.totalEpisodes` (DB の値) だけを見ていた。辞書同期前に作られたシリーズではこの列が `null` のままで、その場合は「観測済みの最大話数まで」しか欠番検出の対象にならず、**最終話側の録り逃しが一切出なかった**。さらにシリーズ詳細の欠番一覧 (`SeriesDetail.continuity`) は `analyzeSeriesContinuity()` をオプション無しで呼んでおり、同じ画面のバッジ (総話数・放送ペース補正あり) と結果が食い違っていた
    - **修正 1**: 総話数の解決を `ISeriesTotalEpisodes` / `SeriesTotalEpisodes` (`src/model/series/`) に切り出した。優先順位は **`series.totalEpisodes` (画面から手動設定できる) → しょぼいカレンダー作品辞書 (`syobocal_title.totalEpisodes`) → Annict (`annict_work.episodesCount`)**。参照するのはローカルに同期済みのテーブルだけなので外部への HTTP は発生せず、一覧のような件数の多い経路からも呼べる (辞書引きの結果は 10 分キャッシュ)
        - `SeriesApiModel.list()` は `resolveMany()` でページ分をまとめて解決し、`get()` はバッジ用と画面表示用の欠番一覧の**両方**に同じ `totalEpisodesBySeason` と `now` を渡すようにした (放送ペース補正も詳細画面に効くようになった)
        - `MissingEpisodeApiModel.externalTotals()` も同じモデルを使うよう置き換え、外部 API への問い合わせはローカル辞書で分からなかった場合だけにした
        - メタデータ側がシーズン区分を持たない制約は従来どおりで、総話数は season 1 にのみ適用する
    - **背景 2 (放送種別)**: `airType` は「録画タイトルの `(再)` 等の表記 → 同じ回のリンクが DB に既にあるか」の順で決めており、**しょぼいカレンダーの放送予定が持つ再放送情報を全く見ていなかった**。局が `(再)` を送出しない再放送は、ライブラリにその回が無ければ `first` (初回放送) と誤ラベルされていた。遅れ放送の判定も「タイトルからもサブタイトル逆引きからも話数が取れなかった場合」にしか走らず、話数表記のある県域局の録画は遅れ放送として扱われなかった
    - **修正 2**: `ProgItem.Flag` を取り込み、放送予定を放送種別の判定に最優先で使うようにした
        - `Flag` はビットフラグで **1 = 注目 / 2 = 新番組 (初回) / 4 = 最終回 / 8 = 再放送**。実 API の応答 (ProgLookup) で確認した値で、`SyobocalProgramMatch` に `isRerun` / `isFirstEpisode` / `isFinalEpisode` として持たせる
        - 判定順は `SeriesResolver.decideAirType()` に集約した。**① 放送予定が再放送として編成している回 → `rerun` ② キー局を遡って対応付けた回 → `delayed` ③ 放送予定は引けたが再放送フラグが無い → `first`** (ただしタイトルに `(再)` 等の明示があるときは `rerun` を残す。しょぼいカレンダー側のフラグ付け漏れで初回放送に倒さないため) ④ 放送予定が引けない場合のみ従来どおりタイトル表記 → ローカル DB の重複判定
        - 遅れ放送の照会 (`lookupDelayed()`) は **話数が既に取れている録画でも引く**ようにした (話数の有無で打ち切ると、話数表記のある県域局の録画が初回放送に化けるため)。その代わり、**キー局側の話数がタイトルから読み取れている話数と食い違う場合はその照会結果を採らない** (特番による飛び・遅れ週数のずれで別の回を指している可能性が高いため、話数もサブタイトルも放送種別も採用しない)。照会先はその局自身の放送予定が引けなかった場合 (`viaKeyStation`) のみで、結果は日単位でキャッシュされるので外部への問い合わせはほとんど増えない
    - **テスト**: `test/ut/syobocal-program-lookup.test.js` に `Flag` のビット解釈、`test/ut/series-resolver.test.js` に「放送予定が再放送と言えば `rerun`」「再放送でなければ `first`」「フラグが無くてもタイトルの `(再)` は残す」「話数既知でも遅れ放送を照会する」「キー局の話数が食い違えば採らない」、`test/ut/series-api-model.test.js` に「外部辞書の総話数まで欠番を出す (一覧・詳細の両方)」、`test/ita/missing-episode-api.test.js` に「総話数が分かれば末尾側の欠番も提案する」を追加した
    - **DI コンストラクタ変更**: `SeriesApiModel` は末尾に `ISeriesTotalEpisodes` を追加、`MissingEpisodeApiModel` は末尾の `ISyobocalTitleDB` を `ISeriesTotalEpisodes` へ置き換えた (`ModelContainerSetter.ts` に `ISeriesTotalEpisodes` を登録済み)

- **シリーズ単位で「録画をまとめて再問い合わせ」できるようにした (シリーズ詳細の 1 件 / シリーズ一覧の複数選択)**
    - **背景**: 判定ロジックや外部辞書の内容が変わっても、既に紐づけ済みの録画は再判定する手段が「録画 1 件ずつの `POST /api/series/analyze/{recordedId}`」か「全件バックフィル」しか無く、あるシリーズだけ話数・放送種別を付け直すことができなかった
    - **API**: `POST /api/series/reanalyze` (body: `{ seriesIds: number[] (1〜100), refreshMetadata?: boolean }`) を追加した。処理は 2 段で、① `SeriesMetadataFiller.fill({ seriesIds, force: true })` でシリーズ側のメタデータ (表示名・クール・読み仮名・総話数・外部 ID・作品コメント) を辞書から引き直し (`refreshMetadata: false` で省略可)、② 続けてそのシリーズにリンク済みの録画をバックフィルにかけ直す。応答は `{ seriesCount, metadata, backfill }` で、録画側はバックグラウンドで進むため進捗は `GET /api/series/backfill/status` で追う
    - **バックフィルのシリーズ絞り込み**: `SeriesBackfillOption` / `SeriesBackfillFilter` に `seriesIds` を追加し、`RecordedDB.createSeriesBackfillQuery()` が `recorded.id IN (SELECT link.recordedId FROM recorded_series_link link WHERE link.seriesId IN (...))` で絞る。**`latest` と同じく一時的な部分実行として扱い、全件バックフィルの再開カーソル (`lastRecordedId`) は書き換えない**。進捗には対象シリーズ数 (`seriesCount`) を載せ、サーバー設定 > シリーズ管理タブにも「シリーズ N 件を対象にした再解析」として出る
    - **手動確定は壊さない**: 録画側の再判定は通常のバックフィルと同じ経路なので、`manualLock` 済みの録画はスキップされる。シリーズ側も手動設定した表示名・クール・コメント (`titleSource` / `seasonSource` / `commentSource` が `manual`) は `force` でも上書きしない
    - **UI**: シリーズ詳細に「録画を再問い合わせ」ボタン、シリーズ一覧の選択モードのツールバーに「再解析」ボタンを追加した (どちらも確認ダイアログで対象と「メタデータも引き直すか」を示す)。シリーズ詳細は対象が 1 シリーズで短時間に終わるため、実行後にバックフィルの進捗を 2 秒間隔で最大 2 分見に行き、完了したら画面を再読み込みして結果 (処理件数・更新件数) を出す
    - **テスト**: `test/ut/series-maintenance-api.test.js` に reanalyze の 4 件 (メタデータ再取得 + バックフィル開始、メタデータ省略、空リスト・不明 id の拒否、機能フラグ)、`test/ut/series-backfill-manage-model.test.js` に「`seriesIds` 指定は該当シリーズの録画だけを処理し永続カーソルを動かさない」、`test/ut/series-backfill-api-model.test.js` に `seriesIds` の受け渡しを追加した。DB クエリ自体 (`createSeriesBackfillQuery`) は他の絞り込み条件と同様に単体テスト対象外で、生成される SQL を TypeORM のクエリビルダで実地確認した

- **新4K8K衛星放送 (BS4K / CS4K) に対応した**
    - **前提**: 新4K8K衛星放送 (ISDB-S3) は MPEG-2 TS ではなく **MMT/TLV** で送出されるため、Mirakurun / EPGStation では扱えない。本フォークでは **フロントエンド ([dantto4k](https://github.com/nekohkr/dantto4k) / `BonDriver_dantto4k`) が MMT/TLV を MPEG-2 TS へ変換したストリーム**を受け取る方式を採る。変換後は SDT / EIT / PMT / 字幕 (ARIB B24) がすべて通常の TS と同じ形で載るため、EPG 取得・予約・録画・字幕は既存経路がそのまま使える (映像は HEVC、音声は MPEG-4 AAC になる)
    - **Mirakurun 側 (`stuayu/Mirakurun`)**
        - `ChannelType` に `BS4K` / `CS4K` を追加 (`api.yml` / `api.d.ts` / `common.ts` の `channelTypes` / `Service.ts` の `channelOrder` / `ServiceItem.getOrder()`)。並び順は既存の値を動かさないよう末尾 (BS4K = 45 / CS4K = 46) に置いた
        - チャンネルスキャン (`/api/config/channels/scan`) に `BS4K` / `CS4K` を追加した。既定のチャンネル名は `BS4K{ch00}_{subch}` (ch 1〜23 / subch 0〜3) と `CS4K{ch}` (ch 2〜24) だが、**チャンネル識別子はチューナーコマンド (BonDriver 等) のチャンネル空間に依存する**ため `channelNameFormat` で上書きできる
        - **サービススキャンのタイムアウトを設定可能にした** (`server.yml` の `serviceScanTimeout` / 環境変数 `SERVICE_SCAN_TIMEOUT`)。MMT/TLV → TS の変換は選局に 15〜20 秒かかることがあり、従来の固定 20 秒ではスキャンが空振りするため、**`BS4K` / `CS4K` のときは既定を 40 秒**にした (設定した場合はチャンネル種別によらずその値を使う)
        - EPG 側は元から `stream_content = 9 (h.265)` と `component_type = 0x91〜0x94 (2160p)` / `0x83 (4320p)` を解釈できるため変更不要
        - テスト: `test/scan.spec.js` に `BS4K` / `CS4K` のスキャン設定生成 (既定値・範囲指定・`channelNameFormat` 上書き) を追加
    - **EPGStation 側**
        - `ChannelType` に `BS4K` / `CS4K` を追加し、**放送波を 1 種別 1 フラグで扱っている箇所をすべて展開した**: `api.yml` (`ChannelType` enum・`RuleSearchOption`・`BroadcastStatus`・`requiredBS4K` / `requiredCS4K` パラメータ)、`api.d.ts`、`ProgramDB.setChannelQuery()`、`ChannelDB.getChannelTypeId()` (BS4K = 44 / CS4K = 45、既定値は 46 へ繰り下げ)、`RuleDB`、`ScheduleApiModel.getSchedules()`、`IPTVApiModel`、`schedules.ts`、`ReserveOptionChecker`、`ReservationManageModel.broadcastStatus`、クライアント側の `GuideState.BROADCAST_TYPES` / `OnAirState` / `NavigationState` / `SearchState` / `ISearchState` / `SearchOption.vue`
        - **DB**: ルール検索の放送波に `rule.BS4K` / `rule.CS4K` を追加した (マイグレーションは sqlite / mysql の両方。既存ルールは `false` のままなので挙動は変わらない)
        - **エンコードプリセット**: `EncodeQuality` に `2160p` を追加した (`height: 2160` / 映像 15000kbps / 音声 256kbps)。H.264 の 4K は Level 5.1 以上が要るため `h264Level()` に `2160 → 5.2` を足した。**ビットレートは HEVC 前提の値**なので `encodePresets` では `codecs: [hevc]` と組み合わせて使う
        - 放送波タブ (番組表・放映中・グローバルナビゲーション) は `Mirakurun のチューナー types` から自動生成されるため、`tuners.yml` に `BS4K` / `CS4K` のチューナーを書けば UI にも出る
        - テスト: `test/ut/encode-presets.test.js` に 2160p プリセットの生成 (H.264 の `-level 5.2` 含む)、`test/ita/rule-4k-broadcast-migration.test.js` に rule テーブルへの `BS4K` / `CS4K` 追加とロールバックを追加
    - **注意点**
        - 映像が HEVC になるため、**ブラウザでの再生はクライアント側の HEVC 対応に依存する**。Safari は HLS + HEVC をネイティブ再生できるが、Chrome / Firefox で mpegts.js の低遅延ライブを使う場合は HEVC 対応版が要る。確実に再生したい場合は `encodePresets` で H.264 へエンコードして配信する
        - 録画ファイル自体は変換後の TS をそのまま保存するので、録画・取り込み・TS 解析 (`TsInfoAnalyzer`) は従来どおり動く
        - 本フォークの `package.json` は Mirakurun をタグで固定しているため、**この 4K 対応を使うには `stuayu/Mirakurun` 側の新しいタグを切って `package.json` の参照タグを差し替える必要がある** (ブランチ参照は lockfile が壊れるため禁止)

- **再生開始時の Playback API とポリシー解決を追加した**
    - `/api/streams/live/{channelId}/playback-options` と `/api/videos/{videoFileId}/playback-options` で、入力映像・端末能力に応じた利用可能プロファイルと推奨を返すようにした
    - `PlaybackPolicyResolver` は再エンコード不要な場合に `video-copy` / `direct-play` を優先し、HDR 非対応端末では SDR 系へ自動 fallback する。fallbackChain は最大 3 件
    - 既存のストリーム cmd、録画後エンコード、client は変更していない
    - テスト: `test/ut/playback-policy-resolver.test.js`

- **Phase 8/9 のクライアント画質選択 UI 基盤を追加した**
    - `PlaybackQualitySheet` / `PlaybackQualityList` / `PlaybackQualityItem` を追加し、開始時選択と再生中メニューで同じ画質リストを使えるようにした
    - デスクトップの dialog/menu とモバイルの Bottom Sheet、safe area、44px タップ領域、`70svh` 上限、`.menu-card` / `.menu-card-body` を実装した
    - `ClientCapabilityUtil` は MediaCapabilities、canPlayType、dynamic-range を使い、HEVC Main10 (`hvc1.2.4.L153.B0`) を iOS 固定判定せず TTL キャッシュする
    - `PlaybackLabelUtil` で通常表示の技術用語を隠し、`PlaybackOptionsState` と Phase 7 Playback API クライアントで選択状態を保存する
    - 既存の type + mode 導線と BaseVideo の切替経路は互換維持のため変更していない

- **Playback API の fallbackChain をクライアントへ接続した**
    - playback-options API が `PlaybackPolicyResolver` の `recommended.fallbackChain` を返すようにし、クライアントは Resolver の順序 (同系統の軽量 → SDR 版 → H.264 互換) を優先して最大 3 回まで再試行する
    - 旧 API 応答では利用可能 profile 順へ fallback する保険を残した

- **Playback API の画質表示を品質バケット順へ統一した**
    - `recommended.label` を解決済みプリセットのバケット名へ揃え、`profiles` は「自動・おすすめ」を先頭に高画質順で表示する
    - プリセット ID、cmd、実際の選択・配信経路、通常表示/折り畳みの件数は変更していない

## 録画セッション再設計 Phase 3: RecordingSession / Attempt の永続化と partial 結果表示 (2026-09-28)

録画 1 回の結果と、上流ストリーム接続ごとの履歴を再起動後も判別できるようにした。`recording_session` は予約 ID を外部キーにせず、録画削除後も意図しない参照制約を作らない。`recording_attempt` は Session 削除時に cascade 削除する。開始前に失敗したセッションも保持し、録画に結び付かないセッションは 30 日後に掃除する。SQLite / MySQL の migration を追加し、Recorded には既存値を変更せず nullable の `recordingStatus` / `endReason` を追加した。

`RecordingSessionState.ts` に状態遷移表、`RecordingResult.ts` に結果判定と終了後処理ポリシーを追加した。開始前リトライも attempt ごとに記録する。途中の受信断は `partial` とし、エンコードは行うが元 TS は削除しない。外部 finish コマンドには `RECORDING_STATUS` / `END_REASON` / `TRANSPORT_GAP_CNT` を渡し、partial は警告通知 `recording.partial` を発行する。通知先をイベントで絞っている場合、このイベントは自動追加されないため設定へ明示する。

`GET /api/recorded/{recordedId}/recording-sessions` はセッション・attempt を返す。録画詳細では attempt の終了から次 attempt の初回データまでを受信断として計算し、録画一覧では partial / failed をバッジ表示する。録画削除時は紐付くセッションも削除する。起動時は `RECORDING` 状態のセッションを `partial` / `process-restart` として確定し、手動予約を削除しない。

関連実装: `src/db/entities/RecordingSession.ts`, `src/db/entities/RecordingAttempt.ts`, `src/db/migrations/{sqlite,mysql}/1787544000000-AddRecordingSessions.ts`, `src/model/operator/recording/RecordingSessionState.ts`, `src/util/RecordingResult.ts`, `src/model/operator/recording/RecorderModel.ts`, `src/model/operator/recording/RecordingManageModel.ts`, `src/model/event/EventSetter.ts`, `src/model/service/api/recorded/{recordedId}/recording-sessions.ts`, `client/src/views/RecordedDetail.vue`。

## 録画セッション再設計 Phase 4: 録画中の上流再接続 (2026-09-28)

既定で有効な `recording.reconnectEnabled` により、録画中の上流 EOF / 切断時に同じ録画セッション・ファイルへ再接続する。再接続間の断を gap、接続ごとの状態を attempt として記録する。TS は `TsPacketFramer` で 188 byte 境界に揃え、不完全パケットをファイルへ書かない。書き込みは backpressure に従って上流を pause / resume し、終了時は flush 完了を待つ。追っかけ再生用 `TailStream` は録画中の無成長を最大 60 秒待つ。`reconnectEnabled: false` は切断時に録画失敗・再試行へ戻す。

関連実装: `src/lib/TailStream.ts`, `src/model/operator/recording/{RecordingSink,RecordingStreamEndPolicy,RecordingStreamCreator,RecordingUpstreamSession,TsPacketFramer}.ts`, `src/model/operator/recording/RecorderModel.ts`。

# 番組開始前リマインダー Phase F (2026-09-28)

Material WebUI にある番組開始前通知を追加。番組詳細から通知時刻を登録し、番組表セルの印と一覧画面で状態を管理できる。既定は開始 5 分前。通知設定済み Webhook / Discord には `program.starting` を送信し、接続中の Web UI には Socket.IO で送り、snackbar を表示する。ブラウザ通知は利用者が許可済みの場合だけ表示する。

実装: `src/db/entities/ProgramReminder.ts`、sqlite / mysql migration、`src/model/operator/reminder/`、`src/model/api/reminder/`、`src/model/service/api/reminders/`、IPC / Socket.IO、`client/src/components/guide/ProgramDialog.vue`、`client/src/views/Reminders.vue`。

EPG の番組更新と EIT[p/f] 更新で保存済み番組情報を再取得し、タイマーを張り直す。開始時刻変更、削除、開始済み番組を更新に反映する。Web Push は未対応。ブラウザを閉じた後にも送るには VAPID 鍵の管理、Push 購読情報のユーザー別保存・解除 API、Service Worker の `push` handler と通知クリック処理、購読失効時の削除が必要。

通知先の既存 `events` 絞り込み設定には自動追加されない。Webhook / Discord へ送る場合は `program.starting` を明示する。

# 省電力 Phase G (2026-09-28)

- 録画・録画準備・エンコード・配信状況と次予約を見て、アイドル時にスタンバイ / 休止 / シャットダウンする Operator 管理機能を追加した。既定無効。
- Windows Scheduled Task (`-WakeToRun`) と Linux `rtcwake` で次予約前に復帰を登録する。予約変更時に再登録し、失敗時は警告して休止を見送る。
- 休止 60 秒前に `power.suspending` 通知と Socket.IO イベントを送る。`POST /api/power/cancel` と Web UI バナーで取消可能。認証有効時は管理者限定。
- Service からエンコード・配信件数を IPC で報告する。
- テスト: `test/ut/power-manage.test.js` (休止、取消、ウェイク再登録、登録失敗) と既存 `power-policy.test.js`。

## ライブ共有受信の枝ごとに有界キューを設ける (2026-11-28)

同一局を共有するライブ配信では、遅い配信枝の backpressure が上流と他の視聴者へ波及しないようにした。
枝の上限は上流の移動平均バイトレートの 20 秒分と 32 MiB の大きい方 (最大 256 MiB) とする。全 source の枝の滞留合計が 1 GiB を超えた場合は、最も滞留の多い枝から別の理由を付けて切断する。lease から送出バイト数、
キュー長とその最大値、切断理由を取得できる。最後の枝の解放時には従来どおり上流を閉じる。
実装: `src/model/service/stream/manager/LiveStreamSourceManageModel.ts`、テスト: `test/ut/live-stream-source-manage.test.js`。

## 実況ライブコメントの接続復旧を状態管理 (2026-11-28)

視聴 WebSocket 接続時ではなく、コメントの初期同期完了時に再試行回数をリセットする。指数バックオフとジッターで再試行を継続し、online イベントでも再接続する。無通信監視は視聴 WebSocket のみに適用し、コメントのない時間帯にコメント接続を切断しない。room 応答と初期同期の待機にはそれぞれ 10 秒の制限を設け、不正な room 応答も再試行する。連続失敗時は通知しながら再試行を続け、再接続時は投稿用情報を破棄する。スレッドとコメント番号または ID の組を最大 1000 件保持し、スレッド変更時には重複履歴を消す。`rf:0` を初期同期終了とみなす扱いは従来コードに基づく推定であり、実サーバー応答の検証は別途必要。実装: `client/src/util/JikkyoCommentClient.ts`, `client/src/util/JikkyoConnectionState.ts`。

## モバイル Gateway が録画直接再生を映像として分類するよう修正 (2026-11-28)

Android / iOS の通信分類で `/api/videos/{videoFileId}` 本体と `/original`・`/offline` を映像として扱う。これによりバックグラウンド音声へ切り替える際、録画直接再生の映像要求も切断対象になる。`chapters`・`audio-tracks`・`thumbnail` などのメタデータは OTHER のままにし、サブディレクトリ付きパスにも対応した。`/api/streams/` 配下は AAC 以外を映像として分類し、一覧取得の `GET /api/streams` (配下のパスなし) は OTHER のまま。

## 映像の固まりを検出して同一画質で復旧 (2026-11-28)

**背景**: ライブ視聴中に映像が固まり、リロードするまで戻らない症状があった。従来の停滞判定は前方バッファ枯渇 (`waiting` / バッファ 1 秒以下) しか見ておらず、バッファが十分あるのに `currentTime` が進まない状態や、音声は進むのに映像フレームだけ止まる状態を見逃していた。また復旧は「おまかせ」画質のときだけ動いていた。

**何をしたか**:
- `classifyPlaybackFreeze()` を `src/util/PlaybackStallDetector.ts` に追加。`buffer-underrun` (従来判定) / `buffered-freeze` (前方バッファ 1.5 秒以上で 5 秒間 `currentTime` 無進行) / `video-frozen` (`currentTime` が半分以上進むのに表示フレーム数 `requestVideoFrameCallback` と復号フレーム数 `getVideoPlaybackQuality` が増えない、映像トラックあり) / `none` を返す。一時停止・シーク中・非表示・readyState 2 未満・音声のみは判定しない。
- `client/src/util/PlaybackFreezeRecoveryUtil.ts` で復旧手順を決める。`buffered-freeze` は 1 回目だけ現在位置を 0.1 秒進める微小シーク、以降と `video-frozen` は同一画質の作り直し。正常再生が 60 秒連続する前に 3 回試しても復旧しなければ打ち切り、自動復旧を止めて error snackbar を出す。
- `BaseVideo.reloadCurrentQuality()` を追加。現在の `qualityIndex` のまま画質切替の経路を通す。DPlayer の `switchQuality` は同じ index を無視するため、作り直し要求の間だけ `qualityIndex` を -1 にして通す。画質は変わらず、利用者の選択としても扱わない。
- `VideoContainer.vue` は手動画質でも停滞監視を動かす。固まりの復旧は録画・ライブの配信だけが対象。画質の自動降格 (`buffer-underrun`) は従来どおり「おまかせ」時だけ。requestVideoFrameCallback の購読は監視停止・破棄・video 要素の付け替え時に必ず解除する。
- 復旧は 10 秒のクールダウン、作り直した映像が canplay するまでの多重実行防止、画質を選び直したときのリセットを持つ。

**独立レビューへの対応 (2026-11-28)**: 現在位置を含む連続バッファだけを前方量として扱い、範囲外は 0 秒とする。`timeupdate` は 250ms に間引き、waiting / poll を残して 30 秒の履歴を維持する。映像停止は停止前の 5 秒に同じフレーム計数器が平均 5 fps 超で増えた場合だけ判定する。復旧打ち切りは、可視・再生中に時刻が進み、分類 `none` の観測が 60 秒連続した場合に解除する。作り直し開始の拒否を検出し、30 秒待っても完了しない切替は世代を確認して DPlayer を再生成し、再試行・上限通知へ進む。

**残る検証**: 切替タイムアウト時の DPlayer 再生成では、Recorded HLS の未完了の非同期ストリーム操作や録画位置、Live M2TS の画質引き継ぎを実ブラウザで確認できていない。単体テストとビルドは実機再生の成功を意味しない。

**実装場所**: `src/util/PlaybackStallDetector.ts` (`classifyPlaybackFreeze`)、`client/src/util/PlaybackFreezeRecoveryUtil.ts`、`client/src/components/video/VideoContainer.vue` (`observePlaybackStall` / `recoverPlaybackFreeze`)、`client/src/components/video/BaseVideo.ts` (`reloadCurrentQuality`)。

**注意点**:
- `video-frozen` は表示フレームと復号フレームの両方が止まったときだけ判定する。表示だけ止まって復号が進む場合は、画面外描画の停止と区別できないため判定しない。
- NativeVideo は DPlayer を持たないため、監視と復旧の入口で `getPlaybackDPlayer()` を通して存在を確かめる (直接 `getDPlayer()` を呼ぶと毎秒の監視が例外になる)。
- 検証は単体テストのみ。実ブラウザで固まりを再現した確認は未実施 (未検証)。

**テスト**: `test/ut/playback-freeze-detector.test.js` (分類の各種類と誤判定しないケース)、`test/ut/playback-freeze-recovery.test.js` (復旧手順・上限・エピソードの区切り)。既存の `test/ut/playback-stall-detector.test.js` は変更なし。

## シリーズの放送回コメントを放送回単位へ分離 (2026-11-28)

- **背景**: しょぼいカレンダーの ProgComment (放送回コメント) を `series_episode.comment` (話数) へ保存していたため、同じ話数の全録画に、どの放送局のコメントかを問わず同じ文が出ていた。キー局の「定刻放送」が地方局の録画にも出る、といった表示になっていた。
- **変更**: 放送回 (放送局 + 放送開始時刻) を表す新テーブル `series_broadcast` を追加した。一意キーは `(channelId, startAt)`。録画は `recorded_series_link.broadcastId` で放送回を指す。放送回には PID / ChID / サブタイトル / コメント / 放送種別 / 改訂番号 / 最終更新時刻を保存する。同じ話数でも局が違えば別の放送回になるので、コメントは局ごとに分かれる。
- **系列キー局の代用 (`viaKeyStation`) と遅れ放送 (`lookupDelayed`)** は話数の推定にだけ使う。放送回・サブタイトル・コメント・再放送フラグは地方局の録画へ持ち込まない。代用局の再放送フラグで地方局の放送種別を「再放送」にすることも止めた。代用だけで引けた録画の放送種別は、タイトルの表記と局内の件数で決まる (従来は代用の放送予定を見て「初回」にしていた)。
- **`SeriesEpisode.comment` への書き込みを止めた**。既存の値は消さず書き換えない。既存データの移行 (局固有のコメントを放送回へ移す) は別タスク。既存の話数共通コメントは API の `episodeComment` として残り、画面では「話数共通のコメント (旧データ)」として出す。
- **API**: `SeriesRecordedRow` と `SeriesMappingValue` に `broadcastId` / `broadcastComment` を追加した。`api.yml` に無かった `episodeComment` / `episodeCommentSource` も同期した。`broadcastComment` は手動確定 (`manualLock`) の手動コメントがあればそれを返す。
- **手動割当**: 同じシリーズ・同じ話数のままなら放送回を引き継ぎ (放送種別だけの修正でコメントを消さない)、話数を付け替えたら放送回の紐付けを外す。取り消し (undo) は変更履歴に放送回を持たないため、放送回なしに戻す。
- **マージ・分割・削除**: マージは放送回を移行先へ付け替え、話数の参照を移行先の話数へ張り替える。分割は録画の放送回の紐付けを外す (放送回の行は他の録画が使うかもしれないので残す)。シリーズ削除で、そのシリーズの放送回も削除する。
- **バックアップ**: `DBTools` が `seriesBroadcastItems` を出力・復元する。旧バックアップには無いので空として扱う。
- **表示**: シリーズ詳細は録画ごとに放送回コメントを出し、同じ放送回を指す録画が複数あっても最初の 1 件にだけ付ける。録画詳細は「この放送回のコメント」を出す。シリーズ詳細の鉛筆アイコンは従来どおり話数共通コメント (`PUT /api/series/episodes/{episodeId}/comment`) を編集するので、ラベルを「話数共通コメント」へ改めた。
- **未対応**: 手動確定 (`manualLock` / `manualComment`) の列は保持するが、放送回を編集する UI / API は作っていない。`SeriesBackfillManageModel.decide()` は話数・放送回を書かないため変更していない。
- **実装**: `src/db/entities/SeriesBroadcast.ts`、`src/db/entities/RecordedSeriesLink.ts` (broadcastId)、`src/db/migrations/sqlite/1793000000000-AddSeriesBroadcast.ts`、`src/db/migrations/mysql/1793000020000-AddSeriesBroadcast.ts`、`src/model/db/SeriesBroadcastDB.ts` / `ISeriesBroadcastDB.ts`、`src/model/series/SeriesResolver.ts` (`linkToWork` / `linkTo` / `decideAirType`)、`src/model/series/SeriesBroadcastComment.ts`、`src/model/metadata/syobocal/SyobocalProgramLookup.ts` (PID / ChID / Revision / LastUpdate を読む)、`src/model/db/SeriesDB.ts` (`listRecorded` / `mergeSeries` / `splitSeries` / `deleteSeriesByIds`)、`src/model/api/series/SeriesMappingApiModel.ts`、`src/DBTools.ts`、`client/src/views/SeriesDetail.vue`、`client/src/components/recorded/detail/RecordedDetailSeries.vue`。
- **テスト**: `test/ut/series-resolver.test.js` (放送回への保存、局ごとの分離、代用・遅れ放送からの伝播の禁止)、`test/ut/series-broadcast-comment.test.js`、`test/ut/series-mapping-broadcast.test.js`、`test/ut/syobocal-program-lookup.test.js` (PID / ChID の読み取り)、`test/ita/series-broadcast-sqlite.test.js` (全マイグレーションを実 sqlite へ適用し、戻して再適用、一意制約、録画一覧、マージ・分割・削除、バックアップ復元)。

## ライブ TS の品質監視器を追加 (2026-11-28)

ライブ上流の TS を変更せず通しながら、対象サービスの PAT / PMT、映像・音声 PID、CC、TEI、スクランブル、PCR とデータ到着を監視する `LiveTsHealthMonitor` を追加した。状態のスナップショットと異常・解消イベントを取得できる。選局直後の CC は猶予し、継続的なスクランブルや無データには時間閾値を設ける。

実装: `src/model/service/stream/health/LiveTsHealthMonitor.ts`、テスト: `test/ut/live-ts-health-monitor.test.js`。監視器単体の追加であり、ライブ配信経路や再生セッションにはまだ接続していない。

## ライブのバッファプロファイルを追加 (2026-11-28)

- 端末の再生設定に低遅延・バランス・安定性・自動を追加。既定のバランスは従来の mpegts.js / hls.js 設定を維持し、設定は端末間同期しない。
- 自動はバランスから始め、停滞で安定性側へ段階を進め、停滞のない時間に戻す。変更は次のプレイヤー生成時に反映する。
- M2TS-LL の stash は 64 KiB のまま。Safari のネイティブ HLS とオリジナル MPEG-2 再生はライブラリ設定の対象外。各プロファイルの実環境での遅延・安定性は未計測。

## 録画品質の評価と一覧の警告表示 (2026-11-28)

- ドロップログと録画結果から品質を評価し、録画一覧の異常に警告アイコンと判定根拠を表示する。ログがない場合の数値は不明として扱う。
- スクランブルは 100 件以上、ドロップ・エラーは 10 件超を重大な異常として扱う。録画時間の差から欠落を推測しない。
- 一覧 API は受信断の区間を返さず録画元も識別できないため、一覧で利用できるのは録画結果の状態とドロップログのみ。（この制約は「録画品質の詳細表示と結果の一括取得」で解消。録画詳細のアイコン組み込みは同節で対応。実ブラウザでの表示確認は未検証）

## KonomiTV 互換のキャプチャ EXIF を依存なしで生成・読み取り (2026-11-28)

`src/util/CaptureExifUtil.ts` に KonomiTV のキャプチャメタデータと EPGStation 拡張の EXIF 読み書きを追加した。ブラウザー標準の `Uint8Array` / `DataView` のみを使い、JPEG APP1 / TIFF の生成と II・MM 両形式の安全な読み取りを行う。XPComment は UTF-16LE、UserComment は `UNICODE\0` + UTF-16LE の `EPGS1:` JSON とする。URL・内部 IPv4・既知形式のローカルパス・資格情報らしき値は KonomiTV メタデータ生成時と EPGStation 拡張の出力時に除去する。番組未取得時は仕様の「放送休止」sentinel を使う。既存 EXIF APP1 は置換する。検証: `test/ut/capture-exif-util.test.js`。

## マルチバックエンド抽象の差し込み口を追加 (2026-11-28)

既存の Mirakurun 互換接続を default Provider とし、ストリーム取得を Router / Provider 経由にした。優先度は要求ごとに渡し、共有クライアントの priority を変更しない。EPG・チャンネル・チューナー・状態の既存経路と channelId の意味は変更していない。旧ライブの直接組み立て経路では、既存の依存から局所的に Router と Provider を構成する。複数バックエンドの選択や実機での受信は未検証。

## Web 実況コメントの描画を有界スケジューラに集約 (2026-11-28)

Web のライブ実況と録画過去ログの描画待ちを `client/src/util/CommentScheduler.ts` に集約し、映像の再生状態を確認する 100 ms 周期のタイマーから DPlayer へ描画する。停止・待機・映像時刻の停滞中は描画を保留し、再開時の滞留分の一斉描画を抑える。既定 300 件の上限、表示予定から 4 秒を超えたコメントの破棄、ID による重複排除、描画結果の統計を設けた。シーク・手動遅延変更時は保留を破棄し、ライブの遅延補正と共通ミュート判定を維持する。ネイティブ側は変更していない。実ブラウザでの表示・同期は未検証。

## シリーズ詳細を話数・放送回・録画候補で表示 (2026-11-28)

シリーズ詳細に話数単位の一覧と、放送回ごとの録画候補を追加した。`GET /api/series/{seriesId}/episodes` は話数を分割せずページングし、放送回不明と話数不明も表示する。保存先に存在して読み取り可能な動画ファイルを候補とし、代表候補は品質・保存元・ファイル特性の順に選んで選択理由を返す。ファイル内容や端末のデコード可否は検査しない。品質判定はドロップログだけを使う暫定実装で、録画セッションの欠落は評価しない。共通の `RecordedQualityUtil` 統合時に置き換える。

一覧では複数話の展開と一括展開・折りたたみができ、画面を離れる際の展開状態とスクロール位置を保持する。従来のシリーズ編集・分割などの入口も残す。

## DLNA sidecar との JSON Lines RPC クライアントと機器 capability を追加 (2026-11-28)

- **背景**: DLNA 録画の移動 (pydtcpip) は Python 3.13 の sidecar として Operator が起動する方針 (`doc/next-gen/CONTRACTS.md` §3)。Node 側から sidecar を安全に呼ぶ口が無かった。pydtcpip は DTCP-IP の受信 (Sink) 専用で、保護コンテンツの送信 (Source) の実装が無い。
- **変更**: `src/model/dlna/sidecar/` に、RPC の型と行解析 (`DlnaSidecarProtocol.ts`)、子プロセス管理と RPC クライアント (`DlnaSidecarClient.ts`、DI 対象・ModelContainerSetter への登録はまだ無い) を追加した。`src/model/dlna/capability/` に機器 capability の純粋関数 (`resolveDlnaCapability`) と送信用実装の差し込み口 (`IDtcpSourceProvider`、実装なし) を追加した。
- **RPC の約束**: 1 行 1 JSON。要求は stdin、応答と通知は stdout。shell を通さず引数配列で spawn する。1 行の上限は 1 MiB で、超えた行は中身を捨てて警告する。改行で終わらない行と JSON として不正な行も捨てる。通知 (`event: 'transfer'`) は `on('event')` で渡す。
- **呼び出しの取消**: `timeoutMs` 超過と Abort は、その呼び出しを `SIDECAR_TIMEOUT` / `SIDECAR_CANCELLED` で reject し、対象の id を指す `cancel` RPC を送る。移動など長時間の処理には `timeoutMs` を付けない (タイムアウトが移動そのものの取消になるため)。FINALIZE 後の取消可否は sidecar が `accepted` / `reason` で返す。
- **異常終了**: 実行中の呼び出しは全て `SIDECAR_EXITED` で reject する。再起動は 1 秒から 2 倍ずつ、上限 60 秒。起動から 60 秒以上動いた後の終了は連続失敗の回数を 0 に戻す。`stop()` は実行中の呼び出しを `SIDECAR_STOPPED` で reject し、stdin を閉じてから終了を待つ (既定 5 秒で強制終了)。再起動はしない。
- **秘密情報**: 認証情報は `env` で子プロセスへ渡す (未設定 `undefined` の項目は子プロセスから外す)。注入した値は stderr・例外文言から伏せ、`PYDTCPIP_` を含む stderr 行は中身を出さない。
- **capability**: `resolveDlnaCapability()` は sidecar 稼働・認証情報の有無から受信 (`dtcpSink`) を、認可済み送信実装の有無から送信 (`dtcpSource`) を判定し、false のときは理由 (`SOURCE_NOT_IMPLEMENTED` など) を返す。現時点の送信は常に不可。
- **型の注意**: 結果の型は TypeScript の型だけで、実行時の検証はしない。`ProtectionValue` は `copyCount` (null = 不明、0 = コピー不可) / `known` / `source` で表し、取得できなかった値を 0 に変換しない。
- **テスト**: `test/ut/dlna-sidecar-client.test.js` (偽 sidecar `test/fixtures/dlna-fake-sidecar.js` を実プロセスとして起動し、往復・タイムアウト・Abort による cancel・異常終了と再起動・stop・上限超過行・不正 JSON・通知・環境変数の伏字・空白を含むパス)、`test/ut/dlna-sidecar-protocol.test.js`、`test/ut/dlna-capability.test.js`。
- **未検証**: 実機の pydtcpip sidecar との通信、Windows での spawn と終了 (taskkill 相当) の挙動、Operator / Service からの利用 (まだ呼ばれていない)。

## 録画品質の詳細表示と結果の一括取得 (2026-11-28)

- 録画詳細のサムネイル右上にも品質の警告アイコンを出す (一覧と同じ `RecordedQualityOverlay`)。
- 一覧・詳細の `RecordedItem` に任意項目 `recordingResult` (`{ status, gapSec }`) を追加した。`status` は録画セッションの結果 (`completed` / `partial` / `failed` / `canceled`)、`gapSec` は受信断の合計秒数。区間の終わりが確定しない受信断が含まれる場合は `gapSec` が null になる。既存クライアントは未知のキーを無視するため互換を壊さない。
- 録画セッションは `IRecordingSessionDB.findByRecordedIds()` (1 クエリ) と `findAttemptsBySessionIds()` (1 クエリ) でまとめて取得し、N+1 にしない。`RecordedApiModel` の一覧・詳細・次に見る候補の全経路で同じ付与処理を通る。
- 録画に複数セッションがある場合は、結果が確定した最新 (ID が最大) のセッションを採る。セッションが無い録画・結果が未確定の録画には `recordingResult` を付けない (クライアントは従来どおり `recordingStatus` と詳細の `transportGaps` へフォールバックする)。
- 欠落秒数は `RecordingGapUtil.deriveRecordingGaps()` と同じ区間定義 (受信済み attempt の終了から次の初データまで) を使う。1 秒未満の欠落は切り上げて 1 秒として残す。
- 録画結果の取得に失敗しても録画一覧は返し、付与だけ諦める (ログに残す)。
- 未検証: 実ブラウザでの詳細画面のアイコン位置、本番 DB 上の大量録画での一覧応答時間。

## 視聴画面の NextUp シリーズタブを話数単位にし、次話を話数で判定する (2026-11-28)

**背景**: 視聴画面の「シリーズ」タブは録画を 1 本 1 行で並べ、同じ話数の別録画 (再放送・別局) がそのまま並んでいた。連続再生も放送開始時刻で次を決めていたため、同じ話数の別録画が「次」として再生されることがあった。シリーズ詳細 (`SeriesDetail`) は前コミットで話数単位になっており、視聴画面もそろえた。

**何をしたか**:
- シリーズタブは `GET /api/series/{seriesId}/episodes` を話数単位のページングで末尾まで取得し、`SeriesEpisodeGroup` で 1 話 1 行 (押下で放送回 = 放送局・日時別の録画候補を展開) を表示する。現在再生中の話数は左端の線で、視聴中の録画行は「再生中」、次に再生する録画行は「次」の印で示す。
- 話数の並び順 (1 話順 / 最新話順) は表示だけに効き、次話の判定には使わない。
- 次話は `NextEpisodeResolver.resolveNextEpisode()` が決める。現在の話数より大きい話数だけを対象にし、小さい話数から順に、再生できる候補を持つ最初の話数の最良候補 (`SeriesRecordingSelector` の 1 位) を選ぶ。同じ話数の別録画は次話にならない。
- 現在の録画の話数が不明なときは従来どおり放送開始時刻で「現在より後に始まった最も早い録画」を次とみなす (録画の先頭ページを別途取得する)。次話が無い (話数は判明しているが後の話数に候補が無い) ときは自動再生しない。
- 「最新」タブは従来どおり。
- 共通部品 `SeriesEpisodeGroup` / `SeriesEpisodeRecording` に任意の prop (`compact` / `emitPlay` / `currentRecordedId` / `nextRecordedId` / `current` / `next`) を足した。省略時の描画はシリーズ詳細と同じで、詳細画面側は変更していない。

**実装場所**: `client/src/util/NextEpisodeResolver.ts` (純粋関数。話数の録画 → 選別器の入力への逆写像 `toSelectorCandidate()` を含む)、`client/src/components/recorded/watch/NextUpPanel.vue`、`client/src/components/series/SeriesEpisodeGroup.vue` / `SeriesEpisodeRecording.vue`。テストは `test/ut/client-next-episode-resolver.test.js`。

**注意点**:
- 選別器の入力は API の応答から組み直す。API は `dropLog` を返さないため、表示用の `qualityLevel` から逆算している (`verified-normal` → 無事故、`drop-detected` → drop あり、`scramble-detected` → エラーあり)。`incomplete` と `unknown` は `dropLog: null` に写るため、実際より並びの順位が低く見えることがある。サーバ側の評価 (`evaluateQuality`) は `incomplete` を返さないので、現状の既定経路では起きない。
- 話数一覧はシリーズ全件を読み切ってから判定に使う (次話の判定に全話数が要るため)。表示も同じ配列を使う。
- 「次」の判定は話数番号 (`number`) の大小で行う。話数番号が無い録画は候補にしない。
- 話数一覧の取得に失敗したときは「話数の一覧を取得できませんでした」を出し、次話は従来の判定へ戻す。
- `NativeVideo` (ネイティブ再生) も `VideoContainer` 経由で同じ `NextUpPanel` を使う (`WatchRecorded.vue` の `ended` / `remainingTime` の中継)。

**未検証**: 実ブラウザでの表示確認 (狭い幅の折り返し、パネル内スクロール、`WebKit` の iPhone サイズでの押下可否)、連続再生の実動作 (カウントダウン・自動遷移)。単体テストは判定の純粋関数だけを確かめている。

## 再生セッションとサーバ側診断を追加 (2026-11-28)

配信開始ごとに再利用される streamId を、視聴単位の UUID と generation に紐付ける。Service 内のセッションと診断リングは各 200 件を上限とし、最後の配信停止から 10 分後に破棄する。配信開始・初回出力・停止、エンコーダ、HLS の待機、共有受信の枝切断およびライブ TS 監視の状態変化を診断として保持し、所有者の Socket.IO と取得 API に公開する。stderr は末尾 2 KiB を保持し、診断への出力時に認証情報とパスを伏せる。

発生源の対応は次のとおり。エンコーダの枠不足は `STREAM_LIMIT_REACHED`、spawn 失敗 (pid なし) は `ENCODER_START_FAILED`、0 以外の終了・signal 終了は `ENCODER_EXIT` (終了コード・signal・伏せた stderr 末尾)。開始に失敗した配信は停止扱いにしないため `STREAM_STOPPED` を出さず、世代だけを閉じる。停止理由 (`client-close` / `keep-timeout` / `encoder-exit` / `upstream-end` / `manual`) は停止処理が始まった後に上書きしない。共有受信の枝が保持上限で切られたときは `NETWORK_BANDWIDTH_LOW` (likely)、ライブ TS 監視の issue / resolved は `SOURCE_*`、in-memory HLS の初回セグメント 15 秒未着は `HLS_SEGMENT_TIMEOUT`。

認証有効時の匿名接続には所有者識別子がないため、既存の配信は維持する一方で診断の公開とセッション ID の指定再利用を許可しない。枠不足は録画配信では従来どおりエンコーダ生成の例外として返るため HTTP ステータスは変えていない (録画の枠不足が 500 になる既存の挙動は未変更)。利用者の実機での再生・障害通知は未検証。

## Media Session / 画面スリープ抑止 / Document PiP を Web 視聴画面へ追加 (2026-11-28)

**背景**: Web 視聴中に OS のメディア操作 (ロック画面・イヤホン・キーボードの再生キー) が効かず、画面が自動で消えて再生が止まりやすかった。PiP ボタンは映像要素だけを小窓にするため字幕・実況が出なかった。KonomiTV 仕様書 (`doc/next-gen/KONOMITV_SPEC.md` の E) の方針に沿い、ブラウザ標準 API だけで独自実装した (コードの転載はしていない)。

**何をしたか**:
- `navigator.mediaSession` に再生・一時停止・早送り・早戻し・シーク・次話 (呼び出し側が渡したときだけ) を登録し、番組名・局名を出す。ライブは seek 系を登録しない。録画の位置は VirtualTimeline の動画全体の長さで通知する (`video.duration` は使わない)。
- 再生中だけ `navigator.wakeLock` (画面) を保持する。一時停止・終了・非表示で解放し、前面に戻ったとき再取得する。
- `documentPictureInPicture` 対応ブラウザでは、DPlayer の PiP ボタンを端末設定「PiP で映像と字幕・実況を出す」が ON のときだけ横取りし、映像 (`.dplayer-video-wrap`) と弾幕 (`.dplayer-danmaku`) を専用窓へ移す。閉じると元の DOM 位置へ戻す。操作バーは元の窓に残る。
- データ放送の表示中・非対応ブラウザ・ネイティブ実行では従来の Video PiP のまま。

**実装場所**:
- `client/src/util/media/MediaSessionController.ts`、`WakeLockController.ts`、`DocumentPipController.ts` (ブラウザ API は引数で注入する。import は持たない)
- `client/src/components/video/VideoContainer.vue` (生成・破棄の呼び出し、映像コンポーネントの `play` イベントの受け取り、PiP ボタンのキャプチャ段階のクリック捕捉)
- `client/src/views/WatchOnAir.vue` / `WatchRecorded.vue` / `WatchRecordedStreaming.vue` (番組名・局名を `VideoContainer` へ渡す)
- 設定: `client/src/model/storage/setting/` (`isUseDocumentPictureInPicture`、既定 OFF)、`client/src/views/Settings.vue` (再生の項目)。端末のブラウザ能力に依存するため同期対象外
- テスト: `test/ut/client-media-session.test.js` (25 件。登録・解除、ライブで seek を登録しない、ネイティブ・非対応で何もしない、wakeLock の取得・解放・前面復帰、PiP の移動・復元・ユーザーが閉じた場合)

**注意点**:
- ネイティブ実行 (`isNativeApp()`) では 3 つとも何もしない。Capacitor 側の BackgroundAudio / PiP が既にあり、Web 用の登録を二重にしないため。
- Document PiP は元 DOM から映像を外すため、外している間は `BaseVideo` の DPlayer 機能 (字幕・実況の描画先) が画面外に出る可能性がある。プレイヤーが作り直された (`getDPlayer()` の参照が変わった) ときは PiP を閉じ、古いプレイヤーの映像を残さない。
- 映像要素を移すとブラウザが一時停止することがあるため、移動前に再生中だったら移動後に `play()` を呼ぶ。
- `nexttrack` のコールバックは `VideoContainer` では渡していない (次話の状態は親の視聴画面が持つため)。登録の仕組みだけ用意してある。
- メディアセッションのアートワーク (サムネイル・局ロゴ) は未接続。局名は `channelName` prop で渡す。

**未検証**: 実ブラウザでの動作 (Chrome の Document PiP 窓での描画・字幕と弾幕の位置、Media Session のロック画面表示と再生キー、wakeLock の実取得)。単体テストは API のモックでの確認のみ。

## 放送回コメントの旧データを放送回へ移す修復を追加 (2026-11-28)

- **背景**: 668b76db 以前は、話数 (`series_episode.comment`) へ最初に解決された局の放送回コメントを書いていた。同じ話数の全録画に同じ文が出るため、キー局の「定刻放送」が地方局の録画にも出ていた。668b76db は新規の解決だけを放送回 (`series_broadcast`) へ保存するよう直したが、既存の話数コメントは残ったままだった。
- **変更**: 設定 > シリーズ管理の「放送回コメントの修復」から、旧データを放送回へ移し替える。録画ごとに放送局と放送開始時刻でしょぼいカレンダーの放送予定を引き直し、自局の放送予定が引けた録画だけ放送回へ紐付ける。話数コメントが再取得した放送回コメントのどれかと一致したときだけ、その話数コメントを放送回由来と確定して空にする。一致しない話数コメントは「話数共通のまま残す」。
- **判定の規則** (`src/model/series/SeriesCommentRepairPlanner.ts`、純粋関数):
    - 手動 (`commentSource: 'manual'`) の話数は、その録画の紐付けも含めて一切変更しない
    - 系列キー局の代用 (`viaKeyStation`) の放送は放送回にしない (話数の推定にだけ使う別の放送)。遅れ放送 (`lookupDelayed`) は修復では引かない
    - 照会に失敗した録画は保留。同じ話数に保留があれば、判定できるまで話数コメントを消さない
    - シリーズの TID が未確定の作品、TID が一致しない放送、別作品の放送回と同じ放送は触らない
- **実行** (`src/model/series/SeriesCommentRepairModel.ts`、Operator): 作品ごとに「判定 → 適用」を直列で行う。照会は `ISyobocalProgramLookup` を 1 件ずつ呼ぶので、既存のキャッシュ (1 局 1 日分) とプロバイダーのレート制御をそのまま通る。ドライランは DB を変えず、件数と明細 (上限 1000 件) だけを作る。
- **中断と再開**: 完了した作品の最後の ID を `app_setting` (`seriesCommentRepair`) へ作品ごとに保存する。中断・失敗・異常終了 (running のまま残った実行) は続きから再開できる。`restart: true` で破棄して先頭から始められる。修復とバックフィルは同時に走らせない。
- **ロールバック**: 適用の前に変更履歴を追記する。履歴には変更前の話数コメント・変更前の放送回の内容・紐付けの前後の値を残す。ロールバックは最新の実行だけ可能で、履歴を逆順にたどって変更前へ戻す。修復後に手で変更された項目は戻さず、結果の `conflicts` に残す。修復で新規作成した放送回は、内容が変わらず、どの録画からも参照されていなければ削除する。
- **履歴の保存先**: 実行の状態と件数は `app_setting`。変更履歴は `data/series-comment-repair/<runId>.jsonl` (1 行 1 件の追記) に置く。録画件数に比例して大きくなるため、全件読みの `app_setting` には入れない (`IAppSettingDB.getAll()` は照会ごとに呼ばれる)。環境変数 `EPGSTATION_COMMENT_REPAIR_JOURNAL_DIR` で保存先を変えられる。ロールバック後と履歴の上限 (20 件) から外れたときに削除する。
- **DB の変更なし**: 既存の `series_episode` / `series_broadcast` / `recorded_series_link` だけを使う。マイグレーションは追加しない。
- **API**: `POST /api/series/comment-repair` (開始・ドライラン)、`GET /api/series/comment-repair` (進捗・最新の実行・履歴・最新のドライラン)、`POST /api/series/comment-repair/cancel` (中断)、`POST /api/series/comment-repair/{runId}/rollback` (取り消し)。Operator との通信は IPC (`SeriesFunctions.startCommentRepair` など)。ロールバック IPC はタイムアウトなし。
- **権限**: 認証が有効なら、4 API ともシステム管理者だけが呼べる。判定は `SeriesCommentRepairApiModel.assertAdmin()` が Cookie のセッションを検証して行う (`AuthGuard` の管理者接頭辞には載せていない)。
- **実装**: `src/model/series/` (Planner / Model / Journal とそのインターフェース)、`src/model/db/SeriesDB.ts`・`SeriesBroadcastDB.ts` (修復用の読み書き)、`src/model/ipc/` (IPC)、`src/model/api/series/SeriesCommentRepair*.ts`、`src/model/service/api/series/comment-repair*`、`client/src/views/SystemSetting.vue` (シリーズ管理タブのカード)。
- **テスト**: `test/ut/series-comment-repair-planner.test.js` (判定の各分岐と件数)、`test/ut/series-comment-repair-model.test.js` (インメモリの DB で、ドライラン・適用・中断と再開・restart・保留・履歴の上限・ロールバックの競合)、`test/ut/series-comment-repair-journal.test.js`、`test/ut/series-comment-repair-api-model.test.js` (管理者判定・IPC の受け渡し・エラーの HTTP 対応)、`test/ita/series-comment-repair-sqlite.test.js` (実 sqlite で旧データ → ドライラン → 本実行 → 中断と再開 → ロールバックで元へ戻る)。
- **未検証**: 実機の旧データ (本番の録画数・しょぼいカレンダーの実応答) での件数と所要時間は未測定。画面の表示はビルドの型チェックのみで、ブラウザでは確認していない。

## DLNA sidecar (Python) の RPC 実装と受信境界 (2026-11-28)

- **背景**: DLNA / DTCP-IP の録画移動に pydtcpip (MIT、Python >= 3.13、受信 Sink 専用) を使う。Node から子プロセスとして呼ぶため、JSON Lines RPC を Python 側で実装した。プロトコルの正は TypeScript 側の `src/model/dlna/sidecar/DlnaSidecarProtocol.ts`。Python 側の仕様記録は `dlna-sidecar/PROTOCOL.md`。
- **何をしたか**: `dlna-sidecar/` に `epgstation_dlna_sidecar` を新設した。`ping` / `discover` / `describe` / `browse` / `getMetadata` / `probe` / `startMove` / `resumeMove` / `cancel` / `startReceive` / `stopReceive` を実装し、pydtcpip の `DLNAClient` / `MediaServer` / `DTCPClient` / `DubbingReceiver` / `FileSink` を呼ぶ。転送の進捗は `{"event":"transfer","transferId",...}` の通知で返し、完了時は保存先のパス・サイズ・SHA-256 を返す。録画は sidecar が保存先ファイルへ直接書き、RPC には載せない。
- **FINALIZE 境界**: GET Move は録画機のコピー回数を 1 消費し、最後の Move では録画が消える。pydtcpip は FINALIZE 送信後の取り消しを禁じている。sidecar は `finalizeSent` を通知と `cancel` の判定の両方に使い、送信後の `cancel` は `{"accepted": false, "reason": "FINALIZE_SENT"}` を返す (エラーにはしない)。
- **接続先と応答の制限**: 機器への接続は、解決した全アドレスが私的 IP / リンクローカルの HTTP(S) だけを許す (`URL_NOT_ALLOWED`)。リダイレクトは追従しない。機器記述・SOAP 応答は 4 MiB で打ち切る (pydtcpip には上限が無い)。保存先は絶対パスで親ディレクトリが存在するものだけ受理し、`..` を含むものは拒否する。
- **受信 (`startReceive`) の境界**: RPC 経路はネットワークへ口を開かないが、ダビング受信だけは利用者が明示的に開始したときに HTTP 待受と SSDP 広告を行う。待受は指定された私的 IPv4 アドレスにだけ bind し (`0.0.0.0` と `null` は拒否)、送信元は `allowedSources` で制限する (空は拒否)。`stopReceive` と sidecar 終了で閉じる。
- **停止の注意**: pydtcpip の `DubbingReceiver.stop()` は転送が終わるまで待つため、`stopReceive` は 5 秒で待ちきれないと aiohttp の runner を直接閉じる (`stop_receiver()`。private 属性に触れるため、pydtcpip の版を上げるときに確認する)。
- **認証情報**: `PYDTCPIP_CERTIFICATE` / `PYDTCPIP_PRIVATE_KEY` の環境変数からだけ読む。例外・応答・ログへ値を出さず、ログ整形の段階でも値を伏せる (`logs.py`)。
- **標準出力の保護**: 標準出力は RPC 専用。ログは標準エラーへ UTF-8 で出す (Windows の cp932 で日本語のログや番組名の応答が落ちないよう、バイト列へ直接書く)。
- **未検証**: 実機の AKE・録画移動・ダビング受信・SSDP 検索は未検証 (テストは偽機器で行う)。Windows 上での sidecar 起動と、Docker のホストネットワーク下での SSDP も未確認。
- **テスト**: `dlna-sidecar/tests/` (pytest)。RPC の往復、不正 JSON、未知メソッド、cancel と FINALIZE 後の拒否、認証情報がログ・標準出力に出ないこと、保存先と接続先の検証、受信の bind 先と停止、偽 DTCP での移動・再開を確かめる。
- **実装場所**: `dlna-sidecar/epgstation_dlna_sidecar/server.py` (RPC と転送・受信)、`dto.py` (pydtcpip モデル → TypeScript の形)、`security.py` (接続先・保存先・応答サイズ)、`clients.py` (認証情報と検証つきクライアント)、`logs.py`、`protocol.py` / `params.py`。

## キャプチャ生成を CaptureManager に集約し KonomiTV 互換 EXIF を付与 (2026-11-28)

Web の DPlayer キャプチャとネイティブのキャプチャが別々に JPEG を作っていたため、`client/src/util/capture/CaptureManager.ts` へ生成処理を集約した。Vue に依存しないプレーンなモジュールで、映像フレーム (Blob / ImageBitmap / canvas / video) と合成レイヤー (字幕・文字スーパー・実況) と番組情報スナップショットから、`CaptureResult` (JPEG または PNG の Blob、合成フラグ、要求したが合成できなかったレイヤー、メタデータ、クリップボード用 PNG 生成) を返す。

- **要求時点で固定**: `BaseVideo.freezeCaptureTarget()` がクリックの瞬間に視聴先のチャンネル・放送時刻・録画の再生位置を凍結し、映像・字幕・弾幕も同期部分で複製する。番組情報は凍結した時刻で後から解決するため、非同期の合成中にチャンネルや番組が変わっても書き込む値は変わらない。
- **番組情報の取得**: ライブは `IScheduleApiModel.getScheduleOnAir({ time })` の放映中一覧から撮影時刻に放映中の番組を選ぶ (`programId % 100000` が event_id、`channelId = networkId * 100000 + serviceId`)。録画は `IRecordedApiModel.get()` と `IVideoApiModel.getMetadata()` (録画開始 + 再生位置)。録画の `recordedId` / `videoFileId` は視聴コンポーネントの props を `$props` から読む (BaseVideo に `@Prop` を足さない)。取得できない値は `KonomiTV 仕様 A` の sentinel (`-1`、放送休止、2000-01-01) で書く。
- **合成フラグ**: 実際に描けたレイヤーだけを `is_caption_composited` / `is_comment_composited` / `EPGS1.is_superimpose_composited` に立てる。書き出しが tainted canvas などで失敗したら、映像のみで撮り直して全フラグを false にする。
- **EXIF**: `src/util/CaptureExifUtil.ts` の `insertCaptureExif` で JPEG に入れる。Software は `formatCaptureSoftware()` が `VersionState` の版から作る (版が無ければ `EPGStation`)。PNG には入れない。メタデータなし出力は `embedMetadata: false` で選べる。
- **二重圧縮の回避**: JPEG 入力で重ねるレイヤーが無いときは Canvas を通さず EXIF だけを挿入する (`planCaptureEncoding()`)。ネイティブは `composeNativeCapture()` の弾幕が無い経路で元の data URL をそのまま返す。弾幕があるときだけ Canvas で描き直す。
- **SNS 添付**: `SnsCaptureAttachment` は EXIF 付きの画像を再エンコードせず、上限 (1.9MB) に収まればそのまま使う。超えたときだけ `fitCaptureDataUrl()` が品質・解像度を落として再エンコードし、元の EXIF を入れ直す (以前の canvas 再エンコードは EXIF を落としていた)。
- **クリップボード**: Clipboard API の画像は PNG で扱うため、クリップボードには合成結果の PNG (EXIF なし) を渡す。保存・共有・SNS 添付は EXIF 付き JPEG を使う。
- **字幕と文字スーパー**: 以前は字幕 canvas が無いときだけ文字スーパーを使っていたが、両方が表示中なら両方を重ねる (`planCaptureLayers()`)。
- **テスト**: `test/ut/client-capture-manager.test.js` (番組 ID の分解、要求後の書き換えに影響されないこと、sentinel、録画の撮影時刻、合成フラグの実測、書き出し失敗時の撮り直し、メタデータなし・PNG で EXIF を入れないこと、JPEG の再圧縮回避、縮小時の EXIF 保持、ネイティブの分岐)。
- **未検証**: 実ブラウザでの保存・クリップボード・共有シートの動作、実機 (Android / iOS) でのネイティブキャプチャと EXIF の読み取り、KonomiTV 側での読み取り互換。
- **残課題 (解消済み)**: ネイティブの EXIF・設定画面の項目は「視聴画面の残り」節で対応した。オフライン保存動画の視聴は番組情報を持たないため sentinel で書く。ライブの番組解決は放映中一覧 (全局) を 1 回取得する。

## 再生診断のクライアント表示 (2026-11-28)

視聴単位の UUID を配信開始に付け、Socket.IO の診断と再接続後のセッション取得を表示へつなぐ。世代の古いイベントを無視し、同じ警告をまとめ、解消通知で消す。待機が 8 秒続くかエラーが届いたときに状態と操作を表示する。詳細統計は表示中だけ更新し、固まりと復旧の観測は 10 秒以上の間隔で client-health へ送る。コピーする詳細値は数値項目の許可リストに限定する。

**未完了・未検証**: Web 映像の実況クライアントとコメントスケジューラは `BaseVideo.ts` 内に閉じており、今回の変更制約では実況エラーと統計を接続できない。複数の視聴コンテナが同時に存在する場合のセッション分離、実ブラウザ・ネイティブ実機での再生と診断表示も未検証。

## 放送回の所属競合と録画品質の判定を修正 (2026-11-28)

放送予定のサブタイトルは放送回に保存し、話数共通のタイトルには作品辞書の値を使う。表示は当該放送回を優先する。既存の話数タイトルは変更しない。放送回のシリーズ・話数が競合した場合は手動確定を保護し、それ以外の所属変更と録画リンク保存を同じトランザクションで行う。手動変更の履歴には放送回 ID も保存し、旧形式の履歴は従来どおり読み込む。MySQL の放送種別のエンティティ型を既存スキーマに揃えた。

話数の録画候補は録画結果を一括取得し、共通の録画品質評価を使って順位付けする。旧コメントの移行は別途用意した修復ツールを使う。

**マイグレーションの down では放送回と手動コメントが失われる。戻す前に `npm run backup` を実行する。**

## 複数バックエンドのライブ切替と死活監視 (2026-11-28)

`mirakurunPath` を default として維持し、追加の Mirakurun / mirakc を `backends` に登録できる。ライブは優先度・対象チャンネル・利用可否・遮断器に従って候補を選び、接続失敗または初回データ待ちの失敗時に別候補を試す。Service 内で状態 API とストリーム成否を監視し、管理者向け `GET /api/backends` で接続先の認証情報を伏せた登録情報と状態を返す。録画とデータ放送は default のみを使う。

配信中の上流切断時は TS の連続性を保てないため既存の配信枝を終了し、次の視聴開始時に再選択する。正常なセッションは自動的に切り戻さない。同一チャンネルの連続切替には 30 秒の制限を設ける。実バックエンドと視聴端末での切替は未検証。

## DLNA 機器とコンテンツのキャッシュ・読み取り API (2026-11-28)

既定無効の DLNA 設定を追加し、有効時に Operator が Python sidecar を管理する。機器の定期探索と手動の再帰同期で機器・コンテンツを DB に保存し、Service は読み取り API と操作用 IPC を提供する。同期失敗や機器のオフライン時にはキャッシュを削除せず、全件同期成功時に未検出の項目を stale とする。

## DTCP-IP 認証情報の管理 (2026-11-28)

- **背景**: DTCP-IP の機器証明書と秘密鍵を通常の設定値やログへ含めずに管理する。
- **変更**: 管理者向け API とシステム設定画面で、証明書・秘密鍵の登録、変更、削除、有効化と暗号化バックアップを扱う。一覧には値を含めず、平文の表示には認証有効時のパスワード再照合が必要。認証無効時は平文を表示できない。
- **検証と保存**: 16 進の 88 バイト証明書と 20 バイト秘密鍵を検証し、DTLA 署名と公開鍵・秘密鍵の一致も確認する。保存には `ISecretCrypto` を使う。バックアップの復元には同じ暗号化鍵が必要。
- **適用**: 有効な情報を `DtcpCredentialProvider` が sidecar 用環境変数へ変換する。変更は sidecar の次回起動から適用される。サーバの DI 登録と sidecar との接続は統合作業で行う。
- **テスト**: `test/ita/dtcp-credential-migration.test.js` は SQLite のマイグレーション up / down、暗号化した値の保存と復号、有効なプロファイルの切替と一意制約を確認する。実在の認証情報は使わない。
- **未検証**: 実際の認証情報と機器による DTCP-IP 認証・再生は未検証。
- **統合時の課題**: 共通の JSON パースエラー処理は不正な要求本文をログや応答に含め得るため、秘密情報を送る前に共通処理の秘匿化が必要。認証ガードや入力検証でルート到達前に拒否された reveal 応答の `Cache-Control: no-store` も未確認。

## 話数単位の視聴履歴を追加 (2026-11-28)

**背景**: 視聴履歴は録画ファイル単位 (`watch_history`) しかなく、シリーズ詳細の話数行の「視聴済み」は最新に更新された 1 ファイルの状態を映していた。同じ話数を別局で録った録画や、エンコード済みのファイルを見た場合でも、話数としては見たことになっていなかった。また録画の無い話数を手で既読にする手段が無かった。

**何をしたか**

- **話数の視聴状態の算出** (`summarizeEpisodeWatch()`): 話数に紐付く全録画のファイル単位履歴から `unwatched` / `watching` / `watched` を決める。どれか 1 本で `watched` (既存の 90% 完了判定の結果) があれば話数は視聴済み。進捗は duration を持つファイルの最大値で、最大のファイルを `bestRecordedId` / `bestVideoFileId` に持つ。
- **手動の視聴済み・未視聴** (`episode_watch_state` テーブル、`PUT /api/series/episodes/{episodeId}/watch`): 録画の無い話数も設定できる。
- **API**: `GET /api/series/{seriesId}/episode-watch` (シリーズの全話数)、`GET /api/series/episode-watch` (視聴状態を持つ話数の一覧、話数単位の視聴履歴画面用)、`PUT /api/series/episodes/{episodeId}/watch`。既存の `GET /api/series/{seriesId}/episodes` の `watchStatus` も同じ関数で求めるように変えた。
- **再生位置の引き継ぎ判定** (`resolveEpisodePlaybackCarry()`): 同じ話数の別録画へ移るとき、同じ放送回 (`recorded_series_link.broadcastId`) の別ファイルだけ秒数を引き継ぐ。別放送回・放送回不明は引き継がず `再生位置を引き継げません` を返す。両方の `videoFile.startAt` があれば番組時刻の差で補正する。
- **Annict**: 同じ話数が送信済みなら、別録画の視聴完了で外部の作品 ID 解決もキュー投入もしない。キューの一意制約 (seriesId, seriesEpisodeId) は従来どおり保険として残す。
- **クライアント**: 視聴履歴画面に「ファイル / 話数」の切替を追加した (既定はファイル)。話数の行から最大進捗の録画を再生でき、「視聴済みにする」で手動設定を切り替える。

**実装場所**

- 集約・判定: `src/model/series/EpisodeWatchStatus.ts`、`src/util/EpisodePlaybackPositionUtil.ts`
- 保存: `src/db/entities/EpisodeWatchState.ts`、マイグレーション `src/db/migrations/{sqlite/1794200000000,mysql/1794200020000}-AddEpisodeWatchState.ts`、`src/model/db/EpisodeWatchStateDB.ts`
- API 本体: `src/model/api/series/EpisodeWatchApiModel.ts`、ルート `src/model/service/api/series/{seriesId}/episode-watch.ts` / `episode-watch.ts` / `episodes/{episodeId}/watch.ts`
- 既存の話数一覧: `src/model/api/series/SeriesEpisodesApiModel.ts` (`IEpisodeWatchStateDB` を末尾の引数で追加)
- Annict: `src/model/metadata/annict/AnnictSyncQueueModel.ts` (`isEpisodeSent()`)
- 型・スキーマ: `api.yml` (components)、`api.d.ts`。経路の定義は各ハンドラの inline `apiDoc` に置いた (`annict-watch.ts` と同じ)
- クライアント: `client/src/views/WatchHistory.vue`、`client/src/model/api/series/{ISeriesApiModel,SeriesApiModel}.ts`

**注意点**

- **手動設定とファイル履歴は新しい方が勝つ**。手動で「未視聴」にした後に録画を見切れば、その視聴完了が見える (手動が常に勝つと、未視聴に戻した直後の再生が表示されない)。手動で「視聴済み」にした後に同じ録画を再生すると、再生位置の保存で履歴の方が新しくなり、視聴中などに戻る。
- **既存の表示が変わる**: 話数の `watchStatus` は従来「最後に更新されたファイル 1 本の状態」だったが、話数単位の集約になった。別のファイルを視聴完了していれば、同じ話数の別ファイルを途中まで見ても話数は「視聴済み」のまま (視聴中には戻らない)。
- 手動設定は Annict へ送らない (録画の視聴完了だけを送る)。手動で既読にした過去の話数を一括で Annict へ送られないようにするため。
- `episode_watch_state` の (episodeId, userId) の一意制約は SQL の仕様上 userId が NULL (認証無効・匿名の共有枠) の行を重複扱いしない。書き込みは読んでから行う方式にしたため、共有枠で同時に設定すると同じ話数に 2 行できうる。読み出しは `updatedAt` が新しい行を採る。
- 再生位置の引き継ぎは判定関数だけ。配信画面 (`WatchRecorded.vue` / 再生位置 API) からはまだ呼んでいない。
- 話数の視聴履歴 API は利用者の手動設定を `getRequestUserId()` で引く。ファイル単位の `watch_history.userId` は従来どおり null (共有) のまま。

**テスト**

- UT: `test/ut/episode-watch-status.test.js` (集約・最大進捗・手動との新旧・進捗の丸め)、`test/ut/episode-playback-position.test.js` (同一放送の補正・別放送・放送回不明・位置 0・範囲外)、`test/ut/episode-watch-api-model.test.js` (API 本体・利用者分離・機能無効)、`test/ut/annict-episode-dedupe.test.js` (別録画の視聴完了で再登録・再送しない、送信済みなら検索しない)、`test/ut/series-episodes-api.test.js` (既存の話数一覧の集約)
- ITA: `test/ita/episode-watch-sqlite.test.js` (全マイグレーションチェーンでの作成・取り消し・再適用、実 SQLite で集約・手動設定の上書き・利用者分離・話数一覧の watchStatus、IN 句の 500 件分割)
- 既存の期待値を更新: `test/ita/series-broadcast-sqlite.test.js` (後続マイグレーションを先に戻す、`SeriesEpisodesApiModel` の新引数)

**未検証**

- MySQL: マイグレーション SQL は既存の mysql 版を手本に手書きした。MySQL 実機での適用は未確認。
- クライアント: `npm run build` は通るが、スマホ幅 (320 / 393px) での表示と操作は未確認。
- 再生位置の引き継ぎは実際の画面遷移では動かしていない。

**残課題**

- 話数の手動設定を取り消す API (手動設定を消して自動判定へ戻す操作) は無い。今は「未視聴」「視聴済み」の切替だけ。
- 話数単位の一覧は全件を読んでから並べ替えてページングしている。視聴履歴が数万件規模になったら SQL 側のページングに変える。

## キャプチャライブラリ (サーバ保存・検索・アルバム・録画への遷移) を追加 (2026-11-29)

- **背景**: Web / ネイティブで撮ったキャプチャは端末の保存先に散るだけで、後から番組・話数で探せなかった。KonomiTV の Captures 機能に相当するものを、EXIF (KonomiTV 互換 XPComment と EPGS1 拡張) を正として DB へ索引化して持つ。
- **何をしたか**:
    - 保存: `captureStorageRoot` (既定 `data/captures`) に画像を置く。保存名は画像の sha256 から決まり、同じ画像は 1 件だけ登録される。DB (`capture` / `capture_tag`) は EXIF と同じ内容を持つので、SNS 投稿などで EXIF が消えても検索できる。
    - API: `POST /api/captures` (multipart、JPEG / PNG、20MiB まで)、`GET /api/captures` (番組名・シリーズ・話数・局・字幕・タグ・お気に入り・撮影日時と放送日時の範囲・並び替え・ページング)、`GET /api/captures/{id}`、`PUT` と `PATCH` (お気に入り・タグ)、`DELETE`、`GET .../file` (画像本体)、`GET .../thumbnail` (幅 480px の縮小版。生成できなければ原寸)、`GET .../watch-target` (録画を開く情報)、`GET /api/captures/albums?by=series|program|episode`、`POST /api/captures/rebuild` (管理者限定。保存先を走査して DB を再構築)。
    - Web キャプチャの保存先: `CaptureManager` に任意の `sink` を渡せるようにした。保存に失敗しても撮影結果は返し、`serverSave` に理由を残す。設定 > ビデオプレーヤの「キャプチャをサーバのライブラリにも保存」は端末ごとの設定 (既定 OFF、同期しない)。
    - クライアント: `/captures` (グリッド、絞り込み、シリーズ別・番組別・話数別のアルバム、お気に入り、タグ、複数選択のダウンロードと削除、取り込み、詳細)。ナビゲーションに「キャプチャ」を追加した。
- **実装場所**:
    - サーバ: `src/model/capture/` (画像の検証 `CaptureImageInspector`、保存先パスの解決 `CaptureStorePath`、EXIF → 列の写像 `CaptureMetadataMapper`、入力の正規化と応答の変換 `CaptureOptionUtil`、業務エラーの HTTP 振り分け `CaptureErrorUtil`、保存 `CaptureStorage`、縮小版 `CaptureThumbnailModel`)、`src/model/api/capture/CaptureApiModel.ts` (業務ロジック)、`src/model/db/CaptureDB.ts`、`src/model/service/api/captures.ts` と `captures/`
    - クライアント: `client/src/views/Captures.vue`、`client/src/components/captures/`、`client/src/model/state/captures/` (条件 → API の変換は `CaptureLibraryQuery.ts` の純粋関数)、`client/src/model/api/captures/`、`client/src/util/capture/CaptureManager.ts` (sink)
    - DB: `src/db/entities/Capture.ts` / `CaptureTag.ts`、マイグレーション `1794300000000-AddCapture` (sqlite) / `1794300020000-AddCapture` (mysql)
- **注意点**:
    - 所有者の分離: 認証有効時は登録したユーザーの画像だけが見える。他人の画像と同じ内容を登録しようとすると `409` で、内容は明かさない (sha256 が全体で一意なため)。認証無効・匿名時は `userId = null` の共有枠。
    - 撮影位置の確定: `watch-target` は録画 id が分かっていればそれを、無ければ放送の program id (局・サービス・イベント) で同じ放送の録画を探す。位置は「撮影時の録画開始時刻 (撮影時刻 − 再生位置) が録画の開始時刻と 10 秒以内に一致する」ときだけ付け、一致しなければ位置を付けずに開く。
    - 撮影日時の精度: KonomiTV / EPGStation の EXIF の時刻は秒精度なので、同じ秒の撮影は並び順が安定しない (ID で二次並べ替え)。
    - KonomiTV 旧形式で再生位置が欠けるものは、撮影時刻と番組開始時刻の差で補う (`source = konomitv` のときだけ)。
    - 放送日時 (`broadcastAt`) は番組の放送開始時刻。撮影日時とは別の値。
    - `rebuild` は走査した画像を実行者の所有として登録する (認証有効時、管理者が見られるように)。ドットで始まるもの (一時ファイル・`.thumbnails`) は対象外。
    - アップロードの 20MiB 上限は、ServiceServer の multer が一時ディレクトリへ書き終えた後に判定する。上限超過の巨大な本文は一時的にディスクへ書かれる (multer の `limits` を設定するには ServiceServer の変更が要る)。
    - sqlite のマイグレーションは実 sqlite で up / down / 再適用を検証した。mysql は実機で未確認 (手書き SQL)。
    - 視聴画面からの撮影はまだサーバへ保存されない: `BaseVideo.captureCompositeFrame()` の `new CaptureManager(env)` に `{ sink }` を渡す配線が要る (BaseVideo は今回の編集対象外)。
    - 録画視聴画面は `position` のクエリをまだ読まない (`WatchRecorded.vue` は対象外)。遷移先の URL には `position` を付けるが、位置は適用されない。
- **テスト**: `test/ut/capture-library-pure.test.js` (画像判定・寸法・保存名・パス解決・EXIF の写像・sentinel・正規化・業務エラー・アルバム・管理者 API の判定)、`test/ita/capture-library-sqlite.test.js` (実 sqlite でのマイグレーション、アップロード、KonomiTV 形式、PNG、拒否、重複、所有者の分離、検索、LIKE の特殊文字、タグ、削除、パストラバーサル、アルバム、撮影位置、再構築)、`test/ut/client-capture-library.test.js` と `client-capture-sink.test.js` (クライアントの純粋関数と sink)。
- **未検証**: HTTP 経由の multipart アップロードと配信 (`test:itb` は実行していない)、実ブラウザでの一覧・詳細・アルバム・タグ・複数選択の表示 (狭い端末での操作を含む)、mysql での動作、保存したキャプチャを KonomiTV で読めること。

**未完了・未検証**: 実況の接続状態と統計は「視聴画面の残り」節で接続済み。複数の視聴コンテナが同時に存在する場合のセッション分離、実ブラウザ・ネイティブ実機での再生と診断表示も未検証。

## 視聴画面の残り (実況の状態接続・キャプチャ EXIF と設定・Media Session の次話・視聴 URL の position) (2026-11-28)

再生診断・キャプチャ・Media Session の追加で残っていた接続を揃えた。

- **実況の状態**: `BaseVideo` に `getJikkyoConnectionState()` / `getCommentStats()` を公開ゲッターとして足し、`VideoContainer` の詳細統計パネルへ接続した (未生成のときは null)。実況クライアントの `onError` は `BaseVideo` から `jikkyoError` を $emit し、`jikkyo-connection-error` の window イベントで `WatchPanelComments` の「再接続を試行中」表示へ届ける。再接続の通知はクライアントあたり1回に抑え、コメント受信・接続復帰で消す。初期化は `createPlayer()` に置く (`mounted()` の上書きを避けるため)。
- **ネイティブのキャプチャ EXIF**: `NativeVideo.vue` は `composeNativeCapture` の第 3 引数に撮影時の番組情報を渡す。ライブは放映中一覧から撮影時刻の番組を選び、録画は `recordedId` / `videoFileId` と再生位置から録画番組を解決する (`BaseVideo` の `resolveCaptureSnapshot` と同じ解決手順)。`recordedId` は録画視聴の `VideoContainer` から prop で渡す。
- **キャプチャ設定**: 端末設定に `captureEmbedMetadata` (既定 true = 番組情報を埋め込む) と `captureFormat` (既定 `jpeg`) を追加し、`resolveCaptureOutputSettings()` (純粋関数) で解決して `BaseVideo` / `NativeVideo` の出力に使う。**PNG は EXIF を付けない** (設定画面の hint にも書いた)。SNS 添付も同じ撮影経路のため、PNG 設定では添付が PNG になり EXIF が入らない (上限超過時は従来どおり `fitCaptureDataUrl()` が JPEG へ変換する)。
- **オフライン保存動画のキャプチャ**: `OfflineVideoWatch.vue` が保存スナップショットから `createOfflineCaptureInfo()` で番組・局名・ファイル開始時刻・録画 ID を作り、`VideoContainer` → オフラインの各映像コンポーネントへ `captureOfflineInfo` prop で渡す。`BaseVideo` は要求時点の値をそのまま凍結して使う。
- **Media Session**: `MediaSessionController.setNextTrack()` で `nexttrack` を次話の有無に合わせて登録・解除する。録画の次話は `NextUpPanel` が `nextEpisodeAvailable` を出し、サイドパネルを使わない設定 (`isEnabledNextUpPanel` = false) でも media-only の非表示 `NextUpPanel` を置いて候補を得る (自動カウントダウン・キーボードは無効)。アートワークは録画がサムネイル (`./api/thumbnails/{id}`、JPEG)、ライブは局ロゴ (`./api/channels/{id}/logo`、PNG)。
- **視聴 URL の position**: `WatchRecorded.vue` が `?position=<秒>` を読み、通常の録画 (`type: 'Normal'`) の初回再生位置 `playPosition` にする。`VideoContainer.applyResumePosition()` は長さの範囲内 (`0 <= position < duration`) の値だけを視聴位置の履歴より優先し、範囲外・長さ不明は無視して従来どおり履歴から復元する。ストリーミング録画は対象外 (従来どおり)。解析は `ResumePositionUtil.ts` の純粋関数。
- **テスト**: `test/ut/client-capture-manager.test.js` (設定解決・オフライン情報・PNG の EXIF なし・EPGS1 の録画 ID)、`test/ut/client-media-session.test.js` (nexttrack の登録・解除、アートワークの type)、`test/ut/base-video-jikkyo-stats.test.js` (ゲッターの null 安全と現在値)、`test/ut/client-resume-position.test.js` (position の解析と範囲判定)。
- **未検証**: 実ブラウザでの EXIF 付き保存・クリップボード・共有シート、Media Session の次トラックボタン (OS 側のハードウェアキー) と再生中のアートワーク表示、詳細統計パネルの実況表示、オフライン保存動画のキャプチャ EXIF の実機確認、`?position=` の実ブラウザ確認。
- **未対応 (指示役統合待ち)**: 指示役の追加依頼「キャプチャを設定 `captureSaveToServer` が true のとき `CaptureServerSink` へ送る」は、この worktree に `CaptureServerSink.ts` / `ICaptureApiModel` / `captureSaveToServer` が無いため未配線。統合時の差分案は報告に書いた。
- **同期**: 新しいキャプチャ設定 2 項目は `ClientSettingsSyncKeys.ts` (編集許可外) に未登録のため端末間では同期しない。`captureCaptionMode` と同じく同期させるかは指示役の判断。

## 録画のバックエンド切替 (Cold Standby) と切替の診断記録 (2026-11-28)

段階 2 までライブだけだった複数バックエンドの候補選択を、録画の取得にも広げた。`backends` の追加バックエンドで `useForRecording: true` のものを、既定の Mirakurun が失敗したときの予備 (Cold Standby) として使う。既定の Mirakurun は `useForRecording` の値に関係なく常に先頭で、追加が無い従来の構成では録画の経路は変わらない。

- 候補の選択: `BackendRouter.selectForStream(channelId, 'record')`。既定を先頭に、`enabled`・`channels`・遮断器で絞った `useForRecording` の追加バックエンドを priority 順に続ける。録画の候補には `maxConcurrent` を適用していない (仕様どおり enabled・channels・遮断器のみ)。`data-broadcasting` は従来どおり既定の 1 件。録画の候補を初めて選んだ時点で Operator 側の健全性監視を開始する (Service とは別インスタンスで状態は共有しない)。
- 切替の試行: `RecordingStreamCreator` の `openWithFailover()` が候補を順に試す。接続失敗・HTTP エラー・`recording.firstDataTimeoutMs` 内に TS が来ないものは次へ進み、最後の候補の失敗は従来どおり呼び出し側へ返す。候補が 2 件以上のときだけ初回データを確かめる (`openServiceCandidate()` / `waitForFirstChunk()`)。確かめた chunk は `readable` で読んで `unshift()` で戻すため、読み手は失わない。録画の中止後は別の上流を開かない。プログラム単位の取得 (`programStreamMode: program`) は既定の 1 件のまま。
- 再接続: `RecordingUpstreamSession` の再接続 (`creator.reconnect()`) も同じ候補順で試す。直前と違うバックエンドの上流に切り替わった場合は `TsPatPmtGate` を通し、PAT → PMT がそろうまで TS を書かない (PAT から溜めた分をまとめて書く)。同じバックエンドへの再接続は従来どおり門を通さない (初回データの確認も従来どおり)。切替で捨てた byte は gap として数える (初回データ時刻は門が開いた時点に置く)。
- 記録: `recording_attempt` に nullable の `backendId` / `failoverReason` を追加 (sqlite `1794400000000`、mysql `1794400020000`)。`failoverReason` は直前の上流の終了理由と、同じ取得で失敗した候補の `id: 理由` を `; ` で連結したもの。理由は `BackendUrlRedactor` で資格情報を伏せる。録画単位の API (`GET /api/recorded/{recordedId}/recording-sessions`) と録画結果詳細 (`GET /api/recording-results/{sessionId}`) の attempt に任意項目として返す。既存の gap 計算 (`deriveRecordingGaps`) はそのまま切替を欠落として数える。
- 共有上流: `shareUpstreamStream` の lease の鍵は `priority:<値>:decode:true:backend:<id>` とし、別バックエンドの上流を同じ lease に混ぜない。初回データ確認付きで開いた上流は、最初の枝へ届いた chunk を渡す。
- ライブの切替の診断: `LiveStreamSourceManageModel` の切替イベントを `PlaybackSessionManageModel` が購読し、`attachChannel()` で channel を紐付けた視聴世代へ `UPSTREAM_UNREACHABLE` (`likely`、切替そのものは `info`、`backendId` は切替先) を出す。**`attachChannel()` を呼ぶ配線は未完了** (`StreamManageModel` / `LiveStreamBaseModel` の変更が必要で、この変更の範囲外。そのため現状はライブの切替診断は実際には出ない)。

実装場所: `src/model/backend/BackendRouter.ts`、`src/model/operator/recording/{RecordingStreamCreator,RecordingUpstreamSession,RecordingSourceLeaseManager,RecordingSessionTracker,TsPatPmtGate}.ts`、`src/model/service/playback/PlaybackSessionManageModel.ts`。

注意点: 切替は欠落を伴う。録画 TS は別の上流の途中から書き継がれるため、PAT/PMT 前の PES 断片を書かないことで復号の破綻を防ぐが、切替の前後の番組内容は連続しない。既定の Mirakurun の遮断器は録画の失敗も受け取るため、録画の失敗が続くとライブの遮断器にも効く。単体テストで候補の選択・切替・門・lease の分離を確かめた。**実際の複数 Mirakurun での録画切替は未検証**。mysql の migration は実 DB で動かしていない (sqlite の実行のみ)。

## レコーダーとの転送ジョブ (Move / ダビング受信) (2026-11-28)

**背景**: DLNA 録画機の録画を EPGStation へ移す (Move) と、録画機からのダビング受信を、画面を閉じても続けられるようにする。Move は録画機のコピー回数を消費し、FINALIZE の後は取り消せず、途中で切れると二重に送ると録画を失うため、安全側の判断を機械的に行う必要がある。契約は `doc/next-gen/CONTRACTS.md` §6。

**何をしたか**:
- 転送ジョブは Operator の `TransferJobManageModel` が持つ。状態は `QUEUED → PREPARING → TRANSFERRING → (FINALIZING) → VERIFYING → COMPLETED` で、`FAILED` / `CANCELLED` / `RECOVERY_REQUIRED` を取る。遷移表は `TransferStateMachine.ts` に 1 か所だけある。
- 実行は機器ごとに同時 1 件、全体は `transfer.maxConcurrent` まで。録画中の本数が `transfer.waitWhileRecordingCount` 以上なら新規の開始を待つ (`RecordingManageModel.getPowerCounts()` を読む)。
- 作成前に `preview` で probe だけを送る。コピー回数 0 の Move は「最後の Move」の警告、残数が不明は警告、残数 0 のコピーは拒否。保護録画は警告。容量が足りなければ拒否する。警告があるときは `acknowledgeWarnings: true` が無いと作らない。
- 保存先は `config.recorded` を優先順に空きで選ぶ (`selectRecordedDir`)。ファイル名は番組名を安全にした文字列にジョブ id と試行番号を付ける。
- 完了後は SHA-256 とサイズを検証し、`TransferRegistrar` で録画へ登録する。放送局は TS の network id / service id を優先し、外部情報の放送局名で補う。強一致の既存録画があればそこへ保存先だけを追加する。
- 再起動の復旧は `TransferPolicy.planRecovery()` が決める。何も送っていない `QUEUED` / `PREPARING` は実行待ちへ戻す。`TRANSFERRING` で FINALIZE 前のものは `resumeMove` で再開を試み、再開情報が無ければ失敗にして**再転送しない**。FINALIZE 後・完了不明のものは `RECOVERY_REQUIRED` にし、手動解決 (`resolve`) まで機器へ送らない。
- 取消は FINALIZE 前だけ。取消しと同時に機器が完了していた場合 (取消が効かなかった) は、ファイルを残して `RECOVERY_REQUIRED` にする。
- ダビング受信は `startReceive` を 1 つだけ動かす。待受は指定の私的 IPv4 だけ、送信元は登録済み機器のアドレスだけにする。受信 1 件ごとにジョブを作る (`mode: 'receive'`)。
- API は `/api/transfers` 系 (管理者限定。`AuthGuard` の `ADMIN_API_PREFIXES` に `/transfers`)。進捗は Operator → Service の IPC `notifyTransferProgress` で Socket.IO の `transferProgress` へ流す。

**実装場所**:
- 型・規則: `src/model/transfer/` (`TransferTypes.ts` / `TransferStateMachine.ts` / `TransferPolicy.ts` / `TransferConfig.ts` / `TransferJobView.ts`)
- 管理・実行: `src/model/transfer/TransferJobManageModel.ts`、登録: `src/model/transfer/TransferRegistrar.ts`
- DB: `src/db/entities/MediaTransfer{Job,Event}.ts`、マイグレーション `1794500000000` (sqlite) / `1794500020000` (mysql)、`src/model/db/TransferJobDB.ts`
- API: `src/model/api/transfer/` (Service 側)、`src/model/service/api/transfers/`
- 配線: `src/index.ts` (Operator 起動時の `start()` / 停止時の `stop()`)、`ModelContainerSetter.ts`、IPC (`IPCMessageDefine.ts` の `transfer`)

**注意点**:
- 登録は既存の `ImportJobManageModel` / `importExternalRecordedFiles` をそのまま使わない。後者は `importDirs` 配下のファイルだけを受け付け、録画保存先へ直接書いたファイルは通らないため、登録の手順 (放送局特定・強一致判定・録画作成・ビデオファイル追加) だけを `TransferRegistrar` に同じ部品で行う。
- `external_item` の `channelName` は現在の同期では常に null のため、放送局は TS 解析 (network id / service id) で特定する。TS でなく放送局が特定できない録画は `CHANNEL_UNRESOLVED` で失敗し、ファイルは残る (再試行で登録し直せる)。
- 失敗後の再試行は、FINALIZE 前なら新しい試行で Move し直す。FINALIZE 後で検証値とファイルが残っている取り込み失敗だけ、Move せずに登録し直す。
- `copy` は sidecar に未実装のため、事前確認で `COPY_NOT_IMPLEMENTED` として拒否する。
- 取消後の遅れた通知を受けるため、取消したジョブは sidecar の転送 id との対応を残す。

**テスト**:
- UT: `transfer-state-machine.test.js` (遷移・HTTP ステータス)、`transfer-policy.test.js` (事前確認の警告と拒否、復旧の分岐、ファイル名、設定)、`transfer-job-manage-model.test.js` (sidecar と DB の偽物で、同時 1 件・録画待ち・二重作成の拒否・取消と FINALIZE 後の拒否・取消後の完了・再試行・取り込みの再試行・手動解決・再起動の復旧・ダビング受信)、`transfer-registrar.test.js` (検証と登録)、`transfer-api.test.js` (API の表現とエラーの応答)、`transfer-ipc.test.js` (IPC の送信と進捗 push の中継)。
- ITA: `transfer-job-db.test.js` (SQLite の up / down / up、未完了の二重挿入の拒否、履歴)。MySQL は SQL 文を照合するのみ。

**未検証**:
- 実機レコーダーでの Move (コピー回数を消費する操作) は未検証。実機の probe / Move / 再開 / ダビング受信は指示役が実機で確認すること。
- sidecar の実プロセスとの結合 (RPC の往復・通知の順序) は偽物での検証のみ。
- `test:itb` は実行していない。

## 外部機器 (DLNA) の WebGUI と転送管理画面 (2026-11-28)

- **背景**: pydtcpip の TUI でできた機器の閲覧・録画の取り込みを Web UI から行えず、転送の進捗も見られなかった。
- **変更**: 録画済み画面に「ローカル / 外部機器」の切替を追加した。外部機器は DLNA が有効なときだけ出し、既定はローカルのまま。外部機器では機器一覧 (全機器) と 1 機器のフォルダ階層 (特定機器) を切り替え、タイトル絞り込み・並べ替え・複数選択・詳細・転送の確認を行う。ナビに管理者専用の「転送管理」を追加し、転送ジョブの一覧 (Socket.IO の進捗を反映)、詳細とイベント、取り消し・再試行・手動解決、ダビング受信の開始・停止を置いた。
- **表示の判断**: 残りコピー回数は数値 (残 N 回) / 0 (コピー不可、移動で録画が消える) / 不明 / 未取得を区別して表示する。取れていない値を 0 や無制限にしない。移動できない録画 (放送・保護・フォルダ・原本なし) は選択させず理由を出す (pydtcpip TUI と同じ判定)。
- **実装場所**: 表示判定と計算は純粋関数 (`client/src/util/DlnaItemUtil.ts` / `DlnaListUtil.ts` / `DlnaStatusView.ts` / `TransferUtil.ts` / `TransferWarningUtil.ts`)。画面は `client/src/components/dlna/` と `client/src/components/transfer/`、ページは `client/src/views/Transfers.vue`。呼び出しは `client/src/model/api/{dlna,transfer}/`、型は `api.d.ts` の `apid.*` を使う (画面だけの型は `TransferTypes.ts` の 3 つの別名と `TransferJobView` のみ)。Socket.IO は `ISocketIOModel` に `onTransferProgress` / `offTransferProgress` を追加した。
- **スマホ対応**: 一覧の列は狭い端末で落とし、日時は見出し下へ移す。転送の確認は警告を全文で出し、同意しないと開始できない。
- **capability の表示**: `GET /api/dlna/status` は `capability` (`resolveDlnaCapability` の結果、受信 `dtcpSink` / 送信 `dtcpSource` と理由) を返し、`DlnaStatusView.ts` はこれを優先する。capability の無い古い応答だけ状態から同じ判定を再現する。EPGStation から機器への保護コンテンツ送信は、送信用の認可済み実装が無いため常に利用不可 (理由は `SOURCE_NOT_IMPLEMENTED`)。
- **API との整合 (2026-11-29)**: 画面の転送 API を、サーバのルートと `api.d.ts` の型 (`apid.*`) に合わせた。事前確認は `items[].warnings` / `rejects` を使い、拒否が 1 件でもあれば作成しない (`canCreate`)。手動解決は `action` (`complete` = 取り込む / `fail` = 失敗として閉じる) を body で送る。ダビング受信は `POST /api/transfers/receive/start` (`interface` だけ。ポートと宛先名はサーバの設定、受け入れ先は登録済み機器) / `POST /api/transfers/receive/stop` / `GET /api/transfers/receive/status` を呼び、受信中の状態を画面に出す。`GET /api/transfers` の `state` は単一値と繰り返し (`state=A&state=B`) を受ける (単一値は 400 になっていた)。カンマ区切りは解釈しない。画面は繰り返し形式で送る (axios 既定の `state[]=` は受け側で別名になるため `indexes: null` で送る)。
- **放送局名 (DLNA)**: 外部録画の `channelName` は、sidecar が DIDL の `upnp:channelName` を返したときだけ保存する。現行の sidecar (`dlna-sidecar/epgstation_dlna_sidecar/dto.py`) は送っていないため、保存値は null のまま。sidecar 側の対応は未実施。
- **未対応**: 機器の手動 URL 登録、生 XML、章・サムネイル、移動の再開 (resumeMove)、ストリーム保存、保存先の指定。理由は対応表の I 節に書いた。
- **未検証**: 実機の録画機・実転送・受信は未検証。描画と操作の流れは、モックの応答を返すローカルサーバに対する headless Chromium で 375px / 1280px の表示を確認した範囲に限る。

## 視聴画面のキーボードショートカットと話数の別録画への再生位置引き継ぎ (2026-11-29)

**背景**: 視聴画面には既存のキー操作があり、同じ話数の別録画 (TS とエンコード済みなど) への切り替えでは再生位置を引き継いでいなかった。`src/util/EpisodePlaybackPositionUtil.ts` の判定 (同一放送回だけ引き継ぎ、録画開始時刻の差で補正) は実装済みだったが画面に接続されていなかった。

**キーボードショートカット**: 既存の視聴画面のキー (BaseVideo.handleExtraHotkey / DPlayer の hotkey / `src/util/VideoShortcutUtil.ts` の一覧) は正として残し、既存に無いキーの別名だけを足した。

- K = 再生 / 一時停止 (Space と同じ)、M = ミュート (Q と同じ)、P = PiP (E と同じ)、N = 次の話へ (録画のみ。Media Session の nexttrack と同じ処理)
- 処理は `client/src/util/media/KeyboardShortcutController.ts`。定義は `KeyboardEvent.code` で持ち、document の capture 段階で横取りして stopPropagation する (DPlayer の document hotkey・BaseVideo の container 側・NextUpPanel の N と二重に動かないため)
- 入力欄・選択欄・contenteditable・Vuetify の入力フィールドにフォーカスがあるとき、IME 変換中、Ctrl / Alt / Meta / Shift 付きは無視する
- キー・操作・対象と表記は `VIDEO_SHORTCUTS` の項目が正。コントローラーと「?」ヘルプ・設定画面の一覧はここから生成する。設定 OFF のときは別名を一覧から外し、ライブでは録画のみの N を外す
- Document PiP 窓の document にも listener を付け替える (`DocumentPipController` の `onDocumentChanged` を追加。任意の口で既存の挙動は変えない)
- 端末設定 `isEnableKeyboardShortcut` (既定 ON、端末ごと、サーバー同期しない)。古い保存値に無いときは `SettingStorageModel.getSavedValue()` が ON で補う

**再生位置の引き継ぎ**: `client/src/util/media/EpisodePlaybackCarry.ts`
- 再生中の位置は VideoContainer が登録する provider から読む (NextUpPanel は VideoContainer の子ではないため)。録画の再生中だけ登録する
- NextUpPanel のシリーズタブで話数の別録画を選ぶと、放送回 (話数一覧の broadcasts)・録画開始時刻と長さ (録画 API の videoFiles) を集めて `resolveEpisodePlaybackCarry` で判定する。引き継げるときは `?position=` を付けて遷移し、引き継げないときは理由を snackbar で出して先頭から再生する (`describeEpisodeCarryFailure()`)
- `WatchRecordedStreaming.vue` も `position` を読む。配信方式は開始位置 (ss) を先に決めるため、録画の長さ (`videoApiModel.getDuration`) が分かったうえで範囲内のときだけ `playPosition` に渡す。範囲外・長さ不明は無視する (WatchRecorded と同じ規則)。これで既定の配信方式でも引き継げる
- 引き継ぎは `/recorded/watch` と `/recorded/streaming/...` の両方に付く。詳細ページ・話数一覧だけの再生は対象外

**注意点**:
- 既存の BaseVideo の `c` (字幕) と `Shift+C` (キャプチャ) はそのまま。`C` は既存に無いキーとして定義しない
- 放送回が特定できない録画と別の放送回 (再放送・別局) は引き継がない
- 視聴画面の ↑↓ は今回の別名に含めない (既存の Ctrl+↑↓ のまま)

**実装場所**: `client/src/util/media/KeyboardShortcutController.ts` / `EpisodePlaybackCarry.ts` / `DocumentPipController.ts` (callback 追加のみ) / `src/util/VideoShortcutUtil.ts` (別名の項目と一覧の絞り込み) / `client/src/components/video/VideoContainer.vue` (生成・破棄・別名の処理・再生状態の登録) / `client/src/components/recorded/watch/NextUpPanel.vue` (シリーズタブの再生経路) / `client/src/views/WatchRecordedStreaming.vue` (position の読み取り) / `client/src/views/Settings.vue` と `client/src/model/storage/setting/**`。

**未検証**: 実ブラウザでのキー操作 (既存のキーとの二重動作がないこと)、Document PiP 窓でのキー操作、NextUp からの引き継ぎ遷移、配信方式での開始位置 (ss) の実測。単体テストはキー判定・listener の付け外し・一覧の絞り込み・URL 組み立てだけを確かめている。
## シリーズ詳細の収集状況ヒートマップと品質補完の提案 (2026-11-29)

- 品質不明は `unknown` とし、未来の放送予定を後続話からの推定より優先する。総話数だけ既知でも枠を作り、再放送候補はシーズンを照合して 4K を含めて検索する。

- **背景**: シリーズ詳細は録画の一覧と「欠番 N」「重複 N」のチップしか無く、どの話が保存済みで、どの話が品質異常 (ドロップ・スクランブル・欠落) か、未放送の話をどう扱うかが一目で分からなかった。欠番チップは SeriesContinuity の算出 (放送予定の総話数まで欠番の枠を広げる) のため、まだ放送されていない話も欠番に出ていた。
- **変更**: `GET /api/series/{seriesId}/collection` を追加した。話数ごとに `saved` (正常な録画あり) / `alternative` (品質異常の録画と正常な別放送回の録画があり、正常側が最良) / `quality-issue` (最良候補でも異常) / `missing` (放送済みと判定でき録画なし) / `not-aired` (放送予定の未来分しか根拠が無い) / `unknown` (判定できない・話数不明) を返す。集計は正常話数・欠番・品質異常・録画件数・話数の件数・重複を持つ。シリーズ詳細の上部に 1 マス 1 話のヒートマップを置き、マスを押すと話数一覧の該当話を展開してその位置へスクロールする。
- **判定の根拠**: 録画の品質は `RecordedQualityUtil` と `SeriesRecordingSelector` (最良候補の選び方) をそのまま使う。放送済みの根拠は (1) 放送回 (`series_broadcast`) の開始時刻が過去 (2) 話数の `airedAt` が過去 (3) 後続の話に録画がある、のいずれか。未来の放送回・`airedAt` があれば未放送。**総話数だけでは欠番にしない**。どの根拠も無い話は `unknown`。総話数が不明なら枠は既知の録画・話数の範囲だけ。
- **録画の件数と話数**: 枠は話数番号で作る。`recordedCount` は紐づく録画の件数、`playableCount` はそのうち保存先ファイルが実在する件数 (ファイル数ではない)。保存先が無い録画は再生候補に数えず、理由に「保存先が見つからない」を出す。
- **再放送候補 (提案のみ)**: `quality-issue` の話数だけ、EPG の番組 (作品名で 1 回だけ検索) から同じ作品・同じ話数 (話数番号の完全一致) の未来の番組を最大 5 件返す。予約・取り込み・元録画の削除は行わない。画面には日時付きで並べるだけ。
- **実装場所**: 判定は純粋関数 `src/model/series/SeriesCollection.ts` (`buildSeriesCollection` / `pickReplacementCandidates`)。材料の集めは `src/model/api/series/SeriesCollectionApiModel.ts` (録画・録画結果・保存先の確認は件数によらず定数回・200 件ずつのまとめ取り)。放送回の一覧は `ISeriesBroadcastDB.listBySeriesId()` を追加。ルートは `src/model/service/api/series/{seriesId}/collection.ts`。画面は `client/src/components/series/SeriesCollectionHeatmap.vue`、表示の純粋関数は `client/src/util/SeriesCollectionView.ts`。色だけに頼らず、アイコン・文字・`aria-label` で状態を示す。スマホ幅では折り返す。
- **注意点 (既存の SeriesContinuity を直接使わない理由)**: `analyzeSeriesContinuity()` は総話数で欠番の枠を広げ、録画間隔からのペース推定で「放送済みのはず」の話まで列挙する。録画の開始時刻が近い (間隔が数秒〜数分) と推定ペースが極小になり、欠番の列挙が数十億件になってメモリを使い切る (単体テストで OOM を再現)。そのため新しい判定では使わず、重複の数え方だけを同じ定義 (同じ話数に録画が 2 件以上) で再実装した。既存の「欠番 N」チップ・アラートは従来どおり SeriesContinuity の値を出すので、この画面の欠番数とは一致しない場合がある (新しい集計は未放送と不明を欠番に含めない)。
- **注意点 (同じ放送の判定)**: 両方の録画に放送回 ID があればそれで決める。放送回が無い録画どうしは、同じ放送局で開始時刻の差が 15 分未満なら同じ放送とみなす (録画の開始余白の違いを吸収するための近似)。
- **注意点 (切り詰め)**: 話数の枠は 1 回の応答で最大 2000 件 (`SERIES_COLLECTION_MAX_SLOTS`)。超えたら先頭から切り詰め `truncated` を立てる。集計は切り詰め前の全体で数える。話数不明の枠は切り詰めても残す。
- **テスト**:
  - UT `series-collection.test.js` (状態ごとの判定、未放送を欠番にしない、放送済みの欠番、録画件数と話数の区別、総話数不明、話数不明の枠、保存先なし、一覧の位置、切り詰め、重複、シーズン、再放送候補の絞り込み)
  - UT `series-collection-api-model.test.js` (材料の取得が定数回・200 件ごとのまとめ取り、EPG 検索は作品ごとに 1 回、機能無効とシリーズ不在)
  - UT `client-series-collection-view.test.js` (表示の純粋関数)
  - ITA `series-broadcast-sqlite.test.js` の追加ケース (実 SQLite で放送回・話数・保存先の有無を読んで判定する)
- **未検証**: 実ブラウザでの画面 (375px / 1280px のマスの折り返し、クリックでの展開とスクロール) は未検証。指示役が実機で、`curl -s 'http://localhost:8888/api/series/<seriesId>/collection' | head -c 800` で応答を、シリーズ詳細画面でマスの押下を確認すること。EPG の再放送候補は作品名の検索に依存するため、同名の別作品や表記ゆれは拾えない場合がある。

## 2026-11-29 トル数の録画保存と番組検索連携

- Toru の最新正常キャッシュから録画開始時のトル数・基準値・取得時刻を保存する nullable 列を追加。外部通信は録画処理から行わず、6 時間以内の値だけを記録する。古い録画は NULL のまま、0 トルは有効値として扱う。
- 番組検索に popularity / toruCount ソートと地域・放送グループ絞り込みを追加。キャッシュで全候補をソートしてから件数制限する。
- Torne client の有効化は管理者が設定する `EPGSTATION_TORU_ENABLED=true` と6個の `EPGSTATION_TORNE_*` 環境変数がすべて揃った場合だけ許可する。Operator が EPG 更新後に取得・更新し、原子的な `data/toru-cache.json` を Service と共有する。EPG 更新時は外部通信せずキャッシュを再照合する。
- `/api/schedules/toru-counts` / `toru-ranking` / `toru-status` / `toru-refresh` を追加。ランキングは時刻・放送グループ・地域・ジャンル・無料放送・予約状態の複合条件で絞り、予約と録画状態を番組 ID で一括照会してソート後にページングする。手動更新は管理者限定で15分間隔、無効時503・頻度制限429・上流失敗502。
- Recorded のトル数スナップショット migration を SQLite / MySQL / PostgreSQL に追加した。
- 詳細: `doc/toru-integration.md`
- 検証: `npm run compile` は成功。Toru UT / ITA、全体テスト、lint は作業終了時の結果を後続に記載する。

## 2026-11-29 ダッシュボード標準・個人レイアウトの保存と同期

- システム標準レイアウトを `AppSetting.dashboard.systemLayouts` に公開版・下書き・公開履歴として保存する。下書き保存、公開、履歴からの復元は下書き revision で競合を検知し、公開履歴を最大 20 件保持する。
- 個人レイアウトは `ClientSetting` のユーザー別データへ端末ごとに保存し、revision 比較で同一端末の同時更新を拒否する。異なる端末区分の更新は独立して保存する。
- 認証無効または匿名時の個人設定はサーバーの共有 userId=0 へ書かず、サーバー URL・ユーザー ID で分離したクライアントストレージへ置く。保存失敗・オフライン時は端末別 pending を残し、同一端末の競合ではローカル版とサーバー版を保持する。
- レイアウト JSON は共有レジストリ検証器で検証する。汎用 `/client-settings` PUT からのレイアウト更新を拒否し、専用 API の revision 検証を迂回させない。
- 詳細: `doc/customizable-dashboard.md` の第 1・16〜18 節。
- 検証: `npm run test:ut` 成功 (全体行カバレッジ 82.87%)。client build は同作業の別記録を参照。実ブラウザ同期、管理者権限の HTTP 結合確認は未検証。

## 2026-11-29 ダッシュボード同期テストとトル数録画一覧の補完

- 個人設定の UT Repository が `create()` で保存値を空 JSON に置き換えていたため、ユーザー分離・同端末競合・別プロセス CAS の再現性が失われていた。スタブを TypeORM の受け渡しに合わせ、別端末更新の独立保存も含めて確認する。
- クライアント設定同期テストに `reflect-metadata` をロードし、テストファイル単体でも decorator 初期化できるようにした。AppSetting undo は現在値にシステム標準がある場合、履歴 DB を参照する前に専用 API の利用を拒否する。
- 録画一覧へ録画時点トル数順の切替を追加。API の `sortBy=toruCount` は SQL で `NULL` を末尾にしてから offset / limit を適用し、同数は録画日時・ID の降順で整列する。
- Toru 状態は `recordingStatus=completed` だけを録画済みにし、partial / failed / canceled / null を `unknown` とする。トル数の放送グループは GR / NW1〜NW40 / BS / CS を明示し、未対応波を BS に割り当てない。
- 詳細: `doc/customizable-dashboard.md`、`doc/toru-integration.md`。
- 検証: `npm run compile`・`npm run lint`・`npm run test:ci`・`cd client && npm run build` 成功。UT 3205 / ITA 248 / ITB 83 件が成功し、dashboard layout OpenAPI の匿名 401・一般ユーザー 403・管理者 200 も ITA で確認した。録画一覧の URL 切替 UI を追加したが、Playwright Chromium はこの macOS sandbox で Mach port 起動制限により開始できず、接続済みブラウザも利用不可だったため画面幅・操作・実測性能は未検証。iOS / Android 実機と Torne 認証情報も今回利用できず未検証。過去 `/tmp/epg-dashboard-work/` の画像・計測は今回の証拠として扱わない。

## 2026-11-29 レビュー指摘の修正

- Recorded のトル数順で CASE 式を直接 `ORDER BY` せず、NULL 判定の計算列を選択して別名で並べる。TypeORM の JOIN + skip/take distinct pagination で alias error を避け、NULL 末尾・0 件・同値時の録画日時 / ID 降順を保つ。`hasOriginalFile` の再取得後もページ内 ID 順を維持する。
- クライアント設定の transaction は SQLite / better-sqlite3 の DataSource ごとに直列化する。標準設定と個人 dashboard の両方を同じ queue に通し、ユーザー単位のロック、CAS / 409、ユーザー分離を維持する。MySQL pool は並行 transaction のままにする。
- ダッシュボード編集のモバイル操作ボタンは可用幅内で縮む。シリーズ表示中は録画トル数順を無効化し、ハンドラも URL を変更しない。
- 検証: `npm run compile`、`npm run lint`、`npm run test:ci`、`cd client && npm run build`、`git diff --check` は成功。ITA 249 件、ITB 83 件が成功し、UT カバレッジは 82.86%。build には Vite の既存 deprecation / chunk size warning が出る。実 WebKit 320px の修正後 bounding box とタップ操作は未検証。ブラウザ起動は Playwright cache 作成時の `EPERM` で止まったため再試行せず、レビュー時に計測された修正前 scrollWidth 336px / 編集ボタン右端 335.7px を記録する。
- WebKit 録画一覧の console error は実アプリ再現を確認できていない。実 API は `/api/rules/keyword` から `{ items: [...] }` を返すが、fixture は未実装時に `{}` を返し得る。PWA の Service Worker が有効な状態では `page.route()` interception が迂回される可能性があるため、実ブラウザでの確認時は Service Worker を block し、fixture に正しい API 応答を用意する。

## 2026-11-30 ホームの個人レイアウトと初期配置の復帰を修正

- ログインなしの端末ローカル設定と、同期前の個人レイアウトを、ホームの表示と編集に反映する。ほかの端末は引き続き標準を継承する。
- 編集中の標準・組み込み初期値への復帰は、保存前の編集として扱う。別端末の下書きを維持し、元に戻す・やり直す操作でも復帰の指定を復元する。

## 2026-11-30 トル数連携を既定で有効にする

- 認証情報6項目が揃っていれば、`EPGSTATION_TORU_ENABLED` を省略してもトル数を取得する。明示的な `false` は停止指定として扱い、認証情報が不足する場合は外部通信しない。

## 2026-11-30 ネイティブプレイヤーの操作バーをDPlayerの配置に合わせる

- 録画のシークバー、左側の再生・音量・時刻、右側の再読み込み・キャプチャ・設定・PiP・拡大表示の順を揃える。タッチ端末では再生と±10秒操作を映像中央へ置く。
- iOSとAndroidの再生エンジンへ音量・速度・音声選択・PiPを接続し、設定からループ、実況表示、詳細統計を操作できるようにする。

## 2026-11-30 トル数連携の認証情報を管理画面から設定する

- 「設定ファイル → トル数 (Torne)」で有効／無効と認証情報6項目を設定できる。認証情報は暗号化して保存し、取得・更新応答では伏せ字にする。同じ伏せ字を含む別項目の保存でも認証情報は保持する。
- Operator・Service の起動時に設定を読み、認証情報を利用する直前に復号する。既存の環境変数を優先し、管理画面の変更は再起動後に反映する。

## 2026-11-30 トル数の未設定を「無効」と区別し、設定画面への導線を出す

- 利用者から「トル数の設定箇所がない」と報告があった。設定項目 (`torne`) は一覧に出ていたが、(1) 認証情報が未入力の状態が「機能無効」と同じ表示になり、ランキング・ウィジェット・番組表のどこからも設定画面へ行けなかった、(2) 設定ファイルの検索で「トル数」と入力すると有効切替の 1 行だけが出て認証情報の欄が隠れた、ことが原因だった。
- `GET /api/schedules/toru-status` に `setupState` (`ready` / `disabled` / `unconfigured`) を追加した。`enabled` は従来どおり `setupState === 'ready'` と同じ意味で残す。`getTorneSetupState()` が有効フラグと認証情報を分けて判定する。
- 人気番組ランキング (`/ranking`)、ホームの「人気番組」「注目番組」ウィジェットは、未設定・無効のときに文言を分けて設定画面への導線を出す。取得失敗時も同じ導線を出す。番組表の「トル数の表示」ダイアログも未設定を案内する。導線は管理者かつ `systemSettings` 有効のときだけ出し、一般ユーザーには管理者への案内だけを出す。
- 導線は `/settings/system?tab=config&keyword=トル数` で、設定ファイルタブを開いてトル数の項目だけに絞る。`?tab=config` と `keyword` を受けられるようにした (従来は `?tab=series` のみ)。
- 設定ファイルの検索はセクション名・キーに一致したとき、そのセクションの入力欄をすべて出すようにした。欄単体の一致は従来どおり欄ごとに絞る。
- 保存直後は起動時の状態を表示するため、再起動まで「未設定」のまま見える。保存時の「再起動が必要」表示で案内する (未対応の課題)。
- 検証: `npm run compile`、`npm run lint`、`npm test` (UT 3575 件・ITA 260 件、UT 行カバレッジ 83.23%)、`cd client && npm run build` は成功。新規の単体テストは `test/ut/client-toru-setup-util.test.js`、`torne-environment.test.js`、`toru-count-manage-model.test.js`、`app-setting-api-model.test.js`。実ブラウザでの導線表示・狭い端末での折り返しは未検証。

## 2026-11-30 iOS CI のランナー待ちを減らす

- iOS のビルドと Simulator スモークテストを同じ macOS ランナーで順番に実行する。別ランナーの起動と成果物の到着待ちをなくし、ビルドしたアプリを直接検査してから公開用成果物を作る。


- 録画堅牢化 第21工程: 分割保全の時刻指定復帰・連番索引・非破壊派生MKV（既定無効）、登録/移動/外部コマンド参照保護、原本回収証跡の所在照合、受信品質監視（既定無効）、明け渡しEPG照合、EPG取得優先順、EDCB予約追加パラメータ。実環境未検証。

- 録画堅牢化 第22工程: EDCB新規予約詳細GUI、EPG局内部分取得保全と差分transaction rollback、実書込み側背圧と品質再接続の競合修正、外部command queue参照、PostgreSQL互換migration。

- 録画堅牢化 第23工程: 番組指定分割保全の厳密なEIT照合付き再起動復帰（既定無効）、通常録画終了時fsync/close確認（fsync設定可能）、Chromium音声出力障害の診断。

- 録画堅牢化 第24工程: 中断回収の原本/復旧先照合と非破壊終端証跡、確認日時・GUI設定/表示、DB migration。既定無効、再回収なし。

- 録画堅牢化 第25工程: 終了確認済み分割断片の読み取り専用Range/HEAD/保存、MPEG-2個別再生・シーク・切替、ARIB字幕処理接続（実字幕未検証）、録画参照・並行照合・タイムアウト管理。既定無効。

- 録画堅牢化 第26工程: 部分主TSの識別・サイズ照合付き読取、順番再生、未確定・取得異常で停止、MPEG-2変換専用error通知、別fs検証。既定無効。
- 録画堅牢化 第27工程: 計測済み断片時間の合算・跨断片シーク、再取得時の長さと実時刻到達確認。
- 録画堅牢化 第28工程: Service終了時の未確認参照のOperator内保留、所属再確認中の重複取得防止、ストレージ診断表示。永続化・子孫終了は未完。
- 録画堅牢化 第29工程: Service参照の付与前SQLite永続記録、Operator強制終了後の保留復元、記録異常時の全体保留/新規参照拒否、起動録画復帰保護。安全な解除は未実装。
- 録画堅牢化 第32工程: 保存先復旧のFD固定コピー、排他的作成、短い書込・EOF・hash・永続化検証。上書き/原本削除なし。再復旧DB公開は未完。
- 録画堅牢化 第33工程: 連続HLSの世代付きinit/discontinuityの未接続基盤。合成2断片の実復号にフレーム欠損を検出したため公開しない。連続再生は未完。
- 録画堅牢化 第34–35工程: 既存保留原本の証跡ID/hashに限定した別dirコピーの未接続基盤。連続HLSのtrack ID/timebase/stsd同一性検証、実Service HTTP/HLS.js Chromium・WebKitの合成2断片再生gate追加。FFmpeg互換性・実録画パイプライン・再公開DB transactionは残課題。
- 録画堅牢化 第36工程: 別保存先再公開のDB履歴/状態/動画pathを実SQLite transaction/CASで一括確定する未接続基盤。履歴の保全、回収/孤立cleanupのfail closed、診断GUIで旧先と区別。実行設定は有効化していない。
- 録画堅牢化 第37工程: 既定OFFの明示1証跡別保存先再公開、回収との相互排他、全体参照/idle/設定世代/容量lease・原本hashをコピー中も確認し一括DB確定。中断候補保全・再利用禁止。実SQLite合成fixtureでのみ動作確認、本番未有効化。
- 録画堅牢化 第38工程: 有界の連続HLS preflight実ランタイムadapterと厳格fMP4終端チェック、合成TSから実FFmpeg/packager/HTTP/HLS.jsのChromium/WebKit再生、障害/停止未確認時の明示fallback。通常録画ルートは未変更、実録画/字幕/長時間は未達。
- 録画堅牢化 第39工程: R04有界preflightの期限・取消・後着producer停止・cleanup未確認の保全。合成TS実runtimeと異常系再検証。実録画ルート/字幕/長尺は未接続。
- 録画堅牢化 第40工程: 断片HTTP同一FD検証共通化と内部ownerによる全体＋断片参照の実close管理。合成TS/実FFmpeg子processで断片間ref保持・失敗停止・未知stop確認を検証。実録画連続routeは未公開。
- 録画堅牢化 第41工程: 断片参照ownerの外側取得/DB deadline、後着の実stop/close確認に限定した参照解放。取得・終了不明は安全保留、実録画ルートは未公開。

## 2026-12-15: 録画共有リンク・アクセス上限・緊急停止

- 管理者による時限トークン発行、共有専用 GET/HEAD と Range、IPグループ・回数・転送量の制限、個別/録画単位/全失効、緊急停止、DB永続化と管理UIを追加。既定無効で既存認証を維持する。実環境のCloudflare設定は変更しない。詳細は [録画ダウンロード共有](download-share-design.md)。

- 監査ログ（30日、最大約10万件）、管理者による閲覧、失効Webhook/Discord通知（opt-in）、IP情報の定期削除、ファイル変更時の失効を追加。合成ファイルを使用した大容量試験を任意実行できるようにした。

- 発行・失効確定の監査をDBトリガーで状態更新と原子化。停止中発行のDBガード、監査障害時の緊急停止、稼働中の再開操作の冪等化、独立SQLite接続・署名付きWebhook配送試験を追加。

- 直DL専用構成を明記。リンク単位・Service全体の帯域上限、全リンク合計の接続上限、Range単位の進捗・速度・ETA表示を追加。帯域待ち中の緊急停止、並列転送の上限共有をHTTP試験で確認。

## 2026-12-29: Whisper / OCR 試験の CPU・GPU 計測

- Whisper / OCR の管理者向け試験で、実行中のホスト全体 CPU 使用率と NVIDIA GPU 使用率を 2 秒間隔で測定し、平均・最大値を状態 API と保存結果に追加。GPU 非対応・取得失敗は値を省略して `gpuUtilizationAvailable: false` で表す。合否基準は番組長の半分以内という所要時間のみ。

## 2026-12-29: 認証無効時の管理操作を許可

- **変更**: `auth.enabled` が false のとき、Whisper / OCR 試験、DTCP source 選択、Torne 接続テスト、システムダッシュボード設定、録画共有の管理 API を全利用者が使えるようにした。認証有効時の未ログイン 401 と一般利用者 403 は維持する。
- **画面**: 認証無効時も DTCP source の操作と録画共有タブを表示できる。DTCP 資格情報の秘密値表示は引き続き認証有効時のみ。
- **前段認証**: 認証無効時は管理者向け操作も全利用者に許可する。外部公開する場合は前段の認証を必須にする。systemSettings などの機能トグルは維持する。

## 2026-12-29: トル数の全国 / 地域表示切り替え

- 番組表メニュー「トル数の表示」にブラウザーごとの集計範囲設定を追加。既定は全国計、地域表示は従来の局別トル数と地域別人気度を使う。
- 地域別の基準値・倍率・人気度をトル数 API に追加し、人気番組ランキングと検索の並び順も選択範囲に合わせる。既存 API クライアント向けに追加項目は省略可能とする。
- 番組詳細は全国表示で全国計と局別値、地域表示で地域値と全国計を併記する。録画済みのトル数スナップショットは全国計のまま。
