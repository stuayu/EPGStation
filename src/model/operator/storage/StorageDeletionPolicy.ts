import Recorded from '../../../db/entities/Recorded';

/** 保全中の録画。原本や分割片の確認が済むまで自動削除しない。 */
export const PRESERVED_END_REASONS = ['storage-publish-failed', 'storage-publish-recovered', 'storage-segmented'];

/** 自動削除の候補。main と同じく保存先や録画結果では絞らず、対象自身が消せない状態の場合だけ除く。 */
export function isStorageDeletionCandidate(recorded: Recorded | null): boolean {
    return (
        recorded !== null &&
        recorded.isProtected === false &&
        recorded.isRecording === false &&
        !PRESERVED_END_REASONS.includes(recorded.endReason ?? '')
    );
}
