"""RPC の params 検証。型と範囲だけを見て、値そのものは例外メッセージへ出さない。"""

from typing import Any

from .protocol import RPCError


def _invalid(key: str) -> RPCError:
    """
    不正な項目を示す INVALID_PARAMS を作る (値は含めない)。

    Args:
        key (str): 項目名

    Returns:
        RPCError: INVALID_PARAMS
    """
    return RPCError('INVALID_PARAMS', f'{key} is missing or invalid')


def get_str(params: dict[str, Any], key: str, *, max_length: int = 4096, nullable: bool = False) -> str | None:
    """
    文字列の項目を取り出す。

    Args:
        params (dict[str, Any]): params
        key (str): 項目名
        max_length (int): 最大長
        nullable (bool): null を許すか

    Returns:
        str | None: 値。nullable のとき欠落・null は None
    """
    value = params.get(key)
    if value is None and nullable is True:
        return None
    if not isinstance(value, str) or value == '' or len(value) > max_length or '\x00' in value:
        raise _invalid(key)
    return value


def get_int(
    params: dict[str, Any],
    key: str,
    *,
    minimum: int,
    maximum: int,
    default: int | None = None,
    nullable: bool = False,
) -> int | None:
    """
    整数の項目を取り出す (bool は整数として扱わない)。

    Args:
        params (dict[str, Any]): params
        key (str): 項目名
        minimum (int): 最小値
        maximum (int): 最大値
        default (int | None): 欠落時の既定値
        nullable (bool): null を許すか

    Returns:
        int | None: 値
    """
    if key not in params:
        return default
    value = params[key]
    if value is None and nullable is True:
        return None
    if type(value) is not int or value < minimum or value > maximum:
        raise _invalid(key)
    return value


def get_number(params: dict[str, Any], key: str, *, minimum: float, maximum: float, default: float) -> float:
    """
    数値 (整数または小数) の項目を取り出す。

    Args:
        params (dict[str, Any]): params
        key (str): 項目名
        minimum (float): 最小値
        maximum (float): 最大値
        default (float): 欠落時の既定値

    Returns:
        float: 値
    """
    if key not in params:
        return default
    value = params[key]
    if type(value) not in (int, float) or not minimum <= value <= maximum:
        raise _invalid(key)
    return float(value)


def get_bool(params: dict[str, Any], key: str, *, default: bool) -> bool:
    """
    真偽値の項目を取り出す。

    Args:
        params (dict[str, Any]): params
        key (str): 項目名
        default (bool): 欠落時の既定値

    Returns:
        bool: 値
    """
    if key not in params:
        return default
    value = params[key]
    if type(value) is not bool:
        raise _invalid(key)
    return value


def get_str_list(params: dict[str, Any], key: str, *, max_items: int = 64) -> list[str]:
    """
    文字列の配列を取り出す。

    Args:
        params (dict[str, Any]): params
        key (str): 項目名
        max_items (int): 最大件数

    Returns:
        list[str]: 値
    """
    value = params.get(key)
    if not isinstance(value, list) or len(value) > max_items or any(not isinstance(item, str) for item in value):
        raise _invalid(key)
    return list(value)
