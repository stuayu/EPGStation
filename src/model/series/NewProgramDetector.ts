/**
 * 新番組の検出 (C5)。保存済みの番組表・放送回だけで判定する純粋関数 (DB・外部への問い合わせはしない)。
 *
 * - 番組表の番組名に「[新]」(EIT の新番組記号) が付いたもの、または保存済みの放送回で
 *   しょぼいカレンダーの初回放送 (airType = 'first') のものを候補にする
 * - 候補は放送の時間窓 [from, to) に入るものだけ。番組名は normalizeSeriesTitle() で照合キーにし、
 *   同じ作品は 1 件にまとめる (最も早い放送を代表にする)
 * - ルールの検索語は displaySeriesTitle() で作る。ルールは自動では作らず、画面が検索画面 (ルール作成の下書き) を開いて利用者が確認してから登録する
 *
 * import は同じ series フォルダの正規化関数だけにする (Node の node --test から直接読めるように)。
 */
import { displaySeriesTitle, normalizeSeriesTitle } from './SeriesNormalizer';

/** EIT の新番組記号を文字列へ変換した表記 (src/util/StrUtil.ts の変換表と一致させる) */
export const NEW_PROGRAM_MARKER = '[新]';

/** 候補にする放送開始の時間窓 (今から 7 日先まで) */
export const NEW_PROGRAM_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** 放送が始まった直後の番組も一覧に残す猶予 */
export const NEW_PROGRAM_LOOKBACK_MS = 60 * 60 * 1000;

export type NewProgramSource = 'marker' | 'syobocal';

export interface NewProgramProgramInput {
    programId: number;
    channelId: number;
    name: string;
    startAt: number;
    endAt: number;
}

export interface NewProgramBroadcastInput {
    seriesId: number;
    seriesTitle: string;
    channelId: number;
    startAt: number;
    airType: string;
}

export interface NewProgramCandidate {
    // 照合キー (同じ作品をまとめるため)
    key: string;
    // 表示・ルールの検索語
    title: string;
    keyword: string;
    // 代表の放送 (最も早い放送)
    programId: number | null;
    channelId: number;
    channelName: string | null;
    startAt: number;
    // 保存済みのシリーズと結び付く場合だけ入る
    seriesId: number | null;
    sources: NewProgramSource[];
}

export interface DetectNewProgramsInput {
    now: number;
    programs: readonly NewProgramProgramInput[];
    broadcasts: readonly NewProgramBroadcastInput[];
    // 放送局 ID → 放送局名 (保存済みの局一覧にある局だけ)
    channelNames: ReadonlyMap<number, string>;
    windowMs?: number;
}

const isInWindow = (startAt: number, from: number, to: number): boolean => startAt >= from && startAt < to;

/**
 * 新番組の候補を、放送開始の早い順に並べて返す
 * @param input 現在時刻・番組表・放送回・局名
 * @return 同じ作品を 1 件にまとめた候補
 */
export function detectNewPrograms(input: DetectNewProgramsInput): NewProgramCandidate[] {
    const windowMs = input.windowMs ?? NEW_PROGRAM_WINDOW_MS;
    const from = input.now - NEW_PROGRAM_LOOKBACK_MS;
    const to = input.now + windowMs;
    const groups = new Map<string, NewProgramCandidate>();

    const add = (candidate: NewProgramCandidate): void => {
        const current = groups.get(candidate.key);
        if (current === undefined) {
            groups.set(candidate.key, candidate);
            return;
        }
        // 代表は最も早い放送。出所と結び付いたシリーズは欠けていれば補う
        const earlier = candidate.startAt < current.startAt ? candidate : current;
        const sources = [...new Set<NewProgramSource>([...current.sources, ...candidate.sources])];
        groups.set(candidate.key, {
            ...earlier,
            sources,
            seriesId: earlier.seriesId ?? current.seriesId ?? candidate.seriesId,
        });
    };

    for (const program of input.programs) {
        if (!program.name.includes(NEW_PROGRAM_MARKER) || !isInWindow(program.startAt, from, to)) continue;
        const key = normalizeSeriesTitle(program.name);
        const title = displaySeriesTitle(program.name);
        if (key === '' || title === '') continue;
        add({
            key,
            title,
            keyword: title,
            programId: program.programId,
            channelId: program.channelId,
            channelName: input.channelNames.get(program.channelId) ?? null,
            startAt: program.startAt,
            seriesId: null,
            sources: ['marker'],
        });
    }

    for (const broadcast of input.broadcasts) {
        if (broadcast.airType !== 'first' || !isInWindow(broadcast.startAt, from, to)) continue;
        const key = normalizeSeriesTitle(broadcast.seriesTitle);
        const title = displaySeriesTitle(broadcast.seriesTitle);
        if (key === '' || title === '') continue;
        add({
            key,
            title,
            keyword: title,
            programId: null,
            channelId: broadcast.channelId,
            channelName: input.channelNames.get(broadcast.channelId) ?? null,
            startAt: broadcast.startAt,
            seriesId: broadcast.seriesId,
            sources: ['syobocal'],
        });
    }

    return [...groups.values()].sort((a, b) => a.startAt - b.startAt || a.title.localeCompare(b.title, 'ja'));
}
