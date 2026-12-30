import * as apid from '../../api';
import * as Enums from '../Enums';

export interface HttpsConfig {
    port: number;
    key: string; // 秘密鍵
    cert: string; // 証明書
    ca?: string | string[]; // クライアント認証用秘密鍵
    socketioPort?: number;
}

/**
 * config.backends の 1 件 (追加の放送受信バックエンド)。既定の Mirakurun (mirakurunPath) は含まない
 */
export interface BackendConfigItem {
    // 英数字とハイフンのみ。'default' は既定の Mirakurun 用に予約
    id: string;
    name?: string;
    kind: 'mirakurun' | 'mirakc';
    // mirakurunPath と同じ形式 (http(s) / http+unix / named pipe)
    url: string;
    apiPath?: string;
    // 小さいほど優先 (既定の Mirakurun は 0)。省略時 10
    priority?: number;
    // ライブ配信の候補にするか。省略時 true
    useForLive?: boolean;
    // 追加バックエンドを録画取得の予備候補に含めるか。既定 Mirakurun は常に先頭。省略時 false
    useForRecording?: boolean;
    // 使う channelId (networkId * 100000 + serviceId) の許可リスト。省略時は全部
    channels?: number[];
    // このバックエンドへ同時に張る上流の上限。省略時は無制限
    maxConcurrent?: number;
    // 省略時 true
    enabled?: boolean;
}

export interface RecordedDirInfo {
    name: string;
    path: string;
    limitThreshold?: number; // 空き容量限界閾値 (MB)
    action?: 'remove' | 'none'; // 空き容量限界値を超えたときの動作
    limitCmd?: string; // 空き容量限界値を超えたときに実行するコマンド
    mountMarker?: string; // 保存先のマウント確認用ファイル名 (任意)
}

/**
 * 外部録画ファイル取り込み (EDCB 等) を許可するディレクトリ
 * 未設定 (空配列) の場合は取り込み機能自体が無効となる
 */
export interface ImportDirInfo {
    name: string;
    path: string;
}

export interface URLSchemeInfo {
    ios?: string;
    android?: string;
    mac?: string;
    win?: string;
}

export interface StreamingCmd {
    name: string;
    cmd?: string;
}

export interface PowerConfig {
    enabled?: boolean;
    afterRecording?: 'none' | 'standby' | 'hibernate' | 'shutdown';
    idleMinutes?: number;
    minGapMinutes?: number;
    wakeBeforeSec?: number;
    commands?: {
        windows?: Partial<Record<'standby' | 'hibernate' | 'shutdown' | 'wake', string>>;
        linux?: Partial<Record<'standby' | 'hibernate' | 'shutdown' | 'wake', string>>;
    };
}

/** Local, opt-in post-recording analysis. Executable settings are config.yml-only. */
export interface HeavyAnalysisTaskConfig {
    enabled?: boolean;
    command?: string;
    args?: string[];
}

export interface HeavyAnalysisConfig {
    /** Local wall-clock run window, start inclusive and end exclusive (HH:mm). */
    windowStart?: string;
    windowEnd?: string;
    /** Defer while a reservation is due within this many minutes. */
    recordingStartGuardMinutes?: number;
    /** Maximum active recordings allowed; default 0 means none. */
    maxActiveRecordings?: number;
    d1?: HeavyAnalysisTaskConfig;
    d2?: HeavyAnalysisTaskConfig & {
        /** ARIB major genre codes eligible for OCR (news=0, information=2 by default). */
        programGenres?: number[];
    };
}

/** Nightly, low-priority backfill for recordings that lack subtitle or scene indexes. */
export interface AnalysisBackfillConfig {
    enabled?: boolean;
    windowStart?: string;
    windowEnd?: string;
    maxPerNight?: number;
}

// 配信コンテナ種別 (LL-HLS は別フェーズで追加予定のためまだ含めない)
export type StreamContainer = 'm2ts' | 'm2tsll' | 'mp4' | 'webm' | 'hls';

export interface StreamVideoParam {
    codec?: string;
    width?: number;
    height?: number;
    bitrate?: number; // kbps
}

export interface StreamAudioParam {
    codec?: string;
    bitrate?: number; // kbps
}

/**
 * id ベースの配信プリセット (新形式)
 * cmd を省略した場合 container / video / audio から ffmpeg コマンドを自動生成する。
 * video / audio も省略した場合は無変換 (isUnconverted) 扱いとなる。
 */
export interface StreamProfile {
    id: string;
    name: string;
    container: StreamContainer;
    video?: StreamVideoParam;
    audio?: StreamAudioParam;
    cmd?: string;
    isUnconverted?: boolean;
    /** 上級者向け UI が保持する追加エンコード指定。cmd がある場合は cmd が優先される。 */
    customOptions?: {
        profile?: string;
        level?: string;
        rateControl?: string;
        maxBitrate?: number;
        crf?: number;
        qvbr?: number;
        cqp?: number;
        gop?: number;
        bFrames?: number;
        lookahead?: number;
        aq?: number;
        pixelFormat?: string;
        colorPrimaries?: string;
        transfer?: string;
        toneMapping?: string;
        additionalArguments?: string;
    };
}

/**
 * エンコードプリセット表 (§ encodePresets) の軸定義
 *
 * ハードウェア (software / qsv (Intel) / vaapi (AMD) / nvenc (NVIDIA)) ×
 * コーデック (h264 / hevc) × 画質 (2160p / 1080p / 720p / 480p / 240p) × 用途の
 * 組み合わせから、録画エンコード (encode) / ライブ HLS・録画ストリーミング
 * (stream.profiles) の設定を自動生成するための一括有効化フラグ。
 *
 * 注意: `api.d.ts` の `Config.encodePresets` (`ClientEncodePreset[]`) とは別物。
 * そちらは `ConfigApiModel` が `config.encode` から作るクライアント表示用の
 * 解決済みプリセット一覧 (配列) で、こちらは config.yml 側の入力フラグ (オブジェクト)
 */
export type EncodeHwAccel = 'software' | 'qsv' | 'vaapi' | 'nvenc' | 'qsvencc' | 'nvencc' | 'vceencc';
export type EncodeCodec = 'h264' | 'hevc';
export type EncodeQuality = '2160p' | '1080p' | '720p' | '480p' | '240p';

