/** 接続テストの結果。成功 / 認証失敗 / 通信失敗 と、理由の種類だけを返す (値・応答本文は含めない) */
export type ToruConnectionTestResult = {
    result: 'success' | 'auth_failed' | 'network_failed';
    reason: 'ok' | 'credentials_rejected' | 'timeout' | 'connection_failed' | 'http_error' | 'invalid_response';
};

export default interface IToruConnectionTestModel {
    /**
     * 入力中の認証情報で Torne へ 1 回だけ接続を試す。保存・キャッシュへの反映はしない。
     * 伏せ字・未入力の項目は保存済みの値で補う。
     * @param input 入力値 (未知の形を含みうる)
     * @throws ToruConnectionTestRateLimited 直前の試行から間隔が足りない、または試行中
     * @throws ToruConnectionTestCredentialsMissing 認証情報が 1 つでも空
     */
    test(input: unknown): Promise<ToruConnectionTestResult>;
}
