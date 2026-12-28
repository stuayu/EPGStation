/**
 * 認証が不要なパスの判定。
 * ログイン画面自体を表示できないと詰むため、クライアントの静的ファイルと
 * 認証まわりのエンドポイントだけは素通しする。
 * パス判定はテストしやすいよう純粋関数として切り出す
 */

// 認証なしでアクセスできる API パス (subDirectory と /api を除いた後の値で判定する)
const PUBLIC_API_PATHS: ReadonlySet<string> = new Set([
    '/auth',
    '/auth/login',
    '/auth/logout',
    '/auth/setup',
    // バージョン表記はログイン画面でも出せるようにする
    '/version',
]);

// 配下すべてを認証なしで通すパス接頭辞。
// 外部 ID プロバイダ (SSO) の認可リダイレクトとコールバックは、
// ログイン前 = セッションが無い状態で必ず通るためここに含める必要がある
// (`/auth/users` などの管理 API は接頭辞が異なるので巻き込まれない)
const PUBLIC_API_PREFIXES: readonly string[] = ['/auth/oauth'];

/**
 * 認証なしで通してよいリクエストか
 * @param pathname: string API のベース (/api) を除いたパス。例: '/auth/login'
 * @return boolean
 */
export const isPublicApiPath = (pathname: string): boolean => {
    if (typeof pathname !== 'string' || pathname === '') return false;
    // 末尾スラッシュとクエリの揺れを吸収する
    const normalized = pathname.split('?')[0].replace(/\/+$/u, '');
    const target = normalized === '' ? '/' : normalized;
    if (PUBLIC_API_PATHS.has(target) === true) return true;

    return PUBLIC_API_PREFIXES.some(prefix => target === prefix || target.startsWith(`${prefix}/`));
};

/**
 * 匿名アクセスを許可できる安全な HTTP メソッドか
 * @param method: string HTTP メソッド
 * @return boolean
 */
export const isSafeAnonymousMethod = (method: string): boolean => {
    return method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
};

/**
 * 認証 payload が無い API リクエストを通してよいか
 * @param method: string HTTP メソッド
 * @param anonymousAllowed: boolean 匿名アクセス設定
 * @param isAdminRequest: boolean 管理者 API か
 * @return boolean
 */
export const isAnonymousApiRequestAllowed = (
    method: string,
    anonymousAllowed: boolean,
    isAdminRequest: boolean,
): boolean => {
    return anonymousAllowed === true && isSafeAnonymousMethod(method) && isAdminRequest === false;
};

// 外部プレイヤー (VLC / Infuse) や IPTV クライアントが直接開く再生 API。
// Cookie を送れないため、クエリのアクセストークンでも認証できるようにする。
// 管理 API と同じ配下にあるため、接頭辞ではなく再生用途のルートを個別に列挙する。
const MEDIA_API_ROUTES: readonly RegExp[] = [
    /^\/videos\/\d+\/?$/u,
    /^\/videos\/\d+\/playlist\/?$/u,
    /^\/iptv\/(?:channel\.m3u8|epg\.xml)\/?$/u,
    /^\/streams\/live\/\d+\/(?:hls|mp4|webm|m2ts|m2tsll|aac)\/?$/u,
    /^\/streams\/live\/\d+\/m2ts\/playlist\/?$/u,
    /^\/streams\/recorded\/\d+\/(?:hls|mp4|webm|m2tsll|aac)\/?$/u,
];

/**
 * クエリのアクセストークンでも認証を通してよいパスか
 * @param method: string HTTP メソッド
 * @param pathname: string API のベース (/api) を除いたパス
 * @return boolean
 */
export const isMediaApiPath = (method: string, pathname: string): boolean => {
    if (typeof method !== 'string' || typeof pathname !== 'string' || pathname === '') return false;
    if (method !== 'GET' && method !== 'HEAD') return false;
    const normalized = pathname.split('?')[0].replace(/\/+$/u, '');

    return MEDIA_API_ROUTES.some(route => route.test(normalized));
};

/**
 * システム管理者 (role: 'admin') だけが呼べる API のパス接頭辞。
 * 設定変更・ユーザー管理・バージョン更新など、システム全体に影響する操作を対象にする
 */
