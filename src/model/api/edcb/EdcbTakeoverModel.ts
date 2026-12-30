import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import IReserveDB from '../../db/IReserveDB';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IReserveApiModel from '../reserve/IReserveApiModel';
import { EDCB_CONTROL_BAD_REQUEST, EDCB_CONTROL_NOT_FOUND } from './EdcbApiErrors';
import IEdcbApiModel from './IEdcbApiModel';
import IEdcbControlModel from './IEdcbControlModel';
import IEdcbTakeoverModel from './IEdcbTakeoverModel';

/**
 * 予約の引き継ぎ (EDCB ⇄ EPGStation)。二つの録画システムのどちらか一方だけが録画する状態へ移すための操作で、
 * 引き継ぎ先を先に作り、成功してから元の予約を無効・取り消しにする。元の予約を片づけられなかったときは、
 * 作った引き継ぎ先を削除して元に戻す (どちらも失敗したら DuplicateRisk として知らせる)。
 * 入口で EDCB 制御の許可 (edcb.allowControl) を確認する (EdcbControlModel が拒否する)
 */
@injectable()
export default class EdcbTakeoverModel implements IEdcbTakeoverModel {
    private readonly log: ILogger;

    constructor(
        @inject('IEdcbApiModel') private readonly edcbApi: IEdcbApiModel,
        @inject('IEdcbControlModel') private readonly control: IEdcbControlModel,
        @inject('IReserveApiModel') private readonly reserveApi: IReserveApiModel,
        @inject('IReserveDB') private readonly reserveDB: IReserveDB,
        @inject('ILoggerModel') logger: ILoggerModel,
    ) {
        this.log = logger.getLogger();
    }

    private errorMessage(err: unknown): string {
        return err instanceof Error ? err.message : String(err);
    }

    public async takeoverToEpgstation(reserveId: number): Promise<apid.EdcbTakeoverResult> {
        if (Number.isInteger(reserveId) === false || reserveId < 1) {
            throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: reserveId ${reserveId}`);
        }
        // 許可の確認と存在確認 (許可がなければここで拒否され、EDCB・EPGStation のどちらにも書かない)
        const reserves = (await this.control.getReserves()).reserves;
        if (reserves.some(item => item.reserveId === reserveId) === false) {
            throw new Error(`${EDCB_CONTROL_NOT_FOUND}: reserve ${reserveId} が見つかりません`);
        }

        // 1. EPGStation へ取り込む。失敗したら EDCB には何もしない
        let createdReserveId: number | null = null;
        try {
            const result = await this.edcbApi.takeoverImport([reserveId]);
            const item = result.results.find(r => r.reserveId === reserveId);
            if (item === undefined || item.imported !== true || typeof item.addedReserveId === 'undefined') {
                const reason = item?.reason ?? 'NotImported';
                this.log.system.error(`edcb takeover to epgstation failed (import): reserveId=${reserveId} ${reason}`);

                return { takenOver: false, createdReserveId: null, failure: 'ImportFailed', reason };
            }
            createdReserveId = item.addedReserveId;
        } catch (err: unknown) {
            const reason = this.errorMessage(err);
            this.log.system.error(`edcb takeover to epgstation failed (import): reserveId=${reserveId} ${reason}`);

            return { takenOver: false, createdReserveId: null, failure: 'ImportFailed', reason };
        }

        // 2. EDCB 側の予約を無効にする (二重録画を避ける)。失敗したら取り込んだ予約を取り消して元に戻す
        try {
            await this.control.chgReserve(reserveId, { enabled: false });
            this.log.system.info(
                `edcb takeover to epgstation: edcbReserveId=${reserveId} epgstationReserveId=${createdReserveId}`,
            );

            return { takenOver: true, createdReserveId, failure: null };
        } catch (err: unknown) {
            const reason = this.errorMessage(err);
            this.log.system.error(
                `edcb takeover to epgstation failed (disable edcb): reserveId=${reserveId} ${reason}`,
            );
            try {
                await this.reserveApi.cancel(createdReserveId);

                return { takenOver: false, createdReserveId: null, failure: 'RolledBack', reason };
            } catch (rollbackErr: unknown) {
                const rollbackReason = this.errorMessage(rollbackErr);
                this.log.system.error(
                    `edcb takeover rollback failed: epgstationReserveId=${createdReserveId} ${rollbackReason}`,
                );

                return {
                    takenOver: false,
                    createdReserveId,
                    failure: 'DuplicateRisk',
                    reason: `${reason} / 取り消しにも失敗: ${rollbackReason}`,
                };
            }
        }
    }

    public async takeoverToEdcb(reserveId: number): Promise<apid.EdcbTakeoverResult> {
        if (Number.isInteger(reserveId) === false || reserveId < 1) {
            throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: reserveId ${reserveId}`);
        }
        const reserve = await this.reserveDB.findId(reserveId);
        if (reserve === null) {
            throw new Error(`${EDCB_CONTROL_NOT_FOUND}: EPGStation の予約 ${reserveId} が見つかりません`);
        }
        // 番組を指定していない予約 (時刻指定の手動予約) は EDCB の番組表と突き合わせられないので引き継げない
        if (typeof reserve.programId !== 'number' || reserve.programId === null) {
            throw new Error(`${EDCB_CONTROL_BAD_REQUEST}: 番組を指定していない予約は EDCB へ引き継げません`);
        }

