"""接続先・保存先・応答サイズの検証。機器に接続する前に判定されることを確かめる。"""

import asyncio
import socket

import pytest

from epgstation_dlna_sidecar.clients import SafeDLNAClient
from epgstation_dlna_sidecar.security import (
    LimitedResponse,
    UnsafeURL,
    allowed_ip,
    is_lan_ipv4,
    validate_output_dir,
    validate_output_path,
    validate_url,
)


@pytest.mark.parametrize('address', ['10.1.2.3', '172.16.0.1', '192.168.3.4', '169.254.2.3', 'fd00::1', 'fe80::1'])
def test_private_and_link_local_addresses_are_accepted(address):
    assert allowed_ip(address)


@pytest.mark.parametrize('address', ['8.8.8.8', '127.0.0.1', '::1', '224.0.0.1', '::ffff:8.8.8.8', '0.0.0.0'])
def test_public_loopback_multicast_and_wildcard_addresses_are_rejected(address):
    assert not allowed_ip(address)


@pytest.mark.parametrize('address,expected', [
    ('192.168.10.5', True),
    ('169.254.1.1', True),
    ('0.0.0.0', False),
    ('8.8.8.8', False),
    ('fe80::1', False),
    ('not-an-ip', False),
])
def test_lan_interface_must_be_private_ipv4_and_not_wildcard(address, expected):
    assert is_lan_ipv4(address) is expected


async def test_hostname_with_mixed_public_and_private_answers_is_rejected(monkeypatch):
    async def resolve(*args, **kwargs):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('192.168.1.2', 80)),
                (socket.AF_INET, socket.SOCK_STREAM, 6, '', ('8.8.8.8', 80))]

    monkeypatch.setattr(asyncio.get_running_loop(), 'getaddrinfo', resolve)
    with pytest.raises(UnsafeURL):
        await validate_url('http://recorder.example/device.xml')


async def test_hostname_with_only_private_answers_is_accepted(monkeypatch):
    async def resolve(*args, **kwargs):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('192.168.1.2', 80))]

    monkeypatch.setattr(asyncio.get_running_loop(), 'getaddrinfo', resolve)
    await validate_url('http://recorder.example/device.xml')


@pytest.mark.parametrize('url', [
    'file:///etc/passwd',
    'http://user:secret@192.168.1.2/device.xml',
    'http://192.168.1.2:99999/device.xml',
    'ftp://192.168.1.2/device.xml',
])
async def test_invalid_scheme_credentials_and_port_are_rejected(url):
    with pytest.raises(UnsafeURL):
        await validate_url(url)


def test_unsafe_url_is_a_value_error_for_generic_handlers():
    assert issubclass(UnsafeURL, ValueError)


@pytest.mark.parametrize('size,accepted', [(4 * 1024 * 1024, True), (4 * 1024 * 1024 + 1, False)])
async def test_xml_response_size_limit_is_enforced_while_reading(size, accepted):
    class Content:
        async def iter_chunked(self, _size):
            remaining = size
            while remaining:
                chunk = b'x' * min(65536, remaining)
                remaining -= len(chunk)
                yield chunk

    class Response:
        _body = None
        content = Content()
        closed = False

        def close(self):
            self.closed = True

    response = Response()
    if accepted:
        body = await LimitedResponse.read(response)
        assert len(body) == size
        assert not response.closed
    else:
        with pytest.raises(ValueError, match='4 MiB'):
            await LimitedResponse.read(response)
        assert response.closed


def test_output_path_must_be_absolute_with_existing_parent(tmp_path):
    assert validate_output_path(str(tmp_path / 'ok.ts')) == tmp_path / 'ok.ts'
    for bad in ['relative.ts', str(tmp_path / '..' / 'x.ts'), str(tmp_path / 'missing' / 'x.ts'), 'a\x00b', None]:
        with pytest.raises(ValueError):
            validate_output_path(bad)


def test_output_dir_must_be_an_existing_absolute_directory(tmp_path):
    assert validate_output_dir(str(tmp_path)) == tmp_path
    for bad in ['relative', str(tmp_path / 'missing'), str(tmp_path / '..'), None]:
        with pytest.raises(ValueError):
            validate_output_dir(bad)


async def test_discovered_device_with_unusable_description_is_skipped(monkeypatch):
    client = SafeDLNAClient()

    async def get_server(location):
        raise UnsafeURL('public address')

    monkeypatch.setattr(client, 'get_server', get_server)
    assert await client._get_discovered_server('http://8.8.8.8/device.xml') is None
    await client.close()


def test_cloud_metadata_address_is_rejected():
    from epgstation_dlna_sidecar.security import allowed_ip

    assert allowed_ip('169.254.169.254') is False
    assert allowed_ip('fd00:ec2::254') is False
    assert allowed_ip('169.254.10.20') is True
