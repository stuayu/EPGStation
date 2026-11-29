import type * as apid from '../../../api';

/**
 * 再生診断の状態と、画面に出す警告の導出。
 *
 * 純粋関数だけを置く (Vue・socket.io・DOM に依存しない)。視聴画面はこの状態を保持し、
 * socket.io の playbackDiagnostic と GET のスナップショット、クライアント側の観測を流し込む。
 *
 * - 同じ世代 (generation) のイベントだけを「今の警告」として扱う。古い世代は履歴にだけ残す
 * - 同じ errorCode は 1 行にまとめる (連発しない)。resolved が届いた errorCode は消える
 */

export type PlaybackDiagnosticEventLike = apid.PlaybackDiagnosticEvent;

/** 画面の段階。サーバ接続 → チューナー/TS → エンコード → 映像配信 → 端末デコードの順 */
export type PlaybackStage = 'server-connection' | 'tuner-ts' | 'encoder' | 'delivery' | 'client-decode' | 'other';

export const PLAYBACK_STAGE_LABELS: Record<PlaybackStage, string> = {
    'server-connection': 'サーバ接続',
    'tuner-ts': 'チューナー確保・TS 受信',
    encoder: 'エンコード開始',
    delivery: '映像配信',
    'client-decode': '端末デコード',
    other: 'その他',
};

export const PLAYBACK_CERTAINTY_LABELS: Record<apid.PlaybackDiagnosticCertainty, string> = {
    confirmed: '確認済み',
    likely: '推定',
    unknown: '不明',
};

/** 保持する診断イベントの上限 (履歴表示・コピー用。古いものから捨てる) */
export const MAX_PLAYBACK_DIAGNOSTIC_EVENTS = 200;

/** 待機がこの時間 (ms) を超えたら状態表示を出す */
export const PLAYBACK_WAIT_NOTICE_MS = 8000;

export interface PlaybackDiagnosticState {
    // 視聴画面が持つ論理視聴の ID。null なら何も受け付けない
    playbackSessionId: string | null;
    // 現在の世代。0 は「まだ分からない」
    generation: number;
    // 時系列の履歴 (timestamp, sequence の昇順)
    events: PlaybackDiagnosticEventLike[];
}

export type PlaybackDiagnosticAcceptResult = 'accepted' | 'duplicate' | 'stale' | 'foreign';

/** 同じ errorCode の現在の警告 1 件 */
export interface PlaybackIssue {
    errorCode: apid.PlaybackErrorCode;
    severity: apid.PlaybackDiagnosticSeverity;
    origin: apid.PlaybackDiagnosticOrigin;
    certainty: apid.PlaybackDiagnosticCertainty;
    recoverable: boolean;
    retryable: boolean;
    // 同じ世代で、解消されるまでに届いた回数
    count: number;
    latest: PlaybackDiagnosticEventLike;
}

/** 画面に出す状態表示 1 件。null のときは何も出さない */
export interface PlaybackStatusView {
    // 同じ状態を「閉じた」まま出し続けないための識別子
    key: string;
    kind: 'issue' | 'waiting';
    stage: PlaybackStage;
    stageLabel: string;
    title: string;
    causeLabel: string | null;
    certaintyLabel: string;
    recoveryLabel: string;
    retryable: boolean;
    count: number;
    errorCode: apid.PlaybackErrorCode | null;
}

/**
 * 視聴画面が持つ初期状態を作る。
 * @param playbackSessionId: string | null 論理視聴の ID
 * @return PlaybackDiagnosticState
 */
export function createPlaybackDiagnosticState(playbackSessionId: string | null): PlaybackDiagnosticState {
    return { playbackSessionId, generation: 0, events: [] };
}

/**
 * 履歴の並び順。timestamp → sequence の昇順。
 * @param a: PlaybackDiagnosticEventLike
 * @param b: PlaybackDiagnosticEventLike
 * @return number
 */
function compareEvents(a: PlaybackDiagnosticEventLike, b: PlaybackDiagnosticEventLike): number {
    return a.timestamp - b.timestamp || a.sequence - b.sequence;
}

/**
 * 履歴へ 1 件足す (世代の判定はしない)。重複と上限を処理する。
 * @return { events, added }
 */
function appendEvent(
    events: PlaybackDiagnosticEventLike[],
    event: PlaybackDiagnosticEventLike,
): { events: PlaybackDiagnosticEventLike[]; added: boolean } {
    if (events.some(item => item.sequence === event.sequence)) return { events, added: false };
    const next = [...events, event].sort(compareEvents);
    if (next.length > MAX_PLAYBACK_DIAGNOSTIC_EVENTS) next.splice(0, next.length - MAX_PLAYBACK_DIAGNOSTIC_EVENTS);

    return { events: next, added: true };
}

