"""Protected Content Packet (PCP) の生成 (Supplement E 4.26.1)。CMI (PCP2) は扱わない。

PCP-UR (4.9 / 4.26.1.1-3): 使う場合、NC は PCP-UR (16 bit) + SNC (48 bit)。SNC の初期値は先頭 0 + 47 bit の乱数で、
1 ずつ増やす (mod 2^48)。MPEG-TS は UR Mode 以降を 0 にする (4.26.1.3)。DOTINV (KXH0 を使う規則) は未対応で拒否する。
鍵導出は NC の 8 byte 全体を使うため、PCP-UR を知らない受信機でも復号できる。
"""
from __future__ import annotations

import secrets
from collections.abc import Iterable, Iterator
from dataclasses import dataclass

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from pydtcpip.dtcp.crypto import derive_content_key
from pydtcpip.dtcp.pcp import PCP_HEADER_SIZE

BLOCK = 16
MAX_PCP_CONTENT = 128 * 1024 * 1024  # CL の上限 (128 MB)
NC_UPDATE_BYTES = 128 * 1024 * 1024  # 1 回の応答で 128 MB ごとに NC を +1 する
_NC_MOD = 1 << 64
_SNC_MOD = 1 << 48

# E-EMI (Supplement E Table 2)。値は 4 bit
EMI_COPY_NEVER = 0b1100  # Mode A0
EMI_COPY_ONE_GEN_COGNIZANT = 0b1010  # Mode B1
EMI_COPY_ONE_GEN = 0b1000  # Mode B0
EMI_MOVE = 0b0110  # Mode C1
EMI_NO_MORE_COPIES = 0b0100  # Mode C0
EMI_COPY_FREE_EPN = 0b0010  # Mode D0
ENCRYPTED_EMIS = frozenset({EMI_COPY_NEVER, EMI_COPY_ONE_GEN_COGNIZANT, EMI_COPY_ONE_GEN, EMI_MOVE, EMI_NO_MORE_COPIES, EMI_COPY_FREE_EPN})

DEFAULT_PACKET_CONTENT = 1024 * 1024


def new_initial_nc(previous: int | None = None) -> int:
    """HTTP の新しい TCP 接続では、前回と異なる 64 bit の乱数を初期 NC にする (Supplement E 4.6)。"""
    while True:
        value = secrets.randbits(64)
        if value != previous:
            return value


def new_initial_snc(previous: int | None = None) -> int:
    """PCP-UR 使用時の SNC の初期値: 先頭 1 bit が 0 の 48 bit (= 47 bit の乱数)。"""
    while True:
        value = secrets.randbits(47)
        if value != previous:
            return value


@dataclass(frozen=True)
class PcpUr:
    """PCP-UR (Figure 3)。既定値は MPEG-TS 向け (UR Mode / Content Type / APS / ICT / AST / DOT をすべて 0)。"""

    ur_mode: int = 0  # 0: 情報なし, 1: 埋め込み CCI と同じ, 2: 埋め込み CCI なし (E-EMI と合わせて CCI とみなす)
    content_type: int = 0  # 0: Audiovisual, 1: Type 1 Audio
    aps: int = 0
    ict: int = 0
    astinv: int = 0
    dotinv: int = 0

    def to_bytes(self) -> bytes:
        if self.dotinv:
            raise ValueError('DOTINV は KXH0 が必要なため未対応です')
        if self.ur_mode not in (0, 1, 2) or self.content_type not in (0, 1) or not 0 <= self.aps <= 3 or self.ict not in (0, 1) or self.astinv not in (0, 1):
            raise ValueError('PCP-UR の値が範囲外です')
        if self.content_type == 1 and (self.aps or self.ict or self.astinv):
            raise ValueError('Type 1 Audio では APS / ICT / ASTINV は 0 にします')
        if self.ur_mode == 0 and (self.content_type or self.aps or self.ict or self.astinv):
            raise ValueError('UR Mode 0 では以降のフィールドを 0 にします')
        first = (self.ur_mode << 6) | (self.content_type << 4) | (self.aps << 2) | (self.ict << 1) | 1  # 最下位 bit は 1 (4.26.1.2)
        return bytes((first, self.astinv << 7))  # PCP-UR[1]: ASTINV, DOTINV, 予約 (0)


