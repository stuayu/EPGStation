import type Recorded from '../db/entities/Recorded';

/** 録画時に保存した、本編サービス ID を安全な範囲か確認して返す。 */
export const getRecordedServiceId = (recorded: Pick<Recorded, 'recordedServiceId'>): number | null => {
    const serviceId = recorded.recordedServiceId;
    return Number.isSafeInteger(serviceId) && serviceId !== null && serviceId >= 0 && serviceId <= 0xffff
        ? serviceId
        : null;
};

/** 全サービス TS で本編サービスだけを選ぶ FFmpeg map 引数。通常録画は空配列を返す。 */
export const getRecordedServiceMapArgs = (
    recorded: Pick<Recorded, 'recordAllServices' | 'recordedServiceId'>,
): string[] => {
    if (recorded.recordAllServices !== true) return [];
    const serviceId = getRecordedServiceId(recorded);
    if (serviceId === null) throw new Error('RecordedMainServiceIdIsNotFound');
    return ['-map', `0:p:${serviceId}`];
};

export const getRecordedVideoMapArgs = (
    recorded: Pick<Recorded, 'recordAllServices' | 'recordedServiceId'>,
): string[] => {
    if (recorded.recordAllServices !== true) return [];
    const serviceId = getRecordedServiceId(recorded);
    if (serviceId === null) throw new Error('RecordedMainServiceIdIsNotFound');
    return ['-map', `0:p:${serviceId}:v:0`];
};

export const getRecordedAudioMapArgs = (
    recorded: Pick<Recorded, 'recordAllServices' | 'recordedServiceId'>,
): string[] => {
    if (recorded.recordAllServices !== true) return [];
    const serviceId = getRecordedServiceId(recorded);
    if (serviceId === null) throw new Error('RecordedMainServiceIdIsNotFound');
    return ['-map', `0:p:${serviceId}:a:0`];
};
