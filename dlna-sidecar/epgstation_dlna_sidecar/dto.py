"""pydtcpip のモデルを TypeScript 側の型 (DlnaSidecarProtocol.ts) の形へ変換する。

キーは camelCase、欠落は null、「不明」と「0」は ProtectionValue の known で区別する。
"""

import re
from typing import Any

from pydtcpip.dlna.client import MediaServer
from pydtcpip.models import ChapterList, Container, MediaInfo, ProtectionValue, Recording, Resource, TimeRange
from pydtcpip.operations import is_broadcast, is_protected

from .protocol import RPCError

_DURATION = re.compile(r'(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?')
_DTCP_CONTENT_TYPE = 'application/x-dtcp1'


def duration_ms(text: str | None) -> int | None:
    """
    DIDL-Lite の時間表記 (H:MM:SS または H:MM:SS.fff) をミリ秒へ変換する。

    Args:
        text (str | None): 時間表記

    Returns:
        int | None: ミリ秒。解析できなければ None
    """
    if not text:
        return None
    match = _DURATION.fullmatch(text.strip())
    if match is None:
        return None
    hours, minutes, seconds, fraction = match.groups()
    millis = int((fraction or '0').ljust(3, '0'))
    return (int(hours) * 3600 + int(minutes) * 60 + int(seconds)) * 1000 + millis


def protection_value(value: ProtectionValue[int]) -> dict[str, Any]:
    """
    残りコピー回数 (ProtectionValue[int]) を {copyCount, known, source} にする。

    Args:
        value (ProtectionValue[int]): pydtcpip の値

    Returns:
        dict[str, Any]: copyCount は不明なら null、known が false なら source は空文字列
    """
    known = value.status == 'known' and type(value.value) is int
    return {
        'copyCount': value.value if known is True else None,
        'known': known,
        'source': value.source if known is True else '',
    }


def flag(value: ProtectionValue[bool]) -> bool:
    """
    真偽の保護情報を bool にする (旧フィールド互換)。supported と確認できたときだけ true。

    Args:
        value (ProtectionValue[bool]): pydtcpip の値

    Returns:
        bool: 値が True と確認できたときだけ true (未確認・非対応は false)
    """
    return support_status(value) == 'supported'


def support_status(value: ProtectionValue[bool]) -> str:
    """
    機能の対応状況 (Move など) を supported / unsupported / unknown の三値にする。

    pydtcpip は「省略は非対応を意味しない」と明記しているため、省略・未観測は unknown とし、
    unsupported と断定しない。unsupported は機器が否定したとき (known で False) と、
    形式を解釈できなかったとき (status が unsupported) に限る。

    Args:
        value (ProtectionValue[bool]): pydtcpip の値

    Returns:
        str: 'supported' | 'unsupported' | 'unknown'
    """
    if value.status == 'known' and type(value.value) is bool:
        return 'supported' if value.value is True else 'unsupported'
    if value.status == 'unsupported':
        return 'unsupported'

    return 'unknown'


def support_value(value: ProtectionValue[bool]) -> dict[str, Any]:
    """
    機能の対応状況を {status, source} にする。unknown のときは source を null にする (取得元が無いため)。

    Args:
        value (ProtectionValue[bool]): pydtcpip の値

    Returns:
        dict[str, Any]: status は三値のいずれか。source は取得元 (不明なら null)
    """
    status = support_status(value)

    return {'status': status, 'source': None if status == 'unknown' else value.source}


def time_range(value: Any) -> TimeRange | None:
    """
    params の timeRange ({startMs, endMs}) を pydtcpip の TimeRange にする。

    Args:
        value (Any): params の値 (null 可)

    Returns:
        TimeRange | None: 範囲。null なら None

    Raises:
        RPCError: 形式または範囲が不正
    """
    if value is None:
        return None
    if not isinstance(value, dict) or type(value.get('startMs')) is not int:
        raise RPCError('INVALID_PARAMS', 'timeRange is invalid')
    end = value.get('endMs')
    if end is not None and type(end) is not int:
        raise RPCError('INVALID_PARAMS', 'timeRange is invalid')
    # 終了が開始以前の範囲は空で、機器へ送る意味がない
    if end is not None and end <= value['startMs']:
        raise RPCError('INVALID_PARAMS', 'timeRange is invalid')
    try:
        return TimeRange(start_ms=value['startMs'], end_ms=end)
    except ValueError:
        raise RPCError('INVALID_PARAMS', 'timeRange is invalid') from None


def device(server: MediaServer) -> dict[str, Any]:
    """
    DlnaDevice の形にする。

    Args:
        server (MediaServer): 機器

    Returns:
        dict[str, Any]: 機器情報
    """
    description = server.description
    return {
        'location': description.location,
        'udn': description.udn,
        'friendlyName': description.friendly_name,
        'manufacturer': description.manufacturer or None,
        'modelName': description.model_name or None,
        'modelNumber': description.model_number or None,
        'profile': {'name': server.profile.name, 'unverified': bool(server.profile.is_unverified)},
    }


