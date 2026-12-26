import * as apid from '../../../api';

export default class RecordingReasonUtil {
    public static getStatusLabel(status: apid.RecordedItem['recordingStatus']): string | undefined {
        switch (status) {
            case 'partial':
                return '一部欠落';
            case 'failed':
                return '録画失敗';
            case 'canceled':
                return 'キャンセル';
            case 'completed':
                return '完了';
            default:
                return undefined;
        }
    }

    public static getReasonLabel(reason: string | undefined): string {
        if (reason === undefined || reason === '') return '不明';
        const labels: Record<string, string> = {
            eventMatched: '番組開始を検出',
            followingTimeReached: '次番組の開始時刻',
            startTimeReached: '予約時刻',
            timeSpecifiedMidProgram: '予約時刻 (番組途中)',
            eitSoftTimeout: '番組情報なしで開始',
            eitHardTimeout: '番組情報が変わらず開始',
            timeout: '待機上限で開始',
            disabled: '開始待ちなし',
            'scheduled-end': '予定終了',
            boundary: '番組境界',
            canceled: 'キャンセル',
            'tuner-handoff': 'チューナー引き継ぎ',
            superseded: '置き換え',
            obsolete: '不要',
            teardown: '終了処理',
            'write-error': '書き込みエラー',
            'storage-publish-failed': '保存先への移動失敗（原本保留）',
            'storage-segmented': '保存先障害・分割保全（要手動確認）',
            'storage-segment-switch': '別保存先への継続',
            'storage-publish-recovered': '保存先へのコピー復旧済み（原本保持）',
            'quality-degraded': 'TS受信品質異常',
            STREAM_QUALITY_DEGRADED: '継続的なTSヘッダー異常',
            'reconnect-no-data': '再接続または受信中にデータなし',
            STREAM_SILENCE_TIMEOUT: '受信中の無データタイムアウト',
            STORAGE_WRITE_STALLED: '書き込み処理の停滞',
            STORAGE_CAPACITY_UNAVAILABLE: '保存先の容量不足・未確認',
            STORAGE_MOUNT_UNAVAILABLE: '保存先のマウント未確認',
            BACKEND_IDENTITY_UNVERIFIED: '予備受信系の放送局照合失敗',
            ENOSPC: 'ディスク容量不足',
            EIO: 'ストレージ入出力エラー',
            EDQUOT: 'ディスク使用量上限',
            'process-shutdown': 'プロセス停止',
            'transport-lost': '受信断',
            'process-restart': 'プロセス再起動',
            error: 'エラー',
        };
        return labels[reason] ?? reason;
    }

    public static getTransportGaps(attempts: apid.RecordingAttemptItem[]): apid.RecordingTransportGap[] {
        const ordered = [...attempts].sort((a, b) => a.requestedAt - b.requestedAt ||
            a.sessionId - b.sessionId || a.attemptNo - b.attemptNo);
        const gaps: apid.RecordingTransportGap[] = [];
        let lastData: apid.RecordingAttemptItem | null = null;
        let pending = false;
        for (const current of ordered) {
            if (lastData !== null && typeof lastData.endedAt === 'number' && Number.isFinite(lastData.endedAt)) {
                pending = true;
                if (typeof current.firstDataAt === 'number' && Number.isFinite(current.firstDataAt)) {
                    if (current.firstDataAt > lastData.endedAt) {
                        gaps.push({ startAt: lastData.endedAt, endAt: current.firstDataAt,
                            reason: lastData.closeReason || lastData.errorCode });
                    }
                    pending = false;
                }
            }
            if (typeof current.firstDataAt === 'number' && Number.isFinite(current.firstDataAt)) lastData = current;
        }
        if (pending && lastData !== null && typeof lastData.endedAt === 'number') {
            gaps.push({ startAt: lastData.endedAt, reason: lastData.closeReason || lastData.errorCode });
        }
        return gaps;
    }

    public static getGapDurationSeconds(gaps: apid.RecordingTransportGap[]): number {
        return gaps.reduce((sum, gap) => sum + (gap.endAt === undefined ? 0 : Math.max(0, gap.endAt - gap.startAt) / 1000), 0);
    }
}
