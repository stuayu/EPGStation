import BaseVide from './BaseVideo';
import type { RecordedStreamingType } from '@/util/StreamingTypeUtil';
import * as apid from '../../../../api';

export type VideoType = 'Normal' | 'ExternalDlna' | 'RecordedStreaming' | 'LiveHLS' | 'RecordedHLS' | 'LiveMpegTs' | 'OfflineHLS' | 'OfflineOriginalMpeg2' | 'OfflineOriginalHevc';

interface VideoParamBase {
    type: VideoType;
    jikkyoChannelId?: string; // ニコニコ実況の実況チャンネル ID (例: jk1)
    jikkyoStartAt?: number; // 録画開始時刻 (UNIX 時刻・ミリ秒)
    jikkyoEndAt?: number; // 録画終了時刻 (UNIX 時刻・ミリ秒)
}

interface OfflineVideoParamBase extends VideoParamBase {
    durationSeconds: number;
    offlineOriginalFileSize?: number;
    chapters?: apid.VideoChapter[];
    offlineAudioTracks?: apid.VideoAudioTrack[];
    offlineDataBroadcastingVideoFileId?: apid.VideoFileId;
    offlineDataBroadcastingFileSize?: number;
    offlineDataBroadcastingChunkSize?: number;
    offlineDataBroadcastingStartAt?: number;
}

export interface NormalVideoParam extends VideoParamBase {
    type: 'Normal';
    videoFileId?: apid.VideoFileId;
    src: string;
    isLive?: boolean; // ライブの直接配信 (mp4 / webm など)。終了・エラー時に作り直す
    playPosition?: number; // 視聴 URL の position (秒)。視聴位置の履歴より優先し、範囲外は無視する
}

/**
 * 外部機器 (DLNA) の録画を直接再生する。通常録画の識別子 (videoFileId / recordedId) は持たない。
 * videoFileId / recordedId は never で宣言し、値を入れると型エラーになる (履歴・録画 API へ流れ込ませない)。
 * 配信形式は機器が広告した MIME 型で選ぶ。シーク・チャプター・実況・データ放送などは対象外。
 */
export interface ExternalDlnaParam extends VideoParamBase {
    type: 'ExternalDlna';
    deviceId: string;
    itemId: string;
    resource: number; // 再生するリソース番号 (1 始まり)
    src: string; // ./api/dlna/devices/{deviceId}/items/{itemId}/stream?resource={n}
    title: string; // 表示用の録画名
    mimeType: string | null; // 機器が広告した動画 MIME 型。未知は null
    /** サーバーで圧縮して HLS で再生するときの指定。ある間は、src ではなくこの指定で配信を開始する */
    hls?: { profileId: string; startSec: number; serviceId?: number | null } | null;
    /** プレイヤーの設定メニューに出す再生方式 (そのまま / サーバー圧縮の方式・画質)。選べるのが 1 つだけなら null */
    playbackMenu?: { names: string[]; currentIndex: number } | null;
    videoCodec?: string | null; // 機器が広告した映像コーデック (例 MPEG-2)。ブラウザでの再生方式 (MPEG-2 は端末変換) の判定に使う
    startMs?: number | null; // 開始位置 (ミリ秒)。src の startMs と同じ値で、表示の根拠。未指定・null は先頭から
    videoFileId?: never;
    recordedId?: never;
}

export interface OfflineHLSVideoParam extends OfflineVideoParamBase {
    type: 'OfflineHLS';
    src: string;
    playPosition?: number;
}

export interface OfflineOriginalMpeg2Param extends OfflineVideoParamBase {
    type: 'OfflineOriginalMpeg2';
    src: string;
    playPosition?: number;
}

export interface OfflineOriginalHevcParam extends OfflineVideoParamBase {
    type: 'OfflineOriginalHevc';
    src: string;
    playPosition?: number;
}

export interface RecordedStreamingParam extends VideoParamBase {
    type: 'RecordedStreaming';
    recordedId: apid.RecordedId;
    videoFileId: apid.VideoFileId;
    streamingType: RecordedStreamingType;
    mode: number;
    playPosition?: number;
    profile?: string;
}

export interface LiveHLSParam extends VideoParamBase {
    type: 'LiveHLS';
    channelId: apid.ChannelId;
    mode: number;
}

export interface RecordedHLSParam extends VideoParamBase {
    type: 'RecordedHLS';
    recordedId: apid.RecordedId;
    videoFileId: apid.VideoFileId;
    mode: number;
    playPosition?: number;
    profile?: string;
}

export interface LiveMpegTsVideoParam extends VideoParamBase {
    type: 'LiveMpegTs';
    src: string;
    channelId: apid.ChannelId;
    mode: number;
    directMpeg2?: boolean;
}

export type BaseVideoParam = NormalVideoParam | ExternalDlnaParam | OfflineHLSVideoParam | OfflineOriginalMpeg2Param | OfflineOriginalHevcParam | RecordedStreamingParam | LiveHLSParam | RecordedHLSParam | LiveMpegTsVideoParam;
