"""ログは標準エラーへ UTF-8 で出し、DTCP 認証情報の値は整形の段階で伏せる。"""

import io
import logging
import sys

from epgstation_dlna_sidecar.logs import SecretFormatter, configure_logging


def test_secret_formatter_redacts_credential_values_in_message_and_traceback(monkeypatch):
    monkeypatch.setenv('PYDTCPIP_CERTIFICATE', 'SECRET-CERT-123')
    monkeypatch.setenv('PYDTCPIP_PRIVATE_KEY', 'SECRET-KEY-456')
    formatter = SecretFormatter('%(levelname)s %(message)s')
    try:
        raise ValueError('failed with SECRET-KEY-456')
    except ValueError:
        record = logging.LogRecord('t', logging.ERROR, __file__, 1, 'cert=%s', ('SECRET-CERT-123',),
                                   exc_info=sys.exc_info())
    text = formatter.format(record)
    assert 'SECRET-CERT-123' not in text
    assert 'SECRET-KEY-456' not in text
    assert '[redacted]' in text


def test_configure_logging_writes_utf8_to_given_stream():
    buffer = io.BytesIO()
    handler = configure_logging(buffer)
    try:
        logging.getLogger('epgstation_dlna_sidecar.test').info('受信 %s', 'テスト')
        handler.flush()
    finally:
        logging.getLogger().removeHandler(handler)
    assert '受信 テスト'.encode('utf-8') in buffer.getvalue()
