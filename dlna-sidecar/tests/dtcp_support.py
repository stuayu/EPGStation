"""DTCP のテスト用認証局と機器証明書。本物の DTLA 鍵・証明書は一切使わない (合成データのみ)。"""
from __future__ import annotations

import hashlib

from ecdsa import SigningKey
from pydtcpip.dtcp import crypto
from pydtcpip.dtcp.crypto import DTCP_CURVE, DeviceCredentials


def make_authority() -> SigningKey:
    return SigningKey.generate(curve=DTCP_CURVE, hashfunc=hashlib.sha1)


def make_credentials(authority: SigningKey, device_id: int, *, al: bool = True, generation: int = 0, validate: bool = True) -> DeviceCredentials:
    key = SigningKey.generate(curve=DTCP_CURVE, hashfunc=hashlib.sha1)
    body = bytes((0x01, generation << 4, 0x02 if al else 0x00)) + device_id.to_bytes(5, 'big') + key.get_verifying_key().to_string()
    certificate = body + authority.sign_deterministic(body, hashfunc=hashlib.sha1)
    if not validate:  # 信頼されていない認証局の証明書を、検証なしで作る (拒否のテスト用)
        return DeviceCredentials.model_construct(certificate=certificate, private_key=key.to_string())
    return DeviceCredentials(certificate=certificate, private_key=key.to_string())


def trust(monkeypatch, authority: SigningKey) -> None:
    monkeypatch.setattr(crypto, '_AUTHORITY_KEYS', (authority.get_verifying_key().to_string(),))
