import { toDialogReserve } from './ToruDisplayUtil.mjs';

/**
 * ランキングの 1 件から、番組詳細ダイアログを開く内容を作る (純粋関数)。
 * 候補は、ランキング応答の broadcasts (同時放送) だけ。API は使わない。
 * 局ごとの行を選んだときは、その番組を開き、候補の中で選んだ状態にする。
 * @param {object} item ToruRankingItem
 * @param {number | null} selectedProgramId 開く番組 ID。null なら代表 (item) を開く
 * @param {(channelId: number) => object | null} findChannel 局情報を引く
 * @return {object} ProgramDialogOpenOption 相当 (alternatives は同時放送の候補、必ず 1 件以上)
 */
export function buildRankingDialogOption(item, selectedProgramId, findChannel) {
    const candidates = [];
    const seen = new Set();
    for (const row of [item, ...(Array.isArray(item.broadcasts) ? item.broadcasts : [])]) {
        if (seen.has(row.program.id)) continue;
        seen.add(row.program.id);
        candidates.push(row);
    }
    const primary = candidates.find(row => row.program.id === selectedProgramId) ?? candidates[0];
    const toOption = row => {
        const reserve = toDialogReserve(row.reservation);
        return {
            channel: findChannel(row.program.channelId) ?? null,
            program: row.program,
            ...(reserve !== undefined ? { reserve } : {}),
        };
    };
    return {
        ...toOption(primary),
        alternatives: candidates.map(row => ({ ...toOption(row), relation: 'simulcast' })),
    };
}
