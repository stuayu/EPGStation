import type {
    RecordedQualityLevel,
    SeriesCollectionReplacement,
    SeriesCollectionState,
    SeriesCollectionSummary,
} from '../../../api';
import type { SeriesRecordedRow } from '../db/ISeriesDB';
import { selectSeriesRecordings, SeriesRecordingCandidate } from '../../util/SeriesRecordingSelector';
import { parseSeriesInfo } from './SeriesNormalizer';

/** 1 回の応答で返す話数の枠の上限。超えた分は切り詰め、summary は切り詰め前の全体で数える */
export const SERIES_COLLECTION_MAX_SLOTS = 2000;
/** 話数番号の解釈上限。誤った総話数の値で枠が際限なく増えないための安全弁 */
export const SERIES_COLLECTION_MAX_EPISODE_NUMBER = 10000;
/** 再放送候補の上限 */
export const SERIES_COLLECTION_MAX_REPLACEMENTS = 5;
/** 放送回 ID が無い録画どうしを同じ放送とみなす開始時刻の差 (録画の開始余白の違いを吸収する) */
const SAME_BROADCAST_WINDOW_MS = 15 * 60 * 1000;

/** 品質異常とみなす品質レベル (RecordedQualityUtil の判定結果) */
const ISSUE_LEVELS: ReadonlySet<RecordedQualityLevel> = new Set<RecordedQualityLevel>([
    'drop-detected',
    'scramble-detected',
    'incomplete',
]);
const ISSUE_REASON: Partial<Record<RecordedQualityLevel, string>> = {
    'drop-detected': 'ドロップまたはエラーのある録画しかありません',
    'scramble-detected': 'エラーまたはスクランブルのある録画しかありません',
    incomplete: '録画欠落のある録画しかありません',
};

/**
 * 録画 1 件の判定材料のうち、呼び出し側 (API 層) が実ファイルや録画結果から決める部分。
 * 放送局・開始時刻・放送回は SeriesRecordedRow から取る
 */
export interface CollectionRecordingStatus {
    /** 保存先ファイルが実在し、再生候補にできる */
    playable: boolean;
    /** RecordedQualityUtil.evaluateRecordedQuality() の結果 */
    qualityLevel: RecordedQualityLevel;
    videoFiles: SeriesRecordingCandidate['videoFiles'];
}

/** シリーズの話数 (series_episode) の必要な項目 */
export interface CollectionEpisodeRow {
    id: number;
    seasonNumber: number;
    episodeNumber: number | null;
    /** 放送日時 (ms)。分からなければ null */
    airedAt: number | null;
}

/** 放送回 (series_broadcast) の必要な項目。話数が決まらない放送は episodeId が null */
export interface CollectionBroadcastRow {
    episodeId: number | null;
    startAt: number;
}

export interface BuildSeriesCollectionInput {
    /** 作品に紐づく録画 (SeriesDB.listRecorded の順: 話数・放送開始時刻順)。保存先が無いものも含む */
    rows: SeriesRecordedRow[];
    episodes: CollectionEpisodeRow[];
    broadcasts: CollectionBroadcastRow[];
    /** recordedId → 保存先の有無と品質。ここに無い録画は保存先なし扱い */
    recordingStatus: ReadonlyMap<number, CollectionRecordingStatus>;
    /** シーズン番号 → 放送予定総話数。無いシーズンは総話数不明 */
    totalEpisodesBySeason?: Readonly<Record<number, number>>;
    /** 判定時刻 (ms) */
    now: number;
    /** 話数の枠の上限 (省略時 SERIES_COLLECTION_MAX_SLOTS) */
    maxSlots?: number;
}

/** 話数 1 枠 (API の SeriesCollectionEpisode から replacements を除いたもの) */
export interface SeriesCollectionSlot {
    seasonNumber: number | null;
    episodeNumber: number | null;
    episodeId: number | null;
    state: SeriesCollectionState;
    recordedCount: number;
    playableCount: number;
    bestRecordedId: number | null;
    listIndex: number | null;
    reasons: string[];
}

export interface SeriesCollectionBuildResult {
    slots: SeriesCollectionSlot[];
    truncated: boolean;
    summary: SeriesCollectionSummary;
}

/** 再放送候補の判定に使う EPG 番組の必要な項目 */
export interface FutureProgramCandidate {
    id: number;
    channelId: number;
    name: string;
    startAt: number;
    endAt: number;
}

