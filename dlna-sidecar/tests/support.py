"""テスト用の偽機器と模型。pydtcpip の実モデル (Recording / Resource など) を使い、機器だけを偽にする。

録画の移動 (コピー消費) は実機で行わない。DTCP の通信は各テストが差し替える。
"""

from types import SimpleNamespace

from pydtcpip.dlna.client import BrowseResult
from pydtcpip.models import (
    Chapter,
    ChapterList,
    Container,
    ProtectionValue,
    ProtocolInfo,
    Recording,
    RecordingProtection,
    Resource,
)

FAKE_LOCATION = 'http://192.168.10.3/device.xml'


def make_resource(url: str = 'http://192.168.10.3/rec1/original.ts', *, converted: str = '0',
                  duration: str = '0:30:00', size: str = '1000') -> Resource:
    """
    DTCP-IP の録画 resource を作る (原本画質の既定値)。

    Args:
        url (str): 配信 URL
        converted (str): DLNA.ORG_CI の値 (0 = 原本)
        duration (str): 長さ
        size (str): サイズ

    Returns:
        Resource: resource
    """
    return Resource(
        url=url,
        protocol_info=ProtocolInfo(
            raw='http-get:*:application/x-dtcp1:DLNA.ORG_PN=MPEG_TS_HD;DLNA.ORG_CI=' + converted,
            protocol='http-get',
            network='*',
            content_type='application/x-dtcp1',
            parameters={'DLNA.ORG_CI': converted},
            content_type_parameters={},
        ),
        attributes={'duration': duration, 'resolution': '1920x1080', 'size': size},
        raw_xml='<res/>',
    )


def make_recording(*, recording_id: str = 'rec1', title: str = '番組', copy_count: int | None = 0,
                   resources: tuple[Resource, ...] | None = None) -> Recording:
    """
    録画 (video item) を作る。copy_count が None のときは残数を省略した状態にする。

    Args:
        recording_id (str): objectId
        title (str): 番組名
        copy_count (int | None): 残りコピー回数 (最後の Move を除く)
        resources (tuple[Resource, ...] | None): resource 一覧

    Returns:
        Recording: 録画
    """
    count = (
        ProtectionValue[int](status='known', value=copy_count, source='metadata')
        if copy_count is not None
        else ProtectionValue[int](status='omitted', value=None, source='metadata')
    )
    unknown = ProtectionValue[bool](status='omitted', value=None, source='metadata')
    return Recording(
        id=recording_id,
        parent_id='0',
        title=title,
        upnp_class='object.item.videoItem',
        description=None,
        long_description=None,
        channel_name=None,
        genres=(),
        date='2026-11-28',
        duration='0:30:00',
        resources=resources if resources is not None else (make_resource(),),
        raw_xml='<item/>',
        protection=RecordingProtection(
            remaining_copy_count=count,
            is_move_supported=ProtectionValue[bool](status='known', value=True, source='metadata'),
            is_transaction_move_supported=unknown,
        ),
    )


def make_container(folder_id: str = 'sub') -> Container:
    """
    フォルダ (container) を作る。

    Args:
        folder_id (str): objectId

    Returns:
        Container: フォルダ
    """
    return Container(id=folder_id, parent_id='0', title='番組', upnp_class='object.container', child_count=2,
                     raw_xml='<container/>')


class FakeServer:
    """MediaServer の代わり。browse / get_metadata / get_chapters だけを持つ。"""

    def __init__(self, *, recording: Recording | None = None, chapters: ChapterList | None = None) -> None:
        """
        Args:
            recording (Recording | None): get_metadata が返す録画
            chapters (ChapterList | None): get_chapters が返す章
        """
        self.description = SimpleNamespace(
            location=FAKE_LOCATION,
            udn='uuid:fake-recorder',
            friendly_name='Fake Recorder',
            manufacturer='Fake',
            model_name='FR-1',
            model_number=None,
        )
        self.profile = SimpleNamespace(name='generic', is_unverified=True)
        self.recording = recording if recording is not None else make_recording()
        self.chapters = chapters if chapters is not None else ChapterList(
            status='known', chapters=(Chapter(position_ms=0), Chapter(position_ms=60000, is_estimated=True)))

    async def browse(self, object_id, *, start, count):
        """
        1 件の録画を含む子一覧を返す。

        Args:
            object_id (str): objectId
            start (int): 開始位置
            count (int): 件数

        Returns:
            BrowseResult: 結果
        """
        return BrowseResult(objects=(make_container('sub'), self.recording), number_returned=2,
                            total_matches=2, update_id=7, raw_didl='<DIDL-Lite/>')

    async def get_metadata(self, object_id):
        """
        objectId の 1 件を返す。

        Args:
            object_id (str): objectId

        Returns:
            Recording | Container: 項目
        """
        if object_id == 'sub':
            return make_container('sub')
        return self.recording

    async def get_chapters(self, recording):
        """
        章を返す。

        Args:
            recording (Recording): 録画

        Returns:
            ChapterList: 章
        """
        return self.chapters
