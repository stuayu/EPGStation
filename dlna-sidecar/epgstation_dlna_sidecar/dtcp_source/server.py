"""DTCP-IP Source の AKE 待受と、保護コンテンツの HTTP 配信 (Supplement E 12)。

- AKE 用 TCP 接続は IP TTL を 3 に制限する (Supplement E 10.2)。
- コンテンツは AKE を完了した受信機 (同じ IP) にだけ返す。宅内 (プライベート / リンクローカル) 以外は拒否する。
- 本文は PCP の列。`Range.dtcp.com` は DTCP 処理前のバイト範囲として扱い、`Content-Range.dtcp.com` で返す。
"""
from __future__ import annotations

import asyncio
import ipaddress
import logging
import re
import socket
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from pydtcpip.dtcp.crypto import DeviceCredentials
from pydtcpip.dtcp.srm import SRM
from pydtcpip.errors import DTCPError

from .ake import serve_ake
from .keys import ExchangeKeyStore, RttRegistry
from .state import load_state, save_state
from .pcp import DEFAULT_PACKET_CONTENT, EMI_COPY_ONE_GEN, ENCRYPTED_EMIS, PcpEncoder, PcpUr, new_initial_nc, new_initial_snc

# ======================================================================================
# AKE (認証) 用の TCP 接続の IP TTL。DTCP-IP Supplement E 10.2 の規定値で、3 以下にしなければならない。
#
# - 待受ソケットで、接続を受ける前に設定する (SYN-ACK から TTL 3 にするため。REGZA レコーダーはこれを確かめる)。
#   受け付けた後の接続にも設定する。使っている場所は DtcpSourceServer.start と _on_ake の 2 か所。
# - TTL 3 では、間にルーターを 2 台まで挟んだ機器に届く。3 台目で破棄される (これが宅内判定の距離制限)。
# - 3 を超える値にしてはならない。受信機ごとに測って上げる、設定で変えられるようにする、といった変更もしない
#   (規格違反で、認証情報のライセンス条件にも反する)。遠い機器には、ネットワーク側でルーターの数を減らす。
# ======================================================================================
AKE_TTL = 3

_LOG = logging.getLogger(__name__)
READ_SIZE = 1024 * 1024
_RANGE = re.compile(r'^bytes=(\d+)-(\d*)$')
LIVE_PACKET_CONTENT = 188 * 1024  # ライブは遅延を抑えるため小さな PCP にする (16 の倍数)
_LIVE_HEAD_TIMEOUT = 15
_PATH = re.compile(r'^/dtcp/([A-Za-z0-9_-]{1,64})$')
_MAX_HEADER = 16 * 1024


def is_home_address(host: str) -> bool:
    ip = ipaddress.ip_address(host)
    return ip.is_private or ip.is_link_local or ip.is_loopback


# 192 バイトの TS (.m2ts) を送るときの形式。DIDL の CONTENTFORMAT と一致させる
TTS_CONTENT_FORMAT = 'video/vnd.dlna.mpeg-tts'


def dtcp_content_type(host: str, ake_port: int, content_format: str) -> str:
    """Content-Type / protocolInfo の第 3 フィールド (Supplement E 12.1)。"""
    return f'application/x-dtcp1;DTCP1HOST={host};DTCP1PORT={ake_port};CONTENTFORMAT={content_format}'


def build_protocol_info(host: str, ake_port: int, content_format: str = 'video/mpeg', *, additional_info: str = '*') -> str:
    """res@protocolInfo。第 4 フィールド (DLNA.ORG_* など) は呼び出し側が DLNA の規定に沿って渡す。"""
    return f'http-get:*:{dtcp_content_type(host, ake_port, content_format)}:{additional_info}'


@dataclass(frozen=True)
class LiveSource:
    """長さが決まらないライブ映像。url は EPGStation の DLNA 配信 (http) で、sidecar が読みに行って暗号化する。"""

    url: str


@dataclass(frozen=True)
class MediaSource:
    """録画を EPGStation が 192 バイトの TS に変えて返す URL (/media/{id}.m2ts)。Range と長さは EPGStation が決め、sidecar は読みに行って暗号化するだけ。"""

    url: str


