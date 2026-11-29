'use strict';

const isFakeBackendConfiguration = (backends, expectedUrls) => {
    if (!Array.isArray(backends) || expectedUrls.length !== 2 || backends.length !== expectedUrls.length) return false;
    const actual = backends.map(item => item.displayUrl ?? item.url).map(value => {
        try { return new URL(value).origin; } catch { return null; }
    });
    return expectedUrls.every(value => actual.includes(new URL(value).origin));
};

const transportStreamMetrics = buffer => {
    const packetSize = 188;
    const remainder = buffer.length % packetSize;
    let syncByteErrors = 0;
    for (let offset = 0; offset + packetSize <= buffer.length; offset += packetSize) {
        if (buffer[offset] !== 0x47) syncByteErrors += 1;
    }
    return { bytes: buffer.length, mod188: remainder, syncByteErrors };
};

const firstDataSeconds = (startedAt, firstByteAt) => firstByteAt === null ? null : Math.max(0, (firstByteAt - startedAt) / 1000);

module.exports = { isFakeBackendConfiguration, transportStreamMetrics, firstDataSeconds };
