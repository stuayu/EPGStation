"""JSON Lines RPC サーバ。pydtcpip の公開 API を呼び、結果を TypeScript 側の型の形で返す。

標準出力は RPC 応答と転送通知の 1 行 JSON だけを流す。ログは標準エラーへ出す。
プロトコルの正は /Users/ayumu/prog/EPGStation/src/model/dlna/sidecar/DlnaSidecarProtocol.ts と dlna-sidecar/PROTOCOL.md。
"""

import asyncio
import importlib.metadata
import json
import logging
import re
import sys
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import Any

from pydtcpip.dlna.client import MediaServer
from pydtcpip.dtcp.crypto import DeviceCredentials
from pydtcpip.errors import DLNAError, PyDTCPIPError
from pydtcpip.models import Recording, TimeRange
from pydtcpip.operations import (
    ResourceSelectionError,
    is_protected,
    load_resume_state,
    recording_output_path,
    resume_state_path,
    save_resume_state,
    save_stream,
    select_resource,
)
from pydtcpip.receiver import DubbingReceiver
from pydtcpip.sinks import FileSink

from . import dto
from .plain_copy import save_plain
from . import params as p
from .clients import SafeDLNAClient, SafeDTCPClient, credentials, file_result
from .dtcp_source.credentials import SourceCredentialsError, load_source_credentials
from .dtcp_source.server import DtcpSourceServer, LiveSource, MediaSource
from .logs import configure_logging
from .protocol import PROGRESS_NOTIFY_STEP, PROTOCOL_VERSION, RPCError, encode_line, error_body
from .security import (
    UnsafeURL,
    allowed_ip,
    is_lan_ipv4,
    make_session,
    validate_output_dir,
    validate_output_path,
    validate_url,
)

LOG = logging.getLogger(__name__)

DEFAULT_RECEIVE_PORT = 57000
RECEIVER_STOP_TIMEOUT = 5.0
RECEIVER_SHUTDOWN_TIMEOUT = 2.0
ID_MAX_LENGTH = 128
PLAYBACK_TOKEN_PATTERN = re.compile(r'[0-9a-f]{64}')
PLAYBACK_CONNECT_TIMEOUT = 10.0
LOCATION_MAX_LENGTH = 2048
COUNTER_MAX = 2**53 - 1

Handler = Callable[[int, dict[str, Any]], Awaitable[Any]]


def pydtcpip_version() -> str:
    """
    導入されている pydtcpip の版を返す。

    Returns:
        str: 版 (不明なら unknown)
    """
    try:
        return importlib.metadata.version('pydtcpip')
    except importlib.metadata.PackageNotFoundError:
        return 'unknown'


@dataclass
class TransferJob:
    """転送 1 件の状態。startMove / resumeMove の要求 id で引けるよう RPCServer が保持する。"""

    transfer_id: str
    task: asyncio.Task | None = None
    state: str = 'PREPARING'
    bytes: int = 0
    total: int | None = None
    finalize_sent: bool = False
    notified_state: str | None = None
    notified_bytes: int = 0


@dataclass
class ReceiveSession:
    """ダビング受信 (DubbingReceiver) 1 件。受信できる録画は 1 件まで。"""

    receive_id: str
    output_dir: Path
    job: TransferJob
    receiver: DubbingReceiver | None = None
    active_path: Path | None = None


def save_state(path: Path, state: Any) -> None:
    """
    再開情報を保存する (None なら削除)。

    Args:
        path (Path): 保存先の出力ファイル
        state (Any): MoveResumeState または None
    """
    save_resume_state(resume_state_path(path), state)


async def stop_receiver(receiver: DubbingReceiver) -> None:
    """
    受信を止める。転送中で時間内に終わらない場合は、リスナーを強制的に閉じる。

    Args:
        receiver (DubbingReceiver): 受信器
    """
    try:
        await asyncio.wait_for(receiver.stop(), timeout=RECEIVER_STOP_TIMEOUT)
    except TimeoutError:
        LOG.warning('Dubbing receiver is busy with a transfer; closing its listener')
        # pydtcpip の stop() は転送終了を待つため、待ち時間を超えたら aiohttp の後始末を直接行う
        runner = getattr(receiver, '_runner', None)
        if runner is not None:
            runner._shutdown_timeout = RECEIVER_SHUTDOWN_TIMEOUT  # pyright: ignore[reportPrivateUsage]
            receiver._runner = None  # pyright: ignore[reportPrivateUsage]
            await runner.cleanup()
        http_session = getattr(receiver, '_http_session', None)
        if http_session is not None:
            receiver._http_session = None  # pyright: ignore[reportPrivateUsage]
            await http_session.close()


