import type * as apid from '../../../api';
import type { SyobocalBroadcastDraft } from '../db/ISeriesBroadcastDB';
import type { SyobocalProgramLookupResult } from '../metadata/syobocal/ISyobocalProgramLookup';
import { programConfidence } from './SeriesResolver';

/**
 * 放送回コメントの修復 (旧データの移し替え) の判定。純粋関数だけで構成し、DB と外部照会には一切触れない。
 *
 * 旧版は話数 (SeriesEpisode.comment) へ最初に解決された局の放送回コメントを書いていたため、
 * 同じ話数の全録画に同じコメントが出ていた。録画ごとに
 *   - 自局の放送予定が引けたか (引けなければ放送回を作らない)
 *   - その放送回のコメントと話数コメントが一致するか (一致すれば放送回由来と確定し、話数側を空にする)
 * を決める。材料 (照会結果・既存の放送回・話数) は呼び出し側が集めて渡す。
 *
 * 安全側の規則:
 * - 手動 (commentSource === 'manual') の話数は、その録画も含めて一切変更しない (紐付けも行わない)
 * - 照会に失敗した録画 (unavailable) は保留。同じ話数の録画に保留があれば、判定できるまで話数コメントを消さない
 * - 系列キー局の代用 (viaKeyStation) の放送は放送回へ割り当てない (話数の推定にだけ使う別の放送)
 * - 作品 (TID) が一致しない放送・別作品の放送回と同じ放送は触らない
 * - 一致する放送回が無い話数コメントは「話数共通のコメント」として残す (全録画へは割り当てない)
 */

// 照会結果を判定用に整えた値。kind で「自局の放送が引けた / 引けなかった / 照会に失敗した」を区別する
export type RepairLookup =
    | { kind: 'own'; program: RepairProgramInfo }
    | { kind: 'none'; detail: string }
    | { kind: 'unavailable'; detail: string };

// 自局の放送予定 1 件の判定に必要な項目
export interface RepairProgramInfo {
    tid: number;
    startAt: number;
    endAt: number | null;
    subTitle: string | null;
    // ProgComment。無ければ null (SyobocalProgramLookup が trim 済み)
    comment: string | null;
    pid: number | null;
    chId: number | null;
    revision: number | null;
    externalUpdatedAt: number | null;
    isRerun: boolean;
    // 放送回の確度 (RecordedSeriesLink.confidence と同じ尺度)
    confidence: number;
}

// 録画 1 件分の判定材料
export interface RepairRecordingInput {
    recordedId: number;
    episodeId: number | null;
    channelId: number;
    startAt: number;
    // 変更前の放送回 (RecordedSeriesLink.broadcastId)
    currentBroadcastId: number | null;
    lookup: RepairLookup;
}

// 話数 1 件分の判定材料
export interface RepairEpisodeInput {
    episodeId: number;
    comment: string | null;
    commentSource: string | null;
}

// 放送回の既存行 (channelId + startAt で引いたもの)
export interface RepairExistingBroadcast {
    id: number;
    seriesId: number;
    manualLock: boolean;
}

// 作品 1 件分の判定入力
export interface SeriesCommentRepairInput {
    seriesId: number;
    seriesSyobocalTid: number | null;
    episodes: RepairEpisodeInput[];
    recordings: RepairRecordingInput[];
    // broadcastKey() をキーにした既存の放送回
    existingBroadcasts: Map<string, RepairExistingBroadcast>;
}

// 放送回の作成・更新の内容 (SyobocalBroadcastDraft から seriesId / episodeId を除いたもの)
export type PlannedBroadcastDraft = Omit<SyobocalBroadcastDraft, 'seriesId' | 'episodeId'>;

export interface PlannedBroadcast {
    // create: 新規作成 / update: 既存の放送回を内容ごと更新 / keepManual: 手動確定の放送回へ紐付けるだけ (内容は変えない)
    action: 'create' | 'update' | 'keepManual';
    existingId: number | null;
    draft: PlannedBroadcastDraft;
}

