# ストリーミング刊新 (低遅延・iOS/Android 対応・iOS 26 対策)

## バックエンド切替の手動計測

`tools/playback-harness` の `live-failover` / `recording-failover` は、指定した loopback URL で偽 Mirakurun を2台起動し、バックエンド切替と上流解放を測る。実行前に検証用 EPGStation の `mirakurunPath` と `backends` を偽サーバのポートに設定する。ハーネスは `GET /api/backends` の URL 一致を確認し、不一致時はライブ要求・予約作成へ進まない。録画シナリオは指定時間の予約を実際に作成するため、専用の検証サーバと空き時間帯でのみ実行する。ffmpeg を PATH に置くか `--ffmpeg` で指定する。

モバイルのネイティブライブ再生では、実況を WebView の単一 canvas に重ねる。ネイティブの時計イベントと補間を使い、一時停止・バッファリング・バックグラウンド音声中は描画の進行を止める。実況の遅延計算とミュート判定は DPlayer 経路と共通。字幕は未対応で、実況の実機検証は未実施。

実験的なネイティブ録画再生は Android では映像コーデックに対応する HW デコーダを確認して Range 対応の元ファイルを再生し、対応しなければ DPlayer に戻す。iOS は録画 HLS の variant を待って開始し、シーク時は指定位置から配信を作り直す。再生位置は録画全体を基準に履歴・背景音声へ通知し、実況は過去ログを使用する。実機検証は未実施。 ゲートウェイは上流の `Content-Length` を中継する (落とすと ExoPlayer が長さ不明としてシークできない)。変換 HLS の時計は開始位置 (整数秒) からの相対値で、OS によらず開始位置を足し、範囲外のシークは配信を作り直す (`NativeVideo.vue` の `getHlsOffset()` / `seekRecorded()`)。

ネイティブの録画 HLS (iOS) の 1 フレーム送り・戻しは、再読み込みでは動かない (開始位置が整数秒へ丸められるため) ので、読み込み済みの映像の中をネイティブのシークで動かす。開始位置より手前へは行かない (`resolveNativeFrameStep()`)。

本ドキュメントは 2026-07 のストリーミング周りの改修内容と運用方法をまとめたもの。

## 音声専用配信

モバイルアプリのバックグラウンド再生向けに、`GET /api/streams/live/{channelId}/aac` と `GET /api/streams/recorded/{videoFileId}/aac` は音声を1本だけ ADTS (`audio/aac`) で返す。`audioTrack` は `main`、`sub`、音声 ES の数値インデックスを受け付け、`all` は受け付けない。`bitrate` は省略または 64 / 96 / 128 / 192 kbps、録画の `ss` は開始位置を秒で指定する。外部ネイティブプレイヤー向けに query token で認証できる。

画質プロファイルとは独立した ffmpeg コマンドを使い、映像・字幕・データを出力しない。ビットレート未指定で音声フィルタやデュアルモノラルの分離が不要なら AAC をコピーし、それ以外は AAC に再エンコードする。音声の選択は既存の `AudioTrackUtil` を共用し、tsreadex を通した場合の副音声は分離済み ES を選択する。ライブは既存の `LiveStreamSourceManageModel` の受信を共有し、録画は既存の TS byte seek または encoded 入力のシークを使う。配信中はサーバー側で10秒ごとに keep し、レスポンスまたはストリームの終了時に停止する。Web UI の画質一覧や設定プロファイルには追加しない。

## ハードウェアエンコーダの自動判定

`hardwareEncoder` は `auto` (既定) / `qsv` / `nvenc` / `vce` / `videotoolbox` /
`software` を選ぶ。Service 起動時に `HardwareEncoderDetector` が一度だけ
QSVEncC / NVEncC / VCEEncC の `--check-hw` (終了コードと出力) と、設定された ffmpeg の
`-hide_banner -encoders` を調べる。名前が一覧にある候補は H.264 / HEVC ごとに黒画面を1フレーム試し変換し、
終了コード 0 のみ利用可能とする。3秒で timeout し、QSV は `format=nv12`、ほかは `yuv420p` を使う。
結果は singleton にキャッシュし、配信開始ごとの外部プロセス起動は行わない。

同じ起動時検出で HEVC Main10 の1フレームを一時ファイルに作り、OS別の FFmpeg HW decoder
(macOS: VideoToolbox、Windows: D3D11VA / DXVA2 / CUDA / QSV、Linux: VAAPI / CUDA / QSV)
で実際に復号できるかも試す。高さ2160以上の10bit HEVCを FFmpeg で再エンコードするときだけ、
成功した decoder を `-hwaccel` として入力前に指定する。HW frame surface は後段へ渡さず、既存の
scale / 色変換フィルターとの互換性を保つ。ソフトウェア x265 がなく試験素材を作れない場合や
HW decode を確認できない場合は software decode を使う。copy と rigaya 経路は変更しない。
検出結果は起動ログの `hevc-main10-decode` に記録する。

`cmd` を省略した配信プロファイルは、選択結果に応じて ffmpeg の `h264_qsv` /
`hevc_qsv`、`h264_nvenc` / `hevc_nvenc`、`h264_amf` / `hevc_amf`、
`h264_videotoolbox` / `hevc_videotoolbox`、または libx264 / libx265 を使う。
rigaya の検出に成功した場合は QSVEncC / NVEncC / VCEEncC と ffmpeg remux のパイプラインを使う。
録画ファイル入力の rigaya 経路には `--avsync forcecfr --fps 30000/1001` を付ける。
HEVC の MP4/fMP4 出力には `-tag:v hvc1` を付ける。手書き `cmd` は一切変更しない。

検出失敗・タイムアウト・手動指定の利用不可は software へフォールバックし、info/warn ログへ残す。
VideoToolbox は bitrate を必須として `-b:v` を指定し、live は `-realtime 1 -allow_sw 0` を使う。
8bit SDR 出力の色変換は HDR フラグではなく、原色と伝達特性で決める。録画素材は ffprobe の stream 情報に加えて最初にデコードした映像 frame の `color_transfer` を読み、取得できない場合は stream 値へ戻す。BT.2020 原色の SDR (BT.2020-10/12、BT.709、SMPTE 170M 等) と HLG は、縮小後に ffmpeg `colorspace` で BT.709 へ変換し、HLG に tone-map は掛けない。日本の4K放送の HDR は HLG を使い、HLG は SDR 互換表示を前提にした方式 (ITU-R BT.2100 / BT.2408)。SDR 番組を HLG と誤判定して hable 等を掛けると暗さや色温度のずれが出るため、BT.2020 SDR 互換経路を使う。本物の HLG も SDR 表示での互換画を保つ。PQ は `zscale` / `tonemap` が両方ある場合だけ tone-map し、無い場合は BT.2020 SDR 互換変換へ落として warning を出す。出力へ BT.709 の原色・伝達特性・行列タグを明示する。10bit SDR/HEVC Main10 出力と rigaya 系エンコーダは変換対象外。rigaya は対応オプションを確認できないため入力画素を維持し info ログを出す。
`GET /api/config` の `hardwareEncoder` と設定フォームの選択肢は同じ検出結果を使う。

## MPEG-2 TS の Original 直接再生

MPEG-2 映像を含む MPEG-TS だけ、サーバーで再エンコードしない `Original (MPEG-2)` を選べる。クライアントは固定 SHA の `mpeg2toh264` を使い、WASM と Worker、MSE / ManagedMediaSource で MPEG-2 TS を H.264/fMP4 へ変換する。WebCodecs や `SharedArrayBuffer` を必須とする実装ではなく、ローカルソースにも COOP/COEP の要求はないため、SNS 外部画像・データ放送を壊す全体ヘッダー追加は行わない。対応判定は Worker MSE または通常 MSE の AVC 対応で行い、非対応ブラウザーでは選択肢を出さない。詳細な制約 (MPEG-2 I/P/B、4:2:0、AAC-LC TS など) は `client/node_modules/mpeg2toh264/README.md` を根拠とする。

- ライブ: `GET /api/streams/live/{channelId}/original`。共有受信から分岐し、`config.tsreadex` があれば既存の `-x 18 -n -1 -a 13 -b 7 -c 5 -u 5 -` を通し、未設定なら TS をそのまま流す。`-b 7` は副音声を保持するため変更しない。EIT[p/f]・時刻・BIT の既存 Transform は維持する。
- 録画: `GET /api/videos/{videoFileId}/original`。MPEG-2 MPEG-TS と判定できた録画だけ (`video_file.type=ts/encoded` の両方)、元ファイルの Range を `video/mp2t` で返す。MP4 等の encoded は SourceAnalyzer の transport で除外する。シークは 188 byte 境界へ切り下げ、`req.aborted` / `res.close` で旧 ReadStream を destroy する。ファイル長を超える Range は `416` と `Content-Range: bytes */<size>` を返す。従って再生用のサーバーエンコーダーや tsreadex コマンドは作らない。
- 録画詳細・視聴履歴・DPlayer の画質メニューは `playback-options.profiles[].modes` を正として Original MPEG-2 を表示する。録画 TS の直接配信は保存した視聴位置から Range で開始し、配信方式切替時も `playPosition` を親画面へ渡す。録画中の Original MPEG-2 は末尾へ追いついた後の Range 再試行契約が複雑になるため、視聴選択肢へ出さない。
- 録画 Original MPEG-2 の開始時自動再生は M2TS-LL と同じく Safari / iOS 以外で有効にする。`VirtualTimeline` が DPlayer の seek を置き換えるため、シーク前に再生中なら `BaseVideo.setCurrentTime(..., true)` が seek 後に `play()` を呼び、一時停止中なら `false` で pause 状態を維持する。`resume` を省略する経路は再生状態を変更しない。Original の再生成時も DPlayer の type は `mpeg2toh264` とする。
- tsreplace の HEVC TS (`stream_type=0x24`) は `video_file.type=encoded` で登録されても、`original-hevc` として Original 配信方式の候補へ表示する。対応端末で選択した実体は `GET /api/videos/{videoFileId}/original` の `video/mp2t` Range 応答を `mpegts.js` の MSE/MMS へ直接渡す経路であり、録画再生のためにサーバーで ffmpeg / tsreadex を起動しない。判定は拡張子でなく `SourceAnalyzer.transport === 'mpegts'` と映像 codec `hevc` を使う。固定 SHA (`bf4e49d0ff004cf7546237393a62c66e4b926dca`) の tsukumijima mpegts.js fork は `TsDemuxer` の HEVC NAL / `HEVCDecoderConfigurationRecord` 処理、`features.js` の `mseH265Playback` 判定、`Transmuxer.switchPrimaryAudio()` / `switchSecondaryAudio()` を持つため、この経路で利用する。MSE/MMS の HEVC 非対応端末は既存の `original-hevc` HLS fallback (`Fmp4Packager` / `HLSMemoryStoreModel`) へ切り替える。
- HEVC Original の音声は `GET /api/videos/{videoFileId}/audio-tracks` の実 probe 結果を使う。独立した音声 ES が2本なら mpegts.js の `switchPrimaryAudio()` / `switchSecondaryAudio()` で切り替える。オンラインの同時配信 m2tsll は再接続しないが、オフライン `original-hevc` は `mediaDataSource.url` に保存済み `videoSrc` を明示し、既に append 済みの主音声を捨てるため DPlayer の `switchVideo()` に旧 media backend の破棄・offset URL からの読み直しを任せる。同じ video 要素の reset は DPlayer の `destroyMediaBackend()` を URL 設定前に1回だけ通し、新個体は `deferLoadAfterSourceOpen=false` で load 時に transmuxer を同期生成する。生成直後かつ PMT 解析前に音声選択を適用する。切替失敗時は理由を snackbar に表示し、元の URL・位置・速度・音声で再生を再生成する。1本の ES がデュアルモノラルなら、クライアントの Web Audio API で左右を主音声 / 副音声へ振り分け、読み直さない。AAC の `channels` や EPG の componentType だけでは判定しない。MPEG-2 Original の `mpeg2toh264` 経路とライブ配信の挙動は変更しない。
- **オフライン original-hevc の範囲外 seek**: tsukumijima mpegts.js は TS VOD の `hasKeyframesIndex=false` では `seek()` が何もしない。先読み範囲内は `video.buffered` を確認して通常 seek、範囲外・初回 `playPosition`・独立音声切替は `original.ts?offset=<188 byte境界>` で同じ video 要素上の mpegts.js を再生成する。Service Worker は offset 後を独立ファイルとして扱い、`Content-Length` / `Content-Range` / 206 / 416 は offset 後の論理サイズ・位置で返す一方、Cache Storage のチャンク参照は保存ファイルの絶対位置で行う。`pull()` と最大2MiB分割は維持する。再生成時は `basePlayPosition + video.currentTime` を絶対位置とし、VirtualTimeline、チャプター、実況、データ放送、視聴位置保存を復元する。`deferLoadAfterSourceOpen=false` で load 時に transmuxer を同期生成し、PMT 解析前に音声トラックを適用する。再生中は再開、一時停止中は停止を維持する。
- オンラインの HEVC Original の候補は Main / Main10 の端末能力に応じて表示し、自動選択・自動 fallback には入れず明示選択だけとする。直接 MPEG-TS の Range 応答は MPEG-2 Original と共通の `responseFile` を使い、MP4 等の非TS encoded は対象外とする。オフライン保存の `original-hevc` は WebKit + 10bit を除外せず、mpegts.js の `mseH265Playback` だけで候補を判定する。実 Safari 26.6.2 で HEVC Main 10 / 1440x1080 の保存済み動画を20秒再生し、`currentTime=19.75`、571 frames、dropped 0、輝度変化ありを確認した。
- encoded 扱いの tsreplace を `original-hevc` で処理するときは、`GET /api/videos/{videoFileId}/audio-tracks` の元データを生成時に probe し、音声構成を分岐する。AAC 1 ES / 2ch は EPG や `channel_layout=stereo` を根拠にせず、`ffmpeg -dual_mono_mode main/sub` の3秒 PCMを冒頭・中央・末尾で比較する。各 probe 窓の平均絶対差が閾値を超えたデュアルモノラル (同じ ES の `isDualMono=true` 2 件) だけ `-filter_complex "[0:a:0]asplit=2[m][s];[m]pan=stereo|c0=c0|c1=c0[main_audio];[s]pan=stereo|c0=c1|c1=c1[sub_audio]" -map 0:v:0 -map "[main_audio]" -map "[sub_audio]"` として 1 回のデコードから `audio0` / `audio1` を作る。独立音声 ES 2 本は `-map 0:v:0 -map 0:a:0 -map 0:a:1` で両方を AAC 化する。通常ステレオ、判定不能、probe失敗、timeout、判定窓で通常ステレオへの構成変化を検出した録画は従来の主音声 1 本へ戻す。判定窓の外で構成が変わるケースは未検出になり得るため、長時間録画では冒頭・中央・末尾以外の変化は保証しない。判定はファイルパス単位でキャッシュする。filter_complex の枝へ `%AUDIOFILTER%` / `-af` を重ねない。`pan` 内の `|` は引用内に置き、`ProcessUtil.hasShellPipeline()` でシェルパイプと誤判定しない。
- encoded TS の HLS / Offline では、拡張子でなく `SourceAnalyzer.transport === 'mpegts'` を見て字幕専用 reader を起動する。reader の `-ss` は VBR byte seek を使わず、主映像と同じ ffmpeg copy probe で得た実開始位置へ合わせる。reader の相対PTSは最初の映像partの `tfdt` を基準に `Fmp4Packager` が該当partへ分配するため、字幕readerが全尺を先に読み終えても先頭へ一括付与しない。副音声 (`%AUDIOMAP%`)・BML時計・実況同期の基準 (`videoFile.startAt`) は既存の主配信経路を維持する。`original-hevc` の複数音声を Offline 保存するときは、実 probe が `multi` / `dual-mono` の encoded TS だけファイルを tsreadex (`-x 18 -n -1 -a 13 -b 7 -c 5 -u 5`) へ流してから ffmpeg の `pipe:0` へ渡す。単一音声は `-b 7` で音声 ES が複製されるため tsreadex を通さず、保存済み master に副音声を後付けしない。オンライン HLS / m2tsll / Original 直接配信は従来どおりシーク可能な file / pipe 入力を使う。複数音声はオンライン HLS / Offline のどちらも `video` / `audio0` / `audio1` の 3 レコードへ分解し、master の `#EXT-X-MEDIA` と `CODECS` を生成する。`PlaybackProfile.embeddedAudioSwitch.hls=true` のとき、クライアントは `audioTrack=all` で開き、再接続なしに rendition を切り替える。
- Original 候補の録画 TS は `getDetailedInfo()` の先頭映像に加えてファイル中央の5秒を有限 probe する。中央で別 codec が見つかる、映像が見つからない、または probe に失敗した場合は source codec を `unknown` にして MPEG-2 / HEVC の両 Original を出さない。短すぎる録画 (4秒以下) と追加 probe を持たない旧 mock は先頭判定を使う。録画中は末尾追従・416再試行の契約を避け、MPEG-2 / HEVC Original を playback-options から出さない。
- `PlaybackPolicyResolver` の「おまかせ」と停滞 fallback は直接再生を自動選択しない。明示選択時だけ使用し、HEVC / 4K / encoded 録画、MPEG-2 以外の素材を候補へ出さない。
- YADIF 対応環境では `mpeg2toh264` の `Deinterlacer` を使う。キャプチャは通常の video 要素ではなく `Deinterlacer.capture()` を使う。DPlayer は `8e49bb76cdd14a69fa5e822d2d1e5800c4aaa512`、`mpeg2toh264` は `1e0eb60841daeacb1deae3def0192cf53512638e` 固定。両コミットの公開パッケージへ `dist/` が含まれることを確認済み。Safari 録画時だけ MediaSource を main thread へ置く。自動ライブ再起動・Comlink Worker 二重公開は相当実装が無いため未取り込み。DPlayer 未公開 `2467f23` は固定せず、同期位置を有限・非負に guard する。`touch-center-controls` は設計見直し中、`yadif-queue-fallback-removal` は統合版未採用、`diagnostic/*` は計装、VCEEncC 変更/revert は対象外、Android の描画をメインスレッドへ移す案は撤回済みのため取り込まない。

## 録画番組のオフライン保存・再生

録画再生はチャプター名が `CM` で始まる連続区間を自動で飛ばせる。設定 > ビデオプレーヤの「CM を自動でスキップする」で端末ごとに有効化する (既定 OFF)。通常再生で開始境界を跨いだ場合だけ終端へ移動し、利用者のシークでは作動しない。スキップ後に手動で CM 区間外へ戻ると、同じ区間も次の進入時に再スキップする。CM 区間はシークバー上で半透明の赤い帯として表示する。スキップ後5秒間「CM を戻す」を表示する。ライブ再生は対象外。判定表記はサムネイル CM 除外と共有する。

CM 自動スキップは設定画面と DPlayer の設定メニューから切り替えられる。戻るボタンはプレイヤー下端から92pxに置き、320px幅の縦画面でもコントロールバーとシークバーに重ねない。再生中に `?` を押すとショートカット一覧を表示する (狭い端末では起動しない)。録画は矢印で5秒、Ctrl+矢印で15秒、Shift+矢印で30秒移動し、Ctrl+上下で音量を調整する。Q はミュート、F は全画面、E は PiP、Shift+C はキャプチャ、D はコメント表示、+ / - は再生速度の変更。`,`、`.`、`[`、`]`、`c`、`i` は従来どおり。

