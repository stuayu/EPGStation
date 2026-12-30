import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import IConfigFile from '../../IConfigFile';
import { RecoveryEvidence, matchesRecoveryIdentity, recoveryPath } from './StorageRecoveryEvidence';
import { resolveStorageDirectory, validStorageMarker } from './StorageMountGuard';

export type RecoveryPresence = 'matched' | 'missing' | 'changed' | 'unavailable';
export interface RecoveryInspection {
    source: RecoveryPresence;
    destination: RecoveryPresence;
}

// Do not multiply indefinitely blocked filesystem requests during polling.
let pending: Promise<RecoveryInspection> | undefined;

async function inspectLocation(config: IConfigFile, loc: RecoveryEvidence['source']): Promise<RecoveryPresence> {
    try {
        const dir = resolveStorageDirectory(config, loc.name);
        if (
            !dir ||
            !validStorageMarker(loc.marker) ||
            dir.mountMarker !== loc.marker ||
            (await fs.realpath(dir.path)) !== loc.root
        )
            return 'unavailable';
        const mount = async (): Promise<boolean> => {
            const root = await fs.stat(dir.path);
            const marker = await fs.lstat(path.join(dir.path, loc.marker!));
            return (
                root.isDirectory() &&
                marker.isFile() &&
                String(root.dev) === loc.identity.dev &&
                root.dev === marker.dev
            );
        };
        if (!(await mount())) return 'unavailable';
        const file = recoveryPath(loc.root, loc.relativePath);
        // A missing parent is not evidence that the original was deleted.
        if ((await fs.realpath(path.dirname(file))) !== path.dirname(file)) return 'unavailable';
        try {
            const stat = await fs.lstat(file);
            if (!(await mount())) return 'unavailable';
            if (!stat.isFile() || (await fs.realpath(file)) !== file) return 'changed';
            return matchesRecoveryIdentity(stat, loc.identity) ? 'matched' : 'changed';
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT' && (await mount())) return 'missing';
            return 'unavailable';
        }
    } catch {
        return 'unavailable';
    }
}

/** Metadata only; no hashing, deletion or state transition. */
export async function inspectRecoveryEvidence(
    config: IConfigFile,
    evidence: RecoveryEvidence,
    timeoutMs = 3000,
): Promise<RecoveryInspection> {
    const unavailable: RecoveryInspection = { source: 'unavailable', destination: 'unavailable' };
    if (pending) return unavailable;
    const task = Promise.all([
        inspectLocation(config, evidence.source),
        inspectLocation(config, evidence.destination),
    ]).then(([source, destination]) => ({ source, destination }));
    pending = task;
    void task.finally(() => {
        if (pending === task) pending = undefined;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            task,
            new Promise<RecoveryInspection>(resolve => {
                timer = setTimeout(() => resolve(unavailable), timeoutMs);
            }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}
