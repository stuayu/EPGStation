"""startMove / resumeMove / cancel / 転送通知を、偽の DTCP クライアントで実際の RPCServer に通す。

録画の移動 (コピー消費) は実機で行わない。FINALIZE 境界の扱いと、保存・再開情報の後始末を確かめる。
"""

import asyncio
import hashlib
from types import SimpleNamespace

import pytest
from pydtcpip.errors import DTCPError
from pydtcpip.events import MoveFinalizeRequested, SinkPersisted, TransferProgressed, TransferStarted
from pydtcpip.models import MoveResumeState

from epgstation_dlna_sidecar import server as server_module
from epgstation_dlna_sidecar.server import RPCServer, TransferJob
from support import FAKE_LOCATION, make_recording

DATA = b'abc'
SHA256_DATA = hashlib.sha256(DATA).hexdigest()


class Harness:
    """各テストが差し替える DTCP の振る舞いと、呼び出し回数。"""

    def __init__(self) -> None:
        self.behavior = None
        self.client_count = 0


@pytest.fixture
def dtcp(monkeypatch):
    harness = Harness()

    class FakeDTCPClient:
        def __init__(self, credential, http_session=None):
            harness.client_count += 1

        async def move(self, target, sink, *, on_resume_state, on_event, reconnect_without_authentication,
                       finalize_delay):
            return await harness.behavior(sink, on_event, on_resume_state)

        async def resume_move(self, state, sink, *, on_resume_state, on_event):
            return await harness.behavior(sink, on_event, on_resume_state)

    monkeypatch.setattr(server_module, 'SafeDTCPClient', FakeDTCPClient)
    monkeypatch.setattr(server_module, 'credentials', lambda: object())
    monkeypatch.setattr(server_module, 'select_resource', lambda *args, **kwargs: object())

    async def recording_at(self, location, object_id):
        return make_recording()

    monkeypatch.setattr(RPCServer, 'recording_at', recording_at)
    return harness


def make_server():
    server = RPCServer()
    messages: list[dict] = []
    server.send = messages.append
    return server, messages


def move_params(out, transfer_id='t1'):
    return {'transferId': transfer_id, 'location': FAKE_LOCATION, 'objectId': 'rec1', 'outputPath': str(out),
            'resourceIndex': None, 'reconnectWithoutAuthentication': False, 'finalizeDelaySec': 0}


def transfer_events(messages):
    return [m for m in messages if m.get('event') == 'transfer']


def response_for(messages, request_id):
    return next(m for m in messages if m.get('id') == request_id)


async def wait_until(predicate, timeout=5.0):
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while not predicate():
        if loop.time() > deadline:
            raise AssertionError('condition was not reached')
        await asyncio.sleep(0.01)


async def test_start_move_writes_file_and_reports_hash(tmp_path, dtcp):
    out = tmp_path / 'rec.ts'

    async def behavior(sink, on_event, on_state):
        on_event(TransferStarted(transfer_id='x', total_http_bytes=3, total_content_bytes=3))
        await sink.write(DATA)
        on_event(TransferProgressed(transfer_id='x', http_bytes=3, content_bytes=3, written_bytes=3))
        await sink.persist()
        on_event(SinkPersisted(transfer_id='x', written_bytes=3))
        on_event(MoveFinalizeRequested(transfer_id='x'))
        await sink.commit()
        return 3

    dtcp.behavior = behavior
    server, messages = make_server()
    await server.handle({'id': 5, 'method': 'startMove', 'params': move_params(out)})

    result = response_for(messages, 5)['result']
    assert result == {'transferId': 't1', 'outputPath': str(out), 'bytes': 3, 'sha256': SHA256_DATA}
    assert out.read_bytes() == DATA

    events = transfer_events(messages)
    states = [event['state'] for event in events]
    assert states[0] == 'PREPARING'
    assert 'TRANSFERRING' in states and 'VERIFYING' in states and 'FINALIZING' in states
    assert states[-1] == 'COMPLETED'
    assert all(event['transferId'] == 't1' for event in events)
    finalizing = next(event for event in events if event['state'] == 'FINALIZING')
    assert finalizing['finalizeSent'] is True
    assert events[-1]['path'] == str(out)
    assert events[-1]['sha256'] == SHA256_DATA
    assert 'error' not in events[-1]