端末設定で有効な場合、K は再生・一時停止、M はミュート、P は PiP、録画の N は次話への操作として追加される。視聴画面のシリーズタブから同一放送回の別録画へ移る場合、録画開始時刻の差を考慮した位置を `position` クエリで渡す。録画配信画面は動画の長さを取得でき、位置が範囲内のときに初回位置として使う。クエリがない場合は従来の視聴位置復元を使う。

キャプチャは `videoWidth` / `videoHeight` の解像度で映像を描き、端末ごとの設定に応じて表示字幕 Canvas と弾幕 DOM を重ねる。MPEG-2 のデインターレース出力がある場合はそのフレームを使う。設定画面の「キャプチャに合成する内容」は映像のみ / 字幕 / 字幕と実況コメントを選び、クリップボードコピーを有効にできる。iOS / iPadOS など `navigator.canShare({ files })` が利用できる環境では共有シートで保存する。合成に失敗した場合は映像のみへフォールバックする。SNS キャプチャ添付も同じ合成設定を使う。

`GET /api/videos/{videoFileId}/offline?profile=<録画HLSのプロファイル>&audioTrack=all` は、録画完了済みファイルを in-memory HLS の `Fmp4Packager` へ通し、完成したレコードを EOF 前から順にレスポンスへ流す。保存では視聴用の `MAX_AHEAD_SEGMENT_NUM` と録画入力の `readrate` を使わず、エンコーダ出力は HTTP の backpressure に従う。録画中は `409`、同時実行は3件まで。レスポンス切断、エンコーダ例外、正常 EOF のすべてでストリーム停止と実行枠解放を行い、保存中はクライアント keep の代わりにサーバーが keep タイマーを更新する。

保存形式は `EPGODL2`、長さ付き JSON メタデータ、init/master/segment/end の型付きレコード。連続する fMP4 フラグメントを約6秒 (既定12 parts) ずつまとめ、init は別レコードとして先頭に送る。複数音声は `Fmp4Packager` の映像・音声レンディション、各 init、`CODECS` 付きマスタープレイリストを保存し、LL-HLS のタグは公開しない。ARIB 字幕の `emsg` は各フラグメント先頭のまま保存する。クライアントはレコード完成ごとに進捗を更新し、Cache Storage へ1件ずつ書く。保存後に `#EXT-X-VERSION:7` / `#EXT-X-MAP` / `#EXT-X-ENDLIST` のローカル fMP4 VOD を生成し、iOS Safari のネイティブ HLS と hls.js の両方で再生する (HEVC は `hvc1`)。保存画質は HEVC TS の `original-hevc` と MPEG-2 TS の `original-mpeg2` を許可する。MPEG-2 Original は元 TS を188 byte境界の最大16MiBチャンクへ分割して保存し、Service Worker が `/local/offline/.../original.ts` の Range をチャンクから組み立てる。Range 無し要求は全体を `200` で返し、`Content-Range` は付けない。範囲外は `416` と `Content-Range: bytes */<size>` を返す。再生はオンラインの `mpeg2toh264` 経路を使う。

保存済み HEVC Original は、MPEG-2 の `mpeg2toh264` とは異なり、元 TS を mpegts.js へ直接渡す。`original.ts?offset=<bytes>` は offset 後を独立した TS ファイルとして返し、Range の論理位置を offset 後へ揃える。offset は `floor(position * originalFileSize / durationSeconds / 188) * 188` とし、`0` から `fileSize - 188` へクランプする。これにより mpegts.js の先読み範囲を超えるシーク・位置復元・音声切替でも、同じ video 要素上で新しい個体を生成できる。

オフライン HLS の主音声・副音声は保存時の `#EXT-X-MEDIA:TYPE=AUDIO` と `AUDIO="audio"` を正とする。オフライン視聴画面はローカル master を読み、DPlayer 標準の音声メニューへ rendition 一覧を接続する。hls.js では `hls.audioTrack`、native HLS では `video.audioTracks[i].enabled` を切り替える。複数音声のローカル playlist は通常の VOD (`VERSION:7`、`ENDLIST`) とし、LL-HLS の `PART` / `PRELOAD-HINT` を付けない。保存済み単一音声データに後から副音声を追加することはできないため、音声切替には再保存が必要。

保存開始時は録画ファイル先頭の実時刻 (`videoFile.startAt`) を基準にニコニコ実況のチャンネル ID・取得範囲を解決し、保存レコードへ任意項目として記録する。旧形式レコードに値が無い場合は、再生時に `navigator.onLine !== false` かつ EPGStation サーバへ到達できるときだけ解決して書き戻す。オンラインのオフライン視聴は通常録画視聴と同じ `RecordedJikkyoSync` を使い、弾幕と「コメント」タブを同期する。過去ログ API の失敗は再生を止めず、取得済みコメントを保持したまま `online` イベントで未取得区間を再試行する。Service Worker は外部の過去ログ API を passthrough し、キャッシュしない。

端末能力判定は、HLS を hls.js なしで再生する iPhone / iPad / Safari では `decodingInfo({ type: 'file' })` と `canPlayType`、MSE を使うブラウザーでは `decodingInfo({ type: 'media-source' })` を使う。HEVC Main10 は10bit SDR の codec 判定であり、HDR/HLG 表示能力とは別に判定する。判定結果の localStorage キーは `epgstation.playback.client-capabilities.v3`。設定 > 再生の「この端末の再生能力」または `capability-report` ハーネスで確認できる。

クライアントはビットレートと録画時間から見積もった容量を `navigator.storage.estimate()` で確認し `navigator.storage.persist()` を要求する。MPEG-2 Original は元ファイルサイズで空き容量を判定する。バイナリパーサーは任意のチャンク分割を許容し、1レコード分だけを保持してマジック・メタデータ・role別連番・長さ・終端件数・EOF を検証する。保存本体は Cache Storage、番組情報・画質・世代・容量・局ロゴは IndexedDB / Cache Storage。Service Worker は Vite ビルド時に index.html・ハッシュ付き assets・`public/` 固定資産を app cache へ precache する。navigation は network-first + index.html fallback、静的資産は cache-first。`/local/offline/` は保存用 Cache Storage から返し、API、`/streamfiles/`、socket.io、データ放送/SNS WebSocket、サムネイル API には介入しない。app cache の世代更新で保存用 cache は削除しない。config 取得に失敗したオフライン起動は接続系処理と通知を止め、`/offline-videos` を表示する。画面を覆う切断scrimは使わず、タイトルバーのオフラインchipだけを出す。録画一覧の保存済み判定はIndexedDBを一度だけ読み、保存済み動画の再生は `#/offline-videos/:key/watch` へ遷移して行う。

### iOS / iPadOS・Android の保存制約

オフライン UI は一覧 (`#/offline-videos`) → 番組情報 (`#/offline-videos/:key`) → 視聴 (`#/offline-videos/:key/watch`) の3画面に分離する。視聴画面は保存スナップショットから番組情報タブだけを作り、`/api/recorded/**`・`/api/streams/**`・`/streamfiles/**`・視聴履歴 API を呼ばない。再生位置は localStorage へ保存・復元する。`key` は videoFileId + generationId で、画質違いの保存を同時に保持できる。

macOS Safari 以外 (iOS / iPadOS、Android や PC の Chrome など) の保存ダイアログで `original-hevc` を選んだ場合は、`GET /api/videos/{videoFileId}/offline?profile=original-hevc&format=fmp4&audioTrack=all` を使う。サーバーはオンラインの HLS > オリジナルと同じ `createOriginalHevcHlsCommand()`、`RecordedStreamBaseModel.startOfflineFmp4Packaging()`、`OfflineFmp4RecordStream` を通し、映像を `-c:v copy -tag:v hvc1`、音声を AAC へ再エンコードし、複数音声 rendition と字幕 `emsg` を含む EPGODL2 fMP4 レコードを返す。クライアントは `kind: 'hls'` として Cache Storage へ保存し、`OfflineHLSVideo` の `type: 'hls'` で再生する (Safari はネイティブ HLS、Chrome は hls.js)。元 TS を mpegts.js で再生する形式は、iOS / iPadOS では MSE が 10bit HEVC 60fps を実時間デコードできず (録画 23023 の 60fps 区間で 40 秒間に再生位置 4.55 秒)、Chrome では放送音声の壊れた AAC フレームで `PIPELINE_ERROR_DECODE` になり 0:00 / 10:00 / 20:00 から再生して 3.8 / 39.0 / 23.6 秒で停止した (fMP4 は各 3 分でエラー 0)。保存サイズ見積もりは元ファイルサイズ程度にする。`format` 省略時の original-hevc 元 TS Range 保存は macOS Safari だけで使い (データ放送のオフライン表示も元 TS が必要)、original-mpeg2 は全端末で元 TS のまま。`format=fmp4` は original-hevc だけ受理する。

Cache Storage / IndexedDB の容量上限・永続性はブラウザと端末空き容量に依存する。`navigator.storage.persist()` を要求しても常に許可されるとは限らず、iOS / iPadOS Safari は容量逼迫・長期間未使用・OS管理によって PWA のキャッシュを削除する可能性がある。ホーム画面へ追加した Web App も同じ制約を受ける。保存前の容量見積もりと保存後の再生は実装済みだが、iOS Safari 実機・ホーム画面 PWA の容量・寿命・回線断再生は未検証。

## 変更概要

### 1. mpegts.js 1.7.3 → 1.8.0 (ManagedMediaSource 対応)

- iOS / iPadOS Safari 17.1+ の **ManagedMediaSource (MMS)** に対応した mpegts.js 1.8.0 へ更新。
- これにより **iPhone / iPad の Safari でも M2TS-LL (低遅延) のライブ・録画視聴が可能**になる (KonomiTV と同じ方式)。
- MMS は `video.disableRemotePlayback` が設定されていないと動作しないため、`DPlayerUtil.setupGlobals()` で `window.mpegts.createPlayer` をラップし、アタッチ前に `disableRemotePlayback` / `playsinline` を自動設定する。
- **適用には `cd client && npm i` が必要** (サンドボックス環境ではレジストリに到達できないため未適用。コードは 1.7.3 のままでも動作する後方互換設計)。

### 2. iOS 26 以降の既知不具合への対処 (`StreamSupportUtil`)

`client/src/util/StreamSupportUtil.ts` の `checkM2TSLLSupport()` に判定を集約:

| 環境                                  | M2TS-LL        | 備考                                                      |
| ------------------------------------- | -------------- | --------------------------------------------------------- |
| Chrome / Edge / Firefox               | ◯              | 従来通り MSE                                              |
| iOS / iPadOS Safari 17.1+ (タブ)      | ◯              | MMS 経由 (要 mpegts.js 1.8.0)                             |
| iOS / iPadOS 26+ のホーム画面 Web App | × → HLS へ誘導 | WebKit の不具合で再生開始不能 (KonomiTV でも 26.1 で報告) |
| macOS Safari 26+                      | ◯              | mpegts.js を tsukumijima フォークへ固定して解消 (WebKit 26 で 6 分連続再生を実測) |
| 古い iOS (17.1 未満)                  | × → HLS へ誘導 | MSE/MMS 非対応                                            |

- 判定結果は `ServerConfigModel` (配信形式の出し分け)、`OnAirSelectStream` (視聴ダイアログ)、`LiveMpegTsVideo` (プレイヤー)、`Settings` で共通利用。
- 非対応時は理由付きのエラーメッセージを表示し、ネイティブ HLS へ誘導する。


### 3. プレイヤー上からの解像度動的切替 (M2TS-LL)

- DPlayer の設定メニューに **画質 (quality) リスト**を表示し、再生を止めずに `config.yml` の `stream.live.ts.m2tsll` の各設定 (1080p / 720p / 480p など) を切り替え可能。
- サーバー側は接続単位でエンコードプロセスを起動する。DPlayer 1.33.1 の `initMSE()` は先頭で `destroyMediaBackend()` を呼び、`mediaBackendDestroy` は生成時の mpegts.js 個体をクロージャで保持して `unload()` → `detachMediaElement()` → `destroy()` を1回実行する。録画 M2TS-LL の同じ video 要素を再利用するレジューム・シーク (`switchVideo()`) は、DPlayer の `destroyMediaBackend()` を新 URL 設定前に1回だけ呼ぶ。自前の `mpegts.destroy()` や plugin 参照の削除を先に行わない (後続 `initMSE()` がクロージャ内の破棄済み個体へ `unload()` して例外になるため)。**URL が同じ同値シークも再生位置へ戻る操作なので、同じ `reset` 経路で MediaSource / SourceBuffer / mpegts.js を作り直す**。
- M2TS-LL の別 video 要素を使う画質切替・ライブ再接続では、旧 `mediaBackendDestroy` callback を退避して `initMSE()` 内の破棄を抑止し、新側の `canplay` / 再生準備完了まで保持する。回収時は旧 mpegts.js と旧 ARIB renderer の plugin 参照を一時的に復元して退避 callback を1回だけ実行し、新側へ callback の動的参照が漏れないようにする。保持する旧側は常時1本以下に制限し、連続切替・コンポーネント破棄でも cleanup を完了させる。オリジナル MPEG-2 (`mpeg2toh264`) は DPlayer の同じ `mediaBackendDestroy` 経路 (旧 backend の `destroy()` 1回) を使い、自前破棄を行わない。
- ライブ HLS / 録画ストリーミングの切替は後述の「全配信方式での画質切替」で対応済み。
- DPlayer の quality 配列を playback-options で差し替えるときは、内部 `blob:` URL や空の `video.src` を配信 URL として引き継がず、`options.video.url` → 現在 quality → `currentSrc` / `src` の順で有効な URL を選ぶ。画質切替後の URL は `options.video.url` と quality の両方へ同期する。mpegts.js の生成入口でも空・内部 `blob:` URL を検出したら初期化せずエラーにする。

### 3a. 録画 M2TS-LL

- `GET /api/streams/recorded/{videoFileId}/m2tsll?ss=<秒>&mode=<番号>&profile=<id>&audioTrack=<指定子>` を追加した。`mode` または `profile` は既存の録画 HLS / MP4 と同じ規則で、`ss` は小数秒を受け付けるが、クライアント・API・ストリーム生成直前で0以上の整数秒へ切り捨てる。
- 録画 TS は `RecordedStreamBaseModel` がファイル (録画中は `TailStream`) をエンコーダ stdin へ流し、stdout を `video/mp2t` として HTTP へ直結する。encoded は `-ss %SS% -i %INPUT%` のファイル入力で、いずれも中間ファイルを作らない。
- `TailStream` はファイル無成長を即 EOF にしない。録画中は `shouldKeepWaiting` が true の間、最大 60 秒までポーリングを続ける。録画終了後は待機をやめ EOF を返す。これにより上流再接続の空白で追っかけ再生・録画中 HLS・m2tsll を閉じない。
- クライアントは録画詳細に `M2TS-LL` を追加し、`StreamSupportUtil.checkM2TSLLSupport()` が非対応と判定した環境では選択肢から除外して HLS へ誘導する。再生は `type: 'mpegts'`、VirtualTimeline、チャプター、ARIB 字幕、実況コメント、音声切替を既存録画再生と共用する。
- 録画 m2tsll も mpegts.js の `mediaDataSource.isLive = true` で生成する。録画ファイルでもサーバは `-readrate` で実時間ペースに絞って供給し続けるため、MMS の `onEndStreaming` で transmuxer を suspend させない。DPlayer 自身の `live` は false のままなので、録画の再生・シーク UI と `ss` でのストリーム再生成は変えない。ライブ m2tsll の設定は変更しない。
- `audioTrack=all` は tsreadex 正規化済み、または実音声 ES が 2 本以上で `embeddedAudioSwitch` が true のプロファイルで主音声・副音声を同時配信し、mpegts.js / HLS の音声切替 API で再接続せず切り替える。非正規化・切替不可プロファイルは `AUDIOSELECTMAP` で選択音声を出力し、`sub` の選択 ES を主音声より先に置く。例外として encoded tsreplace の `original-hevc` は、実AACを main/sub へデコード比較して dual-mono と確認できた場合、または音声 ES が2本ある場合だけ、直接 `filter_complex` または2本の `-map` を生成して HLS の音声 rendition を作る。EPG の二か国語情報だけでは分割しない。
- 録画 TS の m2tsll の ARIB 字幕は、tsreadex の有無によらず入力側でなく stdout 側へ ID3 timed metadata を挿入する。字幕判定は `component_tag=0x30〜0x37` / `0x87` または `stream_type=0x06` + `subtitling_descriptor (0x59)`、data_group は `0x00〜0x08` / `0x20〜0x28` を受ける。PTS の無い PES は時刻を推測せず破棄する。encoded は字幕対象外。
- 配信方式の表示ラベル (`M2TS-LL` など) と API のパス名 (`m2tsll` など) は `src/util/StreamingTypeUtil.ts` の明示的な変換表で分離する。録画詳細・視聴履歴・ライブの各ダイアログはこの変換を使い、`toLowerCase()` で API 名を推測しない。録画・ライブ視聴画面は query の配信方式を同じ定義の許可一覧で検証し、未知の値は動画を生成せず、画面上へ再読み込み・選び直しの理由を表示する。Snackbar はルート変更処理で消されないようルート確定後に表示し、10 秒保持する。`recordedId` / `videoFileId` の存在と `mode` の設定範囲も確認し、不正時は同じ画面エラーを表示する。
- 録画のファイル入力は `-readrate 1.5 -readrate_initial_burst 45 -readrate_catchup 2` を `-i` より前へ置く。初期 45 秒 (4 Mbps 換算で約 22.5 MB) を先読みし、その後は実時間の 1.5 倍を上限に供給する。`readrate_catchup` は入力が指定速度に遅れたときだけ一時的に 2 倍まで使う。対象は M2TS-LL / MP4 / WebM。ライブの `-re` は変更しない。録画 HLS は既存のセグメント単位の先行抑制を使う。今回、readrate 引き上げは供給が律速でないことが判明したため前値へ戻した。
- Chromium で同一素材の録画 M2TS-LL (`videoFileId=31024`) を5分連続再生した際、60〜120秒で前方バッファが枯渇する症状は観測された。ただしこれは供給不足が原因ではない。`createReadStream` → `ID3MetadataTransform` → `ffmpeg.stdin` と同じ供給経路は `speed=4.65x` で、律速はエンコード側だった。

| 実時間 | ct | buf | rs |
| ---: | ---: | ---: | ---: |
| 0s | 0.14 | 12.76 | 4 |
| 30s | 30.22 | 42.77 | 4 |
| 60s | 60.28 | 61.69 | 4 |
| 90s | 75.89 | 81.75 | 4 |
| 120s | 98.17 | 98.24 | 2 |
| 150s | 117.63 | 122.69 | 4 |
| 180s | 138.73 | 143.15 | 4 |
| 210s | 168.79 | 189.50 | 4 |
| 240s | 198.91 | 244.80 | 4 |
| 270s | 229.00 | 287.48 | 4 |
| 300s | 259.09 | 330.81 | 4 |

この症状を再現した素材のエンコード設定別実測は次のとおり。素材は ffprobe で `codec_name=hevc`、`1440x1080`、`yuv420p10le`、`r_frame_rate=60000/1001`、`avg_frame_rate=60000/1001`、`field_order=unknown` で、プログレッシブだった。

| エンコード設定 | fps | speed |
| --- | ---: | ---: |
| 現状 (`-vf yadif,scale=-2:720`、出力 59.94fps) | 80 | 3.59x |
| `yadif` なし | 117 | 5.28x |
| `yadif` なし + `-r 30000/1001` | 157 | 5.24x |
| `h264_videotoolbox` (HW、今回は採用しない) | 154 | 6.95x |