interface LinkedRow {
    recordedId: number;
    channelId: number;
    startAt: number;
    episodeId: number | null;
    seasonNumber: number;
    episodeNumber: number | null;
    broadcastId: number | null;
}

interface GroupVerdict {
    state: SeriesCollectionState;
    bestRecordedId: number;
    bestLevel: RecordedQualityLevel;
    playableCount: number;
}

const slotKey = (seasonNumber: number, episodeNumber: number): string => `${seasonNumber}:${episodeNumber}`;

/**
 * 同じ話数に録画が 2 件以上ある話数の数。SeriesContinuity.duplicateEpisodes と同じ数え方 (話数番号が無い録画は数えない)。
 * SeriesContinuity を直接使わないのは、その欠番算出が放送予定総話数で枠を広げ、録画間隔からのペース推定で
 * 録画の無い話数まで際限なく列挙するため (録画どうしの間隔が短いと数十億件になる)
 * @param rows 録画行
 * @return 重複している話数の数
 */
function countDuplicateEpisodes(rows: LinkedRow[]): number {
    const perEpisode = new Map<string, number>();
    for (const row of rows) {
        if (row.episodeNumber === null) continue;
        const key = slotKey(row.seasonNumber, row.episodeNumber);
        perEpisode.set(key, (perEpisode.get(key) ?? 0) + 1);
    }
    return [...perEpisode.values()].filter(count => count >= 2).length;
}

/**
 * 同じ録画どうしが同じ放送かどうか。両方に放送回 ID があればそれで決め、無ければ同じ放送局で開始時刻が近いかで決める
 * @param a 録画 A
 * @param b 録画 B
 * @return 同じ放送とみなすなら true
 */
function isSameBroadcast(a: LinkedRow, b: LinkedRow): boolean {
    if (a.broadcastId !== null && b.broadcastId !== null) return a.broadcastId === b.broadcastId;
    return a.channelId === b.channelId && Math.abs(a.startAt - b.startAt) < SAME_BROADCAST_WINDOW_MS;
}

/**
 * 同じ話数に紐づく録画群から、その話数の状態を決める。
 * 最良候補は selectSeriesRecordings (録画品質の順) で決める。最良候補が品質異常なら quality-issue。
 * 最良候補が正常で、別の放送回に品質異常の録画もあるなら alternative、無ければ saved
 * @param rows 同じ話数の録画 (保存先の有無は statuses から引く)
 * @param byId recordedId → 録画行
 * @param statuses recordedId → 保存先と品質
 * @return 再生候補が 1 件も無いときは null
 */
function classifyGroup(
    rows: LinkedRow[],
    byId: ReadonlyMap<number, LinkedRow>,
    statuses: ReadonlyMap<number, CollectionRecordingStatus>,
): GroupVerdict | null {
    const candidates: SeriesRecordingCandidate[] = rows.map(row => {
        const status = statuses.get(row.recordedId);
        return {
            recordedId: row.recordedId,
            source: 'local',
            playable: status?.playable ?? false,
            online: true,
            qualityLevel: status?.qualityLevel ?? 'unknown',
            videoFiles: status?.videoFiles ?? [],
        };
    });
    const ranked = selectSeriesRecordings(candidates);
    if (ranked.length === 0) return null;
    const best = ranked[0];
    const playableCount = ranked.length;
    if (ISSUE_LEVELS.has(best.qualityLevel)) {
        if (ranked.some(candidate => candidate.qualityLevel === 'unknown')) {
            return { state: 'unknown', bestRecordedId: best.recordedId, bestLevel: best.qualityLevel, playableCount };
        }
        return { state: 'quality-issue', bestRecordedId: best.recordedId, bestLevel: best.qualityLevel, playableCount };
    }
    if (best.qualityLevel === 'unknown') {
        return { state: 'unknown', bestRecordedId: best.recordedId, bestLevel: best.qualityLevel, playableCount };
    }
    const bestRow = byId.get(best.recordedId)!;
    const hasOtherBroadcastIssue = ranked.some(
        candidate =>
            ISSUE_LEVELS.has(candidate.qualityLevel) && !isSameBroadcast(bestRow, byId.get(candidate.recordedId)!),
    );
    return {
        state: hasOtherBroadcastIssue ? 'alternative' : 'saved',
        bestRecordedId: best.recordedId,
        bestLevel: best.qualityLevel,
        playableCount,
    };
}

