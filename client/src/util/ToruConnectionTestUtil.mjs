/**
 * トル数の接続テストの入力と結果の表示を決める純粋関数。
 * 画面は資格情報の値を表示・ログに出さず、結果の種類と理由だけを文言にする。
 */

/** 接続テストへ送る 6 項目 (設定の path の末尾) */
export const TORU_TEST_CREDENTIAL_KEYS = Object.freeze([
    'username',
    'password',
    'mobileIdAuth',
    'userId',
    'deviceId',
    'version',
]);

/**
 * 画面で見えている値から接続テストの入力を作る。
 * 値が無い (undefined) 項目は送らず、サーバー側で保存済みの値を使わせる。
 * @param {Array<{ path: string }>} fields トル数セクションの入力欄
 * @param {(field: { path: string }) => unknown} read 項目の表示値 (伏せ字・入力中の値)
 * @return {Record<string, string>} 送信する入力
 */
export function buildToruTestCredentials(fields, read) {
    const body = {};
    for (const field of fields ?? []) {
        const key = typeof field?.path === 'string' ? field.path.replace(/^torne\./u, '') : '';
        if (!TORU_TEST_CREDENTIAL_KEYS.includes(key)) continue;
        const value = read(field);
        if (typeof value === 'string') body[key] = value;
    }
    return body;
}

const RESULT_REASON_TEXT = Object.freeze({
    ok: '接続できました。',
    credentials_rejected: '認証に失敗しました。ユーザー名・パスワードなどの値を確認してください。',
    timeout: '応答がありませんでした。時間をおいて再実行してください。',
    connection_failed: 'Torne に接続できませんでした。ネットワークを確認してください。',
    http_error: 'Torne がエラーを返しました。時間をおいて再実行してください。',
    invalid_response: '想定しない応答でした。認証情報を確認し、時間をおいて再実行してください。',
});

/**
 * 接続テストの応答を表示用に変換する。
 * @param {{ result: string, reason: string }} response API の応答
 * @return {{ type: 'success' | 'error', text: string }}
 */
export function describeToruTestResult(response) {
    const reason = typeof response?.reason === 'string' && response.reason in RESULT_REASON_TEXT ? response.reason : 'connection_failed';
    return {
        type: response?.result === 'success' ? 'success' : 'error',
        text: RESULT_REASON_TEXT[reason],
    };
}

/**
 * 接続テストの API 呼び出しが失敗したときの表示。例外の文面は使わず、HTTP の状態だけで決める。
 * @param {number | null} status HTTP 状態。取れないときは null
 * @return {{ type: 'error', text: string }}
 */
export function describeToruTestError(status) {
    if (status === 400) return { type: 'error', text: '認証情報を入力してください。' };
    if (status === 403) return { type: 'error', text: '接続テストは管理者だけが実行できます。認証が無効な環境では実行できません。' };
    if (status === 429) return { type: 'error', text: '続けて実行できません。少し待ってから再実行してください。' };
    return { type: 'error', text: '接続テストを実行できませんでした。' };
}