// 録画 1 件の判定結果
// linked: 放送回へ紐付ける / noBroadcast: 自局の放送が無い / pending: 照会失敗で保留 /
// manualSkipped: 手動の話数コメントがあるため触らない / mismatched: 作品・放送回が食い違うため触らない
export type RepairRecordingOutcome = 'linked' | 'noBroadcast' | 'pending' | 'manualSkipped' | 'mismatched';

export interface PlannedRecording {
    recordedId: number;
    episodeId: number | null;
    // 変更前の放送回 (適用時に履歴へ残す値)
    currentBroadcastId: number | null;
    outcome: RepairRecordingOutcome;
    detail: string;
    // 自局の放送予定のコメント (表示用。放送予定が無ければ null)
    programComment: string | null;
    broadcast: PlannedBroadcast | null;
    // linked のとき、録画の broadcastId を変える必要があるか (既に同じ放送回なら false)
    linkChanged: boolean;
}

// 話数コメントの判定
// migrate: 一致する放送回のコメントだと確定したので話数側を空にする / keep: 話数共通のまま残す /
// deferred: 照会に失敗した録画があるため判定を先送り / manualSkipped: 手動の話数 / none: 対象なし
export type RepairEpisodeAction = 'migrate' | 'keep' | 'deferred' | 'manualSkipped' | 'none';

export interface PlannedEpisode {
    episodeId: number;
    action: RepairEpisodeAction;
    // migrate のとき、消す前の話数コメント (適用時の条件付き更新と、ロールバック時の照合に使う)
    expectedComment: string | null;
    expectedCommentSource: string | null;
    detail: string;
}

export interface SeriesCommentRepairPlan {
    seriesId: number;
    recordings: PlannedRecording[];
    episodes: PlannedEpisode[];
}

/**
 * 放送回を一意に指すキー (EPGStation の放送局 ID + 放送開始時刻)
 * @param channelId: number
 * @param startAt: number
 * @return string
 */
export function broadcastKey(channelId: number, startAt: number): string {
    return `${channelId}:${startAt}`;
}

/**
 * しょぼいカレンダーの照会結果を判定用の値へ変換する。
 * 系列キー局の代用は「同時刻の別局の放送」なので none 扱いにする (放送回としては扱わない)
 * @param result: SyobocalProgramLookupResult
 * @return RepairLookup
 */
export function toRepairLookup(result: SyobocalProgramLookupResult): RepairLookup {
    if (result.unavailable === true) return { kind: 'unavailable', detail: result.detail };
    const match = result.match;
    if (match === null) return { kind: 'none', detail: result.detail };
    if (match.viaKeyStation === true) {
        return { kind: 'none', detail: `${result.detail} (系列キー局の代用のため放送回にはしない)` };
    }

    return {
        kind: 'own',
        program: {
            tid: match.tid,
            startAt: match.startAt,
            endAt: match.endAt,
            subTitle: match.subTitle,
            comment: match.comment,
            pid: match.pid,
            chId: match.chId,
            revision: match.revision,
            externalUpdatedAt: match.externalUpdatedAt,
            isRerun: match.isRerun,
            confidence: programConfidence(match),
        },
    };
}

/**
 * 1 作品分の判定を行う
 * @param input: SeriesCommentRepairInput
 * @return SeriesCommentRepairPlan
 */
export function planSeriesCommentRepair(input: SeriesCommentRepairInput): SeriesCommentRepairPlan {
    const episodeById = new Map<number, RepairEpisodeInput>(input.episodes.map(e => [e.episodeId, e]));
    const recordings = input.recordings.map(r => {
        const episode = r.episodeId === null ? undefined : episodeById.get(r.episodeId);
        return planRecording(input, r, episode);
    });
    const episodes = input.episodes.map(e =>
        planEpisode(
            e,
            recordings.filter(p => p.episodeId === e.episodeId),
        ),
    );

    return { seriesId: input.seriesId, recordings, episodes };
}

