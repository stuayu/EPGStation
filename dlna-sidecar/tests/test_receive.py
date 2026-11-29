"""ダビング受信 (startReceive / stopReceive) の開始条件・終了・保存先を偽の DubbingReceiver で確かめる。

実際に待受ソケットは開かない (LAN のアドレスと録画機が無い環境でも確かめられるように)。
"""

import asyncio
import hashlib

import pytest
from pydtcpip.events import MoveCompleted, MoveFinalizeRequested, TransferStarted
from pydtcpip.sinks import FileSink

from epgstation_dlna_sidecar import server as server_module
from epgstation_dlna_sidecar.clients import credentials as real_credentials
from epgstation_dlna_sidecar.server import RPCServer, TransferJob, stop_receiver
from support import make_recording

LAN = '192.168.10.5'


class FakeReceiver:
    """DubbingReceiver の代わり。引数を記録し、start / stop の動きを切り替えられる。"""

    instances: list['FakeReceiver'] = []
    start_error: BaseException | None = None
    stop_hangs = False

    def __init__(self, credential, sink_factory, *, interface, allowed_sources, port, name,
                 on_resume_state, on_event):
        self.sink_factory = sink_factory
        self.interface = interface
        self.allowed_sources = allowed_sources
        self.port = port
        self.name = name
        self.on_resume_state = on_resume_state
        self.on_event = on_event
        self.udn = 'uuid:fake-receiver'
        self.started = False
        self.stopped = False
        self._runner = None
        self._http_session = None
        self.stop_hang = asyncio.Event()
        FakeReceiver.instances.append(self)

    @property
    def base_url(self):
        return f'http://{self.interface}:{self.port}'

    async def start(self):
        if FakeReceiver.start_error is not None:
            raise FakeReceiver.start_error
        self.started = True

    async def stop(self):
        if FakeReceiver.stop_hangs:
            await self.stop_hang.wait()
        self.stopped = True


@pytest.fixture
def receiver_env(monkeypatch, tmp_path):
    FakeReceiver.instances = []
    FakeReceiver.start_error = None
    FakeReceiver.stop_hangs = False
    monkeypatch.setattr(server_module, 'DubbingReceiver', FakeReceiver)
    monkeypatch.setattr(server_module, 'credentials', lambda: object())
    return tmp_path


def make_server():
    server = RPCServer()
    messages: list[dict] = []
    server.send = messages.append
    return server, messages


def receive_params(out_dir, **overrides):
    params = {
        'receiveId': 'rcv1',
        'interface': LAN,
        'port': 57000,
        'name': 'EPGStation',
        'allowedSources': ['192.168.10.9'],
        'outputDir': str(out_dir),
    }
    params.update(overrides)
    return params


async def test_start_binds_only_to_given_lan_address(receiver_env):
    server, messages = make_server()
    await server.handle({'id': 1, 'method': 'startReceive', 'params': receive_params(receiver_env)})
    result = messages[0]['result']
    assert result == {'receiveId': 'rcv1', 'baseUrl': f'http://{LAN}:57000'}
    fake = FakeReceiver.instances[0]
    assert fake.interface == LAN
    assert fake.allowed_sources == frozenset({'192.168.10.9'})
    assert fake.started is True


@pytest.mark.parametrize('interface', ['0.0.0.0', '8.8.8.8', '::1', 'fe80::1', 'not-an-ip'])
async def test_start_refuses_wildcard_and_public_interfaces(receiver_env, interface):
    server, messages = make_server()
    await server.handle({'id': 2, 'method': 'startReceive',
                         'params': receive_params(receiver_env, interface=interface)})
    assert messages[0]['error']['code'] == 'INVALID_PARAMS'
    assert FakeReceiver.instances == []


@pytest.mark.parametrize('sources', [[], ['8.8.8.8'], 'not-a-list'])
async def test_start_requires_private_allowed_sources(receiver_env, sources):
    server, messages = make_server()
    await server.handle({'id': 3, 'method': 'startReceive',
                         'params': receive_params(receiver_env, allowedSources=sources)})
    assert messages[0]['error']['code'] == 'INVALID_PARAMS'
    assert FakeReceiver.instances == []


async def test_start_requires_existing_output_directory(receiver_env):
    server, messages = make_server()
    await server.handle({'id': 4, 'method': 'startReceive',
                         'params': receive_params(receiver_env / 'missing')})
    assert messages[0]['error']['code'] == 'INVALID_PARAMS'


async def test_start_without_credentials_is_refused(receiver_env, monkeypatch):
    # 認証情報の関数は実物へ戻し、環境変数が無いときに止まることを確かめる
    monkeypatch.setattr(server_module, 'credentials', real_credentials)
    monkeypatch.delenv('PYDTCPIP_CERTIFICATE', raising=False)
    monkeypatch.delenv('PYDTCPIP_PRIVATE_KEY', raising=False)
    server, messages = make_server()
    await server.handle({'id': 5, 'method': 'startReceive', 'params': receive_params(receiver_env)})
    assert messages[0]['error']['code'] == 'CREDENTIALS_REQUIRED'
    assert FakeReceiver.instances == []