/**
 * 1 件の診断を受け付ける。別セッション・古い世代・同じ sequence (再接続時の重複) は捨てる。
 * 新しい世代を見たら現在の世代を進める。
 * @param state: PlaybackDiagnosticState 現在の状態
 * @param event: PlaybackDiagnosticEventLike 受け取った診断
 * @return { state, result } 更新後の状態と判定結果
 */
export function acceptPlaybackDiagnostic(
    state: PlaybackDiagnosticState,
    event: PlaybackDiagnosticEventLike,
): { state: PlaybackDiagnosticState; result: PlaybackDiagnosticAcceptResult } {
    if (state.playbackSessionId === null || event.playbackSessionId !== state.playbackSessionId) {
        return { state, result: 'foreign' };
    }
    if (event.generation < state.generation) return { state, result: 'stale' };

    const appended = appendEvent(state.events, event);
    if (!appended.added) return { state, result: 'duplicate' };

    return {
        state: { ...state, generation: Math.max(state.generation, event.generation), events: appended.events },
        result: 'accepted',
    };
}

/**
 * クライアント側の観測 (固まり・復旧・実況の失敗) を履歴へ足す。
 * 現在の世代で発行したものとして扱うため、世代の判定はしない (サーバの世代と同じ値を入れること)。
 * @param state: PlaybackDiagnosticState 現在の状態
 * @param event: PlaybackDiagnosticEventLike createClientPlaybackDiagnostic() で作ったイベント
 * @return PlaybackDiagnosticState
 */
export function recordLocalPlaybackDiagnostic(state: PlaybackDiagnosticState, event: PlaybackDiagnosticEventLike): PlaybackDiagnosticState {
    if (state.playbackSessionId === null) return state;

    return { ...state, events: appendEvent(state.events, event).events };
}

/**
 * GET /api/playback/sessions/{id} の結果を取り込む。別セッションのスナップショットは無視する。
 * 履歴は古い世代のものも含めて入れる (表示は現在の世代の警告だけに使う)。
 * @param state: PlaybackDiagnosticState 現在の状態
 * @param snapshot: apid.PlaybackSessionSnapshot 取得したスナップショット
 * @return PlaybackDiagnosticState
 */
export function applyPlaybackDiagnosticSnapshot(state: PlaybackDiagnosticState, snapshot: apid.PlaybackSessionSnapshot): PlaybackDiagnosticState {
    if (state.playbackSessionId === null || snapshot.playbackSessionId !== state.playbackSessionId) return state;

    let events = state.events;
    for (const event of snapshot.diagnostics) {
        if (event.playbackSessionId !== state.playbackSessionId) continue;
        events = appendEvent(events, event).events;
    }

    return { ...state, generation: Math.max(state.generation, snapshot.generation), events };
}

/**
 * 現在の世代で解消されていない警告を errorCode ごとに 1 件へまとめる。
 * info (STREAM_STARTED 等の経過) は警告にしない。並びは error 先、同じ重大度なら新しい順。
 * @param state: PlaybackDiagnosticState 現在の状態
 * @return PlaybackIssue[]
 */
export function deriveActivePlaybackIssues(state: PlaybackDiagnosticState): PlaybackIssue[] {
    const byCode = new Map<apid.PlaybackErrorCode, PlaybackIssue>();
    for (const event of state.events) {
        if (event.generation !== state.generation) continue;
        const current = byCode.get(event.errorCode);
        if (event.resolved === true) {
            if (current !== undefined) byCode.delete(event.errorCode);
            continue;
        }
        if (event.severity === 'info') continue;
        if (current === undefined) {
            byCode.set(event.errorCode, toIssue(event, 1));
        } else {
            byCode.set(event.errorCode, toIssue(event, current.count + 1));
        }
    }

    return [...byCode.values()].sort((a, b) => {
        const severity = Number(b.severity === 'error') - Number(a.severity === 'error');
        return severity || compareEvents(b.latest, a.latest);
    });
}

function toIssue(event: PlaybackDiagnosticEventLike, count: number): PlaybackIssue {
    return {
        errorCode: event.errorCode,
        severity: event.severity,
        origin: event.origin,
        certainty: event.certainty,
        recoverable: event.recoverable,
        retryable: event.retryable,
        count,
        latest: event,
    };
}

/**
 * 警告の code から、どの段階で起きた問題かを決める。
 * @param code: apid.PlaybackErrorCode
 * @return PlaybackStage
 */
