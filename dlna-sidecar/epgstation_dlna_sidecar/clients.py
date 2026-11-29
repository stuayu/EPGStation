"""pydtcpip のクライアントを、接続先検証つきで包む。認証情報は環境変数からだけ読む。"""

import hashlib
import logging
import os
from pathlib import Path
from typing import Any

from pydtcpip.client import DTCPClient
from pydtcpip.dlna.client import DLNAClient
from pydtcpip.dtcp.crypto import DeviceCredentials
from pydtcpip.errors import DLNAError
from pydtcpip.models import MediaInfo

from .protocol import RPCError
from .security import allowed_ip, validate_url

LOG = logging.getLogger(__name__)

CERTIFICATE_ENV = 'PYDTCPIP_CERTIFICATE'
PRIVATE_KEY_ENV = 'PYDTCPIP_PRIVATE_KEY'


def credentials() -> DeviceCredentials:
    """
    環境変数から DTCP-IP 認証情報を読む。値は例外・ログへ出さない。

    Returns:
        DeviceCredentials: 認証情報

    Raises:
        RPCError: 未設定 (CREDENTIALS_REQUIRED) または不正 (INVALID_CREDENTIALS)
    """
    cert = os.environ.get(CERTIFICATE_ENV)
    key = os.environ.get(PRIVATE_KEY_ENV)
    if not cert or not key:
        raise RPCError('CREDENTIALS_REQUIRED', 'DTCP credentials are required')
    try:
        return DeviceCredentials(certificate=bytes.fromhex(cert), private_key=bytes.fromhex(key))
    except Exception:
        raise RPCError('INVALID_CREDENTIALS', 'Invalid DTCP credentials') from None


class SafeDTCPClient(DTCPClient):
    """probe / move の接続先 (HEAD 応答の認証端点を含む) を検証する DTCP クライアント。"""

    async def probe(self, target: Any, **kwargs: Any) -> MediaInfo:
        """
        HEAD で転送情報を得る。接続先と認証端点が許可範囲内であることを確認する。

        Args:
            target (Resource | str): リソースまたは URL
            **kwargs: DTCPClient.probe へ渡す引数

        Returns:
            MediaInfo: 転送情報

        Raises:
            UnsafeURL: 接続先が不許可
            ValueError: 認証端点が不許可
        """
        await validate_url(target if isinstance(target, str) else target.url)
        info = await super().probe(target, **kwargs)
        if not allowed_ip(info.host):
            raise ValueError('DTCP endpoint must be a private IP address')
        return info


class SafeDLNAClient(DLNAClient):
    """SSDP で見つかった機器の記述取得に失敗しても、検索全体を止めないクライアント。"""

    async def _get_discovered_server(self, location: str):
        """
        記述を取得する。許可範囲外・取得失敗の機器は警告を出して除外する。

        Args:
            location (str): 記述 URL

        Returns:
            MediaServer | None: 取得できた機器
        """
        try:
            return await self.get_server(location)
        except (DLNAError, ValueError, OSError) as ex:
            LOG.warning('Skipped a device whose description could not be used (%s)', type(ex).__name__)
            return None


def file_result(path: Path) -> dict[str, Any]:
    """
    保存済みファイルのパス・サイズ・SHA-256 を返す (1 MiB ずつ読む)。

    Args:
        path (Path): ファイル

    Returns:
        dict[str, Any]: {path, size, sha256}
    """
    digest = hashlib.sha256()
    size = 0
    with path.open('rb') as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
            size += len(chunk)
    return {'path': str(path), 'size': size, 'sha256': digest.hexdigest()}