/** 配信・エンコードで使うハードウェアエンコーダの選択。 */
export type HardwareEncoderSetting = 'auto' | 'qsv' | 'nvenc' | 'vce' | 'videotoolbox' | 'software';

/**
 * プリセットの適用先。
 * - recorded: 録画ファイルのバックグラウンドエンコード (config.encode 相当、config/enc.js 経由)
 * - liveHLS: ライブ視聴の HLS 配信 (stream.profiles.live、container: hls、in-memory 低遅延配信)
 * - recordedStreaming: 録画再生の mp4 / HLS 配信 (stream.profiles.recorded.ts / encoded)
 *   (webm は vp9 系のためこのプリセット表の対象外。従来通り手書きで管理する)
 */
export type EncodePresetTarget = 'recorded' | 'liveHLS' | 'recordedStreaming';

export interface EncodePresetsConfig {
    // 使用するハードウェアアクセラレーション。省略時 software
    // qsvencc / nvencc / vceencc は rigaya 氏の QSVEncC / NVEncC / VCEEncC を ffmpeg と
    // パイプ連結して使う方式 (実行ファイルパスは config.yml の qsvencc / nvencc / vceencc で指定)
    hwaccel?: EncodeHwAccel;
    // 有効化するコーデック。省略時 [h264]
    codecs?: EncodeCodec[];
    // 有効化する画質。省略時 [1080p, 720p, 480p]
    qualities?: EncodeQuality[];
    // 生成対象。省略時 [recorded, liveHLS, recordedStreaming]
    targets?: EncodePresetTarget[];
}

export const FEATURE_FLAG_KEYS = [
    'watchHistory',
    'notifications',
    'dashboard',
    'systemSettings',
    'seriesLibrary',
    'metadataProviders',
    'programSeriesMapping',
    'annictSync',
    'nextUpPanel',
    'externalFileImport',
    'advancedSearch',
    'updateNotification',
    'dataBroadcasting',
    'epgRealtimeSync',
] as const;

export type FeatureFlagKey = (typeof FEATURE_FLAG_KEYS)[number];
export type FeatureFlags = Partial<Record<FeatureFlagKey, boolean>>;

export type NotificationEventType =
    | 'recording.started'
    | 'recording.completed'
    | 'recording.partial'
    | 'recording.failed'
    | 'recording.startFailed'
    | 'recording.dropped' // ドロップ検出 (§7.3)
    | 'recording.missed' // 録り逃し検出 (リトライ上限に達し録画を断念)
    | 'program.starting' // 番組開始前リマインダー
    | 'series.newEpisode' // シリーズ新話追加
    | 'storage.lowSpace' // ディスク残量低下
    | 'edcb.recordingFailed' // EDCB の録画結果に失敗 (チューナー不足・録画開始に失敗など) が増えた
    | 'edcb.recordingWarning' // EDCB の録画結果に注意 (一部のみ録画・別フォルダへ保存など) が増えた
    | 'downloadShare.autoRevoked'
    | 'power.suspending'; // 省電力移行前
export interface NotificationTargetConfig {
    name: string;
    type: 'webhook' | 'discord';
    url: string;
    secret?: string;
    events?: NotificationEventType[];
}
export interface NotificationConfig {
    targets: NotificationTargetConfig[];
    maxAttempts?: number;
    baseDelayMs?: number;
    timeoutMs?: number;
    // true の場合 SSRF ガードを無効にし、ローカル/プライベートアドレス宛の通知を許可する
    // (社内ネットワークの Webhook 受け口を使う場合のみ明示的に有効化すること)
    allowPrivateNetworkTargets?: boolean;
}

/**
 * 外部 ID プロバイダ (Google / GitHub) の OAuth 設定
 */
export interface OAuthProviderConfig {
    clientId?: string;
    clientSecret?: string;
    // コールバック URL。省略時は「アクセス元の URL + /api/auth/oauth/<provider>/callback」
    redirectUri?: string;
}

export interface KodiInfo {
    name: string;
    host: string;
    user?: string;
    password?: string;
}

/**
 * Amatsukaze の入出力パス変換 (EPGStation と Amatsukaze が別マシンにある場合に使う)
 * local から始まるパスを remote に置き換えて AmatsukazeServer へ渡し、
 * 逆に AmatsukazeServer から返ってきたパスは remote → local に戻す
 */
export interface AmatsukazePathMapping {
    local: string;
    remote: string;
}

/**
 * CM チャプター検出の設定
 */
export interface CmDetectionConfig {
    // 有効にするか (既定 false)。有効なとき、録画完了時と、外部録画の取り込み時 (runOnImport) に自動で実行する
    enabled?: boolean;
    // 検出の方式 (既定 silence)。silence: 主音声の無音だけで判定する (試験的、精度に限界) /
    // amatsukaze: Amatsukaze の CM 解析 (ロゴ・無音・シーンチェンジ + join_logo_scp) を使う
    engine?: 'silence' | 'amatsukaze';
    // 外部録画の取り込み (register / move) でも自動で実行するか (既定 true)
    runOnImport?: boolean;
    // engine が amatsukaze のときの設定
    amatsukaze?: {
        // Amatsukaze のルート。省略時は config.amatsukaze.amatsukazeRoot
        root?: string;
        // join_logo_scp のコマンドファイル名 (Amatsukaze の JL ディレクトリ内)。既定 JL_標準.txt
        jlsCommand?: string;
        // ロゴ (SID<サービス ID>-<番号>.lgd) を置いたディレクトリ。省略時は <root>/logo
        logoDir?: string;
        // 録画から作ったロゴを置くディレクトリ (既定 data/cm-logos。Amatsukaze のロゴフォルダーには置かない)
        generatedLogoDir?: string;
        // ロゴの無い放送局のとき、録画から AmatsukazeGenLogo でロゴを自動で作るか (既定 auto)。
        // auto: 地上波・BS・CS すべて / always: 常に (auto と同じ) / never: 作らない
        autoGenerateLogo?: 'auto' | 'always' | 'never';
        // 解析 1 件あたりの上限時間 (ミリ秒)。既定 1800000
        timeoutMs?: number;
        // Amatsukaze で解析できなかったとき、無音だけの方式で続けるか (既定 true)
        fallbackToSilence?: boolean;
        // AmatsukazeCLI へ追加で渡す引数
        extraArgs?: string[];
    };
}

/**
 * Amatsukaze 連携設定
 */
