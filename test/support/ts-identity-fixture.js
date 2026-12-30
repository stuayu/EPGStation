'use strict';
const { TsCrc32 } = require('aribts');

function section(tableId, id, tail, { version = 0, current = true } = {}) {
    const data = Buffer.from([tableId, 0xb0, 0, id >> 8, id & 255, 0xc0 | (version << 1) | Number(current), 0, 0, ...tail, 0, 0, 0, 0]);
    const length = data.length - 3;
    data[1] |= length >> 8;
    data[2] = length & 255;
    TsCrc32.calcToBuffer(data.subarray(0, -4)).copy(data, data.length - 4);
    return data;
}
function packetize(pid, data, cc = 0) {
    const packets = [];
    let pos = 0;
    while (pos < data.length) {
        const first = pos === 0;
        const packet = Buffer.alloc(188, 0xff);
        packet[0] = 0x47;
        packet[1] = (first ? 0x40 : 0) | (pid >> 8);
        packet[2] = pid & 255;
        packet[3] = 0x10 | (cc++ & 15);
        const off = first ? 5 : 4;
        if (first) packet[4] = 0;
        const n = Math.min(188 - off, data.length - pos);
        data.copy(packet, off, pos, pos + n);
        pos += n;
        packets.push(packet);
    }
    return Buffer.concat(packets);
}
const pat = (sid = 1, tsid = 3, pmtPid = 0x100, options = {}) =>
    packetize(0, section(0, tsid, [sid >> 8, sid & 255, 0xe0 | (pmtPid >> 8), pmtPid & 255], options));
const pmt = (sid = 1, pmtPid = 0x100, options = {}) =>
    packetize(pmtPid, section(2, sid, [0xe1, 0x10, 0xf0, 0, 0x1b, 0xe1, 0x10, 0xf0, 0], options));
const sdt = (onid = 2, tsid = 3, options = {}) =>
    packetize(0x11, section(0x42, tsid, [onid >> 8, onid & 255, 0xff], options));
const eit = (onid = 2, tsid = 3, sid = 1, options = {}) =>
    packetize(0x12, section(0x4e, sid, [tsid >> 8, tsid & 255, onid >> 8, onid & 255, 0, 0x4e], options));
module.exports = { section, packetize, pat, pmt, sdt, eit };

/** Present EIT event with JST MJD/BCD time, a valid CRC and optional section number. */
function presentEvent(onid, tsid, sid, eid, startAt, {durationSec=60,runningStatus=4,following=false,cc=0}={}) {
    const jst=new Date(startAt+9*3600000);
    const mjd=Math.floor(jst.getTime()/86400000)+40587;
    const bcd=n=>(Math.floor(n/10)<<4)|(n%10);
    const tail=[tsid>>8,tsid&255,onid>>8,onid&255,1,0x4e,eid>>8,eid&255,
        mjd>>8,mjd&255,bcd(jst.getUTCHours()),bcd(jst.getUTCMinutes()),bcd(jst.getUTCSeconds()),
        ...(durationSec===null?[255,255,255]:[bcd(Math.floor(durationSec/3600)),bcd(Math.floor(durationSec/60)%60),bcd(durationSec%60)]),
        runningStatus<<5,0];
    const data=section(0x4e,sid,tail);
    if(following){data[6]=1;data[7]=1;TsCrc32.calcToBuffer(data.subarray(0,-4)).copy(data,data.length-4);}
    return packetize(0x12,data,cc);
}
module.exports.presentEvent=presentEvent;
