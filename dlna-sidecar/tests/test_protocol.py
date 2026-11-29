"""1 行 JSON の符号化と、params の検証 (型・範囲・bool を整数扱いしないこと)。"""

import json

import pytest

from epgstation_dlna_sidecar import params as p
from epgstation_dlna_sidecar.protocol import RPCError, encode_line, error_body


def test_encode_line_is_single_utf8_line_with_lf():
    raw = encode_line({'id': 1, 'result': {'title': '番組 テスト'}})
    assert raw.endswith(b'\n') and raw.count(b'\n') == 1
    assert json.loads(raw.decode('utf-8')) == {'id': 1, 'result': {'title': '番組 テスト'}}
    assert '番組'.encode('utf-8') in raw


def test_error_body_includes_data_only_when_given():
    assert error_body('X', 'msg') == {'code': 'X', 'message': 'msg'}
    assert error_body('X', 'msg', {'reason': 'Y'}) == {'code': 'X', 'message': 'msg', 'data': {'reason': 'Y'}}


def test_rpc_error_carries_code_message_and_data():
    error = RPCError('CODE', 'text', {'k': 1})
    assert (error.code, error.message, error.data) == ('CODE', 'text', {'k': 1})


def test_get_str_rejects_empty_non_string_and_nul():
    assert p.get_str({'a': 'x'}, 'a') == 'x'
    for value in ['', 5, None, 'a\x00b']:
        with pytest.raises(RPCError) as info:
            p.get_str({'a': value}, 'a')
        assert info.value.code == 'INVALID_PARAMS'
    assert p.get_str({}, 'a', nullable=True) is None


def test_get_int_rejects_bool_float_and_out_of_range():
    assert p.get_int({'a': 3}, 'a', minimum=0, maximum=5) == 3
    assert p.get_int({}, 'a', minimum=0, maximum=5, default=2) == 2
    assert p.get_int({'a': None}, 'a', minimum=0, maximum=5, nullable=True) is None
    for value in [True, 3.0, -1, 6, '3']:
        with pytest.raises(RPCError):
            p.get_int({'a': value}, 'a', minimum=0, maximum=5)


def test_get_number_accepts_int_and_float_within_range():
    assert p.get_number({'a': 2}, 'a', minimum=0, maximum=60, default=0.0) == 2.0
    assert p.get_number({'a': 0.5}, 'a', minimum=0, maximum=60, default=0.0) == 0.5
    with pytest.raises(RPCError):
        p.get_number({'a': True}, 'a', minimum=0, maximum=60, default=0.0)
    with pytest.raises(RPCError):
        p.get_number({'a': 61}, 'a', minimum=0, maximum=60, default=0.0)


def test_get_bool_requires_real_boolean():
    assert p.get_bool({'a': False}, 'a', default=True) is False
    assert p.get_bool({}, 'a', default=True) is True
    with pytest.raises(RPCError):
        p.get_bool({'a': 1}, 'a', default=False)


def test_get_str_list_requires_strings_and_limit():
    assert p.get_str_list({'a': ['x', 'y']}, 'a') == ['x', 'y']
    with pytest.raises(RPCError):
        p.get_str_list({'a': ['x', 1]}, 'a')
    with pytest.raises(RPCError):
        p.get_str_list({'a': ['x'] * 3}, 'a', max_items=2)
    with pytest.raises(RPCError):
        p.get_str_list({}, 'a')