export interface AmatsukazeConfig {
    // AmatsukazeServer のアドレス。既定 localhost
    host?: string;
    // AmatsukazeServer のポート。既定 32768
    port?: number;
    // AmatsukazeAddTask (.exe) のパス
    addTaskPath?: string;
    // AddTask を起動する前置コマンド。配列要素ごとに argv として渡す
    addTaskLauncher?: string[];
    // Amatsukaze のルートディレクトリ (AmatsukazeAddTask の -r に渡す。サーバ自動起動用)
    amatsukazeRoot?: string;
    // Windows 以外で AmatsukazeAddTask.exe を mono 経由で起動する場合の mono のパス
    monoPath?: string;
    // 既定のプロファイル名。エンコードコマンドの第 1 引数で上書きできる
    profile?: string;
    // キューの優先度 (1〜5)。既定 3
    priority?: number;
    // TS ファイルを「転送済み」フォルダへ移動しない (--no-move)。既定 true
    noMove?: boolean;
    // AmatsukazeServer への接続を諦めるまでの時間 (ms)。既定 60000
    connectTimeoutMs?: number;
    // キューに積んだタスクの状態がまったく変化しないまま経過したら諦める時間 (ms)。既定 0 (無効)
    taskTimeoutMs?: number;
    // 入出力パスの変換規則 (EPGStation と Amatsukaze が別マシンの場合)
    pathMappings?: AmatsukazePathMapping[];
}

/**
 * config ファイル形式
 */
export default interface IConfigFile {
    heavyAnalysis?: HeavyAnalysisConfig;
    analysisBackfill?: AnalysisBackfillConfig;
    power?: PowerConfig;
    // File-only, restart required. Covers ordinary HTTP/HTTPS and their Socket.IO listeners.
    listenLoopbackOnly?: boolean;
    port?: number;
    socketioPort?: number;
    clientSocketioPort?: number;
    https?: HttpsConfig;
    // 機能フラグ。**未指定の機能は有効**として扱うため、止めたいものだけ false を書く
    featureFlags?: FeatureFlags;

    // 予約スケジューラ。既定は従来の割当方式
    reservation?: {
        scheduler?: 'legacy' | 'planner';
        samePriorityOrder?: 'earlier' | 'later';
        tunerHandoffMaxTailLossSec?: number;
        tunerHandoffEpgTimeoutMs?: number;
        allowedHeadLossSec?: number;
        // EIT[p/f] 更新時の予約追従範囲 (分)。既定 15
        onAirReserveWindowMinutes?: number;
        // 放送波状態のチャンネル情報による補完キャッシュ (秒)。既定 300
        broadcastStatusFallbackTtlSec?: number;
        // 補完取得の応答待ち上限 (ms)。既定 3000
        broadcastStatusFallbackTimeoutMs?: number;
    };

    // しょぼいカレンダー ChID ⇄ Mirakurun networkId/serviceId のマッピング表 (JSON) のパス。
    // 省略時は同梱の初期データ (主要地上波キー局のみ) を使う。指定したファイルは同梱データを上書き/追加する
    metadataChannelMappingPath?: string;

    // 共有静的データ (チャンネルマッピング表・エイリアス辞書) を GitHub 等から自動取得する URL (§5.1)。
    // 起動時 + metadataSharedDataUpdateIntervalMs 間隔で取得し、ローカルにキャッシュする。
    // オフライン/取得失敗時は前回キャッシュ → 同梱データの順にフォールバックする
    metadataSharedDataUrl?: string;
    // 自動更新間隔 (ms)。省略時 24 時間。0 を指定すると起動時取得のみで定期更新を行わない
    metadataSharedDataUpdateIntervalMs?: number;

    mirakurunPath: string;
    mirakurunAPIPath?: string; // mirakurun の API エンドポイントのベースパス (省略時 /api)
    // 追加の放送受信バックエンド (省略時は mirakurunPath の 1 件だけ)
    backends?: BackendConfigItem[];
    // チューナーサーバーの種別 (省略時 'auto': getServerConfig() の成否で自動判定する)。
    // 互換実装の検証時など、自動判定を迂回して固定したい場合に指定する
    tunerServerType?: 'mirakurun' | 'mirakc' | 'auto';

    subDirectory?: string;

    uid?: number | string; // uid
    gid?: number | string; // gid

    apiServers: string[];

    isAllowAllCORS: boolean;

    dbtype: Enums.DBType;
    sqlite?: {
        extensions?: string[];
        regexp?: boolean;
    };
    mysql?: {
        host: string;
        user: string;
        port: number;
        password: string;
        database: string;
        charset?: string;
    };
    postgres?: {
        host: string;
        user: string;
        port: number;
        database: string;
        password: string;
    };

    // 囲み文字を置換するか
    needToReplaceEnclosingCharacters: boolean;

    // 親チャンネルと同一内容のサブチャンネルを番組表・放映中から隠すか。
    // 未運用のサブチャンネルまで全サービスを返すチューナーサーバ (recisdb-proxy 等) で
    // 同じ番組の列が並ぶのを防ぐ
    isHideDuplicateSubChannel: boolean;

    // epg 更新時間間隔 (分)
    epgUpdateIntervalTime: number;

    // 過去の番組表データの保存期間 (時間)。
    // 0 なら終了した番組を即座に削除する (従来動作)、-1 なら削除しない (無期限)
    epgRetentionTime: number;

    // event stream が動いていても全件突き合わせる間隔 (分)。省略時 360 (6 時間)。0 で無効。
    // event stream は差分しか運ばないため、新規番組の create が届かないと DB が古いまま残る
    epgFullRefreshIntervalTime?: number;

    // event stream が利用できない場合のサービス単位 EPG polling
    epgPolling?: {
        preserveUncovered?: boolean;
        enabled?: boolean;
        intervalSec?: number;
        maxChannels?: number;
        requestTimeoutMs?: number;
        fullRequestTimeoutMs?: number;
        silentDisconnectThreshold?: number;
        fullRefreshRetrySec?: number;
        cycleBudgetMs?: number;
        silentStreamPollingSec?: number;
        periodicRefreshStartHour?: number;
        periodicRefreshEndHour?: number;
        periodicRefreshWeekdays?: number[];
        periodicQuietBeforeRecordingSec?: number;
    };

    // 過去の番組表データを削除する間隔 (分)。省略時は epgUpdateIntervalTime と同じ
    epgDeleteIntervalTime?: number;

