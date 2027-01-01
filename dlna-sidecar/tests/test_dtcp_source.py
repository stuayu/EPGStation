"""Source 側 (epgstation_dlna_sidecar.dtcp_source) を pydtcpip の Sink と向かい合わせにして確認する。"""
from __future__ import annotations

import asyncio
import socket
import io

import pytest
from pydtcpip.dtcp.ake import ControlFrame, authenticate
from pydtcpip.dtcp.pcp import decrypt_packet, read_packets
from pydtcpip.dtcp.srm import SRM
from pydtcpip.errors import DTCPError

from epgstation_dlna_sidecar.dtcp_source.ake import serve_ake
from epgstation_dlna_sidecar.dtcp_source.keys import MAX_SINKS, ExchangeKeyStore, RttRegistry
from epgstation_dlna_sidecar.dtcp_source.pcp import (
    EMI_COPY_ONE_GEN,
    EMI_COPY_NEVER,
    EMI_MOVE,
    PcpEncoder,
)
from tests.dtcp_support import make_authority, make_credentials, trust


async def run_ake(source, sink, keys, rtt, *, srm=None):
    results = {}

    async def handle(reader, writer):
        try:
            results['source'] = await serve_ake(reader, writer, source, srm or SRM(), keys, rtt)
        except Exception as ex:  # noqa: BLE001 - テストで検査する
            results['source_error'] = ex
        finally:
            writer.close()

    server = await asyncio.start_server(handle, '127.0.0.1', 0)
    port = server.sockets[0].getsockname()[1]
    try:
        reader, writer = await asyncio.open_connection('127.0.0.1', port)
        try:
            sink_result = await authenticate(
                reader, writer, sink, SRM(), is_move=False, transfer_id='t', host='127.0.0.1', port=port,
            )
        finally:
            writer.close()
        await asyncio.sleep(0.05)
        return sink_result, results
    finally:
        server.close()
        await server.wait_closed()


@pytest.fixture
def world(monkeypatch):
    authority = make_authority()
    trust(monkeypatch, authority)
    return authority, make_credentials(authority, 0x1111111111), make_credentials(authority, 0x2222222222)


async def test_ake_gives_sink_the_exchange_key(world):
    _, source, sink = world
    keys, rtt = ExchangeKeyStore(), RttRegistry()
    sink_result, results = await run_ake(source, sink, keys, rtt)
    assert 'source_error' not in results, results.get('source_error')
    assert results['source'].sink_device_id == 0x2222222222
    assert sink_result.exchange_key.label == results['source'].label
    assert keys.lookup(sink_result.exchange_key.label) == sink_result.exchange_key.value
    assert rtt.contains(0x2222222222)  # RTT を通った Sink は登録される


async def test_exchange_key_cipher_algorithm_and_label(world):
    """EXCHANGE_KEY の AKE_info[1] 上位 4 ビットは cipher_algorithm (AES-128=0001)、ヘッダー label は初期 CHALLENGE の値のまま。"""
    _, source, sink = world
    keys, rtt = ExchangeKeyStore(), RttRegistry()
    sent = bytearray()

    class RecordingWriter:
        def __init__(self, inner):
            self._inner = inner

        def write(self, data):
            sent.extend(data)
            self._inner.write(data)

        async def drain(self):
            await self._inner.drain()

        def close(self):
            self._inner.close()

        def get_extra_info(self, name, default=None):
            return self._inner.get_extra_info(name, default)

    results = {}

    async def handle(reader, writer):
        try:
            results['source'] = await serve_ake(reader, RecordingWriter(writer), source, SRM(), keys, rtt)
        except Exception as ex:  # noqa: BLE001 - テストで検査する
            results['source_error'] = ex
        finally:
            writer.close()

    server = await asyncio.start_server(handle, '127.0.0.1', 0)
    port = server.sockets[0].getsockname()[1]
    try:
        reader, writer = await asyncio.open_connection('127.0.0.1', port)
        try:
            await authenticate(reader, writer, sink, SRM(), is_move=False, transfer_id='t', host='127.0.0.1', port=port)
        finally:
            writer.close()
        await asyncio.sleep(0.05)
    finally:
        server.close()
        await server.wait_closed()
    assert 'source_error' not in results, results.get('source_error')
    stream = asyncio.StreamReader()
    stream.feed_data(bytes(sent))
    stream.feed_eof()
    frames = []
    while True:
        try:
            frames.append(await ControlFrame.receive(stream))
        except Exception:  # noqa: BLE001 - 全フレーム読み切ったら終了
            break
    exchange = [frame for frame in frames if frame.command == 0x03]
    assert len(exchange) == 1
    assert exchange[0].header[9] == 0  # 初期 CHALLENGE の AKE_label (pydtcpip の Sink は 0)
    assert exchange[0].payload[0] == results['source'].label  # exchange_key_label
    assert exchange[0].payload[1] == 0x10  # cipher_algorithm の上位 4 ビットが AES-128 (0001)


