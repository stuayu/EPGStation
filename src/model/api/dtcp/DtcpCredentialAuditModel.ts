import * as log4js from 'log4js';
import { injectable } from 'inversify';
import IDtcpCredentialAuditModel, { DtcpCredentialAuditEntry } from './IDtcpCredentialAuditModel';

/**
 * DTCP-IP 認証情報の監査ログ。
 * log4js の専用カテゴリ `audit` へ 1 行 JSON で書く (設定は config/serviceLogConfig.sample.yml の audit 節)。
 * 書き込む項目は操作種別・操作者・時刻・プロファイル id と指紋だけで、値は型の上でも受け取らない
 */
@injectable()
export default class DtcpCredentialAuditModel implements IDtcpCredentialAuditModel {
    // log4js のカテゴリ名 (設定ファイルの categories と一致させる)
    private static readonly CATEGORY = 'audit';

    public record(entry: DtcpCredentialAuditEntry): void {
        const line = JSON.stringify({
            event: 'dtcpCredential',
            at: new Date().toISOString(),
            action: entry.action,
            actorUserId: entry.actorUserId,
            actorName: entry.actorName,
            profileId: entry.profileId,
            fingerprint: entry.fingerprint,
            ...(typeof entry.detail === 'string' ? { detail: entry.detail } : {}),
        });
        try {
            log4js.getLogger(DtcpCredentialAuditModel.CATEGORY).info(line);
        } catch {
            // 監査ログの失敗で認証情報の操作を止めない (失敗の内容は値を含まないため出さない)
        }
    }
}
