interface SectionAt {
    section: Buffer;
    startSequence: number;
}

/** 単一PIDのPSIセクションを再構成する。CRCとtable_idの検証は利用側で行う。 */
export default class PsiSectionReader {
    private partial: Buffer = Buffer.alloc(0);
    private startSequence = 0;
    private lastCounter: number | null = null;

    public reset(): void {
        this.partial = Buffer.alloc(0);
        this.lastCounter = null;
    }

    public push(packet: Buffer, sequence: number): SectionAt[] {
        if (packet.length !== 188 || packet[0] !== 0x47 || (packet[1] & 0x80) !== 0 || (packet[3] & 0xc0) !== 0) {
            this.reset();
            return [];
        }
        const afc = (packet[3] >> 4) & 3;
        if (afc === 0) {
            this.reset();
            return [];
        }
        let offset = 4;
        if ((afc & 2) !== 0) {
            offset = 5 + packet[4];
            if (offset > 188) {
                this.reset();
                return [];
            }
            if (packet[4] > 0 && (packet[5] & 0x80) !== 0) this.reset();
        }
        if ((afc & 1) === 0 || offset >= 188) return [];
        const counter = packet[3] & 0x0f;
        if (this.lastCounter !== null) {
            if (counter === this.lastCounter) return [];
            if (counter !== ((this.lastCounter + 1) & 0x0f)) this.partial = Buffer.alloc(0);
        }
        this.lastCounter = counter;
        let payload = packet.subarray(offset);
        const result: SectionAt[] = [];
        if ((packet[1] & 0x40) !== 0) {
            const pointer = payload[0];
            if (pointer + 1 > payload.length) {
                this.reset();
                return [];
            }
            if (this.partial.length > 0) this.append(payload.subarray(1, pointer + 1), sequence, false, result);
            this.partial = Buffer.alloc(0);
            payload = payload.subarray(pointer + 1);
            this.append(payload, sequence, true, result);
        } else if (this.partial.length > 0) {
            this.append(payload, sequence, false, result);
        }
        return result;
    }

    private append(data: Buffer, sequence: number, allowStart: boolean, result: SectionAt[]): void {
        let offset = 0;
        while (offset < data.length) {
            if (this.partial.length === 0) {
                if (!allowStart || data[offset] === 0xff) return;
                this.startSequence = sequence;
            }
            if (this.partial.length < 3) {
                const count = Math.min(3 - this.partial.length, data.length - offset);
                this.partial = Buffer.concat([this.partial, data.subarray(offset, offset + count)]);
                offset += count;
                if (this.partial.length < 3) return;
            }
            const length = 3 + (((this.partial[1] & 0x0f) << 8) | this.partial[2]);
            if (length < 7 || length > 4096) {
                this.partial = Buffer.alloc(0);
                return;
            }
            const count = Math.min(length - this.partial.length, data.length - offset);
            this.partial = Buffer.concat([this.partial, data.subarray(offset, offset + count)]);
            offset += count;
            if (this.partial.length !== length) return;
            result.push({ section: this.partial, startSequence: this.startSequence });
            this.partial = Buffer.alloc(0);
            if (!allowStart) return;
        }
    }
}
