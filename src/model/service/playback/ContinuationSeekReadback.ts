// Caller provisions the loopback listener; never derive this origin from Host/forwarded headers.
import { createHash } from 'node:crypto';
export async function readPrivateCandidate(
    origin: string,
    base: string,
    id: string,
    nonce: string,
    cookie: string,
    expected: string,
    digests: ReadonlyMap<string, string>,
    signal: AbortSignal,
): Promise<Buffer> {
    const url = new URL(origin);
    if (
        url.protocol !== 'http:' ||
        url.hostname !== '127.0.0.1' ||
        !url.port ||
        url.username ||
        url.password ||
        url.href !== url.origin + '/' ||
        !/^\/(?:[a-zA-Z0-9_-]+\/)*api\/recording-preview$/.test(base) ||
        !/^[0-9a-f-]{36}$/.test(id) ||
        !/^[0-9a-f-]{36}$/.test(nonce)
    )
        throw Error('UntrustedCandidateOrigin');
    const fetchBytes = async (name: string, max: number): Promise<Buffer> => {
        const r = await fetch(url.origin + base + '/' + id + '/media/' + name, {
            redirect: 'error',
            signal,
            headers: { cookie, 'X-EPG-Seek-Readback': nonce },
        });
        if (r.status !== 200 || !r.body) {
            await r.body?.cancel();
            throw Error('CandidateReadUnavailable');
        }
        const parts: Buffer[] = [];
        let n = 0;
        const reader = r.body.getReader();
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                n += value.length;
                if (n > max) {
                    await reader.cancel();
                    throw Error('CandidateReadTooLarge');
                }
                parts.push(Buffer.from(value));
            }
        } finally {
            reader.releaseLock();
        }
        const data = Buffer.concat(parts, n);
        if (name !== 'stream0.m3u8' && createHash('sha256').update(data).digest('hex') !== digests.get(name))
            throw Error('CandidateReadbackMismatch');
        return data;
    };
    const manifest = (await fetchBytes('stream0.m3u8', 16 * 1024)).toString('utf8');
    if (
        manifest !== expected ||
        !manifest.includes('#EXT-X-ENDLIST') ||
        !manifest.includes('#EXT-X-MAP:URI="stream0-init.mp4"')
    )
        throw Error('IncompleteCandidate');
    const names = manifest.split('\n').filter(x => x && !x.startsWith('#'));
    if (!names.length || names.length > 12 || names.some((n, i) => n !== 'stream0-' + i + '.m4s'))
        throw Error('InvalidCandidateFiles');
    const parts = [await fetchBytes('stream0-init.mp4', 1024 * 1024)];
    let n = parts[0].length;
    for (const name of names) {
        const data = await fetchBytes(name, 4 * 1024 * 1024 - n);
        parts.push(data);
        n += data.length;
    }
    return Buffer.concat(parts, n);
}