_UPSTREAM_CONTENT_RANGE = re.compile(rb'(?im)^content-range:\s*bytes\s+(\d+)-(\d+)/(\d+)\s*$')
_UPSTREAM_CONTENT_LENGTH = re.compile(rb'(?im)^content-length:\s*(\d+)\s*$')
_UPSTREAM_TOTAL_ONLY = re.compile(rb'(?im)^content-range:\s*bytes\s+\*/(\d+)\s*$')


@dataclass
class _Session:
    label: int
    at: float


class DtcpSourceServer:
    def __init__(
        self,
        credentials: DeviceCredentials,
        *,
        resolve: Callable[[str], Path | LiveSource | MediaSource | None],
        advertise_host: str,
        srm: SRM | None = None,
        emi: int = EMI_COPY_ONE_GEN,
        ur: PcpUr | None = PcpUr(),
        content_format: str = 'video/mpeg',
        keys: ExchangeKeyStore | None = None,
        rtt: RttRegistry | None = None,
        state_file: Path | None = None,
    ) -> None:
        if emi not in ENCRYPTED_EMIS:
            raise ValueError('暗号化する E-EMI を指定してください')
        self._credentials, self._resolve, self._host = credentials, resolve, advertise_host
        self._srm, self._emi, self._format, self._ur = srm or SRM(), emi, content_format, ur
        if ur is not None:
            ur.to_bytes()  # 未対応の値は起動時に拒否する
        self.keys, self.rtt = keys or ExchangeKeyStore(), rtt or RttRegistry()
        self._state_file = state_file
        self._sessions: dict[str, _Session] = {}  # AKE を終えた受信機の IP → KX の label
        self._ake_server: asyncio.Server | None = None
        self._http_server: asyncio.Server | None = None
        self._last_nc: int | None = None
        self.ake_port = self.http_port = 0

    async def start(self, bind: str, *, ake_port: int = 0, http_port: int = 0) -> None:
        if not is_home_address(bind):
            raise ValueError('宅内の IPv4 アドレスにだけ待ち受けられます')
        if self._state_file is not None:
            for ip, label in load_state(self._state_file, self.keys, self.rtt).items():
                self._sessions[ip] = _Session(label, time.monotonic())
            if self._sessions:
                _LOG.info('DTCP 状態を引き継ぎました (認証済み受信機 %d 台)', len(self._sessions))
        # AKE 用の待受は、接続を受ける前から TTL を 3 にする (SYN-ACK から Supplement E 10.2 の TTL になる)。
        # 受け付けた後に変えるだけだと SYN-ACK は既定の TTL で出るため、これを確かめる受信機 (REGZA レコーダー) が接続を切る
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            if sys.platform != 'win32':  # Windows の SO_REUSEADDR は他のプロセスとの共有を許すので付けない
                listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            listener.setsockopt(socket.IPPROTO_IP, socket.IP_TTL, AKE_TTL)
            listener.bind((bind, ake_port))
            listener.setblocking(False)
        except OSError:
            listener.close()
            raise
        self._ake_server = await asyncio.start_server(self._on_ake, sock=listener)
        self._http_server = await asyncio.start_server(self._on_http, bind, http_port)
        self.ake_port = self._ake_server.sockets[0].getsockname()[1]
        self.http_port = self._http_server.sockets[0].getsockname()[1]

    def _save_state(self) -> None:
        if self._state_file is not None:
            save_state(self._state_file, self.keys, {ip: session.label for ip, session in self._sessions.items()}, self.rtt)

    async def stop(self) -> None:
        self._save_state()
        for server in (self._ake_server, self._http_server):
            if server is not None:
                server.close()
                await server.wait_closed()

    def protocol_info(self, *, additional_info: str = '*') -> str:
        return build_protocol_info(self._host, self.ake_port, self._format, additional_info=additional_info)

    def content_url(self, content_id: str) -> str:
        return f'http://{self._host}:{self.http_port}/dtcp/{content_id}'

    # --- AKE ---
    async def _on_ake(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        peer = writer.get_extra_info('peername')
        sock = writer.get_extra_info('socket')
        try:
            if peer is None or not is_home_address(peer[0]):
                return
            if sock is not None:
                sock.setsockopt(socket.IPPROTO_IP, socket.IP_TTL, AKE_TTL)
            result = await serve_ake(reader, writer, self._credentials, self._srm, self.keys, self.rtt, lambda: peer[0] in self._sessions)
            self._sessions[peer[0]] = _Session(result.label, time.monotonic())
            self._save_state()
        except (DTCPError, asyncio.TimeoutError, ConnectionError, OSError) as ex:
            _LOG.warning('DTCP AKE を完了できませんでした: %s %s (from %s)', type(ex).__name__, str(ex)[:200], peer[0] if peer else '-')  # 鍵・証明書は含まない (メッセージは固定文言と制御フレームの種別だけ)
        finally:
            writer.close()

    # --- HTTP ---
    async def _on_http(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            peer = writer.get_extra_info('peername')
            await self._serve(reader, writer, peer[0] if peer else '')
        except (ConnectionError, asyncio.IncompleteReadError, asyncio.TimeoutError, OSError):
            pass
        finally:
            writer.close()

    @staticmethod
    async def _reply(writer: asyncio.StreamWriter, status: str, headers: dict[str, str] | None = None) -> None:
        _LOG.info('DTCP HTTP -> %s', status)
        lines = [f'HTTP/1.1 {status}', 'Connection: close', 'Content-Length: 0', *(f'{k}: {v}' for k, v in (headers or {}).items())]
        writer.write(('\r\n'.join(lines) + '\r\n\r\n').encode('ascii'))
        await writer.drain()

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter, peer_ip: str) -> None:
        async with asyncio.timeout(10):
            raw = await reader.readuntil(b'\r\n\r\n')
        if len(raw) > _MAX_HEADER:
            return await self._reply(writer, '431 Request Header Fields Too Large')
        request_line, *header_lines = raw.decode('latin-1').split('\r\n')
        parts = request_line.split(' ')
        headers = {k.strip().lower(): v.strip() for k, _, v in (line.partition(':') for line in header_lines if line)}
        if len(parts) != 3 or parts[0] not in ('GET', 'HEAD'):
            return await self._reply(writer, '405 Method Not Allowed')
        _LOG.info('DTCP HTTP %s %s from %s range=%s', parts[0], parts[1][:80], peer_ip, headers.get('range.dtcp.com', '-'))
        match = _PATH.match(parts[1].split('?', 1)[0])
        if not peer_ip or not is_home_address(peer_ip):
            return await self._reply(writer, '403 Forbidden')
        session = self._sessions.get(peer_ip)
        key = self.keys.begin_transmission(session.label) if session else None
        if key is None:
            return await self._reply(writer, '403 Forbidden')  # AKE 未完了、または KX が失効
        try:
            path = self._resolve(match.group(1)) if match else None
            if isinstance(path, LiveSource):
                return await self._serve_live(writer, parts[0], path, key, session)
            if isinstance(path, MediaSource):
                return await self._serve_media(writer, parts[0], path, headers.get('range.dtcp.com'), key, session)
            if path is None or not path.is_file():
                return await self._reply(writer, '404 Not Found')
            total = path.stat().st_size
            start, end, partial = 0, total - 1, False
            spec = headers.get('range.dtcp.com')
            if spec is not None:
                found = _RANGE.match(spec)
                if not found:
                    return await self._reply(writer, '400 Bad Request')
                start = int(found.group(1))
                end = min(int(found.group(2)), total - 1) if found.group(2) else total - 1
                if start >= total or end < start:
                    return await self._reply(writer, '416 Range Not Satisfiable', {'Content-Range.dtcp.com': f'bytes */{total}'})
                partial = True
            length = end - start + 1
            # 新しい応答の初期 NC (SNC) は前回と異なる乱数にする (Supplement E 4.6)
            initial = new_initial_nc(self._last_nc) if self._ur is None else new_initial_snc(self._last_nc)
            encoder = PcpEncoder(key, session.label, self._emi, nc=initial, ur=self._ur)
            self._last_nc = initial
            response = [
                'HTTP/1.1 206 Partial Content' if partial else 'HTTP/1.1 200 OK',
                f'Content-Type: {dtcp_content_type(self._host, self.ake_port, self._format)}',
                f'Content-Length: {encoder.wire_length(length)}',
                'Connection: close',
            ]
            if partial:
                response.append(f'Content-Range.dtcp.com: bytes {start}-{end}/{total}')
            _LOG.info('DTCP HTTP -> %s', response[0][9:])
            writer.write(('\r\n'.join(response) + '\r\n\r\n').encode('ascii'))
            if parts[0] == 'HEAD':
                return await writer.drain()
            began = time.monotonic()
            try:
                await self._stream(writer, encoder, path, start, length)
            finally:
                self.rtt.consume(time.monotonic() - began)
        finally:
            self.keys.end_transmission()

    async def _serve_media(self, writer: asyncio.StreamWriter, method: str, source: MediaSource, spec: str | None, key: bytes, session: _Session) -> None:
        """EPGStation が 192 バイトにした録画を Range 付きで読みに行き、PCP にして返す。総バイト数は上流の応答から得る。"""
        target = re.fullmatch(r'http://([0-9.]+):(\d{1,5})(/media/[0-9]{1,20}\.m2ts)', source.url)
        if target is None:
            return await self._reply(writer, '404 Not Found')
        host, port, upstream_path = target.group(1), int(target.group(2)), target.group(3)
        range_line = ''
        if spec is not None:
            found = _RANGE.match(spec)
            if not found:
                return await self._reply(writer, '400 Bad Request')
            range_line = f'Range: bytes={found.group(1)}-{found.group(2)}\r\n'
        try:
            async with asyncio.timeout(_LIVE_HEAD_TIMEOUT):
                up_reader, up_writer = await asyncio.open_connection(host, port)
                up_writer.write(f'GET {upstream_path} HTTP/1.0\r\nHost: {host}:{port}\r\n{range_line}\r\n'.encode('ascii'))
                await up_writer.drain()
                raw = await up_reader.readuntil(b'\r\n\r\n')
        except (OSError, TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
            return await self._reply(writer, '502 Bad Gateway')
        try:
            status = raw[9:12]
            if not raw.startswith(b'HTTP/1.') or status not in (b'200', b'206', b'416', b'404'):
                return await self._reply(writer, '502 Bad Gateway')
            if status == b'404':
                return await self._reply(writer, '404 Not Found')
            if status == b'416':
                total_only = _UPSTREAM_TOTAL_ONLY.search(raw)
                return await self._reply(writer, '416 Range Not Satisfiable', {'Content-Range.dtcp.com': f'bytes */{total_only.group(1).decode()}'} if total_only else None)
            length_match = _UPSTREAM_CONTENT_LENGTH.search(raw)
            if length_match is None:
                return await self._reply(writer, '502 Bad Gateway')
            length = int(length_match.group(1))
            if status == b'206':
                span = _UPSTREAM_CONTENT_RANGE.search(raw)
                if span is None:
                    return await self._reply(writer, '502 Bad Gateway')
                start, end, total = int(span.group(1)), int(span.group(2)), int(span.group(3))
            else:
                start, end, total = 0, length - 1, length
            initial = new_initial_nc(self._last_nc) if self._ur is None else new_initial_snc(self._last_nc)
            encoder = PcpEncoder(key, session.label, self._emi, nc=initial, ur=self._ur)
            self._last_nc = initial
            response = [
                'HTTP/1.1 206 Partial Content' if status == b'206' else 'HTTP/1.1 200 OK',
                f'Content-Type: {dtcp_content_type(self._host, self.ake_port, TTS_CONTENT_FORMAT)}',
                f'Content-Length: {encoder.wire_length(length)}',
                'transferMode.dlna.org: Streaming',
                'Connection: close',
            ]
            if status == b'206':
                response.append(f'Content-Range.dtcp.com: bytes {start}-{end}/{total}')
            _LOG.info('DTCP HTTP -> %s (media)', response[0][9:])
            writer.write(('\r\n'.join(response) + '\r\n\r\n').encode('ascii'))
            if method == 'HEAD':
                return await writer.drain()
            began = time.monotonic()
            remaining = length
            try:
                while remaining > 0:
                    data = await up_reader.readexactly(min(DEFAULT_PACKET_CONTENT, remaining))
                    remaining -= len(data)
                    writer.write(encoder.packet(data))
                    await writer.drain()
            finally:
                self.rtt.consume(time.monotonic() - began)
        finally:
            up_writer.close()

    async def _serve_live(self, writer: asyncio.StreamWriter, method: str, source: LiveSource, key: bytes, session: _Session) -> None:
        """ライブ映像を読みに行き、PCP にして返す。長さ不明なので Content-Length は付けず、接続を閉じて終わりにする。"""
        target = re.fullmatch(r'http://([0-9.]+):(\d{1,5})(/[A-Za-z0-9_./-]*)', source.url)
        if target is None:
            return await self._reply(writer, '404 Not Found')
        host, port, upstream_path = target.group(1), int(target.group(2)), target.group(3)
        initial = new_initial_nc(self._last_nc) if self._ur is None else new_initial_snc(self._last_nc)
        encoder = PcpEncoder(key, session.label, self._emi, nc=initial, ur=self._ur, packet_content=LIVE_PACKET_CONTENT)
        self._last_nc = initial
        # .m2ts (192 バイト) なら DIDL と同じ TTS、素の TS (188 バイト) なら従来の形式
        content_format = TTS_CONTENT_FORMAT if upstream_path.endswith('.m2ts') else self._format
        head = [
            'HTTP/1.1 200 OK',
            f'Content-Type: {dtcp_content_type(self._host, self.ake_port, content_format)}',
            'transferMode.dlna.org: Streaming',
            'Cache-Control: no-store',
            'Connection: close',
        ]
        if method == 'HEAD':
            writer.write(('\r\n'.join(head) + '\r\n\r\n').encode('ascii'))
            return await writer.drain()
        try:
            async with asyncio.timeout(_LIVE_HEAD_TIMEOUT):
                up_reader, up_writer = await asyncio.open_connection(host, port)
                up_writer.write(f'GET {upstream_path} HTTP/1.0\r\nHost: {host}:{port}\r\n\r\n'.encode('ascii'))
                await up_writer.drain()
                raw = await up_reader.readuntil(b'\r\n\r\n')
        except (OSError, TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
            return await self._reply(writer, '502 Bad Gateway')
        if not raw.startswith(b'HTTP/1.') or raw[9:12] != b'200':
            up_writer.close()
            return await self._reply(writer, '502 Bad Gateway')
        _LOG.info('DTCP HTTP -> 200 OK (live)')
        writer.write(('\r\n'.join(head) + '\r\n\r\n').encode('ascii'))
        pending = bytearray()
        sent, packets, began, reason = 0, 0, time.monotonic(), 'upstream-end'
        try:
            while True:
                data = await up_reader.read(READ_SIZE)
                if not data:
                    break
                pending += data
                while len(pending) >= LIVE_PACKET_CONTENT:
                    packet = encoder.packet(bytes(pending[:LIVE_PACKET_CONTENT]))
                    if packets == 0:
                        _LOG.debug('DTCP live first PCP header=%s (emi/label, nonce, length)', packet[:14].hex())  # 暗号化されていない公開部分だけ
                    del pending[:LIVE_PACKET_CONTENT]
                    writer.write(packet)
                    sent += len(packet)
                    packets += 1
                    await writer.drain()
            if pending:
                writer.write(encoder.packet(bytes(pending)))
                await writer.drain()
        except BaseException as ex:
            reason = type(ex).__name__
            raise
        finally:
            up_writer.close()
            _LOG.info('DTCP live ended: %d PCP, %d bytes, %.1fs, reason=%s', packets, sent, time.monotonic() - began, reason)

    @staticmethod
    async def _stream(writer: asyncio.StreamWriter, encoder: PcpEncoder, path: Path, start: int, length: int) -> None:
        def chunks():
            remaining = length
            with path.open('rb') as handle:
                handle.seek(start)
                while remaining > 0:
                    data = handle.read(min(READ_SIZE, remaining))
                    if not data:
                        break
                    remaining -= len(data)
                    yield data

        for packet in encoder.packets(chunks()):
            writer.write(packet)
            await writer.drain()
