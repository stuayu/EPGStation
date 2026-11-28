import { inject, injectable } from 'inversify';
import { isAxiosError } from 'axios';
import * as apid from '../../../../../api';
import IRepositoryModel from '../IRepositoryModel';
import ICaptureApiModel from './ICaptureApiModel';

/**
 * キャプチャライブラリの API ラッパー
 */
@injectable()
export default class CaptureApiModel implements ICaptureApiModel {
    constructor(@inject('IRepositoryModel') private repository: IRepositoryModel) {}

    public async search(option: apid.CaptureListOption): Promise<apid.CaptureListResult> {
        return (await this.repository.get('/captures', { params: option })).data;
    }

    public async get(id: apid.CaptureId): Promise<apid.CaptureItem> {
        return (await this.repository.get(`/captures/${id}`)).data;
    }

    public async update(id: apid.CaptureId, option: apid.CaptureUpdateOption): Promise<apid.CaptureItem> {
        return (await this.repository.put(`/captures/${id}`, option)).data;
    }

    public async delete(id: apid.CaptureId): Promise<void> {
        await this.repository.delete(`/captures/${id}`);
    }

    public async upload(file: Blob, captionText: string | null): Promise<apid.CaptureUploadResult> {
        const formData = new FormData();
        formData.append('file', file, 'capture');
        if (captionText !== null) formData.append('captionText', captionText);
        const result = await this.repository.post('/captures', formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
        });

        return result.data;
    }

    public async getAlbums(by: apid.CaptureAlbumBy): Promise<apid.CaptureAlbumItems> {
        return (await this.repository.get('/captures/albums', { params: { by: by } })).data;
    }

    public async getWatchTarget(id: apid.CaptureId): Promise<apid.CaptureWatchTarget | null> {
        try {
            return (await this.repository.get(`/captures/${id}/watch-target`)).data;
        } catch (err: unknown) {
            // 録画が見つからないのは正常な結果なので null で返す
            if (isAxiosError(err) === true && err.response?.status === 404) return null;
            throw err;
        }
    }

    public async rebuild(): Promise<apid.CaptureRebuildResult> {
        return (await this.repository.post('/captures/rebuild')).data;
    }

    public getFileUrl(id: apid.CaptureId): string {
        return `./api/captures/${id}/file`;
    }

    public getThumbnailUrl(id: apid.CaptureId): string {
        return `./api/captures/${id}/thumbnail`;
    }
}