`yadif` を外すだけで 47% 改善し、供給経路の `speed=4.65x` を下回っていた律速が解消する。プリセット生成時点では素材が未確定なので、`StreamProfileManageModel.buildCmd()` は `-vf %DEINTERLACE%,scale=...` の形でプレースホルダを保持する。配信開始時に `RecordedStreamBaseModel` / `LiveStreamBaseModel` が `SourceAnalyzer` の結果を使って置換する。ffprobe の `field_order` と fps から progressive と判定できる素材は `yadif` を入れず、`tt/tb/bb/bt` または `progressive` 以外の判定不能時は放送波そのままの MPEG-2 1080i を守るため `yadif` 有りに倒す。ライブも実測で progressive と判定できる場合だけ無しにする。`video_file` / `video_file_ts_info` に fps / field_order は無いため DB fallback は yadif 有りを維持し、欠落した解析結果はキャッシュしない。実行時は `deinterlace: yadif=... (source: ..., codec: ..., field_order: ..., fps: ...)` の info ログで枝と判定値を確認できる。プレースホルダを持たない手書き cmd は利用者の指定を変更しない。
- mpegts.js の録画 M2TS-LL は `lazyLoad: false` とする。`lazyLoad` は前方バッファが上限を超えた時に transmuxer を停止し、その HTTP 接続を切る。録画 m2tsll の API はレスポンス `close` をストリーム停止として扱い、Range/再接続で同じ配信を継続する契約ではないため、lazyLoad の再接続で再生が数分ごとに停止する。クライアント側は `autoCleanupSourceBuffer: true`、`autoCleanupMaxBackwardDuration: 30`、`autoCleanupMinBackwardDuration: 15` で再生済み領域だけを解放する。`autoCleanupSourceBuffer` は前方バッファを削除しないため、録画 HLS の `getAheadSegmentNum()` 抑制とは別の役割とする。供給経路は `speed=4.65x` で、前方バッファ枯渇の主因はプログレッシブ素材へ不要な `yadif` を掛けたエンコード遅延だった。ライブ M2TS-LL (`LiveMpegTsVideo.vue`) は lazyLoad とペーシングを変更しない。
- mpegts.js / DPlayer には初回再生に必要な前方バッファ秒数を指定する設定がない。そのため録画 M2TS-LL は DPlayer の `play()` をクライアント側でゲートし、前方バッファが8秒以上 (短い録画は終端まで) たまってから自動再生・手動再生を開始する。開始が数秒遅れても、実時間付近のエンコードで開始直後にバッファを使い切る事態を避ける。
- 録画 M2TS-LL の再生中に停滞が起き、Resource Timing または mpegts.js の `statisticsInfo.speed` で現在画質を維持できる帯域が観測できた場合は、回線不足ではなく配信側エンコードの遅延候補とみなして `recommended.fallbackChain` の低負荷側へ降格する。帯域サンプルが不足する場合は従来どおり1段ずつ降格し、fallback 後25秒のクールダウンと chain の末尾で下限を設ける。手動画質は変更しない。
- 原因の実測: WebKit 26 で30分録画を5分計測すると停止4回、最長40秒。停止時にサーバーのストリーム数が0となり、約15秒後に再作成された。目標は WebKit / Chromium の各5分計測で停止0回、サーバーのストリームが途中停止しない、前方バッファ15秒以上。
- 録画 M2TS-LL の生成 cmd は `mpegts` を `pipe:1` へ出力し、`-flush_packets` は指定しない。Node の stdout/HTTP backpressure に任せる既存経路で、`-flush_packets 1` のパケット単位 flush は書き出しをさらに細切れにして WebKit の `readyState` 揺れを悪化させうるため追加しない。今回の主因はプログレッシブ素材への不要な `yadif` によるエンコード遅延であり、出力 flush 設定は変更しない。
- ffmpeg 9 未満の自動フォールバックは実装しない。`-readrate_initial_burst` / `-readrate_catchup` の互換性を安全に判定できない手書き cmd をサーバー側で改変せず、古い ffmpeg を使う場合は設定 cmd から readrate 系を外す (または `-re` へ置換する)。

### 4. MSE / hls.js チューニング

mpegts.js (`LiveMpegTsVideo`):

```js
enableWorker: true,
liveBufferLatencyChasing: true,   // 遅延自動追いかけ
 liveBufferLatencyMinRemain: 0.5, // 最小残留バッファ (旧: 1.0)
liveBufferLatencyMaxLatency: 2.0,
autoCleanupSourceBuffer: true,    // 長時間視聴のメモリ増加対策
autoCleanupMaxBackwardDuration: 30,
autoCleanupMinBackwardDuration: 15,
enableStashBuffer: true,           // TS/PES のチャンク境界を吸収
stashInitialSize: 64 * 1024,       // 約0.13秒分 (4Mbps換算)
```

stash は無効にするとチャンク境界で音声・字幕が不安定になるため有効のままにする。64KiB は mpegts.js の既定値と同じで、低遅延と安定性のバランスを維持しつつ明示固定する値。副音声・ARIB 字幕は mpegts.js の同じ入力経路を通るため、この変更で別経路へ切り替えない。stash 設定そのものによる起動短縮は見込まず、将来の既定値変更による遅延・不安定化を防ぐ。

tsreplace の HEVC 録画では壊れた AAC ES 内に `0xFFF` の偽同期語が混じることがある。mpegts.js の dist は12bit同期語だけでフレーム先頭と判定するため、偽ヘッダを音声設定変更として扱い、Safari の SourceBuffer を壊す。build 時に `client/mpegtsAdtsPatch.js` を `client/vite.config.ts` の transform から適用し、layer、sampling frequency index、frame length、次フレームヘッダを検証する。次ヘッダが入力末尾から4 byte未満なら検証を省略して、PES末尾の正規フレームを保持する。dev の optimizeDeps では esbuild plugin (`esbuildOptions.plugins` の `onLoad`) から同じ置換を適用する。Vite 8 の Rolldown最適化でもトップレベルの同じ transform が適用される。置換元が1箇所でない場合は build を失敗させるため、mpegts.js の SHA を更新するときは対象文字列の存在を確認する。

hls.js (`LiveHLSVideo`、Safari 以外):

```js
liveSyncDuration: 1.8,          // balanced: 公開メディア端からの秒数
liveMaxLatencyDuration: 6,
liveSyncOnStallIncrease: 0,      // auto 側で余裕を段階調整
backBufferLength: 30,            // メモリ増加対策
```

- Safari / iOS では自動再生ポリシーによる停止を避けるため、M2TS-LL でも自動再生を無効化し再生ボタン操作で開始するように変更。

### ライブ受信の共有

ライブ配信は `LiveStreamSourceManageModel` が `channelId` 単位で Mirakurun の service stream を共有する。
最初の配信だけが Mirakurun へ接続し、後続の画質・音声切替は同じ受信を `PassThrough` で分岐するため、
受信確立 (`getServiceStream`) の待ち時間を繰り返さない。分岐後の `BroadcastTimeExtractor`、
`BitCollectTransform`、`EitPresentCollectTransform`、ARIB 字幕変換、エンコード処理は配信ごとに独立するため、
EIT[p/f]・実況時刻・字幕が配信間で共有状態にならない。無変換配信も同じ枝をそのまま返す。

各枝は lease の `release()` を1回だけ実行でき、参照が0になった時点で枝と Mirakurun 上流を閉じる。
上流の `close` / `end` / `error` でも共有表から除去するため、切替失敗や受信異常で残留しない。
上流からの chunk は各枝へ個別に書き込み、backpressure が発生した枝だけで最大 32 MiB のキューに保持する。
上限を超えた枝は理由付きで切断して警告し、他の枝と上流は継続する。lease の `getStats()` で送出バイト数、
現在と最大のキュー長、切断理由を取得できる。chunk は分割せず順序どおりに扱う。
参加時は以後の PAT/PMT 到着を待つ。放送波の PAT/PMT 周期が短いため、現状はリングバッファを持たず、
受信データを無制限に保持しない。録画 (`RecorderModel`) と EPG 更新の受信はこの共有対象外。

サーバーログの `get mirakurun service stream` は新規受信、`reuse mirakurun service stream` は枝追加、
`release ... references: 0` と `close shared mirakurun service stream` は上流解放を示す。

### 再生停滞時の自動画質 fallback

`VideoContainer` は全配信方式で video 要素の実測値を共通監視する。画質の自動降格は「おまかせ」選択時だけ行う。直近 30 秒の低バッファ `waiting` 3 回、または再生中の `currentTime` 無進行 5 秒 + バッファ残量 1 秒以下を停滞と判定する。Resource Timing API のセグメント/パート取得実績、または mpegts.js の連続配信速度が2件以上あれば、取得時間とサイズから実効帯域を推定し、API が返す `PlaybackProfile.videoBitrate` のうち安全率75%に収まる低負荷段へ直接降格する。停滞中でも帯域が現在画質に十分なら、回線ではなく配信側エンコード遅延の候補として扱う。Safari の一部やクロスオリジンなどで帯域を観測できない場合は推定せず、1段ずつの fallback に戻す。起動・シーク・画質切替・タブ復帰の猶予と fallback 後 25 秒のクールダウンを持つため、一時的な decoder 待ちやバックグラウンド停止で誤降下しない。明示画質は変更しない。判定本体は `src/util/PlaybackStallDetector.ts` の純粋関数で、UT から直接検証する。

映像の固まりは降格とは別に分類する (`PlaybackStallDetector.classifyPlaybackFreeze()`)。`buffer-underrun` は上記の従来判定。`buffered-freeze` は前方バッファが 1.5 秒以上あるのに 5 秒間 `currentTime` が進まない場合。`video-frozen` は `currentTime` が窓の半分以上進んでいるのに、取得できた表示フレーム数 (`requestVideoFrameCallback`) と復号フレーム数 (`getVideoPlaybackQuality`) のどちらも増えない場合で、映像トラックがあり計数器を 1 つ以上取得できることが条件。一時停止・シーク中・タブ非表示・readyState 2 未満・音声のみ再生は判定しない。検知は観測窓の 4〜5 秒後。復旧は `PlaybackFreezeRecoveryUtil` が決める。`buffered-freeze` の 1 回目は現在位置を 0.1 秒進める微小シーク、それ以外は `BaseVideo.reloadCurrentQuality()` で**現在の画質と方式のまま**作り直す (画質切替と同じ経路で URL を解決し直し、再生位置も切替と同じく引き継ぐ)。手動画質でも画質は変えない。作り直し後 10 秒は判定を止め、作り直した映像が canplay するまで次の復旧を始めない。60 秒以内の連続で 3 回復旧しても直らなければ自動復旧を止め、error snackbar で画質の選び直しを促す。画質を選び直すと一件のカウントはリセットされる。対象は録画・ライブの配信 (LiveHLS / LiveMpegTs / RecordedHLS / RecordedStreaming)。ネイティブプレイヤーは DPlayer を持たないため対象外。

録画済み HLS の範囲外シークは、サーバーの ready 判定を 1 セグメントへ緩和し、クライアントの有効化確認を初回即時 + 200ms 間隔で行う。ライブ HLS も init と最初の完成セグメントで有効化する（複数音声は全 rendition を確認）。ライブの有効化確認は初回即時 + 100 ms 間隔。

### Safari のライブ HLS は「ネイティブ再生 + aribb24 の in-band metadata 自動検出」

Safari では hls.js / MSE を経由せず標準 video 要素へ m3u8 を直接渡す (ネイティブ HLS) 方針だが、
**DPlayer に `type: 'normal'` を渡してはいけない**。DPlayer の `initMSE()` の `switch` には
`case 'normal'` も `default` も無く、ARIB 字幕 (aribb24.js) の CanvasRenderer を生成するのは
`case 'hls'` / `case 'mpegts'` の中だけなので、レンダラが 1 つも作られず**字幕が一切表示されない**。

そのため `LiveHLSVideo` は Safari でも `type: 'hls'` を渡し、代わりに
`DPlayerUtil.setupGlobals()` が **Safari のみ `window.Hls.isSupported()` が `false` を返すラッパー**を
`window.Hls` に設定する。DPlayer は `case 'hls'` の中でさらに

1. `window.Hls.isSupported()` が true → hls.js (MSE) 経路
2. false かつ `canPlayType('application/x-mpegURL')` → **ネイティブ HLS + `enableAutoInBandMetadataTextTrackDetection = true` で CanvasRenderer を attach**

と分岐するため、2 を選ばせることで「再生方式は `'normal'` と同じ (video へ m3u8 直渡し) ままで字幕だけ有効」にできる。

WebKit は fMP4 の `emsg` を metadata text track (`inBandMetadataTrackDispatchType = com.apple.streaming`) として
通知し、cue は `type = org.id3` / `info = aribb24.js` (PRIV フレームの owner) を持つ。
aribb24.js の自動検出がこれを拾うため、in-memory HLS の字幕が Safari でも表示される
(WebKit 26 / playwright webkit で実機確認済み)。

## 画質選択 UI の入口 (2026-09)

### DPlayer 操作バーへの視聴操作集約

- キャプチャは SNS 投稿パネル内に重複ボタンを置かず、DPlayer 標準のカメラボタンを使う。SNS 投稿パネルがマウントされている場合はキャプチャ要求を同期的に受け取り、画像をブラウザ内の添付候補へ保存して標準の即時ダウンロードを止める。SNS パネルが無い場合は DPlayer 従来どおり画像をダウンロードする。
- データ放送の表示・非表示は上部バーの 3 点メニューではなく、DPlayer 右側操作バーのテレビボタンで切り替える。機能フラグが無効ならボタンを作らず、ON/OFF は従来どおり `ISettingStorageModel.isEnableDataBroadcasting` へ保存する。BML の Manager 所有・`markRaw()`・リモコン表示経路は変更しない。録画時計は `videoFile.startAt + VirtualTimeline の絶対再生位置` を使い、ダミー再生位置は送らない。`seeked` / `canplay` / 画質切替確定 (`quality_end`) で即時送信し、250ms タイマーは再生中の追従用とする。`startAt` が無い場合は誤った時刻を送らず、BML 側の時計を上書きしない。

画質を選ぶ場所は 2 つだけで、それぞれ役割が違う。**入口を増やさない**。

1. **配信選択ダイアログ** (`OnAirSelectStream` / `RecordedDetailSelectStreamDialog`) — 再生を始める前の選択。
   「画質: <名前>」ボタンで `PlaybackQualityList` を**ダイアログの中にインライン展開**する。
   **別のダイアログ / bottom sheet を重ねてはいけない** (放映中からチャンネルを選んだときにモーダルが
   2 枚重なる不具合になっていた)。設定「再生前に画質を選ぶ」が ON のときだけ最初から展開して開く。
2. **DPlayer の設定メニュー** (歯車) — 再生中の切替。`BaseVideo.setPlaybackProfiles()` が
   `playback-options` の profile 一覧を方式×画質の平坦な quality 項目へ流し込み、`setupQualitySwitch()` が
   切替直前に url を解決する。項目名は「標準 (HLS) > 1080p 高画質」のように方式と画質を併記する。
   **プレイヤーの上に独自の設定アイコンを重ねない** (歯車が 2 つ並ぶ)。

- 画質からサーバの `mode` を引くときは **`PlaybackProfile.modes[<container>]`** を使う。
  プロファイル配列の添字を `mode` に流用すると、絞り込み・並び替えが入った瞬間に別の設定で再生される。
- 配信方式 (M2TS-LL / HLS / MP4 / WebM) と画質の組み合わせは、`modes[<container>]` が数値を持つものだけを
  DPlayer の同じ画質メニューへ出す。端末非対応の M2TS-LL は除外する。
- DPlayer の画質メニューは「方式 > 画質」の平坦な一覧とし、設定メニューの現在値にも両方を表示する。
  階層を使わないため、方式を変える場合も利用可能な組み合わせを一目で比較できる。
- 同じ方式内の切替は DPlayer の画質切替を使う。方式が変わる場合は DPlayer の同一 index ガードを避け、
  `playbackContainerSwitch` を `VideoContainer` へ通知する。親が現在位置・mode を引き継いで
  ライブ/録画のコンポーネントを再生成するため、方式変更時も再生位置を保つ。
- DPlayer 側で画質が切り替わると `qualitySwitched` が親 (`VideoContainer`) へ飛ぶ。
  親はこれを受けて自動画質の fallback を止める (ユーザーの明示的な選択を上書きしないため)。
  **親自身が起こした切替 (自動 fallback) では飛ばさない** — 飛ばすと親が「ユーザーが選んだ」と誤認し、
  2 回目以降の fallback が止まる。
- **DPlayer は生成時に一度だけ設定メニューの DOM を作る**。`options.video.quality` を後から差し替えても
  画面の一覧は古いままで、`switchQuality()` が選択状態を書き換える対象も**生成時に集めた
  `template.qualityItem`** に固定されている。playback-options は録画ファイルの解析を伴い
  応答まで数十秒かかることがありプレイヤー生成に間に合わないため、
  `BaseVideo.refreshQualityMenu()` が項目を作り直して `template.qualityItem` を繋ぎ直し、
  `markCurrentQuality()` が選択中の表示を自前で更新する。
  **チェックアイコンの SVG は既存項目から流用する** (空の `.dplayer-toggle` にするとチェックが消える)。
- **画質一覧には `modes[<container>]` を持つプロファイルだけを出す**。持たないもの (config に対応する
  設定が無い Built-in カタログ由来のプロファイル) は選んでも `mode` が決まらず、選択が黙って無視される。
- **選択肢の取得はレースを潰す**。配信方式を続けて切り替えると古い応答が後から解決して新しい選択を
  上書きするため、ダイアログと `PlaybackOptionsState` (singleton) の両方に取得世代を持たせている。
- **表示名・一言説明・バッジは `PlaybackLabelUtil.getPlaybackLabel()` の 1 か所で決める** (詳細は
  「Phase 8/9 クライアント画質 UI」参照)。DPlayer の設定メニュー (`BaseVideo.setPlaybackProfiles()`) も
  同じ関数で名前を作るため、配信選択ダイアログと表記が食い違わない。
- **配信方式セレクタを手で変えたら選択中の画質表示も追随させる**。`dialogState.selectedStreamConfig` /
  `selectedStreamMode` を `@Watch` し、その mode に一致するプロファイルがあれば `selectPreset()` で
  合わせる (逆方向の画質選択は mode を書き戻すだけなので watch が発火しても実質変化がなく無限ループしない)。

### 端末の設定画面 (設定 > 再生) の既定値

| 設定項目 | クエリ | 効き方 |
| --- | --- | --- |
| 既定の画質 | `profile` | 指定があればそのプリセットを選ぶ (最優先) |
| 映像補正 | `preferCorrection` | 自動選択のスコアへ加減点 |
| HDR | `preferHdr` | 自動選択のスコアへ加減点 (素材が HDR のときだけ) |
| モバイル回線では画質を下げる | `saveData` | 端末の回線種別が `cellular` / `slow` のときだけ加減点 |

`PlaybackPolicyResolver.preferenceScore()` が計算する。**候補の絞り込みではなく加減点**にしてあるのは、
設定に合う候補が 1 つも無い環境でも再生を止めないため。画質一覧で明示的に選んだプリセットは
端末設定より優先される。**fallback 候補 (`fallbackScore()`) の並びも同じ向きにする** —
常に高画質優先のままだと、通信量を抑える設定で選んだ低画質から再生に失敗したときに高画質へ戻ってしまう。

## 運用: ディスクにデータを残さない HLS 配信 (tmpfs)

M2TS-LL はパイプ配信のためディスク書き込みなし。HLS はセグメントを `streamFilePath` に書き出すため、tmpfs を指定すると完全メモリ配信になる:

```yaml
# config.yml
streamFilePath: '/dev/shm/epgstation-streamfiles'
```

