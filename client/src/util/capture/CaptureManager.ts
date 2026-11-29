/**
 * キャプチャ画像の生成 (Web の映像フレームとネイティブの JPEG で共通)。
 *
 * - 要求時点の値 (番組情報・放送時刻・再生位置) は CaptureSnapshot に固定する。非同期の合成中に
 *   チャンネルや番組が変わっても、この値だけからメタデータを作る
 * - 実際に描けたレイヤーだけを合成フラグに立てる (描けなかった字幕を「合成済み」と書かない)
 * - JPEG には KonomiTV 互換 EXIF と EPGS1 拡張を入れる。PNG には入れない (互換性未確認のため)
 * - Vue には依存しない。DOM は CaptureEnvironment 経由で触る (テストでは差し替える)
 */
import { buildKonomiCaptureMetadata, EpgsCaptureExtension, insertCaptureExif, KonomiCaptureMetadata, readCaptureExif } from '../../../../src/util/CaptureExifUtil';
import { createCaptureCommentInstructions } from '../../../../src/util/CaptureUtil';
import type { CaptureCompositionMode } from '../../../../src/util/CaptureUtil';

/** 番組・放送時刻が取れないときの互換 sentinel (KonomiTV 仕様 A) */
export const CAPTURE_SENTINEL_TIME = '2000-01-01T00:00:00+09:00';
/** EXIF の Software に入れる既定値。バージョンが取れないときに使う */
export const CAPTURE_DEFAULT_SOFTWARE = 'EPGStation';

export type CaptureSource = 'live' | 'recorded';
export type CaptureLayerKind = 'caption' | 'superimpose' | 'comment';
export type CaptureImageFormat = 'jpeg' | 'png';

/** 旧設定も含む端末設定から保存形式と EXIF の有効状態を解決する。 */
export function resolveCaptureOutputSettings(settings: { captureFormat?: string; captureEmbedMetadata?: boolean }): { format: CaptureImageFormat; embedMetadata: boolean } {
    const format = settings.captureFormat === 'png' ? 'png' : 'jpeg';
    return { format, embedMetadata: format === 'jpeg' && settings.captureEmbedMetadata !== false };
}
/** reuse-jpeg: 入力 JPEG をそのまま使う (再圧縮しない) / reencode: Canvas で描き直して書き出す */
export type CaptureEncodingPlan = 'reuse-jpeg' | 'reencode';
export type CaptureFrameSource = Blob | ImageBitmap | HTMLCanvasElement | OffscreenCanvas | HTMLVideoElement;

/** 実際に合成できたレイヤー */
export interface CaptureCompositedFlags {
    caption: boolean;
    superimpose: boolean;
    comment: boolean;
}

/** 固定済みの番組情報。eventId が不明なら -1 */
export interface CaptureProgramSnapshot {
    networkId: number;
    serviceId: number;
    eventId: number;
    title: string;
    description: string;
    /** 放送開始時刻 (UNIX ms) */
    startAt: number;
    /** 放送終了時刻 (UNIX ms) */
    endAt: number;
}

/** オフライン保存時に保持した録画情報。 */
export interface CaptureOfflineInfo {
    program: CaptureProgramSnapshot | null;
    channelName: string | null;
    videoFileStartAt: number | null;
    recordedId: number | null;
    videoFileId: number;
}

export interface CaptureSnapshotInput {
    source: CaptureSource;
    /** 映像の放送時刻 (UNIX ms)。取れなければ null (sentinel 時刻で書く) */
    capturedAtMs: number | null;
    /** 録画の再生位置 (秒)。ライブは null */
    playbackPositionSec: number | null;
    /** 番組情報。取れなければ null (sentinel で書く) */
    program: CaptureProgramSnapshot | null;
    channelName: string | null;
    recordedId?: number | null;
    videoFileId?: number | null;
}

/** 要求時点で固定したキャプチャ条件。createCaptureSnapshot() 以外で作らない */
export interface CaptureSnapshot {
    readonly source: CaptureSource;
    readonly capturedAtMs: number | null;
    readonly playbackPositionSec: number | null;
    readonly program: Readonly<CaptureProgramSnapshot> | null;
    readonly channelName: string | null;
    readonly recordedId: number | null;
    readonly videoFileId: number | null;
}