    // EPG のリアルタイム同期 (event stream の緊急更新を周期を待たず DB へ反映する) 設定。
    // 有効・無効は featureFlags.epgRealtimeSync で切り替える
    epgRealtime?: {
        // 緊急イベント受信からフラッシュまでの待ち時間 (ms)。既定 500
        debounceMs?: number;
        // 先行フラッシュ同士の最小間隔 (ms)。既定 500
        minIntervalMs?: number;
        // この時間内に始まる番組の更新を即時反映の対象とする (分)。既定 180
        urgentWindowMinutes?: number;
    };

    // OpenTelemetry traces / metrics (無効時は SDK を読み込まない)
    observability?: {
        otel?: {
            enabled?: boolean;
            endpoint?: string;
            serviceName?: string;
        };
    };

    // 放送局並び順
    channelOrder?: apid.ChannelId[];
    sidOrder?: apid.ServiceId[];

    // 放送局除外設定
    excludeChannels?: apid.ChannelId[];
    excludeSids?: apid.ServiceId[];

    // priority 設定
    recPriority: number;
    conflictPriority: number;
    streamingPriority: number;

    // 時刻指定予約マージン
    timeSpecifiedStartMargin: number;
    timeSpecifiedEndMargin: number;

    // 録画ファイル名フォーマット
    recordedFormat: string;

    // 拡張子
    recordedFileExtension: string;

    // 録画ディレクトリ
    recorded: RecordedDirInfo[];
    // 録画一時ディレクトリ
    recordedTmp?: string;

    // 外部録画ファイル (EDCB 等) の取り込みを許可するディレクトリ。未設定 (既定 []) の場合は取り込み機能が無効
    importDirs?: ImportDirInfo[];
    // 取り込み時の既定モード。register: 元ファイルを移動せずそのまま登録する / move: 録画ディレクトリへ移動する
    importDefaultMode?: 'register' | 'move';
    // EDCB ファイル名推定用のカスタム正規表現 (named capture group: year, month, day, hour, min, sec, name, channel)
    importFileNamePatterns?: string[];
    // 取り込みディレクトリの自動監視を有効にするか (既定 false)
    importWatch?: boolean;
    // 自動監視の実行間隔 (秒)
    importWatchIntervalSec?: number;
    // ファイルの変更通知 (fs.watch) でも走査するか (既定 true)。通知が届かない共有フォルダーでは定期走査だけが頼り
    importWatchRealtime?: boolean;
    // 元ファイルが無くなったときの扱い (既定 mark)。mark: 「ファイルなし」の印を付けて残す / delete: 猶予の後に登録だけを削除する
    importWatchOnMissing?: 'mark' | 'delete';
    // importWatchOnMissing が delete のとき、無くなってから登録を削除するまでの猶予 (秒。既定 3600)
    importWatchMissingGraceSec?: number;
    // 取り込みフォルダーの設定から外れたときの扱い (既定 keep)。keep: 「設定から外れた」の印を付けて残す / delete: 猶予の後に登録だけを削除する
    importWatchOnDirRemoved?: 'keep' | 'delete';

    // EDCB 連携 (読み取り専用。EDCB へは GET だけを送る)。
    // 未設定なら EDCB API (/api/edcb/*) は 503 相当のエラーを返す
    edcb?: {
        // EDCB サーバのベース URL (例: http://192.168.0.10:5510)。http/https 以外は拒否する
        url: string;
        // EDCB の予約を画面に表示するか (既定 false)。表示はクライアントが
        // GET /api/edcb/reserves の計画を使う
        showReserves?: boolean;
        // EDCB の予約を EPGStation に取り込むかを許可するか (既定 false)。
        // false (未設定含む) では POST /api/edcb/reserves/import が 403 で拒否される
        allowImport?: boolean;
        // EDCB の TCP 接続先 (例: tcp://127.0.0.1:4510)。予約の制御 (追加・変更・削除)
        // でのみ使う。EDCB 側 (EpgTimerSrv) で TCP/IP サーバを有効にする必要がある
        ctrlUrl?: string;
        // EDCB の予約の操作 (追加・変更・削除) を許可するか (既定 false)。
        // true かつ ctrlUrl 設定時だけ /api/edcb/control/* が実行できる。
        // false (未設定含む) では制御 API は EDCB へ一切接続せず 403 で拒否される
        allowControl?: boolean;
        // EDCB のドロップ情報を定期的に EPGStation の録画へ同期する間隔 (分)。
        // 未設定・0 は無効 (既定)。1 以上で有効 (5〜1440 分に丸める)。手動の同期と同じ処理で、既にある
        // ドロップ情報は上書きしない。EDCB へは読み取り (GET) しか送らない
        dropSyncIntervalMin?: number;
        // EDCB の録画結果に失敗・注意が増えたとき、設定済みの通知先 (notification.targets) へ通知するか (既定 true)。
        // 通知先が無ければ何もしない。通知先の events に edcb.recordingFailed / edcb.recordingWarning を入れると種類を選べる。
        // 起動時は過去の結果を通知せず、以降に増えたものだけを通知する
        notifyRecResults?: boolean;
    };

