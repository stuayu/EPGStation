import { createHmac, randomUUID } from 'crypto';
import { NotificationEventType, NotificationTargetConfig } from '../IConfigFile';
import { NotificationEvent } from './INotificationDispatcher';
export interface NotificationRequest {
    body: string;
    headers: Record<string, string>;
}
namespace NotificationRequestConst {
    export const WARNING_EVENT_TYPES: ReadonlySet<NotificationEventType> = new Set([
        'recording.failed',
        'recording.startFailed',
        'recording.partial',
        'power.suspending',
        'recording.dropped',
        'recording.missed',
        'storage.lowSpace',
        'edcb.recordingFailed',
        'edcb.recordingWarning',
        'downloadShare.autoRevoked',
    ]);
}
export function createNotificationEvent(
    type: NotificationEventType,
    payload: Record<string, unknown>,
    now = Date.now(),
): NotificationEvent {
    return { id: randomUUID(), type, occurredAt: now, payload };
}
export function buildNotificationRequest(
    target: NotificationTargetConfig,
    event: NotificationEvent,
): NotificationRequest {
    const data =
        target.type === 'discord'
            ? {
                  embeds: [
                      {
                          title: eventTitle(event.type),
                          description: String(event.payload.name ?? ''),
                          color: NotificationRequestConst.WARNING_EVENT_TYPES.has(event.type) ? 15158332 : 5763719,
                          fields: Object.entries(event.payload)
                              .filter(([k]) => k !== 'name')
                              .slice(0, 10)
                              .map(([name, value]) => ({ name, value: String(value), inline: true })),
                          timestamp: new Date(event.occurredAt).toISOString(),
                      },
                  ],
              }
            : event;
    const body = JSON.stringify(data);
    const headers: Record<string, string> = {
        'content-type': 'application/json',
        'user-agent': 'EPGStation-Notification/1.0',
        'x-epgstation-event': event.type,
        'x-epgstation-delivery': event.id,
    };
    if (target.secret)
        headers['x-epgstation-signature-256'] =
            `sha256=${createHmac('sha256', target.secret).update(body).digest('hex')}`;
    return { body, headers };
}
function eventTitle(type: NotificationEventType): string {
    switch (type) {
        case 'recording.started':
            return '録画を開始しました';
        case 'recording.completed':
            return '録画が完了しました';
        case 'recording.partial':
            return '録画が一部欠落して終了しました';
        case 'recording.dropped':
            return '録画でドロップが検出されました';
        case 'recording.missed':
            return '録画に失敗し断念しました (録り逃し)';
        case 'series.newEpisode':
            return 'シリーズに新しい話数が追加されました';
        case 'edcb.recordingFailed':
            return 'EDCB の録画に失敗しました';
        case 'edcb.recordingWarning':
            return 'EDCB の録画に注意が必要です';
        case 'downloadShare.autoRevoked':
            return '録画共有リンクを自動失効しました';
        case 'storage.lowSpace':
            return 'ディスク残量が低下しています';
        case 'recording.failed':
            return '録画に失敗しました';
        case 'recording.startFailed':
            return '録画開始前に失敗しました';
        case 'program.starting':
            return '番組がまもなく始まります';
        case 'power.suspending':
            return 'まもなく省電力状態へ移行します';
        default:
            return '録画に失敗しました';
    }
}
