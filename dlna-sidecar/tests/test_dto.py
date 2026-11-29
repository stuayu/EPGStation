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


def _with_flags(move, transaction):
    """機器の COM_FLAGS 由来の Move 判定だけを差し替えた録画を作る。"""
    recording = make_recording()
    protection = recording.protection.model_copy(
        update={'is_move_supported': move, 'is_transaction_move_supported': transaction})
    return recording.model_copy(update={'protection': protection})


def _value(status, value=None):
    return ProtectionValue[bool](status=status, value=value, source='protocol_info')


@pytest.mark.parametrize('status,value,expected', [
    ('known', True, 'supported'),
    ('known', False, 'unsupported'),
    ('unsupported', None, 'unsupported'),
    ('omitted', None, 'unknown'),
    ('not_observed', None, 'unknown'),
])
def test_support_status_keeps_omitted_apart_from_unsupported(status, value, expected):
    assert dto.support_status(_value(status, value)) == expected


def test_support_value_has_null_source_only_when_unknown():
    assert dto.support_value(_value('known', True)) == {'status': 'supported', 'source': 'protocol_info'}
    assert dto.support_value(_value('known', False)) == {'status': 'unsupported', 'source': 'protocol_info'}
    assert dto.support_value(_value('omitted')) == {'status': 'unknown', 'source': None}


def test_item_reports_move_support_tri_state_and_keeps_legacy_booleans():
    supported = dto.item(_with_flags(_value('known', True), _value('known', True)))
    assert supported['moveSupport'] == {'status': 'supported', 'source': 'protocol_info'}
    assert supported['transactionMoveSupport'] == {'status': 'supported', 'source': 'protocol_info'}
    assert supported['isMoveSupported'] is True
    assert supported['isTransactionMoveSupported'] is True

    omitted = dto.item(_with_flags(_value('omitted'), _value('omitted')))
    assert omitted['moveSupport'] == {'status': 'unknown', 'source': None}
    assert omitted['transactionMoveSupport'] == {'status': 'unknown', 'source': None}
    # 旧フィールドは従来どおり supported のときだけ true (省略を unsupported に読み替えない)
    assert omitted['isMoveSupported'] is False
    assert omitted['isTransactionMoveSupported'] is False

    refused = dto.item(_with_flags(_value('known', False), _value('unsupported')))
    assert refused['moveSupport'] == {'status': 'unsupported', 'source': 'protocol_info'}
    assert refused['transactionMoveSupport'] == {'status': 'unsupported', 'source': 'protocol_info'}


def test_resource_reports_move_only_and_variant_kind_from_pydtcpip_variant():
    from pydtcpip.models import ResourceVariant

    base = make_resource()
    assert dto.resource(1, base)['isMoveOnly'] is None
    assert dto.resource(1, base)['variantKind'] is None

    move_only = base.model_copy(update={'variant': ResourceVariant(kind='main', is_move_only=True)})
    assert dto.resource(2, move_only)['isMoveOnly'] is True
    assert dto.resource(2, move_only)['variantKind'] == 'main'

    mobile = base.model_copy(update={'variant': ResourceVariant(kind='mobile', is_move_only=False)})
    assert dto.resource(1, mobile)['isMoveOnly'] is False
    assert dto.resource(1, mobile)['variantKind'] == 'mobile'


def test_resource_keeps_unknown_conversion_as_none_and_resource_index_one_based():
    from pydtcpip.models import ProtocolInfo

    base = make_resource()
    unknown = base.model_copy(update={'protocol_info': ProtocolInfo(
        raw='http-get:*:application/x-dtcp1:DLNA.ORG_PN=MPEG_TS_HD',
        protocol='http-get', network='*', content_type='application/x-dtcp1',
        parameters={}, content_type_parameters={})})
    assert unknown.is_converted is None
    assert dto.resource(1, unknown)['isConverted'] is None
    assert dto.resource(1, base)['isConverted'] is False

    recording = make_recording(resources=(make_resource(converted='0'), make_resource(converted='1')))
    assert [res['index'] for res in dto.item(recording)['resources']] == [1, 2]


def test_resource_reports_time_seek_only_when_org_op_first_digit_is_one():
    from pydtcpip.models import ProtocolInfo

    from support import make_resource

    def with_org_op(value):
        base = make_resource()
        parameters = {'DLNA.ORG_CI': '0'}
        if value is not None:
            parameters['DLNA.ORG_OP'] = value
        info = ProtocolInfo(raw='', protocol='http-get', network='*', content_type='application/x-dtcp1',
                            parameters=parameters, content_type_parameters={})
        return base.model_copy(update={'protocol_info': info})

    assert dto.resource(1, with_org_op('10'))['supportsTimeSeek'] is True
    assert dto.resource(1, with_org_op('11'))['supportsTimeSeek'] is True
    # 2 桁目 (Byte Range) だけでは時間シークとみなさない
    assert dto.resource(1, with_org_op('01'))['supportsTimeSeek'] is False
    assert dto.resource(1, with_org_op('00'))['supportsTimeSeek'] is False
    # 広告が無い・空のときは対応とみなさない
    assert dto.resource(1, with_org_op(None))['supportsTimeSeek'] is False
    assert dto.resource(1, with_org_op(''))['supportsTimeSeek'] is False
