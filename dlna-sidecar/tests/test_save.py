"""startSave (ストリーム保存) を、偽の DTCP クライアントと偽の HTTP 配信で実際の RPCServer に通す。

ストリーム保存は Move ではない。機器へ FINALIZE を送らず、録画も残りコピー回数も変えない。
実機のストリーム保存・移動は行わない。
"""

import hashlib

import pytest
from pydtcpip.events import TransferProgressed, TransferStarted
from pydtcpip.models import ProtocolInfo, Resource

from epgstation_dlna_sidecar import plain_copy
from epgstation_dlna_sidecar import server as server_module
from epgstation_dlna_sidecar.server import RPCServer
from support import FAKE_LOCATION, make_recording, make_resource

DATA = b'stream-saved-data'
SHA256_DATA = hashlib.sha256(DATA).hexdigest()


def make_server():
    server = RPCServer()
    messages: list[dict] = []
    server.send = messages.append
    return server, messages


def save_params(out, transfer_id='s1', resource_index=None):
    return {'transferId': transfer_id, 'location': FAKE_LOCATION, 'objectId': 'rec1', 'outputPath': str(out),
            'resourceIndex': resource_index}


def response_for(messages, request_id):
    return next(m for m in messages if m.get('id') == request_id)


def plain_resource(url='http://192.168.10.3/rec1/plain.ts') -> Resource:
    """DTCP-IP ではない (保護されていない) 録画の resource。"""
    return Resource(
        url=url,
        protocol_info=ProtocolInfo(raw='http-get:*:video/mpeg:DLNA.ORG_PN=MPEG_TS_HD', protocol='http-get', network='*',
                                   content_type='video/mpeg', parameters={}, content_type_parameters={}),
        attributes={'duration': '0:30:00', 'size': '17'},
        raw_xml='<res/>',
    )


class Calls:
    def __init__(self) -> None:
        self.stream_calls = 0
        self.move_calls = 0
        self.plain_calls = 0


@pytest.fixture
def env(monkeypatch):
    calls = Calls()
    state = {'recording': make_recording(), 'protected': True}

    class FakeDTCPClient:
        def __init__(self, credential, http_session=None):
            pass

        async def move(self, *args, **kwargs):
            calls.move_calls += 1
            raise AssertionError('ストリーム保存は Move を呼ばない')

        async def stream(self, target, write, *, on_event):
            calls.stream_calls += 1
            await on_event(TransferStarted(transfer_id='x', total_http_bytes=len(DATA), total_content_bytes=len(DATA)))
            await write(DATA)
            await on_event(TransferProgressed(transfer_id='x', http_bytes=len(DATA), content_bytes=len(DATA),
                                        written_bytes=len(DATA)))
            return len(DATA)

    async def recording_at(self, location, object_id):
        return state['recording']

    monkeypatch.setattr(server_module, 'SafeDTCPClient', FakeDTCPClient)
    monkeypatch.setattr(server_module, 'credentials', lambda: object())
    monkeypatch.setattr(RPCServer, 'recording_at', recording_at)
    monkeypatch.setattr(server_module, 'is_protected', lambda recording: state['protected'])
    state['calls'] = calls
    return state


async def test_dtcp_stream_save_writes_file_without_move_or_finalize(tmp_path, env):
    out = tmp_path / 'rec.ts'
    server, messages = make_server()
    await server.handle({'id': 1, 'method': 'startSave', 'params': save_params(out)})

    result = response_for(messages, 1)['result']
    assert result == {'transferId': 's1', 'outputPath': str(out), 'bytes': len(DATA), 'sha256': SHA256_DATA}
    assert out.read_bytes() == DATA
    assert env['calls'].stream_calls == 1 and env['calls'].move_calls == 0
    events = [m for m in messages if m.get('event') == 'transfer']
    # FINALIZE は送らない (機器へ何も確定しない)
    assert all(event.get('finalizeSent') is not True for event in events)
    assert events[-1]['state'] == 'COMPLETED'


async def test_dtcp_stream_save_refuses_non_original_quality(tmp_path, env):
    env['recording'] = make_recording(resources=(make_resource(converted='1'),))
    server, messages = make_server()
    await server.handle({'id': 2, 'method': 'startSave', 'params': save_params(tmp_path / 'rec.ts', resource_index=1)})
    assert response_for(messages, 2)['error']['code'] == 'RESOURCE_UNAVAILABLE'
    assert env['calls'].stream_calls == 0
    assert not (tmp_path / 'rec.ts').exists()


async def test_dtcp_stream_save_needs_credentials(tmp_path, env, monkeypatch):
    from epgstation_dlna_sidecar.protocol import RPCError

    def no_credentials():
        raise RPCError('CREDENTIALS_REQUIRED', 'DTCP credentials are required')

    monkeypatch.setattr(server_module, 'credentials', no_credentials)
    server, messages = make_server()
    await server.handle({'id': 3, 'method': 'startSave', 'params': save_params(tmp_path / 'rec.ts')})
    assert response_for(messages, 3)['error']['code'] == 'CREDENTIALS_REQUIRED'
    assert env['calls'].stream_calls == 0


