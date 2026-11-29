import { createReadStream } from 'node:fs';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import KeyframeIndexBuilder, { KeyframeIndexBuilderState } from './KeyframeIndexBuilder';
import KeyframeIndexFile, { KeyframeIndexData } from './KeyframeIndexFile';
import { SeekIndexEntry } from './KeyframeIndexLookup';

export interface KeyframeIndexScanOptions {
    serviceId?: number;
    signal?: AbortSignal;
    onProgress?: (bytesRead: number, totalBytes: number) => void;
    bytesPerSecond?: number;
}

export default class KeyframeIndexScanner {
    /** ファイルを 1 MiB ごとに読み、索引を作成または伸長する。 */
    public static async scan(
        sourcePath: string,
        indexPath: string,
        options: KeyframeIndexScanOptions = {},
    ): Promise<KeyframeIndexData> {
        const { signal, onProgress, bytesPerSecond } = options;
        signal?.throwIfAborted();
        if (bytesPerSecond !== undefined && (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0))
            throw new RangeError('bytesPerSecond must be positive');
        const initial = await fs.open(sourcePath, 'r');
        let initialStat: Awaited<ReturnType<typeof initial.stat>>;
        let sourceHeadSha256: string;
        try {
            initialStat = await initial.stat();
            const length = Math.min(initialStat.size, 1024 * 1024);
            const head = Buffer.alloc(length);
            const { bytesRead } = await initial.read(head, 0, length, 0);
            if (bytesRead !== length) throw new Error('Source changed while scanning');
            sourceHeadSha256 = createHash('sha256').update(head).digest('hex');
        } finally {
            await initial.close();
        }
        const info = {
            sourceSize: initialStat.size,
            sourceMtimeMs: initialStat.mtimeMs,
            sourceHeadSha256,
        };
        const checkSource = async (): Promise<boolean> => {
            const source = await fs.open(sourcePath, 'r');
            try {
                const after = await source.stat();
                const length = Math.min(info.sourceSize, 1024 * 1024);
                const head = Buffer.alloc(length);
                const { bytesRead } = await source.read(head, 0, length, 0);
                if (
                    after.dev !== initialStat.dev ||
                    after.ino !== initialStat.ino ||
                    after.size < info.sourceSize ||
                    bytesRead !== length ||
                    createHash('sha256').update(head).digest('hex') !== info.sourceHeadSha256
                )
                    throw new Error('Source changed while scanning');
                return after.size > info.sourceSize;
            } finally {
                await source.close();
            }
        };
        const exact = await KeyframeIndexFile.read(indexPath, sourcePath);
        signal?.throwIfAborted();
        if (
            exact &&
            exact.header.sourceSize === info.sourceSize &&
            exact.header.sourceHeadSha256 === info.sourceHeadSha256 &&
            (exact.header.builderState as KeyframeIndexBuilderState).requestedServiceId === (options.serviceId ?? null)
        ) {
            const grew = await checkSource();
            if (grew) {
                exact.header.complete = false;
                await KeyframeIndexFile.write(indexPath, exact.header, exact.entries);
            }
            onProgress?.(info.sourceSize, info.sourceSize);
            return exact;
        }
        let previous = await KeyframeIndexFile.read(indexPath, sourcePath, 'append');
        if (
            previous &&
            (previous.header.sourceSize > info.sourceSize ||
                (previous.header.builderState as KeyframeIndexBuilderState).requestedServiceId !==
                    (options.serviceId ?? null))
        )
            previous = null;
        const builder = previous
            ? KeyframeIndexBuilder.restore(previous.header.builderState as KeyframeIndexBuilderState)
            : new KeyframeIndexBuilder(options.serviceId);
        const start = previous?.header.sourceSize ?? 0;
        const entries: SeekIndexEntry[] = previous
            ? previous.entries.slice(0, previous.entries.length - (previous.header.finalizedCount ?? 0))
            : [];
        let position = start;
        const started = Date.now();
        onProgress?.(position, info.sourceSize);
        if (position < info.sourceSize) {
            const stream = createReadStream(sourcePath, {
                start: position,
                end: info.sourceSize - 1,
                highWaterMark: 1024 * 1024,
                signal,
            });
            for await (const chunk of stream) {
                signal?.throwIfAborted();
                const data = chunk as Buffer;
                entries.push(...builder.push(data));
                position += data.length;
                onProgress?.(position, info.sourceSize);
                if (bytesPerSecond !== undefined) {
                    const waitMs = ((position - start) * 1000) / bytesPerSecond - (Date.now() - started);
                    if (waitMs > 0) await delay(waitMs, undefined, { signal });
                }
            }
        }
        const builderState = builder.exportState();
        const finalized = builder.finish();
        entries.push(...finalized);
        if (position !== info.sourceSize) throw new Error('Source changed while scanning');
        const grew = await checkSource();
        signal?.throwIfAborted();
        const result: KeyframeIndexData = {
            header: {
                ...info,
                serviceId: builder.serviceId ?? null,
                codec: builder.codec ?? null,
                complete: !grew,
                truncatedPes: builder.truncatedPes,
                builderState,
                finalizedCount: finalized.length,
            },
            entries,
        };
        await KeyframeIndexFile.write(indexPath, result.header, entries);
        return result;
    }
}
