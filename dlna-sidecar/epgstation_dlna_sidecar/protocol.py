"""JSON Lines RPC の定数・エラー型・行の符号化。

TypeScript 側の型は /Users/ayumu/prog/EPGStation/src/model/dlna/sidecar/DlnaSidecarProtocol.ts が正。
詳細は dlna-sidecar/PROTOCOL.md を参照する。
"""

import json
from typing import Any

PROTOCOL_VERSION = 1

# 転送の進捗通知で、この量以上の書き込み増分があったときだけ bytes 単独の通知を出す (状態変化時は常に出す)
PROGRESS_NOTIFY_STEP = 8 * 1024 * 1024


class RPCError(Exception):
    """RPC 応答のエラーとして返す例外。code は大文字の機械可読コード、message は秘密を含まない説明。"""

    def __init__(self, code: str, message: str, data: dict[str, Any] | None = None) -> None:
        """
        Args:
            code (str): エラーコード
            message (str): 利用者・ログ向けの説明 (認証情報・鍵・パスの値を含めない)
            data (dict | None): 詳細。値は文字列・数値・真偽・null のみ
        """
        super().__init__(message)
        self.code = code
        self.message = message
        self.data = data


def error_body(code: str, message: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
    """
    エラー応答の本体を作る。

    Args:
        code (str): エラーコード
        message (str): 説明
        data (dict | None): 詳細

    Returns:
        dict[str, Any]: {code, message} に data を足した辞書
    """
    body: dict[str, Any] = {'code': code, 'message': message}
    if data is not None:
        body['data'] = data
    return body


def encode_line(value: dict[str, Any]) -> bytes:
    """
    1 行 1 JSON の UTF-8 バイト列 (末尾 LF) を作る。

    Args:
        value (dict[str, Any]): 送信する辞書

    Returns:
        bytes: 改行で終わる UTF-8 の 1 行
    """
    return (json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')
