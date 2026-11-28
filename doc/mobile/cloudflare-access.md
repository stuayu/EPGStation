# Cloudflare Access の設定 (モバイルアプリ)

EPGStation を Cloudflare Access で保護しているとき、モバイルアプリから接続するための設定手順です。

- 状態: Service Token とブラウザログインは **Android・iOS で実装済み** (どちらも Cloudflare 実環境での検証は未実施)。Managed OAuth は**予定**です。
- 進捗の正は [progress.md](progress.md)、アプリ側の操作は [user-guide.md](user-guide.md) を参照してください。
- 設定画面の名前や手順は Cloudflare 側の更新で変わることがあります。以下の手順は公式ドキュメントを基にした案です。設定時には必ず公式ドキュメントと照合してください。
  - Service Token: https://developers.cloudflare.com/cloudflare-one/identity/service-tokens/
  - 認証 (エージェント / Managed OAuth): https://developers.cloudflare.com/cloudflare-one/access-controls/authenticate-agents/

## 1. 方式の一覧と状態

| 方式 | アプリでの動き | 状態 |
| --- | --- | --- |
| Service Token | 上流へ `CF-Access-Client-Id` / `CF-Access-Client-Secret` ヘッダーを付与 | 実装済み。Cloudflare 実環境での確認は未実施 |
| Basic 認証 (Access より前段のリバースプロキシ向け) | 上流へ `Authorization: Basic` を付与 | 実装済み (Android・iOS とも。実環境での確認は未実施) |
| ブラウザログイン (`CF_Authorization` Cookie を認証専用の画面で取得) | 認証専用の WebView でログインし、取得した Cookie を上流への要求に付与 | 実装済み (Android・iOS)。Cloudflare 実環境での確認は未実施。3 章 |
| Managed OAuth (Authorization Code + PKCE) | 未実装 | 予定。下記 4 章 |
| Binding Cookie (`CF_Binding`) | 未実装 | 予定 |

ゲートウェイは、上流の応答が Cloudflare Access のログイン画面 (`*.cloudflareaccess.com` への転送) だった場合、その HTML を WebView へ渡さず 401 (`{"gatewayError":"authRequired"}`) を返します。アプリはこの応答を受けて認証画面を開き、ログインが済むと Cookie を取り込んで Web UI を読み直します。

## 2. Service Token を使う手順

### 2.1 Service Token を作る

1. Cloudflare Zero Trust のダッシュボードを開き、**Access > Service Auth > Service Tokens** で **Create Service Token** を押す。
2. 名前と有効期間を決めて作成する。
3. 表示された **Client ID** と **Client Secret** を控える。Client Secret は作成直後の画面でしか表示されない場合があるため、控え忘れたら作り直す。

### 2.2 EPGStation の Access アプリケーションに許可ポリシーを追加する

1. **Access > Applications** で、EPGStation の公開ホスト名を保護しているアプリケーションを開く。
2. **Policies** に新しいポリシーを追加し、**Action を Service Auth** にする。
3. Include (または同等の条件) で、2.1 で作った **Service Token** を選ぶ。

既存のブラウザ用ポリシー (Allow) と併存させられます。Service Token からのアクセスは Service Auth のポリシーで通り、ブラウザからのアクセスは従来どおりログインを求められます。

### 2.3 サーバの疎通を確認する (案)

アプリに登録する前に、端末以外 (PC など) から次の形で確認します。Secret はコマンドの履歴に残さないよう環境変数で渡してください。

```sh
export CF_ID='<Client ID>'
export CF_SECRET='<Client Secret>'
curl -i \
  -H "CF-Access-Client-Id: ${CF_ID}" \
  -H "CF-Access-Client-Secret: ${CF_SECRET}" \
  'https://<公開ホスト名>/api/version'
```

- ヘッダーを付けると `200` が返り、ヘッダーなしでは Cloudflare のログイン画面へ転送されること (または 403) を確認します。
- 確認後は環境変数を消し、`unset CF_ID CF_SECRET` としてください。

