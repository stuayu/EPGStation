import type { BaseVideoParam, ExternalDlnaParam } from '../components/video/ViedoParam';

/**
 * 外部機器 (DLNA) の録画を視聴画面で扱うための純粋関数群。
 * 通常録画 (videoFileId / recordedId) と識別子を混ぜないことが目的。I/O と Node API を使わない。
 */

/** 視聴画面の URL のクエリ (/dlna/watch?deviceId=&itemId=&resource=&title=) を読んだ結果 */
export interface ExternalDlnaTarget {
    deviceId: number;
    itemId: number;
    /** 未指定なら再生可否応答から既定リソースを選ぶ */
    resource: number | null;
    title: string;
}

export type ExternalDlnaPlaybackTarget = Omit<ExternalDlnaTarget, 'resource'> & { resource: number };
export type ExternalDlnaWebPlaybackType = 'normal' | 'mpegts' | 'mpeg2toh264';

/** 表示用の録画名の上限 (URL が長くなりすぎないように切る) */
const TITLE_MAX_LENGTH = 200;

/**
 * 視聴 URL のクエリを読む。ID・リソース番号は正の整数だけ通す。title は省略可 (無ければ「外部録画」)
 * @param query: Record<string, unknown> vue-router の route.query
 * @return ExternalDlnaTarget | null 不正なら null
 */
export const parseExternalDlnaQuery = (query: Record<string, unknown>): ExternalDlnaTarget | null => {
    const deviceId = parsePositiveInteger(query.deviceId);
    const itemId = parsePositiveInteger(query.itemId);
    const hasResource = Object.hasOwn(query, 'resource');
    const resource = hasResource === true ? parsePositiveInteger(query.resource) : null;
    if (deviceId === null || itemId === null || (hasResource === true && resource === null)) {
        return null;
    }

    const rawTitle = firstString(query.title);
    const title = rawTitle === null || rawTitle.trim() === '' ? '外部録画' : rawTitle.trim().slice(0, TITLE_MAX_LENGTH);

    return { deviceId, itemId, resource, title };
};

/**
 * 外部録画の VideoParam を作る。通常録画の識別子 (videoFileId / recordedId) は含めない
 * @param target: ExternalDlnaPlaybackTarget
 * @param src: string 配信 URL (buildDlnaStreamPath の結果)
 * @return ExternalDlnaParam
 */
export const buildExternalDlnaParam = (
    target: ExternalDlnaPlaybackTarget,
    src: string,
    mimeType: string | null = null,
    startMs: number | null = null,
    videoCodec: string | null = null,
): ExternalDlnaParam => {
    return {
        type: 'ExternalDlna',
        deviceId: String(target.deviceId),
        itemId: String(target.itemId),
        resource: target.resource,
        src: src,
        title: target.title,
        mimeType,
        startMs,
        videoCodec,
    };
};

/** 機器が広告した映像コーデックが MPEG-2 か (MPEG-2 / MPEG2 / mpeg2video などの表記を受ける) */
export const isMpeg2VideoCodec = (videoCodec: string | null | undefined): boolean => {
    return typeof videoCodec === 'string' && /mpeg-?2/i.test(videoCodec);
};

/**
 * ブラウザでの再生方式を選ぶ。MPEG-TS と明示された DLNA MIME 型は mpegts.js へ渡す。
 * ただしブラウザは MPEG-2 の映像を復号できず、そのままでは映像が黒くなるため、MPEG-2 のときは端末側で H.264 へ変換する
 * (録画の Original MPEG-2 と同じ mpeg2toh264)。端末が変換に対応していなければ従来どおり mpegts.js へ渡す。
 * @param mimeType 機器が広告した動画 MIME 型
 * @param videoCodec 機器が広告した映像コーデック
 * @param mpeg2ToH264Supported 端末が mpeg2toh264 に対応しているか
 */