/**
 * 録画が無い話数 (または再生できる録画が無い話数) の状態。
 * 放送済みの根拠 (放送回・話数の放送日時が過去、または後続の話の録画がある) があれば missing、
 * 放送予定の未来分しか根拠が無ければ not-aired、どちらも無ければ unknown。
 * 放送予定の総話数だけを根拠に欠番にはしない (未放送の話を欠番と誤判定しないため)
 * @param evidence 放送済み・放送予定の根拠
 * @return 状態
 */
type GapState = Extract<SeriesCollectionState, 'missing' | 'not-aired' | 'unknown'>;
function gapState(evidence: { aired: boolean; future: boolean; precedesObserved: boolean }): GapState {
    if (evidence.aired) return 'missing';
    if (evidence.future) return 'not-aired';
    if (evidence.precedesObserved) return 'missing';
    return 'unknown';
}

const GAP_REASON: Record<GapState, string> = {
    missing: '放送済みと判定できますが、録画がありません',
    'not-aired': 'まだ放送されていないと判定できます',
    unknown: '放送済みかどうかを判定できる情報がありません',
};

function emptyCounts(): Record<SeriesCollectionState, number> {
    return { saved: 0, alternative: 0, 'quality-issue': 0, missing: 0, 'not-aired': 0, unknown: 0 };
}

/**
 * シリーズの話数ごとの収集状態を組み立てる (純粋関数。DB や実ファイルには触れない)。
 * - 枠は「話数番号」で作る。録画ファイル数ではなく話数を単位にする
 * - 枠の範囲は 1 〜 (総話数, 観測済みの最大話数, 登録済みの話数番号) の最大値。総話数が不明なら観測範囲だけ
 * - 状態の根拠は録画の品質 (品質)、放送回・話数の放送日時 (放送済み / 未放送)、後続話の録画の有無
 * @param input 判定材料
 * @return 話数の枠 (話数番号順、話数が不明な枠は最後)・切り詰め有無・集計
 */