/**
 * 録画 1 件の判定
 * @param input: SeriesCommentRepairInput
 * @param r: RepairRecordingInput
 * @param episode: RepairEpisodeInput | undefined 録画の話数
 * @return PlannedRecording
 */
function planRecording(
    input: SeriesCommentRepairInput,
    r: RepairRecordingInput,
    episode: RepairEpisodeInput | undefined,
): PlannedRecording {
    const base: Omit<PlannedRecording, 'outcome' | 'detail'> = {
        recordedId: r.recordedId,
        episodeId: r.episodeId,
        currentBroadcastId: r.currentBroadcastId,
        programComment: null,
        broadcast: null,
        linkChanged: false,
    };
    if (episode?.commentSource === 'manual') {
        return { ...base, outcome: 'manualSkipped', detail: '手動で編集した話数コメントがあるため変更しない' };
    }
    if (r.lookup.kind === 'unavailable') {
        return { ...base, outcome: 'pending', detail: `照会に失敗したため保留 (${r.lookup.detail})` };
    }
    if (r.lookup.kind === 'none') {
        return { ...base, outcome: 'noBroadcast', detail: r.lookup.detail };
    }

    const program = r.lookup.program;
    const withComment = { ...base, programComment: program.comment };
    if (input.seriesSyobocalTid === null) {
        return {
            ...withComment,
            outcome: 'mismatched',
            detail: 'シリーズの しょぼいカレンダー TID が未確定のため放送回を作らない',
        };
    }
    if (program.tid !== input.seriesSyobocalTid) {
        return {
            ...withComment,
            outcome: 'mismatched',
            detail: `作品が一致しない (放送予定 TID ${program.tid} / シリーズ TID ${input.seriesSyobocalTid})`,
        };
    }

    const existing = input.existingBroadcasts.get(broadcastKey(r.channelId, program.startAt)) ?? null;
    if (existing !== null && existing.seriesId !== input.seriesId) {
        return {
            ...withComment,
            outcome: 'mismatched',
            detail: `別の作品 (シリーズ ${existing.seriesId}) の放送回と同じ放送のため触らない`,
        };
    }

    const action: PlannedBroadcast['action'] =
        existing === null ? 'create' : existing.manualLock === true ? 'keepManual' : 'update';
    const detail =
        action === 'create'
            ? '放送回を新規作成して紐付け'
            : action === 'update'
              ? '既存の放送回を更新して紐付け'
              : '手動確定の放送回へ紐付け (内容は変えない)';

    return {
        ...withComment,
        outcome: 'linked',
        detail,
        broadcast: {
            action,
            existingId: existing?.id ?? null,
            draft: {
                channelId: r.channelId,
                startAt: program.startAt,
                endAt: program.endAt,
                syobocalPid: program.pid,
                syobocalTid: program.tid,
                syobocalChId: program.chId,
                subTitle: program.subTitle,
                comment: program.comment,
                // 放送予定の再放送フラグは編成そのものの事実なので、そのまま放送種別にする
                airType: program.isRerun === true ? 'rerun' : 'first',
                revision: program.revision,
                externalUpdatedAt: program.externalUpdatedAt,
                confidence: program.confidence,
            },
        },
        linkChanged: existing === null || r.currentBroadcastId !== existing.id,
    };
}

/**
 * 話数 1 件の判定。同じ話数に紐付く録画の判定結果を見て、話数コメントを消してよいかを決める
 * @param episode: RepairEpisodeInput
 * @param recordings: PlannedRecording[] この話数に紐付く録画の判定結果
 * @return PlannedEpisode
 */
