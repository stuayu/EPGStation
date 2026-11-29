"""cancel は要求 id の転送だけを対象にし、FINALIZE 送信後は取り消さない (タスクに触れない)。"""

import asyncio

import pytest
from pydtcpip.events import MoveFinalizeRequested

from epgstation_dlna_sidecar.server import RPCServer, TransferJob


def make_server():
    server = RPCServer()
    messages: list[dict] = []
    server.send = messages.append
    return server, messages


async def test_cancel_cancels_the_target_task_before_finalize():
    server, messages = make_server()
    task = asyncio.create_task(asyncio.Event().wait())
    server.jobs[41] = TransferJob(transfer_id='t41', task=task)
    await server.handle({'id': 42, 'method': 'cancel', 'params': {'targetId': 41}})
    with pytest.raises(asyncio.CancelledError):
        await task
    assert messages == [{'id': 42, 'result': {'accepted': True, 'reason': None}}]


async def test_cancel_after_finalize_is_refused_without_touching_the_task():
    server, messages = make_server()
    task = asyncio.create_task(asyncio.Event().wait())
    job = TransferJob(transfer_id='t41', task=task)
    server.jobs[41] = job
    try:
        server.on_transfer_event(job, MoveFinalizeRequested(transfer_id='t41'))
        await server.handle({'id': 42, 'method': 'cancel', 'params': {'targetId': 41}})
        assert messages[0]['event'] == 'transfer'
        assert messages[0]['state'] == 'FINALIZING'
        assert messages[0]['finalizeSent'] is True
        assert messages[0]['transferId'] == 't41'
        assert messages[1] == {'id': 42, 'result': {'accepted': False, 'reason': 'FINALIZE_SENT'}}
        assert not task.cancelled() and not task.done()
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


async def test_cancel_of_finished_job_reports_not_found():
    server, messages = make_server()
    task = asyncio.create_task(asyncio.sleep(0))
    await task
    server.jobs[7] = TransferJob(transfer_id='t7', task=task)
    await server.handle({'id': 8, 'method': 'cancel', 'params': {'targetId': 7}})
    assert messages == [{'id': 8, 'result': {'accepted': False, 'reason': 'NOT_FOUND'}}]


async def test_cancel_requires_integer_target():
    server, messages = make_server()
    await server.handle({'id': 9, 'method': 'cancel', 'params': {'targetId': '41'}})
    await server.handle({'id': 10, 'method': 'cancel', 'params': {'targetId': True}})
    assert [m['error']['code'] for m in messages] == ['INVALID_PARAMS', 'INVALID_PARAMS']