    // 録画開始のリトライ方針。
    // 前番組の延長 (放送時刻未定) で開始が遅れている場合と、チューナー異常とを分けて扱う
    recording?: {
        // 録画結果を保持する日数。既定 90 日
        resultRetentionDays?: number;
        // 録画中の上流切断後に同じ録画へ再接続する (既定 true)
        reconnectEnabled?: boolean;
        reconnectInitialDelayMs?: number;
        reconnectMaxDelayMs?: number;
        reconnectJitterPercent?: number;
        reconnectFirstDataTimeoutMs?: number;
        reconnectStableMs?: number;
        reconnectGapLimit?: number;
        streamSilenceTimeoutMs?: number;
        streamQualityErrorPercent?: number;
        writeBackpressureTimeoutMs?: number;
        // 同一チャンネルで続く録画が上流接続を共有する (既定 true)
        shareUpstreamStream?: boolean;
        // programId 予約のストリーム取得方式。既定 service。障害時の切り戻し用に program を残す
        programStreamMode?: 'program' | 'service';
        // 番組開始を待つ上限 (ms)。既定 3 時間。0 で待たない
        startWaitLimitMs?: number;
        // 開始待ち中の再試行間隔 (ms)。既定 60000
        startWaitIntervalMs?: number;
        // ストリーム開始後、最初のデータを待つ時間 (ms)。既定 5000。
        // これを超えたら「まだ番組が始まっていない」と判断する
        firstDataTimeoutMs?: number;
        // チューナー異常時に短い間隔で再試行する回数と間隔 (既定 3 回 / 5000ms)
        errorFastRetryCount?: number;
        errorFastRetryIntervalMs?: number;
        // その後、長い間隔で再試行する回数と間隔 (既定 27 回 / 60000ms)
        errorRetryCount?: number;
        errorRetryIntervalMs?: number;
        // 503 のマージン競合特例を開始後に許す時間と短周期再試行間隔 (ms)
        connectTimeoutMs?: number;
        tunerBusyGraceMs?: number;
        tunerBusyRetryIntervalMs?: number;
        // 予約した番組が EIT[p/f] present になるまで録画を始めない (既定 true)。
        // false にすると従来どおりストリームの最初のデータで録画を開始する
        startGateEnabled?: boolean;
        // EIT[p/f] を読めないまま録画を開始するまでの時間 (ms)。既定 60000
        startGateTimeoutMs?: number;
        // 放送中の番組の開始時刻が予約開始時刻よりこれ以上前なら「前の番組」とみなす (ms)。既定 120000
        startGateStartMarginMs?: number;
        // programId 予約で別 event_id が固着した場合の開始期限 (ms)。既定 300000
        hardStartGateTimeoutMs?: number;
        // 終了時刻未定の計画延長幅 (分)。既定 30
        undefinedDurationExtensionMinutes?: number;
        // 計画終了の何秒前から延長を判定するか。既定 60
        undefinedDurationExtensionLeadSec?: number;
        // イベントリレーの確認を終了の何秒前に行うか。既定 20
        eventRelayCheckLeadSec?: number;
        // イベントリレーの元・先の時刻照合許容差 (分)。既定 180
        eventRelayTimeToleranceMinutes?: number;
        // 予想録画サイズに対して空きが足りない場合、次の recorded へ振り替えるか。既定 true
        storageFallbackEnabled?: boolean;
        storageContinuationEnabled?: boolean;
        externalCommandTimeoutSec?: number;
        storageContinuationRestartEnabled?: boolean;
        storageContinuationProgramRestartEnabled?: boolean;
        storageContinuationReadEnabled?: boolean;
        storageContinuationPreviewEnabled?: boolean;
        storageContinuationPreviewRouting?: 'single-service' | 'sticky';
        storageContinuationMergeEnabled?: boolean;
        storageContinuationMergeTimeoutSec?: number;
        storageContinuationDirectory?: string;
        storageAutoDeleteEnabled?: boolean;
        storageCapacityLeaseEnabled?: boolean;
        storageFlushOnClose?: boolean;
        storageTmpMountMarker?: string;
        storageTmpRequireCapacity?: boolean;
        storageTmpFallbackEnabled?: boolean;
        storagePublishRetryEnabled?: boolean;
        storagePublishRetryDirectory?: string;
        storagePublishRetryIntervalSec?: number;
        // Explicit one-receipt alternate republish; default OFF, mutually exclusive with reclaim/review.
        storageRepublishEnabled?: boolean;
        storageRepublishReceiptId?: number;
        storageRepublishSha256?: string;
        storageRepublishDestinationDirectory?: string;
        // 明示指定の1件のみ。0/未設定では回収しない。実行前にhashも一致させる。
        storageReclaimReceiptId?: number;
        storageReclaimSha256?: string;
        storageReclaimEnabled?: boolean;
        storageReclaimReviewMode?: 'none' | 'retained' | 'missing';
        dropDetailLogLimit?: number;
        // 予想録画サイズに上乗せする余裕 (MB)。既定 3072
        storageFallbackMarginMB?: number;
        // 予想サイズ計算に使うビットレート (Mbps)。省略時は放送種別ごとの既定値
        storageFallbackBitrateMbps?: number;
        storageProbeTimeoutMs?: number;
        storageBitrateGRMbps?: number;
        storageBitrateBSMbps?: number;
        storageBitrateCSMbps?: number;
        storageBitrateSKYMbps?: number;
        storageBitrateBS4KMbps?: number;
        storageBitrateCS4KMbps?: number;
        // 予約開始時刻の何秒前からチャンネルを開いて張り付くか。既定 120。負値不可
        prepRecSec?: number;
        // 予約開始時刻の何秒前から実際に録画を開始するか。既定 5。負値不可
        startMarginSec?: number;
        // 予約終了時刻の何秒後まで実際に録画を続けるか。既定 5。負値不可
        endMarginSec?: number;
    };

    // 録画履歴保存期間
    recordedHistoryRetentionPeriodDays: number;

    // ストレージ空き容量チェック間隔 (秒)
    storageLimitCheckIntervalTime: number;

    // サムネイル
    thumbnail: string;
    thumbnailCmd: string;
    thumbnailSize: string;
    thumbnailPosition: number;
    thumbnailFormat?: 'jpeg' | 'webp';
    thumbnailProfile?: 'fast' | 'balanced' | 'quality';
    thumbnailCandidateCount?: number;
    thumbnailSearchDuration?: number;
    thumbnailStorageRoot?: string;
    thumbnailPosterWidth?: number;

    // drop log
    dropLog: string;
    isEnabledDropCheck: boolean; // drop check を有効にするか

    // upload
    uploadTempDir: string;

    // キャプチャライブラリの画像保存先 (省略時 data/captures)
    captureStorageRoot?: string;

    ffmpeg: string;
    cmDetection?: CmDetectionConfig;
    ffprobe: string;
    ffprobeTimeout?: number; // ffprobe 1 回あたりの上限時間 (秒)。応答しないファイルで解析が止まらないようにする
    // 配信時の音声ブースト倍率 (1.0〜4.0、既定 2.0)
    audioBoost?: number;
    // 配信・エンコードで使用するハードウェアエンコーダ。省略時は実機検出の結果を使う
    hardwareEncoder?: HardwareEncoderSetting;
    tsreadex?: string; // tsreadex の実行ファイルパス (省略時は PATH 上の tsreadex を使用)
    // rigaya 氏のハードウェアエンコーダの実行ファイルパス (省略時は PATH 上のコマンド名 (QSVEncC/NVEncC/VCEEncC) を使用)
    // encodePresets.hwaccel や encode[].cmd / stream.profiles の cmd 内で明示的に呼び出す場合に使用する
    qsvencc?: string;
    nvencc?: string;
    vceencc?: string;

