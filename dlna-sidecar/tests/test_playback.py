"""startPlayback / stopPlayback を、偽の DTCP クライアントと実在するループバックの受け口で通す。

録画は読むだけで、Move / FINALIZE / COMPLETE は呼ばないことを確かめる (コピー回数を消費しない)。
トークン・機器 URL は通知にも応答にも出さない。
"""

import asyncio
import json

import pytest
from pydtcpip.errors import DLNAError

from epgstation_dlna_sidecar import server as server_module
from epgstation_dlna_sidecar.server import RPCServer
from support import FAKE_LOCATION, make_recording

TOKEN = 'a' * 64
PLAYBACK_ID = '11111111-2222-4333-8444-555555555555'


class Harness:
    """各テストが差し替える stream の振る舞いと、呼ばれたメソッドの記録。"""

    def __init__(self) -> None:
        self.behavior = None
        self.calls: list[str] = []
        self.time_ranges: list = []


@pytest.fixture
def playback(monkeypatch):
    harness = Harness()

    class FakeDTCPClient:
        def __init__(self, credential, http_session=None):
            pass

        async def stream(self, target, on_data, *, time_range=None, on_event=None):
            harness.calls.append('stream')
            harness.time_ranges.append(time_range)
            return await harness.behavior(on_data)

        async def move(self, *args, **kwargs):
            harness.calls.append('move')
            raise AssertionError('Move must not be called during playback')

        async def resume_move(self, *args, **kwargs):
            harness.calls.append('resume_move')
            raise AssertionError('FINALIZE must not be called during playback')

    monkeypatch.setattr(server_module, 'SafeDTCPClient', FakeDTCPClient)
    monkeypatch.setattr(server_module, 'credentials', lambda: object())
    monkeypatch.setattr(server_module, 'select_resource', lambda *args, **kwargs: object())
    # 既定は時間シークを広告する版。広告しない版のテストは harness.time_seek を False にする
    harness.time_seek = True
    monkeypatch.setattr(server_module.dto, 'supports_time_seek', lambda resource: harness.time_seek)

    async def recording_at(self, location, object_id):
        return make_recording()

    monkeypatch.setattr(RPCServer, 'recording_at', recording_at)
    return harness


class Feed:
    """テスト用の受け口。接続を受けて、届いたバイト列を記録する。"""

    def __init__(self) -> None:
        self.received = bytearray()
        self.connected = asyncio.Event()
        self.closed = asyncio.Event()
        self.server = None

    async def handle(self, reader, writer):
        self.connected.set()
        try:
            while chunk := await reader.read(65536):
                self.received += chunk
        finally:
            self.closed.set()
            writer.close()

    @property
    def port(self) -> int:
        return self.server.sockets[0].getsockname()[1]


async def start_feed() -> Feed:
    feed = Feed()
    feed.server = await asyncio.start_server(feed.handle, '127.0.0.1', 0)
    return feed


def make_server():
    server = RPCServer()
    messages: list[dict] = []
    server.send = messages.append
    return server, messages


def params(port: int, **overrides):
    value = {
        'playbackId': PLAYBACK_ID,
        'location': FAKE_LOCATION,
        'objectId': 'rec1',
        'resourceIndex': 1,
        'feedPort': port,
        'feedToken': TOKEN,
    }
    value.update(overrides)
    return value


def playback_events(messages):
    return [m for m in messages if m.get('event') == 'playback']


def response_for(messages, request_id):
    return next(m for m in messages if m.get('id') == request_id)


async def wait_until(predicate, timeout=5.0):
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while not predicate():
        if loop.time() > deadline:
            raise AssertionError('condition was not reached')
        await asyncio.sleep(0.01)


def writes(chunks):
    async def behavior(on_data):
        for chunk in chunks:
            await on_data(chunk)
        return sum(len(chunk) for chunk in chunks)

    return behavior


