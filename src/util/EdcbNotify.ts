/**
 * EDCB (EpgTimerSrv) の通知 (CtrlCmd の通知取得。参照: NotifyUpdate) を、画面に出す種類・重大度・メッセージへ変える。
 * 副作用がなく、テストしやすいよう独立させている
 */

export type EdcbNotifyLevel = 'info' | 'warn' | 'error';
export type EdcbServerStatus = 'normal' | 'recording' | 'epgcap' | 'unknown';

export interface EdcbNotifyInput {
    notifyId: number;
    param1: number;
    param4: string;
    param5: string;
    param6: string;
}

export interface EdcbNotifyDescription {
    /** 画面に出す種類の名前 */
    kind: string;
    /** メッセージ (EDCB のログ用メッセージ。無ければ種類から作る) */
    message: string;
    level: EdcbNotifyLevel;
    /** 予約情報の更新など、頻繁で一覧に出すと邪魔なもの (既定では隠す) */
    minor: boolean;
}

/** 通知の種類 (参照: NotifyUpdate) */
export const EDCB_NOTIFY_KINDS: { [id: number]: { kind: string; minor: boolean } } = {
    1: { kind: 'EPG データ更新', minor: true },
    2: { kind: '予約情報の更新', minor: true },
    3: { kind: '録画済み情報の更新', minor: true },
    4: { kind: '自動予約の更新', minor: true },
    5: { kind: '自動予約 (プログラム) の更新', minor: true },
    51: { kind: '設定の更新', minor: true },
    100: { kind: '状態の変化', minor: false },
    101: { kind: '録画の準備', minor: false },
    102: { kind: '録画の開始', minor: false },
    103: { kind: '録画の終了', minor: false },
    104: { kind: '録画中の追従', minor: false },
    105: { kind: '追従', minor: false },
    106: { kind: 'EPG 取得の準備', minor: false },
    107: { kind: 'EPG 取得の開始', minor: false },
    108: { kind: 'EPG 取得の終了', minor: false },
};

/** SRV_STATUS (100) の param1 を状態へ */
export const resolveEdcbServerStatus = (param1: number): EdcbServerStatus => {
    switch (param1) {
        case 0:
            return 'normal';
        case 1:
            return 'recording';
        case 2:
            return 'epgcap';
        default:
            return 'unknown';
    }
};

const SERVER_STATUS_TEXT: { [status in EdcbServerStatus]: string } = {
    normal: '通常',
    recording: '録画中',
    epgcap: 'EPG 取得中',
    unknown: '不明',
};

/** 失敗・異常を表す語 (チューナーのオープン失敗など。EDCB のメッセージは日本語) */
const ERROR_PATTERN = /失敗|エラー|できません|できなかった|見つかりません|開けません|不足|異常|error|fail|cannot|unable/i;
/** 注意すべきだが失敗ではない語 */
const WARN_PATTERN = /警告|遅延|ドロップ|中断|キャンセル|スキップ|延長|warn/i;

/**
 * 通知を画面向けに説明する
 * @param info: EdcbNotifyInput
 * @return EdcbNotifyDescription
 */
export const describeEdcbNotify = (info: EdcbNotifyInput): EdcbNotifyDescription => {
    const known = EDCB_NOTIFY_KINDS[info.notifyId];
    const kind = known?.kind ?? `通知 (${info.notifyId})`;
    const rawMessage = [info.param4, info.param5, info.param6].map(text => (text ?? '').trim()).find(text => text !== '') ?? '';

    let message = rawMessage;
    if (info.notifyId === 100) {
        message = `EDCB の状態: ${SERVER_STATUS_TEXT[resolveEdcbServerStatus(info.param1)]}`;
    } else if (message === '') {
        message = kind;
    }

    let level: EdcbNotifyLevel = 'info';
    if (ERROR_PATTERN.test(rawMessage) === true) {
        level = 'error';
    } else if (info.notifyId === 104 || info.notifyId === 105 || WARN_PATTERN.test(rawMessage) === true) {
        level = 'warn';
    }

    // 失敗や異常を示す通知は、種類が予約更新などの「目立たない」ものでも隠さない
    const minor = (known?.minor ?? false) === true && level === 'info';

    return { kind, message, level, minor };
};