Docker の場合:

```bash
docker run --tmpfs /app/data/streamfiles:size=256m ...
# または compose で tmpfs マウントを指定し streamFilePath を合わせる
```

HLS の遅延を詰める場合はエンコードコマンドに GOP 固定を追加する:

```
-g 60 -keyint_min 60 -sc_threshold 0
```

## 既知の制限

- 配信形式 (M2TS-LL ⇄ HLS) はシームレス切替ではなく、親画面が対象コンポーネントとストリームを再生成する。
  録画は切替前の再生位置を引き継ぐ。ライブは新しい配信セッションを開始する。
- ライブ視聴の m2ts / mp4 / webm 直接再生 (`NormalVideo`) は画質切替の対象外。これらは `<video>` 要素へ無限長ストリームを直接渡しており、切替時の seek 動作が安定しないため。
- 解像度切替しても URL の `?mode=` クエリは更新されない (リロード時は当初のモードに戻る)。
- iOS 26 のホーム画面 Web App 制限は WebKit 側の修正で解除できる見込み。解除時は `StreamSupportUtil.checkM2TSLLSupport()` のバージョン判定を更新すること。

## rigaya 系エンコーダ (QSVEncC / NVEncC / VCEEncC) を使う配信プリセット

`config.yml` の `encodePresets.hwaccel` に `qsvencc` / `nvencc` / `vceencc` を指定すると、
配信プリセットの `cmd` が「rigaya 系エンコーダ → パイプ → ffmpeg で remux」の 2 段構成になる
(`src/util/EncodePresets.ts` の `buildRigayaPipelinePrefix`)。デコード・デインタレース・リサイズ・
エンコードは rigaya 側が担い、fMP4 / HLS セグメントのコンテナ処理は ffmpeg 側に残す
(rigaya 側では `-movflags empty_moov+default_base_moof+frag_keyframe` 等の指定ができないため)。

コマンドを触るときの注意 (3 ツールで CLI が完全に共通ではない):

- コンテナ指定は `--output-format` (別名 `-f`)。`--format` というオプションは存在しない
- `--closed-gop` は 3 ツールいずれにも無い。GOP 長固定は `--strict-gop` (VCEEncC には無い)
- `--vpp-deinterlace` は QSVEncC / NVEncC のみ、かつ `--interlace tff`/`bff` の指定が前提。
  VCEEncC は共通オプションの `--vpp-yadif` を使う
- アスペクト比追従リサイズは `--output-res -2x<height>` (`preserve_aspect_ratio` に `input` という値は無い)
- デュアルモノの主音声選択は rigaya 側では `--audio-copy` のままにし、remux 側の ffmpeg の
  `-dual_mono_mode main` で行う (録画エンコードの `config/enc.js` 側は `--audio-stream FL:stereo`)
- `cmd` に `|` を含むためシェル経由で実行される (Windows は `cmd.exe`)
- **録画ファイルを直接読む cmd (`--seek %SS% -i %INPUT%`) には `--avsync forcecfr --fps 30000/1001` が必須**。
  rigaya 系はファイル先頭付近のタイムスタンプからフレームレートを推定するが、録画 TS
  (特に Amatsukaze の tsreplace 出力) は先頭が不揃いなため推定を外す。実測では 59.94fps のファイルを
  31.75fps (`4540/143`) と誤検出し、その速度で出力するため映像だけが実時間より遅れていった
  (60 秒のソースで映像 51.59 秒 / 音声 58.75 秒)。音声は `--audio-copy` で元のタイムスタンプのまま
  流れるので、ずれは再生時間に比例して開く。
  `--avsync forcecfr` が入力 PTS を見てフレームを挿入・削除し実時間どおりの CFR に揃える (同期の本体)。
  `--fps` は出力レートの固定用で、付けないと誤検出値がそのまま出力レートになり `--gop-len` で決まる
  LL-HLS のパート長がファイルごとに変わる。`forcecfr` と併用する限り再生速度には影響しない。
  パイプ入力 (ライブ・録画中の TS) は放送 TS がそのまま流れるため不要
  (`EncodePresets.FILE_INPUT_SYNC_OPTIONS`)

## in-memory HLS（低遅延・ディスク書き込みなし）

録画済み in-memory HLS のエンコードは、クライアントの再生位置 (`lastServedSeq`) より最大約 150 秒先まで進められる (`RecordedStreamBaseModel.MAX_AHEAD_SEGMENT_NUM`)。保持するセグメントはこの再生位置を基準に、そこから遡って約 120 秒分 (`HLSMemoryStoreModel.RECORDED_KEEP_BEHIND_SEGMENT_NUM`) を切り捨てずに残す (Safari のネイティブ HLS が再生位置から約 50〜60 秒先まで取得・バッファする実測に、巻き戻し操作の余裕を足した値。再生位置が判明する前の起動直後だけ、件数ベースの保持数 (180 セグメント) を暫定基準にする)。以前は「最新から一定件数」だけを保持窓の基準にしていたため、エンコードが先行し続けると保持窓の先頭が再生位置を追い越し、数分再生すると `hls.js` / Safari のネイティブ HLS がライブエッジへ強制シークして再生位置が飛ぶ不具合があった。更新中プレイリストには `#EXT-X-START:TIME-OFFSET=0,PRECISE=YES` を付け、Safari / hls.js がライブ端へ移動せず録画先頭から再生するようにする。hls.js 経路も `startPosition: 0`、`maxBufferLength: 150`、`maxMaxBufferLength: 180` とし、先読み不足によるブツ切れを抑える。サーバーはブラウザが取得した最も新しい seq を先読み基準にし、古いセグメントの再取得では基準を後退させない。ライブ HLS の保持・先読み設定は変更しない。

in-memory HLS はパッケージング開始から15秒たっても最初の init またはセグメントが来なければ、ストリームを破棄する既存動作を変えずに warn ログを出す。ライブで rigaya 系エンコーダを手書きする場合は `--input-analyze 1` と `--input-probesize 2000000` (自動生成 cmd の値) とする。rigaya 系は probesize の byte 数を読み切るまで出力を始めない (実測: 地デジ約 16Mbps で 2000000 は初出力 約 2.5 秒、8000000 は 8〜10 秒、32000000 は 20〜28 秒)。BS8K (HEVC) は 2000000 だと音声の形式が確定せず avout が失敗することがある (実測: 6 回中 4 回失敗、8000000 は 4 回中 4 回成功) ため、放送波が HEVC のライブでは手書き cmd も含めて実行時に 8000000 以上へ引き上げる (`raiseHevcLiveInputProbesize`)。ffmpeg の `-analyzeduration` / `-probesize` は小さくし、probe 中に出力が止まる設定を避ける。**セグメントが 1 本もできないまま破棄される事象は probe 設定だけが原因とは限らない** (実測: `--input-analyze 20 --input-probesize 50000000` を 1 秒 / 2MB へ縮めても解消せず、パイプ最上流の tsreadex まで CPU 0 秒 = TS が届いていない状態だった環境がある)。警告が出たら cmd を手で実行し、tsreadex / エンコーダ / ffmpeg のどこで止まっているかを切り分ける。

## ライブ HLS のディスク巻き戻し

`liveTimeshiftMinutes` は既定 0 (無効)、有効値は最大 30 分。0 では容量確認も HLS command の変更も行わず、in-memory LL-HLS の ffmpeg 引数・playlist・UI 条件を保つ。1〜30 分では自動生成 HLS の fMP4 stdout 出力を有限の disk fMP4 HLS へ置き換え、`hls_time=3` 秒、`hls_list_size=floor(保持秒数 / 3)`、`delete_segments+temp_file` で古いセグメントを削除する。HEVC と `hvc1` は fMP4 のままなので Safari / WebKit でも再生形式を変えない。既存の手書き disk HLS は指定済み `hls_time` に合わせて list size を更新し、有限の削除を有効にする。手書き HEVC disk command は出力形式や init file の所有範囲を判定できない場合は変更しない。M2TS-LL / original 等のほかのライブ方式は対象外。

開始時に `streamFilePath` の空き容量を `statfs` で確認する。5 GiB 未満または容量取得失敗時は通常の profile command に戻る。開始応答 `liveTimeshiftEnabled` は実際にディスク保持を選んだかを示す。ディスク保持中も共通の stream keep / stop lifecycle を使い、終了処理は `stream{id}` prefix に一致する playlist とセグメントだけを削除する。

timeshift disk mode は従来の in-memory `Fmp4Packager` / LL-HLS path を通らないため、ARIB 字幕 ID3 と複数音声 rendition の保証対象外。ネイティブプレイヤーは seekable range と相対 live clock がないため、開始 API の `disableLiveTimeshift=true` で容量確認・ディスク保存を行わない。実効選択は開始応答の `liveTimeshiftEnabled` に返す。通常の 0 分設定と容量 fallback の LL-HLS では既存の字幕・音声・cleanup path を保つ。実機・実放送波の timeshift 再生品質は別途計測が必要。

録画済みのエンコードは実時間より速く進むため、再生が終わるより先に必ずエンコーダが終了する。エンコーダの正常終了 (exit code 0) をそのままストリーム停止に結び付けると、`HLSMemoryStoreModel.delete()` でまだプレイヤーが取得していない末尾のセグメントまで失われてしまう (実測: 9.8 分の録画で 363 秒地点まで再生できていたのに、エンコーダ終了と同時にストアごと削除され、以後再生が戻らなくなった)。そのため正常終了時は `RecordedStreamBaseModel.onStreamProcessExit()` がストリームを止めず `HLSMemoryStoreModel.markEnded()` を呼ぶだけに留め、プレイリストへ `#EXT-X-ENDLIST` を付けて終端を伝える (待機中のブロッキングプレイリスト要求もここで解決する)。ストア自体の破棄はクライアント切断や keep タイマー切れ (`StreamBaseModel.setStopTimer()`、15 秒) による通常の `stop()` に任せる。異常終了 (0 以外の exit code) は録り直しようがないため従来どおり即座に停止する。

録画 M2TS-LL / MP4 / WebM の通常配信も同じ問題を持つ。正常なエンコーダ終了で `RecordedStreamBaseModel` が直ちに `emitExitStream()` すると、実時間より速く読み切った時点で「再生中のストリーム停止」と記録される。正常終了は EOF として扱い、レスポンスの `finish` 後に route が keep タイマーとサーバーストリームを回収する。異常終了やクライアント切断は従来どおり即時停止する。したがって EOF 時点で既に送信済みのブラウザバッファは再生を継続し、未送信データを切り捨てない。

メモリ設計の注意: 録画 HLS は通常 180 セグメント、異常時の安全弁は 1 エントリ 400 セグメント。1 セグメントを約 0.4MB とすると単一音声で最大約 160MB、複数音声レンディションでは映像・音声ロールごとに保持するため最大約 480MB/ストリームになり得る。現在はプロセス数上限による間接制限だけで、全視聴者横断のバイト数上限はない。複数同時視聴時は RSS を実測し、必要ならロール単位・全体単位の上限を別途設計する。今回この上限値自体は変更していない。

ライブ HLS をディスクに書き出さず、メモリ上でセグメント化・配信するモードを追加した。

### 仕組み

- `config.yml` の `stream.live.ts.hls` の `cmd` が `%streamFileDir%` を含まない場合、in-memory モードと判定される（設定スキーマの変更なし・従来のディスク方式もそのまま動作）。
- in-memory モードの `cmd` は fragmented MP4 を標準出力（`pipe:1`）へ書き出すこと（`-movflags empty_moov+default_base_moof+frag_keyframe -f mp4 pipe:1`）。
- サーバー側は `Fmp4Packager` で fMP4 を init セグメント / パート / メディアセグメントに分解し、`HLSMemoryStoreModel`（singleton）に保持する。
- `/streamfiles/stream{id}.m3u8` などのリクエストはまずメモリストアから応答し、存在しない場合は従来どおりディスク（`streamFilePath`）へフォールバックする。
- tmpfs 等 OS 依存の仕組みを使わないため Windows でも動作する。
- **録画済み HLS 配信 (`RecordedHLS`) も同じ判定・同じ `HLSMemoryStoreModel` / `Fmp4Packager` / `/streamfiles/*` エンドポイントを共用して in-memory 化に対応済み** (`stream.recorded.{ts,encoded}.hls` の `cmd` が `%streamFileDir%` を含まなければ in-memory)。判定・パイプライン組み立ては `RecordedStreamBaseModel.isMemoryHLS()` / `startMemoryHLSPackaging()` に実装している (`LiveStreamBaseModel` と同名・同構造)。**encoded TS の `original-hevc` は字幕 reader の probe を待つため、配信プロセス生成時に stdout を管理側で drain してはいけない**。`CreateProcessOption.drainStdout=false` とし、`Fmp4Packager` / offline record stream が先頭の `ftyp` / `moov` から直接読む。字幕 reader の `AribId3Extractor` 出力も drain し、reader の backpressure で Offline の EOF を止めない。管理側の既定値は通常エンコード用に維持する。
  - **`encodePresets` が生成する録画済み HLS プリセットは in-memory (fMP4) がデフォルト**。MPEG-TS セグメントの HLS では iOS / Safari が HEVC を再生できず、LL-HLS のパート分割も fMP4 フラグメント単位でしか実現できないため、`buildRecordedHlsCmd()` は `%streamFileDir%` を含まない fMP4 出力の cmd を生成する。ディスク方式で運用したい場合は `stream.profiles.recorded.*` を手書きすること。
  - 録画側はクライアントが再生位置 (`playPosition`) 付きでストリームセッションを作り直す方式 (シーク = ストリーム再生成) のため、ディスク方式の既存 cmd も `hls_list_size 0` + `delete_segments` のスライディングウィンドウであり、そもそも全編を保持する EVENT プレイリストではない。したがって in-memory 化してもシーク時の挙動 (再生位置からの作り直し) は変わらない。
  - ストアは `create(streamId, 'recorded')` で作る。プレイヤー内での巻き戻しに応えるため、ライブの時間基準の窓とは別に 180 セグメントを保持しすべてプレイリストへ載せる。
  - in-memory モードでも ARIB 字幕に対応する (ライブと同じ仕組み)。`ts` 録画は入力側の `AribSubtitleTimedMetadataTransform`、tsreplace 等の `encoded` MPEG-TS は別字幕readerを使い、`AribId3Extractor` が ID3 timed metadata を抜き取り、`Fmp4Packager` がパート先頭の version 1 `emsg` box として再多重化する。録画済み HLS は `#EXT-X-PART` を公開しないが、パートのバイト列はセグメントへ連結されるため `emsg` もセグメントへ残る。encoded MP4 / WebM は対象外。Offline `original-hevc` も同じ字幕付きpackagerを `OfflineFmp4RecordStream` へ渡す。`[AribId3Extractor]` の抽出件数、`[Fmp4Packager]` の保留 metadata 件数・付与バイト数・part 生成数をログで確認できる。
  - メモリ保持・破棄・タイムアウト・`keep()` によるセッション延長は `StreamBaseModel` / `StreamManageModel` を共通で通るため、ライブ HLS と同じ経路でクリーンアップされる (ストリーム停止時に `HLSMemoryStoreModel.delete()` が呼ばれ、ゴミは残らない)。

### 低遅延化