def supports_time_seek(res: Resource) -> bool:
    """
    resource の DLNA.ORG_OP から時間シーク対応を読む。機器が広告しなければ False。

    Args:
        res (Resource): リソース

    Returns:
        bool: 時間シーク (先頭桁) を広告しているか
    """
    value = res.protocol_info.parameters.get('DLNA.ORG_OP', '')
    return len(value) >= 1 and value[0] == '1'


def resource(index: int, res: Resource) -> dict[str, Any]:
    """
    DlnaResource の形にする。index は 1 始まり (pydtcpip の resource 番号と同じ)。

    Args:
        index (int): 録画内の 1 始まりの番号
        res (Resource): リソース

    Returns:
        dict[str, Any]: リソース情報 (url は機器の値をそのまま渡す。ログへ出さないこと)
    """
    return {
        'index': index,
        'url': res.url,
        'protocolInfo': res.protocol_info.raw,
        'isDtcp': res.protocol_info.is_dtcp,
        'isOriginal': res.is_original_quality,
        # 変換かどうか不明な resource は None のまま残す (false と読み替えない)
        'isConverted': res.is_converted,
        # 移動専用 (Move のみ可) の版か。variant が無い (機器が版を示さない) ときは None
        'isMoveOnly': res.variant.is_move_only if res.variant is not None else None,
        'variantKind': res.variant.kind if res.variant is not None else None,
        # DLNA.ORG_OP の先頭桁 (時間シーク) が 1 のときだけ対応とみなす。HTTP の Byte Range とは別物
        'supportsTimeSeek': supports_time_seek(res),
        'qualityLabel': res.quality_label or None,
        'durationMs': duration_ms(res.duration),
        'resolution': res.resolution,
        'videoCodec': res.video_codec,
        'bitrate': res.bitrate,
        'sizeBytes': res.size,
        'cleartextSizeBytes': res.cleartext_size,
    }


def item(recording: Recording) -> dict[str, Any]:
    """
    DlnaItem (録画) の形にする。

    Args:
        recording (Recording): 録画

    Returns:
        dict[str, Any]: 録画情報
    """
    protection = recording.protection
    return {
        'kind': 'item',
        'objectId': recording.id,
        'referenceId': recording.reference_id,
        'title': recording.title,
        'upnpClass': recording.upnp_class,
        'date': recording.date,
        'durationMs': duration_ms(recording.duration),
        'writeStatus': recording.write_status,
        'isBroadcast': is_broadcast(recording),
        'isProtected': is_protected(recording),
        'resources': [resource(index, res) for index, res in enumerate(recording.resources, start=1)],
        'remainingCopies': protection_value(protection.remaining_copy_count),
        # 旧フィールド (supported のときだけ true。意味は変えない)
        'isMoveSupported': flag(protection.is_move_supported),
        'isTransactionMoveSupported': flag(protection.is_transaction_move_supported),
        # 三値の対応状況。unknown は「機器が広告しなかった」で、非対応とは区別する
        'moveSupport': support_value(protection.is_move_supported),
        'transactionMoveSupport': support_value(protection.is_transaction_move_supported),
        # シリーズ判定・放送局の特定に使う DIDL-Lite の番組情報 (機器が返さなければ null)
        'channelName': recording.channel_name,
        'channelNumber': recording.channel_number,
        'description': recording.description,
        'longDescription': recording.long_description,
        'scheduledStartTime': recording.scheduled_start_time,
        'scheduledEndTime': recording.scheduled_end_time,
        'genres': list(recording.genres),
    }


def container(folder: Container) -> dict[str, Any]:
    """
    DlnaContainer の形にする。

    Args:
        folder (Container): フォルダ

    Returns:
        dict[str, Any]: フォルダ情報
    """
    return {
        'kind': 'container',
        'objectId': folder.id,
        'parentId': folder.parent_id or None,
        'title': folder.title,
        'childCount': folder.child_count,
    }


def object_(value: Container | Recording) -> dict[str, Any]:
    """
    ContentDirectory の 1 件 (フォルダまたは録画) を変換する。

    Args:
        value (Container | Recording): 項目

    Returns:
        dict[str, Any]: DlnaObject
    """
    if isinstance(value, Recording):
        return item(value)
    return container(value)


def chapters(value: ChapterList) -> dict[str, Any]:
    """
    DlnaChapterList の形にする。取得できなかった場合は known: false で chapters は空。

    Args:
        value (ChapterList): 章の取得結果

    Returns:
        dict[str, Any]: 章の一覧
    """
    known = value.status == 'known'
    points = [
        {'positionMs': point.position_ms, 'isEstimated': point.is_estimated is True}
        for point in value.chapters
        if known is True and point.position_ms is not None
    ]
    return {'known': known, 'chapters': points}


def probe(info: MediaInfo) -> dict[str, Any]:
    """
    DlnaProbeResult の形にする。

    Args:
        info (MediaInfo): HEAD 応答から得た情報

    Returns:
        dict[str, Any]: 認証端点と長さ
    """
    media_type = info.content_type.split(';', 1)[0].strip().lower()
    return {
        'host': info.host,
        'port': info.port,
        'contentLength': info.content_length,
        'isDtcp': media_type == _DTCP_CONTENT_TYPE,
    }