export const getExternalDlnaWebPlaybackType = (
    mimeType: string | null,
    videoCodec: string | null = null,
    mpeg2ToH264Supported = false,
): ExternalDlnaWebPlaybackType => {
    const normalized = typeof mimeType === 'string' ? mimeType.split(';', 1)[0].trim().toLowerCase() : '';
    if (['video/mp2t', 'video/mpeg-ts', 'video/vnd.dlna.mpeg-tts'].includes(normalized) === false) return 'normal';

    return mpeg2ToH264Supported === true && isMpeg2VideoCodec(videoCodec) === true ? 'mpeg2toh264' : 'mpegts';
};

/** Android ネイティブプレイヤーへ渡す、認証ゲートウェイ配下の外部録画 URL を作る。 */
export const buildExternalDlnaGatewayPath = (src: string, pageUrl: string): string | null => {
    try {
        const page = new URL(pageUrl);
        const target = new URL(src, page);
        if (target.origin !== page.origin || !/^\/(?:[^/]+\/)*api\/dlna\/devices\/[1-9]\d*\/items\/[1-9]\d*\/stream$/.test(target.pathname)) {
            return null;
        }
        return `${target.pathname}${target.search}`;
    } catch {
        return null;
    }
};

/**
 * 視聴履歴・再生位置の保存に使う通常録画の videoFileId。外部録画は null (履歴へ混ぜない)
 * @param param: BaseVideoParam
 * @return number | null
 */
export const getHistoryVideoFileId = (param: BaseVideoParam): number | null => {
    if (param.type === 'ExternalDlna') {
        return null;
    }
    const videoFileId = 'videoFileId' in param ? param.videoFileId : undefined;

    return typeof videoFileId === 'number' && Number.isSafeInteger(videoFileId) === true && videoFileId > 0 ? videoFileId : null;
};

/** 外部録画で使えない機能と、その理由 */
export interface ExternalDlnaDisabledFeature {
    feature: string;
    reason: string;
}

/**
 * 外部録画の視聴画面で無効にする機能の一覧 (画面の表示・説明文の根拠)。
 * 理由は画面に出すため、利用者に分かる言葉で書く
 * @return ExternalDlnaDisabledFeature[]
 */
export const getExternalDlnaDisabledFeatures = (): ExternalDlnaDisabledFeature[] => {
    return [
        { feature: 'シーク (時間の移動)', reason: 'シークバーは使えません (機器の配信は範囲指定 (Range) に非対応)。時間シークに対応した保護録画は、右の「開始位置」を指定して再生し直せます' },
        { feature: '再生位置の保存・レジューム', reason: '外部録画は通常録画の視聴履歴と混ぜないため保存しません' },
        { feature: '画質の切替', reason: '画質は録画一覧の詳細から選び直してください' },
        { feature: '音声の切替', reason: '外部録画の音声切替には対応していません' },
        { feature: 'チャプター', reason: '機器からの章情報の取得は未実装です' },
        { feature: 'ニコニコ実況', reason: '実況コメントは録画の放送時刻と結び付けられないため対応していません' },
        { feature: 'キャプチャ', reason: 'キャプチャは通常録画の保存先に紐付くため、外部録画では保存しません' },
        { feature: 'SNS 投稿', reason: '放送局・番組情報が無いため投稿の文面を作れません' },
        { feature: 'データ放送', reason: '外部録画は BML を含まないため表示できません' },
        { feature: '次の話への移動', reason: '通常録画の連続再生に含まれないため対象外です' },
        { feature: 'オフライン保存', reason: '外部録画は保存の対象外です' },
        { feature: '視聴済みの記録', reason: '外部録画は視聴履歴に記録しません' },
    ];
};

const parsePositiveInteger = (value: unknown): number | null => {
    const raw = firstString(value);
    if (raw === null || /^[0-9]+$/.test(raw) === false) {
        return null;
    }
    const parsed = Number(raw);

    return Number.isSafeInteger(parsed) === true && parsed > 0 ? parsed : null;
};

const firstString = (value: unknown): string | null => {
    if (typeof value === 'string') {
        return value;
    }
    if (Array.isArray(value) === true && typeof value[0] === 'string') {
        return value[0];
    }

    return null;
};
