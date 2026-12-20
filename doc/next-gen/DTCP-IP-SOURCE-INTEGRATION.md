# DTCP-IP 送出に向けたアプリケーション境界（許諾前の検証）

ここで実装したのは、EPGStation 内部の一覧・セッション管理の土台と、管理画面で非秘密の認証プロファイル参照を選ぶ機能である。実際の DTCP-IP 機器認証、暗号処理、鍵の管理、テレビへの広告、保護送出は含まれない。通常 DLNA と既存の受信設定は変更しない。

## GUI の操作

「サーバー設定 → DLNA / DTCP-IP → DTCP-IP 保護送出」に、機器認証用と保護送出用の二つの選択欄がある。それぞれ送出専用の信頼済み登録一覧に表示される「共用」または「個別」の参照を選べる。鍵・証明書などを入力する欄はなく、既存の受信用登録を自動でコピー・移行する処理もない。参照候補の追加はこの画面ではできない。

- 設定機能を有効にしたうえで、EPGStation の管理者としてログインしている場合だけ参照を閲覧・変更できる。サーバー側でも認証無効・匿名・一般ユーザーを拒否する。既存の認証設定を変更しない。
- 保存されるのは二つの参照の選択だけ。専用 GET / PUT は未知の参照、追加フィールド、用途不一致、同一参照のモード不一致を拒否する。保存済みの参照が選択肢から消えた場合、その参照は表示しない。未選択で保存すると解除できる。
- 参照は選択可能なだけで、送出の許諾ではない。正式な登録元と送出を担う実装は、現在の配布コードに接続していない。実環境の候補は空で、送出は常に無効。設定の保存から送出を有効化する経路はない。

## セッション管理の条件

- `core/` は EPGStation、Node API、HTTP、ファイル、環境変数に依存しない。EPGStation 側は数値の録画 ID を変換する。実行時の対象製品と機器インスタンスの識別子はサーバー側の信頼済み配線から渡すもので、GUI は設定できない。
- 将来接続する提供元が、用途、参照、対象製品・機器、期限と共用または個別の割当を用途ごとに確認する。両方に同じ参照を選んでも両方の許諾が必要。異なる用途への転用は禁止。
- 実行中は録画 ID とタイトルだけを最大100件返し、開始時に対象と許諾を再確認する。未接続、許諾未確認、不適格、期限切れの場合は表示・開始を拒否。開始結果が不明の場合は再試行せず、停止は提供元の完了確認が取れるまで枠を保持する。通常 DLNA に切り替えて配信する経路はない。

## 実機送出に進む前の条件

1. [DTLAの公式仕様案内](https://www.dtcp.com/specifications.aspx)と[ライセンス文書](https://www.dtcp.com/agreements)に沿って、開発・評価対象と許諾範囲を確認する。
2. 送出機器の認証と保護を扱う許諾済みの提供元を用意し、対象と権限を確認する。このアプリ層で認証情報の実値を取り込むことはない。
3. 許諾された機器・素材で、正規受信、未接続・許可不足時の拒否、停止の完了を検証する。[REGZA 50M550L](https://www.regza.com/tv/lineup/m550l/spec) の通常メディアプレーヤーとレグザリンク・シェアの受信は別々に扱う。

今回は隔離環境のみ。合成の参照データを使い、実機・本番機能は変更していない。

## 追補: DTCP-IP 保護配信 (Source) の接続 (2026-12-20)

上の「セッション管理」の枠 (`protected/`) とは別に、テレビが録画を取りに来る経路 (EPGStation を DLNA MediaServer として DTCP-IP 配信) を実装して接続した。

- **sidecar (Python)**: `dlna-sidecar/epgstation_dlna_sidecar/dtcp_source/` が AKE 受付と PCP 暗号化 HTTP 配信を行う。RPC は `startDtcpSource` / `registerDtcpContent` / `stopDtcpSource` (protocolVersion 1 への追加)。pydtcpip (Sink 専用) は依存として使い、認証局の公開鍵や定数だけを借りる。
- **Service (Node)**: `DlnaDtcpSourceModel` が Service プロセスで専用の sidecar を立てる。ContentDirectory は録画ごとに通常の `res` の後ろへ暗号化 `res` (`application/x-dtcp1;DTCP1HOST=..;DTCP1PORT=..;CONTENTFORMAT=video/mpeg`) を足し、Browse の最後に配信対象を sidecar へ登録する。GetProtocolInfo の Source にも同じ protocolInfo を足す。
- **有効化**: `config.yml` の `dlnaMediaServer.dtcpSource` に `enabled: true` と `interface` (宅内 IPv4) を書く。認証情報 (証明書 88 byte / 秘密鍵 20 byte の 16 進) は設定ファイルへ書かず、EPGStation プロセスの環境変数 `DTCP_SOURCE_CERTIFICATE` / `DTCP_SOURCE_PRIVATE_KEY` で渡す。未設定・不正・起動失敗のときは暗号化 `res` を一切広告せず、通常の DLNA 配信だけが続く (`NOT_CONFIGURED`)。
- **固定値**: 暗号化は E-EMI = Copy-one-generation (B0)、PCP-UR は既定の簡易値。コピー制御の動的な切替、SRM の永続化、Move、リモートアクセス、ライブの暗号化配信は未対応。
- **未検証**: 実機 (REGZA) と許諾済み認証情報での AKE・再生は未確認。鍵導出の定数などは pydtcpip の実装に依存しており、許諾済み仕様との突き合わせが必要。