async def test_registered_sink_skips_rtt_and_second_ake_reuses_single_kx(world):
    _, source, sink = world
    keys, rtt = ExchangeKeyStore(), RttRegistry()
    first, _ = await run_ake(source, sink, keys, rtt)
    second, results = await run_ake(source, sink, keys, rtt)
    assert 'source_error' not in results
    assert first.exchange_key.value == second.exchange_key.value  # KX は 1 つ (Supplement E 4.1)
    assert keys.sink_count == 1


async def test_no_rtt_when_sink_lacks_al_flag(world):
    authority, source, _ = world
    sink = make_credentials(authority, 0x3333333333, al=False)
    rtt = RttRegistry()
    sink_result, results = await run_ake(source, sink, ExchangeKeyStore(), rtt)
    assert 'source_error' not in results
    assert not rtt.contains(0x3333333333)
    assert len(sink_result.exchange_key.value) == 12


async def test_revoked_sink_is_refused_and_gets_no_key(world, monkeypatch):
    from pydtcpip.dtcp.srm import SRM as Srm
    _, source, sink = world
    revoked = Srm(version=1, revoked_ranges=((0x2222222222, 0x2222222222),))
    keys = ExchangeKeyStore()
    with pytest.raises(DTCPError):
        await run_ake(source, sink, keys, RttRegistry(), srm=revoked)
    assert keys.sink_count == 0


async def test_sink_signed_by_unknown_authority_is_refused(world):
    _, source, _ = world
    rogue = make_credentials(make_authority(), 0x4444444444, validate=False)
    keys = ExchangeKeyStore()
    with pytest.raises(DTCPError):
        await run_ake(source, rogue, keys, RttRegistry())
    assert keys.sink_count == 0


async def test_sink_counter_limit_rejects_the_35th_sink(world):
    authority, source, _ = world
    keys = ExchangeKeyStore()
    for i in range(MAX_SINKS):
        keys.issue(0x100 + i)
    with pytest.raises(DTCPError):
        await run_ake(source, make_credentials(authority, 0x9999999999), keys, RttRegistry())
    assert keys.sink_count == MAX_SINKS


def test_key_expires_two_hours_after_idle_and_not_during_transmission():
    now = [0.0]
    keys = ExchangeKeyStore(clock=lambda: now[0])
    label, _ = keys.issue(1)
    assert keys.begin_transmission(label) is not None
    now[0] += 3 * 3600
    assert keys.lookup(label) is not None  # 送出中は失効しない
    keys.end_transmission()
    now[0] += 2 * 3600 - 1
    assert keys.lookup(label) is not None
    now[0] += 2
    assert keys.lookup(label) is None
    assert keys.sink_count == 0


