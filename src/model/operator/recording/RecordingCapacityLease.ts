import * as fs from 'node:fs';
import * as path from 'node:path';
import DiskSpaceUtil from '../../../util/DiskSpaceUtil';
import { storageError } from '../storage/StorageMountGuard';

export interface CapacityLease {
    readonly key: string;
    grow(bytes: number): void;
    release(): void;
}

interface Entry {
    key: string;
    bytes: number;
    floor: number;
}

const validBytes = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

/** Operator内の同期的な台帳。実ディスクの領域確保ではない。 */
export class CapacityLeaseRegistry {
    private entries = new Set<Entry>();
    private releaseGeneration = 0;

    public generation(): number {
        return this.releaseGeneration;
    }

    public reservedBytes(key: string): number {
        let sum = 0;
        for (const entry of this.entries) if (entry.key === key) sum += entry.bytes;
        return sum;
    }

    public acquire(key: string, free: number, bytes: number, floor: number, generation: number): CapacityLease | null {
        if (
            !key ||
            !validBytes(free) ||
            !validBytes(bytes) ||
            !validBytes(floor) ||
            generation !== this.releaseGeneration
        )
            return null;
        let maxFloor = floor;
        for (const entry of this.entries) if (entry.key === key) maxFloor = Math.max(maxFloor, entry.floor);
        if (bytes + maxFloor > free - this.reservedBytes(key)) return null;
        const entry = { key, bytes, floor };
        this.entries.add(entry);
        return {
            key,
            grow: value => {
                // 既存録画を止めず延長分を計上する。以後の新規録画はこの分も考慮。
                if (this.entries.has(entry) && validBytes(value)) entry.bytes = Math.max(entry.bytes, value);
            },
            release: () => {
                if (this.entries.delete(entry)) this.releaseGeneration++;
            },
        };
    }
}

export const recordingCapacityLeases = new CapacityLeaseRegistry();

/** 同一デバイスに対して共有する最低残容量。 */
export function capacityFloorBytes(marginBytes: number, thresholdMB?: number): number {
    return Math.ceil(
        Math.max(
            marginBytes,
            typeof thresholdMB === 'number' && Number.isFinite(thresholdMB)
                ? Math.max(0, thresholdMB) * 1024 * 1024
                : 0,
        ),
    );
}

interface Probe {
    key: string;
    generation: number;
    result: Promise<number>;
}
const probes = new Map<string, Probe>();

/** 同一パスの未完了probeを増やさず、解放前に開始した測定は再利用しない。 */
export async function acquireRecordingCapacity(
    dirPath: string,
    bytes: number,
    floor: number,
    timeoutMs: number,
): Promise<CapacityLease> {
    const key = await DiskSpaceUtil.getFilesystemKey(dirPath, timeoutMs);
    if (key === undefined)
        throw storageError('STORAGE_CAPACITY_UNAVAILABLE', 'Recording filesystem identity unavailable');
    const generation = recordingCapacityLeases.generation();
    const probeKey = path.resolve(dirPath);
    let probe = probes.get(probeKey);
    if (probe === undefined) {
        // 同一devでもクォータによりパスごとの空きが異なるため、測定値は共有しない。
        const result = DiskSpaceUtil.get(dirPath)
            .then(value => {
                if (
                    !validBytes(value.available) ||
                    !validBytes(value.total) ||
                    value.total === 0 ||
                    value.available > value.total
                )
                    throw storageError('STORAGE_CAPACITY_UNAVAILABLE', 'Invalid recording capacity');
                return value.available;
            })
            .finally(() => probes.delete(probeKey));
        probe = { key, generation, result };
        probes.set(probeKey, probe);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const available = await Promise.race([
            probe.result,
            new Promise<never>((_, reject) => {
                timer = setTimeout(
                    () => reject(storageError('STORAGE_CAPACITY_UNAVAILABLE', 'Recording capacity probe timeout')),
                    timeoutMs,
                );
            }),
        ]);
        // デバイスが入れ替わった場合は古い測定値を使用しない。
        if (probe.key !== key || key !== (await DiskSpaceUtil.getFilesystemKey(dirPath, timeoutMs)))
            throw storageError('STORAGE_CAPACITY_UNAVAILABLE', 'Recording filesystem changed');
        const lease = recordingCapacityLeases.acquire(key, available, bytes, floor, probe.generation);
        if (lease === null)
            throw storageError('STORAGE_CAPACITY_UNAVAILABLE', 'Insufficient or stale recording capacity');
        return lease;
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

/** openしたファイルが予約したfilesystemに属するか確認する。 */
export async function assertCapacityLeaseFile(lease: CapacityLease, file: fs.promises.FileHandle): Promise<void> {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || lease.key !== `device:${stat.dev}`)
        throw storageError('STORAGE_CAPACITY_UNAVAILABLE', 'Recording file filesystem changed');
}
