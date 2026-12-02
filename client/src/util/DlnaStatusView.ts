import type * as apid from '../../../api';

/**
 * DLNA 機能の状態 (GET /api/dlna/status) を画面の出し分けと説明文へ変換する純粋関数群。
 * capability (dtcpSink / dtcpSource) はサーバの resolveDlnaCapability (src/model/dlna/capability/DlnaCapability.ts) の
 * 結果が GET /api/dlna/status に載るため、それを優先する。載っていない古い応答だけ同じ判定をここで再現する。
 */

/** 画面の表示モード */
export type DlnaViewMode = 'loading' | 'disabled' | 'error' | 'ready';

/** 1 つの capability の状態 */
export interface DlnaCapabilityItemView {
    enabled: boolean;
    /** 使えないときの利用者向け理由。使えるなら null */
    reason: string | null;
}

/** DLNA の capability (受信 = 機器から取り込む / 送信 = EPGStation から機器へ) */
export interface DlnaCapabilityView {
    sink: DlnaCapabilityItemView;
    source: DlnaCapabilityItemView;
}

/** 無効時に案内する設定手順 (config.yml の既定値は false) */
export const DLNA_SETUP_STEPS: readonly string[] = [
    'Python 3.13 以上を用意し、dlna-sidecar/README.md の手順で pydtcpip を入れた venv を作ります。',
    'config/config.yml の dlna.enabled を true にし、pythonPath に venv の Python の絶対パスを指定します。',
    'Operator を再起動します (設定の変更は再起動後に反映されます)。',
    '保護録画 (DTCP-IP) を扱う場合は、システム設定の「DLNA / DTCP-IP」で利用権限のある機器証明書と秘密鍵を登録します。',
];

/**
 * 表示モードを決める。status が無く取得に失敗していれば error、無効なら disabled
 * @param status: apid.DlnaStatus | null
 * @param loadFailed: boolean 状態の取得が失敗したか
 * @return DlnaViewMode
 */
export const resolveDlnaViewMode = (status: apid.DlnaStatus | null, loadFailed: boolean): DlnaViewMode => {
    if (status === null) {
        return loadFailed === true ? 'error' : 'loading';
    }
    if (status.enabled !== true || status.state === 'disabled') {
        return 'disabled';
    }

    return 'ready';
};

/**
 * 受信・送信の capability を決める。サーバが返した capability (GET /api/dlna/status) があればそれを優先し、
 * 無い応答 (古いサーバ) だけ状態から再現する。
 * 再現側の送信は pydtcpip が受信専用のため常に利用不可 (保護コンテンツの Source 実装が無い)
 * @param status: apid.DlnaStatus | null
 * @return DlnaCapabilityView
 */
export const resolveDlnaCapabilityView = (status: apid.DlnaStatus | null): DlnaCapabilityView => {
    const server = status?.capability;
    if (server !== undefined && server !== null) {
        return {
            sink: { enabled: server.dtcpSink === true, reason: server.dtcpSinkReason?.message ?? null },
            source: { enabled: server.dtcpSource === true, reason: server.dtcpSourceReason?.message ?? null },
        };
    }

    return resolveDlnaCapabilityViewFromStatus(status);
};

/**
 * サーバの capability が無いときの再現 (サーバの resolveDlnaCapability と同じ判定)
 * @param status: apid.DlnaStatus | null
 * @return DlnaCapabilityView
 */
const resolveDlnaCapabilityViewFromStatus = (status: apid.DlnaStatus | null): DlnaCapabilityView => {
    let sinkReason: string | null = null;
    if (status === null) {
        sinkReason = 'DLNA の状態を取得できていないため、保護録画を受信できません';
    } else if (status.enabled !== true || status.state === 'disabled') {
        sinkReason = 'DLNA 機能が無効のため、保護録画を受信できません';
    } else if (status.sidecarRunning !== true) {
        sinkReason = 'DLNA sidecar が起動していないため、保護録画を受信できません';
    } else if (status.dtcpCredentialsConfigured !== true) {
        sinkReason = 'DTCP-IP の認証情報が設定されていないため、保護録画を受信できません';
    }

    return {
        sink: { enabled: sinkReason === null, reason: sinkReason },
        source: {
            enabled: false,
            reason: 'EPGStation から機器への保護コンテンツの送信は未実装です (pydtcpip は受信専用で、送信の実装がありません)',
        },
    };
};

/**
 * sidecar の状態を利用者向けの日本語にする
 * @param state: string apid.DlnaStatus.state
 * @return string
 */