export interface CaptureMetadataBundle {
    konomi: KonomiCaptureMetadata;
    epgs: EpgsCaptureExtension & { recorded_id: number | null; video_file_id: number | null };
}

/**
 * 合成するレイヤー。source が null のものは「合成を要求したが準備に失敗した」ことを表し、合成済みにはならない。
 */
export interface CaptureLayerInput {
    kind: CaptureLayerKind;
    source: CanvasImageSource | null;
}

export interface CaptureOutputOptions {
    format: CaptureImageFormat;
    /** false なら EXIF を入れない (メタデータなし出力) */
    embedMetadata: boolean;
    /** EXIF の Software。null なら既定値 */
    software: string | null;
}

export interface CaptureRequest {
    frame: CaptureFrameSource;
    layers: CaptureLayerInput[];
    snapshot: CaptureSnapshot;
    output: CaptureOutputOptions;
}

/**
 * 撮影結果の保存先 (例: キャプチャライブラリへのサーバ保存)。CaptureManager は結果を渡すだけで、
 * 保存に失敗しても撮影結果は返す (保存の成否は CaptureResult.serverSave で分かる)
 */
export interface CaptureSink {
    save(result: CaptureResult): Promise<void>;
}

export interface CaptureServerSaveStatus {
    saved: boolean;
    /** 保存に失敗したときの理由 (成功時は null) */
    error: string | null;
}

export interface CaptureResult {
    /** 保存・共有・SNS 添付に使う画像 (format が jpeg で embedMetadata のとき EXIF 付き) */
    blob: Blob;
    mimeType: 'image/jpeg' | 'image/png';
    width: number;
    height: number;
    composited: CaptureCompositedFlags;
    /** 要求したが合成できなかったレイヤー */
    failedLayers: CaptureLayerKind[];
    metadata: CaptureMetadataBundle;
    /** EXIF を実際に入れられたか */
    embedded: boolean;
    /** クリップボード用の PNG (EXIF なし)。合成結果をそのまま書き出す */
    toPngBlob(): Promise<Blob>;
    /** sink を渡した CaptureManager だけが設定する。sink が無ければ undefined */
    serverSave?: CaptureServerSaveStatus;
}

/** DOM 操作の差し替え口。既定はブラウザの canvas / ImageBitmap */
export interface CaptureEnvironment {
    createCanvas(width: number, height: number): HTMLCanvasElement;
    decodeBlob(blob: Blob): Promise<ImageBitmap>;
}

export interface CaptureRenderResult {
    canvas: HTMLCanvasElement;
    composited: CaptureCompositedFlags;
}

/** 弾幕 1 件分の入力 (DOM から読んだ値) */
export type CaptureCommentSource = Parameters<typeof createCaptureCommentInstructions>[0][number];

const noCompositedLayers = (): CaptureCompositedFlags => ({ caption: false, superimpose: false, comment: false });

export const defaultCaptureEnvironment: CaptureEnvironment = {
    createCanvas(width: number, height: number): HTMLCanvasElement {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        return canvas;
    },
    decodeBlob(blob: Blob): Promise<ImageBitmap> {
        return createImageBitmap(blob);
    },
};

const finiteOrNull = (value: number | null | undefined): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

