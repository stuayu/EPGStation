import * as apid from '../../../../api';

export default interface ICmDetectionManageModel {
    add(videoFileId: apid.VideoFileId): void;
    /**
     * 外部録画の取り込み・アップロードで追加した動画の CM 検出を投入する。
     * cmDetection.enabled が有効で、cmDetection.runOnImport が false でないときだけ投入する。
     */
    addImported(videoFileId: apid.VideoFileId): void;
}
