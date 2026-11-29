/**
 * 放送回コメントの修復 API の業務エラー (文字列コード) を HTTP ステータスへ対応づける。
 * 対応が無いメッセージは null を返し、呼び出し側で 500 として扱う
 * @param message: string エラーメッセージ (文字列コード)
 * @return number | null
 */
export function commentRepairErrorStatus(message: string): number | null {
    switch (message) {
        case 'Unauthorized':
            return 401;
        case 'Forbidden':
            return 403;
        case 'SeriesLibraryFeatureIsDisabled':
        case 'CommentRepairRunIsNotFound':
            return 404;
        case 'InvalidRequestBody':
            return 400;
        case 'CommentRepairResumableRunExists':
        case 'CommentRepairIsRunning':
        case 'CommentRepairAlreadyRolledBack':
        case 'OnlyLatestCommentRepairCanBeRolledBack':
        case 'SeriesBackfillIsRunning':
        case 'SeriesMaintenanceIsBusy':
            return 409;
        default:
            return null;
    }
}