const ADMIN_API_PREFIXES: readonly string[] = [
    // システム設定 (連携トークン・通知先・ログレベルなど)
    '/settings',
    // システム共通のダッシュボード標準レイアウト (公開前下書き・履歴を含む)
    '/dashboard/layouts/system',
    '/dtcp',
    // ログインユーザーの管理
    '/auth/users',
    // バージョン更新の実行
    '/update',
    // ログ閲覧 (設定値や環境情報が出るため管理者限定にする)
    '/logs',
    // トル数の接続テスト (Torne へ認証を試すため、管理者だけに許す)
    '/schedules/toru-test',
    // 放送回コメントの修復 (シリーズ全体の書き換えとロールバック)
    '/series/comment-repair',
    // 既存録画の自動メタデータ修復 (話数・放送回の一括補完。録画の書き換えを伴う)
    '/series/repair',
    // 録画品質の自動検査 (ファイルの検査と検査結果の書き込み。ffprobe の負荷を伴う)
    '/series/quality-inspection',
    '/power/cancel',
    '/backends',
    // EDCB 連携 (別の録画システムの予約と録画パスを返し、予約と録画を書き換える)
    '/edcb',
    // キャプチャ DB の再構築 (保存先の全走査と一括登録。他人の画像を含む DB 全体に影響する)
    '/captures/rebuild',
    // レコーダーとの転送ジョブ (Move / ダビング受信) の操作
    '/transfers',
];

/**
 * 参照はログイン利用者に許し、実行 (読み取り以外のメソッド) だけを管理者に限る API。
 * Express は ID 部分を復号して受け取る (%31 は 1) ので、数字ではなく 1 区切り全体で照合する
 */
const ADMIN_WRITE_API_ROUTES: readonly RegExp[] = [/^\/recording-results\/[^/]+\/continuation-merge$/u];

/**
 * ログインが必要な API のパス接頭辞 (管理者でなくてよいが、匿名アクセスは許可しない)。
 * 外部機器 (DLNA) の機器・録画一覧と再生は、利用者の LAN の録画 (保護録画を含む) を扱うため、匿名アクセスの設定にかかわらずログインを要求する
 */
const LOGIN_REQUIRED_API_PREFIXES: readonly string[] = ['/dlna'];

/**
 * ログインが必要な API か (匿名アクセスを許可しない)。管理者権限は要らない
 * @param pathname: string API のベース (/api) を除いたパス
 * @return boolean
 */
export const isLoginRequiredApiPath = (pathname: string): boolean => {
    if (typeof pathname !== 'string' || pathname === '') return false;
    const normalized = pathname.split('?')[0].replace(/\/+$/u, '');
    return LOGIN_REQUIRED_API_PREFIXES.some(prefix => normalized === prefix || normalized.startsWith(`${prefix}/`));
};

/**
 * システム管理者権限が必要な API か
 * @param pathname: string API のベース (/api) を除いたパス
 * @param method: string HTTP メソッド
 * @return boolean
 */
export const isAdminApiPath = (pathname: string, method: string = 'GET'): boolean => {
    if (typeof pathname !== 'string' || pathname === '') return false;
    const normalized = pathname.split('?')[0].replace(/\/+$/u, '');
    if (!isSafeAnonymousMethod(method) && ADMIN_WRITE_API_ROUTES.some(route => route.test(normalized))) return true;
    return ADMIN_API_PREFIXES.some(prefix => normalized === prefix || normalized.startsWith(`${prefix}/`));
};

/**
 * リクエスト URL から API のパス部分を取り出す。API 以外のリクエストなら null。
 * Express のルーティングは大文字小文字を区別しないので、同じ基準で判定して小文字で返す
 * @param url: string リクエストの URL (subDirectory を含む)
 * @param apiBase: string API のベースパス (例: '/api' / '/epg/api')
 * @return string | null
 */
export const toApiPath = (url: string, apiBase: string): string | null => {
    if (typeof url !== 'string') return null;
    const pathname = url.split('?')[0].toLowerCase();
    const base = apiBase.replace(/\/+$/u, '').toLowerCase();
    if (pathname === base) return '/';
    if (pathname.startsWith(`${base}/`) === false) return null;
    return pathname.slice(base.length);
};
