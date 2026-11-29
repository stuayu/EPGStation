export default interface IDtcpCredentialProvider {
    /**
     * 有効な DTCP-IP 認証情報を sidecar 起動用の環境変数の組として返す。
     * 有効なプロファイルが無ければ null。返す値は秘密情報なので、ログや例外文言へ出してはならない
     * @return Promise<Record<string, string> | null> { PYDTCPIP_CERTIFICATE, PYDTCPIP_PRIVATE_KEY } (16 進文字列)
     */
    getActiveCredentialsEnv(): Promise<Record<string, string> | null>;
}
