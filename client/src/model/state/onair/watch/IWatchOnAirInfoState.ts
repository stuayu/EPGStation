import * as apid from '../../../../../../api';

export interface DsiplayWatchInfo {
    channelName: string;
    time: string;
    // 視聴画面上部のバーに出す短い時刻表記 (「05:57 ~ 06:07」)
    shortTime: string;
    name: string;
    /** 視聴中の番組の開始時刻 (UnixTime ms)。番組表から同じ番組を引くために使う */
    startAt?: apid.UnixtimeMS;
    description?: string;
    extended?: string;
}

export default interface IWatchOnAirInfoState {
    clear(): void;
    update(channelId: apid.ChannelId, mode: number): Promise<void>;
    getInfo(): DsiplayWatchInfo | null;
    getUpdateTime(): number;
}
