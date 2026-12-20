import IConfigFile from '../IConfigFile';

/**
 * config.yml の設定項目に関する単一の宣言的スキーマ定義。
 *
 * 従来はキー / 型 / ラベル / 編集可否といった情報が
 * IConfigFile の型定義・ConfigOverlay の GUI 編集可能キー一覧・
 * 画面側のフォームフィールド定義 (旧 client/src/util/ConfigFormFields.ts) の
 * 3 箇所に分散しており、追加漏れや表記ゆれの原因になっていた。
 * このファイルを唯一の定義元とし、サーバーの検証・API 応答・画面描画の
 * すべてをここから導出する。
 *
 * 実効値は次の 3 層を config.yml → DB オーバーレイの順に重ねて決まる:
 *   1. 既定値 (Configuration.DEFAULT_VALUE)
 *   2. config.yml (手編集ファイル)
 *   3. DB オーバーレイ (app_setting.config。画面からの変更はここに入る)
 *
 * GUI から編集できないキー (editable: 'ymlOnly') は、理由 (reason) を必ず添える。
 * config.yml を手編集する運用は変更しない (後方互換)。
 */

/** 画面のフォームで描画する際の入力タイプ */
export type ConfigFieldType = 'string' | 'number' | 'boolean' | 'select' | 'lines';

/**
 * スキーマ項目の中の 1 入力欄の定義。
 * 単純なスカラー項目は key と同じ 1 つの path を持つ。
 * recording / featureFlags / updateChecker / seriesLlm のようなオブジェクト項目は
 * 複数の path (例: 'recording.errorRetryCount') を持つ。
 */
export interface ConfigSchemaFieldDefinition {
    // config 内のパス ('a.b' 形式)
    path: string;
    label: string;
    type: ConfigFieldType;
    // type が 'lines' のときの要素の型
    itemType?: 'string' | 'number';
    // type が 'select' のときの選択肢
    items?: Array<{ title: string; value: string | number }>;
    hint?: string;
    // パスワード欄など、画面・API 応答でマスクすべき項目
    secret?: boolean;
}

export type ConfigEditable = 'gui' | 'ymlOnly';

/** GUI から編集できない理由コード */
export type YmlOnlyReasonCode = 'selfReference' | 'authLockout' | 'shadowedByAppSetting' | 'notYetWired';

/** 理由コードに対応する、利用者向けの日本語説明文 (API 応答・画面表示の両方で共用する) */
export const YML_ONLY_REASONS: Readonly<Record<YmlOnlyReasonCode, string>> = {
    selfReference:
        'オーバーレイ自体をこのキーの設定に従って DB から読み込むため、画面から誤った値を保存すると次回起動時に設定を読み出せず復旧できなくなります (自己参照)。config.yml を直接編集してください。',
    authLockout:
        'ログイン認証は画面に入るための手段そのものであり、画面から変更できるとロックアウトの危険があります。config.yml を直接編集してください。',
    shadowedByAppSetting: '画面 (システム設定) 側に対応する項目があり、そちらが未入力のときにのみ使われる既定値です。',
    notYetWired: '現時点では画面に対応する編集 UI が用意されていません。config.yml を直接編集してください。',
};

/**
 * 理由コードの性質による分類。
 * - safety: 恒久的な安全上の制約 (自己参照・ロックアウト等)。将来も GUI 化しない
 * - notImplemented: 単に GUI 側の実装が追いついていないだけで、将来 GUI 化しうる
 *
 * `shadowedByAppSetting` は「danger ではない」という意味で notImplemented 側に分類する。
 * 画面 (システム設定) に対応項目があり config.yml 側は未入力時のフォールバックに過ぎないため、
 * 安全上 GUI 化できないわけではなく、対応項目の入力欄をこちらにも足せば GUI 化しうる
 */
export const YML_ONLY_REASON_CATEGORY: Readonly<Record<YmlOnlyReasonCode, 'safety' | 'notImplemented'>> = {
    selfReference: 'safety',
    authLockout: 'safety',
    shadowedByAppSetting: 'notImplemented',
    notYetWired: 'notImplemented',
};

export interface ConfigSchemaEntry {
    // config.yml のトップレベルキー
    key: keyof IConfigFile;
    label: string;
    hint?: string;
    // 変更に EPGStation の再起動が必要か (起動時にしか読まれない項目)
    requiresRestart: boolean;
    // 'gui': 画面 (DB オーバーレイ) から編集可能 / 'ymlOnly': config.yml でのみ設定可能
    editable: ConfigEditable;
    // editable が 'ymlOnly' のときに必須
    reason?: YmlOnlyReasonCode;
    // editable が 'gui' のときの入力欄一覧。専用の Vue コンポーネントで編集する項目 (recorded / encode / stream 等) は空配列
    fields?: ConfigSchemaFieldDefinition[];
    // editable: 'gui' かつ fields: [] のとき、画面の汎用フォームではなく専用の Vue コンポーネントで編集することを示す。
    // これが無いのに fields: [] な 'gui' エントリは「GUI 編集可能だが対応する編集 UI が未実装」を意味し、
    // 画面のどこにも表示されない (指摘 3)。専用コンポーネントを持つ項目 (recorded / encode / stream) にのみ付ける
    customEditor?: boolean;
}