    // エンコード設定
    encodeProcessNum: number; // 録画ファイルエンコード最大プロセス数
    streamProcessNum: number; // 視聴用ストリーミング最大プロセス数
    concurrentEncodeNum: number; // 同時エンコード数

    // 組み込みエンコードプリセット表の一括有効化フラグ。
    // 指定した軸の組み合わせから encode / stream.profiles を自動生成する (詳細は EncodePresetsConfig を参照)。
    // 対象セクション (encode / stream.profiles.live / stream.profiles.recorded.{ts,encoded}) に
    // 手書きの設定が既にある場合はそちらを優先し、自動生成では上書きしない
    encodePresets?: EncodePresetsConfig;

    encode: {
        id?: string; // プリセット識別子。省略時は name を識別子とみなす (完全後方互換)
        name: string;
        cmd: string;
        suffix?: string; // 非エンコードコマンドの場合 undefined
        rate?: number;
        video?: StreamVideoParam; // クライアント表示用の映像設定情報 (配信側の型を再利用)
        audio?: StreamAudioParam; // クライアント表示用の音声設定情報 (配信側の型を再利用)
    }[];

    // Amatsukaze 連携 (dist/AmatsukazeEncodeTool.js をエンコードコマンドに指定したときに使う)
    amatsukaze?: AmatsukazeConfig;

    // 予約定期更新時のログ出力を抑えるか
    isSuppressReservesUpdateAllLog: boolean;

    // Web UI / API のログイン認証。既定は無効 (リバースプロキシ側で認証している構成を壊さないため)。
    // 有効にすると初回アクセス時に管理ユーザーの作成を求められる
    auth?: {
        // true でログイン必須にする。**未指定は無効** (opt-in)
        enabled?: boolean;
        // 外部プレイヤー・IPTV 用アクセストークンの有効期間 (ms)。既定 365 日
        mediaTokenTtlMs?: number;
        // セッションの有効期間 (ms)。既定 30 日
        sessionTtlMs?: number;
        // ログインしていない利用者にも一般ユーザーと同じ操作を許可するか。**未指定は許可** (opt-out)。
        // 視聴・予約・録画閲覧などはログイン不要で行える一方、
        // 設定変更・ユーザー管理・バージョン更新はシステム管理者としてのログインが必要なままになる。
        // インターネットに公開している場合は false にすること
        allowAnonymous?: boolean;
        // 2 人目以降のサインアップ (SSO での新規ユーザー作成) を許可するか。既定 true。
        // 最初にサインアップしたユーザーは自動でシステム管理者になり、以降は一般権限になる
        allowSignUp?: boolean;
        // 共有リンクは明示 opt-in。管理APIにはローカル管理者認証を必須とする。
        downloadShare?: {
            enabled?: boolean;
            // CF-Connecting-IP を受理する専用プロキシの socket peer IP (完全一致)。
            trustedProxyIps?: string[];
            // 自動失効通知は明示 opt-in。URL・IP は通知に含めない。
            notifyOnAutoRevoke?: boolean;
            // 全共有リンクの合計帯域 (Mbps)。0 は無制限。
            maxTotalMbps?: number;
            // Optional recording/viewing/unknown-load cap. 1–10000 Mbps; omitted disables.
            busyTotalMbps?: number;
            loadCluster?: { epoch: string; member: string; members: string[] };
            // Service 全体の同時転送数 (既定16)。
            maxTotalConcurrent?: number;
        };
        // 外部 ID プロバイダ (SSO)。ログイン前に必要なため DB ではなくこちらに書く
        providers?: {
            google?: OAuthProviderConfig;
            github?: OAuthProviderConfig;
        };
    };

    // Webhook / Discord 通知（featureFlags.notifications が true の場合のみ有効）
    notifications?: NotificationConfig;

    // 新しいバージョンの公開チェック (featureFlags.updateNotification が true の場合のみ有効)
    updateChecker?: {
        // 監視するリポジトリ ('owner/repo' 形式)。省略時 stuayu/EPGStation
        repository?: string;
        // 追従先ブランチ。設定画面から「最新の開発版へ更新」する際の対象。省略時 main
        branch?: string;
        // チェック間隔 (ms)。省略時 6 時間、0 以下でチェックを停止する
        checkIntervalMs?: number;
        // プレリリース (rc / beta / alpha) も通知対象に含めるか。省略時 true (UI では色を変えて区別する)
        includePrerelease?: boolean;
    };

    // メタデータプロバイダーの既定値 (§6.3)。設定画面 (DB) で値が設定されていない場合のみ使用される。
    // token 等の秘密情報はここに書かず設定画面から入力すること
    metadataDefaults?: {
        annict?: {
            enabled?: boolean;
            // 作品辞書の自動同期間隔 (ms)。省略時 7 日、0 以下で自動同期を停止する
            workSyncIntervalMs?: number;
        };
        wikidata?: {
            // 全ジャンルのテレビ番組辞書 (Wikidata) の取り込みを有効にするか (既定 true)
            enabled?: boolean;
            // 辞書の自動同期間隔 (ms)。省略時 7 日、0 以下で自動同期を停止する
            syncIntervalMs?: number;
        };
        syobocal?: {
            enabled?: boolean;
            // アニメ作品タイトル辞書の自動同期間隔 (ms)。省略時 24 時間、0 以下で自動同期を停止する
            titleSyncIntervalMs?: number;
        };
        cacheTtlMs?: number;
        // 外部サービスのエンドポイント URL。Cloudflare 等のキャッシュ/プロキシを手前に置く場合に差し替える。
        // 設定画面 (DB) の値が優先される。プロキシは元サービスと同じインターフェースを保つこと
        endpoints?: {
            // しょぼいカレンダー DB API (既定 https://cal.syoboi.jp/db.php)
            syobocal?: string;
            // Annict GraphQL API (既定 https://api.annict.com/graphql)
            annict?: string;
            // Wikidata SPARQL エンドポイント (既定 https://query.wikidata.org/sparql)
            wikidata?: string;
            // Twitter アバター解決用 fxtwitter JSON API (既定 https://api.fxtwitter.com/)
            fxtwitter?: string;
            // 共有静的データ URL (既定なし。metadataSharedDataUrl と同義、こちらが優先)
            sharedData?: string;
        };
    };

