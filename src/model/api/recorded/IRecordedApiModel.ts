import * as apid from '../../../../api';
import { UploadedVideoFileOption } from '../../operator/recorded/IRecordedManageModel';

export interface NextUpResult {
    currentSeriesId: number | null;
    latest: apid.RecordedItem[];
    series: apid.RecordedItem[];
    // それぞれ続きがあるか (無限スクロールの打ち切り判定に使う)
    hasMoreLatest: boolean;
    hasMoreSeries: boolean;
}

/**
 * 次に見る候補の取得範囲
 * target を指定すると片方のリストだけを引く (追加読み込み時に不要なクエリを打たないため)
 */
export interface NextUpOption {
    limit?: number;
    offset?: number;
    target?: 'all' | 'latest' | 'series';
    // シリーズ一覧の並び順。見た目だけに影響し、次に再生する話数の判定には使わない (既定 episodeAsc)
    sortOrder?: 'episodeAsc' | 'episodeDesc';
}

/**
 * 取り込み済みの外部ファイル一覧の絞り込み条件
 */
export interface ImportedItemsOption {
    // 状態。省略・all は絞り込まない。ok は正常なもの
    status?: 'all' | 'ok' | 'missing' | 'detached';
    // 取り込みフォルダー名
    dirName?: string;
    // ファイル名・番組名の部分一致 (大文字小文字を区別しない)
    keyword?: string;
    limit?: number;
    offset?: number;
}

export default interface IRecordedApiModel {
    gets(option: apid.GetRecordedOption): Promise<apid.Records>;
    get(recordedId: apid.RecordedId, isHalfWidth: boolean): Promise<apid.RecordedItem | null>;
    getSearchOptionList(): Promise<apid.RecordedSearchOptions>;
    delete(recordedId: apid.RecordedId): Promise<void>;
    stopEncode(recordedId: apid.RecordedId): Promise<void>;
    changeProtect(recordedId: apid.RecordedId, isProtect: boolean): Promise<void>;
    getCleanupInfo(): Promise<apid.RecordedCleanupInfo>;
    fileCleanup(target?: apid.RecordedCleanupTarget): Promise<void>;
    addUploadedVideoFile(option: UploadedVideoFileOption): Promise<apid.RecordedId>;
    createNewRecorded(option: apid.CreateNewRecordedOption): Promise<apid.RecordedId>;
    splitRecordedService(recordedId: apid.RecordedId, serviceId: number): Promise<apid.RecordedId>;
    selectRecordedService(recordedId: apid.RecordedId, serviceId: number): Promise<void>;
    getNextUp(recordedId: apid.RecordedId, isHalfWidth: boolean, option?: NextUpOption): Promise<NextUpResult | null>;
    scanImportDirectory(option: apid.ImportScanOption): Promise<apid.ImportScanResult>;
    startImportJob(option: apid.ImportRegisterOption): Promise<apid.ImportJobStartResult>;
    getImportJobStatus(jobId: string): Promise<apid.ImportJobStatus | null>;
    getImportWatchStatus(): Promise<apid.ImportWatchStatus>;
    scanImportWatch(): Promise<apid.ImportWatchScanResult>;
    getImportedItems(option: ImportedItemsOption): Promise<apid.ImportedItems>;
    retryImportJob(jobId: string): Promise<apid.ImportJobStartResult | null>;
}
