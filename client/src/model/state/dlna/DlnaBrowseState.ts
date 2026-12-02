import { inject, injectable } from 'inversify';
import type * as apid from '../../../../../api';
import IDlnaApiModel from '../../api/dlna/IDlnaApiModel';
import { DlnaItemView } from '../../api/dlna/DlnaTypes';
import { resolveDlnaViewMode, DlnaViewMode } from '../../../util/DlnaStatusView';
import { selectAllMovable, toggleSelectedItem } from '../../../util/DlnaListUtil';
import IDlnaBrowseState, { DlnaBreadcrumb } from './IDlnaBrowseState';

@injectable()
class DlnaBrowseState implements IDlnaBrowseState {
    private status: apid.DlnaStatus | null = null;
    private statusLoadFailed: boolean = false;
    private devices: apid.DlnaDevice[] = [];
    private deviceId: number | null = null;
    private path: DlnaBreadcrumb[] = [DlnaBrowseState.ROOT];
    private items: DlnaItemView[] = [];
    private total: number = 0;
    private selected: DlnaItemView[] = [];
    // 古い応答が新しい階層の表示を上書きしないための世代
    private loadGeneration: number = 0;

    constructor(@inject('IDlnaApiModel') private apiModel: IDlnaApiModel) {}

    public async fetchStatus(): Promise<void> {
        try {
            this.status = await this.apiModel.getStatus();
            this.statusLoadFailed = false;
        } catch (err) {
            this.statusLoadFailed = true;
            throw err;
        }
    }

    public getStatus(): apid.DlnaStatus | null {
        return this.status;
    }

    public getViewMode(): DlnaViewMode {
        return resolveDlnaViewMode(this.status, this.statusLoadFailed);
    }

    public isFeatureAvailable(): boolean {
        return this.getViewMode() === 'ready';
    }

    public async fetchDevices(): Promise<void> {
        this.devices = await this.apiModel.getDevices();
    }

    public getDevices(): apid.DlnaDevice[] {
        return this.devices;
    }

    public getDevice(deviceId: number): apid.DlnaDevice | null {
        return this.devices.find(device => device.id === deviceId) ?? null;
    }

    public getDeviceId(): number | null {
        return this.deviceId;
    }

    public openDevice(deviceId: number): void {
        if (this.deviceId !== deviceId) {
            this.selected = [];
        }
        this.deviceId = deviceId;
        this.resetFolder();
    }

    public closeDevice(): void {
        this.loadGeneration++;
        this.deviceId = null;
        this.resetFolder();
    }

    public getPath(): DlnaBreadcrumb[] {
        return this.path;
    }

    public getItems(): DlnaItemView[] {
        return this.items;
    }

    public getTotal(): number {
        return this.total;
    }

    public hasMore(): boolean {
        return this.items.length < this.total;
    }

    public async reload(): Promise<void> {
        await this.loadPage(0, false);
    }

    public async loadMore(): Promise<void> {
        if (this.hasMore() === false) {
            return;
        }
        await this.loadPage(this.items.length, true);
    }

    public async enterFolder(item: DlnaItemView): Promise<void> {
        if (item.kind !== 'container') {
            return;
        }
        this.path = [...this.path, { objectId: item.objectId, title: item.title }];
        await this.reload();
    }

    public async jumpTo(index: number): Promise<void> {
        if (index < 0 || index >= this.path.length) {
            return;
        }
        this.path = this.path.slice(0, index + 1);
        await this.reload();
    }

    public getSelected(): DlnaItemView[] {
        return this.selected;
    }

    public toggleSelect(item: DlnaItemView): string | null {
        const result = toggleSelectedItem(this.selected, item);
        this.selected = result.selected;

        return result.reason;
    }

    public selectMovable(rows: DlnaItemView[]): void {
        this.selected = selectAllMovable(this.selected, rows);
    }

    public clearSelection(): void {
        this.selected = [];
    }

    public async discover(): Promise<apid.DlnaDiscoverResult> {
        const result = await this.apiModel.discover();
        await this.fetchDevices();

        return result;
    }

    public async registerDevice(location: string): Promise<apid.DlnaRegisterDeviceResult> {
        const result = await this.apiModel.registerDevice(location);
        await this.fetchDevices();

        return result;
    }

    public async syncDevice(deviceId: number): Promise<apid.DlnaSyncResult> {
        const result = await this.apiModel.sync(deviceId);
        if (this.deviceId === deviceId) {
            await this.reload();
        }

        return result;
    }

    /**
     * 表示中のフォルダの 1 ページ目から始める準備 (階層・一覧を空にする)
     */
    private resetFolder(): void {
        this.loadGeneration++;
        this.path = [DlnaBrowseState.ROOT];
        this.items = [];
        this.total = 0;
    }

    /**
     * 表示中のフォルダの 1 ページを読む
     * @param offset: number
     * @param append: boolean 追加読み込みか
     */
    private async loadPage(offset: number, append: boolean): Promise<void> {
        const deviceId = this.deviceId;
        if (deviceId === null) {
            return;
        }

        const generation = ++this.loadGeneration;
        const parentId = this.path[this.path.length - 1].objectId;
        const page = await this.apiModel.getItems(deviceId, parentId, offset, DlnaBrowseState.PAGE_SIZE);
        if (generation !== this.loadGeneration) {
            return;
        }

        this.items = append === true ? this.items.concat(page.items) : page.items;
        this.total = page.total;
    }
}

namespace DlnaBrowseState {
    /** ルートのフォルダ */
    export const ROOT: DlnaBreadcrumb = { objectId: '0', title: 'ルート' };
    /** 1 回に読む件数 (API の上限は 100) */
    export const PAGE_SIZE = 100;
}

export default DlnaBrowseState;