        // 1. EDCB に追加する。失敗したら EPGStation には何もしない (許可がなければここで拒否される)
        let createdReserveId: number | null = null;
        try {
            const added = await this.control.addReserve({ programId: reserve.programId });
            createdReserveId = added.reserveId;
        } catch (err: unknown) {
            const message = this.errorMessage(err);
            // 許可なし・入力不正・EDCB に見つからない・重複などは、そのまま上位 (HTTP の状態) へ返す
            if (
                message === 'EdcbControlNotAllowed' ||
                message === 'EdcbIsNotConfigured' ||
                message === 'EdcbUrlInvalid'
            ) {
                throw err;
            }
            this.log.system.error(`edcb takeover to edcb failed (add): reserveId=${reserveId} ${message}`);

            return { takenOver: false, createdReserveId: null, failure: 'AddFailed', reason: message };
        }

        // 2. EPGStation 側の予約を取り消す。失敗したら追加した EDCB の予約を削除して元に戻す
        try {
            await this.reserveApi.cancel(reserveId);
            this.log.system.info(
                `edcb takeover to edcb: epgstationReserveId=${reserveId} edcbReserveId=${createdReserveId}`,
            );

            return { takenOver: true, createdReserveId, failure: null };
        } catch (err: unknown) {
            const reason = this.errorMessage(err);
            this.log.system.error(`edcb takeover to edcb failed (cancel epgstation): reserveId=${reserveId} ${reason}`);
            if (createdReserveId === null) {
                // 追加した予約の ID を引けなかったので元に戻せない
                return {
                    takenOver: false,
                    createdReserveId: null,
                    failure: 'DuplicateRisk',
                    reason: `${reason} / 追加した EDCB の予約を特定できませんでした`,
                };
            }
            try {
                await this.control.delReserve(createdReserveId);

                return { takenOver: false, createdReserveId: null, failure: 'RolledBack', reason };
            } catch (rollbackErr: unknown) {
                const rollbackReason = this.errorMessage(rollbackErr);
                this.log.system.error(
                    `edcb takeover rollback failed: edcbReserveId=${createdReserveId} ${rollbackReason}`,
                );

                return {
                    takenOver: false,
                    createdReserveId,
                    failure: 'DuplicateRisk',
                    reason: `${reason} / 削除にも失敗: ${rollbackReason}`,
                };
            }
        }
    }
}