export const CONFIG_SCHEMA: readonly ConfigSchemaEntry[] = [
    {
        key: 'power',
        label: '省電力',
        hint: '録画や配信などの処理がなく、次の予約まで時間がある場合に PC を休止する。既定では無効',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            { path: 'power.enabled', label: '省電力を有効にする', type: 'boolean' },
            {
                path: 'power.afterRecording',
                label: '録画後の動作',
                type: 'select',
                items: [
                    { title: '何もしない', value: 'none' },
                    { title: 'スタンバイ', value: 'standby' },
                    { title: '休止状態', value: 'hibernate' },
                    { title: 'シャットダウン', value: 'shutdown' },
                ],
            },
            { path: 'power.idleMinutes', label: '無操作とみなす時間 (分)', type: 'number' },
            { path: 'power.minGapMinutes', label: '次の予約までの最小時間 (分)', type: 'number' },
            { path: 'power.wakeBeforeSec', label: '予約前に復帰する秒数', type: 'number' },
            {
                path: 'power.commands.windows.standby',
                label: 'Windows スタンバイコマンド',
                type: 'string',
                hint: '空欄なら標準コマンドを使う',
            },
            { path: 'power.commands.windows.hibernate', label: 'Windows 休止コマンド', type: 'string' },
            { path: 'power.commands.windows.shutdown', label: 'Windows シャットダウンコマンド', type: 'string' },
            { path: 'power.commands.windows.wake', label: 'Windows 復帰登録コマンド', type: 'string' },
            { path: 'power.commands.linux.standby', label: 'Linux スタンバイコマンド', type: 'string' },
            { path: 'power.commands.linux.hibernate', label: 'Linux 休止コマンド', type: 'string' },
            { path: 'power.commands.linux.shutdown', label: 'Linux シャットダウンコマンド', type: 'string' },
            { path: 'power.commands.linux.wake', label: 'Linux 復帰登録コマンド', type: 'string' },
        ],
    },
    {
        key: 'reservation',
        label: '予約スケジューラ',
        hint: '予約の競合判定とチューナー割当方式',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            {
                path: 'reservation.scheduler',
                label: '割当方式',
                type: 'select',
                items: [
                    { title: '従来方式', value: 'legacy' },
                    { title: '新スケジューラ', value: 'planner' },
                ],
                hint: '既定は新スケジューラ。従来方式へ戻す場合は legacy を選択します',
            },
        ],
    },
    {
        key: 'port',
        label: 'ポート番号',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'port', label: 'ポート番号', type: 'number' }],
    },
    {
        key: 'socketioPort',
        label: 'socket.io ポート (省略時は同じポート)',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'socketioPort', label: 'socket.io ポート (省略時は同じポート)', type: 'number' }],
    },
    {
        key: 'clientSocketioPort',
        label: 'クライアントが接続する socket.io ポート',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'clientSocketioPort', label: 'クライアントが接続する socket.io ポート', type: 'number' }],
    },
    {
        key: 'subDirectory',
        label: 'サブディレクトリ',
        hint: 'リバースプロキシ配下で /epg などに置く場合',
        requiresRestart: true,
        editable: 'gui',
        fields: [
            {
                path: 'subDirectory',
                label: 'サブディレクトリ',
                type: 'string',
                hint: 'リバースプロキシ配下で /epg などに置く場合',
            },
        ],
    },
    {
        key: 'apiServers',
        label: 'API サーバ URL (1 行 1 件)',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'apiServers', label: 'API サーバ URL (1 行 1 件)', type: 'lines' }],
    },
    {
        key: 'isAllowAllCORS',
        label: 'すべてのオリジンからのアクセスを許可する',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'isAllowAllCORS', label: 'すべてのオリジンからのアクセスを許可する', type: 'boolean' }],
    },
    {
        key: 'mirakurunPath',
        label: 'Mirakurun のパス',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'mirakurunPath', label: 'Mirakurun のパス', type: 'string' }],
    },
    {
        key: 'mirakurunAPIPath',
        label: 'Mirakurun の API ベースパス (省略時 /api)',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'mirakurunAPIPath', label: 'Mirakurun の API ベースパス (省略時 /api)', type: 'string' }],
    },
    {
        key: 'tunerServerType',
        label: 'チューナーサーバーの種別',
        hint: '省略時 (自動判定) は getServerConfig() の成否で mirakurun / mirakc を判定する。互換実装の検証時などに固定したい場合に指定する',
        requiresRestart: true,
        editable: 'gui',
        fields: [
            {
                path: 'tunerServerType',
                label: 'チューナーサーバーの種別',
                type: 'select',
                items: [
                    { title: '自動判定', value: 'auto' },
                    { title: 'Mirakurun', value: 'mirakurun' },
                    { title: 'mirakc', value: 'mirakc' },
                ],
                hint: '省略時 (自動判定) は getServerConfig() の成否で mirakurun / mirakc を判定する。互換実装の検証時などに固定したい場合に指定する',
            },
        ],
    },
    {
        key: 'backends',
        label: '放送受信バックエンド (追加の Mirakurun / mirakc)',
        hint: '既定の mirakurunPath とは別に、ライブ配信の候補となる受信元を URL ごとに登録する。省略時は mirakurunPath の 1 件だけ。録画は既定の Mirakurun だけを使う',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
        fields: [{ path: 'backends.url', label: '接続先 URL', type: 'string', secret: true }],
    },
    {
        key: 'epgUpdateIntervalTime',
        label: 'EPG 更新間隔 (分)',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'epgUpdateIntervalTime', label: 'EPG 更新間隔 (分)', type: 'number' }],
    },
    {
        key: 'epgFullRefreshIntervalTime',
        label: 'EPG 全件突き合わせ間隔 (分)',
        hint: '省略時 360 (6 時間)。0 で無効',
        requiresRestart: true,
        editable: 'gui',
        fields: [
            {
                path: 'epgFullRefreshIntervalTime',
                label: 'EPG 全件突き合わせ間隔 (分)',
                type: 'number',
                hint: 'event stream が動いていても定期的に Mirakurun から全件取り直す。省略時 360 (6 時間)。0 で無効',
            },
        ],
    },
    {
        key: 'epgPolling',
        label: 'EPG サービス単位 polling',
        hint: 'event stream が使えないとき、重要チャンネルだけ Mirakurun から取得する',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            { path: 'epgPolling.enabled', label: '有効にする', type: 'boolean' },
            { path: 'epgPolling.intervalSec', label: '間隔 (秒)', type: 'number', hint: '既定 60' },
            { path: 'epgPolling.maxChannels', label: '1 周期の最大局数', type: 'number', hint: '既定 8' },
        ],
    },
    {
        key: 'epgRetentionTime',
        label: '過去の番組表データの保存期間 (時間)',
        hint: '0: 終了した番組を即座に削除 (従来動作) / -1: 削除しない (無期限)',
        requiresRestart: true,
        editable: 'gui',
        fields: [
            {
                path: 'epgRetentionTime',
                label: '過去の番組表データの保存期間 (時間)',
                type: 'number',
                hint: '0: 終了した番組を即座に削除 (従来動作) / -1: 削除しない (無期限)',
            },
        ],
    },
    {
        key: 'epgDeleteIntervalTime',
        label: '過去の番組表データを削除する間隔 (分)',
        hint: '省略時は EPG 更新間隔と同じ',
        requiresRestart: true,
        editable: 'gui',
        fields: [
            {
                path: 'epgDeleteIntervalTime',
                label: '過去の番組表データを削除する間隔 (分)',
                type: 'number',
                hint: '省略時は EPG 更新間隔と同じ',
            },
        ],
    },
    {
        key: 'observability',
        label: 'オブザーバビリティ',
        hint: 'OpenTelemetry の traces と metrics を OTLP/HTTP で送信する',
        requiresRestart: true,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    {
        key: 'epgRealtime',
        label: 'EPG リアルタイム同期',
        hint: '災害時の特番割り込みや前番組の延長による番組情報の変更を、EPG 更新間隔を待たず即座に反映する (有効・無効は機能フラグ epgRealtimeSync)',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            {
                path: 'epgRealtime.debounceMs',
                label: '先行反映までの待ち時間 (ms)',
                type: 'number',
                hint: '連続して届く更新を 1 回の DB 更新にまとめるための待ち時間。既定 500',
            },
            {
                path: 'epgRealtime.minIntervalMs',
                label: '先行反映の最小間隔 (ms)',
                type: 'number',
                hint: '既定 500。EPG が大量に流入したときに DB 更新が張り付かないよう間隔を空ける',
            },
            {
                path: 'epgRealtime.urgentWindowMinutes',
                label: '即時反映の対象とする時間 (分)',
                type: 'number',
                hint: 'これ以内に始まる番組の変更を即時反映する。既定 180 (放送時間未定への変更・番組の消滅は時間帯に関わらず即時反映)',
            },
        ],
    },
    {
        key: 'needToReplaceEnclosingCharacters',
        label: '番組情報の囲み文字を [] に置換する',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            { path: 'needToReplaceEnclosingCharacters', label: '番組情報の囲み文字を [] に置換する', type: 'boolean' },
        ],
    },
    {
        key: 'isHideDuplicateSubChannel',
        label: '内容が同じサブチャンネルを番組表・放映中に表示しない',
        hint: '親チャンネルと同じ番組しか流していないサブチャンネル (○○２ / ○○３ など) の列を隠す。サブチャンネルが別番組を放送しているときは表示される',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            {
                path: 'isHideDuplicateSubChannel',
                label: '内容が同じサブチャンネルを番組表・放映中に表示しない',
                type: 'boolean',
            },
        ],
    },
    {
        key: 'isSuppressReservesUpdateAllLog',
        label: '予約定期更新のログを抑制する',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'isSuppressReservesUpdateAllLog', label: '予約定期更新のログを抑制する', type: 'boolean' }],
    },
    {
        key: 'channelOrder',
        label: '放送局の並び順 (channelId を 1 行 1 件)',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            {
                path: 'channelOrder',
                label: '放送局の並び順 (channelId を 1 行 1 件)',
                type: 'lines',
                itemType: 'number',
            },
        ],
    },
    {
        key: 'sidOrder',
        label: 'サービス ID の並び順 (1 行 1 件)',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'sidOrder', label: 'サービス ID の並び順 (1 行 1 件)', type: 'lines', itemType: 'number' }],
    },
    {
        key: 'excludeChannels',
        label: '除外する放送局 (channelId を 1 行 1 件)',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            {
                path: 'excludeChannels',
                label: '除外する放送局 (channelId を 1 行 1 件)',
                type: 'lines',
                itemType: 'number',
            },
        ],
    },
    {
        key: 'excludeSids',
        label: '除外するサービス ID (1 行 1 件)',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'excludeSids', label: '除外するサービス ID (1 行 1 件)', type: 'lines', itemType: 'number' }],
    },
    {
        key: 'recPriority',
        label: '録画の優先度',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'recPriority', label: '録画の優先度', type: 'number' }],
    },
    {
        key: 'conflictPriority',
        label: '競合時の優先度',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'conflictPriority', label: '競合時の優先度', type: 'number' }],
    },
    {
        key: 'streamingPriority',
        label: '視聴の優先度',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'streamingPriority', label: '視聴の優先度', type: 'number' }],
    },
    {
        key: 'timeSpecifiedStartMargin',
        label: '時刻指定予約の開始マージン (秒)',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'timeSpecifiedStartMargin', label: '時刻指定予約の開始マージン (秒)', type: 'number' }],
    },
    {
        key: 'timeSpecifiedEndMargin',
        label: '時刻指定予約の終了マージン (秒)',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'timeSpecifiedEndMargin', label: '時刻指定予約の終了マージン (秒)', type: 'number' }],
    },
    {
        key: 'recordedFormat',
        label: '録画ファイル名フォーマット',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'recordedFormat', label: '録画ファイル名フォーマット', type: 'string' }],
    },
    {
        key: 'recordedFileExtension',
        label: '録画ファイルの拡張子',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'recordedFileExtension', label: '録画ファイルの拡張子', type: 'string' }],
    },
    {
        key: 'recorded',
        label: '録画ディレクトリ',
        hint: '録画ファイルの保存先一覧。画面の「録画ディレクトリ」パネルで編集します',
        requiresRestart: true,
        editable: 'gui',
        fields: [],
        customEditor: true,
    },
    {
        key: 'recordedTmp',
        label: '録画一時ディレクトリ',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'recordedTmp', label: '録画一時ディレクトリ', type: 'string' }],
    },
    {
        key: 'recordedHistoryRetentionPeriodDays',
        label: '録画履歴の保存期間 (日)',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'recordedHistoryRetentionPeriodDays', label: '録画履歴の保存期間 (日)', type: 'number' }],
    },
    // RecorderModel は予約ごとに生成され、そのたびに config を読むため再起動不要
    {
        key: 'recording',
        label: '録画開始のリトライ設定',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            {
                path: 'recording.resultRetentionDays',
                label: '録画結果の保存期間 (日)',
                type: 'number',
                hint: '既定 90 日。0 以下では開始前失敗セッションを自動削除しません',
            },
            {
                path: 'recording.reconnectEnabled',
                label: '録画中の切断後に再接続する',
                type: 'boolean',
                hint: '既定 有効。無効にすると切断後に録画を失敗扱いにして再試行する',
            },
            {
                path: 'recording.shareUpstreamStream',
                label: '連続する同一チャンネルの録画で上流を共有する',
                type: 'boolean',
                hint: '既定 有効。同じチャンネルの連続録画で Mirakurun への接続を共有します',
            },
            {
                path: 'recording.programStreamMode',
                label: 'programId 予約のストリーム方式',
                type: 'select',
                items: [
                    { value: 'service', title: 'サービスストリーム (推奨)' },
                    { value: 'program', title: '番組ストリーム (切り戻し)' },
                ],
            },
            {
                path: 'recording.startWaitLimitMs',
                label: '番組開始を待つ上限 (ms)',
                type: 'number',
                hint: '前の番組の延長 (放送時刻未定) で開始が遅れている場合に待つ時間。既定 3 時間 (10800000)。0 で待たない',
            },
            {
                path: 'recording.startWaitIntervalMs',
                label: '開始待ち中の再試行間隔 (ms)',
                type: 'number',
                hint: '既定 60000',
            },
            {
                path: 'recording.firstDataTimeoutMs',
                label: '最初のデータを待つ時間 (ms)',
                type: 'number',
                hint: 'これを超えたら「まだ番組が始まっていない」と判断する。既定 5000',
            },
            {
                path: 'recording.errorFastRetryCount',
                label: 'チューナー異常時の再試行回数 (短間隔)',
                type: 'number',
                hint: '既定 3',
            },
            { path: 'recording.errorFastRetryIntervalMs', label: '同・間隔 (ms)', type: 'number', hint: '既定 5000' },
            {
                path: 'recording.errorRetryCount',
                label: 'チューナー異常時の再試行回数 (長間隔)',
                type: 'number',
                hint: '既定 27',
            },
            { path: 'recording.errorRetryIntervalMs', label: '同・間隔 (ms)', type: 'number', hint: '既定 60000' },
            { path: 'recording.startGateEnabled', label: 'EIT 開始ゲート', type: 'boolean' },
            {
                path: 'recording.startGateTimeoutMs',
                label: 'EIT soft timeout (ms)',
                type: 'number',
                hint: '既定 60000',
            },
            {
                path: 'recording.hardStartGateTimeoutMs',
                label: 'EIT hard timeout (ms)',
                type: 'number',
                hint: '既定 300000',
            },
            {
                path: 'recording.startGateStartMarginMs',
                label: 'EIT 開始時刻の許容差 (ms)',
                type: 'number',
                hint: '既定 120000',
            },
            {
                path: 'recording.storageFallbackEnabled',
                label: '空き容量不足で次の録画先へ振り替える',
                type: 'boolean',
                hint: '既定 有効',
            },
            {
                path: 'recording.storageFallbackMarginMB',
                label: '予想録画サイズに上乗せする余裕 (MB)',
                type: 'number',
                hint: '既定 3072',
            },
            {
                path: 'recording.storageFallbackBitrateMbps',
                label: '予想サイズ計算のビットレート (Mbps)',
                type: 'number',
                hint: '省略時は放送種別ごとの既定値 (GR 19 / BS 26 / CS・SKY 20 / 4K 40)',
            },
            {
                path: 'recording.prepRecSec',
                label: '開始時刻の何秒前から張り付くか',
                type: 'number',
                hint: '既定 120。チャンネルを開いて EIT[p/f] の監視を始める時刻。負値不可',
            },
            {
                path: 'recording.startMarginSec',
                label: '開始時刻の何秒前から録画するか',
                type: 'number',
                hint: '既定 5。負値不可',
            },
            {
                path: 'recording.endMarginSec',
                label: '終了時刻の何秒後まで録画するか',
                type: 'number',
                hint: '既定 5。負値不可',
            },
        ],
    },
    {
        key: 'storageLimitCheckIntervalTime',
        label: 'ストレージ空き容量チェック間隔 (秒)',
        requiresRestart: true,
        editable: 'gui',
        fields: [
            { path: 'storageLimitCheckIntervalTime', label: 'ストレージ空き容量チェック間隔 (秒)', type: 'number' },
        ],
    },
    {
        key: 'isEnabledDropCheck',
        label: 'ドロップチェックを有効にする',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'isEnabledDropCheck', label: 'ドロップチェックを有効にする', type: 'boolean' }],
    },
    {
        key: 'dropLog',
        label: 'ドロップログの保存先',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'dropLog', label: 'ドロップログの保存先', type: 'string' }],
    },
    {
        key: 'importDirs',
        label: '外部録画ファイルの取り込みディレクトリ',
        hint: '外部 (EDCB など) で録画したファイルがあるフォルダー。録画済み画面の「取り込み」タブで追加・削除でき、変更は再起動なしで反映されます',
        requiresRestart: false,
        editable: 'gui',
        fields: [],
        customEditor: true,
    },
    {
        key: 'importDefaultMode',
        label: '取り込みの既定動作',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            {
                path: 'importDefaultMode',
                label: '取り込みの既定動作',
                type: 'select',
                items: [
                    { title: '登録のみ (元ファイルを移動しない)', value: 'register' },
                    { title: '録画ディレクトリへ移動', value: 'move' },
                ],
            },
        ],
    },
    {
        key: 'importFileNamePatterns',
        label: 'ファイル名の推定パターン (1 行 1 件)',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'importFileNamePatterns', label: 'ファイル名の推定パターン (1 行 1 件)', type: 'lines' }],
    },
    {
        key: 'importWatch',
        label: '取り込みディレクトリを自動監視する',
        hint: '設定したフォルダー配下の新しい録画ファイルを自動で取り込み、消えたファイルにも追従します。変更は再起動なしで反映されます',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'importWatch', label: '取り込みディレクトリを自動監視する', type: 'boolean' }],
    },
    {
        key: 'importWatchIntervalSec',
        label: '自動監視の間隔 (秒)',
        hint: '定期的にフォルダーを調べる間隔。30〜86400、既定 300。共有フォルダーでは変更通知が届かないことがあるため、この定期走査が頼りになります',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'importWatchIntervalSec', label: '自動監視の間隔 (秒)', type: 'number' }],
    },
    {
        key: 'importWatchRealtime',
        label: 'ファイルの変更通知でも監視する',
        hint: 'フォルダー内の追加・削除を検知したらすぐ調べます (既定 ON)。共有フォルダー (NAS など) で通知が届かない場合も、定期走査が働くため問題ありません',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'importWatchRealtime', label: 'ファイルの変更通知でも監視する', type: 'boolean' }],
    },
    {
        key: 'importWatchOnMissing',
        label: '元ファイルが無くなったときの扱い',
        hint: '録画の登録だけが対象で、実ファイルには一切触れません。フォルダーに接続できない間は何もしません',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            {
                path: 'importWatchOnMissing',
                label: '元ファイルが無くなったときの扱い',
                type: 'select',
                items: [
                    { title: '「ファイルなし」の印を付けて残す (既定)', value: 'mark' },
                    { title: '猶予の後に登録を削除する', value: 'delete' },
                ],
            },
        ],
    },
    {
        key: 'importWatchMissingGraceSec',
        label: '登録を削除するまでの猶予 (秒)',
        hint: '「猶予の後に登録を削除する」を選んだときの待ち時間。0〜2592000、既定 3600。共有フォルダーの一時的な切断で登録を失わないための安全装置です',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'importWatchMissingGraceSec', label: '登録を削除するまでの猶予 (秒)', type: 'number' }],
    },
    {
        key: 'importWatchOnDirRemoved',
        label: '取り込みフォルダーを設定から外したときの扱い',
        hint: '外したフォルダー由来の録画の登録の扱い。実ファイルには一切触れません。削除は、外してから「登録を削除するまでの猶予」が過ぎてから行います',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            {
                path: 'importWatchOnDirRemoved',
                label: '取り込みフォルダーを設定から外したときの扱い',
                type: 'select',
                items: [
                    { title: '「設定から外れた」の印を付けて残す (既定)', value: 'keep' },
                    { title: '猶予の後に登録を削除する', value: 'delete' },
                ],
            },
        ],
    },
    {
        key: 'edcb',
        label: 'EDCB 連携',
        hint: 'EDCB の WebAPI を読み取り専用 (GET だけ) と、予約の制御 (追加・変更・削除、TCP の CtrlCmd) で利用する設定。未設定のままにすると EDCB API (/api/edcb/*) は 503 を返します。変更は再起動なしで反映されます',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            {
                path: 'edcb.url',
                label: 'EDCB サーバの URL',
                type: 'string',
                hint: '例: http://192.168.0.10:5510。http / https のみ。末尾のスラッシュはあってもよい',
            },
            {
                path: 'edcb.showReserves',
                label: 'EDCB の予約を表示する',
                type: 'boolean',
                hint: '画面に EDCB の予約の一覧を出す (既定 false)。表示は GET /api/edcb/reserves の計画を使う',
            },
            {
                path: 'edcb.allowImport',
                label: 'EDCB の予約の取り込みを許可する',
                type: 'boolean',
                hint: '許可すると POST /api/edcb/reserves/import が実行できる (既定 false)。取り込むと同じ番組が二重録画になるため、EDCB の予約を EPGStation に引き継ぐ用途のみで有効にする',
            },
            {
                path: 'edcb.ctrlUrl',
                label: 'EDCB の CtrlCmd 接続先',
                type: 'string',
                hint: '例: tcp://127.0.0.1:4510。予約の制御 (追加・変更・削除) でのみ使う。EDCB 側 (EpgTimerSrv) で TCP/IP サーバを有効にする必要がある',
            },
            {
                path: 'edcb.allowControl',
                label: 'EDCB の予約操作を許可する',
                type: 'boolean',
                hint: '許可すると /api/edcb/control/reserves の追加・変更・削除が実行できる (既定 true。ctrlUrl が設定されているときだけ有効)。false のとき制御 API は EDCB へ一切接続せず 403 を返す。制御は本番の予約に直接影響する',
            },
            {
                path: 'edcb.dropSyncIntervalMin',
                label: 'ドロップ情報を自動で同期する間隔 (分)',
                type: 'number',
                hint: '0 または空欄で無効 (既定)。1 以上で EDCB のドロップ情報を定期的に録画へ同期する (5〜1440 分に丸める)。既にあるドロップ情報は上書きしない。変更は再起動なしで反映される',
            },
        ],
    },
    {
        key: 'thumbnail',
        label: 'サムネイルの保存先',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'thumbnail', label: 'サムネイルの保存先', type: 'string' }],
    },
    {
        key: 'thumbnailCmd',
        label: 'サムネイル生成コマンド',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'thumbnailCmd', label: 'サムネイル生成コマンド', type: 'string' }],
    },
    {
        key: 'thumbnailSize',
        label: 'サムネイルのサイズ',
        hint: '例: 480x270',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'thumbnailSize', label: 'サムネイルのサイズ', type: 'string', hint: '例: 480x270' }],
    },
    {
        key: 'thumbnailPosition',
        label: '切り出し位置 (秒)',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'thumbnailPosition', label: '切り出し位置 (秒)', type: 'number' }],
    },
    {
        key: 'thumbnailFormat',
        label: 'サムネイル形式',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            {
                path: 'thumbnailFormat',
                label: 'サムネイル形式',
                type: 'select',
                items: [
                    { title: 'JPEG', value: 'jpeg' },
                    { title: 'WebP', value: 'webp' },
                ],
            },
        ],
    },
    {
        key: 'thumbnailProfile',
        label: 'サムネイル品質プロファイル',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            {
                path: 'thumbnailProfile',
                label: 'サムネイル品質プロファイル',
                type: 'select',
                items: [
                    { title: 'Fast', value: 'fast' },
                    { title: 'Balanced', value: 'balanced' },
                    { title: 'Quality', value: 'quality' },
                ],
            },
        ],
    },
    {
        key: 'thumbnailCandidateCount',
        label: 'サムネイル候補数',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'thumbnailCandidateCount', label: 'サムネイル候補数', type: 'number' }],
    },
    {
        key: 'thumbnailSearchDuration',
        label: 'サムネイル探索範囲 (秒)',
        hint: '録画先頭から候補を探す範囲。0 で全編、既定 1200 秒',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            {
                path: 'thumbnailSearchDuration',
                label: 'サムネイル探索範囲 (秒)',
                type: 'number',
                hint: '0 で全編、既定 1200',
            },
        ],
    },
    {
        key: 'thumbnailStorageRoot',
        label: 'サムネイルキャッシュ保存先',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'thumbnailStorageRoot', label: 'サムネイルキャッシュ保存先', type: 'string' }],
    },
    {
        key: 'thumbnailPosterWidth',
        label: 'poster 保存幅',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'thumbnailPosterWidth', label: 'poster 保存幅', type: 'number' }],
    },
    {
        key: 'cmDetection',
        label: 'CM チャプター検出',
        hint: '有効にすると、録画完了時と外部録画の取り込み時に、CM のチャプターを作ります。方式は「無音のみ (試験的、精度に限界あり)」と「Amatsukaze (ロゴ・無音・シーンチェンジ + join_logo_scp)」から選べます。Amatsukaze 方式は、Amatsukaze が同じマシンにあるとき (Windows) に使えます。変更は再起動なしで反映されます',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            { path: 'cmDetection.enabled', label: '有効にする', type: 'boolean' },
            {
                path: 'cmDetection.engine',
                label: '検出の方式',
                type: 'select',
                items: [
                    { title: '無音のみ (試験的)', value: 'silence' },
                    { title: 'Amatsukaze (ロゴ・無音・シーンチェンジ)', value: 'amatsukaze' },
                ],
            },
            {
                path: 'cmDetection.runOnImport',
                label: '外部録画の取り込み時にも実行する',
                type: 'boolean',
                hint: '既定 ON。取り込みフォルダーの自動監視・手動の取り込み・アップロードで追加した動画が対象です',
            },
            {
                path: 'cmDetection.amatsukaze.root',
                label: 'Amatsukaze のルート (Amatsukaze 方式)',
                type: 'string',
                hint: '省略時は amatsukaze.amatsukazeRoot。exe_files / JL / logo の親のフォルダーです',
            },
            {
                path: 'cmDetection.amatsukaze.jlsCommand',
                label: 'join_logo_scp のコマンドファイル (Amatsukaze 方式)',
                type: 'string',
                hint: 'Amatsukaze の JL フォルダーにあるファイル名。既定 JL_標準.txt',
            },
            {
                path: 'cmDetection.amatsukaze.logoDir',
                label: 'ロゴのフォルダー (Amatsukaze 方式)',
                type: 'string',
                hint: 'SID<サービス ID>-<番号>.lgd を置いたフォルダー。省略時は <ルート>/logo。ロゴが無い局は、無音とシーンチェンジだけで判定します',
            },
            {
                path: 'cmDetection.amatsukaze.autoGenerateLogo',
                label: 'ロゴの無い局のロゴを、録画から自動で作る (Amatsukaze 方式)',
                type: 'select',
                items: [
                    { title: '自動 (既定、全局)', value: 'auto' },
                    { title: '常に (自動と同じ)', value: 'always' },
                    { title: '作らない', value: 'never' },
                ],
                hint: '最初の 1 回だけ、録画 1 本から AmatsukazeGenLogo でロゴを作ります (30 分の録画で約 6 分)。BS 局は、ロゴが無いと CM を取りこぼしやすく、ロゴを作ると精度が大きく上がります。地上波も同じく作ります (番組によっては CM の末尾を取りこぼす例があったため、問題があれば「作らない」にするか、ロゴを差し替えてください)。作ったロゴは EPGStation の data/cm-logos に置きます',
            },
            {
                path: 'cmDetection.amatsukaze.timeoutMs',
                label: '解析 1 件の上限時間 (ミリ秒、Amatsukaze 方式)',
                type: 'number',
                hint: '60000〜21600000、既定 1800000',
            },
            {
                path: 'cmDetection.amatsukaze.fallbackToSilence',
                label: '解析できないときは無音のみの方式で続ける (Amatsukaze 方式)',
                type: 'boolean',
                hint: '既定 ON',
            },
        ],
    },
    {
        key: 'ffmpeg',
        label: 'ffmpeg のパス',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'ffmpeg', label: 'ffmpeg のパス', type: 'string' }],
    },
    {
        key: 'ffprobe',
        label: 'ffprobe のパス',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'ffprobe', label: 'ffprobe のパス', type: 'string' }],
    },
    {
        key: 'audioBoost',
        label: '配信音声ブースト倍率',
        hint: 'ライブ・録画再生の配信音声に適用する倍率。既定 2.0、1.0 で無効、上限 4.0。保存用エンコードには適用しない',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'audioBoost', label: '配信音声ブースト倍率', type: 'number' }],
    },
    {
        key: 'hardwareEncoder',
        label: 'ハードウェアエンコーダ',
        hint: '自動判定では起動時に QSVEncC / NVEncC / VCEEncC / ffmpeg の能力を実測し、利用可能なものを選ぶ。手動指定が利用できない場合は software に切り替える',
        requiresRestart: true,
        editable: 'gui',
        fields: [
            {
                path: 'hardwareEncoder',
                label: 'ハードウェアエンコーダ',
                type: 'select',
                items: [
                    { title: '自動判定', value: 'auto' },
                    { title: 'Intel QSV', value: 'qsv' },
                    { title: 'NVIDIA NVENC', value: 'nvenc' },
                    { title: 'AMD VCE / AMF', value: 'vce' },
                    { title: 'Apple VideoToolbox', value: 'videotoolbox' },
                    { title: 'ソフトウェア', value: 'software' },
                ],
            },
        ],
    },
    {
        key: 'ffprobeTimeout',
        label: 'ffprobe のタイムアウト (秒)',
        hint: '壊れた動画や応答しないストレージで解析が止まらないようにする上限時間。既定 30 秒',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'ffprobeTimeout', label: 'ffprobe のタイムアウト (秒)', type: 'number' }],
    },
    {
        key: 'tsreadex',
        label: 'tsreadex のパス (省略時は PATH 上)',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'tsreadex', label: 'tsreadex のパス (省略時は PATH 上)', type: 'string' }],
    },
    {
        key: 'qsvencc',
        label: 'QSVEncC のパス (省略時は PATH 上)',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'qsvencc', label: 'QSVEncC のパス (省略時は PATH 上)', type: 'string' }],
    },
    {
        key: 'nvencc',
        label: 'NVEncC のパス (省略時は PATH 上)',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'nvencc', label: 'NVEncC のパス (省略時は PATH 上)', type: 'string' }],
    },
    {
        key: 'vceencc',
        label: 'VCEEncC のパス (省略時は PATH 上)',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'vceencc', label: 'VCEEncC のパス (省略時は PATH 上)', type: 'string' }],
    },
    {
        key: 'captureStorageRoot',
        label: 'キャプチャ画像の保存先',
        hint: 'キャプチャライブラリの画像を置くディレクトリ。省略時は data/captures。変更は次回の保存から反映される',
        requiresRestart: false,
        editable: 'gui',
        fields: [{ path: 'captureStorageRoot', label: 'キャプチャ画像の保存先', type: 'string' }],
    },
    {
        key: 'uploadTempDir',
        label: 'アップロード一時ディレクトリ',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'uploadTempDir', label: 'アップロード一時ディレクトリ', type: 'string' }],
    },
    {
        key: 'encodeProcessNum',
        label: '録画ファイルのエンコード最大プロセス数',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'encodeProcessNum', label: '録画ファイルのエンコード最大プロセス数', type: 'number' }],
    },
    {
        key: 'streamProcessNum',
        label: '視聴用ストリーミングの最大プロセス数',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'streamProcessNum', label: '視聴用ストリーミングの最大プロセス数', type: 'number' }],
    },
    {
        key: 'concurrentEncodeNum',
        label: '同時エンコード数',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'concurrentEncodeNum', label: '同時エンコード数', type: 'number' }],
    },
    {
        key: 'encode',
        label: 'エンコード設定 (プリセット一覧)',
        hint: '画面の「エンコード設定」パネルで編集します',
        requiresRestart: false,
        editable: 'gui',
        fields: [],
        customEditor: true,
    },
    // エンコードコマンド (dist/AmatsukazeEncodeTool.js) は独立したプロセスとして起動され、
    // DB オーバーレイを読まずに config.yml だけを読む。画面から変更できると
    // 「画面では変わっているのに実際のエンコードに反映されない」状態になるため yml 限定にする
    {
        key: 'amatsukaze',
        label: 'Amatsukaze 連携',
        hint: 'エンコードコマンドに dist/AmatsukazeEncodeTool.js を指定したときの接続先・投入方法・パス変換',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    // EncodePresets.applyToConfig が formatConfig の都度 encode/stream.profiles を組み立て直すため再起動不要
    {
        key: 'encodePresets',
        label: 'エンコードプリセットの自動生成設定',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    {
        key: 'urlscheme',
        label: '視聴 URL Scheme 設定',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    {
        key: 'streamFilePath',
        label: 'ストリーミング用一時ファイルの保存先',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'streamFilePath', label: 'ストリーミング用一時ファイルの保存先', type: 'string' }],
    },
    {
        key: 'kodiHosts',
        label: '配信先 Kodi 設定',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    // StreamProfileManageModel は呼び出しのたびに config を読むため再起動不要
    {
        key: 'stream',
        label: '配信プロファイル設定',
        hint: '画面の「配信プロファイル」パネルで編集します',
        requiresRestart: false,
        editable: 'gui',
        fields: [],
        customEditor: true,
    },
    // ExternalCommandManageModel がコンストラクタで config を読むため、以下の外部コマンド系は再起動が必要
    {
        key: 'reserveNewAddtionCommand',
        label: '予約が新規追加されたとき',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'reserveNewAddtionCommand', label: '予約が新規追加されたとき', type: 'string' }],
    },
    {
        key: 'reserveUpdateCommand',
        label: '予約情報が更新されたとき',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'reserveUpdateCommand', label: '予約情報が更新されたとき', type: 'string' }],
    },
    {
        key: 'reservedeletedCommand',
        label: '予約が削除されたとき',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'reservedeletedCommand', label: '予約が削除されたとき', type: 'string' }],
    },
    {
        key: 'recordingPreStartCommand',
        label: '録画準備を開始したとき',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'recordingPreStartCommand', label: '録画準備を開始したとき', type: 'string' }],
    },
    {
        key: 'recordingPrepRecFailedCommand',
        label: '録画準備に失敗したとき',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'recordingPrepRecFailedCommand', label: '録画準備に失敗したとき', type: 'string' }],
    },
    {
        key: 'recordingStartCommand',
        label: '録画を開始したとき',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'recordingStartCommand', label: '録画を開始したとき', type: 'string' }],
    },
    {
        key: 'recordingFinishCommand',
        label: '録画が終了したとき',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'recordingFinishCommand', label: '録画が終了したとき', type: 'string' }],
    },
    {
        key: 'recordingFinishCommands',
        label: '名前付き録画終了コマンド',
        hint: '予約・ルールごとに選択するコマンド。コマンド名と本文は YAML で設定する',
        requiresRestart: true,
        editable: 'ymlOnly',
        reason: 'notYetWired',
        fields: [],
    },
    {
        key: 'recordingFailedCommand',
        label: '録画中にエラーが起きたとき',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'recordingFailedCommand', label: '録画中にエラーが起きたとき', type: 'string' }],
    },
    {
        key: 'encodingFinishCommand',
        label: 'エンコードが終了したとき',
        requiresRestart: true,
        editable: 'gui',
        fields: [{ path: 'encodingFinishCommand', label: 'エンコードが終了したとき', type: 'string' }],
    },
    {
        key: 'featureFlags',
        label: '機能フラグ',
        requiresRestart: true,
        editable: 'gui',
        fields: [
            { path: 'featureFlags.watchHistory', label: '視聴履歴', type: 'boolean' },
            { path: 'featureFlags.notifications', label: '通知 (Webhook / Discord)', type: 'boolean' },
            { path: 'featureFlags.dashboard', label: 'ダッシュボード', type: 'boolean' },
            { path: 'featureFlags.systemSettings', label: 'サーバー設定画面', type: 'boolean' },
            { path: 'featureFlags.seriesLibrary', label: 'シリーズライブラリ', type: 'boolean' },
            { path: 'featureFlags.metadataProviders', label: 'メタデータ連携', type: 'boolean' },
            { path: 'featureFlags.programSeriesMapping', label: '番組⇄シリーズ事前マッピング', type: 'boolean' },
            { path: 'featureFlags.annictSync', label: 'Annict 視聴記録同期', type: 'boolean' },
            { path: 'featureFlags.nextUpPanel', label: '次に見るパネル', type: 'boolean' },
            { path: 'featureFlags.externalFileImport', label: '外部録画ファイルの取り込み', type: 'boolean' },
            { path: 'featureFlags.advancedSearch', label: '保存検索', type: 'boolean' },
            { path: 'featureFlags.updateNotification', label: '更新通知', type: 'boolean' },
            { path: 'featureFlags.dataBroadcasting', label: 'データ放送 (BML)', type: 'boolean' },
            { path: 'featureFlags.epgRealtimeSync', label: 'EPG リアルタイム同期', type: 'boolean' },
        ],
    },
    {
        key: 'updateChecker',
        label: '更新通知',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            { path: 'updateChecker.repository', label: '監視するリポジトリ', type: 'string', hint: 'owner/repo 形式' },
            { path: 'updateChecker.branch', label: '追従するブランチ', type: 'string' },
            { path: 'updateChecker.checkIntervalMs', label: 'チェック間隔 (ms、0 で停止)', type: 'number' },
            { path: 'updateChecker.includePrerelease', label: 'プレリリースも通知する', type: 'boolean' },
        ],
    },
    {
        key: 'torne',
        label: 'トル数 (Torne)',
        hint: '管理者が取得した認証情報を入力します。環境変数を指定している場合はそちらが優先されます。',
        requiresRestart: true,
        editable: 'gui',
        fields: [
            { path: 'torne.enabled', label: 'トル数連携を有効にする', type: 'boolean' },
            { path: 'torne.username', label: 'ユーザー名', type: 'string', secret: true },
            { path: 'torne.password', label: 'パスワード', type: 'string', secret: true },
            { path: 'torne.mobileIdAuth', label: 'モバイル認証情報', type: 'string', secret: true },
            { path: 'torne.userId', label: 'ユーザーID', type: 'string', secret: true },
            { path: 'torne.deviceId', label: 'デバイスID', type: 'string', secret: true },
            { path: 'torne.version', label: 'バージョン', type: 'string', secret: true },
        ],
    },
    {
        key: 'seriesLlm',
        label: 'シリーズ名の LLM 抽出',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            { path: 'seriesLlm.url', label: 'OpenAI 互換 API のベース URL', type: 'string' },
            { path: 'seriesLlm.model', label: 'モデル名', type: 'string' },
            { path: 'seriesLlm.apiKey', label: 'API キー', type: 'string', secret: true },
            { path: 'seriesLlm.timeoutMs', label: 'タイムアウト (ms)', type: 'number' },
            { path: 'seriesLlm.minIntervalMs', label: 'リクエスト間隔の下限 (ms)', type: 'number' },
            { path: 'seriesLlm.maxTokens', label: '応答の上限トークン数', type: 'number' },
            { path: 'seriesLlm.maxTokensLimit', label: '自動引き上げの上限', type: 'number' },
        ],
    },
    {
        key: 'dbtype',
        label: 'データベース種別',
        hint: 'sqlite / mysql / postgres',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'selfReference',
    },
    {
        key: 'sqlite',
        label: 'SQLite 接続設定',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'selfReference',
    },
    {
        key: 'mysql',
        label: 'MySQL 接続設定',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'selfReference',
    },
    {
        key: 'postgres',
        label: 'PostgreSQL 接続設定',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'selfReference',
    },
    {
        key: 'auth',
        label: 'ログイン認証設定',
        hint: 'Web UI / API のログイン認証 (既定は無効)',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'authLockout',
    },
    {
        key: 'https',
        label: 'HTTPS (TLS) 証明書設定',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    {
        key: 'metadataChannelMappingPath',
        label: 'しょぼいカレンダー ChID マッピング表ファイルのパス',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    {
        key: 'metadataSharedDataUrl',
        label: '共有静的データの取得元 URL',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    {
        key: 'metadataSharedDataUpdateIntervalMs',
        label: '共有静的データの自動更新間隔 (ms)',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    {
        key: 'uid',
        label: '実行ユーザー (uid)',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    {
        key: 'gid',
        label: '実行グループ (gid)',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    {
        key: 'notifications',
        label: 'Webhook / Discord 通知 (config.yml 側)',
        hint: '画面 (システム設定) 側にも別の通知設定があります',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    {
        key: 'metadataDefaults',
        label: 'メタデータプロバイダーの既定値',
        hint: '画面 (システム設定) 側の対応項目が未入力のときに使われます',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'shadowedByAppSetting',
    },
    {
        key: 'seriesDefaults',
        label: 'シリーズ自動マッピングの既定値',
        hint: '画面 (システム設定) 側の対応項目が未入力のときに使われます',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'shadowedByAppSetting',
    },
    {
        key: 'seriesRepair',
        label: '既存録画のシリーズ情報の自動補完',
        hint: '話数・サブタイトル・放送回が欠けた録画だけを放送予定と作品辞書で後から補完する (LLM は使わない。有効・無効は機能フラグ seriesLibrary に従う)',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            { path: 'seriesRepair.enable', label: '定期補完を行う', type: 'boolean', hint: '既定 有効' },
            {
                path: 'seriesRepair.delayMs',
                label: '起動後の初回実行までの待ち (ms)',
                type: 'number',
                hint: '既定 600000 (10 分)',
            },
            {
                path: 'seriesRepair.intervalMs',
                label: '定期実行の間隔 (ms)',
                type: 'number',
                hint: '既定 21600000 (6 時間)。直前の実行の終わりから数える',
            },
            {
                path: 'seriesRepair.chunkSize',
                label: '1 チャンクの件数',
                type: 'number',
                hint: '既定 25 (1〜500)',
            },
            {
                path: 'seriesRepair.maxItemsPerRun',
                label: '1 回の実行の上限件数',
                type: 'number',
                hint: '既定 100。残りは次回の定期実行で続きから処理する',
            },
            {
                path: 'seriesRepair.chunkIntervalMs',
                label: 'チャンク間の待ち (ms)',
                type: 'number',
                hint: '既定 750。録画中は自動的に長くなる',
            },
            {
                path: 'seriesRepair.noDataRecheckDays',
                label: '判定不能の再確認期限 (日)',
                type: 'number',
                hint: '既定 14。7〜30 に丸める',
            },
        ],
    },
    {
        key: 'seriesQualityInspection',
        label: '録画品質の自動検査',
        hint: '録画ファイルの存在・形式・再生時間を軽量に確かめる (全編デコードはしない)。検査済みで変化のないファイルは再検査しない。有効・無効は機能フラグ seriesLibrary に従う',
        requiresRestart: false,
        editable: 'gui',
        fields: [
            { path: 'seriesQualityInspection.enable', label: '定期検査を行う', type: 'boolean', hint: '既定 有効' },
            {
                path: 'seriesQualityInspection.delayMs',
                label: '起動後の初回実行までの待ち (ms)',
                type: 'number',
                hint: '既定 900000 (15 分)',
            },
            {
                path: 'seriesQualityInspection.intervalMs',
                label: '定期実行の間隔 (ms)',
                type: 'number',
                hint: '既定 21600000 (6 時間)。直前の実行の終わりから数える',
            },
            {
                path: 'seriesQualityInspection.maxItemsPerRun',
                label: '1 回の実行の上限件数',
                type: 'number',
                hint: '既定 50 (1〜1000)。残りは次回の定期実行で続きから処理する',
            },
            {
                path: 'seriesQualityInspection.itemIntervalMs',
                label: 'ファイル間の待ち (ms)',
                type: 'number',
                hint: '既定 1000。録画・エンコード・配信の最中は自動的に長くなる',
            },
            {
                path: 'seriesQualityInspection.recheckDays',
                label: '解析失敗の再確認期限 (日)',
                type: 'number',
                hint: '既定 30。7〜90 に丸める',
            },
        ],
    },
    {
        key: 'seriesStartup',
        label: 'サーバー起動時のシリーズ照合パイプライン',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    {
        key: 'dataBroadcasting',
        label: 'データ放送 (BML) 配信設定',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
    // DLNA sidecar (Operator が起動する Python プロセス)。enabled が false の間は何もしない。
    // 変更は Operator の再起動で反映する (sidecar の起動は Operator 起動時に 1 回だけ行う)
    {
        key: 'dlna',
        label: 'DLNA 録画機連携 (sidecar)',
        hint: '既定は無効。有効にすると Operator が Python sidecar を起動し、LAN 上の録画機を探して一覧へ取り込む',
        requiresRestart: true,
        editable: 'ymlOnly',
        reason: 'notYetWired',
        fields: [
            { path: 'dlna.enabled', label: 'DLNA sidecar を起動する', type: 'boolean' },
            { path: 'dlna.pythonPath', label: 'Python 実行ファイル', type: 'string' },
            { path: 'dlna.sidecarDir', label: 'sidecar のディレクトリ', type: 'string' },
            { path: 'dlna.discoverIntervalSec', label: '機器の探索間隔 (秒)', type: 'number' },
            { path: 'dlna.interface', label: 'SSDP 検索に使う LAN の IPv4', type: 'string' },
        ],
    },
    // レコーダーとの転送ジョブ (Move / ダビング受信)。dlna が有効なときだけ動く。値は実行時に読み直す
    {
        key: 'transfer',
        label: 'レコーダーとの転送',
        hint: 'DLNA 録画機からの Move とダビング受信の同時実行数・録画との兼ね合い',
        requiresRestart: false,
        editable: 'ymlOnly',
        reason: 'notYetWired',
        fields: [
            { path: 'transfer.maxConcurrent', label: '同時に実行する転送の上限 (1〜4)', type: 'number' },
            {
                path: 'transfer.waitWhileRecordingCount',
                label: '録画中の本数がこの値以上なら転送を待つ',
                type: 'number',
            },
            { path: 'transfer.finalizeDelaySec', label: 'FINALIZE 前の待ち秒数 (0〜60)', type: 'number' },
            { path: 'transfer.receivePort', label: 'ダビング受信の待受ポート', type: 'number' },
        ],
    },
    // DLNA MediaServer (録画を LAN の DLNA 機器へ公開する)。既定は有効で、enabled: false なら socket を開かない。
    // 変更は EPGStation の再起動で反映する (Service 起動時に 1 回だけ読む)
    {
        key: 'dlnaMediaServer',
        label: 'DLNA MediaServer (録画の公開)',
        hint: '既定は有効。LAN 上のテレビ等から録画を一覧・再生できる (認証は無い。止めるときは enabled: false)',
        requiresRestart: true,
        editable: 'ymlOnly',
        reason: 'notYetWired',
    },
] as const;

export const CONFIG_SCHEMA_BY_KEY: ReadonlyMap<string, ConfigSchemaEntry> = new Map(
    CONFIG_SCHEMA.map(entry => [entry.key as string, entry]),
);
