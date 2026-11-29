'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateDtcpCredentials } = require('../../dist/model/dlna/credentials/DtcpCredentialValidator');
// Python ecdsa の DTCP 曲線で試験用の秘密値 5 と 7 から作成した合成ベクトル。
const authority = Buffer.from('5ecaf965f3231ab40ca64cceaccb3feda8acb9fd2a2203ce831293c032e77c59dabc5e8c233274e1', 'hex');
const certificate = '010000010203040543b601b012703341355c78c0110757af68ec15e35a0180b057ed8612392ec711f14f1b62e6751c9c01fa9d08673439acf0223b6561543bb1002a051b018da15d94eed1aa47710439166e34cce72118b2';
const privateKey = '0000000000000000000000000000000000000007';
test('独立生成した試験用証明書の署名と鍵の一致を検証する', () => {
    const result = validateDtcpCredentials({ certificate: `  ${certificate}\n`, privateKey }, [authority]);
    assert.equal(result.deviceId, '0102030405');
    assert.equal(result.certificate.length, 88);
});
test('署名の改変と別の秘密鍵を拒否する', () => {
    assert.throws(() => validateDtcpCredentials({ certificate: certificate.slice(0, -2) + '00', privateKey }, [authority]),
        { message: 'DtcpCertificateSignatureIsInvalid' });
    assert.throws(() => validateDtcpCredentials({ certificate, privateKey: privateKey.slice(0, -1) + '8' }, [authority]),
        { message: 'DtcpPrivateKeyDoesNotMatchCertificate' });
});
test('非 16 進と長さ不正は固定コードで拒否する', () => {
    assert.throws(() => validateDtcpCredentials({ certificate: 'secret', privateKey }, [authority]),
        { message: 'DtcpCertificateFormatIsInvalid' });
    assert.throws(() => validateDtcpCredentials({ certificate, privateKey: 'zz' }, [authority]),
        { message: 'DtcpPrivateKeyFormatIsInvalid' });
});
