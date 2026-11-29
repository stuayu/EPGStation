import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { SeekIndexEntry } from './KeyframeIndexLookup';
import { KeyframeIndexBuilderState } from './KeyframeIndexBuilder';

const MAGIC = Buffer.from('EPGSKI1\n');
const HEAD_SIZE = 1024 * 1024;
const RECORD_SIZE = 24;
const kinds = ['idr', 'cra', 'i'] as const;

function validState(value: unknown, size: number): value is KeyframeIndexBuilderState {
    if (!value || typeof value !== 'object') return false;
    const s = value as KeyframeIndexBuilderState;
    const nullableInteger = (n: unknown): boolean => n === null || (Number.isSafeInteger(n) && (n as number) >= 0);
    const encoded = (v: unknown): boolean =>
        typeof v === 'string' && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(v);
    return (
        s.version === 1 &&
        s.bytes === size &&
        encoded(s.buffer) &&
        typeof s.synced === 'boolean' &&
        nullableInteger(s.requestedServiceId) &&
        nullableInteger(s.selected) &&
        nullableInteger(s.videoPid) &&
        nullableInteger(s.pcrPid) &&
        nullableInteger(s.streamType) &&
        nullableInteger(s.lastPts) &&
        Number.isFinite(s.lastTime) &&
        s.lastTime >= 0 &&
        Number.isSafeInteger(s.epoch) &&
        s.epoch >= 0 &&
        (s.truncatedPes === undefined || (Number.isSafeInteger(s.truncatedPes) && s.truncatedPes >= 0)) &&
        typeof s.discontinuity === 'boolean' &&
        Array.isArray(s.intervals) &&
        s.intervals.every(n => Number.isFinite(n) && n >= 0) &&
        Array.isArray(s.programs) &&
        s.programs.every(
            p =>
                p &&
                Number.isSafeInteger(p.id) &&
                Number.isSafeInteger(p.pid) &&
                (p.video === undefined || Number.isSafeInteger(p.video)) &&
                (p.type === undefined || Number.isSafeInteger(p.type)) &&
                (p.pcr === undefined || Number.isSafeInteger(p.pcr)),
        ) &&
        !!s.sections &&
        typeof s.sections === 'object' &&
        !Array.isArray(s.sections) &&
        Object.values(s.sections).every(encoded) &&
        (s.pes === null ||
            (!!s.pes &&
                Number.isSafeInteger(s.pes.offset) &&
                s.pes.offset >= 0 &&
                s.pes.offset < size &&
                encoded(s.pes.data) &&
                typeof s.pes.emitted === 'boolean'))
    );
}

export interface KeyframeIndexHeader {
    sourceSize: number;
    sourceMtimeMs: number;
    sourceHeadSha256: string;
    serviceId: number | null;
    codec: string | number | null;
    complete: boolean;
    builderState: unknown;
    truncatedPes?: number;
    finalizedCount?: number;
    recordCount?: number;
    checksum?: string;
}

export interface KeyframeIndexData {
    header: KeyframeIndexHeader;
    entries: SeekIndexEntry[];
}

export default class KeyframeIndexFile {
    /** ソースの現在の大きさ、更新時刻、先頭最大 1 MiB の SHA-256 を取得する。 */
    public static async sourceInfo(
        sourcePath: string,
    ): Promise<Pick<KeyframeIndexHeader, 'sourceSize' | 'sourceMtimeMs' | 'sourceHeadSha256'>> {
        const handle = await fs.open(sourcePath, 'r');
        try {
            const stat = await handle.stat();
            const length = Math.min(stat.size, HEAD_SIZE);
            const head = Buffer.alloc(length);
            const { bytesRead } = await handle.read(head, 0, length, 0);
            if (bytesRead !== length) throw new Error('Source changed while hashing');
            return {
                sourceSize: stat.size,
                sourceMtimeMs: stat.mtimeMs,
                sourceHeadSha256: createHash('sha256').update(head).digest('hex'),
            };
        } finally {
            await handle.close();
        }
    }