export function classifyPlaybackStage(code: apid.PlaybackErrorCode): PlaybackStage {
    switch (code) {
        case 'NETWORK_OFFLINE':
        case 'NETWORK_TIMEOUT':
        case 'PROXY_CONNECTION_LOST':
        case 'AUTH_SESSION_EXPIRED':
        case 'STREAM_LIMIT_REACHED':
        case 'SERVER_STORAGE_ERROR':
        case 'SERVER_RESOURCE_EXHAUSTED':
            return 'server-connection';
        case 'TUNER_BUSY':
        case 'TUNER_OPEN_FAILED':
        case 'BONDRIVER_NO_RESPONSE':
        case 'CHANNEL_TUNE_FAILED':
        case 'UPSTREAM_UNREACHABLE':
        case 'SOURCE_NO_DATA':
        case 'SOURCE_STALLED':
        case 'SOURCE_SCRAMBLED':
        case 'SOURCE_TS_ERROR':
        case 'SOURCE_DROP_DETECTED':
        case 'SOURCE_NO_VIDEO':
        case 'SOURCE_NO_AUDIO':
            return 'tuner-ts';
        case 'ENCODER_START_FAILED':
        case 'ENCODER_EXIT':
        case 'ENCODER_STALLED':
        case 'ENCODER_TOO_SLOW':
        case 'GPU_ENCODER_UNAVAILABLE':
        case 'STREAM_STARTED':
            return 'encoder';
        case 'HLS_PACKAGING_FAILED':
        case 'HLS_SEGMENT_TIMEOUT':
        case 'STREAM_FIRST_OUTPUT':
        case 'STREAM_STOPPED':
        case 'NETWORK_BANDWIDTH_LOW':
            return 'delivery';
        case 'CLIENT_CODEC_UNSUPPORTED':
        case 'CLIENT_MSE_ERROR':
        case 'CLIENT_DECODE_ERROR':
        case 'CLIENT_VIDEO_STALLED':
        case 'CLIENT_BUFFER_UNDERRUN':
        case 'CLIENT_AUTOPLAY_BLOCKED':
        case 'CLIENT_HEALTH':
            return 'client-decode';
        default:
            return 'other';
    }
}

/** よくある原因の日本語。辞書に無いものは診断の message をそのまま使う */
const CAUSE_LABELS: Partial<Record<apid.PlaybackErrorCode, string>> = {
    TUNER_BUSY: 'チューナーが使用中です',
    TUNER_OPEN_FAILED: 'チューナーを開けませんでした',
    CHANNEL_TUNE_FAILED: '放送波の受信 (チャンネル合わせ) に失敗しました',
    UPSTREAM_UNREACHABLE: '録画サーバー (Mirakurun 等) に接続できません',
    SOURCE_NO_DATA: '放送波のデータが届いていません',
    SOURCE_STALLED: '放送波の受信が止まっています',
    SOURCE_SCRAMBLED: '放送が暗号化されています',
    SOURCE_TS_ERROR: 'TS に誤りが多く見られます',
    SOURCE_DROP_DETECTED: 'TS のドロップ (欠落) を検出しました',
    SOURCE_NO_VIDEO: '映像ストリームが見つかりません',
    SOURCE_NO_AUDIO: '音声ストリームが見つかりません',
    ENCODER_START_FAILED: 'エンコーダを起動できませんでした',
    ENCODER_EXIT: 'エンコーダが異常終了しました',
    ENCODER_STALLED: 'エンコーダの出力が止まっています',
    ENCODER_TOO_SLOW: 'エンコードが実時間に追いついていません',
    GPU_ENCODER_UNAVAILABLE: 'GPU エンコーダを使えません',
    STREAM_LIMIT_REACHED: '同時配信数の上限に達しています',
    HLS_PACKAGING_FAILED: '配信用データの作成に失敗しました',
    HLS_SEGMENT_TIMEOUT: '配信データが届きません',
    SERVER_STORAGE_ERROR: 'サーバーのストレージに問題があります',
    SERVER_RESOURCE_EXHAUSTED: 'サーバーの資源が不足しています',
    CLIENT_CODEC_UNSUPPORTED: 'この端末では映像のコーデックに対応していません',
    CLIENT_MSE_ERROR: 'ブラウザの再生機能 (MSE) でエラーが起きました',
    CLIENT_DECODE_ERROR: '映像のデコードに失敗しました',
    CLIENT_VIDEO_STALLED: '映像が止まっています',
    CLIENT_BUFFER_UNDERRUN: '再生用のデータが不足しています',
    CLIENT_AUTOPLAY_BLOCKED: 'ブラウザが自動再生を止めています',
    NETWORK_OFFLINE: 'ネットワークに接続されていません',
    NETWORK_TIMEOUT: 'サーバーからの応答がありません',
    NETWORK_BANDWIDTH_LOW: '通信帯域が足りていません',
    PROXY_CONNECTION_LOST: 'プロキシ経由の接続が切れました',
    AUTH_SESSION_EXPIRED: 'ログインの期限が切れました',
    JIKKYO_CONNECTION_FAILED: '実況コメントに接続できません',
    JIKKYO_RENDER_STALLED: '実況コメントの描画が止まっています',
};

