import * as apid from '../../../../../api';

/**
 * キャプチャライブラリの画面が使う純粋関数 (フィルタ → API の条件、日付、表示名、録画への遷移先)。
 * Vue や DOM には依存させない (テストで直接読めるように)
 */

export type CaptureLibraryMode = 'all' | 'series' | 'program' | 'episode';

export interface CaptureFilterState {
    title: string;
    seriesTitle: string;
    channelName: string;
    captionText: string;
    tag: string;
    favoriteOnly: boolean;
    // 'YYYY-MM-DD' (JST)。空は未指定
    capturedFrom: string;
    capturedTo: string;
    broadcastFrom: string;
    broadcastTo: string;
    sort: apid.CaptureSortKey;
    order: 'asc' | 'desc';
    // アルバムから開いたときの完全一致条件
    album: apid.CaptureAlbumItem | null;
}

export const CAPTURE_PAGE_SIZE = 48;

export const createDefaultCaptureFilter = (): CaptureFilterState => ({
    title: '',
    seriesTitle: '',
    channelName: '',
    captionText: '',
    tag: '',
    favoriteOnly: false,
    capturedFrom: '',
    capturedTo: '',
    broadcastFrom: '',
    broadcastTo: '',
    sort: 'capturedAt',
    order: 'desc',
    album: null,
});

// JST の 1 日の始まり・終わり (UNIX ms)。形式が違えば undefined
const JST_OFFSET = '+09:00';
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

export const parseJstDayStartMs = (value: string): number | undefined => {
    if (DATE_PATTERN.test(value) === false) return undefined;
    const ms = Date.parse(`${value}T00:00:00${JST_OFFSET}`);

    return Number.isNaN(ms) === true ? undefined : ms;
};

export const parseJstDayEndMs = (value: string): number | undefined => {
    const start = parseJstDayStartMs(value);

    return start === undefined ? undefined : start + 24 * 60 * 60 * 1000 - 1;
};

const trimToUndefined = (value: string): string | undefined => {
    const trimmed = value.trim();

    return trimmed.length === 0 ? undefined : trimmed;
};

/**
 * アルバムの 1 件を開くための完全一致条件へ直す
 * @param album: apid.CaptureAlbumItem
 * @return Partial<apid.CaptureListOption>
 */
export const resolveAlbumListOption = (album: apid.CaptureAlbumItem): Partial<apid.CaptureListOption> => {
    if (album.by === 'program') {
        return album.title === null ? {} : { titleExact: album.title };
    }
    if (album.by === 'episode') {
        return {
            seriesTitleExact: album.seriesTitle ?? undefined,
            episodeNumber: album.episodeNumber ?? undefined,
        };
    }

    return album.seriesTitle === null ? {} : { seriesTitleExact: album.seriesTitle };
};

/**
 * 画面のフィルタを API の検索条件へ直す。空の条件は送らない
 * @param filter: CaptureFilterState
 * @param offset: number
 * @param limit: number
 * @return apid.CaptureListOption
 */
export const toCaptureListOption = (filter: CaptureFilterState, offset: number, limit: number = CAPTURE_PAGE_SIZE): apid.CaptureListOption => {
    const option: apid.CaptureListOption = {
        sort: filter.sort,
        order: filter.order,
        offset: offset,
        limit: limit,
    };
    const title = trimToUndefined(filter.title);
    if (title !== undefined) option.title = title;
    const seriesTitle = trimToUndefined(filter.seriesTitle);
    if (seriesTitle !== undefined) option.seriesTitle = seriesTitle;
    const channelName = trimToUndefined(filter.channelName);
    if (channelName !== undefined) option.channelName = channelName;
    const captionText = trimToUndefined(filter.captionText);
    if (captionText !== undefined) option.captionText = captionText;
    const tag = trimToUndefined(filter.tag);
    if (tag !== undefined) option.tag = tag;
    if (filter.favoriteOnly === true) option.favorite = true;

    const capturedFrom = parseJstDayStartMs(filter.capturedFrom);
    if (capturedFrom !== undefined) option.capturedFrom = capturedFrom;
    const capturedTo = parseJstDayEndMs(filter.capturedTo);
    if (capturedTo !== undefined) option.capturedTo = capturedTo;
    const broadcastFrom = parseJstDayStartMs(filter.broadcastFrom);
    if (broadcastFrom !== undefined) option.broadcastFrom = broadcastFrom;
    const broadcastTo = parseJstDayEndMs(filter.broadcastTo);
    if (broadcastTo !== undefined) option.broadcastTo = broadcastTo;

    if (filter.album !== null) Object.assign(option, resolveAlbumListOption(filter.album));

    return option;
};

/**
 * 撮影位置から録画を開く遷移先を作る。位置は確定したものだけ付ける
 * @param target: apid.CaptureWatchTarget
 * @return { path: string; query: Record<string, string> }
 */
export const buildCaptureWatchRoute = (target: apid.CaptureWatchTarget): { path: string; query: Record<string, string> } => {
    const query: Record<string, string> = { recordedId: String(target.recordedId) };
    if (target.videoFileId !== null) query.videoId = String(target.videoFileId);
    if (target.playbackPosition !== null && Number.isFinite(target.playbackPosition) === true && target.playbackPosition >= 0) {
        query.position = String(Math.floor(target.playbackPosition));
    }

    return { path: '/recorded/watch', query };
};

/**
 * 撮影日時を JST の表示 (YYYY/MM/DD HH:mm) にする
 * @param ms: number UNIX ms
 * @return string
 */
export const formatCaptureDateTime = (ms: number | null): string => {
    if (ms === null || Number.isFinite(ms) === false) return '-';
    const jst = new Date(ms + 9 * 60 * 60 * 1000);
    const pad = (n: number): string => String(n).padStart(2, '0');

    return `${jst.getUTCFullYear()}/${pad(jst.getUTCMonth() + 1)}/${pad(jst.getUTCDate())} ${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())}`;
};

/**
 * 一覧に出す 1 行の見出し (番組名 → シリーズ名 → 局名 の順で、無ければ次を使う)
 * @param item: apid.CaptureItem
 * @return string
 */
export const buildCaptureTitleLabel = (item: Pick<apid.CaptureItem, 'title' | 'seriesTitle' | 'channelName' | 'id'>): string => {
    return item.title ?? item.seriesTitle ?? item.channelName ?? `キャプチャ ${item.id}`;
};

/**
 * ダウンロード時のファイル名 (撮影日時 + id)。Windows で使えない文字は含めない
 * @param item: apid.CaptureItem
 * @return string
 */
export const buildCaptureDownloadName = (item: Pick<apid.CaptureItem, 'id' | 'mimeType' | 'capturedAt'>): string => {
    const jst = new Date(item.capturedAt + 9 * 60 * 60 * 1000);
    const pad = (n: number): string => String(n).padStart(2, '0');
    const stamp = `${jst.getUTCFullYear()}${pad(jst.getUTCMonth() + 1)}${pad(jst.getUTCDate())}-${pad(jst.getUTCHours())}${pad(jst.getUTCMinutes())}${pad(jst.getUTCSeconds())}`;
    const extension = item.mimeType === 'image/png' ? 'png' : 'jpg';

    return `capture_${stamp}_${item.id}.${extension}`;
};

/**
 * 選択状態の切り替え (未選択なら追加、選択済みなら外す)
 * @param selected: number[]
 * @param id: number
 * @return number[]
 */
export const toggleCaptureSelection = (selected: number[], id: number): number[] => {
    return selected.includes(id) === true ? selected.filter(value => value !== id) : [...selected, id];
};
