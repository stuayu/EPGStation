import * as apid from '../../../../../api';
import { ToruCountItem, ToruStatusResponse } from '../../api/toru/ToruTypes';

/** トル数の変更通知。変わった (または取得し直した) 番組 ID を渡す */
export type ToruChangeListener = (programIds: apid.ProgramId[]) => void;

export default interface IToruState {
    /** 番組 ID のトル数を未取得分だけ取得する。取得済みは再取得しない */
    fetchCounts(programIds: apid.ProgramId[], option?: { force?: boolean }): Promise<void>;
    /** 取得済みトル数。未取得は undefined (0 トルとは区別する) */
    getCount(programId: apid.ProgramId): ToruCountItem | undefined;
    /** ランキング等 他の API で得た取得済み値を取り込む (照合不能の記録はしない) */
    putCounts(items: ToruCountItem[]): void;
    /** 古い可能性があるか */
    isStale(programId: apid.ProgramId): boolean;
    /** トル数機能が有効か。状態を未取得なら true (既定は有効扱い) */
    isEnabled(): boolean;
    /** 状態を取得する (5 分以内の再取得は省略) */
    fetchStatus(force?: boolean): Promise<ToruStatusResponse | null>;
    /** 再接続・復帰時に全件を取り直す (取得済み番組も対象。10 分以内の再実行は省略) */
    refreshAll(): Promise<void>;
    addChangeListener(listener: ToruChangeListener): void;
    removeChangeListener(listener: ToruChangeListener): void;
}