const toIsoOrUndefined = (ms: number | null | undefined): string | undefined => {
    if (ms === null || ms === undefined || Number.isFinite(ms) === false) return undefined;
    const date = new Date(ms);

    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

const capturedAtDate = (snapshot: CaptureSnapshot): Date => new Date(snapshot.capturedAtMs ?? Date.parse(CAPTURE_SENTINEL_TIME));

/**
 * 番組情報から EPGS 用の固定値を作る。放送波の channelId は `networkId * 100000 + serviceId`、
 * programId は `channelId * 100000 + eventId` で組まれているため、そこから分解する。
 * @param input 番組情報 (programId を持たない録画は eventId を null にする)
 * @return CaptureProgramSnapshot
 */
export function buildCaptureProgramSnapshot(input: {
    channelId: number;
    eventId: number | null;
    title: string;
    description: string | null | undefined;
    startAt: number;
    endAt: number;
}): CaptureProgramSnapshot {
    return {
        networkId: Math.floor(input.channelId / 100000),
        serviceId: input.channelId % 100000,
        eventId: input.eventId ?? -1,
        title: input.title,
        description: input.description ?? '',
        startAt: input.startAt,
        endAt: input.endAt,
    };
}

/** 保存された録画スナップショットから対象ファイルと番組を取り出す。 */
export function createOfflineCaptureInfo(video: { videoId: number; program: unknown }, channelName: string | null): CaptureOfflineInfo | null {
    if (video.program === null || typeof video.program !== 'object') return null;
    const item = video.program as Record<string, unknown>;
    const files = Array.isArray(item.videoFiles) ? item.videoFiles : [];
    const file = files.find((value: { id?: number } | null) => value?.id === video.videoId) as { startAt?: unknown } | undefined;
    const program = typeof item.channelId === 'number' && typeof item.startAt === 'number' && typeof item.endAt === 'number'
        ? buildCaptureProgramSnapshot({ channelId: item.channelId, eventId: typeof item.programId === 'number' ? item.programId % 100000 : null,
            title: typeof item.name === 'string' ? item.name : '', description: typeof item.description === 'string' ? item.description : null,
            startAt: item.startAt, endAt: item.endAt }) : null;
    return { program, channelName, videoFileStartAt: typeof file?.startAt === 'number' ? file.startAt : null,
        recordedId: typeof item.id === 'number' ? item.id : null, videoFileId: video.videoId };
}

/**
 * 要求時点の値を凍結した CaptureSnapshot を作る。入力オブジェクトを後から書き換えても結果は変わらない。
 * 放送時刻が不正な番組は番組未取得として扱う (sentinel で書く)。
 * @param input 固定する値
 * @return CaptureSnapshot
 */
export function createCaptureSnapshot(input: CaptureSnapshotInput): CaptureSnapshot {
    const startAt = input.program === null ? null : finiteOrNull(input.program.startAt);
    const endAt = input.program === null ? null : finiteOrNull(input.program.endAt);
    const program: Readonly<CaptureProgramSnapshot> | null =
        input.program === null || startAt === null || endAt === null
            ? null
            : Object.freeze({
                  networkId: input.program.networkId,
                  serviceId: input.program.serviceId,
                  eventId: input.program.eventId,
                  title: input.program.title,
                  description: input.program.description ?? '',
                  startAt,
                  endAt,
              });
    const position = finiteOrNull(input.playbackPositionSec);

    return Object.freeze({
        source: input.source === 'recorded' ? 'recorded' : 'live',
        capturedAtMs: finiteOrNull(input.capturedAtMs),
        playbackPositionSec: position !== null && position >= 0 ? position : null,
        program,
        channelName: typeof input.channelName === 'string' && input.channelName !== '' ? input.channelName : null,
        recordedId: finiteOrNull(input.recordedId ?? null),
        videoFileId: finiteOrNull(input.videoFileId ?? null),
    });
}

/**
 * 固定値と合成結果から KonomiTV 互換メタデータと EPGS1 拡張を作る。
 * 番組が無いときは仕様の sentinel (network/service/event -1、放送休止、2000-01-01) になる。
 * @param snapshot 固定済みの条件
 * @param composited 実際に合成できたレイヤー
 * @return CaptureMetadataBundle
 */
export function buildCaptureMetadataBundle(snapshot: CaptureSnapshot, composited: CaptureCompositedFlags): CaptureMetadataBundle {
    const program = snapshot.program;
    const konomi = buildKonomiCaptureMetadata({
        hasProgram: program !== null,
        captured_at: toIsoOrUndefined(snapshot.capturedAtMs) ?? CAPTURE_SENTINEL_TIME,
        network_id: program?.networkId,
        service_id: program?.serviceId,
        event_id: program?.eventId,
        title: program?.title,
        description: program?.description,
        start_time: program ? toIsoOrUndefined(program.startAt) : undefined,
        end_time: program ? toIsoOrUndefined(program.endAt) : undefined,
        duration: program ? Math.max(0, Math.round((program.endAt - program.startAt) / 1000)) : undefined,
        is_caption_composited: composited.caption,
        is_comment_composited: composited.comment,
        captured_playback_position: snapshot.playbackPositionSec ?? undefined,
    });
    const epgs: CaptureMetadataBundle['epgs'] = {
        schema_version: 1,
        series_title: null,
        season_number: null,
        episode_number: null,
        episode_title: null,
        channel_name: snapshot.channelName,
        broadcast_time: null,
        broadcast_comment: null,
        air_type: null,
        source_type: snapshot.source,
        recording_mode: null,
        recording_quality: null,
        is_superimpose_composited: composited.superimpose,
        recorded_id: snapshot.recordedId,
        video_file_id: snapshot.videoFileId,
    };

    return { konomi, epgs };
}

/**
 * EXIF の Software 表示を作る。バージョンが取れないときは製品名だけにする。
 * @param version サーバーの版 (例: '2.15.0-stuayu-260809-68-g06f1494')。取れなければ null
 * @return string
 */
export function formatCaptureSoftware(version: string | null | undefined): string {
    return typeof version === 'string' && version.trim() !== '' ? `EPGStation v${version.trim()}` : CAPTURE_DEFAULT_SOFTWARE;
}

/**
 * 表示中の字幕・文字スーパー・弾幕から、要求されたレイヤーの一覧を作る。
 * 映像は常に最下層で、字幕 → 文字スーパー → 実況の順に重ねる。
 * @param mode 合成モード
 * @param visible 各レイヤーが画面に出ているか
 * @return CaptureLayerKind[]
 */
export function planCaptureLayers(mode: CaptureCompositionMode, visible: { caption: boolean; superimpose: boolean; comment: boolean }): CaptureLayerKind[] {
    if (mode === 'video') return [];
    const layers: CaptureLayerKind[] = [];
    if (visible.caption) layers.push('caption');
    if (visible.superimpose) layers.push('superimpose');
    if (mode === 'caption-comment' && visible.comment) layers.push('comment');

    return layers;
}

/**
 * JPEG 入力を Canvas で描き直すかを決める。入力 JPEG をそのまま使えるのは、JPEG 入力で、
 * 重ねるレイヤーが無く、出力も JPEG のときだけ。それ以外は 1 回再圧縮する。
 * @param input 入力の種類・重ねるものの有無・出力形式
 * @return CaptureEncodingPlan
 */
export function planCaptureEncoding(input: { isJpegFrame: boolean; hasOverlay: boolean; format: CaptureImageFormat }): CaptureEncodingPlan {
    return input.isJpegFrame && input.hasOverlay === false && input.format === 'jpeg' ? 'reuse-jpeg' : 'reencode';
}

/**
 * バイト列が JPEG (SOI + 次のマーカー) で始まるか
 * @param bytes 判定するバイト列
 * @return boolean
 */
export function isJpegBytes(bytes: Uint8Array): boolean {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/**
 * JPEG の SOF マーカーから画素数を読む。読めなければ null
 * @param bytes JPEG のバイト列
 * @return { width, height } | null
 */
export function readJpegSize(bytes: Uint8Array): { width: number; height: number } | null {
    if (isJpegBytes(bytes) === false) return null;
    let i = 2;
    while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff) {
            i++;
            continue;
        }
        const marker = bytes[i + 1];
        if (marker === 0xff) {
            i++;
            continue;
        }
        // SOF0-SOF15 のうち DHT (C4) / JPG (C8) / DAC (CC) を除く
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            const height = (bytes[i + 5] << 8) | bytes[i + 6];
            const width = (bytes[i + 7] << 8) | bytes[i + 8];

            return width > 0 && height > 0 ? { width, height } : null;
        }
        // 長さを持たないマーカー (SOI / EOI / RSTn / TEM)
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
            i += 2;
            continue;
        }
        const length = (bytes[i + 2] << 8) | bytes[i + 3];
        if (length < 2) return null;
        i += 2 + length;
    }

    return null;
}

