/**
 * 自動メタデータ修復 API の業務エラー (文字列コード) を HTTP ステータスへ対応づける。
 * 対応が無いメッセージは null を返し、呼び出し側で 500 として扱う
 * @param message: string エラーメッセージ (文字列コード)
 * @return number | null
 */
export function seriesRepairErrorStatus(message: string): number | null {
    switch (message) {
        case 'SeriesLibraryFeatureIsDisabled':
            return 404;
        case 'InvalidRequestBody':
            return 400;
        case 'SeriesMaintenanceIsBusy':
            return 409;
        default:
            return null;
    }
}
