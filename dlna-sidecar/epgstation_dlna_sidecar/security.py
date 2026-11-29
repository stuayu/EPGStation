"""機器から来た値 (URL・応答 XML・保存先) の検証。

- 接続先の URL はプライベート IP / リンクローカルの HTTP(S) だけ受理する (ホスト名は解決して全件を確認する)
- リダイレクトは追従しない (各ホップを改めて検証する手段が無いため)
- 機器記述・SOAP 応答 XML は 4 MiB で打ち切る (pydtcpip には上限が無い)
- 保存先はエンコーダ任せにせず、絶対パスで親ディレクトリが存在するものだけ受理する
"""

import asyncio
import ipaddress
import socket
from pathlib import Path, PureWindowsPath
from urllib.parse import urlsplit

import aiohttp
from aiohttp.abc import AbstractResolver
from aiohttp.resolver import DefaultResolver

MAX_XML_BYTES = 4 * 1024 * 1024
# クラウドのメタデータサービス (リンクローカル内にあるが SSRF の標的になるため拒否する)
BLOCKED_ADDRESSES = frozenset({ipaddress.ip_address('169.254.169.254'), ipaddress.ip_address('fd00:ec2::254')})

NETWORKS = tuple(
    ipaddress.ip_network(n)
    for n in (
        '10.0.0.0/8',
        '172.16.0.0/12',
        '192.168.0.0/16',
        '169.254.0.0/16',
        'fc00::/7',
        'fe80::/10',
    )
)


class UnsafeURL(ValueError):
    """接続先がプライベート IP / リンクローカルの HTTP(S) でない。"""


def allowed_ip(value: str) -> bool:
    """
    アドレスがプライベート IP / リンクローカルかを判定する。

    Args:
        value (str): IP アドレス文字列 (IPv6 のゾーン ID 付きも可)

    Returns:
        bool: 許可する範囲なら true
    """
    try:
        addr = ipaddress.ip_address(value.split('%', 1)[0])
        if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped:
            addr = addr.ipv4_mapped
        if addr in BLOCKED_ADDRESSES:
            return False
        return any(addr in n for n in NETWORKS if n.version == addr.version)
    except ValueError:
        return False


def is_lan_ipv4(value: str) -> bool:
    """
    LAN 側の IPv4 アドレス (受信の bind 先など) かを判定する。0.0.0.0 などの全インターフェース指定は含まない。

    Args:
        value (str): アドレス文字列

    Returns:
        bool: プライベート IPv4 / リンクローカル IPv4 なら true
    """
    try:
        return ipaddress.ip_address(value).version == 4 and allowed_ip(value)
    except ValueError:
        return False


async def validate_url(url: str) -> None:
    """
    接続先 URL を検証する。ホスト名は解決し、1 件でも許可範囲外のアドレスがあれば拒否する。

    Args:
        url (str): 接続先

    Raises:
        UnsafeURL: 不許可の URL
    """
    try:
        parts = urlsplit(url)
        if (
            parts.scheme not in ('http', 'https')
            or not parts.hostname
            or parts.username is not None
            or parts.password is not None
        ):
            raise ValueError
        port = parts.port or (443 if parts.scheme == 'https' else 80)
        addresses = await asyncio.get_running_loop().getaddrinfo(parts.hostname, port, type=socket.SOCK_STREAM)
        if not addresses or any(not allowed_ip(item[4][0]) for item in addresses):
            raise ValueError
    except (ValueError, OSError):
        raise UnsafeURL('URL is not a private or link-local HTTP address') from None


def validate_output_path(value: object) -> Path:
    """
    保存先ファイルの絶対パスを検証する。親ディレクトリが存在し、.. を含まないこと。

    Args:
        value (object): params の値

    Returns:
        Path: 検証済みのパス

    Raises:
        ValueError: 不正なパス
    """
    if not isinstance(value, str) or not value or '\x00' in value:
        raise ValueError('Invalid outputPath')
    path = Path(value)
    if (
        not path.is_absolute()
        or '..' in path.parts
        or '..' in PureWindowsPath(value).parts
        or not path.parent.is_dir()
        or not path.name
    ):
        raise ValueError('Invalid outputPath')
    return path


def validate_output_dir(value: object) -> Path:
    """
    保存先ディレクトリの絶対パスを検証する。存在するディレクトリで、.. を含まないこと。

    Args:
        value (object): params の値

    Returns:
        Path: 検証済みのディレクトリ

    Raises:
        ValueError: 不正なディレクトリ
    """
    if not isinstance(value, str) or not value or '\x00' in value:
        raise ValueError('Invalid outputDir')
    path = Path(value)
    if not path.is_absolute() or '..' in path.parts or '..' in PureWindowsPath(value).parts or not path.is_dir():
        raise ValueError('Invalid outputDir')
    return path


class PrivateResolver(AbstractResolver):
    """名前解決結果に許可範囲外のアドレスが 1 つでもあれば接続しない resolver。"""

    def __init__(self) -> None:
        """既定の resolver を包む。"""
        self.resolver = DefaultResolver()

    async def resolve(self, host, port=0, family=socket.AF_INET):
        """
        ホストを解決し、全件が許可範囲内の場合だけ返す。

        Args:
            host (str): ホスト名
            port (int): ポート
            family (int): アドレスファミリ

        Returns:
            list: aiohttp 形式の解決結果

        Raises:
            OSError: 許可範囲外のアドレスを含む
        """
        results = await self.resolver.resolve(host, port, family)
        if not results or any(not allowed_ip(result['host']) for result in results):
            raise OSError('Destination is not private or link-local')
        return results

    async def close(self) -> None:
        """既定 resolver を閉じる。"""
        await self.resolver.close()


class LimitedResponse(aiohttp.ClientResponse):
    """本文を 4 MiB までしか読まない応答。超えたら接続を閉じて ValueError にする。"""

    async def read(self):
        """
        本文を読む (上限つき)。

        Returns:
            bytes: 本文

        Raises:
            ValueError: 本文が 4 MiB を超えた
        """
        if self._body is None:
            chunks = []
            size = 0
            async for chunk in self.content.iter_chunked(65536):
                size += len(chunk)
                if size > MAX_XML_BYTES:
                    self.close()
                    raise ValueError('XML response exceeds 4 MiB')
                chunks.append(chunk)
            self._body = b''.join(chunks)
        return self._body


class GuardedSession(aiohttp.ClientSession):
    """各リクエストの前に接続先を検証し、リダイレクトを拒否する HTTP セッション。"""

    async def _request(self, method, url, **kwargs):
        """
        リクエストを検証してから送る。

        Args:
            method (str): HTTP メソッド
            url (str): 接続先
            **kwargs: aiohttp へそのまま渡す引数

        Returns:
            aiohttp.ClientResponse: 応答 (3xx は ValueError)

        Raises:
            UnsafeURL: 接続先が不許可
            ValueError: リダイレクトを受けた
        """
        kwargs['allow_redirects'] = False
        await validate_url(str(url))
        response = await super()._request(method, url, **kwargs)
        if 300 <= response.status < 400:
            response.close()
            raise ValueError('Redirects are not allowed')
        return response


def make_session(*, limited: bool = True) -> GuardedSession:
    """
    検証つきの HTTP セッションを作る。

    Args:
        limited (bool): 応答本文を 4 MiB で打ち切るか (機器記述・SOAP 用。メディア本体は false)

    Returns:
        GuardedSession: セッション
    """
    return GuardedSession(
        connector=aiohttp.TCPConnector(resolver=PrivateResolver(), use_dns_cache=False),
        response_class=LimitedResponse if limited else aiohttp.ClientResponse,
    )