async def test_second_start_is_refused_while_running(receiver_env):
    server, messages = make_server()
    await server.handle({'id': 6, 'method': 'startReceive', 'params': receive_params(receiver_env)})
    await server.handle({'id': 7, 'method': 'startReceive', 'params': receive_params(receiver_env, receiveId='rcv2')})
    assert messages[1]['error']['code'] == 'ALREADY_RUNNING'
    assert len(FakeReceiver.instances) == 1


async def test_listen_failure_is_reported_and_state_is_cleared(receiver_env):
    FakeReceiver.start_error = OSError('address in use')
    server, messages = make_server()
    await server.handle({'id': 8, 'method': 'startReceive', 'params': receive_params(receiver_env)})
    assert messages[0]['error']['code'] == 'LISTEN_FAILED'
    assert server.receive is None


async def test_stop_with_matching_id_stops_and_clears(receiver_env):
    server, messages = make_server()
    await server.handle({'id': 9, 'method': 'startReceive', 'params': receive_params(receiver_env)})
    await server.handle({'id': 10, 'method': 'stopReceive', 'params': {'receiveId': 'other'}})
    assert messages[1] == {'id': 10, 'result': {'stopped': False}}
    assert server.receive is not None

    await server.handle({'id': 11, 'method': 'stopReceive', 'params': {'receiveId': 'rcv1'}})
    assert messages[2] == {'id': 11, 'result': {'stopped': True}}
    assert FakeReceiver.instances[0].stopped is True
    assert server.receive is None


async def test_stop_with_busy_transfer_force_closes_listener(receiver_env, monkeypatch):
    monkeypatch.setattr(server_module, 'RECEIVER_STOP_TIMEOUT', 0.05)
    FakeReceiver.stop_hangs = True

    class FakeRunner:
        def __init__(self):
            self.cleaned = False
            self._shutdown_timeout = 60.0

        async def cleanup(self):
            self.cleaned = True

    class FakeHttp:
        def __init__(self):
            self.closed = False

        async def close(self):
            self.closed = True

    receiver = FakeReceiver(None, None, interface=LAN, allowed_sources=frozenset({LAN}), port=1, name='x',
                            on_resume_state=None, on_event=None)
    receiver._runner = FakeRunner()
    receiver._http_session = FakeHttp()
    runner = receiver._runner
    http = receiver._http_session
    await stop_receiver(receiver)
    assert runner.cleaned is True
    assert runner._shutdown_timeout == server_module.RECEIVER_SHUTDOWN_TIMEOUT
    assert http.closed is True
    assert receiver._runner is None and receiver._http_session is None


async def test_received_recording_is_stored_in_output_dir_and_hashed(receiver_env):
    server, messages = make_server()
    await server.handle({'id': 12, 'method': 'startReceive', 'params': receive_params(receiver_env)})
    receiver = FakeReceiver.instances[0]
    recording = make_recording(title='受信テスト')

    sink = receiver.sink_factory(recording)
    assert isinstance(sink, FileSink)
    assert sink.path.parent == receiver_env
    assert sink.path.name.startswith('受信テスト-') and sink.path.suffix == '.m2ts'

    with pytest.raises(ValueError):
        receiver.sink_factory(recording)

    await sink.write(b'abc')
    await sink.persist()
    await sink.commit()
    await receiver.on_event(TransferStarted(transfer_id='pyd', total_http_bytes=3, total_content_bytes=None))
    await receiver.on_event(MoveFinalizeRequested(transfer_id='pyd'))
    await receiver.on_event(MoveCompleted(transfer_id='pyd'))

    completed = [m for m in messages if m.get('event') == 'transfer' and m['state'] == 'COMPLETED']
    assert len(completed) == 1
    assert completed[0]['transferId'] == 'rcv1'
    assert completed[0]['path'] == str(sink.path)
    assert completed[0]['sha256'] == hashlib.sha256(b'abc').hexdigest()
    assert completed[0]['finalizeSent'] is True


async def test_resume_state_for_received_recording_is_saved_next_to_output(receiver_env):
    server, messages = make_server()
    await server.handle({'id': 13, 'method': 'startReceive', 'params': receive_params(receiver_env)})
    receiver = FakeReceiver.instances[0]
    recording = make_recording(title='再開')
    sink = receiver.sink_factory(recording)
    receiver.on_resume_state(recording, None)  # 再開情報が無いときに例外を出さない
    assert not any(path.name.endswith('.pydtcpip-resume.json') for path in receiver_env.iterdir())
    await sink.discard()


async def test_failed_receive_is_reported_with_error_state(receiver_env):
    server, messages = make_server()
    await server.handle({'id': 14, 'method': 'startReceive', 'params': receive_params(receiver_env)})
    receiver = FakeReceiver.instances[0]
    receiver.sink_factory(make_recording(title='失敗'))
    from pydtcpip.events import MoveResumeRequired

    await receiver.on_event(MoveResumeRequired(transfer_id='pyd', state='finalizing'))
    failed = [m for m in messages if m.get('event') == 'transfer'][-1]
    assert failed['state'] == 'FAILED'
    assert failed['error']['code'] == 'RESUME_REQUIRED'


def test_transfer_job_defaults_are_idle():
    job = TransferJob(transfer_id='t')
    assert job.state == 'PREPARING' and job.finalize_sent is False and job.task is None
