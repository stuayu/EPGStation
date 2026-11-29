import { ToruBroadcastGroup, ToruRecord } from './ToruCountTypes';

/**
 * Derived from KonomiTV server/app/utils/TorneClient.py at 0a302598fd92169c5b43fa7a5eda53c145f8e16b.
 * Copyright (c) 2021-2026 tsukumi. Licensed under the MIT License.
 */
export default class ToruCountParser {
    private static readonly MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
    private static readonly KNOWN_GROUPS = new Set<number>([1, 2, 5]);

    /**
     * torne の応答を解析する。同一グループ内の重複キーは最初の値を残す。
     * @param payload 応答バイナリ
     * @return 放送グループごとの番組トル数
     */
    public parse(payload: Buffer): ToruRecord[] {
        if (!Buffer.isBuffer(payload) || payload.length < 8) {
            throw new Error('Toru count response is shorter than its header');
        }
        if (payload.length > ToruCountParser.MAX_RESPONSE_BYTES) {
            throw new Error('Toru count response exceeds the maximum size');
        }
        const groupCount = payload.readUInt8(1);
        const headersEnd = 8 + groupCount * 8;
        if (headersEnd > payload.length) {
            throw new Error('Toru count response is shorter than its group headers');
        }

        let offset = headersEnd;
        const records: ToruRecord[] = [];
        const seen = new Set<string>();
        for (let index = 0; index < groupCount; index += 1) {
            const header = payload.readBigUInt64BE(8 + index * 8);
            const group = Number(header >> 60n);
            const recordCount = Number(header & 0xffffffffn);
            const endOffset = offset + recordCount * 8;
            if (!Number.isSafeInteger(endOffset) || endOffset > payload.length) {
                throw new Error('Toru count response is shorter than its records');
            }
            if (!ToruCountParser.KNOWN_GROUPS.has(group)) {
                offset = endOffset;
                continue;
            }
            for (let cursor = offset; cursor < endOffset; cursor += 8) {
                const serviceAndEvent = payload.readUInt32BE(cursor);
                const serviceId = serviceAndEvent >>> 16;
                const eventId = serviceAndEvent & 0xffff;
                const count = payload.readUInt32BE(cursor + 4);
                const key = `${group}/${serviceId}/${eventId}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    records.push({ group: group as ToruBroadcastGroup, serviceId, eventId, count });
                }
            }
            offset = endOffset;
        }
        if (offset !== payload.length) {
            throw new Error('Toru count response has unexpected trailing data');
        }
        return records;
    }
}
