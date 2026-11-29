#!/usr/bin/env node
'use strict';

// Usage: node tools/seek-index/measure.js <input.ts> [serviceId]
// Run npm run compile first. The index is written to a temporary directory.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const KeyframeIndexScanner = require('../../dist/model/recorded/seekIndex/KeyframeIndexScanner').default;

async function main() {
    const input = process.argv[2];
    if (!input) throw new Error('Usage: node tools/seek-index/measure.js <input.ts> [serviceId]');
    const serviceId = process.argv[3] === undefined ? undefined : Number(process.argv[3]);
    if (serviceId !== undefined && (!Number.isInteger(serviceId) || serviceId < 0 || serviceId > 65535)) {
        throw new Error('Invalid serviceId');
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-index-measure-'));
    try {
        const start = performance.now();
        const index = await KeyframeIndexScanner.scan(input, path.join(dir, 'index'), { serviceId });
        const elapsed = (performance.now() - start) / 1000;
        const rss = process.resourceUsage().maxRSS;
        console.log(
            `bytes=${fs.statSync(input).size} seconds=${elapsed.toFixed(3)} peakRSS_KiB=${rss} RAP=${index.entries.length} truncatedPes=${index.header.truncatedPes ?? 0}`,
        );
        const probe = spawnSync(
            'ffprobe',
            [
                '-v',
                'error',
                '-select_streams',
                'v:0',
                '-show_packets',
                '-show_entries',
                'packet=pts_time,flags',
                '-of',
                'json',
                input,
            ],
            { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
        );
        if (probe.status !== 0) {
            console.log(`ffprobe unavailable or failed: ${probe.error?.message || probe.stderr.trim()}`);
            return;
        }
        const pts = JSON.parse(probe.stdout)
            .packets.filter(packet => packet.flags.includes('K'))
            .map(packet => Number(packet.pts_time) * 1000);
        const comparable = Math.min(pts.length, index.entries.length);
        const diffs = Array.from({ length: comparable }, (_, i) =>
            Math.abs(index.entries[i].timeMs - (pts[i] - pts[0])),
        );
        console.log(
            `ffprobe_RAP=${pts.length} compared=${comparable} max_difference_ms=${diffs.length ? diffs.reduce((maximum, value) => Math.max(maximum, value), 0).toFixed(3) : 'n/a'}`,
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