export function buildSeriesCollection(input: BuildSeriesCollectionInput): SeriesCollectionBuildResult {
    const maxSlots = Math.max(1, Math.floor(input.maxSlots ?? SERIES_COLLECTION_MAX_SLOTS));
    const now = input.now;
    const linked: LinkedRow[] = input.rows.map(row => ({
        recordedId: Number(row.recordedId),
        channelId: Number(row.channelId),
        startAt: Number(row.startAt),
        episodeId: row.episodeId == null ? null : Number(row.episodeId),
        seasonNumber: Number(row.seasonNumber ?? 1),
        episodeNumber: row.episodeNumber == null ? null : Number(row.episodeNumber),
        broadcastId: row.broadcastId == null ? null : Number(row.broadcastId),
    }));
    const byId = new Map(linked.map(row => [row.recordedId, row]));

    // 話数番号ごとの録画 (話数が不明な録画は別に集める)
    const numbered = new Map<string, { season: number; number: number; rows: LinkedRow[] }>();
    const unknownRows: LinkedRow[] = [];
    for (const row of linked) {
        if (row.episodeNumber === null || !Number.isFinite(row.episodeNumber)) {
            unknownRows.push(row);
            continue;
        }
        const key = slotKey(row.seasonNumber, row.episodeNumber);
        const group = numbered.get(key) ?? { season: row.seasonNumber, number: row.episodeNumber, rows: [] };
        group.rows.push(row);
        numbered.set(key, group);
    }

    // 話数 (series_episode) は話数番号で引く。同じ話数番号が複数あれば最初の 1 件を使う
    const episodesByKey = new Map<string, CollectionEpisodeRow>();
    for (const episode of input.episodes) {
        if (episode.episodeNumber === null) continue;
        const key = slotKey(Number(episode.seasonNumber), Number(episode.episodeNumber));
        if (!episodesByKey.has(key)) episodesByKey.set(key, episode);
    }
    const startsByEpisodeId = new Map<number, number[]>();
    for (const broadcast of input.broadcasts) {
        if (broadcast.episodeId === null) continue;
        const episodeId = Number(broadcast.episodeId);
        startsByEpisodeId.set(episodeId, [...(startsByEpisodeId.get(episodeId) ?? []), Number(broadcast.startAt)]);
    }

    // 一覧 (GET /episodes) の並びを再現する: 録画のある話数を出現順に並べ、話数不明は最後
    const listPosition = new Map<number, number>();
    for (const row of linked) {
        if (row.episodeNumber === null || row.episodeId === null || listPosition.has(row.episodeId)) continue;
        listPosition.set(row.episodeId, listPosition.size);
    }

    // 枠の範囲: シーズンごとに 1 〜 上限。上限は総話数 / 観測済みの最大話数 / 登録済みの話数番号の最大値
    const seasons = new Set<number>();
    for (const group of numbered.values()) seasons.add(group.season);
    for (const episode of input.episodes) if (episode.episodeNumber !== null) seasons.add(Number(episode.seasonNumber));
    for (const season of Object.keys(input.totalEpisodesBySeason ?? {})) {
        if (Number.isInteger(Number(season))) seasons.add(Number(season));
    }
    const numbersBySeason = new Map<number, Set<number>>();
    const observedMaxBySeason = new Map<number, number>();
    for (const season of seasons) {
        const numbers = new Set<number>();
        let observedMax = 0;
        for (const group of numbered.values()) {
            if (group.season !== season) continue;
            numbers.add(group.number);
            observedMax = Math.max(observedMax, group.number);
        }
        let registeredMax = 0;
        for (const episode of input.episodes) {
            if (episode.episodeNumber === null || Number(episode.seasonNumber) !== season) continue;
            const value = Number(episode.episodeNumber);
            numbers.add(value);
            if (Number.isInteger(value)) registeredMax = Math.max(registeredMax, value);
        }
        const total = input.totalEpisodesBySeason?.[season];
        const totalMax = typeof total === 'number' && total > 0 ? Math.floor(total) : 0;
        const upper = Math.min(
            SERIES_COLLECTION_MAX_EPISODE_NUMBER,
            Math.max(totalMax, Math.floor(observedMax), registeredMax),
        );
        for (let n = 1; n <= upper; n++) numbers.add(n);
        numbersBySeason.set(season, numbers);
        observedMaxBySeason.set(season, observedMax);
    }

    const numberedSlots: SeriesCollectionSlot[] = [];
    const sortedSeasons = [...seasons].sort((a, b) => a - b);
    for (const season of sortedSeasons) {
        const numbers = [...(numbersBySeason.get(season) ?? [])].sort((a, b) => a - b);
        const observedMax = observedMaxBySeason.get(season) ?? 0;
        for (const number of numbers) {
            const key = slotKey(season, number);
            const groupRows = numbered.get(key)?.rows ?? [];
            const episode = episodesByKey.get(key);
            const episodeId = episode ? Number(episode.id) : (groupRows[0]?.episodeId ?? null);
            const starts = episodeId === null ? [] : (startsByEpisodeId.get(episodeId) ?? []);
            const airedAt = episode?.airedAt == null ? null : Number(episode.airedAt);
            const aired = (airedAt !== null && airedAt <= now) || starts.some(startAt => startAt <= now);
            const future = (airedAt !== null && airedAt > now) || starts.some(startAt => startAt > now);
            const precedesObserved = number < observedMax;
            const listIndex = groupRows.length > 0 && episodeId !== null ? (listPosition.get(episodeId) ?? null) : null;

            const verdict = groupRows.length > 0 ? classifyGroup(groupRows, byId, input.recordingStatus) : null;
            if (verdict !== null) {
                numberedSlots.push({
                    seasonNumber: season,
                    episodeNumber: number,
                    episodeId,
                    state: verdict.state,
                    recordedCount: groupRows.length,
                    playableCount: verdict.playableCount,
                    bestRecordedId: verdict.bestRecordedId,
                    listIndex,
                    reasons: reasonsOf(verdict.state, verdict.bestLevel),
                });
                continue;
            }
            // 録画が無い (または保存先が無く再生できない) 話数
            const state = gapState({ aired, future, precedesObserved });
            const reasons: string[] = [];
            if (groupRows.length > 0) reasons.push('紐付く録画の保存先が見つからないか、再生できません');
            if (state === 'missing' && !aired && precedesObserved) {
                reasons.push('後続の話の録画があるため、放送済みとみなしています');
            }
            reasons.push(GAP_REASON[state]);
            numberedSlots.push({
                seasonNumber: season,
                episodeNumber: number,
                episodeId,
                state,
                recordedCount: groupRows.length,
                playableCount: 0,
                bestRecordedId: null,
                listIndex,
                reasons,
            });
        }
    }

    // 話数が不明な録画は 1 枠にまとめ、状態は常に unknown
    const slots: SeriesCollectionSlot[] = [...numberedSlots];
    if (unknownRows.length > 0) {
        const verdict = classifyGroup(unknownRows, byId, input.recordingStatus);
        slots.push({
            seasonNumber: null,
            episodeNumber: null,
            episodeId: null,
            state: 'unknown',
            recordedCount: unknownRows.length,
            playableCount: verdict?.playableCount ?? 0,
            bestRecordedId: verdict?.bestRecordedId ?? null,
            listIndex: listPosition.size,
            reasons: ['話数が特定できていない録画です'],
        });
    }

    const counts = emptyCounts();
    for (const slot of slots) counts[slot.state] += 1;

    // 切り詰め: 話数不明の枠は必ず残す
    const unknownSlot = unknownRows.length > 0 ? slots[slots.length - 1] : null;
    const truncated = slots.length > maxSlots;
    const kept = truncated
        ? [...numberedSlots.slice(0, maxSlots - (unknownSlot ? 1 : 0)), ...(unknownSlot ? [unknownSlot] : [])]
        : slots;

    const summary: SeriesCollectionSummary = {
        normalEpisodes: counts.saved + counts.alternative,
        missingEpisodes: counts.missing,
        qualityIssueEpisodes: counts['quality-issue'],
        notAiredEpisodes: counts['not-aired'],
        unknownEpisodes: counts.unknown,
        episodeCount: numberedSlots.length,
        recordedCount: linked.length,
        duplicateEpisodeCount: countDuplicateEpisodes(linked),
        counts,
    };
    return { slots: kept, truncated, summary };
}

