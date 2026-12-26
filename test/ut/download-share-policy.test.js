'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {
    createDownloadSharePolicyState: state,
    validateDownloadShareLimits: validate,
    downloadShareIpGroup: group,
    countDownloadShareRequest: request,
    beginDownloadShareTransfer: begin,
    reserveDownloadShareBytes: reserve,
    commitDownloadShareBytes: commit,
    endDownloadShareTransfer: end,
    revokeDownloadShare: revoke,
    checkDownloadShareStatus: status,
} = require('../../dist/util/DownloadSharePolicy');
const limits = {
    expiresAt: 10000,
    ipWindowMs: 1000,
    maxUniqueIps: 2,
    requestWindowMs: 100,
    maxRequests: 2,
    maxDownloadStarts: 2,
    maxConcurrent: 2,
    maxBytes: 100,
};
const allowed = { allowed: true };
const denied = (reason, revoked = false) => ({ allowed: false, reason, revoked });

test('閾値を検証し、IPv6の同一/64とIPv4 mappedを同一視する', () => {
    validate(limits);
    assert.throws(() => validate({ ...limits, maxBytes: -1 }));
    assert.equal(group('2001:db8::1'), group('2001:db8::2'));
    assert.notEqual(group('2001:db8:0:1::1'), group('2001:db8::1'));
    assert.equal(group('::ffff:c000:205'), group('192.0.2.5'));
    assert.equal(group('bad'), null);
});

test('IP閾値を超えると失効し、期限内でも復活しない', () => {
    const s = state();
    assert.deepEqual(request(s, limits, 1, '2001:db8::1'), allowed);
    assert.deepEqual(request(s, limits, 2, '2001:db8::2'), allowed);
    assert.deepEqual(request(s, limits, 102, '192.0.2.5'), allowed);
    assert.deepEqual(request(s, limits, 103, '192.0.2.6'), denied('uniqueIps', true));
    assert.deepEqual(request(s, limits, 2000, '192.0.2.5'), denied('uniqueIps', true));
});

test('IPとリクエストの時間窓を管理し、頻度超過だけは恒久失効しない', () => {
    const s = state();
    assert.deepEqual(request(s, limits, 1, 'bad'), denied('invalidIp'));
    assert.deepEqual(request(s, limits, 1, '192.0.2.1'), allowed);
    assert.deepEqual(request(s, limits, 2, '192.0.2.1'), allowed);
    assert.deepEqual(request(s, limits, 3, '192.0.2.1'), denied('requestRate'));
    assert.deepEqual(request(s, limits, 101, '192.0.2.1'), allowed);
    assert.deepEqual(request(s, limits, 1101, '192.0.2.2'), allowed);
    assert.equal(s.ipLastSeen.size, 1);
    assert.equal(s.downloadStarts, 0);
});

test('同時接続の超過を拒否し、再試行は新規開始回数に算入しない', () => {
    const s = state();
    assert.deepEqual(begin(s, limits, 1, 'a', true), allowed);
    assert.deepEqual(begin(s, limits, 2, 'a', true), denied('invalidSession'));
    assert.deepEqual(begin(s, limits, 2, 'b', false), allowed);
    assert.deepEqual(begin(s, limits, 3, 'c', true), denied('concurrency'));
    end(s, 'b');
    assert.deepEqual(begin(s, limits, 4, 'c', true), allowed);
    end(s, 'a');
    assert.deepEqual(begin(s, limits, 5, 'd', true), denied('downloadStarts', true));
});

test('並列チャンク予約で累計転送上限を超える送信を防ぐ', () => {
    const s = state();
    begin(s, limits, 1, 'a', true);
    begin(s, limits, 2, 'b', true);
    assert.deepEqual(reserve(s, limits, 3, 'bad', 1), denied('invalidSession'));
    assert.throws(() => reserve(s, limits, 3, 'a', -1));
    assert.deepEqual(reserve(s, limits, 3, 'a', 60), allowed);
    commit(s, 'a', 40);
    assert.throws(() => commit(s, 'a', 21));
    assert.deepEqual(reserve(s, limits, 4, 'b', 40), allowed);
    assert.deepEqual(reserve(s, limits, 5, 'a', 1), denied('bytes', true));
    end(s, 'a');
    end(s, 'a');
    end(s, 'b');
    assert.equal(s.sentBytes, 40);
    assert.equal(s.reservedBytes, 0);
    assert.equal(s.active.size, 0);
});

test('手動失効と期限到達は以降の転送予約にも反映される', () => {
    const s = state();
    begin(s, limits, 1, 'a', true);
    assert.deepEqual(revoke(s, 'manual'), denied('manual', true));
    assert.deepEqual(reserve(s, limits, 2, 'a', 1), denied('manual', true));
    assert.deepEqual(status(state(), limits, limits.expiresAt), denied('expired', true));
});
