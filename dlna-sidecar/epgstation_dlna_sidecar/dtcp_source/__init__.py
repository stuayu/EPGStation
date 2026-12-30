"""DTCP-IP Source (送出側) の実装。

仕様の出典 (DTLA 公開の Informational Version):
- DTCP Volume 1 Rev 1.71 (2015-02-04) / Volume 1 Supplement E (IP へのマッピング) Rev 1.4.3 (2022-10-27)

ライセンスが必要な値 (機器証明書・秘密鍵・DTLA 公開鍵・鍵導出の定数) はこのパッケージに含めない。
- 機器証明書と秘密鍵は `credentials` が環境変数から受け取る。
- DTLA の公開鍵、鍵導出の定数、曲線は依存の pydtcpip が持つ値を使う (コピーしない)。
"""
