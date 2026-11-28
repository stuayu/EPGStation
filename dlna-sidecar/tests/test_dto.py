"""pydtcpip のモデルを TypeScript 側の型の形へ変換する。「不明」と「0」を取り違えないことを確認する。"""

import pytest
from pydtcpip.models import ChapterList, ProtectionValue

from epgstation_dlna_sidecar import dto
from epgstation_dlna_sidecar.protocol import RPCError
from support import make_recording, make_resource


@pytest.mark.parametrize('text,expected', [
    ('0:30:00', 1800000),
    ('1:02:03.456', 3723456),
    ('0:00:01.5', 1500),
    ('', None),
    (None, None),
    ('bad', None),
])
def test_duration_is_converted_to_milliseconds(text, expected):
    assert dto.duration_ms(text) == expected


def test_zero_copy_count_is_known_and_omitted_count_is_unknown():
    zero = dto.protection_value(ProtectionValue[int](status='known', value=0, source='metadata'))
    omitted = dto.protection_value(ProtectionValue[int](status='omitted', value=None, source='metadata'))
    assert zero == {'copyCount': 0, 'known': True, 'source': 'metadata'}
    assert omitted == {'copyCount': None, 'known': False, 'source': ''}


def test_item_reports_resources_one_based_and_copy_count():
    recording = make_recording(copy_count=9, resources=(make_resource(converted='0'), make_resource(converted='1')))
    item = dto.item(recording)
    assert item['kind'] == 'item'
    assert item['objectId'] == 'rec1'
    assert item['remainingCopies'] == {'copyCount': 9, 'known': True, 'source': 'metadata'}
    assert item['isMoveSupported'] is True
    assert item['isTransactionMoveSupported'] is False
    assert [res['index'] for res in item['resources']] == [1, 2]
    assert item['resources'][0]['isDtcp'] is True
    assert item['resources'][0]['isOriginal'] is True
    assert item['resources'][1]['isConverted'] is True
    assert item['resources'][0]['durationMs'] == 1800000
    assert item['resources'][0]['sizeBytes'] == 1000
    assert item['resources'][0]['cleartextSizeBytes'] is None
    assert item['resources'][0]['resolution'] == '1920x1080'


def test_item_with_omitted_copy_count_reports_null():
    item = dto.item(make_recording(copy_count=None))
    assert item['remainingCopies'] == {'copyCount': None, 'known': False, 'source': ''}


def test_chapters_unknown_status_returns_empty_list():
    value = ChapterList(status='omitted')
    assert dto.chapters(value) == {'known': False, 'chapters': []}


def test_known_chapters_keep_estimated_flag_and_drop_missing_positions():
    from pydtcpip.models import Chapter

    value = ChapterList(status='known', chapters=(Chapter(position_ms=0), Chapter(position_ms=None),
                                                  Chapter(position_ms=5000, is_estimated=True)))
    assert dto.chapters(value) == {
        'known': True,
        'chapters': [{'positionMs': 0, 'isEstimated': False}, {'positionMs': 5000, 'isEstimated': True}],
    }


def test_time_range_accepts_null_and_rejects_bad_values():
    assert dto.time_range(None) is None
    assert dto.time_range({'startMs': 1000, 'endMs': None}).start_ms == 1000
    with pytest.raises(RPCError) as info:
        dto.time_range({'startMs': 5000, 'endMs': 1000})
    assert info.value.code == 'INVALID_PARAMS'
    with pytest.raises(RPCError):
        dto.time_range({'startMs': '1000'})


def test_probe_detects_dtcp_content_type_ignoring_parameters():
    from pydtcpip.models import MediaInfo

    info = MediaInfo(url='http://192.168.10.3/x', host='192.168.10.3', port=8000,
                     content_type='application/x-dtcp1; charset=binary', content_format=None,
                     content_features=None, content_length=1234, time_range=None, headers={})
    assert dto.probe(info) == {'host': '192.168.10.3', 'port': 8000, 'contentLength': 1234, 'isDtcp': True}
