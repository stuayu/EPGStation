"""閲覧系のメソッド (discover / describe / browse / getMetadata / ping) を偽機器で確かめる。"""

import pytest

from epgstation_dlna_sidecar import server as server_module
from epgstation_dlna_sidecar.server import RPCServer
from support import FAKE_LOCATION, FakeServer, make_recording


class FakeClient:
    """SafeDLNAClient の代わり。get_server と discover だけを持つ。"""

    def __init__(self, fake: FakeServer) -> None:
        self.fake = fake
        self.discover_calls: list[dict] = []

    async def get_server(self, location):
        assert location == FAKE_LOCATION
        return self.fake

    async def discover(self, **kwargs):
        self.discover_calls.append(kwargs)
        return [self.fake]


def make_server(fake: FakeServer | None = None):
    server = RPCServer()
    messages: list[dict] = []
    server.send = messages.append
    fake = fake or FakeServer()
    client = FakeClient(fake)

    async def ensure_client():
        return client

    server.ensure_client = ensure_client
    return server, messages, client


async def call(server, method, params, request_id=1):
    await server.handle({'id': request_id, 'method': method, 'params': params})


async def test_describe_returns_device_with_profile_flags():
    server, messages, _ = make_server()
    await call(server, 'describe', {'location': FAKE_LOCATION})
    device = messages[0]['result']['device']
    assert device['location'] == FAKE_LOCATION
    assert device['udn'] == 'uuid:fake-recorder'
    assert device['friendlyName'] == 'Fake Recorder'
    assert device['profile'] == {'name': 'generic', 'unverified': True}


async def test_browse_returns_typed_objects_and_counts():
    server, messages, _ = make_server()
    await call(server, 'browse', {'location': FAKE_LOCATION, 'objectId': '0', 'start': 0, 'count': 10})
    result = messages[0]['result']
    assert [obj['kind'] for obj in result['objects']] == ['container', 'item']
    assert result['numberReturned'] == 2
    assert result['totalMatches'] == 2
    assert result['updateId'] == 7


async def test_get_metadata_with_chapters_for_recording():
    server, messages, _ = make_server()
    await call(server, 'getMetadata', {'location': FAKE_LOCATION, 'objectId': 'rec1', 'withChapters': True})
    result = messages[0]['result']
    assert result['object']['kind'] == 'item'
    assert result['chapters']['known'] is True
    assert result['chapters']['chapters'][1] == {'positionMs': 60000, 'isEstimated': True}


async def test_get_metadata_without_chapters_returns_null_chapters():
    server, messages, _ = make_server()
    await call(server, 'getMetadata', {'location': FAKE_LOCATION, 'objectId': 'sub'})
    assert messages[0]['result']['chapters'] is None
    assert messages[0]['result']['object']['kind'] == 'container'


async def test_copy_count_zero_and_unknown_are_distinguished_in_item():
    server, messages, _ = make_server(FakeServer(recording=make_recording(copy_count=0)))
    await call(server, 'getMetadata', {'location': FAKE_LOCATION, 'objectId': 'rec1'})
    assert messages[0]['result']['object']['remainingCopies'] == {'copyCount': 0, 'known': True, 'source': 'metadata'}

    server, messages, _ = make_server(FakeServer(recording=make_recording(copy_count=None)))
    await call(server, 'getMetadata', {'location': FAKE_LOCATION, 'objectId': 'rec1'})
    assert messages[0]['result']['object']['remainingCopies']['copyCount'] is None


async def test_discover_passes_interface_timeout_and_port():
    server, messages, client = make_server()
    await call(server, 'discover', {'timeoutMs': 1500, 'interface': '192.168.10.5', 'port': 0,
                                     'includeAnnouncements': False})
    assert client.discover_calls == [{'timeout': 1.5, 'interface': '192.168.10.5', 'port': 0,
                                      'include_announcements': False}]
    assert messages[0]['result']['devices'][0]['location'] == FAKE_LOCATION


@pytest.mark.parametrize('params', [
    {'interface': '0.0.0.0'},
    {'interface': '8.8.8.8'},
    {'timeoutMs': 50},
    {'timeoutMs': '3000'},
    {'port': 70000},
    {'includeAnnouncements': 'yes'},
])
async def test_discover_rejects_invalid_parameters(params):
    server, messages, client = make_server()
    await call(server, 'discover', params)
    assert messages[0]['error']['code'] == 'INVALID_PARAMS'
    assert client.discover_calls == []


@pytest.mark.parametrize('location', [
    'http://8.8.8.8/device.xml',
    'file:///etc/passwd',
    'http://user:secret@192.168.10.3/device.xml',
])
async def test_describe_rejects_public_and_non_http_locations(location):
    server, messages, _ = make_server()
    server.ensure_client = None  # 検証前に接続しないことも確かめる (呼ばれれば TypeError になる)
    await server.handle({'id': 3, 'method': 'describe', 'params': {'location': location}})
    assert messages[0]['error']['code'] == 'URL_NOT_ALLOWED'


async def test_browse_rejects_invalid_counters():
    server, messages, _ = make_server()
    await call(server, 'browse', {'location': FAKE_LOCATION, 'objectId': '0', 'start': -1})
    await call(server, 'browse', {'location': FAKE_LOCATION, 'objectId': '0', 'count': True}, request_id=2)
    assert [m['error']['code'] for m in messages] == ['INVALID_PARAMS', 'INVALID_PARAMS']


async def test_ping_reports_protocol_version_and_library_version():
    server, messages, _ = make_server()
    await call(server, 'ping', {})
    result = messages[0]['result']
    assert result['protocolVersion'] == 1
    assert result['pydtcpipVersion'] == server_module.pydtcpip_version()
    assert result['pydtcpipVersion'] != ''