export const describeDlnaSidecarState = (state: string): string => {
    switch (state) {
        case 'running':
            return '動作中';
        case 'starting':
            return '起動中';
        case 'stopped':
            return '停止中';
        case 'error':
            return 'エラー';
        case 'disabled':
            return '無効';
        default:
            return '不明';
    }
};

/**
 * 機器探索の結果を通知文にする
 * @param result: apid.DlnaDiscoverResult
 * @return string
 */
export const describeDlnaDiscoverResult = (result: apid.DlnaDiscoverResult): string => {
    let text = `機器を ${result.foundCount} 台見つけました (新規・更新 ${result.updatedCount} 台、オフライン ${result.offlineCount} 台)`;
    if (result.describeFailedCount > 0) {
        text += `。説明の取得に失敗し探索時の情報で代用した機器が ${result.describeFailedCount} 台あります`;
    }

    return text;
};

/** 同期結果の通知 (色と文言) */
export interface DlnaSyncMessage {
    color: 'success' | 'warning' | 'error';
    text: string;
}

/**
 * 同期結果を通知にする。completed = 全件 / partial = 途中まで (上限・時間切れ) / failed = 機器の応答で中断
 * @param result: apid.DlnaSyncResult
 * @return DlnaSyncMessage
 */
export const describeDlnaSyncResult = (result: apid.DlnaSyncResult): DlnaSyncMessage => {
    const reason = result.reason === null ? '' : `（${result.reason}）`;
    if (result.status === 'completed') {
        return {
            color: 'success',
            text: `同期しました (追加 ${result.addedCount} / 更新 ${result.updatedCount} / 変更なし ${result.unchangedCount} / 見えなくなった ${result.staleCount})`,
        };
    }
    if (result.status === 'partial') {
        return { color: 'warning', text: `途中まで同期しました${reason}。全件を確認するには同期をやり直してください` };
    }

    return { color: 'error', text: `同期に失敗しました${reason}` };
};

/** 機器記述 URL の入力の検証結果。ok なら送る値 (前後の空白を除いたもの) を返す */
export type DlnaDeviceLocationResult = { ok: true; location: string } | { ok: false; message: string };

/**
 * 手動登録する機器記述 URL の入力を検証する (サーバの検証の前の、入力ミスを早く知らせるための確認)。
 * 私的アドレスかどうかはサーバが DNS の解決結果で判断する。
 * @param text: string 入力
 * @return DlnaDeviceLocationResult
 */
export const parseDlnaDeviceLocation = (text: string): DlnaDeviceLocationResult => {
    const location = text.trim();
    if (location === '') {
        return { ok: false, message: '機器記述の URL を入力してください' };
    }
    if (location.length > 2048) {
        return { ok: false, message: 'URL が長すぎます' };
    }
    try {
        const url = new URL(location);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            return { ok: false, message: 'URL は http:// または https:// で始めてください' };
        }
        if (url.hostname === '') {
            return { ok: false, message: 'URL にホスト名または IP アドレスがありません' };
        }
        if (url.username !== '' || url.password !== '') {
            return { ok: false, message: 'URL にユーザー名・パスワードを含めないでください' };
        }
    } catch {
        return { ok: false, message: 'URL の形式が正しくありません (例: http://192.168.0.20:8080/description.xml)' };
    }

    return { ok: true, location };
};

/**
 * 機器の手動登録の結果を通知の文言にする
 * @param result: apid.DlnaRegisterDeviceResult
 * @return string
 */
export const describeDlnaRegisterResult = (result: apid.DlnaRegisterDeviceResult): string => {
    return result.created === true
        ? `機器「${result.device.friendlyName}」を登録しました`
        : `機器「${result.device.friendlyName}」は登録済みのため、情報を更新しました`;
};

/**
 * 機器の手動登録の失敗を利用者向けの文言にする。機器の URL・サーバの詳細は含めない
 * @param status: number | null HTTP ステータス (応答が無ければ null)
 * @return string
 */
export const describeDlnaRegisterFailure = (status: number | null): string => {
    switch (status) {
        case 400:
            return 'この URL は登録できません。機器と同じネットワーク (私的アドレス) の機器記述 URL を指定してください';
        case 409:
            return 'DLNA 機能が無効です';
        case 502:
            return '機器記述を取得できませんでした。URL と機器の電源・ネットワークを確認してください';
        case 503:
            return 'DLNA の通信用プロセスが利用できません';
        default:
            return '機器を登録できませんでした';
    }
};
