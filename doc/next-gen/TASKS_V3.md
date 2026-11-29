# 次期改修 v3 — タスク表 (指示役だけが編集)

- 基準: main `3c70cf00` (PR #48)。作業ブランチ `feature/next-gen-platform-v3`。各担当は `v3/<id>` の worktree で実装し、指示役が統合する
- 実機検証先: `https://fuku-epgs.stuayu.com` (認証無効)。設定変更・録画削除・DLNA の Move は自動実行しない
- 状態: 調査中 / 実装中 / 統合済み / 完了 / 待ち (理由) / 除外 (根拠)

## 利用者の決定 (2026-11-29)

- 19 節: 保護/拒否条件は**削除して統一**する
- DTCP 保護録画の再生は**非保護と同じ条件**で実装する (v2 の「ログイン必須」等は外す)。再生で Move / FINALIZE / COMPLETE を呼ばない (コピー回数を変えない) ことと、秘密情報をログへ出さないことは維持する

## Review 1 で判明した、仕様と現行コードの差

- `controlsVisible` 等は存在しない。DPlayer に controller 表示イベントは無く、`player.controller` の `show/hide/isShow/setAutoHide` と `dplayer-hide-controller` クラスのみ。自動非表示は 3000ms (`setAutoHide` 既定、Options で変更不可)。設定パネル表示中は `controller.disableAutoHide`
- DPlayer にカスタムボタン API は無い。右アイコンへの追加は `BaseVideo.ts` の `setDataBroadcastingControl()` (DOM 直挿入) が唯一
- `/recorded/watch` は常に `type: 'Normal'` で、ネイティブには入らない。`getVideo()` は NativeVideo では null (MediaSession / Keyboard はネイティブ時に無効)
- NativeVideo は `PlaybackPauseIntentUtil` を使っていない。`reloadSource()` が `wantsPlayback = true` にする
- ネイティブプラグインの TS API に字幕・音量・速度・音声切替は無い (ネイティブ側には setRate / selectAudioTrack / setPipEnabled がある)
- `RecordedDetail.vue` fetchData() の説明文リンク化は `'` / `"` を escape せず属性注入の余地がある (未再現)
- シリーズ: `episodeNumber == null` は全録画が 1 グループ、`broadcastId` 無しも 1 グループ。`resolveEpisodeDisplayTitle` は空白のみを除外しない。`subTitle` を表示する UI が無い。放送回が無いと局・開始時刻が null (録画側の値は取得済み)
- 品質: `assumed-normal` は source `external` のときだけで、本番から到達しない。`gapSec === null` は incomplete にならない (意図は「不明」)
- DLNA: 三値は表せない (`flag()` が bool 化)。PYD は「省略は非対応ではない」。クライアント `DlnaItemUtil.getMoveBlockReason` とサーバ `TransferPolicy` が `isMoveSupported !== true` で拒否

## 確定した契約

### シリーズ (S1 / S3)

- `SeriesEpisodeGroup` に `episodeGroupKey: string`、`SeriesEpisodeBroadcast` に `broadcastGroupKey: string` と `metadataStatus: 'confirmed' | 'recording-only'` を足す。**DB の episodeId / broadcastId にはしない**
- 話数不明: 同じ非 null `broadcastId` を共有する録画だけ同一グループ (`b:<broadcastId>`)、それ以外は録画 ID 単位 (`r:<recordedId>`)。確定話数は `e:<episodeId>`。放送回不明の録画は `r:<recordedId>` で分離する
- 放送回が無いとき局・開始時刻は録画由来の値を使い、`metadataStatus: 'recording-only'`、`airType` は `unknown` のまま
- 表示優先: 対象放送回の有効なサブタイトル → 話数共通タイトル → null (trim 後が空は null)
- 品質: 6 値の level と既存しきい値は変えない。unknown の理由は `reasons` へ (`no-drop-log` / `no-session` / `inspection-pending` / `storage-offline` / `analysis-failed` / `insufficient-evidence`)。`gapSec === null` を 0 にしない。正常終了記録は Drop なしの証明にならない

### DLNA (D1)

- 追加 (後方互換): sidecar の item DTO に `moveSupport` / `transactionMoveSupport` = `{ status: 'supported' | 'unsupported' | 'unknown', source: string | null }`。既存 boolean は残す (supported のときだけ true)。PYD の `known&True` → supported、`known&False` / `unsupported` → unsupported、`omitted` / `not_observed` / 欠落 → unknown
- resource DTO に `isMoveOnly` / `variantKind` を足す。`resourceIndex` は 1 始まりのまま。プロトコル版は 1 のまま (追加のみ)
- 旧キャッシュ (新キーなし) は unknown。Move 制限は `unsupported` のときだけ。未検証機種の Move を自動で試さない

### プレイヤー (PA / PB / PC、Wave 2 で統合)

- 表示状態の所有者は 1 つ。DPlayer は `player.controller.isShow()` と `dplayer-hide-controller` の変化、ネイティブは NativeVideo が持つ。Wave 2 で `VideoContainer` が `controlsVisible` を集約する
- 再読み込みは `requestPlayerReload()` (Wave 2) に一本化し、診断オーバーレイの再試行と操作バーのボタンが同じ関数を呼ぶ。維持する利用者意図は `PlaybackPauseIntentUtil` に寄せる
- `directPlaybackTarget: 'internal' | 'external'` (端末設定、既定 `internal`、旧設定は internal へ補正、`enabled` は書き換えない)
- ネイティブ録画のフォールバック順: 直接再生 → ネイティブ用変換 (HLS) → アプリ内 DPlayer → 理由付きエラー。外部アプリへ自動で出さない

## 状態

| ID | 担当 | 状態 |
| --- | --- | --- |
| S1 (SERIES-01/02 + API 型) | implementer | 実装中 (`v3/s1`) |
| S3 (SERIES-03 util / selector / UI) | implementer-high | 実装中 (`v3/s3`)。呼び出し側の配線は S1 統合後 |
| D1 (DLNA-01/04/05 三値・リソース属性) | implementer | 実装中 (`v3/d1`) |
| PA (PLAYER-05 ネイティブ再読み込み時の一時停止維持) | implementer | 実装中 (`v3/pa`) |
| PB (PLAYER-02 ネイティブ操作 UI 部品) | implementer-high | 実装中 (`v3/pb`)。NativeVideo.vue への配線は PA 統合後 |
| PC (PLAYER-04/06 直接再生設定・ソース判定 + innerHTML 修正) | implementer | 実装中 (`v3/pc`) |
| PLAYER-01 / 03 / 07 / 08 | - | 待ち (Wave 2。VideoContainer.vue を PC が先に触るため直列) |
| SERIES-04/05/06 (自動修復・品質バッチ・管理 UI) | - | 待ち (S1 / S3 の契約確定後) |
| DLNA-02/03 (再生 UI・サーバ経路・DTCP) | - | 待ち (D1 後。DTCP は pydtcpip の公開ストリーミング API の確認が先) |