- **パート長 = GOP 長**。fMP4 のフラグメント境界はキーフレーム (`frag_keyframe`) であり、1 フラグメント = 1 パートになるため、`-g` がそのままパート長になる。**遅延を詰めたいときはここを短くする**。QSV (`hevc_qsv`) 実運用で `-g 8` (≒0.27 秒、29.97fps) まで詰めても実測でエンコードが余裕を持って実時間に追いつくことを確認済み (後述の `-flags low_delay` 除去後)。より頻繁な I フレームは同一ビットレートでの実効画質をわずかに下げるトレードオフがある。
- **ライブのセグメントはパートの累積時間が 1 秒以上になった時点で確定する**。単一トラックと複数音声分解の両方に適用し、GOP 8 / 29.97 fps では 4 パートで約 1.068 秒になる。GOP 単位のパート出力は継続する。正常 EOF の端数は 1 秒未満でも従来どおり最後に 1 回確定する。録画済みは従来の `partsPerSegment` 個で確定する。ライブの `TARGETDURATION` は [RFC 8216 §4.3.3.1](https://www.rfc-editor.org/rfc/rfc8216.html#section-4.3.3.1) の最近整数丸め（最小 1）に従い、この例では 1 秒になる。過去の最大値は保持し、窓から長いセグメントが外れても縮小しない。録画済みの切り上げは維持する。hls.js の目標遅延は秒指定なので GOP や TARGETDURATION の変化に引きずられない。
- **ライブ HLS / M2TS-LL の自動生成 cmd は `-fflags nobuffer` を付けない**。ffmpeg 9.0.2 の実時間入力測定では、4K HEVC 10bit の HLS が nobuffer 有り 349/599 frame・初 byte 3.991 秒・初 moof 4.661 秒から、無しで 599/599・2.112 秒・2.664 秒へ改善。M2TS-LL も 349/599 frame・初 byte 4.364 秒から、無しで 599/599・0.560 秒へ改善した。1080i MPEG-2 は HLS が 240/300・1.693 秒 / 3.045 秒から 300/300・1.437 秒 / 1.613 秒 (byte / moof)、M2TS-LL が 288/300・0.937 秒から 300/300・0.542 秒になった。PTS 最大間隔は HLS 4K 16.684 ms / 1080i 33.367 ms、M2TS-LL 1080i 33.367 ms。4K M2TS-LL は599 frameを出したが、PTS間隔が1回だけ33.333 ms (通常16.684 msの約2倍) になった。HLS と 1080i の M2TS-LL に通常間隔の1.5倍を超える区間は無かった。ライブ HLS は Mirakurun 入力が実時間なので `-re` も付けず、二重律速を避ける。手書き cmd は利用者設定を尊重する。
- **M2TS-LL の生成 cmd は tsreadex 経由だけ解析を 200000 へ短縮する**。`-analyzeduration 200000 -probesize 200000` を `-i` より前に置き、tsreadex が PAT/PMT を正規化済みの入力で probe 待ちを短くする。tsreadex 無しは `500000` のままにして放送波の構造を解析する。`-flags low_delay` は出力側へ置く。利用者が手書きした cmd は自動変更しない。
- ライブの公開窓は合計 12 秒以上かつ 6 本以上。保持は実際の公開窓に取得猶予 12 秒を加え、各 rendition の完成セグメントとパートの合計を 64 本・512 MiB で制限する。上限を超える異常な長 GOP / 高ビットレートでは時間保証より安全弁を優先する。init と作成中セグメントはこのバイト予算に含まれない。パッケージャの未完成セグメントには別に 1024 パート / 512 MiB の安全弁を設け、時間の進まない入力などで超過した場合は既存の halted 通知で配信を終了する。RSS 全体のハード上限ではなく、MP4 解析中の入力や一時的な連結コピーも別途必要になる。通常の 8 Mbps では 24 秒の本体＋パートで約 48 MB、40 Mbps では約 240 MB、80 Mbps では約 480 MB。分離音声は別 rendition で、同時配信数に応じて合算する。停止時に各 rendition を解放する。
- 起動は init と 1 本目の完成セグメントを生成した時点から開始可能とする。複数音声のサーバー有効化は全 rendition を確認する。Web は番組音声情報の取得（上限 3 秒）と配信開始を並行化し、初回即時 + 100 ms 間隔で有効化を確認する（旧 200 ms）。Android / iOS は共通の `NativeHlsSession` でライブ・録画とも 2 本を確認してネイティブへの load を開始する。分離映像の `v.m3u8` が未準備なら通常の `.m3u8` も確認し、単一音声ライブを待ち続けない。複数音声の master は EXTINF が無いため準備済みとは扱わない（300 ms 間隔）。プレイヤー内の蓄積・デコード・Safari の利用者操作待ちは別途必要で、ready 自体が再生開始を保証するものではない。
- クライアントの hls.js は `lowLatencyMode: true` / `liveSyncDuration: 1.8`（balanced）/ `maxLiveSyncPlaybackRate: 1` で運用する。`maxLiveSyncPlaybackRate: 1` は `LatencyController` による追いつき再生 (`playbackRate` の書き換え) だけを止めるための指定で、パート単位の取得とブロッキングプレイリスト要求は有効なまま残る。

#### LL-HLS (EXT-X-PART)

真の LL-HLS を実装済み。`Fmp4Packager` が emit するパートをそのまま配信し、セグメント確定を待たずに再生できる。

- **プレイリストのタグ**: `#EXT-X-VERSION:9` / `#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,PART-HOLD-BACK=<PART-TARGET×3>` / `#EXT-X-PART-INF:PART-TARGET=<固定値>` / `#EXT-X-PART:DURATION=…,URI=…[,INDEPENDENT=YES]` / `#EXT-X-PRELOAD-HINT:TYPE=PART,URI=…`。先頭の不揃いなセグメントは通常 HLS のみで公開し、2 本目の実測から `PART-TARGET` を決めてストリーム中は変更しない。公開パートは `0.85 × PART-TARGET` 以上かつ `PART-TARGET` 以下とし、範囲外のセグメントはパートを公開しない。公開パートがまだ無い間は `PART-INF` / `PRELOAD-HINT` を出さない。`PART-HOLD-BACK` は仕様上 `PART-TARGET` の 3 倍以上が必須。
- **パートの URL は `stream{id}-{seq}.{index}.part.m4s`**。セグメントの `stream{id}-{seq}.m4s` と正規表現で衝突しない形にしてある (`ServiceServer.serveInMemoryHLSFile()`)。
- **ブロッキング要求に応える**。`?_HLS_msn=<seq>&_HLS_part=<index>` 付きのプレイリスト要求と、`#EXT-X-PRELOAD-HINT` で指定した未生成パートへの要求は、該当パートが生成されるまでレスポンスを保留する (`HLSMemoryStoreModel.waitForPlaylist()` / `getPart()`)。上限は 6 秒 (`BLOCK_TIMEOUT`) で、遠すぎる未来 (3 セグメント以上先) の要求は待たずに現状を返す。
- **`delete()` は待機中の要求を必ず解決する**。解決せずにエントリを消すと、そのリクエストのレスポンスが永久に返らなくなる。
- **`emsg` (ARIB 字幕) はセグメントではなくパートの先頭に置く**。LL-HLS ではパートが単独で配信されるため、セグメント確定まで待って付けるとパート経由で再生しているプレイヤーに字幕が届かない。セグメントはパートの単純連結なので、パート側に載せた `emsg` はセグメントにもそのまま含まれる (`Fmp4Packager.emitPart()`)。

#### 実運用で発生した「ずっとかくつく」問題の調査経緯と真因

QSV (`hevc_qsv`) での低遅延ライブ HLS 配信で、視聴中ずっと映像がかくつく不具合が発生したことがある。原因調査は難航し、複数の誤った仮説を経て `-flags low_delay` に行き着いた。同種の問題が再発したときのために経緯を残す。

1. **サーバー側 (エンコード速度・セグメント結合) は終始健全だった**。ffmpeg のデバッグ出力 (frame=/speed=) を直接確認したところ、エンコードは常に実時間の 1.0x 強で安定しておりフレームドロップの増加もなし。`Fmp4Packager` が生成する連続セグメントの `tfdt`/`trun` をバイトレベルで解析しても、映像・音声トラックとも境界のタイムコードは完全に連続 (ギャップ・オーバーラップとも 0) だった。**「境目の結合ミス」という仮説は明確に否定された。**
2. **クライアント側の自動計測は複数の手法で食い違う結果になった**。`getVideoPlaybackQuality()` のドロップフレーム数はほぼ 0、Playwright でブラウザを録画して `ffmpeg freezedetect` (無変化 300ms 以上を検出) にかけても再生開始直後の数秒を除き異常なし。ところが `mpdecimate` (80〜200ms 程度の短い一時停止まで検出できる) にかけると多数のイベントが検出され、`requestVideoFrameCallback` で提示フレームのタイミングを直接計測すると、また別の頻度の異常が出た。
   - **この不一致の主因は測定手法自体の限界だった**: Playwright の画面録画は 25fps 固定なのに対し実際の映像は 29.97fps で、フレームレートの不一致がビート周波数のエイリアシングを生み再生とは無関係な「疑似フリーズ」を作り出していた。さらに検証対象がライブ放送だったため、テスト実行のたびに実際の映像内容 (動きの量) が変わってしまい、設定変更の効果と番組内容の違いを混同していた。
   - 結論: **ライブ放送を対象にしたブラウザ内自動計測は、この種の微妙な体感品質の変化を判定する手段として信頼できない。** 同種の切り分けが必要になった場合、録画済みファイル (内容が固定) を対象にするか、素直に人間が実際の画面を見て判断する方が早い。
3. **最終的に効いた変更は `-flags low_delay` の除去だった**。低遅延化の際に `-fflags nobuffer -flags low_delay` を追加していたが、これを `-fflags nobuffer` のみに戻す (`-flags low_delay` を外す) と、実際にユーザーが視聴して「安定した」と確認できた。`-flags low_delay` は ffmpeg の入力側でデコーダの内部バッファ/フレーム並べ替え遅延を無効化するオプションで、放送波の MPEG-2 (インターレース、B フレームを含みうる) との相性が悪く、データ自体は正しくても表示タイミングが不安定になっていたと考えられる。
4. **`-g 24` への変更 (QSV が 0.5 秒 GOP で「厳しい」という当初の申告) も誤診断だった可能性が高い**。`-flags low_delay` を外した状態で改めて `-g 15`→`-g 8` まで詰めても、エンコード速度は一貫して余裕を持って実時間を上回り、体感の不安定さも再発しなかった。当初 QSV の負荷が原因と判断された「かくつき」も、実際には同じ `-flags low_delay` 由来だった可能性が高い。
5. 教訓: **この手の「継続的な微妙な体感品質劣化」の切り分けでは、まずデータの正しさ (エンコード速度・セグメント連続性) を機械的に確認して安心してよいが、そこから先の「体感」の良し悪しは自動計測より実際のユーザーの目が最も信頼できる。** 変更は 1 つずつ行い、都度ユーザーに直接確認してもらうのが最短路だった。

### コーデックの iOS / Safari 互換

HLS を iPhone / iPad / Safari で再生する場合、コーデック側にも制約がある。`src/util/EncodePresets.ts` と `config/enc.js.template` は以下を満たすようにコマンドを組み立てる。

- **HEVC は fMP4 でしか配信できない**。MPEG-TS セグメントの HLS に HEVC を入れても iOS / Safari は再生できない (Apple は fMP4 のみサポート)。`encodePresets` の録画済み HLS プリセットを in-memory fMP4 にしているのはこのため。
- **HEVC の fMP4 / MP4 は必ず `hvc1` タグにする**。ffmpeg の既定は `hev1` で、`hev1` のままだと iOS / Safari で映像が出ない。ffmpeg 直接エンコードは `-tag:v hvc1`、rigaya 系 (QSVEncC / NVEncC / VCEEncC) は **エンコーダ側にコーデックタグを指定する手段が無い**ため、後段の ffmpeg remux (`-c:v copy -tag:v hvc1`) で付ける。録画エンコード (`config/enc.js`) の rigaya HEVC プリセットも、mp4 を直接書かず mpegts を標準出力へ渡して ffmpeg で `hvc1` 付き mp4 に remux する。
- **HEVC は Main プロファイル・8bit 4:2:0 に固定する**。Main10 は端末世代によってハードウェアデコードできない。地上波・BS/CS は元が 8bit なので Main で足りる (`-profile:v main -pix_fmt yuv420p` / rigaya は `--profile main --output-depth 8`)。
- **レベルも明示する**。HEVC は 1080p までが Level 4.1、4K が 5.1。H.264 は 720p 以上で High プロファイル、1080p が Level 4.1。4K の H.264 は iOS のハードウェアデコード対象外なので、`2160p` を使うなら `codecs: [hevc]` にすること。

### 音声トラックの切り替え

二か国語放送の副音声や、複数の音声 ES を持つ録画を再生中に切り替えられる。

- **指定子は 4 種類**: `main` (主音声・既定) / `sub` (デュアルモノラルの副音声) / 数字 (音声 ES のインデックス) /
  `all` (主音声・副音声を両方含める。tsreadex 済み、または実音声 ES が 2 本以上の切替可能経路で有効。それ以外では `main` と同じ扱い)。
  ストリーム API のクエリ `audioTrack` へ渡す (`GET /api/streams/live/{channelId}/hls?mode=0&audioTrack=sub` など)。
- **デュアルモノラルの副音声は `-map` では選べない**。二か国語放送は「1 つのステレオ ES の左右に主音声・副音声」
  という形で送られるため、副音声の選択は `-dual_mono_mode sub` で行う。音声 ES が複数ある放送では
  `-map 0:a:<n>` で ES 自体を選ぶ。この使い分けは `AudioTrackUtil` にまとまっている。
- **cmd のプレースホルダで展開する**: `%DUALMONOMODE%` (入力オプション、`-i` より前に置く) と
  `%AUDIOMAP%` (出力オプション)。`encodePresets` が生成する cmd と config テンプレートの cmd には
  埋め込んである。**`-dual_mono_mode main` を直書きした手書き cmd では音声を切り替えられない**
  (置換対象が無いだけで従来どおり再生はできる)。`-map 0` を使う cmd (m2ts / m2ts-ll / ディスク HLS) には
  `%AUDIOMAP%` を入れないこと (指定が二重になる)。
- **`%AUDIOFILTER%` の `|` はシェルパイプではない**: encoded の副音声選択で使う
  `pan=stereo|c0=c1|c1=c1` は ffmpeg のフィルタ構文なので、展開時にフィルタ全体を引用する。
  `EncodeProcessManageModel` は引用符内の `|` をシェル経路と判定せず、引用符外の実パイプだけを
  `shell` 実行へ送る。spawn 直前のログは置換後の実コマンドを出す。空の音声プレースホルダは
  オプションと空白ごと除去する。
- **`config.tsreadex` を設定すると生成 cmd の前段へ tsreadex が入る** (`-x 18 -n -1 -a 13 -b 7 -c 5 -u 5`)。
  対象サービスの抽出・映像/音声 PID の固定 (0x0100 / 0x0110 / 0x0111)・デュアルモノラルの分離・
  欠落音声の補完を行うため、放送側で音声構成が変わっても配信は「映像 + 音声 2 本」の固定構造になる。
  **同梱していないため、設定が無い環境では挟まない**。録画ファイル入力 (encoded) は対象外。
  **`-b 5` (無音 AAC の挿入) にしないこと** — EPG が二か国語と言っていても実際の AAC が
  デュアルモノラルでない放送局があり、副音声が完全な無音になる (実測: `-b 5` で -91.0dB、
  `-b 7` で主音声と同じ -28.4dB)。**tsreadex 経由では副音声を `-dual_mono_mode sub` で選べない**
  (2 本の ES に分離済みなので `-map 0:a:1`)。`AudioTrackUtil` が置換前の cmd の `%TSREADEX%` の
  有無で切り替える。
- **録画済み MP4 / WebM も `audioTrack` を付けて再配信する**。ffprobe がデュアルモノラル 1 ES を主音声・副音声へ展開した場合、encoded の `sub` はサーバー側 ffmpeg の `pan` で右チャンネルを左右へ複製する。生 TS / tsreplace の m2tsll は従来どおり、tsreadex 無しなら `dual_mono_mode`、tsreadex 有りなら分離済み ES の map を使う。クライアントは再生開始後も音声一覧を保持し、画質切替・シーク後に選択状態を再適用する。
- **複数音声 ES の map 順は配信経路で分ける**。MP4 / WebM / M2TS / embeddedAudioSwitch が false の m2tsll は、`sub` の選択 ES を先に (`-map "0:a:1?" -map "0:a:0?"`) 置くため、ブラウザが出力 1 本目だけを鳴らしても副音声になる。in-memory HLS と embeddedAudioSwitch が true の m2tsll は、`main` / `sub` / `all` のいずれでも主音声を先に (`-map "0:a:0?" -map "0:a:1?"`) 置き、クライアント側のレンディション / mpegts.js 切替と役割を一致させる。選択 ES は optional map のため、その区間に無い場合は後ろの主音声へフォールバックする。
- **音声切替は画質切替へ委譲しない**。同一トラックなら何もしない。`embeddedAudioSwitch` が true の m2tsll / HLS は同一ストリーム内の音声切替、false / 不明なら現在の再生位置を `ss` / HLS 開始位置へ渡して音声指定子だけ変えたストリームを再接続する。m2tsll は `switchVideo()` へ `audioTrack=<指定子>` 付き URL を渡し、HLS は `stop()` → `start(..., audioTrack)` → プレイヤー URL 差し替えを行う。切替前の再生位置・再生速度・一時停止状態を保持する。
- **m2tsll は `-map 0` / `-map "0:d?"` / 入力側 ID3 map を使わない**。相乗りサービスの文字スーパー (PID 0x138、
  ffmpeg 上は PTS の無い `bin_data` / `private_stream_2`) が一括 map で拾われると mpegts muxer が
  インターリーブ待ちで数フレームだけ書き出した後に完全停止する (実測: ffmpeg 9.0.1、libx264 は 161
  フレーム出力済みなのに mux 済みは frame=5 のまま)。tsreadex の有無によらず
  `-map 0:v:0 %AUDIOSELECTMAP% -map "0:s?" -c:s copy` (映像・音声・ARIB 字幕 ES のみ map) にする。
  **ディスク HLS は今回変更していない**
  (`%AUDIOMAP% -map "0:s?" -map "0:d?"` のまま) — 同じ問題を抱えうるが、リアルタイムの pipe mux (m2tsll)
  と挙動が異なる可能性があり実測で確認できていないため現状維持。`?` はシェルの glob 文字なので
  引用符が要る。設定例の外側引用符は両経路で共通に残し、`ProcessUtil.parseCmdStr()` が直接 spawn
  の引数だけ外す。シェル経路では引用符をそのまま `/bin/sh` / `cmd.exe` へ渡す。これにより tsreadex
  未設定のライブ m2tsll と、録画 TS / encoded の m2tsll を含む全自動生成経路が起動できる。
- **HEVC TS の ARIB 字幕 ID3 化は専用変換器で行う**。`arib-subtitle-timedmetadater@4.0.10` は PMT の `stream_identifier_descriptor (0x52)` の `component_tag=0x30〜0x37` / `0x87` だけを字幕として認識し、映像 codec 自体は参照しない。`0x38〜0x3f` は文字スーパー等の別 ES として扱う。EPGStation は `stream_type=0x06` の `subtitling_descriptor (0x59)` と従来の component tag を認識する `AribSubtitleTimedMetadataTransform` で PMT と ID3 PES を直接生成する。`data_group_id` は字幕管理・本文の `0x00〜0x08` / `0x20〜0x28` を受理し、PTS の無い PES は時刻を推測せず破棄する。MPEG-2 / H.264 の従来 component tag 判定も維持する。
- **m2tsll の TS 入力は ID3 (ARIB 字幕) をエンコード後 (出力側) に挿入する**。
  入力側へ ID3 timed metadata (PID `0x1FFE`) を map すると、字幕が疎な区間で mpegts muxer がインターリーブ待ちになり、
  配信速度が異常に落ちる。ブラウザを使わない同一経路の実測で、ID3 map 有りは `speed=0.068x` / `fps=1.6` / 12 秒分の出力に実時間 2 分 56 秒、
  ID3 map 無しは `speed=13.9x` / `fps=237` / 実時間 1.19 秒だった。`ss=366` は 20 秒取得で 86,668 bytes / 1 frame、
  `ss=1471` は 10 秒取得で 12,644,316 bytes / 731 frames となり、位置依存の停止を説明する。
  `LiveStreamBaseModel` / `RecordedStreamBaseModel` は、tsreadex の有無によらず m2tsll の TS 入力だけで、
  `streamProcess.stdout` (`-c:s copy` 済みの ARIB 字幕 ES を含む) へ `AribSubtitleTimedMetadataTransform` を挿入する (`getStream()` はこの Transform を返す)。
  QSVEncC 等の再エンコード後 stdout も HEVC になり得るため、入力側ではなく出力側で同じ変換を行う。
  encoded 入力は対象外。mp4 / webm / HLS (ディスク・in-memory とも) は従来経路を維持する。
- **M2TS-LL のクライアント側修正は別問題**。MSE / mpegts.js の再生成、188 byte 境界、再生位置競合はそれぞれ別の改善であり、
  `ss=366` / `642` / `91` だけで発生する今回の固着の主因ではない。
- **`audioTrack=all`**: tsreadex 正規化済み、または実音声 ES が 2 本以上で切替可能なとき `%AUDIOSELECTMAP%` を
  `-map 0:v:0 -map "0:a:0?" -map "0:a:1?"` に展開し、主音声・副音声の両方の ES を同時に配信する。
  m2tsll でクライアント (mpegts.js) が再接続無しに `switchPrimaryAudio()` / `switchSecondaryAudio()`
  を呼んで切り替えるための経路 (下記「再接続無しの音声切替」参照)。音声 ES が 1 本または不明で `all` が来た場合は
  デュアルモノラルを `-map` で分離できないため `main` と同じ扱いにする。
  **tsreadex 正規化済みで `audioTrack` が未指定の場合は index 0 (主音声 ES) を明示的に選ぶ**
  (未指定のまま `%AUDIOMAP%` を空にすると、`-map 0` を持たない m2tsll の cmd では映像・音声が
  1 本も map されず配信が始まらない)。
- **cmd を生成するコードにも同じプレースホルダを埋める**。`cmd` を省略した配信プリセットは
  `StreamProfileManageModel.buildCmd()` が、新経路は `LiveCommandBuilder` / `RecordedCommandBuilder` が
  コマンドを組み立てる。ここで `-dual_mono_mode main` を直書きすると置換対象が消え、
  **API が `audioTrack` を受け取っていても黙って主音声のまま再生される** (実際にそうなっていた)。

#### 再接続無しの音声切替 (複数音声 ES の m2tsll / in-memory HLS)

- **`PlaybackProfile.embeddedAudioSwitch`**: コンテナ別に「主音声・副音声を再接続無しで同時配信できるか」
  を示す (`Partial<Record<'m2ts'|'m2tsll'|'mp4'|'webm'|'hls', boolean>>`)。`PlaybackApiModel` が該当
  コンテナの実プロファイルの cmd (cmd 省略時は `StreamProfileManageModel` が生成した後の cmd、
  `IStreamPresetRegistry.resolveProfileCmd()` で取得) を見て、`%TSREADEX%` と音声選択用
  プレースホルダ (`%AUDIOMAP%` または `%AUDIOSELECTMAP%`) を含み、tsreadex 済みまたは実音声 ES が 2 本以上で、
  コンテナが m2tsll のとき、または in-memory HLS (cmd が `%streamFileDir%` を含まない) のとき true にする。
  ES 1 本または数不明は false。デュアルモノラル 1 ES は `-map` で分離できないため、従来どおり
  `-dual_mono_mode sub` を使う。
  ディスク方式の HLS は対象外。
- クライアント (`LiveMpegTsVideo.vue` / `RecordedStreamingVideo.vue`) は再生中モードで `embeddedAudioSwitch.m2tsll === true` なら、
  配信 url を `audioTrack=all` で開き、音声パネルからの選択は再接続せず
  `dp.plugins.mpegts.switchPrimaryAudio()` / `switchSecondaryAudio()` を直接呼ぶ。画質切替で
  mpegts.js インスタンスが作り直された直後 (新インスタンスは常に主音声から始まる) は、選択中が
  副音声なら `switchSecondaryAudio()` を再適用する。`embeddedAudioSwitch` が false / 不明なモードでは
  従来どおり「audioTrack を変えた url へ差し替えて読み直す」方式にフォールバックする。
- **HLS (`LiveHLSVideo.vue` / `RecordedHLSStreamingVideo.vue`) も同じ流儀**。`audioTrack=all` で開くと
  サーバーは「映像レンディション + 音声レンディション 2 本」のマスタープレイリストを返すので、切替は
  hls.js なら `hls.audioTrack = <index>`、Safari のネイティブ HLS なら `video.audioTracks[i].enabled` で行う
  (`client/src/util/HlsAudioTrackUtil.ts`)。**新しく開いたストリームは必ず音声レンディション 0 (主音声) から
  始まる**ため、画質切替・シーク・音声切替そのものの再接続フォールバック (embedded 切替が失敗した、または
  切替時点で `embeddedAudioSwitch` が未取得だった場合) のいずれでストリームを作り直した後も、選択中が
  副音声なら選び直す (`reapplyEmbeddedAudioTrack()`)。**選び直しの要否はクライアントの
  `embeddedAudioSwitch` フラグでは判定しない** — フラグは playback-options の非同期取得が
  間に合わないと未取得 (false) のまま再接続へ落ちることがあるが、サーバーは tsreadex 正規化済み
  なら `audioTrack` の値に関係なく主・副 2 本の ES を map するため、フラグだけで判定すると
  実際は 2 レンディションのストリームを選び直さずに見逃す (「主音声に切り替えてからもう一度副音声を
  選ぶと効く」という報告 (Issue #31) の原因はこれだった)。代わりに `HlsAudioTrackUtil.waitForAudioRenditionCount()`
  で新しいストリームが実際に持つ音声レンディション数を待って読み、`src/util/AudioTrackSwitchDecision.ts` の
  `needsAudioTrackReapplyAfterReconnect(audioRenditionCount, isSecondaryTrackSelected)` で要否を決める
  (2 本以上 + 副音声のときだけ true。1 本 + 副音声は「サーバーが要求どおり副音声だけを単独レンディションで
  流している」ため false、主音声選択中は何本でも false)。選び直しに失敗した場合は
  `resolveAppliedAudioTrack()` で選択状態を実際に鳴っている `'main'` へ戻し、音声パネルの表示も
  合わせて更新する (戻さないと、次に同じ副音声を選んでも `decideAudioTrackSwitch()` が
  `current === next` で `noop` を返し、選び直せなくなる。Issue #31 で報告された
  「主音声に切り替えてからもう一度副音声を選ぶと効く」という症状はこれが原因だった)。
- 録画 HLS の画質切替は `VirtualTimeline` の絶対再生位置を次のストリームの `playPosition` に渡し、DPlayer の `switchVideo` 経路で新しいストリームの先頭を再生する。字幕・チャプター・データ放送の再適用は既存の `canplay` / シーク処理に任せ、別のプレイヤーを生成しない。通常プレイリストでは最初のパート到着だけでクライアント取得を開始できないため、録画の `enable` をパート単位へ前倒しする変更は行わない。録画シーク 2 秒以下はサーバーの start→enable 1.05〜1.25 秒以外の約1.3秒を再測定し、必要なら短い GOP の影響を別途評価する。
- **主音声を選んでいる間は `embeddedAudioSwitch` が未取得でも `audioTrack=all` で開く**。
  `playbackProfiles` はプレイヤー生成後に非同期で届くため、最初の url を組む時点では空のことが多い。
  サーバーは ES 数が 1 本または不明な cmd では `all` を `main` として扱い、独立 ES が 2 本ある
  切替可能経路では主音声・副音声の 2 本を map する。

#### in-memory HLS の複数音声レンディション

- `Fmp4Packager` は init (moov) の trak 構成を見て**音声 trak が 2 本以上あるときだけ**トラック分解モードに入り、
  trak ごとの init と trackId 別の moof + mdat を切り出す。音声 1 本の従来構成は分解せず出力を変えない。
  ARIB 字幕の `emsg` は映像ロールのパート先頭にだけ付ける。
- URL は `stream{id}.m3u8` (マスター) / `stream{id}v.m3u8` / `stream{id}a0.m3u8` / `stream{id}a1.m3u8` /
  `stream{id}{role}-init.mp4` / `stream{id}{role}-{seq}.m4s`。
- **マスタープレイリストの `CODECS` は必須**。無いと Safari のネイティブ HLS が映像 + 別音声レンディションを
  再生できない (実測: WebKit 26 で audioTracks は 2 本見えるのに再生位置が 0.4 秒から進まない)。値は
  init セグメント (stsd の avc1 / hvc1 / mp4a) から読む (`llhls/Mp4CodecUtil.ts`)。
- **複数音声のレンディションは LL-HLS にしない** (`#EXT-X-PART` / `#EXT-X-PRELOAD-HINT` を出さない)。
  パート付きで配ると Safari が音声レンディションを先頭セグメントまでしか取得せず再生が止まる
  (実測: WebKit 26 で `currentTime` が 0.45 秒のまま `readyState=2`)。単一音声のライブは LL-HLS のまま。
- **ライブの一覧は `GET /api/channels/{channelId}/audio-tracks`**。ライブには ffprobe をかける実ファイルが
  無いため、放送中番組 (EIT[p/f] 反映済み) の音声 ES 一覧 (Mirakurun の `audios[]`、DB は `program.audios`) から
  組み立てる。デュアルモノラル (`componentType` = 0x02) の ES 1 本は主音声・副音声の 2 件へ展開し、
  複数音声 ES はそれぞれ独立した音声として index を振る。通常のステレオ放送は空配列を返して切替 UI を出さない。
  **番組情報が取れない放送局のため、クライアントは一覧が空のときだけ**主音声・副音声の 2 択へ落とす。
- **録画の一覧は `GET /api/videos/{videoFileId}/audio-tracks`** が ffprobe と短時間の ffmpeg 実デコードを使って返す。
  音声 ES が 1 つだけの AAC 2ch は main/sub のデコード結果が異なる場合だけ主音声・副音声の 2 件へ展開する。
  通常ステレオ・判定不能はステレオ1件のまま返す。判定上限は各3秒、各 ffmpeg 5秒で、冒頭・中央・末尾の全区間を確認する。
- 録画音声一覧の ffprobe は、完了録画・録画中とも `-analyzeduration 10000000 -probesize 20000000` (10秒 / 20MB) の有限 probe を使う。音声 ES 一覧にフレーム数は不要なので `-count_frames` は付けない。本番の主音声から21.7秒遅れて始まる ES を2本とも検出できる実測を基準にし、完了後もファイル全体を走査しない。まだ存在しない録画末尾を待たず、probe 範囲内の ES を候補として返す。
  `getDetailedInfo()` とライブ M2TS-LL の低遅延用 probe 値は変更しない。
- 数値 `audioTrack` の map は `-map "0:a:n?"` と主音声 `-map "0:a:0?"` を使う。
  選択 ES がその区間の入力に無い場合は optional map が無視され、映像+主音声で配信を続ける。
- ライブは `updateOnAirProgram` 通知を受けて音声トラック一覧を再取得する。
  選択中の ES が新番組に無ければ主音声へ戻し、同時配信 m2tsll は `switchPrimaryAudio()`、それ以外は主音声でストリームを再生成する。
- **切り替えはストリームの作り直し**になる (エンコード済みの音声を後から差し替えられないため)。
  クライアントは画質切替と同じく、現在の再生位置でストリームを再生成してから url を差し替える。

### 配信音声ブースト

`audioBoost` を指定すると、ライブ・録画再生の再エンコード配信音声へ `volume` フィルタを適用する。
既定値は `2.0`、有効範囲は `1.0`〜`4.0`。`1.0` ではフィルタを付けない。

**フィルタは音声を aac へ再エンコードする ffmpeg のコマンドへ入れる** (`-af volume=<倍率>`)。
rigaya 系 (QSVEncC / NVEncC / VCEEncC) を使うプリセットも同じで、rigaya 側は `--audio-copy` のまま触らない
— rigaya の `--audio-filter` は音声を再エンコードする場合 (`--audio-codec`) にしか効かず、`--audio-copy` とは併用できないため。
EPGStation の rigaya プリセットは「rigaya が映像だけ処理 → 後段の ffmpeg が音声を aac 化」というパイプラインなので、
ブーストは後段 ffmpeg が担当する。音声コピーのみの経路と保存用 `encode` には適用しない。

配信用 cmd (`stream.profiles.*`) では `%AUDIOFILTER%` を置くと、音声トラック指定とブーストを 1 本の
`-af` へ統合して展開する (`%DUALMONOMODE%` / `%AUDIOMAP%` と同じ扱い)。`-af` を複数指定すると後勝ちで
前のフィルタが無効になるため、pan と volume を別々に置かない。

録画済みの明示 cmd も MP4 / WebM / m2tsll / HLS の全コンテナで `%DUALMONOMODE%` と音声 map
(`%AUDIOMAP%` または `%AUDIOSELECTMAP%`) に加えて `%AUDIOFILTER%` を残す。特に encoded の `sub` は
`%AUDIOFILTER%` が無いと `AudioTrackUtil` が `pan` を挿入できず、API が `audioTrack=sub` を受けても
主音声と同じ音になる。`config.yml` の明示 cmd を変更するときも同じプレースホルダを維持する。

録画ファイルの `%INPUT%` と `%OUTPUT%` は `EncodeProcessManageModel` が spawn 直前に置換する。
ストリーム側で置換前 cmd をログへ出すと実行 cmd と異なるため、ログは置換後の shell 文字列または spawn 引数を
記録する。ログに `%INPUT%` が残る場合は生成失敗ではなく、古いログ出力経路または古い配備物を疑う。

録画済みの encoded 入力で副音声を選ぶ場合、実AACが dual-mono と確認できた `original-hevc` だけが
`pan=stereo|c0=c1|c1=c1` を生成する。通常のステレオ AAC は `audioTrack=sub` を一覧へ出さず、左右を保った1本を配信する。
TS 入力とライブは従来どおり `-dual_mono_mode sub` を使う。主音声には pan を掛けず、通常のステレオ放送をモノラル化しない。

ファイル直接再生 (`NormalVideo`) は、`audioTracks` が複数なら従来どおりブラウザの実トラックを使う。
実トラックが 1 本でもサーバーの音声トラック API がデュアルモノラルを返す場合は Web Audio API で L/R を分け、
副音声選択時だけ右チャンネルを左右へ複製する。Web Audio 非対応・グラフ生成失敗時は UI を表示せず通常再生を維持する。
- UI は **DPlayer の設定 > 音声パネルの DOM を流用**している (`DPlayerEnhancer`)。DPlayer 標準の実装は
  mpegts.js / hls.js のトラックを直接叩くものなので、項目の生成とクリック時の動作を差し替えている。
  HLS では DPlayer 自身が `initMSE` および hls.js の `AUDIO_TRACKS_UPDATED` で
  `dplayer-no-audio-switching` を更新するため、EPGStation の独立音声 ES 一覧 (`option.tracks`) を正として
  各イベント後に独自項目と表示クラスを再適用する。DPlayer が `initMSE` で HLS インスタンスを作り直す
  経路にも同じ再適用を接続する。

### チャプター

エンコード済みファイルのチャプターをシークバー上へ表示する。

- **`GET /api/videos/{videoFileId}/chapters`** が `ffprobe -show_chapters -show_format` の結果を返す。
  DB には保存せず要求のたびに読み出す (1 ファイルあたり数十 ms で終わるため)。
- **MPEG-TS コンテナはチャプターを埋め込めない**。Amatsukaze の tsreplace 出力 (`*.hevc.ts`) のように
  `.ts` のまま残す構成では、チャプターが `<動画ファイル名>.chapter.txt` へ別途書き出される。
  ffprobe が 0 件を返した場合はこのファイルを読む (`ChapterFileUtil`)。形式は Ogg / Matroska の
  simple chapter format (`CHAPTER01=00:00:00.000` / `CHAPTER01NAME=A`) で、
  終了位置を持たないため `endAt` は次のチャプターの開始位置 (最後の 1 件は動画全体の長さ) で埋める。
- **録画サムネイルでも同じ `VideoUtil.getChapters()` を使う**。エンコード済み動画だけを対象に、タイトルが
  trim後 `CM` で始まる区間と境界前後0.5秒を候補から除外する。埋込・sidecarのどちらでも同じ判定になる。
  全候補がCMなら非CMチャプター中央へ補完し、チャプターが全件CM・無効なら生成不能を避けて通常候補へ戻す。
- **DPlayer に `highlight` を渡せるのはプレイヤー生成時だけ**なので、チャプターは
  `createPlayer()` の前に取得しておく (`BaseVideo.applyChapterHighlights()`)。ファイルを直接再生する
  `NormalVideo` だけは動画長が `loadedmetadata` まで分からないので、読み込み後に自前でマーカーを描き足す。
- **ストリーミング再生のマーカーは `VirtualTimeline` が描く**。DPlayer は `durationchange` のたびに
  マーカーを作り直し、位置を `time / video.duration` で決める。ストリーミングの `video.duration` は
  「エンコードが済んだところまでの長さ」なので、放置するとエンコードが進むたびにマーカーが左へ動く。
  `VirtualTimeline` が `options.highlight` を取り上げて DPlayer 側の再描画を止め
  (この値が無ければ DPlayer はマーカーに一切触らない)、動画全体の長さを分母にして位置を更新する。
- キーボードの `[` / `]` で前後のチャプターへ移動できる。
- **CM チャプター区間は `BaseVideo` が赤い帯で表示する**。チャプター開始位置マーカーとは別に、隣接 CM チャプターを統合した区間を動画全体の尺に合わせて重ねる。直接再生・VirtualTimeline を使うストリーミング再生の両方で同じ表示にする。

### mpegts 配信 (m2ts / m2ts-ll) の ARIB 字幕

- **DPlayer は mpegts.js の `TIMED_ID3_METADATA_ARRIVED` からしか aribb24 へ字幕を渡さない**。TS に ARIB 字幕 ES (PID 0x130 等) がそのまま入っていても字幕は表示されない。そのため mpegts 配信でも HLS と同じく `AribSubtitleTimedMetadataTransform` を使う。m2tsll は字幕 ES をエンコーダへ渡し、エンコード後の stdout に ID3 timed metadata (PID 0x1ffe) を挿入する (`LiveStreamBaseModel` / `RecordedStreamBaseModel`)
- **エンコード後は字幕 ES を残し、ID3 は出力側で生成する**。m2ts-ll の自動生成コマンドは tsreadex の有無によらず `-map 0:v:0 %AUDIOSELECTMAP% -map "0:s?" -c:s copy` で ARIB 字幕 ES を map する。`LiveStreamBaseModel` / `RecordedStreamBaseModel` が stdout の TS を `AribSubtitleTimedMetadataTransform` へ通し、PID `0x1FFE` の ID3 timed metadata を出力へ付ける。入力側で ID3 を map すると疎な字幕区間で muxer が固着するため、`Data: timed_id3` はこの出力側経路で作られる
- ID3 変換は PMT を書き換えるため、`-map` を使う設定では出力の PID 構成も変わる
- **m2tsll の TS 入力は tsreadex の有無によらず出力側 ID3 経路を使う**。m2ts (m2tsll 以外) の既存 tsreadex 経路は従来どおり。詳細は上の「音声トラックの切り替え」節を参照

### 制限事項

- in-memory モードの字幕は `emsg` box (`scheme_id_uri = https://aomedia.org/emsg/ID3`) で運ぶ。fMP4 には ARIB 字幕 ES / ID3 ES をそのまま多重化できないため、エンコード前の TS から ID3 timed metadata を抜き取り、パート先頭へ `emsg` として付け直す方式を採っている (`AribId3Extractor` → `Fmp4Packager.pushId3()`)。hls.js は `emsg` を ID3 として通知するため、クライアント側 (aribb24) の実装はディスク方式と共通。
- encoded TS の字幕readerは主映像の実シーク開始位置を基準にする。実ファイル測定では字幕emsgと対応video sampleの差は中央値0.012〜0.016秒、最大0.622〜1.300秒 (ss=0/300/900、2ファイル) だった。セグメント先頭時刻との差ではなく対応sampleとの差を測ること。
- 字幕を正しく扱うため、入力 TS は `tsreadex` を通すこと (ワンセグ/字幕の PID 整合やドロップ耐性のため推奨)。cmd の先頭に `%TSREADEX% ... |` を置く形を推奨する。tsreadex 無しの m2tsll も、字幕 ES を map して出力側で ID3 化するため利用できる。
- ライブのメモリ保持は公開窓＋取得猶予 12 秒を基準とし、未取得でも期限・安全弁を超えたデータを破棄する。録画済みは再生位置 (`lastServedSeq`) が判明するまでは直近 180 セグメントを暫定保持し (`RECORDED_RETAIN_SEGMENT_NUM`)、判明した後は再生位置から遡って約 120 秒分を保持する (`RECORDED_KEEP_BEHIND_SEGMENT_NUM`)。録画の未取得セグメントは 400 本の安全弁まで維持し、保持範囲外の巻き戻しはクライアント側のストリーム再生成で対応する。停止時は両モードとも解放する。
- **録画済みはエンコードを再生位置の近くに留める**。録画ファイルのエンコードは実時間の数倍速で進むため、放置すると再生位置との差が際限なく開く。hls.js は録画済みのプレイリストも live 扱いで読む (エンコーダ動作中は `#EXT-X-ENDLIST` が無い) ため、再生位置が保持窓の外に出ると `StreamController.synchronizeToLiveEdge()` が `media.currentTime` をライブエッジ = エンコード最新位置へ書き換えてしまう (`liveMaxLatencyDurationCount` の既定は `Infinity` なので、発火するのは遅延しきい値ではなくこちらの条件)。`HLSMemoryStoreModel.getAheadSegmentNum()` がクライアントの取得済み seq からの先行量を返し、`RecordedStreamBaseModel` が 150 セグメント (`MAX_AHEAD_SEGMENT_NUM`) を超えたらエンコーダの標準出力の読み出しを止める。ブラウザが消費して先行量が 30 セグメント (`RESUME_AHEAD_SEGMENT_NUM`) まで減れば再開する。減らなくても、その時点の超過量に比例して計算した停止時間 (`pauseTime`。上限 `MAX_PACE_INTERVAL` = 5 秒) が経過すれば必ず再開する。パイプが詰まってエンコーダ自身が書き込みでブロックするため、追いつけば読み出しを再開するだけで戻る。先行分はシークに即応できる範囲でもあるので短くしすぎないこと。
- **ただし完全に止めてはいけない (デッドロックになる)**。エンコードを止めるとプレイリストの更新も止まるが、LL-HLS のプレイヤー (特に iOS Safari のネイティブ HLS) は**ブロッキングプレイリスト要求 (`?_HLS_msn=<次の seq>`) の応答が変化してから次のセグメントを取得する**ため、更新が止まると新しいセグメントを取りに来なくなる。先行量の基準である `lastServedSeq` はクライアントが取得した最新 seq なので、取りに来なければ先行量も減らず、エンコードは永久に再開しない (画面は再生が止まったまま、サーバー側は `keep` が届き続けるので何のエラーも出ない)。そのため抑制中は先行量を定期確認し、30 セグメントまで減った時点で再開する。減らない場合も `pauseTime` の経過で必ず再開し、更新停止によるデッドロックを防ぐ。**再開判定のループ上限は固定の `MAX_PACE_INTERVAL` ではなく、その時点で計算した `pauseTime` を使う**。固定値にすると、超過量がわずかで `pauseTime` が短く計算された場合でも常に上限の 5 秒まで停止が引き延ばされてしまう (先行量は視聴の実時間経過でしか減らないため、短い `pauseTime` 内では `RESUME_AHEAD_SEGMENT_NUM` まで下がりきらず、ループが際限なく延長され続けていた)。**一定時間ごとの粗い ON/OFF (例: 1 秒止めて再開) にしてはいけない** — 停止中もエンコーダはパイプバッファへ書き込み続け、再開時に一気に流れ込むため、配信が「バーストと空白の繰り返し」になり再生がとびとびになる。
- **PMT は 1 TS パケットに収まるとは限らない**。`AribSubtitleTimedMetadataTransform` は PMT に metadata の記述子と ES を書き足すため、元の PMT が大きい放送局 (NHK 等) では 184 byte を超えて分割される。`AribId3Extractor` は PSI セクションを `section_length` まで組み立ててから解釈する。ここを先頭パケットだけで済ませると **metadata の PID を検出できず字幕が 1 つも出ない**。
- **ID3 の PES は `PES_packet_length` で確定させる**。次の PES 到着を待つ実装にすると、字幕の間隔 (数秒〜数十秒) だけ表示が遅れて実質出ないのと同じになる。
- **PES ヘッダの 33bit PTS はビット演算で組み立てられない** (JavaScript のビット演算は 32bit に丸められる)。`AribId3Extractor.parsePes()` は各フィールドを重み `2^30 / 2^22 / 2^15 / 2^7 / 2^0` で足し合わせて復元する。ここを間違えると字幕の表示タイミングだけがずれる (映像・音声は ffmpeg 側が扱うため気づきにくい)。テストは `test/ut/arib-id3-extractor.test.js`。
- `Fmp4Packager` の emsg box は `scheme_id_uri` に `https://aomedia.org/emsg/ID3` を使う。この文字列自体に `emsg` が含まれるため、**バイト列を文字列検索して emsg の数を数えてはいけない** (box を辿って数えること)。
- **emsg box は必ず version 1 で出力する**。hls.js の `parseEmsg()` は version 0 のとき `version + flags` の 4 byte を読み飛ばさずに `scheme_id_uri` の読み取りを始めるため、先頭が必ず `0x00` になる version 0 の emsg は `scheme_id_uri` が空と解釈され、ID3 スキーム判定 (`/\/emsg[-/]ID3/i`) を通らない。結果として `FRAG_PARSING_METADATA` が 1 度も発火せず、**セグメントに emsg を正しく載せていても字幕が一切表示されない**。version 1 のパスのみ 4 byte を読み飛ばす実装になっている (hls.js 1.6.16 で確認)。
- version 1 の emsg は相対時刻 (`presentation_time_delta`) ではなく**メディアタイムライン上の絶対時刻 (`presentation_time`, 64bit)** を持つ。`Fmp4Packager` はセグメント先頭パートの `tfdt` (baseMediaDecodeTime) を基準に、ID3 の PTS (90kHz) の差分をトラックの timescale へ換算して載せる。ID3 の PTS はエンコード前の TS のものでメディアタイムラインとは基準が異なるため、絶対値をそのまま入れてはいけない。

### エンコードオプションのチューニング / HEVC / tsreadex

- H.264 は `-maxrate` + `-bufsize`（ビットレートの 2 倍）で VBV 制限をかけ、ライブ配信でのビットレートスパイクによるバッファリングを抑制。`-profile:v high` + `-level` 指定で圧縮効率を改善（1080p: 5000k / 720p: 3000k / 480p: 1500k）。
- HEVC (libx265) の例をコメントで同梱。`-tag:v hvc1` は Safari / iOS 再生に必須。`-x265-params scenecut=0:repeat-headers=1` で固定 GOP とセグメント単位のデコード開始を保証。ビットレートは H.264 の約半分。
- `cmd` に `|` を含む場合はシェル経由（Windows: cmd.exe / その他: /bin/sh）で実行されるため、`%TSREADEX% ... - | %FFMPEG% ...` のような tsreadex 前処理パイプラインが使える。`%TSREADEX%` は config の `tsreadex`（省略時は PATH 上の `tsreadex`）に置換される。
- シェル実行時の停止はシェルプロセスへの kill → パイプ閉じにより下流プロセスも連鎖終了する。

## 全配信方式での画質切替 (DPlayer quality メニュー)

M2TS-LL のみだった画質切替を、**ライブ HLS・録画 HLS・録画ストリーミング (mp4 / webm)** にも拡張した。
DPlayer 標準の設定メニュー (歯車 → 画質) から `config.yml` の視聴設定 (mode) を切り替える。

### 対応状況

| 再生方式                          | コンポーネント                  | 参照する config                           | 切替方式                                                                 |
| --------------------------------- | ------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------ |
| ライブ M2TS-LL                    | `LiveMpegTsVideo.vue`           | `stream.live.ts.m2tsll`                   | URL に `?mode=` を含むだけなので DPlayer 標準の切替                      |
| ライブ HLS                        | `LiveHLSVideo.vue`              | `stream.live.ts.hls`                      | ストリームセッションを停止 → 新 mode で再作成 → 新しい m3u8 へ差し替え   |
| 録画 HLS                          | `RecordedHLSStreamingVideo.vue` | `stream.recorded.{ts,encoded}.hls`        | 現在の再生位置でセッションを作り直し、先頭 (= 切替前の再生位置) から再生 |
| 録画 M2TS-LL                     | `RecordedStreamingVideo.vue`    | `stream.recorded.{ts,encoded}.m2tsll`    | `?mode=` / `?ss=` / `?audioTrack=` を付け直した MPEG-TS URL へ差し替え  |
| 録画 mp4 / webm                   | `RecordedStreamingVideo.vue`    | `stream.recorded.{ts,encoded}.{mp4,webm}` | `?mode=` と `?ss=` (現在の再生位置) を付け直した URL へ差し替え          |
| ライブ m2ts / mp4 / webm 直接再生 | `NormalVideo.vue`               | —                                         | 非対応 (既知の制限を参照)                                                |

- 録画側は `videoFile.type` (`ts` / `encoded`) で参照する設定を切り替える。判定は `IRecordedStreamingVideoState.getVideoFileType()` (取得済みの `RecordedItem.videoFiles` から解決)。
- 設定一覧の取得は `client/src/util/StreamQualityUtil.ts` に集約 (`getLiveModeNames()` / `getRecordedModeNames()` / `createQualityList()`)。Safari 用に設定を間引く `ServerConfigModel` の結果をそのまま使うため、再生できない設定は画質リストにも出ない。
- 視聴設定が 1 件も無い (config 未設定) 場合は従来どおり `video.url` 単体で生成し、画質メニューは表示されない。

### 非同期切替の仕組み (`BaseVideo.setupQualitySwitch()`)

DPlayer の `switchQuality()` は「quality リストに事前登録された URL へ即座に差し替える」前提だが、HLS 配信は
サーバー側でストリームセッションを作り直すまで m3u8 の URL (`stream{streamId}.m3u8`) が決まらない。
そのため `BaseVideo` で `dp.switchQuality` をラップし、以下の順で処理する。

1. 多重実行を防ぐフラグを立て、「画質を … に切り替えています…」を DPlayer の notice で表示
2. `resolveUrl(mode)` で URL を解決 (HLS はここで stop → start → 有効化待ち)
3. `options.video.quality[mode].url` を書き換えてから DPlayer 本来の `switchQuality()` を呼ぶ
4. 失敗時は notice でエラー表示のみ (再生中の映像はそのまま継続)

画質切替完了処理は DPlayer の実装上、速度項目 `.dplayer-setting-speed-current` と音声項目
`.dplayer-setting-audio-current` が必ず1つあり、それぞれ `dataset.speed` / `dataset.audio` を持つ前提で動く。
`DPlayerEnhancer` は独自音声項目へ `dataset.audioTrack` (EPGStationの指定子) と
`dataset.audio` (`primary` / `secondary`) を設定し、選択不一致時は先頭項目を選ぶ。音声項目が1件以下で
DPlayer標準項目を残す場合も、選択中クラスを1つだけ維持する。EPGStation独自の `onSelect` と、DPlayerの
画質切替後の標準音声復元は別経路であり、後者へ必要な値を提供するだけなので二重の音声切替は行わない。
`quality_end` では音声項目を再同期するため、切替に伴うパネル再構築後も選択表示を失わない。

ストリーミング再生では最終描画に DPlayer 標準の `timeupdate` 値を使わず、時刻表示とシークバーを
`VirtualTimeline` が描く。DPlayer は画質切替の `initVideo()` ごとに匿名の標準 `timeupdate`
listener を追加するため、`VirtualTimeline` は `initVideo()` 完了後に自身の listener を一度外して
再接続する。これにより標準描画より常に後で描画し、同じ DPlayer 内の旧標準 listener が残っていても
ストリーム先頭基準の値が絶対位置を上書きしない。`VirtualTimelineListenerController` が接続状態と
1 個制約を管理し、DPlayer 破棄時に解除する。録画 HLS / 録画 M2TS-LL・MP4・WebM / ライブの
画質切替、シーク、レジュームで共通に適用する。

同じ切替でvideo要素が作り直される間、aribb24.js のrendererへ幅または高さ0のvideoからID3/Cueを渡さない。
`BaseVideo` が新rendererの `pushID3v2Data` / `pushID3v2Cue` / `refresh` をガードする。
M2TS-LLでは旧 `mediaBackendDestroy` callback を退避して DPlayer の initMSE 内破棄を抑止し、旧mpegts.jsと旧aribb24 rendererを新videoのcanplayまで保持する。回収時だけ旧plugin参照を復元してDPlayer callbackを1回実行する。
HLSではDPlayer標準のrenderer破棄に同じ入力ガードを加える。これで字幕描画のcanvasサイズ0例外を防ぐ。

`resetCurrentTime: true` を指定した場合 (録画系) は、DPlayer が行う「切替前の再生位置への seek」を抑止し、
新しいストリームの先頭から再生させる (ストリーム自体を再生位置から作り直しているため)。

### M2TS-LL 再接続後のバッファ先頭復帰 (補助処理)

録画 M2TS-LL はシーク・レジューム・画質切替・音声再接続で MPEG-TS ストリームを作り直す。
`ss` から始まる新ストリームの先頭 PTS が 0 ではない場合、video の `currentTime=0` が
`buffered.start(0)` より手前に残り、`paused=false` でも再生が進まないことがある。これは
`buffered` が既に存在する再生成後のタイムラインずれだけを扱う補助処理である。
mpegts.js の `StartupStallJumper` は初回起動時に一度だけ使われるため、フォーク側の
`BaseVideo.setupMpegtsPlaybackRecovery()` が `initVideo()` の再生成後へ監視を追加する。

- `readyState >= 2`、`currentTime` が 1 秒以上進んでいない、`currentTime < buffered.start(0) - 0.05`、
  `buffered` が有効、の全条件を満たすときだけ `buffered.start(0)` へ寄せる
- `currentTime` が 0.05 秒超進んだら無進行時計をリセットする。正常再生中の巻き戻しを防ぐ
- `buffered=[]` の初期化停止や、1回のシークで複数ストリームを要求する競合はこの監視では直さない
- 録画シークは `VideoContainer.applyResumePosition()` の非同期レジュームと `VirtualTimeline.onDragEnd()` の手動シークが同じ `setCurrentTime()` へ到達する。手動シーク開始時にレジューム世代を無効化し、`RecordedStreamingVideo.createVideoSrc()` と録画 HLS API の `ss` を `normalizeStreamPlayPosition()` で整数秒へ統一する
- 初回生成は `StartupStallJumper` に任せ、mpegts.js 本体と SHA 固定は変更しない
- 復帰時は `[EPGStation][playback-recovery]` の `console.debug` を出す
- 録画の初回再生バッファゲート (`INITIAL_PLAYBACK_BUFFER_SEC = 8`) は初回 `play()` 開始までだけ有効で、
  `initVideo()` の再生成後には再び有効化しない。ライブ M2TS-LL も同じ復帰監視を画質・音声再接続へ適用する

### 録画 TS の byte seek

録画 TS を入力にする M2TS-LL / mp4 / webm は、ffmpeg の入力へ `pipe:0` で渡すため、
`RecordedStreamBaseModel` が再生位置から開始 byte を計算してファイル reader を作る。
計算値は `bitRate * playPosition / 8` を基準に、0 未満とファイル長超過をクランプし、
188 byte の TS パケット境界へ切り下げる。各ストリーム要求は provider から新しい
`RecordedStreamBaseModel` を得て、新しい reader をこの絶対位置から作る。前回の再生位置や
reader の offset は次の要求へ持ち越さない。

info ログには `estimatedOffset` (境界調整前)、`readStart` (reader が実際に指定する開始位置)、
`fileSize`、`videoFileId`、`playPosition` を出す。ログ例:

```
create recorded file stream: /recordings/example.ts (videoFileId: 31024, playPosition: 91s, estimatedOffset: 123456789, readStart: 123456780, fileSize: 987654321)
```

encoded の mp4 / webm はファイルを直接入力する方式で、従来どおり `-ss %SS% -i %INPUT%` を使う。
この経路は TS byte seek と reader を共有しないため、録画 TS のパケット境界補正の対象外。

### 注意点

- ストリームの有効化待ちには上限を設けている (ライブ 30 秒 / 録画 60 秒)。タイムアウト時は例外となり画質切替が失敗扱いになる (再生は継続)。
- 切替中は旧 video 要素が残るため、停止済みストリームへのセグメント要求で 404 が数回発生する (DPlayer が新しい video の `canplay` で旧要素を破棄するまでの間)。
- `BaseVideo` は画質切替ごとに `console.debug('[EPGStation][quality-switch]', phase, data)` を出す。`start` / `url-resolved` / `player-switch-requested` / `playback-ready` / `failed` で、旧 video の `connected`・`visible`・サイズ・`readyState`・再生位置と経過時間を確認できる。
- 字幕 (aribb24) と実況弾幕は DPlayer 側の `initVideo()` で再初期化されるため、切替後も表示設定が引き継がれる。

## 新4K8K衛星放送 (BS4K / CS4K) の配信

新4K8K衛星放送は MMT/TLV を dantto4k 等で MPEG-2 TS へ変換して受け取る (`doc/changelog-fork.md` 参照)。
配信経路そのものは従来の TS と同じだが、**映像が HEVC (H.265)・音声が MPEG-4 AAC** になる点が違う。

- **エンコードして配信する場合**: `encodePresets` の `qualities` に `2160p` を指定すると 4K のプリセットが生成される
  (映像 15000kbps / 音声 256kbps)。ビットレートは HEVC 前提なので `codecs: [hevc]` と併用する。
  H.264 を選んだ場合は 4K 用に `-level 5.2` が指定される
- **無変換 (mpegts / -c:v copy) で配信する場合**: 再生側の HEVC 対応に依存する
    - Safari は HLS + HEVC (`hvc1`) をネイティブ再生できる
    - Chrome / Firefox で mpegts.js の低遅延ライブを使う場合は HEVC 対応版が必要。確実に再生したいなら
      H.264 へエンコードするプリセットを使う
- 字幕は dantto4k が MMT の字幕を ARIB B24 の TS 字幕へ変換するため、in-memory HLS の `emsg` 経路
  (version 1 必須) を含め従来どおり動く
# ストリーミング実装メモ

## Phase 15: カスタムプリセット

設定画面の「カスタムプリセット」は既定で折り畳み、通常利用者向けの「再生」設定と分離している。Built-in の複製、基本項目、詳細項目、Raw Command を編集できる。保存は config.yml へ書き戻さず、`app_setting` の `config.stream.profiles` オーバーレイへ行う。

カスタムプロファイルは既存の `stream.profiles` に追加され、用途に応じて live / recorded.ts / recorded.encoded へ登録される。Raw Command は `StreamProfile.cmd` として保存され、`StreamProfileManageModel` の既存仕様により自動生成コマンドより優先される。既存の手書き cmd、Legacy 形式、録画後エンコード設定は変更しない。

## Playback API (Phase 7)

`GET /api/streams/live/{channelId}/playback-options` と `GET /api/videos/{videoFileId}/playback-options` は、入力映像と端末能力から利用可能なプロファイル、推奨プロファイル、再生方式、フォールバック列 (`recommended.fallbackChain`) を返す。端末能力は query (`hevc` / `hevcMain10` / `h264` / `hdr` / `hlg` / `network`) で渡す。自動選択時の列は、現在値より低負荷な全候補を解像度、品質区分、映像ビットレートの順に並べる。順序を保証できない旧 API 応答では、高品質側へ切り替わるのを防ぐため自動フォールバックを行わない。

`PlaybackPolicyResolver` は再エンコード不要な入力では `video-copy` / `direct-play` を優先する。HDR 非対応端末では SDR プロファイルへ自動選択し、`profiles` には実際に利用可能な候補だけを含める。

既存の `config.yml` の `stream.profiles.*` / 旧形式 `stream.live.*`・`stream.recorded.*` は、Built-in プリセットを導入してもユーザー定義を優先する。設定だけの環境では従来の mode 順と cmd を維持し、`encodePresets` 未設定時に新しい自動生成を強制しない。

## Command Builder (Phase 5)

`LiveCommandBuilder` / `RecordedCommandBuilder` は `SourceCapabilities`、`StreamPreset.output`、利用可能エンコーダ能力から配信 cmd を生成する。既存 `config.yml` の手書き `stream:` cmd と `StreamProfileManageModel` の生成経路は別系統として維持するが、cmd 省略時の H.264 出力は10bit入力を8bitへ明示変換する。

- デインターレースは搬送形式ではなく `source.scan` だけで決める。progressive は無指定、interlaced は field order (不明時 tff) と 30p/60p に従う
- source fps は解析値を rigaya の `--fps` へ渡す。未知値の 29.97 fallback は legacy-broadcast だけで、BS4K へ適用しない
- 10bit を維持する経路は Main10 / `--output-depth 10` または `yuv420p10le` を使う。H.264 (8bit) 出力へ変換する経路だけ `-pix_fmt yuv420p` (QSV/VAAPI は `format=nv12`) を明示し、対応しないエンコーダへは黙って切り替えず失敗する
- live は低遅延、recorded は品質寄り。ただし LL-HLS のため GOP は短く保つ
- エンコーダ能力の選択結果は 60 秒 TTL でキャッシュする

設計上、コンテナ / Transport と映像特性を混同しない。MPEG-TS でも BS4K 変換後は progressive として扱う。録画ファイルの fps を 29.97 に固定せず、HEVC Main10/HDR preserve は10bitを維持する。一方、H.264 / HEVC Main8 へ再エンコードする配信は `yuv420p` へ落とす。BT.2020 SDR と HLG は解像度縮小の後で `colorspace` により BT.709 へ変換する。PQ は zscale / tonemap が揃う場合だけ tone-map し、未搭載時は BT.2020 SDR 互換色域変換を使う。

## 色域・HDR / SDR 変換

8bit SDR への色変換は primaries と最初にデコードした frame の transfer で決める。ffprobe frame 値が無い場合は stream 値へ戻す。BT.2020 原色の SDR は実際の SDR transfer を指定して `colorspace=all=bt709:iall=bt2020:itrc=...:fast=0:format=yuv420p` を適用する。HLG (`arib-std-b67`) は BT.2020 SDR (`bt2020-10`) とみなして同じ変換を行い、tone-map はしない。4K放送の HLG は SDR 互換表示を想定した方式で、hable を誤適用したときの暗化・色温度変化も避けられる。PQ (`smpte2084`) は `zscale` と `tonemap` が両方ある場合、`zscale=t=linear:npl=100` → `tonemap=hable:desat=0` → BT.709 変換 → `format=yuv420p` の順で処理する。どちらかが無い場合は HLG と同じ BT.2020 SDR 互換経路を使い warning を出す。解像度 `scale` は色変換より前に置き、出力メタデータは BT.709 にする。rigaya 系は検証済み色変換オプションがないため色変換せず、info ログに残す。

10bit 出力と `preserve` は画素値を変換しない。BT.709 primaries の SDR 入力には色変換しない。映像補正は `VideoCorrectionUtil` の純粋関数で決め、`auto` は解析に頼らず追加補正しない。ライブで輝度解析は行わない。

## データ放送の録画再生時刻

BML 表示で DPlayer の video / canvas 要素を移動するときは各要素の移動前 `style` 属性を保存し、`invisible` 切替と破棄の両方で復元する。プレイヤー破棄開始時は旧 ARIB 字幕・文字スーパー renderer を `hide()` し、画質切替で保持された旧 renderer も旧個体だけ停止する。

録画用のデータ放送 WebSocket は録画 TS を `decodeTS` へ先読みするため、WebSocket から届く `currentTime` は視聴者の再生位置ではない。録画再生では、メタデータ API の `startAt` (録画ファイル先頭の放送時刻) に DPlayer の動画全体の再生位置を加算し、BMLBrowser の `currentTime` をクライアントから 250 ms 間隔で更新する。timeupdate、play、pause、seeking、seeked でも即時更新する。ライブは TS の TDT/TOT を従来どおり使う。

停止中も更新を続けるのは、BMLBrowser が最後の currentTime と受信した PCR の差を補間するため。録画 TS の先読みで PCR が進んでも、再生位置の時刻を再注入して時計が実時間やエンコード位置へ進まないようにする。

## 録画実況のシーク同期

録画実況の表示時刻は、常に `videoFile.startAt + VirtualTimeline の絶対再生位置` で決める。時刻変換とコメント index の二分探索は `src/util/RecordedJikkyoSync.ts` に集約し、`JikkyoKakologClient` はこの経路だけを使う。過去ログは録画全体を取得したクライアントが DPlayer の再生成をまたいで保持するため、HLS のシーク・画質切替で再取得しない。

シーク開始時に録画実況の `danmaku.clear()` を呼び、シーク確定時に確定した絶対再生位置で index を貼り替えて同期する。確定通知は、通常シークの `setCurrentTime()`、録画 M2TS-LL / HLS のストリーム再生成完了、画質切替後の `canplay` から送る。再生成中の `dummyPlayPosition` は `null` として `tick()` / `sync()` から除外するため、ダミー位置への誤った貼り替えを防ぐ。一時停止中でも確定通知で1回同期する。

録画過去ログはライブ用の遅延補正を使わない。Web のライブ実況と録画過去ログは `CommentScheduler` の有界キューを通し、100 ms ごとに映像の再生状態を確認して DPlayer に描画する。ライブは放送時刻・再生バッファ・手動オフセットから表示予定時刻を決める。停止・待機・映像時刻の停滞中は描画を保留し、再開時に滞留したコメントを一斉描画しない。シークや手動オフセット変更では保留を破棄する。キューの既定上限は 300 件で、表示予定から 4 秒を超えたコメントは破棄する。ミュート判定はライブ実況の共通関数を使う。ネイティブ再生の描画経路は変更していない。

## Phase 8/9 クライアント画質 UI

再生画質の表示は `PlaybackQualityList` / `PlaybackQualityItem` に集約した (旧 `PlaybackQualitySheet` は 2026-09-03 に削除。画質選択は配信選択ダイアログの中でインライン展開する方式へ一本化した)。画質リストは配信選択ダイアログと DPlayer の設定メニューの両方から共通のプロファイル一覧を参照する。`menu-card` と `menu-card-body`、safe area、`70svh` 上限、44px 行高を適用する。

`ClientCapabilityUtil` は MediaCapabilities の `decodingInfo()` を優先し、`canPlayType()` を補助に使う。HEVC Main10 は `hvc1.2.4.L153.B0`、HDR は `dynamic-range: high` で判定し、結果を localStorage に TTL 付きで保存する。回線状態はキャッシュせず、再生選択肢の取得ごとに Network Information API を読む。Save-Data または 3G 以下は `slow`、セルラーでも 4G・10Mbps 以上・RTT 200ms 以下なら `fast`、API 非対応なら `unknown` とする。回線情報は初期推奨の加減点にだけ使い、再生中の回線変化だけでは画質を変えない。**表示ラベルは `client/src/util/PlaybackLabelUtil.ts` の 1 か所で決める** (`getPlaybackLabel()` / `getPlaybackShortLabel()`)。**表示ラベルの引き当てキーは `PlaybackProfile.role`** (`auto` / `original` / `2160p-high` / `1080p-high` / `1080p` / `720p` / `data-saver`)。`profile.id` は `live-m2tsll-1080p-avc` のような実プリセット id なので、id で辞書を引くと `auto` 以外は必ず外れる (実際に一言説明とバッジが出ていなかった)。`role` はサーバが `PlaybackApiModel.builtinRole()` で決めて API に載せる。 **「おまかせ」プリセットを返すのはライブだけ**で、録画の配信では `profiles` に `auto` が入らない。`PlaybackOptionsState.getInitialPresetId()` は `auto` が無ければ `recommended.resolvedId` を初期選択にする (`auto` のままだと、一覧のどれも選択されていないのにボタンだけ「おまかせ」と出る)。 通常表示は「今回の選択」「何が嬉しいか」の一言 (summary) までとし、HEVC / Main10 / エンコーダ名やサーバ mode 番号などの技術的な詳細は `showDetail` (「詳しく表示」トグル、`IPlaybackOptionsState.preference.showQualityDetail` に永続化) が ON のときだけ出す。バッジ (`おすすめ` / `4K` / `HDR` / `変換なし` / `通信量小` / `カスタム`) の判定にはプリセット情報だけでなく `SourceCapabilities` (HDR 判定) も要るため、呼び出し側は `source` を渡す必要がある。

`PlaybackOptionsState` は Phase 7 の Playback API を端末能力付きで呼び、画質選択と設定を端末単位の localStorage へ保存する。Playback API の各 profile は preset id と container 別の既存 mode を持ち、VideoContainer は全候補と現在の container を BaseVideo へ渡す。BaseVideo は `modes[<container>]` が存在する方式×画質だけで DPlayer quality を作り、`PlaybackLabelUtil` の方式ラベルと画質ラベルを結合して表示する。サーバーへ渡す mode は従来どおり config の添字であり、旧 config のみの環境では `StreamQualityUtil` の quality へフォールバックする。方式切替は `VideoContainer` が対象の Live / Recorded コンポーネントを再生成し、録画の再生位置を `playPosition` で渡す。

画質切替前に BaseVideo が音量、muted、再生速度、字幕、Fullscreen、PiP を退避し、新しい video 要素の loadedmetadata / canplay 後に個別復元する。復元失敗は再生を止めない。

自動画質のプレイヤー起動エラーは VideoContainer が `recommended.fallbackChain` の全段を順に再試行する。再生エラーまたは切替 URL の生成失敗時だけ低負荷方向へ切り替える。停滞時は Resource Timing の実効帯域が揃えば複数段を飛ばし、揃わなければ1段ずつ進める。fallback 後のクールダウンは25秒とし、それでも停滞すればさらに低い段へ進む。`waiting` や回線状態の変化だけでは切り替えない。自動昇格は行わず、ユーザーが画質を手動選択した後は自動フォールバックを停止する。fallback 通知は warning snackbar を1回だけ表示し、「詳細」で直近のプレイヤーエラーを表示する。

## ライブ上流 TS の品質監視器

`LiveTsHealthMonitor` は入力 TS をそのまま通し、別途パケット境界に揃えて対象サービスの PAT / PMT、映像・音声 PID、CC、TEI、スクランブル、PCR とデータ到着を監視する。`getSnapshot()` で集計を取得でき、状態変化時に `issue` / `resolved` イベントを出す。選局直後の CC、短時間のスクランブル、短いデータ停止による誤検出を抑える。

監視器をライブ上流 TS の配信経路に接続し、状態変化を再生セッションの診断へ送る。配信開始 API は任意の UUID v4 `playbackSessionId` を受け取り、省略時は採番する。応答ヘッダ `X-Playback-Session-Id` と HLS の JSON で ID を返す。セッションの世代・状態と最新 50 件の診断は `GET /api/playback/sessions/{playbackSessionId}` で取得でき、クライアント統計は `POST /api/playback/sessions/{playbackSessionId}/client-health` へ送る。認証有効時は所有者に限定し、匿名接続の診断は公開しない。

ライブ診断のバックエンドは配信世代ごとに lease の実際の接続先を使う。今回の open で優先候補が失敗して別候補へ移った場合は前回の選択に関係なく切替を通知する。共有上流へ後から加わる視聴には切替通知を重複させない。

視聴画面は UUID を保持し、診断イベントを受け取る。再接続時はセッション情報を再取得し、古い世代を現在の警告に反映しない。8 秒の待機またはエラーで診断を表示し、詳細統計は開いている間だけ更新する。固まりと復旧の報告は 10 秒に 1 回まで。通常の Web 映像では実況接続状態とコメント統計を取得する接続が未実装。

ライブ Web 再生では、現在世代の上流終了・エンコーダ終了、mpegts.js の配信終了・ネットワークエラー、hls.js の致命的エラー、または 5 秒間のバッファ枯渇から同一画質・方式で再接続する。再試行はジッター付き指数間隔で最大 15 秒まで延ばして継続し、オンライン復帰や画面の再表示時には即時試行する。再接続中は診断欄に回数を表示し、新しい映像フレームの進行で表示を消す。HLS は開始 API から新しい streamId を取得する。上流の正常 EOF も `STREAM_STOPPED` の `upstream-end` として記録し、障害を伴わない候補順の変更は上流障害として通知しない。

ライブ共有上流は、新しい取得要求の時点で最終データ受信から 5 秒以上経過していれば停止中と判定する。初回データ前は作成時刻を使い、既存の枝と上流を閉じて新規に開く。これとは別に監視タイマーが 1 秒ごとに確認し、10 秒データが来ない上流は視聴中でも閉じて配信枝を終了させる (タイマー自体が遅れた回は判定しない)。

開始失敗時の再試行間隔は 0.5 / 1 / 2 / 4 / 8 / 15 秒を基準にジッターを加える。応答待ちの切替は HLS 20 秒・M2TS-LL 12 秒で再生成し (正常な開始を打ち切らない長さ。失敗は通知で先に分かる)、準備中に届く切替前の配信のエラーでは試行を取り消さない。`SOURCE_STALLED` が 2.5 秒以内に解消しない場合も再接続する。音量・ミュート・字幕を復元する。HLS の開始要求は世代で無効化し、遅れて返った streamId を停止する。再接続中は診断表示を閉じても表示を維持し、フレーム進行まで成功扱いにしない。

配信の延長 (keep) は `client/src/util/HlsKeepAlive.ts` を共通で使う。10 秒間隔、期限 2 秒、未完了の要求は重ねない。通信の失敗は 1 秒間隔で最大 20 回再送してから通常間隔へ戻し、404 は配信の消失として扱う (サーバーの失効は 15 秒)。サーバー側は開始の順番待ちと開始処理を各 60 秒で打ち切り、配信 ID を同じプロセス内で再利用しない。音声を再接続で切り替えるライブ HLS は、新しい配信の準備ができてから旧配信を止める。

### ライブのバッファプロファイル

再生設定で端末ごとに低遅延・バランス・安定性・自動を選べる。hls.js は `liveSyncDuration` / `liveMaxLatencyDuration` を秒指定し、Count 系と混在させない。

| 設定 | 目標遅延 | 最大遅延（超えると追従） |
| --- | --- | --- |
| 低遅延 | 1 秒 | 4 秒 |
| バランス | 1.8 秒 | 6 秒 |
| 自動・第 2 段階 | 3 秒 | 9 秒 |
| 安定性 / 自動・第 3 段階 | 6 秒 | 10 秒 |

各目標は LL-HLS の `PART-HOLD-BACK` を下限とし、プレイリスト更新時に実測値へ合わせる（GOP が長ければ目標より遅延が増える）。最大遅延は同期距離＋1秒以上を維持する。自動はバランスから開始し、初回 playing 後の waiting で 1 段進む。停滞なしの再生が 10 分続くごとに 1 段戻る。hls.js の公開 `targetLatency` setter と最大遅延を既存プレイヤーへ適用し、ストリームを再生成しない。指定は追従点と許容幅であり、正常再生中に強制巻き戻しや一時停止でバッファを作るものではない。停滞で生じた余裕を保持し、次回のロード・追従にも適用する。`liveSyncOnStallIncrease: 0` で hls.js 自身の停滞加算との二重調整を防ぐ。

ディスク巻き戻しは `lowLatencyMode: false` と最大遅延 1806 秒で 30 分窓の巻き戻しを維持する。自動生成の 3 秒セグメントでは従来の Count 指定を秒換算し、同期距離は低遅延 6 秒・バランス 9 秒・安定性 30 秒、自動 9 → 18 → 30 秒を維持する。手書き cmd はプレイリストの実 TARGETDURATION に応じて同じ倍率で再計算し、最大遅延も従来の 602 倍を維持する。M2TS-LL の既存設定と全プロファイル共通の 64 KiB stash は維持し、自動変更は次のプレイヤー生成時に適用する。Safari のネイティブ HLS と Android Media3 / iOS AVPlayer はこのライブラリ設定の対象外であり、共通プレイリストの時間窓・セグメント長・PART-HOLD-BACK を使い、独自の固定バッファ値は追加しない。秒数は公開済みメディアの端を基準とする目標であり、放送から画面までの遅延保証ではない。

枯渇によるライブ再接続は連続 5 秒の無進行を確認する。過去 30 秒の正常再生を枯渇時間へ含めず、進行・バッファ回復・一時停止で連続時間をリセットする。起動時の停滞検出猶予 12 秒と、配信終了・致命的エラーの既存復旧経路は維持する。

mpegts.js の安定性設定は追従を始める閾値と追従後の残量を広げるもので、指定した秒数のバッファを積極的に蓄積する保証はない。一時停止や再生可能なデータが不足している時間は、自動調整の回復時間に数えない。

## アプリ内ネイティブプレイヤーの操作バー

録画のシークバーを下段の操作の上に置く。マウス操作では再生・音量・時刻を左に、再読み込み・キャプチャ・設定・PiP・拡大表示を右に置く。タッチ端末では再生と録画の±10秒操作を映像中央に出す。録画のシークは従来の論理時間軸とOSごとの再生経路を使う。

設定から画質、複数トラックの音声、録画の速度とループ、実況表示、詳細統計を操作できる。速度の選択肢はDPlayerと共通。音量はOSのメディア音量と独立し、AVPlayerまたはMedia3の音量を変更する。PiPは端末が対応する場合に表示する。拡大表示はWebView内で行い、映像レイヤーの表示矩形を追従させる。ARIB字幕、AirPlay選択、データ放送はネイティブ経路の操作バーでは扱わない。

DPlayer と同じキー操作 (矢印キーのシーク・Ctrl の音量・`,` `.` のコマ送り・`[` `]` のチャプター・`+` `-` の速度・`F` `E` `D` `i` `Shift+C`) を `NativeHotkeyUtil` で判定し、`NativeVideo` が実行する。映像領域のクリックは再生・一時停止 (マウスのみ)。CM 自動スキップは `NativeCmAutoSkipUtil` が CM 区間の末尾へ飛ばす (同じ区間は一度だけ)。

映像の矩形は placeholder の位置を `NativeRectTracker` が追う。位置だけが動く変化 (祖先の移動・transition) は ResizeObserver で拾えないため、250ms ごとに測って前回送った値と違うときだけ送る。読み込みの直前には `resend()` で必ず送る (古い矩形のまま再生を始めると映像が本来の位置に出ず、placeholder の背景の黒が見える)。

## DLNA 外部録画の再生入口

視聴ルートで再生可否とリソースを決める。録画一覧からの遷移ではリソース番号の指定を省略でき、再生可否応答から既定を選ぶ。明示された番号は候補に含まれることを確認する。ストリームの開始前に確認目的の GET を行わず、認可済みの再生要求でストリームを開始する。

Web は機器が MPEG-TS と明示した場合に mpegts.js の経路を使う。Android アプリは設定でネイティブプレイヤーが有効なら認証ゲートウェイ配下の再生パスを使う。iOS の外部録画は Web 経路で扱う。機器の広告値、ブラウザでのメディア再生、実機の映像・音声はそれぞれ検証する。

## 宅内テレビへの提供

専用の UPnP MediaServer に非暗号化ライブと録画を提供する。ディレクトリ参照はチューナーを消費せず、ライブ再生の GET でのみ受信する。録画には Range、ライブには連続 TS を用いる。設定・テレビでの辿り方は [設定マニュアル](conf-manual.md#dlnamediaserver)。

## 配信のファイルと待機枠の分離

ディスク HLS の配信 ID はファイル名先頭の連続した数字列で識別する。別 ID のセグメントを初回出力の判定に含めず、終了時にも別 ID のファイルを削除しない。終了済みの配信に遅れて届いた keep は停止タイマーを再設定しない。

オフライン保存の同時実行枠は先頭の待機者へ直接渡す。HTTP が切断された要求は待ち行列から除外し、起動中の要求でもストリーム ID を得た時点で停止して枠を返す。


## ファイル応答・データ放送の終了処理

ローカルのファイル配信は HEAD で本文を開かない。GET の byte range は開始位置を検証し、終端がファイルサイズを超える場合は末尾までに丸める。読み出し中に失敗すると応答を終了して、部分データを正常な完了として扱わせない。

データ放送はソース取得を開始する前に接続枠を確保する。準備中の要求だけで上限に達した場合は新規接続を断り、稼働中の接続がある場合は最も古いものを入れ替える。接続切断後に取得した元ストリームと、デコーダ初期化・実行時の異常で使えなくなった元ストリームを破棄する。


直接配信の keep タイマーは応答ごとに持ち、finish と close の双方で解除する。起動完了前に切断された配信も、開始結果を受け取った時点で停止する。共通処理は `src/model/service/stream/util/DirectStreamKeep.ts` に置く。`src/model/service/api/` 内の JavaScript は OpenAPI のルート探索で解析されるため、ルート定義を含まない補助モジュールは探索外に置く。


Unix で配信やエンコードにシェルパイプラインを用いるときは、起動時に専用プロセスグループを作り、停止時にそのグループの終了を待つ。直接起動したコマンドは従来の子プロセス終了経路を使う。Windows の停止は直接の子プロセスが対象となる。

## 録画共有ファイル配信

管理者が発行する時限トークンによる直接ダウンロードは [録画ダウンロード共有](download-share-design.md) を参照。通常の視聴ストリームとは異なる専用経路で、キャッシュ禁止、Range、転送量制限、失効時切断を行う。任意の負荷保護上限で録画・視聴中または負荷不明時の共有帯域を抑える。複数Serviceや実ネットワークのQoS保証ではない。
