import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

export interface ReferenceBootIdentity {
    host: string;
    boot: string;
}
const sha = (value: string): string => createHash('sha256').update(value).digest('hex');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const machineId = /^[a-f0-9]{32}$/i;
const hash = /^[a-f0-9]{64}$/;

export function validReferenceBootIdentity(value: ReferenceBootIdentity | undefined): value is ReferenceBootIdentity {
    return value !== undefined && hash.test(value.host) && hash.test(value.boot);
}

/** Native local boot identity, never PID, uptime arithmetic or wall clock.
 * Keep hashes in the journal only. On unsupported platforms, permission
 * errors, malformed IDs or missing sources, the existing fail-closed holds
 * remain in force. Cloned/virtualized/restored machine IDs are outside scope. */
export function referenceBootIdentity(): ReferenceBootIdentity | undefined {
    try {
        let host: string, boot: string;
        if (process.platform === 'linux') {
            host = readFileSync('/etc/machine-id', 'utf8').trim();
            boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
            if (!machineId.test(host) || /^0+$/.test(host)) return undefined;
        } else if (process.platform === 'darwin') {
            const result = execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
                encoding: 'utf8',
                timeout: 1500,
                maxBuffer: 65536,
            });
            const matched = result.match(/"IOPlatformUUID"\s*=\s*"([0-9a-f-]+)"/i);
            if (matched === null || !uuid.test(matched[1])) return undefined;
            host = matched[1];
            boot = execFileSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], {
                encoding: 'utf8',
                timeout: 1500,
                maxBuffer: 65536,
            }).trim();
        } else return undefined;
        if (!uuid.test(boot) || /^0+$/.test(boot.replace(/-/g, '')) || /^0+$/.test(host.replace(/-/g, '')))
            return undefined;
        return {
            host: sha('epgstation-reference-host-v1:' + process.platform + ':' + host.toLowerCase()),
            boot: sha(
                'epgstation-reference-boot-v1:' +
                    process.platform +
                    ':' +
                    host.toLowerCase() +
                    ':' +
                    boot.toLowerCase(),
            ),
        };
    } catch {
        return undefined;
    }
}