async def test_unprotected_recording_is_copied_over_http_without_dtcp_credentials(tmp_path, env, monkeypatch):
    from epgstation_dlna_sidecar.protocol import RPCError

    def no_credentials():
        raise RPCError('CREDENTIALS_REQUIRED', 'DTCP credentials are required')

    saved = {}

    async def fake_save_plain(location, resource_url, output, on_event):
        saved['url'] = resource_url
        output.write_bytes(DATA)
        return len(DATA)

    monkeypatch.setattr(server_module, 'credentials', no_credentials)
    monkeypatch.setattr(server_module, 'save_plain', fake_save_plain)
    env['protected'] = False
    env['recording'] = make_recording(resources=(plain_resource(),))
    out = tmp_path / 'plain.ts'
    server, messages = make_server()
    await server.handle({'id': 4, 'method': 'startSave', 'params': save_params(out)})
    assert response_for(messages, 4)['result']['bytes'] == len(DATA)
    assert saved['url'] == 'http://192.168.10.3/rec1/plain.ts'
    assert env['calls'].stream_calls == 0 and env['calls'].move_calls == 0


async def test_unprotected_resource_of_a_protected_recording_is_refused(tmp_path, env, monkeypatch):
    # 版は保護されていないが、録画は保護されている (食い違い)。保護の有無を確かめられないので複製しない
    async def must_not_copy(*args, **kwargs):
        raise AssertionError('保護されている録画は HTTP で複製しない')

    monkeypatch.setattr(server_module, 'save_plain', must_not_copy)
    env['protected'] = True
    env['recording'] = make_recording(resources=(plain_resource(),))
    server, messages = make_server()
    await server.handle({'id': 5, 'method': 'startSave', 'params': save_params(tmp_path / 'x.ts', resource_index=1)})
    assert response_for(messages, 5)['error']['code'] == 'RESOURCE_UNAVAILABLE'


async def test_existing_output_is_not_overwritten(tmp_path, env):
    out = tmp_path / 'rec.ts'
    out.write_bytes(b'existing')
    server, messages = make_server()
    await server.handle({'id': 6, 'method': 'startSave', 'params': save_params(out)})
    assert response_for(messages, 6)['error']['code'] == 'OUTPUT_IN_USE'
    assert out.read_bytes() == b'existing'


async def test_plain_copy_checks_host_and_full_receipt(tmp_path, monkeypatch):
    assert plain_copy.same_host('http://192.168.10.3/d.xml', 'http://192.168.10.3:8200/a.ts') is True
    assert plain_copy.same_host('http://192.168.10.3/d.xml', 'http://192.168.10.9/a.ts') is False

    events = []

    async def ok(url):
        return None

    monkeypatch.setattr(plain_copy, 'validate_url', ok)

    class Content:
        def __init__(self, chunks):
            self.chunks = chunks

        async def iter_chunked(self, size):
            for chunk in self.chunks:
                yield chunk

    class Response:
        def __init__(self, status, total, chunks):
            self.status, self.content_length, self.content = status, total, Content(chunks)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

    class Session:
        def __init__(self, response):
            self.response = response

        def get(self, url, **kwargs):
            assert kwargs.get('allow_redirects') is False
            return self.response

        async def close(self):
            pass

    # 全体を受け取れた
    monkeypatch.setattr(plain_copy, 'make_session', lambda limited=True: Session(Response(200, 6, [b'abc', b'def'])))
    out = tmp_path / 'ok.ts'
    assert await plain_copy.save_plain('http://192.168.10.3/d.xml', 'http://192.168.10.3/a.ts', out, events.append) == 6
    assert out.read_bytes() == b'abcdef'
    assert [e.type for e in events][0] == 'transfer_started'

    # 長さに足りないまま終わったものは、完成扱いにせず破棄する
    from epgstation_dlna_sidecar.protocol import RPCError
    monkeypatch.setattr(plain_copy, 'make_session', lambda limited=True: Session(Response(200, 10, [b'abc'])))
    out2 = tmp_path / 'short.ts'
    with pytest.raises(RPCError):
        await plain_copy.save_plain('http://192.168.10.3/d.xml', 'http://192.168.10.3/a.ts', out2, events.append)
    assert not out2.exists()

    # 200 以外
    monkeypatch.setattr(plain_copy, 'make_session', lambda limited=True: Session(Response(404, None, [])))
    with pytest.raises(RPCError):
        await plain_copy.save_plain('http://192.168.10.3/d.xml', 'http://192.168.10.3/a.ts', tmp_path / 'x.ts',
                                    events.append)

    # 別ホストの配信 URL は取得しない
    with pytest.raises(RPCError):
        await plain_copy.save_plain('http://192.168.10.3/d.xml', 'http://192.168.10.9/a.ts', tmp_path / 'y.ts',
                                    events.append)
