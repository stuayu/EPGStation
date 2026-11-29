"""JSON Lines RPC の入出力を、実際の子プロセス (python -m) で確かめる。

実機の録画機・DTCP 認証情報は使わない。標準出力に RPC 以外が混ざらないこと、
不正な入力で落ちないこと、認証情報の値がどの出力にも現れないことを見る。
"""

import json
import os
import queue
import subprocess
import sys
import threading

import pytest

CERT_MARKER = 'ab' * 88
KEY_MARKER = 'cd' * 20


def child_env(**extra):
    env = os.environ.copy()
    env.pop('PYDTCPIP_CERTIFICATE', None)
    env.pop('PYDTCPIP_PRIVATE_KEY', None)
    env.update(extra)
    return env


@pytest.fixture
def rpc():
    process = subprocess.Popen(
        [sys.executable, '-m', 'epgstation_dlna_sidecar'],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding='utf-8',
        env=child_env(),
    )
    lines = queue.Queue()

    def read_lines():
        for line in process.stdout:
            lines.put(line)
        lines.put(None)

    threading.Thread(target=read_lines, daemon=True).start()

    def exchange(value, raw=False):
        process.stdin.write((value if raw else json.dumps(value)) + '\n')
        process.stdin.flush()
        line = lines.get(timeout=20)
        assert line is not None, 'sidecar exited before responding'
        return json.loads(line)

    yield exchange
    process.stdin.close()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=10)
    process.stdout.close()
    process.stderr.close()


def request(method, params=None, request_id=1):
    return {'id': request_id, 'method': method, 'params': params or {}}


def test_ping_round_trip_reports_protocol_version(rpc):
    response = rpc(request('ping', request_id=11))
    assert response['id'] == 11
    assert response['result']['protocolVersion'] == 1
    assert isinstance(response['result']['pydtcpipVersion'], str)


def test_unknown_method_returns_error_and_server_keeps_running(rpc):
    response = rpc(request('noSuchMethod', request_id=12))
    assert response['id'] == 12
    assert response['error']['code'] == 'METHOD_NOT_FOUND'
    assert rpc(request('ping', request_id=13))['id'] == 13


def test_invalid_json_does_not_kill_server(rpc):
    response = rpc('{broken', raw=True)
    assert response == {'id': None, 'error': {'code': 'PARSE_ERROR', 'message': 'Invalid JSON'}}
    assert rpc(request('ping', request_id=14))['id'] == 14


def test_non_object_request_is_invalid_request(rpc):
    response = rpc('[1, 2, 3]', raw=True)
    assert response['error']['code'] == 'INVALID_REQUEST'
    response = rpc({'id': 15, 'method': 'ping', 'params': 'x'})
    assert response['error']['code'] == 'INVALID_REQUEST'
    assert rpc(request('ping', request_id=16))['id'] == 16


def test_cancel_unknown_target_returns_result_not_error(rpc):
    response = rpc(request('cancel', {'targetId': 99999}, request_id=17))
    assert response == {'id': 17, 'result': {'accepted': False, 'reason': 'NOT_FOUND'}}


def test_public_address_is_rejected_by_describe(rpc):
    response = rpc(request('describe', {'location': 'http://8.8.8.8/device.xml'}, request_id=18))
    assert response['error']['code'] == 'URL_NOT_ALLOWED'


@pytest.mark.parametrize('path', ['relative.ts', '/tmp/../escape.ts', '/nonexistent-epgstation-sidecar-dir/output.ts'])
@pytest.mark.parametrize('method', ['startMove', 'resumeMove'])
def test_invalid_output_path_is_rejected(rpc, method, path):
    params = {'transferId': 't', 'outputPath': path}
    if method == 'startMove':
        params.update({'location': 'http://192.168.10.3/device.xml', 'objectId': 'x'})
    response = rpc(request(method, params))
    assert response['error']['code'] == 'INVALID_PARAMS'


def test_dtcp_methods_require_credentials(rpc, tmp_path):
    response = rpc(request('startMove', {'transferId': 't', 'location': 'http://192.168.10.3/d.xml',
                                         'objectId': 'x', 'outputPath': str(tmp_path / 'capture.ts')}))
    assert response['error']['code'] == 'CREDENTIALS_REQUIRED'


def test_stdout_contains_only_json_lines_and_secrets_never_appear(tmp_path):
    env = child_env(PYDTCPIP_CERTIFICATE=CERT_MARKER, PYDTCPIP_PRIVATE_KEY=KEY_MARKER)
    requests = [
        request('ping', request_id=1),
        request('startMove', {'transferId': 't', 'location': 'http://192.168.10.3/d.xml', 'objectId': 'x',
                              'outputPath': str(tmp_path / 'out.ts')}, request_id=2),
        request('startReceive', {'receiveId': 'r', 'interface': '0.0.0.0', 'port': 57000, 'name': 'x',
                                 'allowedSources': ['192.168.10.9'], 'outputDir': str(tmp_path)}, request_id=3),
    ]
    payload = ''.join(json.dumps(item) + '\n' for item in requests) + '{broken\n'
    result = subprocess.run(
        [sys.executable, '-m', 'epgstation_dlna_sidecar'],
        input=payload,
        capture_output=True,
        text=True,
        encoding='utf-8',
        env=env,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    out_lines = [line for line in result.stdout.splitlines() if line]
    decoded = [json.loads(line) for line in out_lines]
    by_id = {item.get('id'): item for item in decoded}
    assert 'result' in by_id[1]
    assert by_id[2]['error']['code'] in ('INVALID_CREDENTIALS',)
    assert by_id[3]['error']['code'] == 'INVALID_PARAMS'
    assert by_id[None]['error']['code'] == 'PARSE_ERROR'
    assert CERT_MARKER not in result.stdout + result.stderr
    assert KEY_MARKER not in result.stdout + result.stderr
