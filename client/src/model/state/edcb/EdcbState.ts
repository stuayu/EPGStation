import { inject, injectable } from 'inversify';
import type * as apid from '../../../../../api';
import IEdcbApiModel from '../../api/edcb/IEdcbApiModel';
import IEdcbState from './IEdcbState';

/**
 * EDCB 連携の一覧状態。
 * 取得は実行のたびに EDCB へ読み取りを行い、古い応答が新しい一覧を上書きしないよう
 * 取り込みの世代を持つ (転送ジョブ一覧と同じ扱い)。
 */
@injectable()
export default class EdcbState implements IEdcbState {
    private reserves: apid.EdcbReservePlanItem[] = [];
    private drops: apid.EdcbDropPlanItem[] = [];
    private reserveGeneration: number = 0;
    private dropGeneration: number = 0;

    constructor(@inject('IEdcbApiModel') private apiModel: IEdcbApiModel) {}

    public async fetchReserves(): Promise<apid.EdcbReservePlanItem[]> {
        const generation = ++this.reserveGeneration;
        const reserves = (await this.apiModel.getReserves()).reserves;
        if (generation !== this.reserveGeneration) {
            return this.reserves;
        }

        // 一覧とページ分割の順序を安定させるため開始日時の昇順に並べる (配列の順序は変えない)
        this.reserves = reserves.slice().sort((a, b) => a.startAt - b.startAt);

        return this.reserves;
    }

    public getReserves(): apid.EdcbReservePlanItem[] {
        return this.reserves;
    }

    public async fetchDrops(): Promise<apid.EdcbDropPlanItem[]> {
        const generation = ++this.dropGeneration;
        const drops = (await this.apiModel.getDrops()).drops;
        if (generation !== this.dropGeneration) {
            return this.drops;
        }

        this.drops = drops;

        return this.drops;
    }

    public getDrops(): apid.EdcbDropPlanItem[] {
        return this.drops;
    }

    public async importReserves(ids: number[]): Promise<apid.EdcbReserveImportResult> {
        return await this.apiModel.importReserves(ids);
    }

    public async syncDrops(): Promise<apid.EdcbDropSyncResult> {
        return await this.apiModel.syncDrops();
    }
}
