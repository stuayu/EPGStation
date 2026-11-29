/**
 * リクエスト処理中のエラーを、ログと応答に出してよい情報だけへ絞る。
 * body-parser の SyntaxError は受信した本文そのもの (`body`) を持つため、そのまま出すと
 * 認証情報などの秘密値がログや応答へ漏れる。ここでは本文・入力値を一切含めない。
 */
export interface SafeRequestError {
    status: number;
    type: string | null;
    message: string;
    /** 入力検証エラーの内訳 (どの項目がなぜ不正か)。入力値そのものは含まない */
    errors?: { path?: string; location?: string; message: string }[];
}

/** body-parser 等が付けるエラー種別のうち、利用者に返してよいもの */
const KNOWN_TYPES = new Set([
    'entity.parse.failed',
    'entity.too.large',
    'encoding.unsupported',
    'charset.unsupported',
    'request.aborted',
    'request.size.invalid',
    'stream.encoding.set',
]);

/**
 * express-openapi の入力検証エラーから、項目名と理由だけを取り出す (入力値は落とす)
 * @param err 任意のエラー
 * @return { path, location, message }[]
 */
const toSafeValidationErrors = (err: unknown): { path?: string; location?: string; message: string }[] => {
    const list = typeof err === 'object' && err !== null ? (err as { errors?: unknown }).errors : null;
    if (Array.isArray(list) === false) {
        return [];
    }

    return (list as unknown[]).slice(0, 20).flatMap(e => {
        if (typeof e !== 'object' || e === null) return [];
        const v = e as { path?: unknown; location?: unknown; message?: unknown };
        if (typeof v.message !== 'string') return [];

        return [
            {
                ...(typeof v.path === 'string' ? { path: v.path } : {}),
                ...(typeof v.location === 'string' ? { location: v.location } : {}),
                message: v.message,
            },
        ];
    });
};

/**
 * @param err 任意のエラー
 * @return SafeRequestError 本文・入力値を含まない要約
 */
export const toSafeRequestError = (err: unknown): SafeRequestError => {
    const e = (typeof err === 'object' && err !== null ? err : {}) as {
        status?: unknown;
        statusCode?: unknown;
        type?: unknown;
        code?: unknown;
    };
    // multer のサイズ超過は status を持たないので 413 に揃える
    if (e.code === 'LIMIT_FILE_SIZE') {
        return { status: 413, type: 'entity.too.large', message: 'Request body too large' };
    }
    const rawStatus = typeof e.status === 'number' ? e.status : typeof e.statusCode === 'number' ? e.statusCode : 400;
    const status = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 400;
    const type = typeof e.type === 'string' && KNOWN_TYPES.has(e.type) ? e.type : null;
    // メッセージは本文を含みうる (JSON.parse の SyntaxError は入力の一部を含む) ため、種別から固定文言を作る
    const message =
        type === 'entity.parse.failed'
            ? 'Invalid JSON body'
            : type === 'entity.too.large'
              ? 'Request body too large'
              : type !== null
                ? `Invalid request (${type})`
                : 'Invalid request';
    const errors = toSafeValidationErrors(err);
    if (errors.length > 0) {
        return { status, type, message, errors };
    }
    return { status, type, message };
};

/**
 * express-openapi の検証エラーをログ用に要約する (入力値 `value` / `data` は含めない)
 * @param openApi express-openapi のエラー
 * @return Record<string, unknown>
 */
export const toSafeOpenApiErrorLog = (openApi: unknown): Record<string, unknown> => {
    if (typeof openApi !== 'object' || openApi === null) {
        return { message: 'OpenAPI validation error' };
    }
    const o = openApi as { path?: unknown; errorCode?: unknown; location?: unknown; message?: unknown };
    return {
        path: typeof o.path === 'string' ? o.path : undefined,
        errorCode: typeof o.errorCode === 'string' ? o.errorCode : undefined,
        location: typeof o.location === 'string' ? o.location : undefined,
        message: typeof o.message === 'string' ? o.message : 'OpenAPI validation error',
    };
};