async def test_start_streams_decrypted_bytes_to_feed_and_reports_completion(playback):
    feed = await start_feed()
    server, messages = make_server()
    playback.behavior = writes([b'x' * 100, b'y' * 50])
    await server.handle({'id': 1, 'method': 'startPlayback', 'params': params(feed.port)})
    assert response_for(messages, 1) == {'id': 1, 'result': {'playbackId': PLAYBACK_ID}}
    await wait_until(lambda: playback_events(messages))
    assert playback_events(messages) == [
        {'event': 'playback', 'playbackId': PLAYBACK_ID, 'state': 'COMPLETED', 'bytes': 150}
    ]
    await wait_until(lambda: feed.closed.is_set())
    # 受け口は先頭にトークン、続けて復号データを受ける
    assert bytes(feed.received) == TOKEN.encode('ascii') + b'x' * 100 + b'y' * 50
    assert server.playbacks == {}
    feed.server.close()


async def test_playback_never_calls_move_or_finalize(playback):
    feed = await start_feed()
    server, messages = make_server()
    playback.behavior = writes([b'z' * 10])
    await server.handle({'id': 1, 'method': 'startPlayback', 'params': params(feed.port)})
    await wait_until(lambda: playback_events(messages))
    assert playback.calls == ['stream']
    assert playback_events(messages)[0]['state'] == 'COMPLETED'
    feed.server.close()


async def test_stop_cancels_the_stream_and_reports_cancelled(playback):
    feed = await start_feed()
    server, messages = make_server()
    started = asyncio.Event()

    async def behavior(on_data):
        started.set()
        await on_data(b'a' * 10)
        await asyncio.Event().wait()

    playback.behavior = behavior
    await server.handle({'id': 1, 'method': 'startPlayback', 'params': params(feed.port)})
    await asyncio.wait_for(started.wait(), 5)
    await server.handle({'id': 2, 'method': 'stopPlayback', 'params': {'playbackId': PLAYBACK_ID}})
    assert response_for(messages, 2) == {'id': 2, 'result': {'stopped': True}}
    await wait_until(lambda: playback_events(messages))
    assert playback_events(messages) == [
        {'event': 'playback', 'playbackId': PLAYBACK_ID, 'state': 'CANCELLED', 'bytes': 10}
    ]
    await wait_until(lambda: feed.closed.is_set())
    assert server.playbacks == {}
    feed.server.close()


async def test_stop_unknown_playback_reports_not_stopped():
    server, messages = make_server()
    await server.handle({'id': 3, 'method': 'stopPlayback', 'params': {'playbackId': PLAYBACK_ID}})
    assert messages == [{'id': 3, 'result': {'stopped': False}}]


async def test_device_failure_is_reported_without_url_or_token(playback):
    feed = await start_feed()
    server, messages = make_server()

    async def behavior(on_data):
        raise DLNAError(f'{FAKE_LOCATION}/rec?token=secret-value')

    playback.behavior = behavior
    await server.handle({'id': 1, 'method': 'startPlayback', 'params': params(feed.port)})
    await wait_until(lambda: playback_events(messages))
    event = playback_events(messages)[0]
    assert event['state'] == 'FAILED'
    assert event['error'] == {'code': 'DLNA_ERROR', 'message': 'Device request failed'}
    dumped = json.dumps(messages)
    assert 'secret-value' not in dumped and TOKEN not in dumped and FAKE_LOCATION not in dumped
    feed.server.close()


async def test_missing_or_invalid_params_are_refused_before_connecting(playback):
    server, messages = make_server()
    cases = [
        params(1, resourceIndex=None),
        params(1, feedToken='A' * 64),
        params(1, feedToken='a' * 63),
        params(0),
        params(65536),
    ]
    del cases[0]['resourceIndex']
    for index, value in enumerate(cases):
        await server.handle({'id': index + 1, 'method': 'startPlayback', 'params': value})
    for index in range(len(cases)):
        assert messages[index]['error']['code'] == 'INVALID_PARAMS'
    assert playback.calls == []


async def test_connection_refused_by_feed_is_io_error(playback):
    # 受け口を開いてすぐ閉じ、接続できないポートにする
    feed = await start_feed()
    port = feed.port
    feed.server.close()
    await feed.server.wait_closed()
    server, messages = make_server()
    await server.handle({'id': 1, 'method': 'startPlayback', 'params': params(port)})
    assert messages[0]['error']['code'] == 'IO_ERROR'
    assert server.playbacks == {}
    assert playback.calls == []


