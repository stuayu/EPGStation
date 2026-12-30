import IEncodeManageModel from './IEncodeManageModel';

/**
 * 電源管理と自動削除へ伝えるエンコード件数。保留中の待機ジョブは実行されないため数えない。
 * 数えると、保留が解けるまでスリープも自動削除もできなくなる。
 */
export function encodePowerCounts(model: Pick<IEncodeManageModel, 'getEncodeInfo' | 'isQueueHeld'>): {
    encodeRunningCount: number;
    encodeWaitingCount: number;
} {
    const info = model.getEncodeInfo();
    return {
        encodeRunningCount: info.runningQueue.length,
        encodeWaitingCount: model.isQueueHeld?.() ? 0 : info.waitQueue.length,
    };
}

/** 自動削除で除く、エンコード中・待機中の録画 ID。保留中の待機ジョブは実行されないため含めない。 */
export function encodeTargetRecordedIds(model: Pick<IEncodeManageModel, 'getEncodeInfo' | 'isQueueHeld'>): number[] {
    const info = model.getEncodeInfo();
    const items = [...info.runningQueue, ...(model.isQueueHeld?.() ? [] : info.waitQueue)];
    return [...new Set(items.map(item => item.recordedId))];
}