    /** ソースと照合して破損または古い索引を拒否する。 */
    public static async read(
        indexPath: string,
        sourcePath: string,
        mode: 'exact' | 'append' = 'exact',
    ): Promise<KeyframeIndexData | null> {
        try {
            const data = await fs.readFile(indexPath);
            if (data.length < MAGIC.length || !data.subarray(0, MAGIC.length).equals(MAGIC)) return null;
            const newline = data.indexOf(10, MAGIC.length);
            if (newline < 0 || (data.length - newline - 1) % RECORD_SIZE !== 0) return null;
            const header: KeyframeIndexHeader = JSON.parse(data.toString('utf8', MAGIC.length, newline));
            if (
                !header ||
                !Number.isSafeInteger(header.sourceSize) ||
                header.sourceSize < 0 ||
                !Number.isFinite(header.sourceMtimeMs) ||
                typeof header.sourceHeadSha256 !== 'string' ||
                !/^[a-f0-9]{64}$/.test(header.sourceHeadSha256) ||
                !(
                    header.serviceId === null ||
                    (Number.isInteger(header.serviceId) && header.serviceId >= 0 && header.serviceId <= 65535)
                ) ||
                !(header.codec === null || typeof header.codec === 'string' || typeof header.codec === 'number') ||
                typeof header.complete !== 'boolean' ||
                (header.truncatedPes !== undefined &&
                    (!Number.isSafeInteger(header.truncatedPes) || header.truncatedPes < 0)) ||
                !validState(header.builderState, header.sourceSize)
            )
                return null;
            const { checksum, ...uncheckedHeader } = header;
            if (
                typeof checksum !== 'string' ||
                !/^[a-f0-9]{64}$/.test(checksum) ||
                createHash('sha256')
                    .update(JSON.stringify(uncheckedHeader))
                    .update(data.subarray(newline + 1))
                    .digest('hex') !== checksum
            )
                return null;
            const count = (data.length - newline - 1) / RECORD_SIZE;
            if (!Number.isSafeInteger(header.recordCount) || header.recordCount !== count) return null;
            if (
                header.finalizedCount !== undefined &&
                (!Number.isSafeInteger(header.finalizedCount) ||
                    header.finalizedCount < 0 ||
                    header.finalizedCount > count)
            )
                return null;
            const source = await fs.open(sourcePath, 'r');
            try {
                const stat = await source.stat();
                if (
                    mode === 'exact'
                        ? stat.size !== header.sourceSize || stat.mtimeMs !== header.sourceMtimeMs
                        : stat.size <= header.sourceSize
                )
                    return null;
                const length = Math.min(header.sourceSize, HEAD_SIZE);
                const head = Buffer.alloc(length);
                const { bytesRead } = await source.read(head, 0, length, 0);
                if (bytesRead !== length || createHash('sha256').update(head).digest('hex') !== header.sourceHeadSha256)
                    return null;
            } finally {
                await source.close();
            }
            const entries: SeekIndexEntry[] = [];
            for (let pos = newline + 1; pos < data.length; pos += RECORD_SIZE) {
                const rawOffset = data.readBigUInt64LE(pos);
                const offset = Number(rawOffset);
                const timeMs = data.readDoubleLE(pos + 8);
                const epoch = data.readUInt32LE(pos + 16);
                const kind = kinds[data.readUInt32LE(pos + 20)];
                const previous = entries[entries.length - 1];
                if (
                    !Number.isSafeInteger(offset) ||
                    offset >= header.sourceSize ||
                    !Number.isFinite(timeMs) ||
                    timeMs < 0 ||
                    !kind ||
                    (previous && (offset <= previous.offset || timeMs < previous.timeMs || epoch < previous.epoch))
                )
                    return null;
                entries.push({ offset, timeMs, epoch, kind });
            }
            return { header, entries };
        } catch {
            return null;
        }
    }

    /** 一時ファイルへ全体を書き、完成後に rename する。 */
    public static async write(
        indexPath: string,
        header: KeyframeIndexHeader,
        entries: readonly SeekIndexEntry[],
    ): Promise<void> {
        const tempPath = path.join(
            path.dirname(indexPath),
            `.${path.basename(indexPath)}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`,
        );
        const handle = await fs.open(tempPath, 'wx');
        try {
            const records = Buffer.alloc(entries.length * RECORD_SIZE);
            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i];
                const kind = kinds.indexOf(entry.kind);
                if (
                    !Number.isSafeInteger(entry.offset) ||
                    entry.offset < 0 ||
                    !Number.isFinite(entry.timeMs) ||
                    entry.timeMs < 0 ||
                    !Number.isInteger(entry.epoch) ||
                    entry.epoch < 0 ||
                    entry.epoch > 0xffffffff ||
                    kind < 0
                )
                    throw new Error('Invalid index entry');
                const pos = i * RECORD_SIZE;
                records.writeBigUInt64LE(BigInt(entry.offset), pos);
                records.writeDoubleLE(entry.timeMs, pos + 8);
                records.writeUInt32LE(entry.epoch, pos + 16);
                records.writeUInt32LE(kind, pos + 20);
            }
            const metadata = { ...header, recordCount: entries.length };
            delete metadata.checksum;
            const checksum = createHash('sha256').update(JSON.stringify(metadata)).update(records).digest('hex');
            await handle.writeFile(
                Buffer.concat([MAGIC, Buffer.from(`${JSON.stringify({ ...metadata, checksum })}\n`)]),
            );
            await handle.writeFile(records);
            await handle.close();
            for (let attempt = 0; ; attempt++) {
                try {
                    await fs.rename(tempPath, indexPath);
                    break;
                } catch (error) {
                    const code = (error as NodeJS.ErrnoException).code;
                    if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '')) throw error;
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
            }
        } catch (error) {
            await handle.close().catch(() => undefined);
            await fs.unlink(tempPath).catch(() => undefined);
            throw error;
        }
    }
}