async def test_duplicate_playback_id_is_refused_while_active(playback):
    feed = await start_feed()
    server, messages = make_server()
    release = asyncio.Event()

    async def behavior(on_data):
        await release.wait()
        return 0

    playback.behavior = behavior
    await server.handle({'id': 1, 'method': 'startPlayback', 'params': params(feed.port)})
    await server.handle({'id': 2, 'method': 'startPlayback', 'params': params(feed.port)})
    assert messages[1]['error']['code'] == 'DUPLICATE_TRANSFER'
    release.set()
    await wait_until(lambda: playback_events(messages))
    feed.server.close()


async def test_device_refusing_stream_is_reported_as_failed_playback(playback):
    feed = await start_feed()
    server, messages = make_server()

    async def behavior(on_data):
        raise RuntimeError('boom')

    playback.behavior = behavior
    await server.handle({'id': 1, 'method': 'startPlayback', 'params': params(feed.port)})
    await wait_until(lambda: playback_events(messages))
    assert playback_events(messages)[0] == {
        'event': 'playback',
        'playbackId': PLAYBACK_ID,
        'state': 'FAILED',
        'bytes': 0,
        'error': {'code': 'INTERNAL_ERROR', 'message': 'Request failed'},
    }
    feed.server.close()


async def test_close_cancels_running_playbacks(playback):
    feed = await start_feed()
    server, messages = make_server()

    async def behavior(on_data):
        await asyncio.Event().wait()

    playback.behavior = behavior
    await server.handle({'id': 1, 'method': 'startPlayback', 'params': params(feed.port)})
    await server.close()
    assert server.playbacks == {}
    feed.server.close()


async def test_playback_passes_time_range_to_stream(playback):
    feed = await start_feed()
    server, messages = make_server()
    playback.behavior = writes([b'a' * 10])
    value = params(feed.port, timeRange={'startMs': 60000, 'endMs': 120000})
    await server.handle({'id': 1, 'method': 'startPlayback', 'params': value})
    assert response_for(messages, 1) == {'id': 1, 'result': {'playbackId': PLAYBACK_ID}}
    await wait_until(lambda: playback_events(messages))
    assert [(t.start_ms, t.end_ms) for t in playback.time_ranges] == [(60000, 120000)]
    feed.server.close()


async def test_playback_without_time_range_streams_whole_recording(playback):
    feed = await start_feed()
    server, messages = make_server()
    playback.behavior = writes([b'a' * 10])
    await server.handle({'id': 1, 'method': 'startPlayback', 'params': params(feed.port)})
    await wait_until(lambda: playback_events(messages))
    assert playback.time_ranges == [None]
    feed.server.close()


async def test_playback_rejects_time_range_when_device_does_not_advertise_time_seek(playback):
    feed = await start_feed()
    server, messages = make_server()
    playback.time_seek = False
    value = params(feed.port, timeRange={'startMs': 1000, 'endMs': None})
    await server.handle({'id': 1, 'method': 'startPlayback', 'params': value})
    assert response_for(messages, 1)['error']['code'] == 'RESOURCE_UNAVAILABLE'
    # 受け口へは接続せず、再生も始めない
    assert playback.calls == []
    assert server.playbacks == {}
    assert not feed.connected.is_set()
    feed.server.close()


@pytest.mark.parametrize(
    'time_range',
    [{'startMs': -1}, {'startMs': 5, 'endMs': 5}, {'startMs': 'x'}, {'endMs': 10}, 'bad', [], {'startMs': 1.5}],
)
async def test_playback_rejects_invalid_time_range(playback, time_range):
    feed = await start_feed()
    server, messages = make_server()
    await server.handle({'id': 1, 'method': 'startPlayback', 'params': params(feed.port, timeRange=time_range)})
    assert response_for(messages, 1)['error']['code'] == 'INVALID_PARAMS'
    assert playback.calls == []
    assert not feed.connected.is_set()
    feed.server.close()