    torne?: {
        enabled?: boolean;
        username?: string;
        password?: string;
        mobileIdAuth?: string;
        userId?: string;
        deviceId?: string;
        version?: string;
    };

    gGuide?: {
        enabled?: boolean;
        intervalMinutes?: number;
        types?: string[];
        globeSTBAPIBaseURL?: string;
        roviAPIBaseURL?: string;
        cacheDir?: string;
        // 許可済み利用者が指定する hexadecimal key seed。実鍵は設定例・テンプレートに含めない
        userKeySeed?: string;
        userId?: string;
        operator?: string;
    };

    // シリーズ自動マッピングの既定値 (§6.3)。設定画面 (DB) の値が優先される
    seriesDefaults?: {
        matchThreshold?: number;
    };

    // シリーズ自動マッピングのローカル LLM フォールバック。url と model の両方を指定した場合のみ有効。
    // 作品辞書 (しょぼいカレンダー + Annict) で確定できなかった録画タイトルに対してのみ呼び出され、
    // 抽出された作品名で辞書を引き直す (抽出結果単体でリンクを確定させることはない)
    seriesLlm?: {
        // OpenAI 互換 Chat Completions API のベース URL (例: Ollama は http://localhost:11434/v1)
        url?: string;
        // モデル名 (例: qwen2.5:7b-instruct)
        model?: string;
        // API キー (ローカル LLM では通常不要。OpenRouter 等のホスティング API では必須)
        apiKey?: string;
        // リクエストタイムアウト (ms)。既定 30000
        timeoutMs?: number;
        // リクエスト間隔の下限 (ms)。既定 0 (無制限)。
        // OpenRouter のフリーモデルのような分あたり上限がある API では 3500 程度を指定する
        minIntervalMs?: number;
        // 応答の上限トークン数。既定 2000。
        // 思考過程にトークンを使う reasoning 系モデルは小さいと本文が空のまま切れる。
        // 足りずに切れた場合は自動で 4 倍ずつ引き上げて再試行するため、通常は指定不要
        maxTokens?: number;
        // 自動引き上げの上限。既定 16000。これを超えても本文が出ないモデルは諦めて失敗として扱う
        maxTokensLimit?: number;
    };

    // 利用者の明示操作でのみ呼び出す AI 補助。機能ごとに接続先・モデル・有効化を分ける。
    aiAssist?: {
        naturalSearch?: AiAssistFeatureConfig;
        programSummary?: AiAssistFeatureConfig;
        recordedQuestion?: AiAssistFeatureConfig;
        maxCallsPerDay?: number;
        maxInputChars?: number;
        maxCaptionChars?: number;
        allowNonAdmin?: boolean;
    };

    // 既存録画の自動メタデータ修復 (SERIES-04)。話数・サブタイトル・放送回が欠落した録画だけを、
    // 情報源 (放送予定・作品辞書) で後から補完する。LLM は使わない。featureFlags.seriesLibrary が有効な場合のみ動く
    seriesRepair?: {
        // false で定期実行と起動後の実行を止める (手動の開始 API は動く)。既定 true
        enable?: boolean;
        // サーバー起動から最初の補完までの待ち時間 (ms)。既定 600000 (10 分)
        delayMs?: number;
        // 定期補完の間隔 (ms)。直前の実行の終わりから数える。既定 21600000 (6 時間)
        intervalMs?: number;
        // 1 チャンクで取得する録画件数。既定 25 (1〜500)
        chunkSize?: number;
        // 1 回の実行で処理する録画件数の上限。残りは次回の定期実行で続きから処理する。既定 100
        maxItemsPerRun?: number;
        // チャンク間の待機時間 (ms)。既定 750
        chunkIntervalMs?: number;
        // 判定不能 (情報源に番組情報が無い) の録画を再確認する期限 (日)。7〜30 に丸める。既定 14
        noDataRecheckDays?: number;
    };

    // 録画品質の自動検査 (SERIES-05)。ファイルの存在・形式・再生時間を ffprobe で軽量に確かめる (全編デコードはしない)。
    // 修復 (SERIES-04) とは別ジョブで、同時には走らない。featureFlags.seriesLibrary が有効な場合のみ動く
    seriesQualityInspection?: {
        // false で定期実行と起動後の実行を止める (手動の開始 API は動く)。既定 true
        enable?: boolean;
        // サーバー起動から最初の検査までの待ち時間 (ms)。既定 900000 (15 分)
        delayMs?: number;
        // 定期検査の間隔 (ms)。直前の実行の終わりから数える。既定 21600000 (6 時間)
        intervalMs?: number;
        // 1 回の実行で検査を試みるファイル数の上限。既定 50 (1〜1000)
        maxItemsPerRun?: number;
        // ファイル 1 件ごとの待ち時間 (ms)。既定 1000。録画・エンコード・配信の最中は延びる
        itemIntervalMs?: number;
        // 解析失敗 (ffprobe 失敗・ファイル欠落) を再確認する期限 (日)。7〜90 に丸める。既定 30
        recheckDays?: number;
    };

    // サーバー起動時のシリーズ照合パイプライン (featureFlags.seriesLibrary 有効時は既定で動作する)。
    // 作品辞書の自動同期の完了を待ってから、未リンク録画のバックフィルを自動実行する
    seriesStartup?: {
        // false で起動時パイプラインを無効化する (既定 true)
        enable?: boolean;
        // true: シリーズ未リンクの録画を毎回先頭から再照合する / false: 前回の続きから新規録画のみ処理する (既定 true)
        rescanUnlinked?: boolean;
        // 起動からパイプライン開始までの待機 (ms)。既定 420000 (7 分。辞書の初回自動同期の開始後)
        delayMs?: number;
        // 辞書同期の完了待ちの上限 (ms)。既定 1800000 (30 分)
        dictionaryWaitMs?: number;
    };

    // 各種フックコマンド
    reserveNewAddtionCommand?: string; // 予約新規追加
    reserveUpdateCommand?: string; // 予約情報更新
    reservedeletedCommand?: string; // 予約削除
    recordingPreStartCommand?: string; // 録画準備開始
    recordingPrepRecFailedCommand?: string; // 録画準備失敗
    recordingStartCommand?: string; // 録画開始
    recordingFinishCommand?: string; // 録画終了
    recordingFinishCommands?: { name: string; cmd: string }[]; // 予約ごとの録画終了コマンド
    recordingFailedCommand?: string; // 録画中のエラー
    encodingFinishCommand?: string; // エンコード終了