/**
 * JPEG に KonomiTV 互換 EXIF と EPGS1 拡張を入れる。失敗したら元の画像を返し embedded を false にする
 * @param jpeg JPEG のバイト列
 * @param snapshot 固定済みの条件 (撮影時刻に使う)
 * @param metadata 入れるメタデータ
 * @param software EXIF の Software。null なら既定値
 * @return { bytes, embedded }
 */
export function embedCaptureMetadata(
    jpeg: Uint8Array,
    snapshot: CaptureSnapshot,
    metadata: CaptureMetadataBundle,
    software: string | null,
): { bytes: Uint8Array; embedded: boolean } {
    try {
        const bytes = insertCaptureExif(jpeg, {
            konomi: metadata.konomi,
            epgs: metadata.epgs,
            software: software ?? CAPTURE_DEFAULT_SOFTWARE,
            capturedAt: capturedAtDate(snapshot),
        });

        return { bytes, embedded: true };
    } catch (err) {
        console.warn('キャプチャに EXIF を入れられませんでした。メタデータなしで保存します', err);

        return { bytes: jpeg, embedded: false };
    }
}

/**
 * canvas を Blob へ書き出す。tainted canvas は例外または null になるため、どちらも失敗として扱う
 * @param canvas 書き出す canvas
 * @param type MIME 種別
 * @param quality JPEG の品質 (0〜1)
 * @return Promise<Blob>
 */
