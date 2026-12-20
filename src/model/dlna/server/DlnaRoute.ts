import {
    DLNA_CONNECTION_MANAGER_CONTROL_PATH,
    DLNA_CONNECTION_MANAGER_EVENT_PATH,
    DLNA_CONNECTION_MANAGER_SCPD_PATH,
    DLNA_CONTENT_DIRECTORY_CONTROL_PATH,
    DLNA_CONTENT_DIRECTORY_EVENT_PATH,
    DLNA_CONTENT_DIRECTORY_SCPD_PATH,
    DLNA_DESCRIPTION_PATH,
} from './DlnaDescriptionXml';

/** 解決できた経路。null は 404 */
export type DlnaRoute =
    | { kind: 'description' }
    | { kind: 'scpd'; service: 'cd' | 'cm' }
    | { kind: 'control'; service: 'cd' | 'cm' }
    | { kind: 'event' }
    // tts: 192 バイト (4 バイトのタイムスタンプ付き) の TS (.m2ts)。false は 188 バイトの素の TS (.ts)
    | { kind: 'live'; channelId: number; tts: boolean }
    | { kind: 'media'; videoFileId: number; tts: boolean }
    | { kind: 'thumb'; thumbnailId: number };

const ID_PATTERN = /^[1-9][0-9]{0,15}$/;

/**
 * URL のパス部分 (クエリを除く) から経路を決める。純粋関数
 * @param pathname: string
 * @return DlnaRoute | null
 */
export const resolveDlnaRoute = (pathname: string): DlnaRoute | null => {
    switch (pathname) {
        case DLNA_DESCRIPTION_PATH:
            return { kind: 'description' };
        case DLNA_CONTENT_DIRECTORY_SCPD_PATH:
            return { kind: 'scpd', service: 'cd' };
        case DLNA_CONNECTION_MANAGER_SCPD_PATH:
            return { kind: 'scpd', service: 'cm' };
        case DLNA_CONTENT_DIRECTORY_CONTROL_PATH:
            return { kind: 'control', service: 'cd' };
        case DLNA_CONNECTION_MANAGER_CONTROL_PATH:
            return { kind: 'control', service: 'cm' };
        case DLNA_CONTENT_DIRECTORY_EVENT_PATH:
        case DLNA_CONNECTION_MANAGER_EVENT_PATH:
            return { kind: 'event' };
    }

    // File-oriented television clients get a .ts URI. Keep the original URI valid for cached lists.
    const live = /^\/live\/([1-9][0-9]{0,15})(?:\.(ts|m2ts))?$/.exec(pathname);
    if (live && Number.isSafeInteger(Number(live[1])))
        return { kind: 'live', channelId: Number(live[1]), tts: live[2] === 'm2ts' };

    // 録画も拡張子付きの URI を返す (ライブと同じく、ファイル型の機器向け)。拡張子なしの旧 URI も有効のままにする。
    const media = /^\/media\/([^/.]+)(?:\.(ts|mp4|m4v|m2ts))?$/.exec(pathname);
    if (media !== null && ID_PATTERN.test(media[1]) && Number.isSafeInteger(Number(media[1]))) {
        return { kind: 'media', videoFileId: Number(media[1]), tts: media[2] === 'm2ts' };
    }
    const thumb = /^\/thumb\/([^/]+)$/.exec(pathname);
    if (thumb !== null && ID_PATTERN.test(thumb[1]) && Number.isSafeInteger(Number(thumb[1]))) {
        return { kind: 'thumb', thumbnailId: Number(thumb[1]) };
    }
    return null;
};