async def test_resume_state_exists_during_transfer_and_is_removed_after(tmp_path, dtcp):
    out = tmp_path / 'rec.ts'
    seen_during = {}

    async def behavior(sink, on_event, on_state):
        await sink.write(DATA)
        await sink.persist()
        state = MoveResumeState(host='192.168.10.3', port=8000, exchange_key=b'k' * 16, exchange_key_label=1,
                                nonce=b'n' * 8, state='finalizing', written_bytes=3)
        on_state(state)
        seen_during['exists'] = (tmp_path / 'rec.ts.pydtcpip-resume.json').exists()
        on_event(MoveFinalizeRequested(transfer_id='x'))
        await sink.commit()
        on_state(None)
        return 3

    dtcp.behavior = behavior
    server, messages = make_server()
    await server.handle({'id': 6, 'method': 'startMove', 'params': move_params(out)})
    assert 'result' in response_for(messages, 6)
    assert seen_during['exists'] is True
    assert not (tmp_path / 'rec.ts.pydtcpip-resume.json').exists()


async def test_cancel_before_finalize_cancels_transfer_and_discards_partial(tmp_path, dtcp):
    out = tmp_path / 'rec.ts'
    discarded = []

    async def behavior(sink, on_event, on_state):
        on_event(TransferStarted(transfer_id='x', total_http_bytes=None, total_content_bytes=None))
        await sink.write(DATA)
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            await sink.discard()
            discarded.append(True)
            raise

    dtcp.behavior = behavior
    server, messages = make_server()
    task = asyncio.create_task(server.handle({'id': 10, 'method': 'startMove', 'params': move_params(out)}))
    await wait_until(lambda: 10 in server.jobs and server.jobs[10].task is not None)

    await server.handle({'id': 11, 'method': 'cancel', 'params': {'targetId': 10}})
    await task

    assert response_for(messages, 11) == {'id': 11, 'result': {'accepted': True, 'reason': None}}
    assert response_for(messages, 10)['error']['code'] == 'CANCELLED'
    assert discarded == [True]
    assert not out.exists() and not (tmp_path / '.rec.ts.part').exists()
    assert transfer_events(messages)[-1]['state'] == 'CANCELLED'


async def test_cancel_after_finalize_is_refused_and_transfer_completes(tmp_path, dtcp):
    out = tmp_path / 'rec.ts'
    gate = asyncio.Event()

    async def behavior(sink, on_event, on_state):
        await sink.write(DATA)
        await sink.persist()
        on_event(MoveFinalizeRequested(transfer_id='x'))
        await gate.wait()
        await sink.commit()
        return 3

    dtcp.behavior = behavior
    server, messages = make_server()
    task = asyncio.create_task(server.handle({'id': 20, 'method': 'startMove', 'params': move_params(out)}))
    await wait_until(lambda: 20 in server.jobs and server.jobs[20].finalize_sent)

    await server.handle({'id': 21, 'method': 'cancel', 'params': {'targetId': 20}})
    assert response_for(messages, 21) == {'id': 21, 'result': {'accepted': False, 'reason': 'FINALIZE_SENT'}}

    gate.set()
    await task
    assert 'result' in response_for(messages, 20)
    assert transfer_events(messages)[-1]['state'] == 'COMPLETED'


async def test_cancel_unknown_target_reports_not_found():
    server, messages = make_server()
    await server.handle({'id': 30, 'method': 'cancel', 'params': {'targetId': 999}})
    assert messages == [{'id': 30, 'result': {'accepted': False, 'reason': 'NOT_FOUND'}}]


async def test_duplicate_transfer_id_is_rejected_while_active(tmp_path, dtcp):
    hold = asyncio.Event()

    async def behavior(sink, on_event, on_state):
        await hold.wait()
        return 0

    dtcp.behavior = behavior
    server, messages = make_server()
    task = asyncio.create_task(server.handle({'id': 40, 'method': 'startMove',
                                              'params': move_params(tmp_path / 'a.ts', 'same')}))
    await wait_until(lambda: 40 in server.jobs and server.jobs[40].task is not None)
    await server.handle({'id': 41, 'method': 'startMove', 'params': move_params(tmp_path / 'b.ts', 'same')})
    assert response_for(messages, 41)['error']['code'] == 'DUPLICATE_TRANSFER'
    await server.handle({'id': 42, 'method': 'cancel', 'params': {'targetId': 40}})
    await task


async def test_transfer_failure_is_reported_as_failed_state(tmp_path, dtcp):
    async def behavior(sink, on_event, on_state):
        raise DTCPError('source refused')

    dtcp.behavior = behavior
    server, messages = make_server()
    await server.handle({'id': 50, 'method': 'startMove', 'params': move_params(tmp_path / 'f.ts')})

    error = response_for(messages, 50)['error']
    assert error['code'] == 'TRANSFER_FAILED'
    assert error['data'] == {'reason': 'DTCPError', 'finalizeSent': False}
    failed = transfer_events(messages)[-1]
    assert failed['state'] == 'FAILED'
    assert failed['error'] == {'code': 'TRANSFER_FAILED', 'message': 'Transfer failed'}
    assert 'source refused' not in repr(messages)


