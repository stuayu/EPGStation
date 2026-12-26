import { UNDEFINED_DURATION_EXTENSION_MS, UNDEFINED_DURATION_EXTENSION_LEAD_MS } from '../../../util/ProgramDuration';

export interface RecordingFollowConfig {
    extensionMs: number;
    extensionLeadMs: number;
    eventRelayLeadMs: number;
    eventRelayTimeToleranceMs: number;
}

const DEFAULT_EVENT_RELAY_LEAD_MS = 20 * 1000;

function pick(raw: unknown, fallback: number, min: number, max: number, scale: number): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback * scale;
    if (raw < min || raw > max) return fallback * scale;
    return Math.round(raw) * scale;
}

/** 録画の追従設定。既定値の単位と実効値の単位を混同しない。 */
export function resolveRecordingFollowConfig(recording: unknown): RecordingFollowConfig {
    const cfg = typeof recording === 'object' && recording !== null ? (recording as Record<string, unknown>) : {};
    return {
        extensionMs: pick(cfg.undefinedDurationExtensionMinutes, UNDEFINED_DURATION_EXTENSION_MS / 60000, 5, 60, 60000),
        extensionLeadMs: pick(
            cfg.undefinedDurationExtensionLeadSec,
            UNDEFINED_DURATION_EXTENSION_LEAD_MS / 1000,
            5,
            240,
            1000,
        ),
        eventRelayLeadMs: pick(cfg.eventRelayCheckLeadSec, DEFAULT_EVENT_RELAY_LEAD_MS / 1000, 5, 300, 1000),
        eventRelayTimeToleranceMs: pick(cfg.eventRelayTimeToleranceMinutes, 180, 5, 360, 60000),
    };
}
