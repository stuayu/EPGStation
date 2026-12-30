import type * as apid from '../../../../../api';

export default interface IDownloadShareApiModel {
    list(limit?: number, offset?: number): Promise<apid.DownloadShareList>;
    audit(limit?: number, offset?: number, shareId?: string): Promise<apid.DownloadShareAuditList>;
    issue(options: apid.DownloadShareIssueOptions): Promise<apid.DownloadShareIssued>;
    action(action: 'stop' | 'resume' | 'revoke-all' | `revoke/${string}` | `recorded/${number}`): Promise<apid.DownloadShareActionResult>;
}
