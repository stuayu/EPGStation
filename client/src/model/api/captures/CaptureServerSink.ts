import type { CaptureResult, CaptureSink } from '@/util/capture/CaptureManager';
import ICaptureApiModel from './ICaptureApiModel';

/**
 * Web で撮ったキャプチャをサーバのキャプチャライブラリへ保存する保存先。
 * 画像の EXIF (KonomiTV 互換 + EPGS1) は CaptureManager が入れたものをそのまま送る
 */
export class CaptureServerSink implements CaptureSink {
    constructor(private readonly apiModel: ICaptureApiModel) {}

    /**
     * 撮影結果をサーバへ送る。同じ画像が既にあれば既存として扱い、失敗は呼び出し元へ投げる
     * @param result: CaptureResult
     * @return Promise<void>
     */
    public async save(result: CaptureResult): Promise<void> {
        const extension = result.mimeType === 'image/png' ? 'png' : 'jpg';
        const file = new File([result.blob], `capture.${extension}`, { type: result.mimeType });
        await this.apiModel.upload(file, null);
    }
}