export function exportCanvas(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
    return new Promise<Blob>((resolve, reject) => {
        try {
            canvas.toBlob(
                blob => (blob === null ? reject(new Error(`canvas.toBlob(${type}) に失敗しました`)) : resolve(blob)),
                type,
                quality,
            );
        } catch (err) {
            reject(err);
        }
    });
}

/**
 * 映像フレームの上へ、レイヤーを順に描く。描けたレイヤーだけを合成済みにする。
 * フレームの描画に失敗した場合は例外を投げる (レイヤーの失敗は握りつぶして合成フラグを立てない)。
 * @param options フレーム・サイズ・レイヤー・環境
 * @return CaptureRenderResult
 */
export function renderCaptureCanvas(options: {
    frame: CanvasImageSource;
    width: number;
    height: number;
    layers: CaptureLayerInput[];
    env: CaptureEnvironment;
}): CaptureRenderResult {
    const { frame, width, height, layers, env } = options;
    const canvas = env.createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (ctx === null) throw new Error('Canvas context is unavailable');
    ctx.drawImage(frame, 0, 0, width, height);

    const composited = noCompositedLayers();
    for (const layer of layers) {
        if (layer.source === null) continue;
        try {
            ctx.drawImage(layer.source, 0, 0, width, height);
            composited[layer.kind] = true;
        } catch (err) {
            console.warn(`キャプチャの${layer.kind}レイヤーを合成できませんでした`, err);
        }
    }

    return { canvas, composited };
}

/**
 * 表示中の字幕・文字スーパーの canvas を、要求時点の内容で固定する (後から書き換わらないよう複製する)
 * @param source 表示中の canvas
 * @param width 出力幅
 * @param height 出力高さ
 * @param env 環境
 * @return HTMLCanvasElement
 */
export function copyCanvasLayer(source: HTMLCanvasElement, width: number, height: number, env: CaptureEnvironment): HTMLCanvasElement {
    const copy = env.createCanvas(width, height);
    const ctx = copy.getContext('2d');
    if (ctx === null) throw new Error('Canvas context is unavailable');
    ctx.drawImage(source, 0, 0, width, height);

    return copy;
}

/**
 * 弾幕を映像と同じ解像度の透明 canvas へ描く
 * @param options 描画条件
 * @return HTMLCanvasElement
 */
export function renderCaptureCommentLayer(options: {
    width: number;
    height: number;
    comments: CaptureCommentSource[];
    scale: { x: number; y: number };
    fontFamily: string;
    env: CaptureEnvironment;
}): HTMLCanvasElement {
    const { width, height, comments, scale, fontFamily, env } = options;
    const canvas = env.createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (ctx === null) throw new Error('Canvas context is unavailable');
    for (const comment of createCaptureCommentInstructions(comments, scale)) {
        ctx.font = `${comment.fontSize}px ${fontFamily || 'sans-serif'}`;
        ctx.textBaseline = 'alphabetic';
        ctx.lineJoin = 'round';
        ctx.lineWidth = comment.strokeWidth * 2;
        ctx.strokeStyle = comment.strokeColor;
        ctx.strokeText(comment.text, comment.x, comment.y);
        ctx.fillStyle = comment.color;
        ctx.fillText(comment.text, comment.x, comment.y);
    }

    return canvas;
}

