import { createHash } from 'node:crypto';
import type { NotificationTargetConfig } from '../IConfigFile';
import type { NotificationEvent } from './INotificationDispatcher';

export interface ShareNoticeTarget {
    name: string;
    fingerprint: string;
}
export interface ShareNoticePlan {
    targets: ShareNoticeTarget[];
}
export const shareEventType = 'downloadShare.autoRevoked' as const;
const reasons = new Set(['uniqueIps', 'downloadStarts', 'bytes', 'totalRequests', 'fileChanged']);
export const notifiableReason = (v: string): boolean => reasons.has(v);
function canonicalDestination(t: NotificationTargetConfig): string {
    const uri = new URL(t.url);
    if (uri.protocol !== 'http:' && uri.protocol !== 'https:') throw Error('InvalidDownloadShareNotificationTarget');
    uri.hash = '';
    return uri.href;
}
export function targetFingerprint(t: NotificationTargetConfig): string {
    if (!['webhook', 'discord'].includes(t.type) || !t.url || typeof t.url !== 'string')
        throw Error('InvalidDownloadShareNotificationTarget');
    return createHash('sha256')
        .update(JSON.stringify([t.type, canonicalDestination(t)]))
        .digest('hex');
}
export function selectShareTargets(targets: NotificationTargetConfig[]): ShareNoticeTarget[] {
    const result: ShareNoticeTarget[] = [],
        names = new Set<string>(),
        destinations = new Set<string>();
    for (const t of targets) {
        if (typeof t.name !== 'string' || !t.name || t.name.length > 191 || names.has(t.name))
            throw Error('AmbiguousDownloadShareNotificationTarget');
        names.add(t.name);
        if (!t.events || t.events.includes(shareEventType)) {
            const dest = canonicalDestination(t);
            if (destinations.has(dest)) throw Error('AmbiguousDownloadShareNotificationDestination');
            destinations.add(dest);
            result.push({ name: t.name, fingerprint: targetFingerprint(t) });
        }
    }
    if (result.length > 64) throw Error('TooManyDownloadShareNotificationTargets');
    return result;
}
export function encodeShareNotice(event: NotificationEvent, target: ShareNoticeTarget): string {
    return JSON.stringify({ version: 1, route: target.fingerprint, event });
}
export function decodeShareNotice(raw: string, t: NotificationTargetConfig): NotificationEvent {
    const n = JSON.parse(raw);
    if (n?.version !== 1 || n.route !== targetFingerprint(t))
        throw Error('DownloadShareNotificationDestinationUnconfirmed');
    const e = n.event,
        p = e?.payload;
    if (
        e?.type !== shareEventType ||
        !/^[0-9a-f-]{36}$/u.test(e.id) ||
        !Number.isSafeInteger(e.occurredAt) ||
        !p ||
        Object.keys(p).sort().join(',') !== 'reason,recordedId,shareId' ||
        !/^[a-f0-9-]{36}$/u.test(p.shareId) ||
        !Number.isSafeInteger(p.recordedId) ||
        p.recordedId <= 0 ||
        !notifiableReason(p.reason)
    )
        throw Error('InvalidDownloadShareNotification');
    return {
        id: e.id,
        type: shareEventType,
        occurredAt: e.occurredAt,
        payload: { shareId: p.shareId, recordedId: p.recordedId, reason: p.reason },
    };
}
