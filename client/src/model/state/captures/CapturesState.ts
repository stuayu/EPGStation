import { inject, injectable } from 'inversify';
import * as apid from '../../../../../api';
import ICaptureApiModel from '../../api/captures/ICaptureApiModel';
import ICapturesState from './ICapturesState';
import {
    CAPTURE_PAGE_SIZE,
    CaptureFilterState,
    CaptureLibraryMode,
    createDefaultCaptureFilter,
    toCaptureListOption,
} from './CaptureLibraryQuery';

/**
 * キャプチャライブラリの一覧・条件・アルバム・選択の状態
 */
@injectable()
export default class CapturesState implements ICapturesState {
    public filter: CaptureFilterState = createDefaultCaptureFilter();
    public mode: CaptureLibraryMode = 'all';
    public items: apid.CaptureItem[] = [];
    public total: number = 0;
    public albums: apid.CaptureAlbumItem[] = [];
    public selectedIds: number[] = [];
    public isLoading: boolean = false;

    // 古い応答で新しい一覧を上書きしないための連番
    private requestSeq: number = 0;

    constructor(@inject('ICaptureApiModel') private apiModel: ICaptureApiModel) {}

    public async fetchItems(): Promise<void> {
        const seq = ++this.requestSeq;
        this.isLoading = true;
        try {
            const result = await this.apiModel.search(toCaptureListOption(this.filter, 0, CAPTURE_PAGE_SIZE));
            if (seq !== this.requestSeq) return;
            this.items = result.items;
            this.total = result.total;
            // 消えたものを選択状態に残さない
            const visible = new Set(result.items.map(item => item.id));
            this.selectedIds = this.selectedIds.filter(id => visible.has(id));
        } finally {
            if (seq === this.requestSeq) this.isLoading = false;
        }
    }

    public async loadMore(): Promise<void> {
        if (this.items.length >= this.total || this.isLoading === true) return;
        const seq = ++this.requestSeq;
        this.isLoading = true;
        try {
            const result = await this.apiModel.search(toCaptureListOption(this.filter, this.items.length, CAPTURE_PAGE_SIZE));
            if (seq !== this.requestSeq) return;
            this.items = [...this.items, ...result.items];
            this.total = result.total;
        } finally {
            if (seq === this.requestSeq) this.isLoading = false;
        }
    }

    public async fetchAlbums(): Promise<void> {
        if (this.mode === 'all') {
            this.albums = [];
            return;
        }
        this.albums = (await this.apiModel.getAlbums(this.mode)).items;
    }

    public async openAlbum(album: apid.CaptureAlbumItem): Promise<void> {
        this.filter.album = album;
        this.mode = 'all';
        this.selectedIds = [];
        await this.fetchItems();
    }

    public async clearAlbum(): Promise<void> {
        this.filter.album = null;
        await this.fetchItems();
    }

    public async updateItem(id: apid.CaptureId, option: apid.CaptureUpdateOption): Promise<apid.CaptureItem> {
        const updated = await this.apiModel.update(id, option);
        this.items = this.items.map(item => (item.id === id ? updated : item));

        return updated;
    }

    public async deleteItems(ids: apid.CaptureId[]): Promise<number> {
        let deleted = 0;
        for (const id of ids) {
            try {
                await this.apiModel.delete(id);
            } catch (err) {
                console.error(err);
                break;
            }
            deleted++;
            this.items = this.items.filter(item => item.id !== id);
            this.total = Math.max(0, this.total - 1);
            this.selectedIds = this.selectedIds.filter(selected => selected !== id);
        }

        return deleted;
    }

    public async uploadFile(file: Blob, captionText: string | null): Promise<apid.CaptureUploadResult> {
        const result = await this.apiModel.upload(file, captionText);
        await this.fetchItems();

        return result;
    }

    public async rebuild(): Promise<apid.CaptureRebuildResult> {
        const result = await this.apiModel.rebuild();
        await this.fetchItems();

        return result;
    }

    public getWatchTarget(id: apid.CaptureId): Promise<apid.CaptureWatchTarget | null> {
        return this.apiModel.getWatchTarget(id);
    }

    public getFileUrl(id: apid.CaptureId): string {
        return this.apiModel.getFileUrl(id);
    }

    public getThumbnailUrl(id: apid.CaptureId): string {
        return this.apiModel.getThumbnailUrl(id);
    }

    public getPageSize(): number {
        return CAPTURE_PAGE_SIZE;
    }
}
