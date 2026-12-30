"""Exchange Key (KX) と Sink Counter・RTT レジストリの管理 (Volume 1 Appendix C、Supplement E 4.5 / 10.5)。"""
from __future__ import annotations

import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass, field

MAX_SINKS = 34  # Appendix C: 認証済み受信機は同時に 34 台まで
KEY_IDLE_EXPIRY_S = 2 * 60 * 60  # 送出が止まってから 2 時間で KX を失効 (Supplement E 4.5)
RTT_REGISTRY_HOURS = 40  # RTT レジストリの送出時間カウンタ (Supplement E 10.5)


class SinkLimitReached(Exception):
    pass


@dataclass
class _Sink:
    device_id: int
    registered: bool = True


@dataclass
class ExchangeKeyStore:
    """KX は全受信機で 1 つ (Supplement E 4.1)。送出中は変更・失効しない。"""

    clock: Callable[[], float] = time.monotonic
    _key: bytes | None = None
    _label: int = 0
    _active: int = 0
    _last_use: float = 0.0
    _sinks: dict[int, _Sink] = field(default_factory=dict)

    def _expire_if_idle(self) -> None:
        if self._key is not None and self._active == 0 and self.clock() - self._last_use >= KEY_IDLE_EXPIRY_S:
            self._key = None
            self._sinks.clear()  # KX 失効時は Sink Counter を 0 に戻し、登録済み ID を消す (Appendix C.1)

    def issue(self, device_id: int, *, authentication_proxy: bool = False) -> tuple[int, bytes]:
        """AKE 成功後に渡す (label, KX)。34 台目を超える未登録の受信機は拒否する。"""
        self._expire_if_idle()
        if device_id not in self._sinks and len(self._sinks) >= MAX_SINKS:
            raise SinkLimitReached
        if self._key is None:
            self._key = secrets.token_bytes(12)
            self._label = (self._label + 1) & 0xFF
        self._sinks[device_id] = _Sink(device_id)
        self._last_use = self.clock()
        return self._label, self._key

    def lookup(self, label: int) -> bytes | None:
        self._expire_if_idle()
        return self._key if self._key is not None and label == self._label else None

    def begin_transmission(self, label: int) -> bytes | None:
        key = self.lookup(label)
        if key is not None:
            self._active += 1
        return key

    def end_transmission(self) -> None:
        if self._active > 0:
            self._active -= 1
        self._last_use = self.clock()

    @property
    def sink_count(self) -> int:
        return len(self._sinks)

    def export_state(self) -> dict | None:
        """再起動をまたいで KX を引き継ぐための保存内容。テレビは KX を覚えていて、認証をやり直さないことがある。"""
        if self._key is None:
            return None
        idle = max(0.0, self.clock() - self._last_use) if self._active == 0 else 0.0
        return {'key': self._key.hex(), 'label': self._label, 'sinks': sorted(self._sinks), 'last_use_wall': time.time() - idle}

    def import_state(self, state: dict) -> bool:
        """保存内容を読み込む。失効済み・不正なら何もしない (False)。"""
        try:
            key = bytes.fromhex(state['key'])
            label = int(state['label'])
            idle = max(0.0, time.time() - float(state['last_use_wall']))
            sinks = [int(device_id) for device_id in state['sinks']]
        except (KeyError, ValueError, TypeError):
            return False
        if len(key) != 12 or not 0 <= label <= 0xFF or idle >= KEY_IDLE_EXPIRY_S or len(sinks) > MAX_SINKS:
            return False
        self._key, self._label, self._active = key, label, 0
        self._last_use = self.clock() - idle
        self._sinks = {device_id: _Sink(device_id) for device_id in sinks}
        return True


@dataclass
class RttRegistry:
    """RTT 測定済みの受信機。送出時間 (秒) で 40 時間を数え、使い切ったら登録を外す。"""

    _remaining_s: dict[int, float] = field(default_factory=dict)

    def contains(self, device_id: int) -> bool:
        return self._remaining_s.get(device_id, 0.0) > 0.0

    def export_state(self) -> dict[str, float]:
        return {str(device_id): remaining for device_id, remaining in self._remaining_s.items() if remaining > 0.0}

    def import_state(self, state: dict) -> None:
        for device_id, remaining in state.items():
            try:
                if float(remaining) > 0.0:
                    self._remaining_s[int(device_id)] = min(float(remaining), RTT_REGISTRY_HOURS * 3600.0)
            except (TypeError, ValueError):
                continue

    def register(self, device_id: int) -> None:
        self._remaining_s[device_id] = RTT_REGISTRY_HOURS * 3600.0

    def consume(self, elapsed_s: float) -> None:
        for device_id in list(self._remaining_s):
            self._remaining_s[device_id] -= elapsed_s
            if self._remaining_s[device_id] <= 0.0:
                del self._remaining_s[device_id]
