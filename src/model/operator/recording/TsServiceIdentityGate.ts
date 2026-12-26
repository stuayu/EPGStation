import * as aribts from 'aribts';
import EitPresentParser from './EitPresentParser';
import { ResumeEventIdentity } from './SegmentedResumePolicy';
import PsiSectionReader from './PsiSectionReader';

const PACKET_SIZE = 188;
const MAX_PACKETS = 32768;

/** 別バックエンドのTSは、予約SID・ONIDとPAT/PMTのTSID整合を確認してから追記する。 */
export default class TsServiceIdentityGate {
    private readonly serviceId: number;
    private readonly networkId: number;
    private readonly patReader = new PsiSectionReader();
    private readonly pmtReader = new PsiSectionReader();
    private readonly sdtReader = new PsiSectionReader();
    private readonly eitReader = new PsiSectionReader();
    private pat: { tsid: number; version: number; pid: number; start: number } | null = null;
    private networkTsid: number | null = null;
    private pmtOk = false;
    private pending: Buffer[] = [];
    private sequence = 0;
    private bufferStart = 0;
    private opened = false;
    private present: { tsid: number; observedAt: number; endAt: number } | null = null;

    constructor(
        channelId: number,
        private readonly expectedEvent?: ResumeEventIdentity,
        private readonly now = Date.now,
    ) {
        this.serviceId = channelId % 100000;
        this.networkId = Math.floor(channelId / 100000);
    }

    public push(packets: Buffer | null): Buffer | null {
        if (packets === null || packets.length === 0) return null;
        if (this.opened) return packets;
        if (
            !Number.isInteger(this.serviceId) ||
            this.serviceId <= 0 ||
            this.serviceId > 65535 ||
            !Number.isInteger(this.networkId) ||
            this.networkId < 0 ||
            this.networkId > 65535
        )
            return null;
        for (let offset = 0; offset + PACKET_SIZE <= packets.length; offset += PACKET_SIZE) {
            const packet = packets.subarray(offset, offset + PACKET_SIZE);
            const sequence = this.sequence++;
            if (this.pending.length >= MAX_PACKETS) {
                this.pending = [];
                this.bufferStart = sequence;
                this.pat = null;
                this.pmtOk = false;
                this.present = null;
                this.patReader.reset();
                this.pmtReader.reset();
                // ネットワーク照合は同じ接続内で保持する。TSIDの一致は下で再確認する。
            }
            this.pending.push(Buffer.from(packet));
            const pid = ((packet[1] & 0x1f) << 8) | packet[2];
            if (pid === 0) {
                for (const { section, startSequence } of this.patReader.push(packet, sequence)) {
                    if (!this.valid(section, 0, 12) || (section.length - 12) % 4 !== 0) continue;
                    const tsid = section.readUInt16BE(3);
                    const version = (section[5] >> 1) & 31;
                    if (this.pat !== null && (this.pat.tsid !== tsid || this.pat.version !== version)) this.resetPat();
                    if (this.present !== null && this.present.tsid !== tsid) this.present = null;
                    if (this.networkTsid !== null && this.networkTsid !== tsid) this.networkTsid = null;
                    for (let i = 8; i + 4 <= section.length - 4; i += 4) {
                        if (section.readUInt16BE(i) !== this.serviceId) continue;
                        const pmtPid = section.readUInt16BE(i + 2) & 0x1fff;
                        if (pmtPid < 0x20 || pmtPid >= 0x1fff) continue;
                        if (this.pat === null || this.pat.pid !== pmtPid) {
                            this.resetPat();
                            this.pat = { tsid, version, pid: pmtPid, start: startSequence };
                        }
                    }
                }
            } else if (this.pat !== null && pid === this.pat.pid) {
                for (const { section } of this.pmtReader.push(packet, sequence)) {
                    if (this.valid(section, 2, 16) && section.readUInt16BE(3) === this.serviceId) this.pmtOk = true;
                }
            } else if (pid === 0x11) {
                for (const { section } of this.sdtReader.push(packet, sequence)) {
                    if (!this.valid(section, 0x42, 15)) continue;
                    this.noteNetwork(section.readUInt16BE(3), section.readUInt16BE(8));
                }
            } else if (pid === 0x12) {
                for (const { section } of this.eitReader.push(packet, sequence)) {
                    if (!this.valid(section, 0x4e, 18) || section.readUInt16BE(3) !== this.serviceId) continue;
                    const tsid = section.readUInt16BE(8);
                    this.noteNetwork(tsid, section.readUInt16BE(10));
                    if (
                        this.expectedEvent !== undefined &&
                        section[6] === 0 &&
                        section.readUInt16BE(10) === this.networkId
                    ) {
                        const event = EitPresentParser.parseSection(section, {
                            serviceId: this.serviceId,
                            originalNetworkId: this.networkId,
                            transportStreamId: tsid,
                        }).find(e => !e.isFollowing);
                        const now = this.now();
                        const endAt =
                            event?.startAt != null && event.durationSec != null
                                ? event.startAt + event.durationSec * 1000
                                : 0;
                        const matches =
                            event !== undefined &&
                            event.eventId === this.expectedEvent.eventId &&
                            event.startAt === this.expectedEvent.startAt &&
                            event.runningStatus === 4 &&
                            event.startAt <= now &&
                            now < endAt;
                        if (!matches) {
                            this.present = null;
                            this.resetPat();
                        } else {
                            if (
                                this.present === null ||
                                this.present.tsid !== tsid ||
                                now < this.present.observedAt ||
                                now - this.present.observedAt > 10000
                            ) {
                                // EIT確認前の別番組データを保存しない。確認後の新しいPAT/PMTを待つ。
                                this.resetPat();
                                this.patReader.reset();
                                this.pending = [Buffer.from(packet)];
                                this.bufferStart = sequence;
                            }
                            this.present = { tsid, observedAt: now, endAt };
                        }
                    }
                }
            }
            const now = this.now();
            const eventVerified =
                this.expectedEvent === undefined ||
                (this.present !== null &&
                    this.pat !== null &&
                    this.present.tsid === this.pat.tsid &&
                    now >= this.present.observedAt &&
                    now - this.present.observedAt <= 10000 &&
                    now < this.present.endAt);
            if (
                eventVerified &&
                this.pat !== null &&
                this.pmtOk &&
                this.networkTsid === this.pat.tsid &&
                this.pat.start >= this.bufferStart
            ) {
                const start = this.pat.start - this.bufferStart;
                const head = Buffer.concat(this.pending.slice(start));
                this.pending = [];
                this.opened = true;
                const rest = packets.subarray(offset + PACKET_SIZE);
                return rest.length === 0 ? head : Buffer.concat([head, rest]);
            }
        }
        return null;
    }

    private resetPat(): void {
        this.pat = null;
        this.pmtOk = false;
        this.pmtReader.reset();
    }

    private noteNetwork(tsid: number, onid: number): void {
        if (this.pat !== null && this.pat.tsid !== tsid) return;
        this.networkTsid = onid === this.networkId ? tsid : null;
        if (onid !== this.networkId) {
            if (this.pat?.tsid === tsid) this.resetPat();
            if (this.present?.tsid === tsid) this.present = null;
        }
    }

    private valid(section: Buffer, tableId: number, minLength: number): boolean {
        return (
            section.length >= minLength &&
            section[0] === tableId &&
            (section[1] & 0x80) !== 0 &&
            (section[5] & 1) !== 0 &&
            aribts.TsCrc32.calc(section) === 0
        );
    }
}
