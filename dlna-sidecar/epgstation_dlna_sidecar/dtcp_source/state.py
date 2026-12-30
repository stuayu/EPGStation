"""DTCP-IP Source の状態 (KX・認証済み受信機・RTT 登録) の保存と読み込み。

テレビは KX を覚えていて、EPGStation が再起動しても認証をやり直さずに再生を始める。状態を捨てると 403 になり再生できないため、
再起動をまたいで引き継ぐ。KX は秘密なので、所有者だけが読める権限で書く (POSIX)。KX は最後の送出から 2 時間で失効する。
"""
from __future__ import annotations

import json
import logging
import os
from pathlib import Path

from .keys import ExchangeKeyStore, RttRegistry

_LOG = logging.getLogger(__name__)
STATE_VERSION = 1


def save_state(path: Path, keys: ExchangeKeyStore, sessions: dict[str, int], rtt: RttRegistry) -> None:
    """原子的に書く (一時ファイル → replace)。失敗しても配信は止めない。"""
    payload = {'version': STATE_VERSION, 'keys': keys.export_state(), 'sessions': sessions, 'rtt': rtt.export_state()}
    temporary = path.with_name(path.name + '.tmp')
    try:
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, 'w', encoding='utf-8') as handle:
            json.dump(payload, handle)
        os.replace(temporary, path)
    except OSError as ex:
        _LOG.warning('DTCP 状態を保存できませんでした: %s', type(ex).__name__)


def load_state(path: Path, keys: ExchangeKeyStore, rtt: RttRegistry) -> dict[str, int]:
    """読み込めた認証済み受信機 (IP → label) を返す。ファイルが無い・壊れている・失効済みなら空。"""
    try:
        payload = json.loads(path.read_text(encoding='utf-8'))
        if payload.get('version') != STATE_VERSION or not isinstance(payload.get('keys'), dict) or not keys.import_state(payload['keys']):
            return {}
        rtt.import_state(payload.get('rtt') or {})
        label = payload['keys']['label']
        return {ip: int(value) for ip, value in (payload.get('sessions') or {}).items() if int(value) == label}
    except (OSError, ValueError, TypeError, AttributeError):
        return {}