function planEpisode(episode: RepairEpisodeInput, recordings: PlannedRecording[]): PlannedEpisode {
    const base = { episodeId: episode.episodeId, expectedComment: null, expectedCommentSource: null };
    if (episode.commentSource === 'manual') {
        return { ...base, action: 'manualSkipped', detail: '手動の話数コメントは変更しない' };
    }
    if (episode.comment === null) {
        return { ...base, action: 'none', detail: '話数コメントなし' };
    }
    if (recordings.length === 0) {
        return { ...base, action: 'none', detail: '紐付く録画が無いため話数コメントはそのまま' };
    }
    if (recordings.some(p => p.outcome === 'pending')) {
        return {
            ...base,
            action: 'deferred',
            detail: '照会に失敗した録画があるため、判定できるまで話数コメントを残す',
        };
    }

    // 話数コメントと同じコメントを持つ放送回が、この話数の録画の中にあるか
    const proof = recordings.find(p => p.outcome === 'linked' && p.programComment === episode.comment);
    if (proof !== undefined && proof.broadcast !== null) {
        return {
            episodeId: episode.episodeId,
            action: 'migrate',
            expectedComment: episode.comment,
            expectedCommentSource: episode.commentSource,
            detail: `放送回 (局 ${proof.broadcast.draft.channelId} / ${new Date(proof.broadcast.draft.startAt).toLocaleString('ja-JP')}) のコメントと一致`,
        };
    }

    return {
        ...base,
        action: 'keep',
        detail: '放送回コメントと一致する放送が無いため話数共通のまま残す',
    };
}

/**
 * 判定結果を件数へ集計する (画面の結果表示と実行レポートに使う)。
 * 放送回の作成・更新は同じ放送回 (局 + 開始時刻) を 1 件として数える
 * @param plans: SeriesCommentRepairPlan[]
 * @return apid.SeriesCommentRepairCounts
 */
export function countSeriesCommentRepairPlans(plans: SeriesCommentRepairPlan[]): apid.SeriesCommentRepairCounts {
    const counts: apid.SeriesCommentRepairCounts = {
        recordings: 0,
        linked: 0,
        alreadyLinked: 0,
        broadcastsCreated: 0,
        broadcastsUpdated: 0,
        noBroadcast: 0,
        pending: 0,
        manualSkipped: 0,
        mismatched: 0,
        episodesMigrated: 0,
        episodesKept: 0,
        episodesDeferred: 0,
        episodesManualSkipped: 0,
    };

    for (const plan of plans) {
        const created = new Set<string>();
        const updated = new Set<string>();
        for (const p of plan.recordings) {
            counts.recordings++;
            switch (p.outcome) {
                case 'linked':
                    if (p.linkChanged === true) counts.linked++;
                    else counts.alreadyLinked++;
                    if (p.broadcast !== null) {
                        const key = broadcastKey(p.broadcast.draft.channelId, p.broadcast.draft.startAt);
                        if (p.broadcast.action === 'create') created.add(key);
                        if (p.broadcast.action === 'update') updated.add(key);
                    }
                    break;
                case 'noBroadcast':
                    counts.noBroadcast++;
                    break;
                case 'pending':
                    counts.pending++;
                    break;
                case 'manualSkipped':
                    counts.manualSkipped++;
                    break;
                case 'mismatched':
                    counts.mismatched++;
                    break;
            }
        }
        counts.broadcastsCreated += created.size;
        counts.broadcastsUpdated += updated.size;

        for (const e of plan.episodes) {
            switch (e.action) {
                case 'migrate':
                    counts.episodesMigrated++;
                    break;
                case 'keep':
                    counts.episodesKept++;
                    break;
                case 'deferred':
                    counts.episodesDeferred++;
                    break;
                case 'manualSkipped':
                    counts.episodesManualSkipped++;
                    break;
            }
        }
    }

    return counts;
}

/**
 * 件数の合計を取る (作品ごとの集計を実行全体へ足し込むため)
 * @param a: apid.SeriesCommentRepairCounts
 * @param b: apid.SeriesCommentRepairCounts
 * @return apid.SeriesCommentRepairCounts
 */
export function addSeriesCommentRepairCounts(
    a: apid.SeriesCommentRepairCounts,
    b: apid.SeriesCommentRepairCounts,
): apid.SeriesCommentRepairCounts {
    const result = { ...a };
    for (const key of Object.keys(result) as Array<keyof apid.SeriesCommentRepairCounts>) {
        result[key] = a[key] + b[key];
    }

    return result;
}
