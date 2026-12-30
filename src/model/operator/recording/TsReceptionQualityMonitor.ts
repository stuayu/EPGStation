/** TS header diagnostics only. Does not decode or modify transport packets. */
export default class TsReceptionQualityMonitor {
    private packets = 0;
    private bad = 0;
    private consecutive = 0;

    constructor(
        private readonly thresholdPercent: number,
        private readonly windowPackets = 8192,
    ) {}

    /** Two consecutive populated windows must exceed threshold. Null PID and adaptation-only packets do not count. */
    public observe(buffer: Buffer): boolean {
        let degraded = false;
        for (let i = 0; i + 188 <= buffer.length; i += 188) {
            if (buffer[i] !== 0x47) continue;
            const pid = ((buffer[i + 1] & 0x1f) << 8) | buffer[i + 2];
            const control = (buffer[i + 3] >> 4) & 3;
            if (pid === 0x1fff || (control !== 1 && control !== 3)) continue;
            this.packets++;
            if ((buffer[i + 1] & 0x80) !== 0 || (buffer[i + 3] & 0xc0) !== 0) this.bad++;
            if (this.packets === this.windowPackets) {
                this.consecutive = this.bad * 100 >= this.thresholdPercent * this.packets ? this.consecutive + 1 : 0;
                degraded ||= this.consecutive >= 2;
                this.packets = this.bad = 0;
            }
        }
        return degraded;
    }
}
