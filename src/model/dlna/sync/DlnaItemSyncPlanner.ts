import { DlnaItemRow, fingerprintItemRow } from './DlnaCacheMapper';

/** 既存行 (id と内容)。ExternalItem の該当列を渡す */
export interface ExistingDlnaItem extends DlnaItemRow {
    id: number;
}

/** 差分 upsert の計画。書き込みが要るものと、要らないもの (同期 id だけ更新) に分ける */
export interface DlnaItemUpsertPlan {
    /** 新規に挿入する行 */
    inserts: DlnaItemRow[];
    /** 内容が変わった既存行 (id と新しい内容) */
    updates: Array<{ id: number; row: DlnaItemRow }>;
    /** 内容が同じ既存行の id (同期 id と stale の更新だけ行う) */
    unchangedIds: number[];
}

/**
 * 今回の browse 結果と既存行を比べて、書き込みの計画を作る純粋関数。I/O を行わない。
 * 同じ objectId が 2 回来た場合は後のものを採る。既存行に無い objectId は挿入する。
 * @param existing: ExistingDlnaItem[] 今回の objectId に一致する既存行
 * @param incoming: DlnaItemRow[] 今回 browse で得た行
 * @return DlnaItemUpsertPlan
 */
export const planDlnaItemUpserts = (existing: ExistingDlnaItem[], incoming: DlnaItemRow[]): DlnaItemUpsertPlan => {
    const existingByObjectId = new Map<string, ExistingDlnaItem>();
    for (const row of existing) {
        existingByObjectId.set(row.objectId, row);
    }

    const latestByObjectId = new Map<string, DlnaItemRow>();
    for (const row of incoming) {
        latestByObjectId.set(row.objectId, row);
    }

    const plan: DlnaItemUpsertPlan = { inserts: [], updates: [], unchangedIds: [] };
    for (const row of latestByObjectId.values()) {
        const current = existingByObjectId.get(row.objectId);
        if (current === undefined) {
            plan.inserts.push(row);
        } else if (fingerprintItemRow(current) === fingerprintItemRow(row)) {
            plan.unchangedIds.push(current.id);
        } else {
            plan.updates.push({ id: current.id, row });
        }
    }

    return plan;
};
