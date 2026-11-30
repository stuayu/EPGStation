/**
 * トル数の「未設定 / 無効 / 取得失敗」時に出す案内文と、設定画面への導線を決める純粋関数。
 * 画面 (ランキング・人気番組ウィジェット・番組表のトル数ダイアログ) はここを通すため、
 * 文言と導線の条件を 1 か所に揃える。
 */

/** 設定 > サーバー設定 の「設定ファイル」タブで、トル数の項目だけを絞り込んで開く導線 */
export const TORU_SETTINGS_LINK_TO = Object.freeze({
    path: '/settings/system',
    query: Object.freeze({ tab: 'config', keyword: 'トル数' }),
});

/**
 * 状態に応じた案内を返す。
 * @param {{ enabled: boolean, setupState?: string } | null | undefined} status トル数の状態 (未取得は null)
 * @param {boolean} canOpenSettings 利用者がサーバー設定を開けるか (管理者かつ機能有効)
 * @return {{ message: string, linkText: string | null, linkTo: object | null } | null} 案内が不要なら null
 */
export function resolveToruSetupGuide(status, canOpenSettings) {
    if (!status || typeof status !== 'object') return null;
    const state = resolveSetupState(status);
    if (state === 'ready') return null;
    if (state === 'unconfigured') {
        return canOpenSettings === true
            ? {
                  message: 'トル数の認証情報が未設定のため表示できません。サーバー設定で入力してください。',
                  linkText: 'サーバー設定を開く',
                  linkTo: TORU_SETTINGS_LINK_TO,
              }
            : {
                  message: 'トル数の認証情報が未設定のため表示できません。管理者が設定すると表示されます。',
                  linkText: null,
                  linkTo: null,
              };
    }
    // disabled: 利用者が無効にしている。管理者なら設定画面で有効にできる
    return canOpenSettings === true
        ? { message: 'トル数機能は無効になっています。', linkText: 'サーバー設定を開く', linkTo: TORU_SETTINGS_LINK_TO }
        : { message: 'トル数機能は無効になっています。', linkText: null, linkTo: null };
}

/**
 * 取得失敗時に設定画面への導線だけを返す (認証情報の誤りの可能性があるため確認を促す)。
 * @param {boolean} canOpenSettings
 * @return {{ linkText: string, linkTo: object } | null}
 */
export function resolveToruErrorLink(canOpenSettings) {
    return canOpenSettings === true ? { linkText: 'トル数の設定を確認', linkTo: TORU_SETTINGS_LINK_TO } : null;
}

/**
 * setupState が無い古い応答は enabled の値で判定する (enabled=false は無効扱い)
 * @param {{ enabled: boolean, setupState?: string }} status
 * @return {'ready' | 'disabled' | 'unconfigured'}
 */
function resolveSetupState(status) {
    if (status.setupState === 'ready' || status.setupState === 'disabled' || status.setupState === 'unconfigured') {
        return status.setupState;
    }
    return status.enabled === false ? 'disabled' : 'ready';
}
