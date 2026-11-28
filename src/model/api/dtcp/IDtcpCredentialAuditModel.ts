/**
 * 監査ログの 1 件分。値 (証明書・秘密鍵・暗号文・パスワード) は含めない。
 * 「誰が・いつ・どのプロファイル (id と指紋)」だけを記録する
 */
export interface DtcpCredentialAuditEntry {
    // 'create' | 'update' | 'delete' | 'activate' | 'reveal' | 'reveal-failed' | 'backup' | 'restore'
    action: string;
    // 操作者。認証無効時は null
    actorUserId: number | null;
    // 操作者の表示名 (認証無効時は空文字)
    actorName: string;
    // 対象プロファイル id (一覧・バックアップ・復元の集計では null)
    profileId: number | null;
    // 対象プロファイルの証明書指紋 (無ければ null)
    fingerprint: string | null;
    // 件数など、値を含まない補足 (任意)
    detail?: string;
}

export default interface IDtcpCredentialAuditModel {
    /**
     * 監査ログへ 1 件書き込む。書き込みの失敗は操作そのものを失敗させない
     * @param entry: DtcpCredentialAuditEntry
     */
    record(entry: DtcpCredentialAuditEntry): void;
}
