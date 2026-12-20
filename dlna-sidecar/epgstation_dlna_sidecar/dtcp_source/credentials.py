"""Source の機器証明書と秘密鍵を環境変数から受け取る。値はログ・例外文に出さない。"""
from __future__ import annotations

import os
from collections.abc import Mapping

from pydtcpip.dtcp.crypto import DeviceCredentials

CERTIFICATE_ENV = 'DTCP_SOURCE_CERTIFICATE'
PRIVATE_KEY_ENV = 'DTCP_SOURCE_PRIVATE_KEY'

# 証明書 byte 2 の下位 3 bit は C2 / AL / AP (Volume 1 Figure 7)
_AL_FLAG = 0x02
_AP_FLAG = 0x01


class SourceCredentialsError(Exception):
    """値は含めない。"""


def load_source_credentials(env: Mapping[str, str] | None = None) -> DeviceCredentials:
    """16 進文字列の証明書 (88 byte) と秘密鍵 (20 byte) を読み、署名と鍵の対応を検証する。"""
    source = os.environ if env is None else env
    try:
        certificate = bytes.fromhex(source[CERTIFICATE_ENV].strip())
        private_key = bytes.fromhex(source[PRIVATE_KEY_ENV].strip())
    except (KeyError, ValueError) as ex:
        raise SourceCredentialsError('DTCP Source の認証情報が未設定、または 16 進文字列ではありません') from None
    try:
        return DeviceCredentials(certificate=certificate, private_key=private_key)
    except Exception:  # 値を含みうる pydantic / DTCP の例外文を外へ出さない
        raise SourceCredentialsError('DTCP Source の認証情報が不正です (証明書の署名、または鍵の対応を確認してください)') from None


def has_additional_localization(certificate: bytes) -> bool:
    return len(certificate) > 2 and bool(certificate[2] & _AL_FLAG)


def is_authentication_proxy(certificate: bytes) -> bool:
    return len(certificate) > 2 and bool(certificate[2] & _AP_FLAG)
