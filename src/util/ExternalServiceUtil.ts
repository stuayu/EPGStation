/**
 * 全サービス (複数番組) を含む外部録画から、再生するサービスを選ぶための純粋関数。
 * ffprobe の `-show_programs -show_streams -of json` の結果を入力にする。
 */

export type ExternalServiceKind = 'video' | 'oneseg' | 'audio';

export interface ExternalService {
    /** サービス ID (TS の program_number) */
    serviceId: number;
    /** サービス名 (分からなければ空) */
    name: string;
    kind: ExternalServiceKind;
    video: { codec: string; width: number; height: number } | null;
    audioCount: number;
    /** 録画 TS の EIT から取得できた放送中・現在時間帯の番組情報 */
    programName?: string | null;
    programStartAt?: number | null;
}

export interface ExternalServiceList {
    services: ExternalService[];
    /** 既定で再生するサービス。ワンセグを避け、最も大きい映像のサービス。決められなければ null */
    defaultServiceId: number | null;
}

interface ProbeStream {
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
}

interface ProbeProgram {
    program_id?: number;
    tags?: { service_name?: string };
    streams?: ProbeStream[];
}

/** ワンセグの映像は 320 画素幅以下。名前で分かるものも含める */
const ONESEG_MAX_WIDTH = 320;
const ONESEG_NAME = /ワンセグ|1seg|oneseg|モバイル/iu;

const hasControlCharacters = (value: string): boolean => {
    for (const character of value) {
        const codePoint = character.codePointAt(0) as number;
        if (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)) return true;
    }
    return false;
};

const pixels = (service: ExternalService): number =>
    service.video === null ? 0 : service.video.width * service.video.height;

/**
 * ffprobe の結果から、選べるサービスの一覧を作る。映像か音声を持たないサービス (データ放送のみ) は含めない。
 * 並びは、通常の映像 (大きい順)、ワンセグ、音声のみ。
 * @param probe ffprobe の JSON
 * @return ExternalServiceList
 */
export const classifyServices = (probe: unknown, serviceNames?: ReadonlyMap<number, string>): ExternalServiceList => {
    const programs: ProbeProgram[] =
        typeof probe === 'object' && probe !== null && Array.isArray((probe as { programs?: unknown }).programs)
            ? (probe as { programs: ProbeProgram[] }).programs
            : [];
    const services: ExternalService[] = [];
    for (const program of programs) {
        if (typeof program.program_id !== 'number' || program.program_id <= 0) continue;
        const streams = Array.isArray(program.streams) ? program.streams : [];
        const video = streams.find(stream => stream.codec_type === 'video');
        const audioCount = streams.filter(stream => stream.codec_type === 'audio').length;
        if (video === undefined && audioCount === 0) continue;
        const probeName = typeof program.tags?.service_name === 'string' ? program.tags.service_name.trim() : '';
        const probeNameHasControl = hasControlCharacters(probeName);
        const cleanProbeName = probeNameHasControl ? '' : probeName;
        const decodedName = serviceNames?.get(program.program_id)?.trim() ?? '';
        const cleanDecodedName = hasControlCharacters(decodedName) ? '' : decodedName;
        const name =
            serviceNames === undefined
                ? cleanProbeName
                : (probeNameHasControl ? cleanDecodedName : cleanProbeName || cleanDecodedName) ||
                  `サービス ${program.program_id}`;
        const width = typeof video?.width === 'number' ? video.width : 0;
        const height = typeof video?.height === 'number' ? video.height : 0;
        let kind: ExternalServiceKind = 'audio';
        if (video !== undefined)
            kind = (width > 0 && width <= ONESEG_MAX_WIDTH) || ONESEG_NAME.test(name) ? 'oneseg' : 'video';
        services.push({
            serviceId: program.program_id,
            name,
            kind,
            video: video === undefined ? null : { codec: video.codec_name ?? '', width, height },
            audioCount,
        });
    }
    const order: Record<ExternalServiceKind, number> = { video: 0, oneseg: 1, audio: 2 };
    services.sort((a, b) => order[a.kind] - order[b.kind] || pixels(b) - pixels(a) || a.serviceId - b.serviceId);

    return { services, defaultServiceId: pickDefaultService(services) };
};

/**
 * 既定で再生するサービス。通常の映像のうち最も大きいもの。無ければワンセグ、それも無ければ先頭。サービスが無ければ null。
 * @param services 並べ替え済みの一覧
 */
export const pickDefaultService = (services: ExternalService[]): number | null => {
    const main = services
        .filter(service => service.kind === 'video')
        .sort((a, b) => pixels(b) - pixels(a) || a.serviceId - b.serviceId)[0];
    if (main !== undefined) return main.serviceId;
    const oneseg = services.find(service => service.kind === 'oneseg');
    if (oneseg !== undefined) return oneseg.serviceId;

    return services[0]?.serviceId ?? null;
};

/**
 * クエリの service (サービス ID) を読む。未指定は undefined、不正 (1〜65535 の整数でない) は null。
 * express-openapi は integer のクエリを数値へ型変換するため、数値と文字列の両方を受ける。
 * @param value クエリの値
 */
export const parseServiceId = (value: unknown): number | null | undefined => {
    if (value === undefined || value === '') return undefined;
    const n =
        typeof value === 'number'
            ? value
            : typeof value === 'string' && /^\d{1,5}$/u.test(value)
              ? Number(value)
              : Number.NaN;

    return Number.isSafeInteger(n) && n >= 1 && n <= 65535 ? n : null;
};
