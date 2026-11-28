import { Capacitor, registerPlugin } from '@capacitor/core';
import type { VideoDecoderInfo } from './appDiagnosticsUtils';

/** 端末のデコーダ能力を返すネイティブプラグイン (Android のみ実装。iOS は未実装) */
export interface EpgsCodecsPlugin {
    /** 対象 MIME のビデオデコーダ一覧を返す */
    getVideoDecoders(): Promise<{ decoders: VideoDecoderInfo[] }>;
}

const noop: EpgsCodecsPlugin = {
    async getVideoDecoders() {
        return { decoders: [] };
    },
};

export const EpgsCodecs: EpgsCodecsPlugin = Capacitor.isNativePlatform() ? registerPlugin<EpgsCodecsPlugin>('EpgsCodecs') : noop;

/**
 * ビデオデコーダ一覧を取得する。未実装・失敗のときは null を返す (推測で埋めない)。
 * @return Promise<VideoDecoderInfo[] | null> デコーダ一覧。取得できなければ null
 */
export async function loadVideoDecoders(): Promise<VideoDecoderInfo[] | null> {
    try {
        const result = await EpgsCodecs.getVideoDecoders();

        return Array.isArray(result?.decoders) ? result.decoders : null;
    } catch (err) {
        console.error(err);

        return null;
    }
}