def encrypted_length(content_length: int) -> int:
    return 0 if content_length == 0 else (content_length + BLOCK - 1) // BLOCK * BLOCK


class PcpEncoder:
    """1 つの HTTP 応答 (または接続) の PCP を作る。NC は 128 MB ごとに +1 (mod 2^64)。"""

    def __init__(self, exchange_key: bytes, label: int, emi: int, *, nc: int | None = None, ur: PcpUr | None = None, packet_content: int = DEFAULT_PACKET_CONTENT) -> None:
        if len(exchange_key) != 12 or not 0 <= label <= 0xFF:
            raise ValueError('exchange key / label が不正です')
        if emi not in ENCRYPTED_EMIS:
            raise ValueError('暗号化する E-EMI ではありません (Copy-free は暗号化しません)')
        if not 1 <= packet_content <= MAX_PCP_CONTENT:
            raise ValueError('packet_content が範囲外です')
        self._key, self._label, self._emi = exchange_key, label, emi
        self._packet_content = packet_content
        self._ur = None if ur is None else ur.to_bytes()
        if self._ur is None:
            self._counter = new_initial_nc() if nc is None else nc % _NC_MOD
        else:  # nc は SNC の初期値として扱う (48 bit)
            self._counter = new_initial_snc() if nc is None else nc % _SNC_MOD
        self._bytes_in_nc = 0

    @property
    def counter(self) -> int:
        """PCP-UR なしなら 64 bit の NC、ありなら 48 bit の SNC。"""
        return self._counter

    @property
    def nc(self) -> int:
        if self._ur is None:
            return self._counter
        return (int.from_bytes(self._ur, 'big') << 48) | self._counter

    def packet(self, content: bytes) -> bytes:
        """content (1..MAX_PCP_CONTENT byte) を 1 つの PCP にする。C_A2/C_A = 0 (KX による AES-128)。"""
        if not 1 <= len(content) <= MAX_PCP_CONTENT:
            raise ValueError('PCP の content 長が範囲外です')
        if self._bytes_in_nc + len(content) > NC_UPDATE_BYTES:
            self._counter = (self._counter + 1) % (_NC_MOD if self._ur is None else _SNC_MOD)
            self._bytes_in_nc = 0
        self._bytes_in_nc += len(content)
        nonce = self.nc.to_bytes(8, 'big')
        key, iv = derive_content_key(self._key, self._emi, nonce)
        padded = content + bytes(encrypted_length(len(content)) - len(content))  # 詰め物は 0x00
        encryptor = Cipher(algorithms.AES128(key), modes.CBC(iv)).encryptor()  # CBC は PCP ごとに IV から開始
        header = bytes((self._emi & 0x0F, self._label)) + nonce + len(content).to_bytes(4, 'big')
        assert len(header) == PCP_HEADER_SIZE
        return header + encryptor.update(padded) + encryptor.finalize()

    def packets(self, chunks: Iterable[bytes]) -> Iterator[bytes]:
        """任意長のチャンク列を packet_content 単位に区切って PCP の列にする。"""
        pending = bytearray()
        for chunk in chunks:
            pending += chunk
            while len(pending) >= self._packet_content:
                yield self.packet(bytes(pending[: self._packet_content]))
                del pending[: self._packet_content]
        if pending:
            yield self.packet(bytes(pending))

    def wire_length(self, content_length: int) -> int:
        """packets() が出力する総バイト数 (Content-Length の算出用)。"""
        full, rest = divmod(content_length, self._packet_content)
        total = full * (PCP_HEADER_SIZE + encrypted_length(self._packet_content))
        if rest:
            total += PCP_HEADER_SIZE + encrypted_length(rest)
        return total
