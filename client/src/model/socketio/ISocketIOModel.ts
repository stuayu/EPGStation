import * as socketIo from 'socket.io-client';
import type * as apid from '../../../../api';
import type { TransferProgressPayload } from '../api/transfer/TransferTypes';

export const UPDATE_EVENT = 'updateStatus';

/**
 * 番組情報更新通知の内容。
 * EIT[p/f] の窓 (現在〜10 分先) の外で起きた変更も含むため、
 * 受け取った側は表示している時間帯と重なるときだけ反応する
 */
export interface ProgramUpdatePayload {
    // 変更のあった放送局 id
    channelIds: number[];
    // 変更のあった番組の時間帯 (UnixtimeMS)。分からない場合は null
    startAt: number | null;
    endAt: number | null;
}

export interface ProgramStartingPayload {
    programId: number;
    name: string;
    channelId: number;
    startAt: number;
    minutesBefore: number;
}
export interface PowerSuspendingPayload {
    action: string;
    executeAt: number;
}

export default interface ISocketIOModel {
    Iinitialize(): void;
    getIO(): socketIo.Socket | null;
    /**
     * サーバと繋がっているか
     */
    isConnected(): boolean;
    onUpdateState(callback: () => void): void;
    offUpdateState(callback: () => void): void;
    /**
     * EIT[p/f] 相当 (現在放送中 / 直後に始まる番組) の更新通知。
     * payload には更新があった放送局 id が入る
     */
    onUpdateOnAirProgram(callback: (payload: { channelIds: number[] }) => void): void;
    offUpdateOnAirProgram(callback: (payload: { channelIds: number[] }) => void): void;
    /**
     * 番組情報の更新通知。
     * payload には変更のあった放送局 id と時間帯が入る
     */
    onUpdateProgram(callback: (payload: ProgramUpdatePayload) => void): void;
    offUpdateProgram(callback: (payload: ProgramUpdatePayload) => void): void;
    onProgramStarting(callback: (payload: ProgramStartingPayload) => void): void;
    offProgramStarting(callback: (payload: ProgramStartingPayload) => void): void;
    onPowerSuspending(callback: (payload: PowerSuspendingPayload) => void): void;
    offPowerSuspending(callback: (payload: PowerSuspendingPayload) => void): void;
    /**
     * 再生診断 (playbackDiagnostic)。サーバはセッションの所有者の socket にだけ送るが、
     * 認証無効時は全員に届くため、受け取った側が playbackSessionId で絞り込む
     */
    onPlaybackDiagnostic(callback: (event: apid.PlaybackDiagnosticEvent) => void): void;
    offPlaybackDiagnostic(callback: (event: apid.PlaybackDiagnosticEvent) => void): void;
    onUpdateEncodeState(callback: () => void): void;
    /**
     * 転送ジョブの進捗 (transferProgress)。サーバはジョブの変化を随時送る
     */
    onTransferProgress(callback: (payload: TransferProgressPayload) => void): void;
    offTransferProgress(callback: (payload: TransferProgressPayload) => void): void;
    offUpdateEncodeState(callback: () => void): void;
    /**
     * socket.io の接続失敗通知。
     * 接続できていない状態は disconnect ではなく connect_error で通知される
     */
    onConnectError(callback: (err: Error) => void): void;
    offConnectError(callback: (err: Error) => void): void;
    /**
     * 接続 / 切断の通知。
     * 接続先の候補を切り替えると socket インスタンスが作り直されるため、
     * `getIO()` に直接 on するのではなくこちらを使う
     */
    onConnect(callback: () => void): void;
    offConnect(callback: () => void): void;
    onDisconnect(callback: () => void): void;
    offDisconnect(callback: () => void): void;
}