/**
 * 待機中の段階を、届いている最新の経過から推定する (推定なので確度は unknown)。
 * @param state: PlaybackDiagnosticState 現在の状態
 * @return PlaybackStage
 */
export function derivePlaybackProgressStage(state: PlaybackDiagnosticState): PlaybackStage {
    const latest = [...state.events].filter(event => event.generation === state.generation).sort(compareEvents).pop();
    if (latest === undefined) return 'server-connection';
    if (latest.errorCode === 'STREAM_FIRST_OUTPUT') return 'delivery';
    if (latest.errorCode === 'STREAM_STARTED') return 'encoder';
    if (latest.origin === 'tuner' || latest.origin === 'upstream' || latest.origin === 'source') return 'tuner-ts';

    return 'encoder';
}

/**
 * 画面に出す状態表示を決める。
 * - 現在の世代に未解消の警告 (jikkyo 以外) があれば、その先頭 1 件
 * - 警告が無く、待機が閾値を超えたら「配信の開始を待っています」
 * - それ以外は null (既存の読み込み表示のまま)
 * @param state: PlaybackDiagnosticState 現在の状態
 * @param options: { waitingSince: 待機の開始時刻 (ms) | null; now: 現在時刻 (ms); thresholdMs?: 待機の閾値 }
 * @return PlaybackStatusView | null
 */
export function derivePlaybackStatusView(
    state: PlaybackDiagnosticState,
    options: { waitingSince: number | null; now: number; thresholdMs?: number },
): PlaybackStatusView | null {
    // 実況の警告は映像の状態表示に出さない (コメント側の表示に任せる)
    const threshold = options.thresholdMs ?? PLAYBACK_WAIT_NOTICE_MS;
    const waited = options.waitingSince !== null && options.now - options.waitingSince >= threshold;
    const issue = deriveActivePlaybackIssues(state).find(item => item.origin !== 'jikkyo' && (item.severity === 'error' || waited));
    if (issue !== undefined) {
        const stage = classifyPlaybackStage(issue.errorCode);
        return {
            key: `issue:${issue.errorCode}`,
            kind: 'issue',
            stage,
            stageLabel: PLAYBACK_STAGE_LABELS[stage],
            title: issue.latest.message,
            causeLabel: CAUSE_LABELS[issue.errorCode] ?? null,
            certaintyLabel: PLAYBACK_CERTAINTY_LABELS[issue.certainty],
            recoveryLabel: issue.recoverable ? '自動で復旧を試みています' : '自動では復旧しません',
            retryable: issue.retryable,
            count: issue.count,
            errorCode: issue.errorCode,
        };
    }

    if (waited) {
        const stage = derivePlaybackProgressStage(state);
        return {
            key: `waiting:${stage}`,
            kind: 'waiting',
            stage,
            stageLabel: PLAYBACK_STAGE_LABELS[stage],
            title: '映像の準備に時間がかかっています',
            causeLabel: null,
            certaintyLabel: PLAYBACK_CERTAINTY_LABELS.unknown,
            recoveryLabel: '配信の開始を待っています',
            retryable: true,
            count: 0,
            errorCode: null,
        };
    }

    return null;
}

/**
 * クライアント側で観測した警告を履歴へ足すためのイベントを作る。
 * 観測値 (固まり時間など) は confirmed、推定は likely。sequence は負数にして、サーバの採番と衝突させない。
 * @param state: PlaybackDiagnosticState 現在の状態
 * @param input: 観測内容
 * @return PlaybackDiagnosticEventLike
 */
export function createClientPlaybackDiagnostic(
    state: PlaybackDiagnosticState,
    input: {
        errorCode: apid.PlaybackErrorCode;
        origin?: apid.PlaybackDiagnosticOrigin;
        severity: apid.PlaybackDiagnosticSeverity;
        certainty: apid.PlaybackDiagnosticCertainty;
        message: string;
        recoverable: boolean;
        retryable: boolean;
        resolved: boolean;
        timestamp: number;
    },
    localSequence: number,
): PlaybackDiagnosticEventLike {
    return {
        playbackSessionId: state.playbackSessionId ?? '',
        generation: state.generation,
        streamId: null,
        backendId: null,
        sequence: -localSequence,
        timestamp: input.timestamp,
        origin: input.origin ?? 'client',
        severity: input.severity,
        certainty: input.certainty,
        errorCode: input.errorCode,
        message: input.message,
        recoverable: input.recoverable,
        retryable: input.retryable,
        resolved: input.resolved,
    };
}
