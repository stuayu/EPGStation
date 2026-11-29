"""ログ設定。ログは標準エラーへ UTF-8 で出し、標準出力は RPC 専用に保つ。"""

import io
import logging
import os
import sys
from typing import BinaryIO

from .clients import CERTIFICATE_ENV, PRIVATE_KEY_ENV


class SecretFormatter(logging.Formatter):
    """環境変数の DTCP 認証情報の値を、整形後の全文 (例外の追跡情報を含む) から伏せる。"""

    def format(self, record: logging.LogRecord) -> str:
        """
        ログ行を整形し、認証情報の値を [redacted] へ置き換える。

        Args:
            record (logging.LogRecord): ログレコード

        Returns:
            str: 伏せ字つきのログ行
        """
        message = super().format(record)
        for name in (CERTIFICATE_ENV, PRIVATE_KEY_ENV):
            secret = os.environ.get(name)
            if secret:
                message = message.replace(secret, '[redacted]')
        return message


def configure_logging(stream: BinaryIO | None = None) -> logging.Handler:
    """
    標準エラー (または指定のバイナリストリーム) へ出すロガーを設定する。

    Args:
        stream (BinaryIO | None): 出力先。None なら標準エラー

    Returns:
        logging.Handler: 追加したハンドラ
    """
    target = stream if stream is not None else sys.stderr.buffer
    text = io.TextIOWrapper(target, encoding='utf-8', errors='backslashreplace', line_buffering=True, write_through=True)
    handler = logging.StreamHandler(text)
    handler.setFormatter(SecretFormatter('%(asctime)s %(levelname)s %(name)s: %(message)s'))
    logging.basicConfig(handlers=[handler], level=logging.INFO, force=True)
    return handler