    // 視聴 URL Scheme 設定
    urlscheme: {
        m2ts: URLSchemeInfo;
        video: URLSchemeInfo;
        download: URLSchemeInfo;
    };

    streamFilePath: string;
    /** ライブ HLS のディスク巻き戻し保持時間 (分)。0 は従来の in-memory LL-HLS。最大 30 分。 */
    liveTimeshiftMinutes?: number;
    stream?: {
        live?: {
            ts?: {
                m2ts?: StreamingCmd[];
                m2tsll?: StreamingCmd[];
                webm?: StreamingCmd[];
                mp4?: StreamingCmd[];
                hls?: StreamingCmd[];
            };
        };
        recorded?: {
            ts?: {
                webm?: StreamingCmd[];
                mp4?: StreamingCmd[];
                hls?: StreamingCmd[];
                m2tsll?: StreamingCmd[];
            };
            encoded?: {
                webm?: StreamingCmd[];
                mp4?: StreamingCmd[];
                hls?: StreamingCmd[];
                m2tsll?: StreamingCmd[];
            };
        };
        // id ベースの配信プリセット設定 (新形式)。指定された場合、対象スコープでは live/recorded 旧形式より優先される
        profiles?: {
            live?: StreamProfile[];
            recorded?: {
                ts?: StreamProfile[];
                encoded?: StreamProfile[];
            };
        };
    };

    // 配信先 kodi 設定
    kodiHosts?: KodiInfo[];

    // データ放送 (BML) 配信 (featureFlags.dataBroadcasting が有効な場合のみ意味を持つ)
    dataBroadcasting?: {
        // WebSocket 経由のデータ放送ストリーム同時本数上限。既定 4。
        // 上限を超えると最も古いストリームを閉じて新しい要求を受け付ける
        maxStreams?: number;
    };

    // DLNA (録画機・ContentDirectory の取り込み用 sidecar)。既定 enabled: false (何もしない)
    dlna?: {
        // true で Operator が Python sidecar (python -m epgstation_dlna_sidecar) を起動する。既定 false
        enabled?: boolean;
        // sidecar を起動する Python 実行ファイル。既定は Windows 'python' / それ以外 'python3'
        pythonPath?: string;
        // sidecar のソースがあるディレクトリ (cwd)。既定はリポジトリ直下の dlna-sidecar
        sidecarDir?: string;
        // SSDP で機器を探す間隔 (秒)。既定 600。60〜86400 に丸める
        discoverIntervalSec?: number;
        // SSDP 検索に使う LAN 側 IPv4 アドレス (任意。省略時は OS 任せ)
        interface?: string;
    };

    // レコーダーとの転送ジョブ (Move / ダビング受信)。dlna.enabled が必要
    transfer?: {
        // 同時に実行する転送の上限 (1〜4)。機器ごとの同時実行は常に 1
        maxConcurrent?: number;
        // 録画中の本数がこの値以上なら新規の転送を開始しない (0 で録画を待たない)。既定 1
        waitWhileRecordingCount?: number;
        // FINALIZE の前に待つ秒数 (0〜60)。機器によっては必要 (既定 0)
        finalizeDelaySec?: number;
        // ダビング受信の待受ポート (既定 57000)
        receivePort?: number;
    };

    // EPGStation の録画を DLNA MediaServer として LAN へ公開する。既定 enabled: true (認証は無い。止めるときは false を明示する)
    // dlna (録画機からの取り込み sidecar) とは独立した設定
    dlnaMediaServer?: {
        // true で Service が専用の HTTP サーバ (SSDP / ContentDirectory) を起動する。既定 true
        enabled?: boolean;
        // 専用 HTTP サーバの待受ポート (既定 8200)。Web UI のポートとは別
        port?: number;
        // 機器一覧に出す名前 (既定 EPGStation)
        friendlyName?: string;
        // 宅内側のローカル IPv4。省略時は安全な候補が一つの場合のみ起動。0.0.0.0 は不可。
        interface?: string | null;
        // true で DLNA の要求 (経路・Host・UA・SOAP 本文・応答状態) を system.log に出す診断モード。既定 false
        trace?: boolean;
        // ライブの TS に、覚えた番組情報・局名・ロゴ・時刻の表を差し込む。既定 true (テレビの番組情報・ロゴ表示を早める)。false で映像をそのまま渡す
        liveSi?: boolean;
        // DTCP-IP が使えるときにも、暗号化なしの res を一覧へ出す。既定 false (保護付きだけ)。DTCP-IP が使えないときは、再生できるよう常に出す
        // liveSi が有効なとき、配信する SDT・EIT を「1 サービスだけの TS」の形に整える (他のサービスを除き、現在の番組を実行中にする)。既定 true
        liveSiNormalize?: boolean;
        // liveSi が有効なとき、配信する SI の形。sit (既定) は Panasonic のレコーダーと同じ部分 TS (番組情報を SIT に入れ、NIT・SDT・EIT・時刻を除く)。
        // broadcast は放送波の SI を整えて渡す (liveSiNormalize が効く)
        liveSiFormat?: 'sit' | 'broadcast';
        showUnencrypted?: boolean;
        // 機器記述へ DMS-1.50 / JLabs SERVER-1.0 の宣言を足す (REGZA で番組情報などが出るかの互換確認用)。既定 false。規格の適合試験は行っていません
        compatDeclarations?: boolean;
        // DTCP-IP 保護配信 (Source)。許諾済みの認証情報を環境変数 DTCP_SOURCE_CERTIFICATE / DTCP_SOURCE_PRIVATE_KEY に
        // 設定したときだけ動く (値は設定ファイルへ書かない)。未設定・失敗時は通常の DLNA 配信だけを続ける。dlna.pythonPath を使う
        dtcpSource?: {
            // true で保護配信を開始する。既定 false
            enabled?: boolean;
            // テレビへ広告する宅内 IPv4 (DLNA MediaServer の待受と同じアドレス)。必須
            interface?: string;
            // AKE (認証) の待受ポート。省略時は空きポート
            akePort?: number;
            // 暗号化ストリームの HTTP 待受ポート。省略時は空きポート
            httpPort?: number;
        };
    };
}

export interface AiAssistFeatureConfig {
    enabled?: boolean;
    url?: string;
    model?: string;
    apiKey?: string;
    timeoutMs?: number;
}
