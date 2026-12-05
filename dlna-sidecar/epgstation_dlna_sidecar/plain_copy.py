"""保護されていない録画を、HTTP で保存先ファイルへ複製する (DTCP-IP は使わない)。"""

import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable
from urllib.parse import urlsplit

from pydtcpip.sinks import FileSink

from .protocol import RPCError
from .security import make_session, validate_url

# 1 回に読む量。進捗の通知はこの単位で起きる
CHUNK_SIZE = 1024 * 1024


def same_host(location: str, resource_url: str) -> bool:
    """
    配信 URL の接続先が、機器の記述 URL と同じホストか。機器が示した URL でも、別のホストへ誘導されたものは複製しない。

    Args:
        location (str): 機器の記述 URL
        resource_url (str): 録画の配信 URL

    Returns:
        bool: 同じホストなら True
    """
    try:
        return urlsplit(location).hostname == urlsplit(resource_url).hostname
    except ValueError:
        return False


async def save_plain(location: str, resource_url: str, output: Path, on_event: Callable[[Any], None]) -> int:
    """
    保護されていない録画を、HTTP で保存先へ保存する。

    機器の配信 URL (LAN の私的アドレスで、機器と同じホスト) からだけ取得し、全体を受け取れたことを確かめる。
    途中で失敗・取消したときは、保存途中のデータを破棄する。

    Args:
        location (str): 機器の記述 URL
        resource_url (str): 録画の配信 URL
        output (Path): 保存先
        on_event (Callable): 進捗の通知 (pydtcpip のイベントと同じ形)

    Returns:
        int: 保存したバイト数

    Raises:
        RPCError: 取得できない・全体を受け取れない
    """
    await validate_url(resource_url)
    if not same_host(location, resource_url):
        raise RPCError('RESOURCE_UNAVAILABLE', 'The resource URL does not belong to the device')
    sink = FileSink(output)
    written = 0
    session = make_session(limited=False)
    try:
        async with session.get(resource_url, allow_redirects=False) as response:
            if response.status != 200:
                raise RPCError('RESOURCE_UNAVAILABLE', 'The device did not serve the recording')
            total = response.content_length
            on_event(SimpleNamespace(type='transfer_started', total_content_bytes=total))
            async for chunk in response.content.iter_chunked(CHUNK_SIZE):
                await sink.write(chunk)
                written += len(chunk)
                on_event(SimpleNamespace(type='transfer_progressed', written_bytes=written))
            # 長さが分かるときは、全体を受け取れたことを確かめる (途中で切れたものを完成扱いにしない)
            if written == 0 or (total is not None and written != total):
                raise RPCError('TRANSFER_FAILED', 'The recording was not received completely')
        await sink.persist()
        on_event(SimpleNamespace(type='sink_persisted', written_bytes=written))
    except BaseException:
        await sink.discard()
        raise
    finally:
        await session.close()
    # 公開を始めたら、取消されても結果を待つ
    commit = asyncio.create_task(sink.commit())
    try:
        await asyncio.shield(commit)
    except asyncio.CancelledError:
        await commit
    return written