interface PreparedFrame {
    source: CanvasImageSource;
    width: number;
    height: number;
    release(): void;
}

/**
 * 入力フレームを描画可能な形にする。Blob は ImageBitmap へ復号し、使い終わったら release() で閉じる。
 * 呼び出し元が渡した ImageBitmap / canvas / video は閉じない (所有者は呼び出し元)。
 */
async function prepareFrame(frame: CaptureFrameSource, env: CaptureEnvironment): Promise<PreparedFrame> {
    if (frame instanceof Blob) {
        const bitmap = await env.decodeBlob(frame);

        return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    }
    if (typeof HTMLVideoElement !== 'undefined' && frame instanceof HTMLVideoElement) {
        const width = frame.videoWidth;
        const height = frame.videoHeight;
        if (!width || !height) throw new Error('Video frame is unavailable');

        return { source: frame, width, height, release: () => undefined };
    }
    const sized = frame as ImageBitmap | HTMLCanvasElement | OffscreenCanvas;
    if (!sized.width || !sized.height) throw new Error('Video frame is unavailable');

    return { source: sized as CanvasImageSource, width: sized.width, height: sized.height, release: () => undefined };
}

/** バイト列 (JPEG) を PNG へ変換する。クリップボード用 */
async function pngFromJpegBytes(jpeg: Uint8Array, env: CaptureEnvironment): Promise<Blob> {
    const bitmap = await env.decodeBlob(bytesToBlob(jpeg, 'image/jpeg'));
    try {
        const { canvas } = renderCaptureCanvas({ frame: bitmap, width: bitmap.width, height: bitmap.height, layers: [], env });

        return await exportCanvas(canvas, 'image/png');
    } finally {
        bitmap.close();
    }
}

/**
 * 画像 (data URL) を上限バイト数へ収める。収まる場合は入力をそのまま返す (EXIF を落とさない)。
 * 収まらない場合は品質 → 解像度の順に落として再エンコードし、元の EXIF を入れ直す。
 * @param dataUrl JPEG の data URL
 * @param maxBytes 上限バイト数
 * @param env 環境
 * @return Promise<string> 上限内の data URL
 */
export async function fitCaptureDataUrl(dataUrl: string, maxBytes: number, env: CaptureEnvironment = defaultCaptureEnvironment): Promise<string> {
    const bytes = dataUrlToBytes(dataUrl);
    if (bytes.length <= maxBytes) return dataUrl;

    const exif = readCaptureExif(bytes);
    const keepExif = exif.konomi !== null || exif.epgs !== null || exif.dateTimeOriginal !== null;
    // 撮影時刻は KonomiTV の captured_at を優先し、無ければ DateTimeOriginal を使う
    const konomiTime = exif.konomi === null ? NaN : Date.parse(exif.konomi.captured_at);
    const capturedAt = Number.isNaN(konomiTime) ? parseExifDateTime(exif.dateTimeOriginal) : konomiTime;

    const bitmap = await env.decodeBlob(bytesToBlob(bytes, 'image/jpeg'));
    try {
        for (const scale of FIT_SCALE_STEPS) {
            const canvas = env.createCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
            const ctx = canvas.getContext('2d');
            if (ctx === null) throw new Error('CanvasContextUnavailable');
            ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            for (const quality of FIT_QUALITY_STEPS) {
                const blob = await exportCanvas(canvas, 'image/jpeg', quality);
                let out: Uint8Array = new Uint8Array(await blob.arrayBuffer());
                if (keepExif) {
                    out = insertCaptureExif(out, {
                        konomi: exif.konomi,
                        epgs: exif.epgs,
                        software: exif.software ?? CAPTURE_DEFAULT_SOFTWARE,
                        capturedAt: new Date(capturedAt ?? Date.now()),
                    });
                }
                if (out.length <= maxBytes) return bytesToDataUrl(out, 'image/jpeg');
            }
        }
        throw new Error('CaptureTooLarge');
    } finally {
        bitmap.close();
    }
}

