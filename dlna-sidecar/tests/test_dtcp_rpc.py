"""DTCP-IP Source の RPC (startDtcpSource / registerDtcpContent / stopDtcpSource) を確かめる。合成の認証情報だけを使う。"""
from __future__ import annotations

import asyncio

import pytest

from epgstation_dlna_sidecar.protocol import RPCError
from epgstation_dlna_sidecar.server import RPCServer
from tests.dtcp_support import make_authority, make_credentials, trust


def allow_loopback(monkeypatch):
    # テストはループバックで待ち受ける (本番は私的 LAN アドレスだけ)
    from epgstation_dlna_sidecar import server

    original = server.is_lan_ipv4
    monkeypatch.setattr(server, 'is_lan_ipv4', lambda value: value == '127.0.0.1' or original(value))


def env_with_credentials(monkeypatch):
    allow_loopback(monkeypatch)
    authority = make_authority()
    trust(monkeypatch, authority)
    credentials = make_credentials(authority, 0x1122334455)
    monkeypatch.setenv('DTCP_SOURCE_CERTIFICATE', credentials.certificate.hex())
    monkeypatch.setenv('DTCP_SOURCE_PRIVATE_KEY', credentials.private_key.hex())


def run(coro):
    return asyncio.run(coro)


def test_start_without_credentials_is_refused(monkeypatch):
    allow_loopback(monkeypatch)
    monkeypatch.delenv('DTCP_SOURCE_CERTIFICATE', raising=False)
    monkeypatch.delenv('DTCP_SOURCE_PRIVATE_KEY', raising=False)
    with pytest.raises(RPCError) as raised:
        run(RPCServer()._start_dtcp_source(1, {'interface': '127.0.0.1'}))
    assert raised.value.code == 'NOT_CONFIGURED'


def test_public_interface_is_refused(monkeypatch):
    env_with_credentials(monkeypatch)
    with pytest.raises(RPCError) as raised:
        run(RPCServer()._start_dtcp_source(1, {'interface': '8.8.8.8'}))
    assert raised.value.code == 'INVALID_PARAMS'


def test_register_requires_running_source():
    with pytest.raises(RPCError) as raised:
        run(RPCServer()._register_dtcp_content(1, {'items': []}))
    assert raised.value.code == 'NOT_RUNNING'


def test_start_register_stop(monkeypatch, tmp_path):
    env_with_credentials(monkeypatch)
    media = tmp_path / 'a.ts'
    media.write_bytes(b'\x47' * 1880)

    async def scenario():
        rpc = RPCServer()
        started = await rpc._start_dtcp_source(1, {'interface': '127.0.0.1'})
        assert started['akePort'] > 0 and started['httpPort'] > 0
        assert 'DTCP1HOST=127.0.0.1' in started['protocolInfo']
        with pytest.raises(RPCError) as again:
            await rpc._start_dtcp_source(2, {'interface': '127.0.0.1'})
        assert again.value.code == 'ALREADY_RUNNING'
        bads = ({'contentId': '../x', 'path': str(media)}, {'contentId': 'a', 'path': 'relative.ts'}, {'contentId': 'a', 'path': str(tmp_path / '..' / 'a.ts')})
        for bad in bads:
            with pytest.raises(RPCError) as invalid:
                await rpc._register_dtcp_content(3, {'items': [bad]})
            assert invalid.value.code == 'INVALID_PARAMS'
        with pytest.raises(RPCError):
            await rpc._register_dtcp_content(3, {'items': 'x'})
        assert rpc.dtcp_contents == {}
        registered = await rpc._register_dtcp_content(4, {'items': [{'contentId': 'rec-1', 'path': str(media)}]})
        assert registered == {'registered': 1}
        live = await rpc._register_dtcp_content(4, {'items': [{'contentId': 'live-1', 'liveUrl': 'http://127.0.0.1:8200/live/3248017408.ts'}]})
        assert live == {'registered': 1}
        for bad_url in ('http://8.8.8.8:8200/live/1.ts', 'http://127.0.0.1:8200/media/1.ts', 'https://127.0.0.1/live/1.ts', 'http://127.0.0.1:8200/live/../x.ts'):
            with pytest.raises(RPCError) as invalid_live:
                await rpc._register_dtcp_content(4, {'items': [{'contentId': 'live-2', 'liveUrl': bad_url}]})
            assert invalid_live.value.code == 'INVALID_PARAMS'
        recorded = await rpc._register_dtcp_content(4, {'items': [{'contentId': '12', 'mediaUrl': 'http://127.0.0.1:8200/media/12.m2ts'}]})
        assert recorded == {'registered': 1}
        for bad_url in ('http://8.8.8.8:8200/media/12.m2ts', 'http://127.0.0.1:8200/live/12.m2ts', 'http://127.0.0.1:8200/media/12.ts', 'http://127.0.0.1:8200/media/../12.m2ts'):
            with pytest.raises(RPCError) as invalid_media:
                await rpc._register_dtcp_content(4, {'items': [{'contentId': '13', 'mediaUrl': bad_url}]})
            assert invalid_media.value.code == 'INVALID_PARAMS'
        assert rpc.dtcp_source.content_url('rec-1').endswith('/dtcp/rec-1')
        assert await rpc._stop_dtcp_source(5, {}) == {'stopped': True}
        assert rpc.dtcp_contents == {}
        assert await rpc._stop_dtcp_source(6, {}) == {'stopped': False}

    run(scenario())


def test_credential_values_never_appear_in_errors(monkeypatch):
    allow_loopback(monkeypatch)
    monkeypatch.setenv('DTCP_SOURCE_CERTIFICATE', 'ab' * 88)
    monkeypatch.setenv('DTCP_SOURCE_PRIVATE_KEY', 'cd' * 20)
    with pytest.raises(RPCError) as raised:
        run(RPCServer()._start_dtcp_source(1, {'interface': '127.0.0.1'}))
    assert 'ab' * 8 not in raised.value.message and 'cd' * 8 not in raised.value.message


def test_live_content_resolves_without_registration(monkeypatch):
    env_with_credentials(monkeypatch)

    async def scenario():
        rpc = RPCServer()
        await rpc._start_dtcp_source(1, {'interface': '127.0.0.1', 'liveUpstreamPort': 8200})
        try:
            resolve = rpc.dtcp_source._resolve
            live = resolve('live-3248017408')
            assert live is not None and live.url == 'http://127.0.0.1:8200/live/3248017408.ts'
            assert resolve('livet-3248017408').url == 'http://127.0.0.1:8200/live/3248017408.m2ts'
            assert resolve('live-x') is None and resolve('rec-1') is None
        finally:
            await rpc._stop_dtcp_source(2, {})

    run(scenario())
