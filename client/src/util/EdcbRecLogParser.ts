/**
 * EDCB の録画中ログ (録画結果の errInfo) を解析する純粋関数。
 *
 * errInfo には録画中の品質サンプル (時刻つき Drop / Scramble / Signal)、
 * PID ごとの集計表、最後に使った BonDriver 名が書かれ、それ以外の行は
 * EDCB が出したエラーメッセージなどになる。ブラウザでも Node の変換ローダー
 * (test/support/clientTsLoader) からも読めるよう、import は持たず
 * 名前でエクスポートする純粋関数だけをおく。
 */

/** 時刻つきの品質サンプル 1 件。時刻は文字列のまま保持する */
export interface EdcbRecLogSample {
    /** 例: 2026-12-12 08:33:17 */
    time: string;
    /** ここまでの累計ドロップ数 */
    drop: number;
    /** ここまでの累計スクランブル数 */
    scramble: number;
    /** 信号強度 (無い行は null) */
    signal: number | null;
}

/** PID ごとの集計 1 行 */
export interface EdcbRecLogPid {
    /** 例: 0x0000 (原文のまま) */
    pid: string;
    /** 受信総数 */
    total: number;
    /** ドロップ数 */
    drop: number;
    /** スクランブル数 */
    scramble: number;
    /** 名前 (空・日本語・空白含む可有) */
    name: string;
}

/** errInfo 全体の解析結果 */
export interface EdcbRecLog {
    samples: EdcbRecLogSample[];
    pids: EdcbRecLogPid[];
    /** 使用 BonDriver 名 (無ければ null) */
    bonDriver: string | null;
    /** 上記以外の行 (エラーメッセージなど) */
    others: string[];
}

// 時刻は 2026-12-12 08:33:17 / 2026/12/12 08:33:17 の両方を受け、秒の端数は任意
const SAMPLE_RE = /^(\d{4}[-/]\d{2}[-/]\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?)\s+Drop:\s*(\d+)\s+Scramble:\s*(\d+)(?:\s+Signal:\s*(-?\d+(?:\.\d+)?))?\s*$/;
// PID 行は末尾の名前が空・空白含む・日本語でもよい
const PID_RE = /^PID:\s*(0[xX][0-9A-Fa-f]+)\s+Total:\s*(\d+)\s+Drop:\s*(\d+)\s+Scramble:\s*(\d+)\s*(.*)$/;
const BON_DRIVER_RE = /^使用BonDriver\s*:\s*(\S.*)$/;

/**
 * errInfo 文字列を解析する。空文字でも数値でない行でも例外を投げず、
 * 読めた分だけ返す。行は空行を除外し、各種別に振り分ける
 * @param text: string
 * @return EdcbRecLog
 */
export const parseEdcbRecLog = (text: string): EdcbRecLog => {
    const log: EdcbRecLog = { samples: [], pids: [], bonDriver: null, others: [] };

    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line === '') continue;

        const pidMatch = PID_RE.exec(line);
        if (pidMatch !== null) {
            log.pids.push({
                pid: pidMatch[1],
                total: Number(pidMatch[2]),
                drop: Number(pidMatch[3]),
                scramble: Number(pidMatch[4]),
                name: pidMatch[5].trim(),
            });
            continue;
        }

        const sampleMatch = SAMPLE_RE.exec(line);
        if (sampleMatch !== null) {
            log.samples.push({
                time: sampleMatch[1],
                drop: Number(sampleMatch[2]),
                scramble: Number(sampleMatch[3]),
                signal: sampleMatch[4] === undefined ? null : Number(sampleMatch[4]),
            });
            continue;
        }

        const bonMatch = BON_DRIVER_RE.exec(line);
        if (bonMatch !== null) {
            log.bonDriver = bonMatch[1].trim();
            continue;
        }

        log.others.push(line);
    }

    return log;
};

/** サンプル間の増加量 1 件 */
export interface EdcbRecLogDelta {
    time: string;
    dropDelta: number;
    scrambleDelta: number;
    signal: number | null;
}

/**
 * 累計のドロップ/スクランブルからサンプル間の増加量を出す。
 * 最初のサンプルは累計をそのまま出し、以降は前サンプルとの差。
 * 差が負 (カウンタのリセット) の場合は 0
 * @param samples: readonly EdcbRecLogSample[]
 * @return EdcbRecLogDelta[]
 */
export const buildEdcbRecLogDeltas = (samples: readonly EdcbRecLogSample[]): EdcbRecLogDelta[] => {
    const deltas: EdcbRecLogDelta[] = [];
    let prevDrop = 0;
    let prevScramble = 0;

    for (let i = 0; i < samples.length; i += 1) {
        const sample = samples[i];
        const dropDelta = i === 0 ? sample.drop : Math.max(sample.drop - prevDrop, 0);
        const scrambleDelta = i === 0 ? sample.scramble : Math.max(sample.scramble - prevScramble, 0);

        deltas.push({ time: sample.time, dropDelta, scrambleDelta, signal: sample.signal });
        prevDrop = sample.drop;
        prevScramble = sample.scramble;
    }

    return deltas;
};

/**
 * ドロップのある PID をドロップの多い順に最大 limit 件返す。
 * 渡された配列は書き換えない
 * @param pids: readonly EdcbRecLogPid[]
 * @param limit: number
 * @return EdcbRecLogPid[]
 */
export const pickEdcbRecLogDropPids = (pids: readonly EdcbRecLogPid[], limit: number): EdcbRecLogPid[] => {
    const size = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
    if (size === 0) return [];

    return pids
        .filter(pid => pid.drop > 0)
        .sort((a, b) => b.drop - a.drop)
        .slice(0, size);
};

/** 品質サンプルの要約 */
export interface EdcbRecLogSummary {
    signalMin: number | null;
    signalMax: number | null;
    /** 小数 2 桁に丸めた平均 (信号が 1 件も無ければ null) */
    signalAvg: number | null;
    finalDrop: number;
    finalScramble: number;
}

/**
 * 品質サンプルの要約。信号の最小/最大/平均 (null を除く。無ければ null) と、
 * 最終サンプルのドロップ/スクランブルを返す。サンプルが無ければ全部 0 / null
 * @param log: EdcbRecLog
 * @return EdcbRecLogSummary
 */
export const summarizeEdcbRecLog = (log: EdcbRecLog): EdcbRecLogSummary => {
    let signalMin: number | null = null;
    let signalMax: number | null = null;
    let signalSum = 0;
    let signalCount = 0;

    for (const sample of log.samples) {
        if (sample.signal === null) continue;
        signalSum += sample.signal;
        signalCount += 1;
        if (signalMin === null || sample.signal < signalMin) signalMin = sample.signal;
        if (signalMax === null || sample.signal > signalMax) signalMax = sample.signal;
    }

    const last = log.samples.length > 0 ? log.samples[log.samples.length - 1] : null;

    return {
        signalMin,
        signalMax,
        signalAvg: signalCount > 0 ? Math.round((signalSum / signalCount) * 100) / 100 : null,
        finalDrop: last !== null ? last.drop : 0,
        finalScramble: last !== null ? last.scramble : 0,
    };
};