class RPCServer:
    """JSON Lines RPC の 1 セッション。要求を処理し、標準出力へ応答と通知を書く。"""

    def __init__(self) -> None:
        """状態を空で作る。"""
        self.jobs: dict[int, TransferJob] = {}
        self.transfer_ids: set[str] = set()
        self.receive: ReceiveSession | None = None
        self.dlna: SafeDLNAClient | None = None
        self.session = None
        self.tasks: set[asyncio.Task] = set()
        # DTCP-IP の再生 (復号データの中継) の実行中タスク。転送ジョブとは別管理
        self.playbacks: dict[str, asyncio.Task] = {}
        # DTCP-IP 送出 (Source)。録画 ID → ファイルの対応は EPGStation が登録する
        self.dtcp_source: DtcpSourceServer | None = None
        self.dtcp_contents: dict[str, Path | LiveSource | MediaSource] = {}
        self.dtcp_host = ''
        self.handlers: dict[str, Handler] = {
            'ping': self._ping,
            'discover': self._discover,
            'describe': self._describe,
            'browse': self._browse,
            'getMetadata': self._get_metadata,
            'probe': self._probe,
            'startMove': self._start_move,
            'startSave': self._start_save,
            'resumeMove': self._resume_move,
            'cancel': self._cancel,
            'startReceive': self._start_receive,
            'stopReceive': self._stop_receive,
            'startPlayback': self._start_playback,
            'stopPlayback': self._stop_playback,
            'startDtcpSource': self._start_dtcp_source,
            'registerDtcpContent': self._register_dtcp_content,
            'stopDtcpSource': self._stop_dtcp_source,
        }

    # ---- 出力 -----------------------------------------------------------

    def send(self, value: dict[str, Any]) -> None:
        """
        1 行 JSON を標準出力へ書く (UTF-8, LF)。

        Args:
            value (dict[str, Any]): 応答または通知
        """
        sys.stdout.buffer.write(encode_line(value))
        sys.stdout.buffer.flush()

    def notify(
        self,
        job: TransferJob,
        *,
        error: dict[str, Any] | None = None,
        path: str | None = None,
        sha256: str | None = None,
    ) -> None:
        """
        転送の状態を通知する。

        Args:
            job (TransferJob): 転送
            error (dict | None): 失敗時の {code, message}
            path (str | None): 完了時の保存先
            sha256 (str | None): 完了時のハッシュ
        """
        event: dict[str, Any] = {
            'event': 'transfer',
            'transferId': job.transfer_id,
            'state': job.state,
            'bytes': job.bytes,
            'total': job.total,
            'finalizeSent': job.finalize_sent,
        }
        if error is not None:
            event['error'] = error
        if path is not None:
            event['path'] = path
        if sha256 is not None:
            event['sha256'] = sha256
        job.notified_state = job.state
        job.notified_bytes = job.bytes
        self.send(event)

    def on_transfer_event(self, job: TransferJob, event: Any) -> None:
        """
        pydtcpip の進捗イベントを転送状態へ反映し、必要な時だけ通知する。
        状態が変わったとき、または前回通知から PROGRESS_NOTIFY_STEP 以上進んだときに通知する。

        Args:
            job (TransferJob): 転送
            event (Any): pydtcpip の TransferEvent
        """
        kind = event.type
        if kind == 'transfer_started':
            job.state = 'TRANSFERRING'
            job.total = event.total_content_bytes
        elif kind == 'transfer_progressed':
            job.state = 'TRANSFERRING'
            job.bytes = event.written_bytes
        elif kind == 'transfer_received':
            job.state = 'VERIFYING'
        elif kind == 'sink_persisted':
            job.bytes = event.written_bytes
            job.state = 'VERIFYING'
        elif kind == 'move_finalize_requested':
            job.finalize_sent = True
            job.state = 'FINALIZING'
        elif kind in ('move_finalized', 'move_completed'):
            job.state = 'FINALIZING'
        else:
            return
        if job.state != job.notified_state or job.bytes - job.notified_bytes >= PROGRESS_NOTIFY_STEP:
            self.notify(job)

    # ---- 要求の振り分け ---------------------------------------------------

    async def dispatch(self, request_id: int, method: str, params: dict[str, Any]) -> Any:
        """
        メソッドを呼び出す。

        Args:
            request_id (int): 要求 id
            method (str): メソッド名
            params (dict[str, Any]): params

        Returns:
            Any: result (JSON 化可能な値)

        Raises:
            RPCError: 未知のメソッド・検証失敗・処理失敗
        """
        handler = self.handlers.get(method)
        if handler is None:
            raise RPCError('METHOD_NOT_FOUND', 'Unknown method')
        return await handler(request_id, params)

    async def handle(self, request: Any) -> None:
        """
        要求 1 件を処理し、応答を 1 行で返す。例外は応答のエラーへ変換する。

        Args:
            request (Any): JSON として解析済みの要求
        """
        request_id = request.get('id') if isinstance(request, dict) else None
        response_id = request_id if type(request_id) is int else None
        if not isinstance(request, dict) or type(request_id) is not int or not isinstance(request.get('method'), str):
            self.send({'id': response_id, 'error': error_body('INVALID_REQUEST', 'Invalid request')})
            return
        params = request.get('params', {})
        if not isinstance(params, dict):
            self.send({'id': request_id, 'error': error_body('INVALID_REQUEST', 'params must be an object')})
            return
        try:
            result = await self.dispatch(request_id, request['method'], params)
            self.send({'id': request_id, 'result': result})
        except asyncio.CancelledError:
            self.send({'id': request_id, 'error': error_body('CANCELLED', 'Request cancelled')})
        except RPCError as ex:
            self.send({'id': request_id, 'error': error_body(ex.code, ex.message, ex.data)})
        except UnsafeURL:
            self.send({'id': request_id, 'error': error_body(
                'URL_NOT_ALLOWED', 'Device address must be a private or link-local HTTP address')})
        except DLNAError as ex:
            self.send({'id': request_id, 'error': error_body(
                'DLNA_ERROR', 'Device request failed', {'reason': type(ex).__name__})})
        except PyDTCPIPError as ex:
            self.send({'id': request_id, 'error': error_body(
                'DTCP_ERROR', 'DTCP request failed', {'reason': type(ex).__name__})})
        except ValueError:
            self.send({'id': request_id, 'error': error_body('INVALID_PARAMS', 'Invalid parameter or response')})
        except OSError:
            self.send({'id': request_id, 'error': error_body('IO_ERROR', 'File or network operation failed')})
        except Exception:
            LOG.error('RPC request failed (%s)', request['method'], exc_info=True)
            self.send({'id': request_id, 'error': error_body('INTERNAL_ERROR', 'Request failed')})

    # ---- 共通の部品 ----------------------------------------------------------

    async def ensure_client(self) -> SafeDLNAClient:
        """
        DLNA クライアントを必要になった時に作る。

        Returns:
            SafeDLNAClient: クライアント
        """
        if self.dlna is None:
            self.session = make_session()
            self.dlna = SafeDLNAClient(http_session=self.session)
        return self.dlna

    async def server_at(self, location: str) -> MediaServer:
        """
        記述 URL から機器を開く。接続先は私的アドレスに限る。

        Args:
            location (str): 機器記述 URL

        Returns:
            MediaServer: 機器
        """
        await validate_url(location)
        client = await self.ensure_client()
        return await client.get_server(location)

    async def recording_at(self, location: str, object_id: str) -> Recording:
        """
        録画 (video item) を取得する。フォルダを指定したら NOT_A_RECORDING。

        Args:
            location (str): 機器記述 URL
            object_id (str): ContentDirectory の objectId

        Returns:
            Recording: 録画
        """
        server = await self.server_at(location)
        obj = await server.get_metadata(object_id)
        if not isinstance(obj, Recording):
            raise RPCError('NOT_A_RECORDING', 'The object is not a recording')
        return obj

    @staticmethod
    def output_path(params: dict[str, Any]) -> Path:
        """
        params.outputPath を検証する。

        Args:
            params (dict[str, Any]): params

        Returns:
            Path: 保存先
        """
        try:
            return validate_output_path(params.get('outputPath'))
        except ValueError:
            raise RPCError('INVALID_PARAMS', 'outputPath is invalid') from None

    def claim(self, request_id: int, transfer_id: str) -> TransferJob:
        """
        転送を登録する。要求 id と transferId は同時に 1 件だけ有効。

        Args:
            request_id (int): 要求 id
            transfer_id (str): 転送 id

        Returns:
            TransferJob: 登録した転送
        """
        if request_id in self.jobs:
            raise RPCError('DUPLICATE_ID', 'Request ID is already active')
        if transfer_id in self.transfer_ids:
            raise RPCError('DUPLICATE_TRANSFER', 'transferId is already active')
        job = TransferJob(transfer_id=transfer_id)
        self.jobs[request_id] = job
        self.transfer_ids.add(transfer_id)
        return job

    def release(self, request_id: int, job: TransferJob) -> None:
        """
        転送の登録を外す。

        Args:
            request_id (int): 要求 id
            job (TransferJob): 転送
        """
        self.jobs.pop(request_id, None)
        self.transfer_ids.discard(job.transfer_id)

    def fail(self, job: TransferJob, code: str, message: str) -> None:
        """
        転送を失敗として通知する。

        Args:
            job (TransferJob): 転送
            code (str): エラーコード
            message (str): 説明
        """
        job.state = 'FAILED'
        self.notify(job, error={'code': code, 'message': message})

    async def run_transfer(
        self,
        job: TransferJob,
        path: Path,
        credential: DeviceCredentials | None,
        run: Callable[[SafeDTCPClient | None, Callable[[Any], None], Callable[[Any], None]], Awaitable[Any]],
    ) -> dict[str, Any]:
        """
        転送を実行し、完了時は保存済みファイルのパス・サイズ・ハッシュを返す。

        Args:
            job (TransferJob): 転送
            path (Path): 保存先
            credential (DeviceCredentials | None): 認証情報。保護されていない録画の保存だけなら None でよい (その場合 client も None)
            run (Callable): pydtcpip の操作 (client, on_event, on_resume_state) を await する関数

        Returns:
            dict[str, Any]: DlnaMoveResult
        """
        job.task = asyncio.current_task()
        session = make_session(limited=False)
        try:
            client = SafeDTCPClient(credential, http_session=session) if credential is not None else None
            self.notify(job)
            await run(client, partial(self.on_transfer_event, job), partial(save_state, path))
            result = await asyncio.to_thread(file_result, path)
            job.bytes = result['size']
            job.state = 'COMPLETED'
            self.notify(job, path=result['path'], sha256=result['sha256'])
            return {
                'transferId': job.transfer_id,
                'outputPath': result['path'],
                'bytes': result['size'],
                'sha256': result['sha256'],
            }
        except asyncio.CancelledError:
            job.state = 'CANCELLED'
            self.notify(job)
            raise
        except RPCError as ex:
            self.fail(job, ex.code, ex.message)
            raise
        except Exception as ex:
            self.fail(job, 'TRANSFER_FAILED', 'Transfer failed')
            raise RPCError(
                'TRANSFER_FAILED',
                'Transfer failed',
                {'reason': type(ex).__name__, 'finalizeSent': job.finalize_sent},
            ) from None
        finally:
            await session.close()

    # ---- メソッド ---------------------------------------------------------

    async def _ping(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        疎通と版を返す。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): 未使用

        Returns:
            dict[str, Any]: {protocolVersion, pydtcpipVersion}
        """
        return {'protocolVersion': PROTOCOL_VERSION, 'pydtcpipVersion': pydtcpip_version()}

    async def _discover(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        SSDP で機器を探す。interface を指定すると、そのローカル IPv4 から探す。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {timeoutMs, interface, port, includeAnnouncements}

        Returns:
            dict[str, Any]: {devices}
        """
        timeout_ms = p.get_int(params, 'timeoutMs', minimum=100, maximum=60000, default=3000)
        interface = p.get_str(params, 'interface', max_length=64, nullable=True)
        if interface is not None and not is_lan_ipv4(interface):
            raise RPCError('INVALID_PARAMS', 'interface must be a private IPv4 address')
        port = p.get_int(params, 'port', minimum=0, maximum=65535, default=0)
        announcements = p.get_bool(params, 'includeAnnouncements', default=True)
        client = await self.ensure_client()
        servers = await client.discover(
            timeout=timeout_ms / 1000,
            interface=interface,
            port=port,
            include_announcements=announcements,
        )
        return {'devices': [dto.device(server) for server in servers]}

    async def _describe(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        機器記述 URL から機器情報を取る。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {location}

        Returns:
            dict[str, Any]: {device}
        """
        location = p.get_str(params, 'location', max_length=LOCATION_MAX_LENGTH)
        server = await self.server_at(location)
        return {'device': dto.device(server)}

    async def _browse(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        ContentDirectory の子要素を取得する。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {location, objectId, start, count}

        Returns:
            dict[str, Any]: {objects, numberReturned, totalMatches, updateId}
        """
        location = p.get_str(params, 'location', max_length=LOCATION_MAX_LENGTH)
        object_id = p.get_str(params, 'objectId', max_length=LOCATION_MAX_LENGTH)
        start = p.get_int(params, 'start', minimum=0, maximum=COUNTER_MAX, default=0)
        count = p.get_int(params, 'count', minimum=0, maximum=1000, default=0)
        server = await self.server_at(location)
        result = await server.browse(object_id, start=start, count=count)
        return {
            'objects': [dto.object_(obj) for obj in result.objects],
            'numberReturned': result.number_returned,
            'totalMatches': result.total_matches,
            'updateId': result.update_id,
        }

    async def _get_metadata(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        1 件の詳細を取得する。withChapters のときは録画の章も取る。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {location, objectId, withChapters}

        Returns:
            dict[str, Any]: {object, chapters}
        """
        location = p.get_str(params, 'location', max_length=LOCATION_MAX_LENGTH)
        object_id = p.get_str(params, 'objectId', max_length=LOCATION_MAX_LENGTH)
        with_chapters = p.get_bool(params, 'withChapters', default=False)
        server = await self.server_at(location)
        obj = await server.get_metadata(object_id)
        chapters = None
        if with_chapters is True and isinstance(obj, Recording):
            chapters = dto.chapters(await server.get_chapters(obj))
        return {'object': dto.object_(obj), 'chapters': chapters}

    async def _probe(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        録画の resource へ HEAD を送り、認証端点と長さを得る。DTCP 認証情報が必要。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {location, objectId, resourceIndex, timeRange}

        Returns:
            dict[str, Any]: {probe}
        """
        location = p.get_str(params, 'location', max_length=LOCATION_MAX_LENGTH)
        object_id = p.get_str(params, 'objectId', max_length=LOCATION_MAX_LENGTH)
        resource_index = p.get_int(params, 'resourceIndex', minimum=1, maximum=1000, nullable=True)
        time_range = dto.time_range(params.get('timeRange'))
        credential = credentials()
        recording = await self.recording_at(location, object_id)
        try:
            resource = select_resource(recording, for_move=False, resource_index=resource_index)
        except ResourceSelectionError:
            raise RPCError('RESOURCE_UNAVAILABLE', 'The requested resource cannot be used for this operation') from None
        session = make_session(limited=False)
        try:
            info = await SafeDTCPClient(credential, http_session=session).probe(resource, time_range=time_range)
        finally:
            await session.close()
        return {'probe': dto.probe(info)}

    async def _start_move(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        録画を GET Move で保存先ファイルへ移動する。完了まで応答を保留する。
        保存先・部分データ・再開情報が既にあるときは新規の移動として開始しない。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {transferId, location, objectId, resourceIndex, outputPath,
                reconnectWithoutAuthentication, finalizeDelaySec}

        Returns:
            dict[str, Any]: DlnaMoveResult
        """
        transfer_id = p.get_str(params, 'transferId', max_length=ID_MAX_LENGTH)
        location = p.get_str(params, 'location', max_length=LOCATION_MAX_LENGTH)
        object_id = p.get_str(params, 'objectId', max_length=LOCATION_MAX_LENGTH)
        resource_index = p.get_int(params, 'resourceIndex', minimum=1, maximum=1000, nullable=True)
        path = self.output_path(params)
        reconnect = p.get_bool(params, 'reconnectWithoutAuthentication', default=False)
        finalize_delay = p.get_number(params, 'finalizeDelaySec', minimum=0, maximum=60, default=0.0)
        if path.exists() or FileSink(path).pending_path.exists() or resume_state_path(path).exists():
            raise RPCError('OUTPUT_IN_USE', 'The output file or its partial data already exists')
        credential = credentials()
        await validate_url(location)
        job = self.claim(request_id, transfer_id)

        async def run(
            client: SafeDTCPClient,
            on_event: Callable[[Any], None],
            on_state: Callable[[Any], None],
        ) -> Any:
            recording = await self.recording_at(location, object_id)
            try:
                resource = select_resource(recording, for_move=True, resource_index=resource_index)
            except ResourceSelectionError:
                raise RPCError('RESOURCE_UNAVAILABLE', 'No usable original resource for this recording') from None
            return await client.move(
                resource,
                FileSink(path),
                on_resume_state=on_state,
                on_event=on_event,
                reconnect_without_authentication=reconnect,
                finalize_delay=finalize_delay,
            )

        try:
            return await self.run_transfer(job, path, credential, run)
        finally:
            self.release(request_id, job)

    async def _start_save(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        録画機が配信する原本画質のストリームを、保存先ファイルへ保存する (ストリーム保存)。完了まで応答を保留する。

        Move ではないので、機器の録画も残りコピー回数も変わらず、FINALIZE も送らない。
        許可するかの判定 (StreamSavePolicy) は呼び出し側で済んでいる前提だが、ここでも次を確かめて、満たさなければ拒否する。
        - DTCP-IP の録画: 原本画質の版であること (pydtcpip の save_stream の前提。変換版・モバイル版は保存しない)
        - 保護されていない録画: 録画自体も保護されていないこと (保護の有無が食い違うものは保存しない)

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {transferId, location, objectId, resourceIndex, outputPath}

        Returns:
            dict[str, Any]: DlnaMoveResult
        """
        transfer_id = p.get_str(params, 'transferId', max_length=ID_MAX_LENGTH)
        location = p.get_str(params, 'location', max_length=LOCATION_MAX_LENGTH)
        object_id = p.get_str(params, 'objectId', max_length=LOCATION_MAX_LENGTH)
        resource_index = p.get_int(params, 'resourceIndex', minimum=1, maximum=1000, nullable=True)
        path = self.output_path(params)
        if path.exists() or FileSink(path).pending_path.exists() or resume_state_path(path).exists():
            raise RPCError('OUTPUT_IN_USE', 'The output file or its partial data already exists')
        try:
            credential = credentials()
        except RPCError:
            # 保護されていない録画だけを保存するなら、DTCP 認証情報は要らない。保護録画のときは下で拒否する
            credential = None
        await validate_url(location)
        job = self.claim(request_id, transfer_id)

        async def run(
            client: SafeDTCPClient | None,
            on_event: Callable[[Any], None],
            on_state: Callable[[Any], None],
        ) -> Any:
            recording = await self.recording_at(location, object_id)
            resource = self.pick_stream_resource(recording, resource_index)
            if resource.protocol_info.is_dtcp:
                # DTCP-IP の録画: ライブラリのストリーム保存。原本画質の版だけ
                if client is None:
                    raise RPCError('CREDENTIALS_REQUIRED', 'DTCP credentials are required')
                if resource.is_original_quality is not True:
                    raise RPCError('RESOURCE_UNAVAILABLE', 'Only the original-quality stream can be saved')
                return await save_stream(client, resource, path, sidecar=None, on_event=on_event)
            # 保護されていない録画: 録画自体も保護されていないことを確かめてから HTTP で複製する
            if is_protected(recording):
                raise RPCError('RESOURCE_UNAVAILABLE', 'The recording is protected; refusing to copy it over HTTP')
            return await save_plain(location, resource.url, path, on_event)

        try:
            return await self.run_transfer(job, path, credential, run)
        finally:
            self.release(request_id, job)

    @staticmethod
    def pick_stream_resource(recording: Recording, resource_index: int | None) -> Any:
        """
        保存する版を選ぶ。番号の指定があればその版、無ければ原本画質の版 (DTCP-IP を優先し、無ければ保護なしの先頭)。
        ライブラリの select_resource は DTCP-IP の版しか選べないため、保護されていない録画はここで選ぶ。

        Args:
            recording (Recording): 録画
            resource_index (int | None): 1 始まりの版の番号。None は自動

        Returns:
            Resource: 保存する版

        Raises:
            RPCError: 使える版が無い (RESOURCE_UNAVAILABLE)
        """
        resources = recording.resources
        if resource_index is not None:
            if resource_index < 1 or resource_index > len(resources):
                raise RPCError('RESOURCE_UNAVAILABLE', 'The requested resource is not advertised')
            resource = resources[resource_index - 1]
            if resource.variant is not None and resource.variant.is_move_only is True:
                raise RPCError('RESOURCE_UNAVAILABLE', 'The requested resource is available only for Move')
            return resource
        try:
            return select_resource(recording, for_move=False)
        except ResourceSelectionError:
            pass
        for resource in resources:
            if not resource.protocol_info.is_dtcp:
                return resource
        raise RPCError('RESOURCE_UNAVAILABLE', 'No usable original resource for this recording')

    async def _resume_move(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        保存済みの再開情報で最終化だけを再試行する (受信済みデータは再取得しない)。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {transferId, outputPath}

        Returns:
            dict[str, Any]: DlnaMoveResult
        """
        transfer_id = p.get_str(params, 'transferId', max_length=ID_MAX_LENGTH)
        path = self.output_path(params)
        credential = credentials()
        if not resume_state_path(path).exists():
            raise RPCError('NOT_FOUND', 'No resume state exists for this output')
        try:
            state = load_resume_state(path)
        except (OSError, ValueError):
            raise RPCError('RESUME_STATE_INVALID', 'Resume state is unreadable') from None
        if not allowed_ip(state.host) or not 0 < state.port <= 65535:
            raise RPCError('RESUME_STATE_INVALID', 'Resume state has an unsafe endpoint')
        job = self.claim(request_id, transfer_id)
        job.finalize_sent = True

        async def run(
            client: SafeDTCPClient,
            on_event: Callable[[Any], None],
            on_state: Callable[[Any], None],
        ) -> Any:
            sink = None
            if state.state == 'finalizing' or FileSink(path).pending_path.exists():
                sink = FileSink.resume(path)
            return await client.resume_move(state, sink, on_resume_state=on_state, on_event=on_event)

        try:
            return await self.run_transfer(job, path, credential, run)
        finally:
            self.release(request_id, job)

    async def _cancel(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        要求 id の転送を取り消す。FINALIZE を送信済みなら取り消さず、その理由を返す。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {targetId}

        Returns:
            dict[str, Any]: {accepted, reason}
        """
        target = p.get_int(params, 'targetId', minimum=0, maximum=COUNTER_MAX)
        job = self.jobs.get(target)
        if job is None or job.task is None or job.task.done():
            return {'accepted': False, 'reason': 'NOT_FOUND'}
        if job.finalize_sent:
            return {'accepted': False, 'reason': 'FINALIZE_SENT'}
        job.task.cancel()
        return {'accepted': True, 'reason': None}

    async def _start_receive(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        ダビング受信 (録画機からの POST Move 受け口) を開始する。利用者の明示的な操作からだけ呼ぶこと。
        待受は指定された LAN アドレスだけに bind し、SSDP 広告も同じアドレスから出す。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {receiveId, interface, port, name, allowedSources, outputDir}

        Returns:
            dict[str, Any]: {receiveId, baseUrl}
        """
        if self.receive is not None:
            raise RPCError('ALREADY_RUNNING', 'Receiver already running')
        receive_id = p.get_str(params, 'receiveId', max_length=ID_MAX_LENGTH)
        interface = p.get_str(params, 'interface', max_length=64)
        if not is_lan_ipv4(interface):
            raise RPCError('INVALID_PARAMS', 'interface must be a private IPv4 address')
        port = p.get_int(params, 'port', minimum=0, maximum=65535, default=DEFAULT_RECEIVE_PORT)
        name = p.get_str(params, 'name', max_length=128)
        sources = p.get_str_list(params, 'allowedSources')
        if not sources or any(not allowed_ip(source) for source in sources):
            raise RPCError('INVALID_PARAMS', 'allowedSources must contain private addresses')
        try:
            output_dir = validate_output_dir(params.get('outputDir'))
        except ValueError:
            raise RPCError('INVALID_PARAMS', 'outputDir is invalid') from None
        credential = credentials()

        session = ReceiveSession(receive_id=receive_id, output_dir=output_dir, job=TransferJob(transfer_id=receive_id))
        self.receive = session
        receiver = DubbingReceiver(
            credential,
            partial(self._receive_sink, session),
            interface=interface,
            allowed_sources=frozenset(sources),
            port=port,
            name=name,
            on_resume_state=partial(self._receive_resume_state, session),
            on_event=partial(self._receive_event, session),
        )
        session.receiver = receiver
        try:
            await receiver.start()
        except OSError:
            self.receive = None
            raise RPCError('LISTEN_FAILED', 'Could not listen on the interface') from None
        except BaseException:
            self.receive = None
            raise
        LOG.info('Dubbing receiver started on %s:%s; allowed sources: %s', interface, receiver.port, ', '.join(sources))
        return {'receiveId': receive_id, 'baseUrl': receiver.base_url}

    async def _stop_receive(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        ダビング受信を止める。受信 id が一致しなければ何もしない。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {receiveId}

        Returns:
            dict[str, Any]: {stopped}
        """
        receive_id = p.get_str(params, 'receiveId', max_length=ID_MAX_LENGTH)
        session = self.receive
        if session is None or session.receive_id != receive_id:
            return {'stopped': False}
        try:
            if session.receiver is not None:
                await stop_receiver(session.receiver)
        finally:
            self.receive = None
        LOG.info('Dubbing receiver stopped')
        return {'stopped': True}

    # ---- ダビング受信のコールバック ---------------------------------------

    def _receive_sink(self, session: ReceiveSession, recording: Recording) -> FileSink:
        """
        受信する録画の保存先を決める。受信は 1 受信器につき 1 件まで。

        Args:
            session (ReceiveSession): 受信
            recording (Recording): 録画機が送ってきた録画

        Returns:
            FileSink: 保存先

        Raises:
            ValueError: 2 件目の録画
        """
        if session.active_path is not None or session.receiver is None:
            raise ValueError('Only one received recording per receiver is supported')
        path = recording_output_path(session.output_dir, session.receiver.udn, recording)
        session.active_path = path
        session.job.state = 'PREPARING'
        self.notify(session.job)
        return FileSink(path)

    def _receive_resume_state(self, session: ReceiveSession, recording: Recording, state: Any) -> None:
        """
        受信の再開情報を保存する。

        Args:
            session (ReceiveSession): 受信
            recording (Recording): 録画
            state (Any): 再開情報 (None なら削除)
        """
        if session.active_path is not None:
            save_state(session.active_path, state)

    async def _receive_event(self, session: ReceiveSession, event: Any) -> None:
        """
        受信の進捗を通知へ変換する。完了時はファイルのハッシュを計算して通知する。

        Args:
            session (ReceiveSession): 受信
            event (Any): pydtcpip の TransferEvent
        """
        job = session.job
        if event.type == 'move_completed' and session.active_path is not None:
            result = await asyncio.to_thread(file_result, session.active_path)
            job.bytes = result['size']
            job.state = 'COMPLETED'
            self.notify(job, path=result['path'], sha256=result['sha256'])
            return
        if event.type == 'move_cancelled':
            job.state = 'CANCELLED'
            self.notify(job)
            return
        if event.type == 'move_finalize_rejected':
            self.fail(job, 'FINALIZE_REJECTED', 'The recorder rejected finalization')
            return
        if event.type == 'move_resume_required':
            self.fail(job, 'RESUME_REQUIRED', 'Finalization was interrupted; resume the transfer')
            return
        self.on_transfer_event(job, event)

    async def _start_playback(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        DTCP-IP の録画を復号し、Service の 127.0.0.1 の受け口へ送り始める。
        録画は GET のストリームで読むだけで、コピー回数を消費しない (Move / FINALIZE / COMPLETE は呼ばない)。
        受け口へ接続してトークンを送れたら応答する。以後の終了は playback 通知で知らせる。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {playbackId, location, objectId, resourceIndex, feedPort, feedToken, timeRange}
                timeRange ({startMs, endMs}、null 可) は機器が時間シークを広告する resource だけに指定できる

        Returns:
            dict[str, Any]: {playbackId}
        """
        playback_id = p.get_str(params, 'playbackId', max_length=ID_MAX_LENGTH)
        location = p.get_str(params, 'location', max_length=LOCATION_MAX_LENGTH)
        object_id = p.get_str(params, 'objectId', max_length=LOCATION_MAX_LENGTH)
        resource_index = p.get_int(params, 'resourceIndex', minimum=1, maximum=1000)
        feed_port = p.get_int(params, 'feedPort', minimum=1, maximum=65535)
        feed_token = p.get_str(params, 'feedToken', max_length=64)
        time_range = dto.time_range(params.get('timeRange'))
        # get_int は欠落を None で返すため、必須項目は明示的に確かめる
        if resource_index is None or feed_port is None or feed_token is None:
            raise RPCError('INVALID_PARAMS', 'a required playback parameter is missing')
        if PLAYBACK_TOKEN_PATTERN.fullmatch(feed_token) is None:
            raise RPCError('INVALID_PARAMS', 'feedToken is invalid')
        if playback_id in self.playbacks:
            raise RPCError('DUPLICATE_TRANSFER', 'playbackId is already active')
        credential = credentials()
        await validate_url(location)
        recording = await self.recording_at(location, object_id)
        try:
            resource = select_resource(recording, for_move=False, resource_index=resource_index)
        except ResourceSelectionError:
            raise RPCError('RESOURCE_UNAVAILABLE', 'The requested resource cannot be streamed') from None
        # 時間シークは機器が広告した resource だけ。HTTP の Range とは別の仕組みなので、広告が無ければ拒否する
        if time_range is not None and dto.supports_time_seek(resource) is False:
            raise RPCError('RESOURCE_UNAVAILABLE', 'The requested resource does not support time seek')
        # 受け口は loopback だけ。接続先は params の port のみで、ホストは固定する
        try:
            _reader, writer = await asyncio.wait_for(
                asyncio.open_connection('127.0.0.1', feed_port), timeout=PLAYBACK_CONNECT_TIMEOUT
            )
        except (OSError, TimeoutError):
            raise RPCError('IO_ERROR', 'Could not connect to the playback feed') from None
        try:
            writer.write(feed_token.encode('ascii'))
            await writer.drain()
        except OSError:
            writer.close()
            raise RPCError('IO_ERROR', 'Could not connect to the playback feed') from None
        if playback_id in self.playbacks:
            writer.close()
            raise RPCError('DUPLICATE_TRANSFER', 'playbackId is already active')
        task = asyncio.create_task(self._run_playback(playback_id, resource, credential, writer, time_range))
        self.playbacks[playback_id] = task
        # 開始直後に取り消されても後始末 (finally) が走るよう、本体の try へ入るまで一度譲る
        await asyncio.sleep(0)
        return {'playbackId': playback_id}

    async def _run_playback(
        self,
        playback_id: str,
        resource: Any,
        credential: DeviceCredentials,
        writer: Any,
        time_range: TimeRange | None = None,
    ) -> None:
        """
        DTCP-IP の復号を受け口へ流し、終わりを playback 通知で知らせる。
        通知とログには値 (URL・鍵・トークン) を含めない。

        Args:
            playback_id (str): 再生 ID
            resource (Any): 選択済みの resource
            credential (DeviceCredentials): 認証情報
            writer (Any): 受け口への接続
            time_range (TimeRange | None): 再生する時間範囲。None なら先頭から全体
        """
        total = 0
        state = 'COMPLETED'
        error: dict[str, Any] | None = None
        session = make_session(limited=False)

        async def on_data(chunk: bytes) -> None:
            nonlocal total
            writer.write(chunk)
            # 受け口が読まないあいだは受信を止める (メモリに溜めない)
            await writer.drain()
            total += len(chunk)

        try:
            await SafeDTCPClient(credential, http_session=session).stream(resource, on_data, time_range=time_range)
        except asyncio.CancelledError:
            state = 'CANCELLED'
            raise
        except DLNAError as ex:
            state, error = 'FAILED', {'code': 'DLNA_ERROR', 'message': 'Device request failed'}
            LOG.warning('DTCP playback failed at the device (%s)', type(ex).__name__)
        except PyDTCPIPError as ex:
            state, error = 'FAILED', {'code': 'DTCP_ERROR', 'message': 'DTCP request failed'}
            LOG.warning('DTCP playback failed (%s)', type(ex).__name__)
        except OSError:
            state, error = 'FAILED', {'code': 'IO_ERROR', 'message': 'File or network operation failed'}
        except Exception as ex:
            state, error = 'FAILED', {'code': 'INTERNAL_ERROR', 'message': 'Request failed'}
            # 例外の文言には機器 URL が含まれうるため、型名だけを残す
            LOG.error('DTCP playback failed unexpectedly (%s)', type(ex).__name__)
        finally:
            self.playbacks.pop(playback_id, None)
            notice: dict[str, Any] = {'event': 'playback', 'playbackId': playback_id, 'state': state, 'bytes': total}
            if error is not None:
                notice['error'] = error
            self.send(notice)
            await session.close()
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass

    async def _stop_playback(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        DTCP-IP の再生を取り消す。取消は非同期に効き、終わりは playback 通知で知らせる。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {playbackId}

        Returns:
            dict[str, Any]: {stopped}
        """
        playback_id = p.get_str(params, 'playbackId', max_length=ID_MAX_LENGTH)
        task = self.playbacks.get(playback_id)
        if task is None or task.done():
            return {'stopped': False}
        task.cancel()
        return {'stopped': True}

    # ---- DTCP-IP 送出 (Source) --------------------------------------------

    async def _start_dtcp_source(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        DTCP-IP Source (AKE 受付と暗号化 HTTP 配信) を開始する。認証情報は環境変数から読み、値は応答にもログにも出さない。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {interface, akePort, httpPort}

        Returns:
            dict[str, Any]: {akePort, httpPort, protocolInfo}
        """
        if self.dtcp_source is not None:
            raise RPCError('ALREADY_RUNNING', 'DTCP-IP source already running')
        interface = p.get_str(params, 'interface', max_length=64)
        if not is_lan_ipv4(interface):
            raise RPCError('INVALID_PARAMS', 'interface must be a private IPv4 address')
        ake_port = p.get_int(params, 'akePort', minimum=0, maximum=65535, default=0)
        http_port = p.get_int(params, 'httpPort', minimum=0, maximum=65535, default=0)
        try:
            credential = load_source_credentials()
        except SourceCredentialsError:
            raise RPCError('NOT_CONFIGURED', 'DTCP-IP source credentials are not configured') from None
        live_port = p.get_int(params, 'liveUpstreamPort', minimum=0, maximum=65535, default=0)

        def resolve(content_id: str) -> Path | LiveSource | MediaSource | None:
            registered = self.dtcp_contents.get(content_id)
            if registered is not None or live_port == 0:
                return registered
            # ライブは登録なしで解決する (EPGStation が再起動しても、テレビが覚えている一覧のままで再生できるように)
            # live-<番号> は素の TS (188 バイト)、livet-<番号> はタイムスタンプ付き (192 バイト、.m2ts)
            if re.fullmatch(r'[0-9]{1,20}', content_id):
                # 録画 (TS) も同様。EPGStation が 192 バイトに変えて返す /media/{id}.m2ts を読みに行く
                return MediaSource(f'http://{interface}:{live_port}/media/{content_id}.m2ts')
            found = re.fullmatch(r'live(t?)-([0-9]{1,20})', content_id)
            if found is None:
                return None
            return LiveSource(f'http://{interface}:{live_port}/live/{found.group(2)}.{"m2ts" if found.group(1) else "ts"}')

        state_file = None
        raw_state = p.get_str(params, 'stateFile', max_length=1024, nullable=True)
        if raw_state is not None:
            state_file = Path(raw_state)
            if not state_file.is_absolute() or '..' in state_file.parts or not state_file.parent.is_dir():
                raise RPCError('INVALID_PARAMS', 'stateFile must be an absolute path in an existing directory')

        server = DtcpSourceServer(credential, resolve=resolve, advertise_host=interface, state_file=state_file)
        try:
            await server.start(interface, ake_port=ake_port, http_port=http_port)
        except OSError:
            raise RPCError('LISTEN_FAILED', 'Could not listen on the interface') from None
        self.dtcp_source = server
        self.dtcp_host = interface
        LOG.info('DTCP-IP source started on %s (AKE %s, HTTP %s)', interface, server.ake_port, server.http_port)
        return {'akePort': server.ake_port, 'httpPort': server.http_port, 'protocolInfo': server.protocol_info()}

    async def _register_dtcp_content(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        配信するファイルをまとめて登録する (同じ contentId は上書き)。登録は DTCP-IP Source 開始中だけ受け付ける。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {items: [{contentId, path}]} (最大 1000 件)

        Returns:
            dict[str, Any]: {registered}
        """
        server = self.dtcp_source
        if server is None:
            raise RPCError('NOT_RUNNING', 'DTCP-IP source is not running')
        items = params.get('items')
        if not isinstance(items, list) or len(items) > 1000:
            raise RPCError('INVALID_PARAMS', 'items must be a list of at most 1000 entries')
        parsed: dict[str, Path | LiveSource | MediaSource] = {}
        for item in items:
            if not isinstance(item, dict):
                raise RPCError('INVALID_PARAMS', 'items entry is invalid')
            content_id = p.get_str(item, 'contentId', max_length=ID_MAX_LENGTH)
            if not re.fullmatch(r'[A-Za-z0-9_-]+', content_id):
                raise RPCError('INVALID_PARAMS', 'contentId is invalid')
            live_url = p.get_str(item, 'liveUrl', max_length=512, nullable=True)
            if live_url is not None:
                # ライブは EPGStation 自身の DLNA 配信 (この機器の LAN アドレスかループバック) だけから読む
                found = re.fullmatch(r'http://([0-9.]+):\d{1,5}/live/[0-9]{1,20}\.(?:ts|m2ts)', live_url)
                if found is None or found.group(1) not in (self.dtcp_host, '127.0.0.1'):
                    raise RPCError('INVALID_PARAMS', 'liveUrl is invalid')
                parsed[content_id] = LiveSource(live_url)
                continue
            media_url = p.get_str(item, 'mediaUrl', max_length=512, nullable=True)
            if media_url is not None:
                # 録画の 192 バイト変換は EPGStation 自身の DLNA 配信 (この機器の LAN アドレスかループバック) だけから読む
                found = re.fullmatch(r'http://([0-9.]+):\d{1,5}/media/[0-9]{1,20}\.m2ts', media_url)
                if found is None or found.group(1) not in (self.dtcp_host, '127.0.0.1'):
                    raise RPCError('INVALID_PARAMS', 'mediaUrl is invalid')
                parsed[content_id] = MediaSource(media_url)
                continue
            path = Path(p.get_str(item, 'path', max_length=4096))
            if not path.is_absolute() or '..' in path.parts:
                raise RPCError('INVALID_PARAMS', 'path must be absolute')
            parsed[content_id] = path
        if len(self.dtcp_contents) + len(parsed) > 200000:
            self.dtcp_contents.clear()  # 上限を超えたら登録をやり直させる (EPGStation が Browse のたびに登録する)
        self.dtcp_contents.update(parsed)
        return {'registered': len(parsed)}

    async def _stop_dtcp_source(self, request_id: int, params: dict[str, Any]) -> dict[str, Any]:
        """
        DTCP-IP Source を止め、登録を空にする。

        Args:
            request_id (int): 要求 id
            params (dict[str, Any]): {}

        Returns:
            dict[str, Any]: {stopped}
        """
        server = self.dtcp_source
        if server is None:
            return {'stopped': False}
        self.dtcp_source = None
        self.dtcp_contents.clear()
        self.dtcp_host = ''
        await server.stop()
        LOG.info('DTCP-IP source stopped')
        return {'stopped': True}

    # ---- 終了処理 ---------------------------------------------------------

    async def close(self) -> None:
        """
        終了時に受信を止め、転送を取り消せる間は取り消し、HTTP セッションを閉じる。
        FINALIZE 送信済みの転送は完了を待つ (取り消すと録画の状態が不定になるため)。
        """
        if self.receive is not None:
            await self._stop_receive(0, {'receiveId': self.receive.receive_id})
        await self._stop_dtcp_source(0, {})
        for job in list(self.jobs.values()):
            if job.task is not None and not job.finalize_sent:
                job.task.cancel()
        playback_tasks = list(self.playbacks.values())
        for task in playback_tasks:
            task.cancel()
        if playback_tasks:
            await asyncio.gather(*playback_tasks, return_exceptions=True)
        if self.tasks:
            await asyncio.gather(*self.tasks, return_exceptions=True)
        if self.session is not None:
            await self.session.close()


async def run_server() -> None:
    """stdin の 1 行 1 要求を読み続け、要求ごとのタスクで処理する。stdin が閉じたら終了する。"""
    server = RPCServer()
    try:
        while True:
            line = await asyncio.to_thread(sys.stdin.buffer.readline)
            if not line:
                break
            if not line.strip():
                continue
            try:
                request = json.loads(line.decode('utf-8'))
            except (ValueError, UnicodeDecodeError):
                server.send({'id': None, 'error': error_body('PARSE_ERROR', 'Invalid JSON')})
                continue
            task = asyncio.create_task(server.handle(request))
            server.tasks.add(task)
            task.add_done_callback(server.tasks.discard)
    finally:
        await server.close()


def main() -> None:
    """ログを標準エラーへ向けてから RPC サーバを起動する。"""
    configure_logging()
    asyncio.run(run_server())