@pytest.mark.parametrize('emi', [EMI_COPY_NEVER, EMI_COPY_ONE_GEN, EMI_MOVE])
@pytest.mark.parametrize('size', [1, 15, 16, 17, 1000, 3 * 1024 + 5])
async def test_pcp_roundtrip_with_pydtcpip_sink(emi, size):
    key = bytes(range(12))
    payload = bytes((i * 7) & 0xFF for i in range(size))
    encoder = PcpEncoder(key, 5, emi, packet_content=1024)
    wire = b''.join(encoder.packets([payload[: size // 2], payload[size // 2:]]))
    assert len(wire) == encoder.wire_length(size)
    stream = asyncio.StreamReader()
    stream.feed_data(wire)
    stream.feed_eof()
    out = b''
    async for packet in read_packets(stream):
        assert packet.encryption_mode == emi and packet.exchange_key_label == 5 and packet.cipher_algorithm == 0
        out += decrypt_packet(packet, key)
    assert out == payload


def test_pcp_header_padding_and_nc_rules():
    encoder = PcpEncoder(bytes(12), 1, EMI_COPY_NEVER, nc=2**64 - 1)
    packet = encoder.packet(b'x' * 20)
    assert packet[0] == 0b00001100 and packet[1] == 1
    assert packet[2:10] == (2**64 - 1).to_bytes(8, 'big') and int.from_bytes(packet[10:14], 'big') == 20
    assert len(packet) == 14 + 32
    # 128 MB を超えたら NC を +1 (mod 2^64)
    encoder = PcpEncoder(bytes(12), 1, EMI_COPY_NEVER, nc=2**64 - 1, packet_content=64 * 1024 * 1024)
    encoder.packet(bytes(64 * 1024 * 1024))
    encoder.packet(bytes(64 * 1024 * 1024))
    assert encoder.nc == 2**64 - 1
    encoder.packet(b'y')
    assert encoder.nc == 0


def test_pcp_refuses_copy_free_and_bad_inputs():
    with pytest.raises(ValueError):
        PcpEncoder(bytes(12), 1, 0b0000)  # Copy-free は暗号化しない
    with pytest.raises(ValueError):
        PcpEncoder(bytes(11), 1, EMI_COPY_NEVER)
    with pytest.raises(ValueError):
        PcpEncoder(bytes(12), 1, EMI_COPY_NEVER).packet(b'')


# ---- HTTP 配信 ----
from epgstation_dlna_sidecar.dtcp_source.server import MediaSource, DtcpSourceServer, LiveSource, build_protocol_info


async def _http(port, request: bytes):
    reader, writer = await asyncio.open_connection('127.0.0.1', port)
    writer.write(request)
    await writer.drain()
    data = await reader.read(-1)
    writer.close()
    head, _, body = data.partition(b'\r\n\r\n')
    return head.decode('latin-1'), body


async def _authenticated_server(world, tmp_path, content: bytes):
    _, source, sink = world
    file = tmp_path / 'rec.ts'
    file.write_bytes(content)
    server = DtcpSourceServer(source, resolve=lambda cid: file if cid == 'rec1' else None, advertise_host='127.0.0.1')
    await server.start('127.0.0.1')
    reader, writer = await asyncio.open_connection('127.0.0.1', server.ake_port)
    try:
        auth = await authenticate(reader, writer, sink, SRM(), is_move=False, transfer_id='t', host='127.0.0.1', port=server.ake_port)
    finally:
        writer.close()
    await asyncio.sleep(0.05)
    return server, auth


async def _decrypt(body: bytes, key: bytes) -> bytes:
    stream = asyncio.StreamReader()
    stream.feed_data(body)
    stream.feed_eof()
    return b''.join([decrypt_packet(p, key) async for p in read_packets(stream)])


async def test_http_serves_pcp_that_the_sink_can_decrypt(world, tmp_path):
    content = bytes(i % 251 for i in range(3_500_000))
    server, auth = await _authenticated_server(world, tmp_path, content)
    try:
        head, body = await _http(server.http_port, b'GET /dtcp/rec1 HTTP/1.1\r\nHost: x\r\n\r\n')
        assert head.startswith('HTTP/1.1 200')
        assert f'Content-Type: application/x-dtcp1;DTCP1HOST=127.0.0.1;DTCP1PORT={server.ake_port};CONTENTFORMAT=video/mpeg' in head
        assert f'Content-Length: {len(body)}' in head
        assert await _decrypt(body, auth.exchange_key.value) == content
        # Range.dtcp.com は暗号化前のバイト範囲
        head, body = await _http(server.http_port, b'GET /dtcp/rec1 HTTP/1.1\r\nRange.dtcp.com: bytes=1000-5999\r\n\r\n')
        assert head.startswith('HTTP/1.1 206') and f'Content-Range.dtcp.com: bytes 1000-5999/{len(content)}' in head
        assert await _decrypt(body, auth.exchange_key.value) == content[1000:6000]
        head, _ = await _http(server.http_port, b'HEAD /dtcp/rec1 HTTP/1.1\r\n\r\n')
        assert head.startswith('HTTP/1.1 200')
    finally:
        await server.stop()


async def test_http_refuses_without_ake_and_unknown_content(world, tmp_path):
    _, source, _ = world
    file = tmp_path / 'rec.ts'
    file.write_bytes(b'x' * 100)
    server = DtcpSourceServer(source, resolve=lambda cid: file if cid == 'rec1' else None, advertise_host='127.0.0.1')
    await server.start('127.0.0.1')
    try:
        head, body = await _http(server.http_port, b'GET /dtcp/rec1 HTTP/1.1\r\n\r\n')
        assert head.startswith('HTTP/1.1 403') and body == b''  # AKE 前は平文も暗号文も返さない
    finally:
        await server.stop()


async def test_http_404_416_and_path_traversal(world, tmp_path):
    server, _ = await _authenticated_server(world, tmp_path, b'x' * 100)
    try:
        assert (await _http(server.http_port, b'GET /dtcp/nope HTTP/1.1\r\n\r\n'))[0].startswith('HTTP/1.1 404')
        assert (await _http(server.http_port, b'GET /dtcp/../etc/passwd HTTP/1.1\r\n\r\n'))[0].startswith('HTTP/1.1 404')
        assert (await _http(server.http_port, b'GET /dtcp/rec1 HTTP/1.1\r\nRange.dtcp.com: bytes=500-\r\n\r\n'))[0].startswith('HTTP/1.1 416')
        assert (await _http(server.http_port, b'POST /dtcp/rec1 HTTP/1.1\r\n\r\n'))[0].startswith('HTTP/1.1 405')
    finally:
        await server.stop()


async def test_server_refuses_public_bind_address(world):
    _, source, _ = world
    with pytest.raises(ValueError):
        await DtcpSourceServer(source, resolve=lambda cid: None, advertise_host='1.2.3.4').start('8.8.8.8')


def test_protocol_info_follows_supplement_e():
    info = build_protocol_info('192.168.0.5', 5000, 'video/mpeg', additional_info='DLNA.ORG_OP=01')
    assert info == 'http-get:*:application/x-dtcp1;DTCP1HOST=192.168.0.5;DTCP1PORT=5000;CONTENTFORMAT=video/mpeg:DLNA.ORG_OP=01'


# ---- PCP-UR ----
from epgstation_dlna_sidecar.dtcp_source.pcp import PcpUr


def test_pcp_ur_for_mpeg_ts_is_all_zero_except_lsb_and_snc_starts_with_zero_bit():
    encoder = PcpEncoder(bytes(12), 1, EMI_COPY_ONE_GEN, ur=PcpUr())
    packet = encoder.packet(b'ts')
    assert packet[2:4] == b'\x01\x00'  # PCP-UR[0] の最下位 bit だけ 1、PCP-UR[1] は 0
    assert packet[4] & 0x80 == 0  # SNC は先頭 0 + 47 bit
    assert encoder.counter < 1 << 47


def test_snc_increments_modulo_2_48_and_keeps_pcp_ur():
    encoder = PcpEncoder(bytes(12), 1, EMI_COPY_NEVER, nc=2**48 - 1, ur=PcpUr(), packet_content=64 * 1024 * 1024)
    encoder.packet(bytes(64 * 1024 * 1024))
    encoder.packet(bytes(64 * 1024 * 1024))
    assert encoder.counter == 2**48 - 1
    packet = encoder.packet(b'z')
    assert encoder.counter == 0 and packet[2:4] == b'\x01\x00' and packet[4:10] == bytes(6)


def test_pcp_ur_field_layout_for_audiovisual_without_embedded_cci():
    ur = PcpUr(ur_mode=2, content_type=0, aps=3, ict=1, astinv=1)
    assert ur.to_bytes() == bytes((0b10_00_11_1_1, 0b1000_0000))


@pytest.mark.parametrize('bad', [PcpUr(dotinv=1), PcpUr(ur_mode=3), PcpUr(ur_mode=0, aps=1), PcpUr(content_type=1, ur_mode=1, aps=1)])
def test_pcp_ur_rejects_unsupported_or_inconsistent_values(bad):
    with pytest.raises(ValueError):
        PcpEncoder(bytes(12), 1, EMI_COPY_NEVER, ur=bad)


async def test_pcp_ur_stream_is_still_decrypted_by_a_sink_unaware_of_pcp_ur():
    key = bytes(range(12))
    payload = bytes(range(256)) * 20
    encoder = PcpEncoder(key, 3, EMI_COPY_ONE_GEN, ur=PcpUr(), packet_content=1000)
    stream = asyncio.StreamReader()
    stream.feed_data(b''.join(encoder.packets([payload])))
    stream.feed_eof()
    assert b''.join([decrypt_packet(p, key) async for p in read_packets(stream)]) == payload


async def _live_upstream(payload: bytes, status: str = '200 OK'):
    """EPGStation の /live/{id}.ts の代わり。長さを付けず、送り終えたら閉じる。"""

    async def handle(reader, writer):
        await reader.readuntil(b'\r\n\r\n')
        writer.write(f'HTTP/1.0 {status}\r\nContent-Type: video/mpeg\r\n\r\n'.encode())
        for i in range(0, len(payload), 30000):
            writer.write(payload[i : i + 30000])
            await writer.drain()
        writer.close()

    server = await asyncio.start_server(handle, '127.0.0.1', 0)
    return server, server.sockets[0].getsockname()[1]


async def test_live_source_is_encrypted_without_content_length(world):
    _, source, sink = world
    payload = bytes(i % 247 for i in range(1_000_000))
    upstream, port = await _live_upstream(payload)
    server = DtcpSourceServer(source, resolve=lambda cid: LiveSource(f'http://127.0.0.1:{port}/live/1.m2ts') if cid == 'livet-1' else None, advertise_host='127.0.0.1')
    await server.start('127.0.0.1')
    reader, writer = await asyncio.open_connection('127.0.0.1', server.ake_port)
    try:
        auth = await authenticate(reader, writer, sink, SRM(), is_move=False, transfer_id='t', host='127.0.0.1', port=server.ake_port)
    finally:
        writer.close()
    await asyncio.sleep(0.05)
    try:
        head, body = await _http(server.http_port, b'GET /dtcp/livet-1 HTTP/1.1\r\nHost: x\r\n\r\n')
        assert head.startswith('HTTP/1.1 200') and 'Content-Length' not in head
        assert 'application/x-dtcp1;DTCP1HOST=127.0.0.1' in head
        assert 'CONTENTFORMAT=video/vnd.dlna.mpeg-tts' in head  # .m2ts は DIDL と同じ TTS と宣言する
        assert await _decrypt(body, auth.exchange_key.value) == payload
    finally:
        await server.stop()
        upstream.close()


async def test_live_source_upstream_failure_is_bad_gateway(world):
    _, source, sink = world
    upstream, port = await _live_upstream(b'', status='503 Service Unavailable')
    server = DtcpSourceServer(source, resolve=lambda cid: LiveSource(f'http://127.0.0.1:{port}/live/1.ts'), advertise_host='127.0.0.1')
    await server.start('127.0.0.1')
    reader, writer = await asyncio.open_connection('127.0.0.1', server.ake_port)
    try:
        await authenticate(reader, writer, sink, SRM(), is_move=False, transfer_id='t', host='127.0.0.1', port=server.ake_port)
    finally:
        writer.close()
    await asyncio.sleep(0.05)
    try:
        head, _ = await _http(server.http_port, b'GET /dtcp/live-1 HTTP/1.1\r\n\r\n')
        assert head.startswith('HTTP/1.1 502')
    finally:
        await server.stop()
        upstream.close()


async def _media_upstream(payload: bytes):
    """EPGStation の /media/{id}.m2ts の代わり。Range に答える (Content-Length 付き、200 / 206 / 416)。"""
    import re as _re

    async def handle(reader, writer):
        raw = (await reader.readuntil(b'\r\n\r\n')).decode('latin-1')
        spec = _re.search(r'(?im)^range:\s*bytes=(\d+)-(\d*)', raw)
        total = len(payload)
        if spec is None:
            writer.write(f'HTTP/1.0 200 OK\r\nContent-Length: {total}\r\n\r\n'.encode() + payload)
        else:
            start = int(spec.group(1))
            end = min(int(spec.group(2)), total - 1) if spec.group(2) else total - 1
            if start >= total:
                writer.write(f'HTTP/1.0 416 Range Not Satisfiable\r\nContent-Range: bytes */{total}\r\nContent-Length: 0\r\n\r\n'.encode())
            else:
                body = payload[start : end + 1]
                writer.write(f'HTTP/1.0 206 Partial Content\r\nContent-Range: bytes {start}-{end}/{total}\r\nContent-Length: {len(body)}\r\n\r\n'.encode() + body)
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(handle, '127.0.0.1', 0)
    return server, server.sockets[0].getsockname()[1]


async def test_ake_listener_uses_ttl_3_before_any_connection(world):
    """SYN-ACK の TTL まで確かめる受信機のため、待受ソケット自体の TTL を 3 にする。"""
    _, source, _ = world
    server = DtcpSourceServer(source, resolve=lambda cid: None, advertise_host='127.0.0.1')
    await server.start('127.0.0.1')
    try:
        listener = server._ake_server.sockets[0]
        assert listener.getsockopt(socket.IPPROTO_IP, socket.IP_TTL) == 3
    finally:
        await server.stop()


async def test_media_source_proxies_ranges_of_the_converted_recording(world):
    _, source, sink = world
    payload = bytes(i % 241 for i in range(192 * 9000))
    upstream, port = await _media_upstream(payload)
    server = DtcpSourceServer(source, resolve=lambda cid: MediaSource(f'http://127.0.0.1:{port}/media/7.m2ts') if cid == '7' else None, advertise_host='127.0.0.1')
    await server.start('127.0.0.1')
    reader, writer = await asyncio.open_connection('127.0.0.1', server.ake_port)
    try:
        auth = await authenticate(reader, writer, sink, SRM(), is_move=False, transfer_id='t', host='127.0.0.1', port=server.ake_port)
    finally:
        writer.close()
    await asyncio.sleep(0.05)
    try:
        head, body = await _http(server.http_port, b'GET /dtcp/7 HTTP/1.1\r\nHost: x\r\n\r\n')
        assert head.startswith('HTTP/1.1 200') and 'Content-Length' in head
        assert 'CONTENTFORMAT=video/vnd.dlna.mpeg-tts' in head  # /media/{id}.m2ts は DIDL と同じ TTS と宣言する
        assert await _decrypt(body, auth.exchange_key.value) == payload
        head, body = await _http(server.http_port, b'GET /dtcp/7 HTTP/1.1\r\nRange.dtcp.com: bytes=1000-2999\r\n\r\n')
        assert head.startswith('HTTP/1.1 206') and f'Content-Range.dtcp.com: bytes 1000-2999/{len(payload)}' in head
        assert await _decrypt(body, auth.exchange_key.value) == payload[1000:3000]
        head, _ = await _http(server.http_port, f'GET /dtcp/7 HTTP/1.1\r\nRange.dtcp.com: bytes={len(payload)}-\r\n\r\n'.encode())
        assert head.startswith('HTTP/1.1 416') and f'bytes */{len(payload)}' in head
    finally:
        await server.stop()
        upstream.close()


async def test_media_source_rejects_unknown_upstream_urls(world):
    _, source, sink = world
    server = DtcpSourceServer(source, resolve=lambda cid: MediaSource('http://127.0.0.1:1/other/7.ts'), advertise_host='127.0.0.1')
    await server.start('127.0.0.1')
    reader, writer = await asyncio.open_connection('127.0.0.1', server.ake_port)
    try:
        await authenticate(reader, writer, sink, SRM(), is_move=False, transfer_id='t', host='127.0.0.1', port=server.ake_port)
    finally:
        writer.close()
    await asyncio.sleep(0.05)
    try:
        head, _ = await _http(server.http_port, b'GET /dtcp/7 HTTP/1.1\r\n\r\n')
        assert head.startswith('HTTP/1.1 404')
    finally:
        await server.stop()


async def test_unknown_commands_before_challenge_get_not_implemented_and_ake_continues(world):
    """実機 REGZA は認証の前に未知のコマンド (0x20 / 0x80) を送ることがある。未実装と返し、続く AKE は通す。"""
    from pydtcpip.dtcp.ake import ControlFrame

    _, source, sink = world
    keys, rtt = ExchangeKeyStore(), RttRegistry()
    results = {}

    async def handle(reader, writer):
        try:
            results['source'] = await serve_ake(reader, writer, source, SRM(), keys, rtt)
        except Exception as ex:  # noqa: BLE001
            results['error'] = ex
        finally:
            writer.close()

    server = await asyncio.start_server(handle, '127.0.0.1', 0)
    port = server.sockets[0].getsockname()[1]
    try:
        reader, writer = await asyncio.open_connection('127.0.0.1', port)
        try:
            for command, expected in ((0x80, 0xA), (0x20, 0x8)):  # 0x80 は記録が無ければ拒否、それ以外は未実装
                await ControlFrame.request(command, procedure=0, exchange_key=0, role=0).send(writer)
                reply = await reader.readexactly(11)
                assert reply[3] & 0x0F == expected and reply[5] == command
            auth = await authenticate(reader, writer, sink, SRM(), is_move=False, transfer_id='t', host='127.0.0.1', port=port)
        finally:
            writer.close()
        await asyncio.sleep(0.05)
        assert 'error' not in results and results['source'].sink_device_id
        assert auth.exchange_key is not None
    finally:
        server.close()


async def test_state_survives_restart_so_the_sink_can_keep_using_its_exchange_key(world, tmp_path):
    """テレビは KX を覚えていて、再起動後に認証をやり直さず再生を始める。状態を引き継げば、元の KX のまま復号できる。"""
    _, source, sink = world
    state = tmp_path / 'state.json'
    content = bytes(i % 251 for i in range(500_000))
    file = tmp_path / 'rec.ts'
    file.write_bytes(content)

    def make():
        return DtcpSourceServer(source, resolve=lambda cid: file if cid == 'rec1' else None, advertise_host='127.0.0.1', state_file=state)

    first = make()
    await first.start('127.0.0.1')
    reader, writer = await asyncio.open_connection('127.0.0.1', first.ake_port)
    try:
        auth = await authenticate(reader, writer, sink, SRM(), is_move=False, transfer_id='t', host='127.0.0.1', port=first.ake_port)
    finally:
        writer.close()
    await asyncio.sleep(0.05)
    await first.stop()
    assert state.exists()

    second = make()  # 再起動 (新しい KX を作らず、保存した状態を読む)
    await second.start('127.0.0.1')
    try:
        head, body = await _http(second.http_port, b'GET /dtcp/rec1 HTTP/1.1\r\n\r\n')
        assert head.startswith('HTTP/1.1 200')
        assert await _decrypt(body, auth.exchange_key.value) == content
    finally:
        await second.stop()


async def test_expired_or_corrupt_state_is_ignored(world, tmp_path):
    _, source, _ = world
    state = tmp_path / 'state.json'
    state.write_text('{"version": 1, "keys": {"key": "00", "label": 1, "sinks": [], "last_use_wall": 0}, "sessions": {"127.0.0.1": 1}}')
    server = DtcpSourceServer(source, resolve=lambda cid: None, advertise_host='127.0.0.1', state_file=state)
    await server.start('127.0.0.1')
    try:
        head, _ = await _http(server.http_port, b'GET /dtcp/rec1 HTTP/1.1\r\n\r\n')
        assert head.startswith('HTTP/1.1 403')
    finally:
        await server.stop()
    state.write_text('not json')
    server = DtcpSourceServer(source, resolve=lambda cid: None, advertise_host='127.0.0.1', state_file=state)
    await server.start('127.0.0.1')
    await server.stop()
