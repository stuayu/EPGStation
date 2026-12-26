import * as fs from 'node:fs';
import * as path from 'node:path';
import { OperatorLock } from './model/operator/storage/OperatorLock';
import { RecordingReferenceJournal, ReferenceBootReview } from './model/operator/storage/RecordingReferenceJournal';
import {
    ReferenceBootIdentity,
    referenceBootIdentity,
    validReferenceBootIdentity,
} from './model/operator/storage/ReferenceBootIdentity';

type Result = { action: 'review'; review: ReferenceBootReview } | { action: 'resolve'; removed: number };

/** Offline CLI entry point. OperatorLock prevents updates by a cooperating
 * running Operator. No recording files, processes, or unknown journal rows
 * are deleted. Administrator must independently rule out external writers. */
export function runReferenceMaintenance(
    directory: string,
    args: string[],
    identity: ReferenceBootIdentity | undefined,
): Result {
    const review = args.length === 1 && args[0] === '--review';
    const resolve =
        args.length === 3 &&
        args[0] === '--resolve' &&
        /^[a-f0-9]{64}$/.test(args[1]) &&
        args[2] === '--confirm-same-host-reboot-and-all-resources-stopped';
    const forceReview = args.length === 1 && args[0] === '--force-review';
    const forceResolve =
        args.length === 3 &&
        args[0] === '--force-resolve' &&
        /^[a-f0-9]{64}$/.test(args[1]) &&
        args[2] === '--confirm-operator-and-all-resources-stopped';
    if (!review && !resolve && !forceReview && !forceResolve)
        throw new Error(
            'Use --review, --resolve DIGEST --confirm-same-host-reboot-and-all-resources-stopped, ' +
                '--force-review or --force-resolve DIGEST --confirm-operator-and-all-resources-stopped',
        );
    if ((review || resolve) && !validReferenceBootIdentity(identity))
        throw new Error('RecordingReferenceBootIdentityUnavailable');
    const file = path.join(directory, 'recording-reference-journal.db');
    const identityBefore = fs.lstatSync(file);
    if (!identityBefore.isFile() || identityBefore.isSymbolicLink() || identityBefore.nlink !== 1)
        throw new Error('RecordingReferenceJournalNotRegular');
    const lock = new OperatorLock(path.join(directory, 'operator-lock.db'));
    try {
        const current = fs.lstatSync(file);
        if (!current.isFile() || current.ino !== identityBefore.ino || current.dev !== identityBefore.dev)
            throw new Error('RecordingReferenceJournalReplaced');
        const journal = new RecordingReferenceJournal(file);
        try {
            if (forceReview) return { action: 'review', review: journal.reviewAll() };
            if (forceResolve) return { action: 'resolve', removed: journal.resolveAll(args[1]) };
            return review
                ? { action: 'review', review: journal.reviewOlderBoot(identity!) }
                : { action: 'resolve', removed: journal.resolveOlderBoot(identity!, args[1]) };
        } finally {
            journal.close();
        }
    } finally {
        lock.close();
    }
}
if (require.main === module) {
    try {
        console.log(
            JSON.stringify(
                runReferenceMaintenance(
                    path.join(__dirname, '..', 'data'),
                    process.argv.slice(2),
                    referenceBootIdentity(),
                ),
            ),
        );
    } catch (err) {
        // Do not print raw kernel identity, token, or journal rows.
        console.error(err instanceof Error ? err.message : 'RecordingReferenceMaintenanceFailed');
        process.exitCode = 1;
    }
}
