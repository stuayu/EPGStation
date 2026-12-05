/** 1 つの字幕 (ARIB 字幕の PES)。start / end はネイティブ映像の再生時刻 (秒) */
export interface NativeSubtitleCue {
    start: number;
    end: number;
    data: Uint8Array;
}

/** ID3 の PRIV フレームの中身 (owner と、その後ろの private data) */
export interface Id3PrivPayload {
    owner: string;
    data: Uint8Array;
}

/**
 * ID3 の PRIV フレームの中身 (`owner` + 0x00 + private data) を分ける。
 * サーバーは owner を `aribb24.js` にして、ARIB 字幕の PES を private data へ入れる。
 * @param payload: Uint8Array PRIV フレームの中身 (フレームのヘッダは含まない)
 * @return 分けた結果。0x00 が無い (owner の終わりが無い) ときは null
 */
export function parseId3PrivPayload(payload: Uint8Array): Id3PrivPayload | null {
    const end = payload.indexOf(0);
    if (end < 0) return null;
    let owner = '';
    for (let i = 0; i < end; i++) owner += String.fromCharCode(payload[i]);

    return { owner, data: payload.subarray(end + 1) };
}

/** ID3 のサイズ (各バイトの下位 7 bit を上位から並べた値) を読む */
function readId3Size(bytes: Uint8Array, begin: number): number {
    let size = 0;
    for (let i = begin; i < begin + 4; i++) size = (size << 7) | (bytes[i] & 0x7f);

    return size;
}

/**
 * ネイティブから届いた timed metadata の中身から、ID3 PRIV の中身 (owner + 0x00 + private data) を取り出す。
 * iOS (AVPlayer) は PRIV フレームの中身だけを渡し、Android (ExoPlayer) は emsg の ID3 タグ全体を渡すことがあるため、
 * 先頭が "ID3" ならタグとして PRIV フレームを集め、そうでなければ中身そのものとして返す。
 * @param bytes: Uint8Array timed metadata の中身
 * @return PRIV の中身の一覧
 */
export function extractPrivPayloads(bytes: Uint8Array): Uint8Array[] {
    const isTag = bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
    if (!isTag) return [bytes];
    const results: Uint8Array[] = [];
    const tagEnd = Math.min(bytes.length, 10 + readId3Size(bytes, 6));
    let position = 10;
    while (position + 10 <= tagEnd) {
        const name = String.fromCharCode(bytes[position], bytes[position + 1], bytes[position + 2], bytes[position + 3]);
        const size = readId3Size(bytes, position + 4);
        const bodyStart = position + 10;
        const bodyEnd = bodyStart + size;
        if (bodyEnd > tagEnd || size === 0) break;
        if (name === 'PRIV') results.push(bytes.subarray(bodyStart, bodyEnd));
        position = bodyEnd;
    }

    return results;
}

/** base64 を Uint8Array へ戻す。不正な文字列は null */
export function decodeBase64(base64: string): Uint8Array | null {
    try {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

        return bytes;
    } catch (_err) {
        return null;
    }
}

/**
 * 字幕を表示時刻順に持ち、ある再生時刻に表示すべき字幕を返す。
 * 古い字幕 (現在時刻より十分前に終わったもの) と、件数の上限を超えた分は捨てる。
 */
export class NativeSubtitleCueStore {
    /** これより古い (現在時刻 - 値 より前に終わった) 字幕は捨てる (秒)。巻き戻しに備えて少し残す */
    public static readonly KEEP_BEHIND_SEC = 30;
    /** 持てる字幕の件数の上限 */
    public static readonly MAX_CUES = 300;

    private cues: NativeSubtitleCue[] = [];

    public get size(): number {
        return this.cues.length;
    }

    /**
     * 字幕を足す。同じ開始時刻の字幕は置き換える (再送された同じ字幕で重複させない)。
     * @param cue 字幕
     */
    public add(cue: NativeSubtitleCue): void {
        if (!Number.isFinite(cue.start) || !(cue.end >= cue.start)) return;
        const same = this.cues.findIndex(item => item.start === cue.start);
        if (same >= 0) this.cues.splice(same, 1);
        this.cues.push(cue);
        this.cues.sort((a, b) => a.start - b.start);
        while (this.cues.length > NativeSubtitleCueStore.MAX_CUES) this.cues.shift();
    }

    /**
     * 再生時刻に表示すべき字幕を返す。開始時刻が現在以前で、終了時刻が現在以後のもののうち、最も新しいもの。
     * @param time 再生時刻 (秒)
     * @return 字幕。無ければ null
     */
    public activeAt(time: number): NativeSubtitleCue | null {
        for (let i = this.cues.length - 1; i >= 0; i--) {
            const cue = this.cues[i];
            if (cue.start <= time && time <= cue.end) return cue;
            if (cue.start < time - NativeSubtitleCueStore.KEEP_BEHIND_SEC) break;
        }

        return null;
    }

    /**
     * 現在時刻より十分前に終わった字幕を捨てる。
     * @param time 再生時刻 (秒)
     */
    public prune(time: number): void {
        const limit = time - NativeSubtitleCueStore.KEEP_BEHIND_SEC;
        this.cues = this.cues.filter(cue => cue.end >= limit);
    }

    /** すべて捨てる (配信の作り直し・シーク後など、時刻の基準が変わるとき) */
    public clear(): void {
        this.cues = [];
    }
}

/** 放送の映像面の縦横比 */
const SUBTITLE_ASPECT = 16 / 9;

/**
 * 映像枠の中で 16:9 の映像が表示される範囲 (中央寄せ、枠に収まる最大) を求める。
 * @param width 映像枠の幅 (CSS px)
 * @param height 映像枠の高さ (CSS px)
 * @return 表示範囲の左上と大きさ (CSS px)
 */
export function fitSubtitleBox(width: number, height: number): { left: number; top: number; width: number; height: number } {
    const boxWidth = Math.min(width, height * SUBTITLE_ASPECT);
    const boxHeight = boxWidth / SUBTITLE_ASPECT;

    return { left: (width - boxWidth) / 2, top: (height - boxHeight) / 2, width: boxWidth, height: boxHeight };
}
