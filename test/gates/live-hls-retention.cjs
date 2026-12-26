'use strict';
// Local, synthetic 60 min of 1-second live segments. Reports logical retained payload per track;
// memory/CPU numbers describe *this fixture* without a decoder, not wall-time broadcast load.
require('reflect-metadata');
const assert = require('node:assert/strict');
const Store = require('../../dist/model/service/stream/util/HLSMemoryStoreModel').default;
const size = 65536, input = 3600;
const model = new Store({getLogger: () => ({stream: {debug() {}, info() {}, error() {}, warn() {}}})});
const start = performance.now(), cpu = process.cpuUsage();
const counts = {};
for (const role of ['v', 'a1']) {
    model.create(1, 'live', role);
    model.setInit(1, Buffer.from('init'), role);
    for (let i = 0; i < input; i++) {
        model.addSegment(1, Buffer.alloc(size, i % 255), 1, role);
        if (role === 'v' && i >= 6) model.getSegment(1, i, role);
    }
    let retained = 0;
    for (let i = 0; i < input; i++) if (model.getSegment(1, i, role)) retained++;
    assert.ok(retained >= 6 && retained <= 24);
    assert.equal(model.getPlaylist(1, role).match(/#EXTINF:/g).length, 6);
    counts[role] = {retained, logicalBytes: retained * size};
}
const used = process.cpuUsage(cpu);
console.log(JSON.stringify({inputSegmentsPerTrack:input, segmentBytes:size, tracks:counts, elapsedMs:Math.round(performance.now()-start),
    cpuMs:Math.round((used.user+used.system)/1000), peakRSSKiB:process.resourceUsage().maxRSS}));