/**
 * 状態に応じた説明文 (録画がある話数)
 * @param state 状態
 * @param bestLevel 最良候補の品質レベル
 * @return 説明文の配列
 */
function reasonsOf(state: SeriesCollectionState, bestLevel: RecordedQualityLevel): string[] {
    if (state === 'unknown') return ['録画品質を判定する情報が不足しています'];
    if (state === 'quality-issue') return [ISSUE_REASON[bestLevel] ?? '品質に問題のある録画しかありません'];
    if (state === 'alternative') {
        return ['品質に問題のある録画もありますが、正常な別放送回の録画を最良候補にしています'];
    }
    return [];
}

/**
 * 品質異常の話数について、EPG の将来番組から同じ作品・同じ話数の再放送候補を選ぶ。
 * 作品名は正規化済みの値で、話数番号は完全一致で比べる (話数が書かれていない番組は候補にしない)。
 * 予約や取り込みは行わず、候補を返すだけにする
 * @param programs 作品名で検索した EPG 番組
 * @param normalizedTitle シリーズの正規化タイトル
 * @param episodeNumber 話数番号
 * @param now 判定時刻 (ms)
 * @param seasonNumber 対象シーズン
 * @return 開始時刻の早い順の候補 (最大 SERIES_COLLECTION_MAX_REPLACEMENTS 件)
 */
export function pickReplacementCandidates(
    programs: readonly FutureProgramCandidate[],
    normalizedTitle: string,
    episodeNumber: number,
    now: number,
    seasonNumber = 1,
): SeriesCollectionReplacement[] {
    return programs
        .map(program => ({ program, startAt: Number(program.startAt) }))
        .filter(({ startAt }) => startAt > now)
        .filter(({ program }) => {
            const parsed = parseSeriesInfo(program.name);
            return (
                parsed.normalizedTitle === normalizedTitle &&
                parsed.episodeNumber === episodeNumber &&
                parsed.seasonNumber === seasonNumber
            );
        })
        .sort((a, b) => a.startAt - b.startAt)
        .slice(0, SERIES_COLLECTION_MAX_REPLACEMENTS)
        .map(({ program, startAt }) => ({
            programId: Number(program.id),
            channelId: Number(program.channelId),
            name: program.name,
            startAt,
            endAt: Number(program.endAt),
        }));
}