### 2.4 アプリに登録する

1. 接続設定の **外部 URL** に `https://<公開ホスト名>` を入れる。
2. **CF Access Client ID** と **CF Access Client Secret** を両方入れる (片方だけでは保存できない)。
3. 保存して接続する。

アプリは Service Token を端末内に暗号化して保存し、上流へのリクエストにだけ付与します。Web UI (WebView) 側から送られた同名のヘッダーは、ゲートウェイが上流へ転送する前に取り除きます。

### 2.5 EPGStation 側のログインとの関係

EPGStation 自体の認証機能 (`auth.enabled`) を有効にしている場合、Service Token は Cloudflare の手前の通行証にすぎません。EPGStation のログイン画面は別途必要です。この組み合わせの実機確認は未実施です。

## 3. ブラウザログイン (実装済み、実環境は未確認)

認証専用の画面で Access のログインページを開き、`CF_Authorization` Cookie を取得してアプリ内に保存する方式です。取得した Cookie は上流への要求に付与します (Android は `CloudflareLoginActivity`、iOS は `CloudflareAccessLogin.swift`)。

- 接続が認証切れで弾かれると、アプリが自動で認証画面を開きます。手動で開く入口は接続先の編集画面にもあります。
- ログイン完了後は Cookie を取り込み、Web UI を読み直します。
- 注意: 認証画面は埋め込みの WebView で開きます。Google を ID プロバイダーにしている構成では、Google が埋め込み WebView でのログインを拒否する可能性があり、その場合は Managed OAuth (4 章、予定) が必要になります。この組み合わせは未確認です。

## 4. Managed OAuth は予定

Managed OAuth は Cloudflare Access の機能で、アプリ側は RFC 9728 の discovery、RFC 7591 の動的クライアント登録、PKCE (S256) を使う想定です。現状の公式ドキュメントには、返されるトークンが JWT か opaque (不透明) かの記述が食い違っている箇所があります。**実装前に実環境で返るトークンの形式を確認する必要があります。** 実装と検証は予定です。

## 5. 動画配信を Cloudflare 経由で行う場合の注意

- **利用規約**: Cloudflare の利用規約 (契約プランや適用されるサービス別の規約を含む) には、動画などの大容量の非 HTML コンテンツの配信に関する制限が定められている場合があります。Cloudflare 経由でライブや録画の映像を流すことが規約に適合するかは、**利用者自身が規約原文を確認して判断してください**。本書は法的な助言ではありません。
- **帯域と遅延**: Cloudflare を経由した映像の帯域・遅延・タイムアウトの影響は未測定です。ライブ映像の安定性は実環境で確認してください。
- **バックグラウンド再生**: 映像を止めて音声 (128kbps) だけを流すと、Cloudflare 経由の通信量は大きく減ります (利用者ガイドの 6 章)。映像の通信量を抑えたい場合の参考にしてください。

## 6. 代替案

Cloudflare を経由させたくない場合、次のいずれかを使います。いずれもアプリとの組み合わせは未検証です。

- **LAN 直結**: 自宅の Wi-Fi にいるときは、LAN URL (`http://192.168.x.x:8888` など) を入れておく。LAN に届けばアプリは LAN を使います (利用者ガイド 5 章)。
- **VPN**: 自宅ネットワークへ VPN (WireGuard など) で入り、LAN URL で接続する。
- **WARP / 社内向けネットワーク接続**: Cloudflare の WARP クライアントを使う構成もありますが、どの経路が規約上どう扱われるかは個別に確認してください。

## 7. 取り扱い上の注意

- Client Secret はスクリーンショット、チャット、Issue、ログに貼らない。
- 端末を手放したり紛失したりした場合は、Cloudflare 側で該当の Service Token を失効させる。
- 不要になった Service Token と Access ポリシーは削除する。
- Android のゲートウェイは、例外が起きたときも例外の種類だけを記録し、メッセージや認証ヘッダーの値は出さない実装です。