async def test_existing_output_is_refused_before_contacting_the_device(tmp_path, dtcp):
    out = tmp_path / 'exists.ts'
    out.write_bytes(b'old')
    server, messages = make_server()
    await server.handle({'id': 60, 'method': 'startMove', 'params': move_params(out)})
    assert response_for(messages, 60)['error']['code'] == 'OUTPUT_IN_USE'
    assert dtcp.client_count == 0
    assert out.read_bytes() == b'old'


async def test_partial_data_from_earlier_attempt_is_refused(tmp_path, dtcp):
    (tmp_path / '.partial.ts.part').write_bytes(b'x')
    server, messages = make_server()
    await server.handle({'id': 61, 'method': 'startMove', 'params': move_params(tmp_path / 'partial.ts')})
    assert response_for(messages, 61)['error']['code'] == 'OUTPUT_IN_USE'
    assert dtcp.client_count == 0


@pytest.mark.parametrize('bad_output', ['relative.ts', '/nonexistent-epgstation-dir/out.ts', '', 5])
async def test_invalid_output_path_is_refused(dtcp, bad_output):
    server, messages = make_server()
    params = move_params('x')
    params['outputPath'] = bad_output
    await server.handle({'id': 62, 'method': 'startMove', 'params': params})
    assert response_for(messages, 62)['error']['code'] == 'INVALID_PARAMS'
    assert dtcp.client_count == 0


async def test_resume_without_saved_state_is_not_found(tmp_path, dtcp):
    server, messages = make_server()
    await server.handle({'id': 70, 'method': 'resumeMove',
                         'params': {'transferId': 'r1', 'outputPath': str(tmp_path / 'none.ts')}})
    assert response_for(messages, 70)['error']['code'] == 'NOT_FOUND'


async def test_resume_finalizes_saved_state_without_receiving_data(tmp_path, dtcp):
    out = tmp_path / 'resumed.ts'
    out.write_bytes(DATA)
    state = MoveResumeState(host='192.168.10.3', port=8000, exchange_key=b'k' * 16, exchange_key_label=1,
                            nonce=b'n' * 8, state='finalized', written_bytes=3)
    server_module.save_state(out, state)
    assert (tmp_path / 'resumed.ts.pydtcpip-resume.json').exists()

    async def behavior(sink, on_event, on_state):
        assert sink is None
        on_state(None)
        return 3

    dtcp.behavior = behavior
    server, messages = make_server()
    await server.handle({'id': 71, 'method': 'resumeMove',
                         'params': {'transferId': 'r2', 'outputPath': str(out)}})
    result = response_for(messages, 71)['result']
    assert result == {'transferId': 'r2', 'outputPath': str(out), 'bytes': 3, 'sha256': SHA256_DATA}
    assert not (tmp_path / 'resumed.ts.pydtcpip-resume.json').exists()
    first = transfer_events(messages)[0]
    assert first['finalizeSent'] is True


async def test_resume_state_with_public_endpoint_is_refused(tmp_path, dtcp):
    out = tmp_path / 'unsafe.ts'
    state = MoveResumeState(host='8.8.8.8', port=8000, exchange_key=b'k' * 16, exchange_key_label=1,
                            nonce=b'n' * 8, state='finalized', written_bytes=3)
    server_module.save_state(out, state)
    server, messages = make_server()
    await server.handle({'id': 72, 'method': 'resumeMove',
                         'params': {'transferId': 'r3', 'outputPath': str(out)}})
    assert response_for(messages, 72)['error']['code'] == 'RESUME_STATE_INVALID'
    assert dtcp.client_count == 0


def test_progress_notifications_are_limited_to_state_changes_and_large_steps():
    server, messages = make_server()
    job = TransferJob(transfer_id='t')
    server.on_transfer_event(job, TransferStarted(transfer_id='x', total_http_bytes=None,
                                                  total_content_bytes=None))
    server.on_transfer_event(job, TransferProgressed(transfer_id='x', http_bytes=1, content_bytes=1,
                                                     written_bytes=1024 * 1024))
    server.on_transfer_event(job, TransferProgressed(transfer_id='x', http_bytes=1, content_bytes=1,
                                                     written_bytes=2 * 1024 * 1024))
    assert len(messages) == 1
    server.on_transfer_event(job, TransferProgressed(transfer_id='x', http_bytes=1, content_bytes=1,
                                                     written_bytes=10 * 1024 * 1024))
    assert len(messages) == 2
    assert messages[-1]['bytes'] == 10 * 1024 * 1024


def test_unknown_pydtcpip_event_is_ignored_by_progress_handler():
    server, messages = make_server()
    job = TransferJob(transfer_id='t')
    server.on_transfer_event(job, SimpleNamespace(type='media_info_received'))
    assert messages == []
