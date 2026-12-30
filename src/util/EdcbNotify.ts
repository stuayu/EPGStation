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
const ERROR_PATTERN =
    /失敗|エラー|できません|できなかった|見つかりません|開けません|不足|異常|error|fail|cannot|unable/i;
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
    const rawMessage =
        [info.param4, info.param5, info.param6].map(text => (text ?? '').trim()).find(text => text !== '') ?? '';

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

// -----------------------------------------------------------------------------
// 録画済み情報 (録画結果) の状態
// -----------------------------------------------------------------------------

export interface EdcbRecStatusDescription {
    level: EdcbNotifyLevel;
    /** 状態の短い名前 (一覧のチップ用) */
    label: string;
}

/**
 * EDCB の録画結果の状態 (RecFileInfo.recStatus) の分類。EDCB の録画結果に付くコメントは状態ごとに決まっており、
 * 実機で確認した対応 (1 録画終了 / 3 録画中にキャンセル / 4 次の予約のためキャンセル / 5 録画時間に未起動 /
 * 6 開始時間変更 / 7 チューナー不足 / 9 番組情報を確認できず / 11 空き容量不足で別フォルダ /
 * 12 録画開始処理に失敗 / 13 一部のみ録画 / 15 ファイル保存で致命的エラー) を使う。未知の状態は
 * コメントに失敗を表す語があれば error
 * @param recStatus: number
 * @param comment: string
 * @return EdcbRecStatusDescription
 */
export const describeEdcbRecStatus = (recStatus: number, comment: string): EdcbRecStatusDescription => {
    switch (recStatus) {
        case 1:
            return { level: 'info', label: '正常' };
        case 6:
            return { level: 'info', label: '開始時間変更' };
        case 3:
            return { level: 'warn', label: '途中でキャンセル' };
        case 4:
            return { level: 'warn', label: '次の予約のためキャンセル' };
        case 5:
            return { level: 'warn', label: '未起動の可能性' };
        case 9:
            return { level: 'warn', label: '番組情報を確認できず' };
        case 11:
            return { level: 'warn', label: '別フォルダへ保存' };
        case 13:
            return { level: 'warn', label: '一部のみ録画' };
        case 7:
            return { level: 'error', label: 'チューナー不足' };
        case 12:
            return { level: 'error', label: '録画開始に失敗' };
        case 15:
            return { level: 'error', label: '保存でエラー' };
        default:
            return {
                level: ERROR_PATTERN.test(comment) === true ? 'error' : 'info',
                label: comment !== '' ? comment : `状態 ${recStatus}`,
            };
    }
};