/** 縮小の段階。1 は原寸、以降は直前の段階の 75% ずつ落とす */
const FIT_SCALE_STEPS = [1, 0.75, 0.5625, 0.421875];
const FIT_QUALITY_STEPS = [0.92, 0.8, 0.65, 0.5, 0.35];

/**
 * EXIF の DateTimeOriginal (JST の `YYYY:MM:DD HH:mm:ss`) を UNIX ms にする
 * @param value EXIF の文字列。無い・解釈できないときは null
 * @return number | null
 */
export function parseExifDateTime(value: string | null): number | null {
    if (value === null) return null;
    const matched = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
    if (matched === null) return null;
    const [, y, mo, d, h, mi, s] = matched;
    const time = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}+09:00`);

    return Number.isNaN(time) ? null : time;
}

/**
 * バイト列を Blob にする (TypeScript 5.7 以降は ArrayBufferLike のままでは BlobPart に渡せないため、ここで型を揃える)
 * @param bytes バイト列
 * @param type MIME 種別
 * @return Blob
 */
export function bytesToBlob(bytes: Uint8Array, type: string): Blob {
    return new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
}

/**
 * バイト列を data URL にする。大きな配列でも引数数の上限に当たらないよう分割して文字列化する
 * @param bytes バイト列
 * @param mimeType MIME 種別
 * @return string
 */
export function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
    const chunkSize = 0x8000;
    const parts: string[] = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
        parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
    }

    return `data:${mimeType};base64,${btoa(parts.join(''))}`;
}

/**
 * data URL をバイト列にする
 * @param dataUrl data URL
 * @return Uint8Array
 */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
    const comma = dataUrl.indexOf(',');
    if (dataUrl.startsWith('data:') === false || comma < 0) throw new Error('Invalid data URL');
    const binary = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }

    return bytes;
}

/**
 * Blob を data URL にする
 * @param blob 画像
 * @return Promise<string>
 */
export async function blobToDataUrl(blob: Blob): Promise<string> {
    return bytesToDataUrl(new Uint8Array(await blob.arrayBuffer()), blob.type || 'image/jpeg');
}

/**
 * キャプチャを生成する。映像フレームとレイヤーは呼び出し時点の canvas / ImageBitmap を使う。
 */
export class CaptureManager {
    // 書き出しの JPEG 品質 (従来のキャプチャと同じ)
    private static readonly JPEG_QUALITY = 0.92;

    private readonly env: CaptureEnvironment;
    private readonly sink: CaptureSink | null;

    /**
     * @param env DOM 操作の環境。省略時はブラウザの canvas / ImageBitmap
     * @param options.sink 撮影結果の保存先 (省略・null なら保存しない)
     */
    constructor(env: CaptureEnvironment = defaultCaptureEnvironment, options: { sink?: CaptureSink | null } = {}) {
        this.env = env;
        this.sink = options.sink ?? null;
    }

    /**
     * フレームとレイヤーを合成し、出力形式に応じた画像とメタデータを返す。
     * JPEG 入力で重ねるものが無いときは再圧縮せず、EXIF だけを挿入する。
     * sink があれば撮影結果を渡す。保存に失敗しても撮影結果は返し、serverSave に理由を入れる
     * @param request 入力
     * @return Promise<CaptureResult>
     */
    public async capture(request: CaptureRequest): Promise<CaptureResult> {
        const result = await this.captureImage(request);
        if (this.sink === null) return result;
        try {
            await this.sink.save(result);
            result.serverSave = { saved: true, error: null };
        } catch (err) {
            console.warn('キャプチャのサーバ保存に失敗しました', err);
            result.serverSave = { saved: false, error: err instanceof Error ? err.message : String(err) };
        }

        return result;
    }

    private async captureImage(request: CaptureRequest): Promise<CaptureResult> {
        const { format, embedMetadata, software } = request.output;
        const mimeType = format === 'png' ? 'image/png' : 'image/jpeg';
        const requested = request.layers.map(layer => layer.kind);
        const frameBytes = request.frame instanceof Blob ? new Uint8Array(await request.frame.arrayBuffer()) : null;
        const plan = planCaptureEncoding({
            isJpegFrame: frameBytes !== null && isJpegBytes(frameBytes),
            hasOverlay: requested.length > 0,
            format,
        });

        if (plan === 'reuse-jpeg' && frameBytes !== null) {
            const size = readJpegSize(frameBytes) ?? { width: 0, height: 0 };

            return await this.finish({
                raw: bytesToBlob(frameBytes, 'image/jpeg'),
                request,
                composited: noCompositedLayers(),
                requested,
                width: size.width,
                height: size.height,
                toPngBlob: () => pngFromJpegBytes(frameBytes, this.env),
                mimeType,
                embedMetadata: embedMetadata && format === 'jpeg',
                software,
            });
        }

        const frame = await prepareFrame(request.frame, this.env);
        try {
            let rendered = renderCaptureCanvas({ frame: frame.source, width: frame.width, height: frame.height, layers: request.layers, env: this.env });
            let blob: Blob;
            try {
                blob = await exportCanvas(rendered.canvas, mimeType, format === 'jpeg' ? CaptureManager.JPEG_QUALITY : undefined);
            } catch (err) {
                // 字幕・弾幕を含めて書き出せない (tainted canvas など) ときは、映像だけで撮り直す
                if (requested.length === 0) throw err;
                console.warn('レイヤーを含めて書き出せないため、映像のみで書き出します', err);
                rendered = renderCaptureCanvas({ frame: frame.source, width: frame.width, height: frame.height, layers: [], env: this.env });
                blob = await exportCanvas(rendered.canvas, mimeType, format === 'jpeg' ? CaptureManager.JPEG_QUALITY : undefined);
            }
            const canvas = rendered.canvas;

            return await this.finish({
                raw: blob,
                request,
                composited: rendered.composited,
                requested,
                width: frame.width,
                height: frame.height,
                toPngBlob: () => exportCanvas(canvas, 'image/png'),
                mimeType,
                embedMetadata: embedMetadata && format === 'jpeg',
                software,
            });
        } finally {
            frame.release();
        }
    }

    private async finish(input: {
        raw: Blob;
        request: CaptureRequest;
        composited: CaptureCompositedFlags;
        requested: CaptureLayerKind[];
        width: number;
        height: number;
        toPngBlob: () => Promise<Blob>;
        mimeType: 'image/jpeg' | 'image/png';
        embedMetadata: boolean;
        software: string | null;
    }): Promise<CaptureResult> {
        const { request, composited } = input;
        const metadata = buildCaptureMetadataBundle(request.snapshot, composited);
        const failedLayers = input.requested.filter(kind => composited[kind] !== true);
        let blob = input.raw;
        let embedded = false;
        if (input.embedMetadata) {
            const bytes = new Uint8Array(await input.raw.arrayBuffer());
            const result = embedCaptureMetadata(bytes, request.snapshot, metadata, input.software);
            embedded = result.embedded;
            if (embedded) blob = bytesToBlob(result.bytes, 'image/jpeg');
        }

        return {
            blob,
            mimeType: input.mimeType,
            width: input.width,
            height: input.height,
            composited,
            failedLayers,
            metadata,
            embedded,
            toPngBlob: input.toPngBlob,
        };
    }
}

/**
 * 視聴中の放送の時刻から、録画の映像時刻を作る (録画開始 + 再生位置)。どちらか欠ければ null
 * @param videoFileStartAt 録画ファイルの開始時刻 (UNIX ms)
 * @param playbackPositionSec 再生位置 (秒)
 * @return number | null
 */
export function resolveRecordedCaptureTime(videoFileStartAt: number | null | undefined, playbackPositionSec: number | null | undefined): number | null {
    const start = finiteOrNull(videoFileStartAt);
    const position = finiteOrNull(playbackPositionSec);

    return start === null || position === null ? null : start + position * 1000;
}
