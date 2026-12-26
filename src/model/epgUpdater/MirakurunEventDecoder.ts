import { StringDecoder } from 'node:string_decoder';

/** 長寿命のJSON配列からオブジェクトを逐次取り出す。受信チャンク境界に依存しない。 */
export default class MirakurunEventDecoder {
    private decoder = new StringDecoder('utf8');
    private partial = '';
    private depth = 0;
    private quoted = false;
    private escaped = false;
    private started = false;
    private closed = false;
    private needsComma = false;

    constructor(private readonly maxBytes = 8 * 1024 * 1024) {}

    public push(chunk: Buffer): unknown[] {
        const input = this.decoder.write(chunk);
        const result: unknown[] = [];
        let start = this.depth > 0 ? 0 : -1;
        for (let i = 0; i < input.length; i++) {
            const c = input[i];
            if (this.depth === 0) {
                if (/^[ \t\r\n]$/.test(c)) continue;
                if (this.closed) throw new Error('EventStreamAfterEnd');
                if (!this.started) {
                    if (c !== '[') throw new Error('EventStreamExpectedArray');
                    this.started = true;
                    continue;
                }
                if (c === ']') {
                    this.closed = true;
                    continue;
                }
                if (this.needsComma && c === ',') {
                    this.needsComma = false;
                    continue;
                }
                if (this.needsComma || c !== '{') throw new Error('EventStreamExpectedObject');
                start = i;
                this.depth = 1;
                continue;
            }
            if (this.quoted) {
                if (this.escaped) this.escaped = false;
                else if (c === '\\') this.escaped = true;
                else if (c === '"') this.quoted = false;
            } else if (c === '"') this.quoted = true;
            else if (c === '{') this.depth++;
            else if (c === '}') this.depth--;
            if (this.depth === 0) {
                const raw = this.partial + input.slice(start, i + 1);
                if (Buffer.byteLength(raw) > this.maxBytes) throw new Error('EventStreamBufferLimit');
                result.push(JSON.parse(raw));
                this.partial = '';
                start = -1;
                this.needsComma = true;
            }
        }
        if (start >= 0) {
            this.partial += input.slice(start);
            if (Buffer.byteLength(this.partial) > this.maxBytes) throw new Error('EventStreamBufferLimit');
        }
        return result;
    }
}
