import * as apid from '../../../../../api';
import { StreamContainer } from '../../../IConfigFile';
import IStreamBaseModel from './IStreamBaseModel';

export type LiveStreamModelProvider = () => Promise<ILiveStreamBaseModel>;
export type LiveHLSStreamModelProvider = () => Promise<ILiveStreamBaseModel>;

export interface LiveStreamOption {
    channelId: apid.ChannelId;
    cmd?: string;
    // 再生する音声トラック (省略時は主音声)。cmd の %DUALMONOMODE% / %AUDIOMAP% を置換する
    audioTrack?: apid.AudioTrackSpecifier;
    /** 音声専用 ADTS 出力。bitrate 未指定は可能ならコピーする。 */
    audioOnly?: { bitrate?: 64 | 96 | 128 | 192 };
    // 番組情報から得た実音声 ES 数。取得失敗時は未指定で従来のデュアルモノラル扱いに戻す
    audioStreamCount?: number;
    // 配信コンテナ。ID3 (ARIB 字幕) の挿入位置の判定 (LiveStreamBaseModel) に使う
    container?: StreamContainer;
    /** MPEG-2 TS を端末側 mpeg2toh264 へ渡すため、字幕を ID3 化せず原 TS のまま流す。 */
    directMpeg2?: boolean;
    /** ネイティブプレイヤー等、ライブシーク窓を公開できない利用者はディスク timeshift を使わない。 */
    disableLiveTimeshift?: boolean;
}

export default interface ILiveStreamBaseModel extends IStreamBaseModel<LiveStreamOption> {
    setOption(option: LiveStreamOption, mode: number): void;
    isLiveTimeshiftEnabled(): boolean;
}
