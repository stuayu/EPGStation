# EPGStation DLNA sidecar

Python 3.13 以上が必要です。仮想環境を作成し、インストールして起動します。

```sh
python3.13 -m venv dlna-sidecar/.venv
dlna-sidecar/.venv/bin/pip install -c dlna-sidecar/constraints.txt -e 'dlna-sidecar[test]'
dlna-sidecar/.venv/bin/python -m epgstation_dlna_sidecar
```

Windows では `py -3.13 -m venv dlna-sidecar\.venv` の後、`dlna-sidecar\.venv\Scripts\python.exe -m pip install -c dlna-sidecar\constraints.txt -e "dlna-sidecar[test]"` と `dlna-sidecar\.venv\Scripts\python.exe -m epgstation_dlna_sidecar` を使います。依存の版は `constraints.txt` で固定しており (CI と同じ)、`-c` を付けないと新しい版が入って CI や配布先と食い違います。Operator はこの Python の絶対パスを指定して子プロセスとして起動します。`py -3.13` が無い環境では Python 3.13 の `python.exe` を直接指定してください (3.12 以前では依存の pydtcpip が入りません)。

依存の `pydtcpip` は本家の配布元から取得できないため、非公式ミラー [tototaku-k/pydtcpip_mirror](https://github.com/tototaku-k/pydtcpip_mirror) をコミット SHA で固定して取得します。インストールする機器には git が必要です。採用時に、パッケージ内の Python ソースが動作実績のある 1.0.3 と一致することを確認しています。

標準入出力は JSON Lines RPC 専用です。仕様は [PROTOCOL.md](PROTOCOL.md) を参照してください (型の正は `src/model/dlna/sidecar/DlnaSidecarProtocol.ts`)。ログは標準エラーへ出力します。DTCP 認証情報は環境変数 `PYDTCPIP_CERTIFICATE` と `PYDTCPIP_PRIVATE_KEY` から渡します (16 進文字列)。機器の検索・閲覧には不要です。

## DTCP-IP 送出 (Source)

EPGStation 自身の DLNA MediaServer が、テレビ・レコーダー (REGZA など) へ保護付きで配信するときにも、この sidecar を使います (`dlnaMediaServer.dtcpSource.enabled: true`。設定は [conf-manual.md](../doc/conf-manual.md#dlnamediaserver))。機器ごとの証明書と秘密鍵は、**EPGStation を動かすプロセスの環境変数** `DTCP_SOURCE_CERTIFICATE` / `DTCP_SOURCE_PRIVATE_KEY` (16 進) に設定します。設定ファイル・ログ・リポジトリには置かないでください。同じ鍵を複数台で使うと REGZA の認証が壊れます。

- ライブは Node が渡す TS を、録画は `registerDtcpContent` の `mediaUrl` (EPGStation 自身の `/media/{id}.m2ts`、この機器の LAN アドレスかループバックだけ) を Range 付きで読みに行き、PCP にして返します。
- AKE の待受ソケットは、listen の前に `IP_TTL=3` を設定します (`dtcp_source/server.py` の `AKE_TTL`)。DTCP-IP の近接性の要件であり、設定化・自動測定・引き上げはできません。ルーターを 3 段以上越える機器へは届きません (ブリッジ / AP モードや同一セグメントへの接続で解決してください)。

## Docker とネットワーク

Docker 内で SSDP 検索や広告を使うには、マルチキャストを LAN に通すホストネットワークが必要です。ブリッジネットワークでは機器が見つかりません。ダビング受信 (`startReceive`) は利用者が明示的に開始したときだけ、指定された LAN アドレスで待ち受けます。Docker Desktop や Windows のネットワーク構成では、ホストネットワークの可否と LAN からの到達性を別途確認してください。

## 終了時の挙動

- stdin が閉じると、受信を止め、FINALIZE 送信前の転送を取り消して終了します。FINALIZE 送信後の転送は完了を待ちます。
- `taskkill /F` や SIGKILL では後始末が走りません。待受ソケットは OS が閉じ、SSDP の広告は機器側のキャッシュ期限で消えます。受信途中のデータは `.<名前>.part`、再開情報は `<名前>.pydtcpip-resume.json` として残るため、`resumeMove` で最終化できます。
- 強制終了で残った `.part` は手で確認・削除してください。`startMove` は同じ出力先に `.part` があると `OUTPUT_IN_USE` で開始を拒否します。`startReceive` はそのような事前確認をせず、保存先が既にあると受信が失敗します。

## 開発

```sh
dlna-sidecar/.venv/bin/pytest dlna-sidecar/tests -q
```

テストは実機の録画機・DTCP 認証情報を使いません。移動 (コピー消費) は偽の DTCP クライアントで代替しています。実機の AKE・移動・受信は未検証で、指示役が実機で確認します。
