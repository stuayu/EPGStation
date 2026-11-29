'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const TsPatPmtGate = require('../../dist/model/operator/recording/TsPatPmtGate').default;
const { parsePatPmtPids } = require('../../dist/model/operator/recording/TsPatPmtGate');

const PMT_PID = 0x0100;
const VIDEO_PID = 0x0110;

// 1 つのパケットを作る (payload のみ。afc = 1)
const packet = (pid, { pusi = false, payload = [] } = {}) => {
    const buf = Buffer.alloc(188, 0xff);
    buf[0] = 0x47;
    buf[1] = (pusi ? 0x40 : 0x00) | ((pid >> 8) & 0x1f);
    buf[2] = pid & 0xff;
    buf[3] = 0x10;
    buf[4] = 0x00; // pointer_field
    for (let i = 0; i < payload.length; i++) buf[5 + i] = payload[i];
    return buf;
};

// program 1 件の PAT (program_number 1 → PMT_PID)。NIT を指す program 0 も含める
const patPacket = () =>
    packet(0x0000, {
        pusi: true,
        payload: [
            0x00, // table_id
            0xb0, 0x11, // section_syntax + section_length (17 = 5 + 4 + 4 + 4)
            0x00, 0x01, // transport_stream_id
            0xc1, 0x00, 0x00, // version / section numbers
            0x00, 0x00, 0xe0, 0x10, // program 0 → NIT PID 0x0010 (除外される)
            0x00, 0x01, 0xe0 | ((PMT_PID >> 8) & 0x1f), PMT_PID & 0xff, // program 1 → PMT_PID
            0x00, 0x00, 0x00, 0x00, // CRC (検証しない)
        ],
    });

const pmtPacket = () => packet(PMT_PID, { pusi: true, payload: [0x02, 0xb0, 0x0d, 0x00, 0x01, 0xc1, 0x00, 0x00] });
const videoPacket = (tag) => packet(VIDEO_PID, { payload: [tag] });

const concat = (...parts) => Buffer.concat(parts);
const pids = buffer => {
    const out = [];
    for (let i = 0; i < buffer.length; i += 188) out.push(((buffer[i + 1] & 0x1f) << 8) | buffer[i + 2]);
    return out;
};

test('PAT も PMT も来ない間は何も書かない', () => {
    const gate = new TsPatPmtGate();
    assert.equal(gate.push(concat(videoPacket(1), videoPacket(2))), null);
    assert.equal(gate.isOpen(), false);
    assert.equal(gate.getDiscardedBytes(), 2 * 188);
});

test('PAT だけでは開かず、PMT が届いたときに PAT から溜めた分をまとめて返す', () => {
    const gate = new TsPatPmtGate();
    assert.equal(gate.push(concat(videoPacket(1), patPacket(), videoPacket(2))), null);
    assert.equal(gate.isOpen(), false);
    const out = gate.push(concat(videoPacket(3), pmtPacket(), videoPacket(4)));
    // PAT から溜めた分 (PAT・映像・映像・PMT) と、同じ入力の PMT 後の映像
    assert.deepEqual(pids(out), [0x0000, VIDEO_PID, VIDEO_PID, PMT_PID, VIDEO_PID]);
    assert.equal(gate.isOpen(), true);
    // 最初に捨てたのは PAT より前の映像パケット 1 個
    assert.equal(gate.getDiscardedBytes(), 188);
});

test('門が開いた後は入力をそのまま通す', () => {
    const gate = new TsPatPmtGate();
    gate.push(concat(patPacket(), pmtPacket()));
    const later = concat(videoPacket(9), videoPacket(10));
    assert.equal(gate.push(later), later);
});

test('PMT 待ちの間に PAT が届き直したら、そこから数え直す', () => {
    const gate = new TsPatPmtGate();
    assert.equal(gate.push(concat(patPacket(), videoPacket(1))), null);
    const out = gate.push(concat(patPacket(), pmtPacket()));
    assert.deepEqual(pids(out), [0x0000, PMT_PID]);
    // 古い PAT と、その後に溜めた映像 1 個は書かずに捨てる
    assert.equal(gate.getDiscardedBytes(), 2 * 188);
});

test('PMT が溜め上限まで来なければ PAT 待ちへ戻し、次の PAT と PMT で開く', () => {
    const gate = new TsPatPmtGate();
    gate.push(patPacket());
    const filler = [];
    for (let i = 0; i < 300; i++) filler.push(videoPacket(i & 0xff));
    assert.equal(gate.push(concat(...filler)), null);
    assert.equal(gate.isOpen(), false);
    const out = gate.push(concat(patPacket(), pmtPacket()));
    assert.deepEqual(pids(out), [0x0000, PMT_PID]);
    assert.equal(gate.isOpen(), true);
});

test('PAT に NIT だけを指す program しか無いときは PMT を待たずに PAT 待ちへ戻る', () => {
    const nitOnly = packet(0x0000, {
        pusi: true,
        payload: [0x00, 0xb0, 0x09, 0x00, 0x01, 0xc1, 0x00, 0x00, 0x00, 0x00, 0xe0, 0x10, 0x00, 0x00, 0x00, 0x00],
    });
    assert.equal(parsePatPmtPids(nitOnly).size, 0);
    const gate = new TsPatPmtGate();
    assert.equal(gate.push(concat(nitOnly, pmtPacket())), null);
    assert.equal(gate.isOpen(), false);
});

test('PAT から PMT の pid を読む (program 0 は除く)', () => {
    assert.deepEqual([...parsePatPmtPids(patPacket())], [PMT_PID]);
});

test('null や空の入力は何もせず null', () => {
    const gate = new TsPatPmtGate();
    assert.equal(gate.push(null), null);
    assert.equal(gate.push(Buffer.alloc(0)), null);
    assert.equal(gate.isOpen(), false);
});
