/**
 * キャプチャ API の業務エラー (文字列コード) を HTTP ステータスへ振り分ける。純粋関数
 */

export interface CaptureHttpError {
    code: number;
    message: string;
}

const ERROR_MAP: Record<string, CaptureHttpError> = {
    CaptureIsNull: { code: 404, message: 'capture is not found' },
    CaptureFileIsNull: { code: 404, message: 'capture file is not found' },
    CaptureTooLarge: { code: 413, message: 'capture image is too large' },
    CaptureUnsupportedImage: { code: 415, message: 'only JPEG and PNG images are supported' },
    CaptureAlreadyExists: { code: 409, message: 'the same image is already registered by another user' },
    CaptureTagTooLong: { code: 400, message: 'tag is too long' },
    CaptureTagTooMany: { code: 400, message: 'too many tags' },
    CaptureCaptionTextTooLong: { code: 400, message: 'caption text is too long' },
};

/**
 * 業務エラーのメッセージから HTTP 応答を決める。未知のメッセージは null (500 扱い)
 * @param message: string
 * @return CaptureHttpError | null
 */
export const resolveCaptureHttpError = (message: string): CaptureHttpError | null => {
    return Object.prototype.hasOwnProperty.call(ERROR_MAP, message) ? ERROR_MAP[message] : null;
};
