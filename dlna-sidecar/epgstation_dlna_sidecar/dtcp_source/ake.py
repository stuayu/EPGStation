"""DTCP-IP Full Authentication (AKE) の Source 側 (Volume 1 Chapter 4、Supplement E 5 / 10.5)。

Sink 側は pydtcpip が実装している。ここでは対になる応答側を作る。制御フレームの組み立て・解析は
pydtcpip の `ControlFrame` を使う。
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass

from ecdsa import ECDH, BadSignatureError, MalformedPointError, SigningKey, VerifyingKey
from pydtcpip.dtcp.ake import (
    ACCEPTED,
    CHALLENGE,
    CONTROL,
    EXCHANGE_KEY,
    REJECTED,
    RESPONSE,
    RTT_READY,
    RTT_SETUP,
    RTT_TEST,
    RTT_VERIFY,
    SRM_UPDATE,
    ControlFrame,
)
from pydtcpip.dtcp.crypto import DTCP_CURVE, DeviceCredentials, device_id_of, verify_certificate
from pydtcpip.dtcp.srm import SRM
from pydtcpip.errors import DTCPError

from .credentials import has_additional_localization
from .keys import ExchangeKeyStore, RttRegistry, SinkLimitReached

_LOG = logging.getLogger(__name__)

RTT_LIMIT_S = 0.007  # 7 ms 以下 (Supplement E 10.5)
RTT_MAX_TRIALS = 1024  # N は 0..1023
STATUS_ANY_OTHER_ERROR = 0x7  # Table 22: 0111 (Sink Counter が上限のときもこれ)
# Source が送るコマンドの role は 0 (実機 REGZA で確認: Sink 側の CHALLENGE は 1。Source が 1 を送ると「未実装」で拒否される)
SOURCE_ROLE = 0x00
FULL_AUTH = 0x04  # AKE_procedure (Full Authentication)
KX_BIT = 0x08  # exchange_key の Bit 3: AES-128 の KX (Table 25)
CONTROL_TIMEOUT_S = 10.0


@dataclass(frozen=True)
class SourceAkeResult:
    sink_device_id: int
    sink_certificate: bytes
    label: int


MAX_UNKNOWN_COMMANDS = 4
PRE_AKE_COMMAND = 0x80
NOT_IMPLEMENTED = 0x8


def _not_implemented(frame: ControlFrame) -> ControlFrame:
    header = bytearray(frame.header)
    header[3] = (header[3] & 0xF0) | NOT_IMPLEMENTED
    return ControlFrame(header=bytes(header), payload=b'')


def _reject(frame: ControlFrame, status: int) -> ControlFrame:
    header = bytearray(frame.header)
    header[3] = (header[3] & 0xF0) | REJECTED
    header[10] = (header[10] & 0xF0) | (status & 0x0F)
    return ControlFrame(header=bytes(header), payload=b'')


def _request(command: int, payload: bytes = b'', *, label: int, exchange_key: int = KX_BIT) -> ControlFrame:
    return ControlFrame.request(command, payload, procedure=FULL_AUTH, exchange_key=exchange_key, role=SOURCE_ROLE, label=label)


def _trace(direction: str, frame: ControlFrame) -> None:
    # 診断用: 制御フレームのヘッダー (種別・長さ・ctype・command など) とペイロード長だけ。鍵・証明書・nonce は出さない
    _LOG.info('AKE %s hdr=%s payload=%dB', direction, frame.header.hex(), len(frame.payload))


async def _send(frame: ControlFrame, writer: asyncio.StreamWriter) -> None:
    _trace('send', frame)
    await frame.send(writer)


async def _recv(reader: asyncio.StreamReader, *, allow_rejected: bool = False) -> ControlFrame:
    async with asyncio.timeout(CONTROL_TIMEOUT_S):
        frame = await ControlFrame.receive(reader, allow_rejected=allow_rejected)
    _trace('recv', frame)
    return frame


def _mac(mk: int, n: int) -> bytes:
    return hashlib.sha1(((mk + n) % (1 << 160)).to_bytes(20, 'big')).digest()


async def _expect_accepted(reader: asyncio.StreamReader, command: int) -> ControlFrame:
    frame = await _recv(reader)
    if frame.command != command or frame.ctype_response != ACCEPTED:
        raise DTCPError(f'Sink が 0x{command:02x} を受理しませんでした')
    return frame


async def _rtt_test(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, auth_key: bytes, label: int) -> None:
    """Protected RTT (Supplement E 10.5.1)。MAC1/MAC2/OKMSG は SHA-1(MK+N) から作る。"""
    mk = int.from_bytes(hashlib.sha1(auth_key + auth_key).digest(), 'big')
    await _send(_request(RTT_READY, label=label), writer)
    ready_accepted = ready_request = False
    while not (ready_accepted and ready_request):
        frame = await _recv(reader)
        if frame.command != RTT_READY:
            raise DTCPError('RTT_READY の応答ではありません')
        if frame.ctype_response == ACCEPTED:
            ready_accepted = True
        elif frame.ctype_response == CONTROL:
            await _send(frame.accepted(), writer)
            ready_request = True
        else:
            raise DTCPError('RTT_READY が拒否されました')
    for n in range(RTT_MAX_TRIALS):
        digest = _mac(mk, n)
        mac1, mac2 = digest[:10], digest[10:]
        await _send(_request(RTT_SETUP, n.to_bytes(2, 'big'), label=label), writer)
        setup = await _expect_accepted(reader, RTT_SETUP)
        if setup.payload != n.to_bytes(2, 'big'):
            raise DTCPError('RTT_SETUP の N が一致しません')
        request = _request(RTT_TEST, mac1, label=label)
        await _send(request, writer)
        started = time.perf_counter()  # 送信完了の直後から、受理応答の受信までを RTT とする
        test = await _expect_accepted(reader, RTT_TEST)
        rtt = time.perf_counter() - started
        if rtt <= RTT_LIMIT_S:
            if test.payload != mac2:
                raise DTCPError('RTT_TEST の MAC2 が一致しません')
            await _send(_request(RTT_VERIFY, label=label), writer)
            verify = await _expect_accepted(reader, RTT_VERIFY)
            if verify.payload != _mac(mk, n + 1)[:10]:
                raise DTCPError('RTT_VERIFY の OKMSG が一致しません')
            return
    raise DTCPError('RTT が 7 ms 以内に収まりませんでした (LAN 外の可能性)')


async def serve_ake(
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
    credentials: DeviceCredentials,
    srm: SRM,
    keys: ExchangeKeyStore,
    rtt_registry: RttRegistry,
    has_session: Callable[[], bool] = lambda: False,
) -> SourceAkeResult:
    """1 本の AKE 用 TCP 接続を Source として処理し、KX を渡して終える。失敗は DTCPError。"""
    first = await _recv(reader)
    # AKE 以外のコマンド (実機 REGZA は認証の前後に 0x20 / 0x80 などを送ってくる) は、未実装 (AV/C の NOT IMPLEMENTED) と返して次を待つ
    for _ in range(MAX_UNKNOWN_COMMANDS):
        if first.command == CHALLENGE:
            break
        # AKE 以外のコマンドへの返事 (実機 REGZA で確認): 0x13 は受理、0x80 (認証の前に送る本文なしの確認) は記録の有無で受理/拒否、他は未実装
        if len(first.payload) <= 64:
            _LOG.debug('AKE 未対応コマンド 0x%02x のペイロード: %s', first.command, first.payload.hex())  # 診断用 (REGZA が送る値。こちらの鍵・証明書は含まない)
        if first.command == 0x13:
            # 0x13 (配信中に REGZA が送る、受信した PCP の nonce を含む 26 バイトのコマンド。公開仕様に無い) は受理する。
            # 「未実装」と返すと REGZA が繰り返し送って再生に進まない (実機で確認)。内容の検証は未対応
            reply = first.accepted()
        elif first.command == PRE_AKE_COMMAND:
            # 0x80 は「前回の鍵がまだ有効か」の確認と見ている。記録が無いときは拒否して、認証からやり直させる
            reply = first.accepted() if has_session() else _reject(first, STATUS_ANY_OTHER_ERROR)
        else:
            reply = _not_implemented(first)
        await _send(reply, writer)
        first = await _recv(reader)
    label = first.header[9]
    if first.command != CHALLENGE or first.ctype_response != CONTROL or len(first.payload) != 104:
        raise DTCPError(f'最初のコマンドが CHALLENGE ではありません (header={first.header.hex()} command=0x{first.command:02x} payload={len(first.payload)}B)')
    if first.header[6] != FULL_AUTH:
        await _send(_reject(first, STATUS_ANY_OTHER_ERROR), writer)
        raise DTCPError('Full Authentication 以外は対応しません (Restricted Authentication は DTCP-IP で不許可)')
    sink_nonce, sink_certificate = first.payload[:16], first.payload[16:]
    sink_key = verify_certificate(sink_certificate)
    srm.check_device(sink_certificate)
    sink_id = device_id_of(sink_certificate)
    await _send(first.accepted(), writer)

    # 自分の CHALLENGE (nonce + 証明書)
    source_nonce = secrets.token_bytes(16)
    await _send(_request(CHALLENGE, source_nonce + credentials.certificate, label=label), writer)
    await _expect_accepted(reader, CHALLENGE)

    # RESPONSE: 使い捨ての ECDH 公開鍵 + SRM の版・世代を、Sink の nonce に結んで署名する
    signer = SigningKey.from_string(credentials.private_key, curve=DTCP_CURVE, hashfunc=hashlib.sha1)
    ephemeral = SigningKey.generate(curve=DTCP_CURVE, hashfunc=hashlib.sha1)
    data = ephemeral.get_verifying_key().to_string() + srm.version.to_bytes(2, 'big') + bytes((srm.generation,))
    signature = signer.sign_deterministic(sink_nonce + data, hashfunc=hashlib.sha1)
    await _send(_request(RESPONSE, data + signature, label=label), writer)
    await _expect_accepted(reader, RESPONSE)

    # Sink の RESPONSE を検証し、ECDH 共有点の x 座標の下位 96 bit を認証鍵 Kauth にする
    frame = await _recv(reader)
    if frame.command != RESPONSE or frame.ctype_response != CONTROL or len(frame.payload) != 83:
        raise DTCPError('Sink の RESPONSE が不正です')
    try:
        sink_key.verify(frame.payload[43:], source_nonce + frame.payload[:43], hashfunc=hashlib.sha1)
    except BadSignatureError:
        raise DTCPError('Sink の RESPONSE の署名を検証できません') from None
    sink_srm_version = int.from_bytes(frame.payload[40:42], 'big')
    sink_srm_generation = frame.payload[42] & 0x0F
    if sink_srm_generation > sink_certificate[1] >> 4:
        raise DTCPError('Sink の SRM 世代が証明書の上限を超えています')
    agreement = ECDH(curve=DTCP_CURVE, private_key=ephemeral)
    try:
        agreement.load_received_public_key_bytes(frame.payload[:40])
    except MalformedPointError:
        raise DTCPError('Sink の鍵交換用公開鍵が不正です') from None
    auth_key = agreement.generate_sharedsecret_bytes()[-12:]
    await _send(frame.accepted(), writer)

    # 近接確認 (RTT)。双方が AL フラグを持ち、Sink が RTT レジストリに無いときだけ行う
    if has_additional_localization(credentials.certificate) and has_additional_localization(sink_certificate) and not rtt_registry.contains(sink_id):
        await _rtt_test(reader, writer, auth_key, label)
        rtt_registry.register(sink_id)

    # Exchange Key。Sink Counter が上限なら 0111 で拒否する
    try:
        key_label, exchange_key = keys.issue(sink_id)
    except SinkLimitReached:
        await _send(_reject(_request(EXCHANGE_KEY, label=label), STATUS_ANY_OTHER_ERROR), writer)
        raise DTCPError('Sink Counter が上限 (34 台) です') from None
    scrambled = bytes(a ^ b for a, b in zip(auth_key, exchange_key, strict=True))
    # AKE_info[1] の上位 4 ビットは cipher_algorithm (8.3.4.3)。KX は AES-128 なので 0001
    # (0x10)。0 のまま (M6) だと exchange_key フィールド (AES-128) と食い違い、厳密な Sink が 0x07 で拒否する。
    # ヘッダーの label (AKE_label) は初期 CHALLENGE の値を全フレームで使い続ける
    await _send(_request(EXCHANGE_KEY, bytes((key_label, 0x10)) + scrambled, label=label), writer)
    response = await _recv(reader, allow_rejected=True)
    if response.command != EXCHANGE_KEY or not response.is_accepted:
        _LOG.warning('EXCHANGE_KEY の応答: hdr=%s payload=%dB', response.header.hex(), len(response.payload))
        raise DTCPError(f'Sink が 0x{EXCHANGE_KEY:02x} を受理しませんでした')

    # SRM の更新: 新しい方が相手へ送る
    if sink_srm_version > srm.version:
        update = await _recv(reader)
        if update.command != SRM_UPDATE or update.ctype_response != CONTROL:
            raise DTCPError('Sink の SRM 更新が来ませんでした')
        SRM.parse(update.payload)  # 署名を検証する。保存は呼び出し側の責務
        await _send(update.accepted(), writer)
    elif srm.version > sink_srm_version or (srm.version == sink_srm_version and srm.generation > sink_srm_generation and sink_certificate[1] >> 4 > sink_srm_generation):
        length = len(srm.data) if srm.generation <= sink_certificate[1] >> 4 else 4 + int.from_bytes(srm.data[4:6], 'big')
        await _send(_request(SRM_UPDATE, srm.data[:length], label=label, exchange_key=0), writer)
        await _expect_accepted(reader, SRM_UPDATE)

    return SourceAkeResult(sink_device_id=sink_id, sink_certificate=sink_certificate, label=key_label)
